import { prepareSourcePassages, SourceTaskError, validateSourceTaskInput, validateSourceTaskRequestBudget, type AiSourceTaskInput, type AiSourceTaskContinuation } from "../../../packages/ai/src/source-task.js";
import { authorizeSourceTask, isolateSourceTaskRequest } from "./ai-source-task.js";
import { isChineseLocale, normalizeLocale } from "@mindmap/core/i18n";
import { HttpError, json, readJson, requireOrigin, securityHeaders } from "./http.js";
import {
  hasGrokMediaSearchConfig,
  isImageSearchRequired,
  searchWithProGateway,
} from "./ai-search.js";
import { buildDegradedPitchGapResult } from "./ai-pitch.js";
import { AI_STREAM_LIMITS, AiGenerationError, RequiredWebSearchError, abortable, outputLimitError } from "./ai-lifecycle.js";
import { routeChatIntent, routeGenerateMapIntent } from "./ai-intent-router.js";
import { queryKnowledgeForSubject } from "./knowledge.js";
import type { AiMetricOutcome, RequestMetrics } from "./metrics.js";
import {
  allowMock,
  hasCriticModelConfig,
  hasRealProConfig,
  resolveProModel,
  runMockAiStream,
  runProOpenAiStream,
  type ProviderMeta,
  type RelatedKnowledgeSnippet,
  type WorkerAiIntent,
  type WorkerAiRequest,
  type WorkerAiSteer,
} from "./ai-providers.js";
import {
  MindmapIntentSpecSchema,
  OutlineDraftSchema,
  UserIntentHintsSchema,
} from "../../../packages/ai/src/intent.js";
import {
  isPitchAiIntent,
  PitchStreamPayloadSchema,
  type PitchStreamPayload,
} from "../../../packages/ai/src/pitch/protocol.js";

const MAX_AI_BODY_BYTES = 256 * 1024;
/** Maximum single SSE frame characters allowed by client `parseSseStream` (`1,048,576` with safety margin). */
const MAX_OUTGOING_SSE_FRAME_CHARS = 950_000;
/**
 * Bounded grace window before primary chat generation when the user explicitly requests images
 * (`chatMode === "media_request"`). Allows parallel Grok image search to finish so the primary
 * model sees verified image URLs and emits accurate multi-node `setImage` ops without saying
 * "no images available" while a late background image attaches afterwards.
 */
export const CHAT_MEDIA_REQUEST_GRACE_MS = 12_000;

function isMissingSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table|no such column|has no column named/i.test(msg);
}
const PITCH_OUTLINE_PER_MINUTE_LIMIT = 6;
const PITCH_OUTLINE_DAILY_LIMIT = 30;
const PITCH_RESEARCH_GAP_DAILY_LIMIT = 6;
const AUTH_REQUIRED_ERROR = "请先登录 Loomind 账号后继续使用 AI。";
const INVALID_TIER_ERROR = "当前仅支持已登录的 Pro AI 档位。";

const VALID_INTENTS = new Set<WorkerAiIntent>([
  "generate_map",
  "expand",
  "deepDive",
  "diverge",
  "tasks",
  "summarize",
  "cluster",
  "elaborateNote",
  "restyle",
  "critique",
  "chat",
  "pitch_outline",
  "pitch_synthesize",
  "pitch_slide_op",
  "pitch_research_gap",
]);

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function getQuotaLimit(env: Env): number {
  return parsePositiveInt(env.AI_PRO_DAILY_LIMIT, 100);
}

function getFreeQuotaLimit(env: Env, proDefaultLimit: number): number {
  if (env.AI_FREE_DAILY_LIMIT !== undefined && env.AI_FREE_DAILY_LIMIT.trim() !== "") {
    return parsePositiveInt(env.AI_FREE_DAILY_LIMIT, proDefaultLimit);
  }
  return proDefaultLimit;
}

function parseQuotaFromEntitlement(
  row: { planTier?: string; status: string; aiDailyLimit: number } | undefined,
  proDefaultLimit: number,
  freeDefaultLimit: number,
): { limit: number; blocked: boolean } {
  if (!row) return { limit: freeDefaultLimit, blocked: false };
  if (row.status === "canceled" || row.status === "past_due") {
    return { limit: 0, blocked: true };
  }
  const fallback = row.planTier === "pro" || row.planTier === "team" ? proDefaultLimit : freeDefaultLimit;
  const configured = Number(row.aiDailyLimit);
  return {
    limit: Number.isInteger(configured) && configured >= 0 ? configured : fallback,
    blocked: configured <= 0,
  };
}

/**
 * Resolves a user's effective daily AI quota and today's usage in a single D1 batch,
 * falling back cleanly when `account_entitlements` is absent in isolated test fixtures.
 */
async function readQuotaAndUsageBatched(
  env: Env,
  subject: string,
  bucketKey: string,
  dayKey: string,
): Promise<{ limit: number; blocked: boolean; used: number; usageError?: boolean }> {
  const proDefaultLimit = getQuotaLimit(env);
  const freeDefaultLimit = getFreeQuotaLimit(env, proDefaultLimit);
  if (!env.DB) return { limit: freeDefaultLimit, blocked: false, used: 0 };
  try {
    const [entitlementRes, usageRes] = await env.DB.batch([
      env.DB.prepare(
        "SELECT plan_tier AS planTier, status, ai_daily_limit AS aiDailyLimit FROM account_entitlements WHERE user_sub = ?",
      ).bind(subject),
      env.DB.prepare(
        "SELECT request_count AS count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'",
      ).bind(bucketKey, dayKey),
    ]);
    const entitlementRow = (entitlementRes.results as Array<{ planTier?: string; status: string; aiDailyLimit: number }> | undefined)?.[0];
    const usageRow = (usageRes.results as Array<{ count: number }> | undefined)?.[0];
    const { limit, blocked } = parseQuotaFromEntitlement(entitlementRow, proDefaultLimit, freeDefaultLimit);
    return { limit, blocked, used: Number(usageRow?.count ?? 0) };
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      return { limit: freeDefaultLimit, blocked: false, used: 0, usageError: true };
    }
    // Gracefully tolerate isolated test fixtures that only apply 0005_ai_usage.sql (no account_entitlements table).
    try {
      const used = await readUsage(env, bucketKey, dayKey);
      return { limit: freeDefaultLimit, blocked: false, used };
    } catch (innerErr) {
      if (!isMissingSchemaError(innerErr)) {
        return { limit: freeDefaultLimit, blocked: false, used: 0, usageError: true };
      }
      return { limit: freeDefaultLimit, blocked: false, used: 0 };
    }
  }
}

type BatchedConsumeResult =
  | { allowed: true; limit: number; remaining: number }
  | { allowed: false; blocked: true; limit: 0; remaining: 0 }
  | { allowed: false; blocked: false; limit: number; remaining: 0; dbError?: boolean };

/**
 * Atomically checks `account_entitlements` and consumes 1 daily AI credit in a single D1 batch.
 * Falls back cleanly to `consumeQuotaAtomic` with `defaultLimit` when `account_entitlements` does not exist.
 */
async function resolveAndConsumeQuotaBatched(
  env: Env,
  subject: string,
  bucketKey: string,
  dayKey: string,
): Promise<BatchedConsumeResult> {
  const proDefaultLimit = getQuotaLimit(env);
  const freeDefaultLimit = getFreeQuotaLimit(env, proDefaultLimit);
  if (!env.DB) return { allowed: true, limit: freeDefaultLimit, remaining: Math.max(0, freeDefaultLimit - 1) };
  try {
    const [entitlementRes, , updateRes] = await env.DB.batch([
      env.DB.prepare(
        "SELECT plan_tier AS planTier, status, ai_daily_limit AS aiDailyLimit FROM account_entitlements WHERE user_sub = ?",
      ).bind(subject),
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, ?, 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(bucketKey, dayKey),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'
           AND COALESCE((SELECT status FROM account_entitlements WHERE user_sub = ?), 'active') NOT IN ('canceled', 'past_due')
           AND request_count < COALESCE((SELECT ai_daily_limit FROM account_entitlements WHERE user_sub = ?), ?)
         RETURNING request_count AS count`,
      ).bind(bucketKey, dayKey, subject, subject, freeDefaultLimit),
    ]);
    const entitlementRow = (entitlementRes.results as Array<{ planTier?: string; status: string; aiDailyLimit: number }> | undefined)?.[0];
    const { limit, blocked } = parseQuotaFromEntitlement(entitlementRow, proDefaultLimit, freeDefaultLimit);
    if (blocked) {
      return { allowed: false, blocked: true, limit: 0, remaining: 0 };
    }
    const rows = (updateRes as { results?: Array<{ count: number }> }).results ?? [];
    if (rows.length === 0) {
      return { allowed: false, blocked: false, limit, remaining: 0 };
    }
    const nextCount = Number(rows[0].count);
    return { allowed: true, limit, remaining: Math.max(0, limit - nextCount) };
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      return { allowed: false, blocked: false, limit: freeDefaultLimit, remaining: 0, dbError: true };
    }
    // Fallback for isolated fixtures that lack `account_entitlements`.
    const quota = await consumeQuotaAtomic(env, bucketKey, dayKey, freeDefaultLimit);
    if (!quota.allowed) {
      return { allowed: false, blocked: false, limit: freeDefaultLimit, remaining: 0, dbError: quota.dbError };
    }
    return { allowed: true, limit: freeDefaultLimit, remaining: quota.remaining };
  }
}

function utcDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight(): number {
  const now = new Date();
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(60, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

function utcMinuteKey(): string {
  return new Date().toISOString().slice(0, 16);
}

function secondsUntilNextMinute(): number {
  const now = new Date();
  return Math.max(5, 60 - now.getUTCSeconds());
}

type PitchOutlineRateLimitResult =
  | { allowed: true }
  | { allowed: false; reason: "minute" | "daily"; retryAfterSec: number }
  | { allowed: false; reason: "db_error" };

async function consumePitchOutlineRateLimit(
  env: Env,
  subject: string,
  dayKey: string,
): Promise<PitchOutlineRateLimitResult> {
  if (!env.DB) return { allowed: true };
  const minuteBucket = `pitch_outline:${subject}`;
  const dailyBucket = `pitch_outline_daily:${subject}`;
  const minuteKey = utcMinuteKey();
  try {
    const [, dailyUpdate, , minuteUpdate] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, ?, 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(dailyBucket, dayKey),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro' AND request_count < ?
           AND COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'), 0) < ?
         RETURNING request_count AS count`,
      ).bind(dailyBucket, dayKey, PITCH_OUTLINE_DAILY_LIMIT, minuteBucket, minuteKey, PITCH_OUTLINE_PER_MINUTE_LIMIT),
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, ?, 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(minuteBucket, minuteKey),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro' AND request_count < ?
           AND COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'), 0) <= ?
         RETURNING request_count AS count`,
      ).bind(minuteBucket, minuteKey, PITCH_OUTLINE_PER_MINUTE_LIMIT, dailyBucket, dayKey, PITCH_OUTLINE_DAILY_LIMIT),
    ]);
    const dailyRows = (dailyUpdate as { results?: Array<{ count: number }> }).results ?? [];
    const minuteRows = (minuteUpdate as { results?: Array<{ count: number }> }).results ?? [];
    if (dailyRows.length === 0) {
      const minuteUsed = await readUsage(env, minuteBucket, minuteKey);
      if (minuteUsed >= PITCH_OUTLINE_PER_MINUTE_LIMIT) {
        return { allowed: false, reason: "minute", retryAfterSec: secondsUntilNextMinute() };
      }
      return { allowed: false, reason: "daily", retryAfterSec: secondsUntilUtcMidnight() };
    }
    if (minuteRows.length === 0) {
      await refundQuota(env, dailyBucket, dayKey);
      return { allowed: false, reason: "minute", retryAfterSec: secondsUntilNextMinute() };
    }
    return { allowed: true };
  } catch {
    return { allowed: false, reason: "db_error" };
  }
}

async function readUsage(
  env: Env,
  bucketKey: string,
  dayKey: string,
): Promise<number> {
  if (!env.DB) return 0;
  const row = await env.DB.prepare(
    "SELECT request_count AS count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'",
  )
    .bind(bucketKey, dayKey)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

type QuotaConsumeResult =
  | { allowed: true; remaining: number }
  | { allowed: false; remaining: 0; dbError?: boolean };

async function consumeQuotaAtomic(
  env: Env,
  bucketKey: string,
  dayKey: string,
  limit: number,
): Promise<QuotaConsumeResult> {
  if (!env.DB) return { allowed: true, remaining: Math.max(0, limit - 1) };
  try {
    const [, updateRes] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, ?, 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(bucketKey, dayKey),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro' AND request_count < ?
         RETURNING request_count AS count`,
      ).bind(bucketKey, dayKey, limit),
    ]);
    const rows = (updateRes as { results?: Array<{ count: number }> }).results ?? [];
    if (rows.length === 0) {
      return { allowed: false, remaining: 0 };
    }
    const nextCount = Number(rows[0].count);
    return { allowed: true, remaining: Math.max(0, limit - nextCount) };
  } catch {
    return { allowed: false, remaining: 0, dbError: true };
  }
}

async function refundQuota(
  env: Env,
  bucketKey: string,
  dayKey: string,
): Promise<void> {
  if (!env.DB) return;
  try {
    await env.DB.prepare(
      `UPDATE ai_usage_daily
       SET request_count = MAX(0, request_count - 1), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'`,
    )
      .bind(bucketKey, dayKey)
      .run();
  } catch {
    // Best-effort refund
  }
}

const FACTUAL_WEB_CUE_RE = /(?:最新|查一下|搜索|联网|调研|官网|官方|价格|定价|收费|门票|时间|版本|基准|对比|数据|政策|攻略|规范|标准|案例|\b(?:latest|search|lookup|look\s+up|research|official|pricing|price|benchmark|metrics?|stats?|spec(?:s|ification)?|docs?|documentation|changelog|version|compare|comparison|202[5-9])\b)/i;
const VISUAL_SUBJECT_CUE_RE = /(?:图|图片|配图|照片|实拍|画作|作品|建筑|景点|博物馆|艺术|设计|地形|风景|人物|物种|汽车|产品|海报|架构图|示意图|\b(?:image|images|photo|photos|picture|pictures|visual|visuals|artwork|paintings?|museum|gallery|landmark|architecture|travel|city|species|diagram|illustration|monet|van\s+gogh|nasa|mars|artemis|webb)\b)/i;
const PERSONAL_NON_VISUAL_MAP_RE = /(?:^(?:我的|我方|我们团队|个人|本周|本月|自我)|日记|周报|复盘|会议纪要|周会纪要|操作流程|\bsop\b|组织架构|汇报线|人员编制|\braci\b|\b(?:my\s+|our\s+team|personal\s+|weekly\s+sync|meeting\s+notes|runbook|org\s*chart|reporting\s+lines?)\b)/i;
const EXPLICIT_IMAGE_REQUEST_RE = /(?:配图|带图|插图|照片|实拍|画作|\b(?:with\s+images?|include\s+images?|photos?|illustrations?|paintings?)\b)/i;
const STRUCTURAL_NO_WEB_INTENTS = new Set<WorkerAiIntent>(["restyle", "summarize", "cluster"]);

export interface WebSearchDecision {
  shouldSearch: boolean;
  includeMediaSearch: boolean;
  includeXSearch: boolean;
  reason:
    | "search_disabled"
    | "sources_only"
    | "research_off"
    | "grounding_none"
    | "structural_intent"
    | "pure_map_edit"
    | "pitch_non_web"
    | "required_factual";
}

/**
 * Intent-aware public web & Grok media search gate.
 * Applies uniformly across all signed-in users (zero user discrimination): skips wasteful
 * public web/image searches on pure canvas/structural/editorial operations, `sources_only`,
 * and explicit `researchMode: "off"`, while preserving mandatory fresh web search (and full
 * `PRO_WEB_SEARCH_REQUIRED` verification & refunds) for open-world factual generation,
 * research Q&A, deepDive, critique, diverge, pitch gap research, and factual expansions.
 */
export function resolveWebSearchDecision(
  req: WorkerAiRequest,
  options: {
    webSearchRequired: boolean;
    effectiveResearchMode?: "auto" | "deep" | "off";
    effectiveGroundingPolicy?: "none" | "user_sources_only" | "web_verify";
    goalArchetype?: string;
    chatRouted?: { chatMode: string; needsMediaSearch: boolean };
    mandatoryImageSearch?: boolean;
  },
): WebSearchDecision {
  if (!options.webSearchRequired) {
    return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "search_disabled" };
  }

  const isPitchGapResearch = req.intent === "pitch_research_gap";
  const isDeep = req.intent === "deepDive" || options.effectiveResearchMode === "deep";
  const hasUserSourcePassages = Boolean(req.sourcePassages && req.sourcePassages.length > 0);
  const mandatoryImageSearch = Boolean(options.mandatoryImageSearch);

  // 1. Source-isolated tasks strictly obey `sources_only` vs `sources_plus_web`
  if (req.sourceTask) {
    if (req.sourceTask.mode === "sources_only") {
      return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "sources_only" };
    }
    return {
      shouldSearch: true,
      includeMediaSearch: mandatoryImageSearch || req.intent === "generate_map",
      includeXSearch: isDeep || req.intent === "critique" || req.intent === "diverge",
      reason: "required_factual",
    };
  }

  // 2. Pitch gap research always requires fresh web search (text-only; no Grok image search)
  if (isPitchGapResearch) {
    return {
      shouldSearch: true,
      includeMediaSearch: mandatoryImageSearch,
      includeXSearch: isDeep,
      reason: "required_factual",
    };
  }

  // 3. Explicit `researchMode: "off"` skips public web search (unless deep was requested)
  if (options.effectiveResearchMode === "off") {
    return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "research_off" };
  }

  // 4. User-attached sources in `user_sources_only` mode skip public web search unless Deep Research is requested
  if (!isDeep && hasUserSourcePassages && options.effectiveGroundingPolicy === "user_sources_only") {
    return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "sources_only" };
  }

  // 4b. Explicit `groundingPolicy: "none"` skips public web & media search unless Deep Research is requested
  if (!isDeep && options.effectiveGroundingPolicy === "none") {
    return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "grounding_none" };
  }

  // 5. Pitch outline / synthesize / slide_op only search public web when `opt_in_web` or Deep Research
  if (isPitchAiIntent(req.intent)) {
    const optInWeb = req.pitchPayload?.intent.groundingMode === "opt_in_web";
    if (!optInWeb && !isDeep) {
      return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "pitch_non_web" };
    }
    const wantsPitchImages =
      mandatoryImageSearch ||
      ((req.intent === "pitch_synthesize" || req.intent === "pitch_slide_op") && optInWeb);
    return {
      shouldSearch: true,
      includeMediaSearch: wantsPitchImages,
      includeXSearch: isDeep,
      reason: "required_factual",
    };
  }

  // 6. Pure structural/editorial canvas operations never need public web search (unless user forces `deep`)
  if (!isDeep && STRUCTURAL_NO_WEB_INTENTS.has(req.intent)) {
    return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "structural_intent" };
  }

  // 7. `tasks` and `elaborateNote` operate on existing canvas context unless prompt explicitly asks for web/factual verification or `deep`
  if (!isDeep && (req.intent === "tasks" || req.intent === "elaborateNote")) {
    const needsFactualLookup = FACTUAL_WEB_CUE_RE.test(req.prompt) || options.effectiveGroundingPolicy === "web_verify";
    if (!needsFactualLookup) {
      return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "structural_intent" };
    }
    return {
      shouldSearch: true,
      includeMediaSearch: mandatoryImageSearch,
      includeXSearch: false,
      reason: "required_factual",
    };
  }

  // 8. Pure canvas `map_edit` or referential map-local `qa` chat turns skip both web search and Grok image search (unless `deep`)
  if (!isDeep && req.intent === "chat") {
    if (options.chatRouted?.chatMode === "map_edit") {
      return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "pure_map_edit" };
    }
    if (
      options.chatRouted?.chatMode === "qa" &&
      Boolean(req.context?.outline) &&
      !FACTUAL_WEB_CUE_RE.test(req.prompt) &&
      /(?:这张导图|当前导图|本图|这个节点|当前节点|这个分支|总结一下|概括一下|\b(?:this\s+(?:map|mind\s*map|node|topic|branch|sheet)|current\s+(?:map|node|topic|branch)|in\s+this\s+map)\b)/i.test(req.prompt)
    ) {
      return { shouldSearch: false, includeMediaSearch: false, includeXSearch: false, reason: "pure_map_edit" };
    }
  }

  // 9. Factual / open-world intents run verified web search; gate Grok image search strictly to visually relevant intents
  const includeXSearch = Boolean(
    isDeep ||
    req.intent === "critique" ||
    req.intent === "diverge" ||
    options.chatRouted?.chatMode === "critique" ||
    options.chatRouted?.chatMode === "diverge",
  );
  let includeMediaSearch = mandatoryImageSearch;
  if (!includeMediaSearch) {
    if (req.intent === "generate_map") {
      const archetype = options.goalArchetype ?? req.confirmedIntentSpec?.goalArchetype ?? req.userIntentHints?.goalArchetype;
      const isInternalAdministrative =
        archetype === "meeting_sop" ||
        archetype === "org_hierarchy" ||
        PERSONAL_NON_VISUAL_MAP_RE.test(req.prompt);
      includeMediaSearch =
        !isInternalAdministrative ||
        isDeep ||
        EXPLICIT_IMAGE_REQUEST_RE.test(req.prompt) ||
        VISUAL_SUBJECT_CUE_RE.test(req.prompt);
    } else if (req.intent === "chat") {
      includeMediaSearch = Boolean(options.chatRouted?.needsMediaSearch);
    } else if (req.intent === "deepDive" || req.intent === "expand") {
      includeMediaSearch = isDeep || VISUAL_SUBJECT_CUE_RE.test(req.prompt);
    } else {
      includeMediaSearch = false;
    }
  }

  return {
    shouldSearch: true,
    includeMediaSearch,
    includeXSearch,
    reason: "required_factual",
  };
}

function buildConfigStatus(env: Env) {
  const real = hasRealProConfig(env);
  const isMock = !real && allowMock(env);
  const webSearchRequired = real && env.PRO_WEB_SEARCH_REQUIRED === "true";
  const grokMediaAvailable = real && hasGrokMediaSearchConfig(env);
  const multiModelCouncilAvailable = hasCriticModelConfig(env);
  const routerModelLabel = env.PRO_ROUTER_MODEL?.trim() || undefined;
  return {
    available: real || isMock,
    webSearchAvailable: webSearchRequired,
    webSearchRequired,
    imageSearchAvailable: grokMediaAvailable,
    xSearchAvailable: grokMediaAvailable,
    multiModelCouncilAvailable,
    ...(multiModelCouncilAvailable ? { criticModelLabel: env.PRO_CRITIC_MODEL!.trim() } : {}),
    ...(routerModelLabel ? { routerModelLabel } : {}),
    isMock,
    providerLabel: isMock ? "Loomind AI (Mock)" : "Loomind AI",
    modelLabel: resolveProModel(env),
  };
}

function parseTopicIds(raw: unknown, limit: number): string[] {
  return Array.isArray(raw)
    ? raw.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id)).slice(0, limit)
    : [];
}

function parseClarificationAnswers(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>).slice(0, 6);
  for (const [key, val] of entries) {
    const cleanKey = key.trim().slice(0, 60);
    if (!cleanKey || typeof val !== "string") continue;
    const cleanVal = val.trim().slice(0, 200);
    if (cleanVal) out[cleanKey] = cleanVal;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseSteer(raw: unknown): WorkerAiSteer | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const steer: WorkerAiSteer = {};
  const validArchetypes = new Set([
    "decision_compare", "execution_plan", "root_cause", "system_breakdown",
    "knowledge_study", "brainstorm_strategy", "meeting_sop", "org_hierarchy", "source_synthesis",
  ]);
  if (typeof obj.goalArchetype === "string" && validArchetypes.has(obj.goalArchetype)) {
    steer.goalArchetype = obj.goalArchetype as WorkerAiSteer["goalArchetype"];
  }
  if (typeof obj.structure === "string" && obj.structure.trim()) {
    steer.structure = obj.structure.trim().slice(0, 40);
  }
  if (obj.granularity === "executive" || obj.granularity === "standard" || obj.granularity === "deep_actionable") {
    steer.granularity = obj.granularity;
  }
  if (typeof obj.action === "string" && obj.action.trim()) {
    steer.action = obj.action.trim().slice(0, 40);
  }
  return Object.keys(steer).length > 0 ? steer : undefined;
}

function parseStreamBody(obj: Record<string, unknown>): WorkerAiRequest {
  const intent = typeof obj.intent === "string" && VALID_INTENTS.has(obj.intent as WorkerAiIntent)
    ? (obj.intent as WorkerAiIntent)
    : null;
  if (!intent) throw new HttpError(400, "不支持的 AI 意图类型。");
  const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
  const rawLocale = typeof obj.locale === "string" ? obj.locale.trim() : "";
  const locale = rawLocale ? normalizeLocale(rawLocale, "en") : undefined;
  const targetTopicId =
    typeof obj.targetTopicId === "string" && obj.targetTopicId.trim()
      ? obj.targetTopicId.trim().slice(0, 120)
      : "root";
  const rawContext =
    obj.context && typeof obj.context === "object" && !Array.isArray(obj.context)
      ? obj.context as Record<string, unknown>
      : undefined;
  const context = rawContext ? {
    outline: rawContext.outline,
    truncated: rawContext.truncated === true,
    structure: typeof rawContext.structure === "string" ? rawContext.structure.slice(0, 40) : undefined,
    direction: typeof rawContext.direction === "string" ? rawContext.direction.slice(0, 40) : undefined,
    branchOrder: rawContext.branchOrder === "clockwise" ? "clockwise" : undefined,
    paletteId: typeof rawContext.paletteId === "string" ? rawContext.paletteId.slice(0, 40) : undefined,
    activeTopicId:
      typeof rawContext.activeTopicId === "string" && rawContext.activeTopicId.trim()
        ? rawContext.activeTopicId.trim().slice(0, 120)
        : rawContext.activeTopicId === null
          ? null
          : undefined,
    selectedTopicIds: parseTopicIds(rawContext.selectedTopicIds, 10),
    ...(rawContext.intent && typeof rawContext.intent === "object" && !Array.isArray(rawContext.intent)
      ? { intent: rawContext.intent }
      : {}),
    ...(Array.isArray(rawContext.summaries) ? { summaries: rawContext.summaries.slice(0, 8) } : {}),
    ...(Array.isArray(rawContext.boundaries) ? { boundaries: rawContext.boundaries.slice(0, 8) } : {}),
    ...(Array.isArray(rawContext.relationships) ? { relationships: rawContext.relationships.slice(0, 12) } : {}),
  } : undefined;

  const sourceTask = obj.sourceTask as AiSourceTaskInput | undefined;
  const sourceTaskContinuation = obj.sourceTaskContinuation as AiSourceTaskContinuation | undefined;
  if (sourceTaskContinuation !== undefined && !["clarify", "outline", "retry", "edit", "pitch"].includes(sourceTaskContinuation)) {
    throw new SourceTaskError("SOURCE_TASK_INVALID", "Invalid source task continuation.");
  }
  if (sourceTaskContinuation && !sourceTask) throw new SourceTaskError("SOURCE_TASK_RESTORE_REQUIRED", "Restore the selected source task before continuing.");
  if (sourceTask !== undefined) {
    validateSourceTaskRequestBudget(obj);
    validateSourceTaskInput(sourceTask, obj.sourcePassages);
  }
  const sourcePassages = sourceTask ? obj.sourcePassages as WorkerAiRequest["sourcePassages"]
    : Array.isArray(obj.sourcePassages) ? prepareSourcePassages(obj.sourcePassages) : undefined;

  const isPitchIntent = isPitchAiIntent(intent);
  let pitchPayload: PitchStreamPayload | undefined;
  if (isPitchIntent) {
    const parsedPitch = PitchStreamPayloadSchema.safeParse(obj.pitchPayload);
    if (!parsedPitch.success) {
      throw new HttpError(400, "无效的演示生成请求参数（pitchPayload）。");
    }
    const expectedStage =
      intent === "pitch_outline"
        ? "outline"
        : intent === "pitch_synthesize"
          ? "synthesize"
          : intent === "pitch_research_gap"
            ? "research_gap"
            : "slide_op";
    if (parsedPitch.data.stage !== expectedStage) {
      throw new HttpError(400, "演示生成意图与 stage 参数不匹配。");
    }
    pitchPayload = parsedPitch.data;
  }

  const nodeShortcut = intent !== "generate_map" && intent !== "chat" && typeof obj.targetTopicId === "string"
    && obj.targetTopicId.trim() && context?.outline;
  const hasSourceGround = intent === "generate_map" && Boolean(sourcePassages && sourcePassages.length > 0);
  if (isPitchIntent) {
    if (prompt.length > 2_000) {
      throw new HttpError(400, "提示词不能超过 2000 字。");
    }
  } else if (typeof obj.prompt !== "string" || (!prompt && !nodeShortcut && !hasSourceGround) || prompt.length > 2_000) {
    throw new HttpError(400, "请提供有效的提问或节点快捷操作，提示词不能超过 2000 字。");
  }

  const history = Array.isArray(obj.history)
    ? obj.history
        .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === "object" && !Array.isArray(h)))
        .slice(-10)
        .map((h) => {
          const role = h.role === "assistant" ? ("assistant" as const) : ("user" as const);
          const content = typeof h.content === "string" ? h.content.trim().slice(0, 800) : "";
          const planSummary = typeof h.planSummary === "string" ? h.planSummary.trim().slice(0, 220) : undefined;
          const resultSummary = typeof h.resultSummary === "string" ? h.resultSummary.trim().slice(0, 260) : undefined;
          const topicIds = parseTopicIds(h.topicIds, 6);
          return {
            role,
            content,
            ...(typeof h.sourceTaskId === "string" && h.sourceTaskId.length <= 64 ? { sourceTaskId: h.sourceTaskId } : {}),
            ...(planSummary ? { planSummary } : {}),
            ...(resultSummary ? { resultSummary } : {}),
            ...(topicIds.length ? { topicIds } : {}),
          };
        })
        .filter((h) => h.content.length > 0)
    : undefined;

  const parsedHints = obj.userIntentHints ? UserIntentHintsSchema.safeParse(obj.userIntentHints) : null;
  const parsedConfirmedSpec = obj.confirmedIntentSpec ? MindmapIntentSpecSchema.safeParse(obj.confirmedIntentSpec) : null;
  const parsedApprovedOutline = obj.approvedOutline ? OutlineDraftSchema.safeParse(obj.approvedOutline) : null;
  const clarificationAnswers = parseClarificationAnswers(obj.clarificationAnswers);
  const steer = parseSteer(obj.steer);
  const skipClarify = obj.skipClarify === true;
  const researchMode =
    obj.researchMode === "auto" || obj.researchMode === "deep" || obj.researchMode === "off"
      ? obj.researchMode
      : undefined;
  const councilMode = typeof obj.councilMode === "boolean" ? obj.councilMode : undefined;

  return {
    tier: "pro",
    intent,
    prompt,
    locale,
    targetTopicId,
    context,
    ...(history?.length ? { history } : {}),
    ...(sourcePassages?.length ? { sourcePassages } : {}),
    ...(sourceTask ? { sourceTask } : {}),
    ...(sourceTaskContinuation ? { sourceTaskContinuation } : {}),
    ...(parsedHints?.success ? { userIntentHints: parsedHints.data } : {}),
    ...(parsedConfirmedSpec?.success ? { confirmedIntentSpec: parsedConfirmedSpec.data } : {}),
    ...(clarificationAnswers ? { clarificationAnswers } : {}),
    ...(parsedApprovedOutline?.success ? { approvedOutline: parsedApprovedOutline.data } : {}),
    ...(steer ? { steer } : {}),
    ...(skipClarify ? { skipClarify } : {}),
    ...(researchMode ? { researchMode } : {}),
    ...(councilMode !== undefined ? { councilMode } : {}),
    ...(pitchPayload ? { pitchPayload } : {}),
  };
}

async function optionalWithinBudget<Result>(work: Promise<Result>, signal: AbortSignal, milliseconds: number) {
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(), milliseconds);
  try {
    return await abortable(work, AbortSignal.any([signal, budget.signal]));
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export async function handleAi(
  request: Request,
  env: Env,
  subject: string | undefined,
  path: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
  metrics?: RequestMetrics,
): Promise<Response> {
  if (path === "/api/ai/config") {
    if (request.method !== "GET") {
      return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
    }
    if (!subject) {
      return json({ code: "AUTH_REQUIRED", error: AUTH_REQUIRED_ERROR }, 401);
    }
    const tierParam = new URL(request.url).searchParams.get("tier");
    if (tierParam !== null && tierParam !== "pro") {
      return json({ code: "INVALID_TIER", error: INVALID_TIER_ERROR }, 400);
    }
    const status = buildConfigStatus(env);
    const { limit, blocked, used, usageError } = await readQuotaAndUsageBatched(
      env,
      subject,
      `sub:${subject}`,
      utcDayKey(),
    );
    const remaining = blocked || usageError ? 0 : Math.max(0, limit - used);

    return json(
      {
        tier: "pro",
        available: status.available,
        webSearchAvailable: status.webSearchAvailable,
        webSearchRequired: status.webSearchRequired,
        imageSearchAvailable: status.imageSearchAvailable,
        xSearchAvailable: status.xSearchAvailable,
        multiModelCouncilAvailable: status.multiModelCouncilAvailable,
        ...(status.criticModelLabel ? { criticModelLabel: status.criticModelLabel } : {}),
        ...(status.routerModelLabel ? { routerModelLabel: status.routerModelLabel } : {}),
        isMock: status.isMock,
        providerLabel: status.providerLabel,
        modelLabel: status.modelLabel,
        dailyLimit: limit,
        remainingToday: remaining,
        requiresLogin: false,
      },
      200,
    );
  }

  if (path !== "/api/ai/stream") {
    return json({ error: "接口不存在。" }, 404);
  }
  if (request.method !== "POST") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  }
  if (!subject) {
    return json({ code: "AUTH_REQUIRED", error: AUTH_REQUIRED_ERROR }, 401);
  }

  requireOrigin(request, env);
  const rawBody = await readJson(request, MAX_AI_BODY_BYTES, "AI 请求上下文过大（上限 256 KiB）。");
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new HttpError(400, "无效的 AI 请求体。");
  }
  const obj = rawBody as Record<string, unknown>;
  if (obj.tier !== "pro") {
    return json({ code: "INVALID_TIER", error: INVALID_TIER_ERROR }, 400);
  }
  let req: WorkerAiRequest;
  let sourceTaskReceipt;
  try {
    req = parseStreamBody(obj);
    sourceTaskReceipt = await authorizeSourceTask(req, env, subject);
    req = isolateSourceTaskRequest(req);
  } catch (error) {
    if (error instanceof SourceTaskError) return json({ code: error.code, error: error.message }, error.code === "SOURCE_BUDGET_EXCEEDED" ? 413 : 400);
    throw error;
  }

  const status = buildConfigStatus(env);
  if (!status.available) {
    return json(
      {
        code: "PRO_NOT_CONFIGURED",
        error: "AI 服务暂不可用，请稍后重试。",
      },
      503,
    );
  }

  const bucketKey = `sub:${subject}`;
  const dayKey = utcDayKey();
  const isZeroCreditOutline = req.intent === "pitch_outline";
  const isPitchGapResearch = req.intent === "pitch_research_gap";
  const pitchGapDailyBucket = `pitch_gap_daily:${subject}`;
  let pitchGapDailyConsumed = false;
  let limit: number;
  let remainingToday: number;

  if (isZeroCreditOutline) {
    const quotaState = await readQuotaAndUsageBatched(env, subject, bucketKey, dayKey);
    if (quotaState.blocked) {
      return json(
        {
          code: "PLAN_SUSPENDED",
          error: "当前账户方案暂不可调用 AI，请检查账户状态。",
        },
        403,
      );
    }
    if (quotaState.usageError) {
      return json({ code: "UPSTREAM_ERROR", error: "服务暂时繁忙，请稍后重试。" }, 503);
    }
    limit = quotaState.limit;
    remainingToday = Math.max(0, limit - quotaState.used);
    if (remainingToday <= 0) {
      const retryAfterSec = secondsUntilUtcMidnight();
      return json(
        {
          code: "RATE_LIMITED",
          error: "今日 AI 调用额度已达上限，明天自动重置。",
          retryAfterSec,
        },
        429,
        [],
        { "Retry-After": String(retryAfterSec) },
      );
    }
    const rate = await consumePitchOutlineRateLimit(env, subject, dayKey);
    if (!rate.allowed) {
      if (rate.reason === "db_error") {
        return json({ code: "UPSTREAM_ERROR", error: "服务暂时繁忙，请稍后重试。" }, 503);
      }
      const retryAfterSec = rate.retryAfterSec;
      const error = rate.reason === "daily"
        ? "今日演示故事板生成次数已达上限，明天自动重置。"
        : "演示故事板生成过于频繁，请稍后再试。";
      return json(
        {
          code: "RATE_LIMITED",
          error,
          retryAfterSec,
        },
        429,
        [],
        { "Retry-After": String(retryAfterSec) },
      );
    }
  } else {
    const quota = await resolveAndConsumeQuotaBatched(env, subject, bucketKey, dayKey);
    if (!quota.allowed) {
      if (quota.blocked) {
        return json(
          {
            code: "PLAN_SUSPENDED",
            error: "当前账户方案暂不可调用 AI，请检查账户状态。",
          },
          403,
        );
      }
      if (quota.dbError) {
        return json({ code: "UPSTREAM_ERROR", error: "服务暂时繁忙，请稍后重试。" }, 503);
      }
      const retryAfterSec = secondsUntilUtcMidnight();
      return json(
        {
          code: "RATE_LIMITED",
          error: "今日 AI 调用额度已达上限，明天自动重置。",
          retryAfterSec,
        },
        429,
        [],
        { "Retry-After": String(retryAfterSec) },
      );
    }
    limit = quota.limit;
    remainingToday = quota.remaining;

    if (isPitchGapResearch) {
      const gapQuota = await consumeQuotaAtomic(env, pitchGapDailyBucket, dayKey, PITCH_RESEARCH_GAP_DAILY_LIMIT);
      if (!gapQuota.allowed) {
        await refundQuota(env, bucketKey, dayKey);
        if (gapQuota.dbError) {
          return json({ code: "UPSTREAM_ERROR", error: "服务暂时繁忙，请稍后重试。" }, 503);
        }
        const retryAfterSec = secondsUntilUtcMidnight();
        return json(
          {
            code: "RATE_LIMITED",
            error: "今日演示证据缺口联网核验次数已达上限（6 次/日），明天自动重置。",
            retryAfterSec,
          },
          429,
          [],
          { "Retry-After": String(retryAfterSec) },
        );
      }
      pitchGapDailyConsumed = true;
    }
  }

  const meta: ProviderMeta = {
    requestId: metrics?.requestId ?? crypto.randomUUID(),
    tier: "pro",
    providerLabel: status.providerLabel,
    modelLabel: status.modelLabel,
    isMock: status.isMock,
    webSearchRequired: status.webSearchRequired,
    imageSearchAvailable: status.imageSearchAvailable,
    xSearchAvailable: status.xSearchAvailable,
    multiModelCouncilAvailable: status.multiModelCouncilAvailable,
    remainingToday,
    dailyLimit: limit,
  };

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const signal = AbortSignal.any([request.signal, abortController.signal]);
  let generation: Promise<void>;
  const measurement = metrics?.startAi("pro", status.isMock ? "mock" : "pro");
  measurement?.intent({ intent: req.intent });
  let modelOutputBytes = 0;
  const observeText = (text: string, bytes: number) => { modelOutputBytes = bytes; measurement?.text(text); };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let completed = false;
      let deliveredSubstantiveOutput = false;
      let quotaRefunded = false;
      let outcome: AiMetricOutcome = "upstream_error";
      let emittedBytes = 0;
      const refundOnce = async () => {
        if (isZeroCreditOutline || quotaRefunded) return;
        quotaRefunded = true;
        await refundQuota(env, bucketKey, dayKey);
        if (pitchGapDailyConsumed) {
          await refundQuota(env, pitchGapDailyBucket, dayKey);
        }
      };
      const safeEnqueue = (chunk: string, bounded = false) => {
        if (closed || signal.aborted) return false;
        if (bounded && chunk.length > MAX_OUTGOING_SSE_FRAME_CHARS) throw outputLimitError();
        const bytes = encoder.encode(chunk);
        if (bounded && emittedBytes + bytes.byteLength > AI_STREAM_LIMITS.emittedBytes) throw outputLimitError();
        try {
          controller.enqueue(bytes);
          emittedBytes += bytes.byteLength;
          return true;
        } catch {
          closed = true;
          abortController.abort();
          return false;
        }
      };
      const emit = (event: string, data: unknown, preSerializedData?: string) => {
        signal.throwIfAborted();
        if (status.isMock && event === "message_delta" && data && typeof data === "object" && "delta" in data && typeof data.delta === "string") {
          observeText(data.delta, modelOutputBytes + encoder.encode(data.delta).byteLength);
        }
        const serializedData = preSerializedData ?? JSON.stringify(data);
        const enqueued = safeEnqueue(`event: ${event}\ndata: ${serializedData}\n\n`, event !== "error");
        if (enqueued) {
          if (event === "done") {
            completed = true;
          } else if (
            event === "map_patch" ||
            event === "pitch_slide" ||
            event === "pitch_outline" ||
            event === "pitch_slide_patch" ||
            event === "pitch_gap_result" ||
            event === "commands" ||
            (event === "message_delta" && Boolean(data && typeof data === "object" && "delta" in data && typeof data.delta === "string" && data.delta.trim()))
          ) {
            deliveredSubstantiveOutput = true;
          }
        }
      };

      const heartbeat = setInterval(() => {
        safeEnqueue(": ping\n\n");
      }, 5_000);

      generation = (async () => {
        try {
          emit("meta", { ...meta, ...(sourceTaskReceipt ? { sourceTask: sourceTaskReceipt } : {}) });
          emit("status", { stage: "connecting" });

          const routerStartedAt = performance.now();
          const routed = req.intent === "generate_map" ? await routeGenerateMapIntent(env, req, signal) : undefined;
          const chatRouted = req.intent === "chat" && !status.isMock ? await routeChatIntent(env, req, signal) : undefined;
          const routerMs = routed || chatRouted ? Math.round(performance.now() - routerStartedAt) : -1;
          const routerModelUsed = Boolean(routed?.routerUsedModel || chatRouted?.routerUsedModel);
          measurement?.stage({ routerMs, routerModelUsed });
          const intentSpec = routed?.spec;
          if (routed) {
            measurement?.intent({
              intentArchetype: routed.spec.goalArchetype,
              routeTier: routed.routeTier,
            });

            // Tier B: Ultra-short ambiguous prompt -> return clarify questions & refund quota BEFORE running public web search
            if (routed.routeTier === "B" && routed.clarifyingQuestions?.length) {
              await refundOnce();
              emit("clarify", {
                spec: routed.spec,
                questions: routed.clarifyingQuestions,
                quotaCharged: false,
                ...(sourceTaskReceipt ? { sourceTask: sourceTaskReceipt } : {}),
              });
              const isNonZh = Boolean(req.locale && !isChineseLocale(req.locale));
              const promptMsg = isNonZh
                ? `Quickly pick your focus for "${routed.spec.topic}" (or generate directly with defaults).`
                : `关于「${routed.spec.topic}」，选择你最关注的方向即可精准出图（也可直接按默认生成）。`;
              emit("done", { summary: promptMsg, appliedCount: 0, awaitingInput: "clarify" });
              outcome = "completed";
              return;
            }

            // Tier C: Long/complex source material -> return editable outline draft & refund quota BEFORE running public web search
            if (routed.routeTier === "C" && routed.outlineDraft) {
              await refundOnce();
              emit("outline_draft", {
                spec: routed.spec,
                outline: routed.outlineDraft,
                quotaCharged: false,
                ...(sourceTaskReceipt ? { sourceTask: sourceTaskReceipt } : {}),
              });
              const isNonZh = Boolean(req.locale && !isChineseLocale(req.locale));
              const promptMsg = routed.outlineDraft.summary || (isNonZh
                ? `Review the proposed outline for "${routed.spec.topic}" before generating the full map.`
                : `请先确认或调整「${routed.spec.topic}」的主干骨架，确认后即刻展开完整导图。`);
              emit("done", { summary: promptMsg, appliedCount: 0, awaitingInput: "outline_draft" });
              outcome = "completed";
              return;
            }

            emit("intent_spec", { spec: routed.spec });
          }

          const effectiveResearchMode = req.researchMode ?? req.userIntentHints?.researchMode;
          const explicitGroundingPolicy =
            req.confirmedIntentSpec?.groundingPolicy ??
            req.userIntentHints?.groundingPolicy ??
            (routed?.routerUsedModel ? intentSpec?.groundingPolicy : undefined) ??
            ((intentSpec?.groundingPolicy === "none" &&
              (intentSpec.goalArchetype === "meeting_sop" ||
                intentSpec.goalArchetype === "org_hierarchy" ||
                PERSONAL_NON_VISUAL_MAP_RE.test(req.prompt)))
              ? "none"
              : undefined);
          const effectiveGroundingPolicy = req.sourceTask
            ? (req.sourceTask.mode === "sources_only" ? "user_sources_only" : "web_verify")
            : explicitGroundingPolicy ??
              ((req.sourcePassages && req.sourcePassages.length > 0 && intentSpec?.groundingPolicy === "user_sources_only")
                ? "user_sources_only"
                : undefined);
          const searchDecision = resolveWebSearchDecision(
            req,
            {
              webSearchRequired: status.webSearchRequired,
              effectiveResearchMode,
              effectiveGroundingPolicy,
              goalArchetype: intentSpec?.goalArchetype,
              chatRouted,
              mandatoryImageSearch: isImageSearchRequired(env),
            },
          );
          const skipWebSearchForUserSources =
            searchDecision.reason === "sources_only" || searchDecision.reason === "pitch_non_web";

          const knowledgeQuery = (intentSpec?.topic || chatRouted?.searchQuery || req.prompt).trim().slice(0, 100);
          const shouldLookupKnowledge =
            !req.sourceTask && !status.isMock &&
            Boolean(env.DB) &&
            Boolean(knowledgeQuery) &&
            (req.intent === "generate_map" || req.intent === "chat" || req.intent === "deepDive");
          const stopKnowledge = new AbortController();
          const knowledgeStartedAt = performance.now();
          const knowledgePromise: Promise<RelatedKnowledgeSnippet[]> = shouldLookupKnowledge
            ? optionalWithinBudget(queryKnowledgeForSubject(env.DB, subject, knowledgeQuery, 3), AbortSignal.any([signal, stopKnowledge.signal]), 350)
                .then((hits) => (hits ?? []).map(({ mapId, mapTitle, topicId, title, snippet }) => ({ mapId, mapTitle, topicId, title, snippet })))
                .finally(() => measurement?.stage({ knowledgeMs: performance.now() - knowledgeStartedAt }))
            : Promise.resolve([]);

          const searchOptions = {
            subject,
            groundingPolicy: effectiveGroundingPolicy,
            searchQuery: intentSpec?.searchQuery ?? chatRouted?.searchQuery,
            searchAngles: intentSpec?.searchAngles ?? chatRouted?.searchAngles,
            researchMode: effectiveResearchMode,
            includeMediaSearch: searchDecision.includeMediaSearch,
            includeXSearch: searchDecision.includeXSearch,
            ctx,
          };
          const searchStartedAt = performance.now();
          const searchPromise = searchDecision.shouldSearch
            ? searchWithProGateway(env, req, emit, signal, {
                ...searchOptions,
                searchQuery: intentSpec?.searchQuery ?? intentSpec?.topic ?? chatRouted?.searchQuery,
              }).finally(() => measurement?.stage({ searchMs: performance.now() - searchStartedAt }))
            : Promise.resolve(undefined);

          const [requiredSearch, relatedKnowledge] = await Promise.all([searchPromise, knowledgePromise])
            .finally(() => stopKnowledge.abort());
          measurement?.stage({
            webSearchUsed: Boolean(requiredSearch?.usedWebSearch),
            webCacheHit: Boolean(requiredSearch?.webCacheHit),
            mediaSearchUsed: Boolean(requiredSearch?.usedImageSearch || requiredSearch?.pendingMediaSearch),
            mediaCacheHit: Boolean(requiredSearch?.mediaCacheHit),
          });
          if (requiredSearch?.pendingMediaSearch) {
            void requiredSearch.pendingMediaSearch.then((mediaOutcome) => {
              measurement?.stage({
                imageSearchMs: mediaOutcome.durationMs ?? -1,
                mediaCacheHit: Boolean(mediaOutcome.cacheHit),
              });
            }).catch(() => {});
          }
          if (requiredSearch) {
            measurement?.intent({ groundingUsed: "web_search" });
          } else if (skipWebSearchForUserSources && !status.isMock) {
            const isNonZh = Boolean(req.locale && !isChineseLocale(req.locale));
            emit("step", {
              id: "sources-only",
              phase: "analyze",
              status: "done",
              title: isNonZh
                ? "Grounded in provided sources only (skipped public web search)"
                : "已启用仅基于所选材料模式（未发起公网搜索）",
            });
          }

          if (status.isMock) {
            measurement?.intent({ groundingUsed: req.sourcePassages?.length ? "user_sources" : "none" });
            await runMockAiStream({ ...req, intentSpec }, emit, signal);
          } else {
            const searchResult = requiredSearch ?? {
              sources: [],
              images: [],
              usedWebSearch: false,
              degraded: isPitchGapResearch,
              ...(isPitchGapResearch ? { degradeReason: "unconfigured" } : {}),
            };
            signal.throwIfAborted();
            measurement?.intent({
              groundingUsed: searchResult.usedWebSearch
                ? "web_search"
                : searchResult.degraded
                  ? "degraded"
                  : req.sourcePassages?.length
                    ? "user_sources"
                    : "none",
            });
            if (isPitchGapResearch && !searchResult.sources.length) {
              requiredSearch?.cancelPendingMediaSearch?.();
              const reason = searchResult.degradeReason ?? "no_results";
              const gap = buildDegradedPitchGapResult(req, reason, searchResult.usedWebSearch);
              emit("pitch_gap_result", gap);
              emit("done", { summary: gap.caveat, appliedCount: 1 });
            } else {
              const wantsPitchVisualWebEnrichment =
                (req.intent === "pitch_synthesize" || req.intent === "pitch_slide_op") &&
                (req.pitchPayload?.intent.groundingMode === "opt_in_web" || searchResult.images.length > 0);
              let mergedSearchSources = searchResult.sources;
              let mergedSearchImages = searchResult.images;
              let passPendingMediaSearch = !isPitchAiIntent(req.intent) && Boolean(requiredSearch?.pendingMediaSearch);

              if (isPitchAiIntent(req.intent)) {
                if (wantsPitchVisualWebEnrichment && requiredSearch?.pendingMediaSearch) {
                  // Wait briefly (up to 6s) for parallel Grok image search so Pitch synthesis receives verified imagery
                  // without blocking indefinitely when image search is slow.
                  const mediaGraceMs = 6_000;
                  const mediaOutcome = await optionalWithinBudget(requiredSearch.pendingMediaSearch, signal, mediaGraceMs);
                  if (mediaOutcome) {
                    if (mediaOutcome.images.length > 0) {
                      const seenImg = new Set(mergedSearchImages.map((img) => img.imageUrl));
                      mergedSearchImages = [
                        ...mergedSearchImages,
                        ...mediaOutcome.images.filter((img) => !seenImg.has(img.imageUrl)),
                      ].slice(0, 16);
                    }
                    if (mediaOutcome.sources.length > 0) {
                      const seenSrc = new Set(mergedSearchSources.map((s) => s.url));
                      mergedSearchSources = [
                        ...mergedSearchSources,
                        ...mediaOutcome.sources.filter((s) => !seenSrc.has(s.url)),
                      ].slice(0, 12);
                    }
                  } else {
                    requiredSearch.cancelPendingMediaSearch?.();
                  }
                } else {
                  // Outline / map-only / gap-research turns do not wait on background image search.
                  requiredSearch?.cancelPendingMediaSearch?.();
                }
              } else if (
                req.intent === "chat" &&
                chatRouted?.chatMode === "media_request" &&
                requiredSearch?.pendingMediaSearch
              ) {
                // When the user explicitly asks to add/find images in chat, wait within a bounded grace
                // budget for parallel Grok media search BEFORE calling the primary chat model so GPT
                // sees the verified image URLs, emits accurate multi-node `setImage` ops, and gives an
                // honest reply instead of claiming no images exist before a late attachment arrives.
                const mediaOutcome = await optionalWithinBudget(
                  requiredSearch.pendingMediaSearch,
                  signal,
                  CHAT_MEDIA_REQUEST_GRACE_MS,
                );
                signal.throwIfAborted();
                if (mediaOutcome) {
                  passPendingMediaSearch = false;
                  if (mediaOutcome.images.length > 0) {
                    const seenImg = new Set(mergedSearchImages.map((img) => img.imageUrl));
                    mergedSearchImages = [
                      ...mergedSearchImages,
                      ...mediaOutcome.images.filter((img) => !seenImg.has(img.imageUrl)),
                    ].slice(0, 16);
                  }
                  if (mediaOutcome.sources.length > 0) {
                    const seenSrc = new Set(mergedSearchSources.map((s) => s.url));
                    mergedSearchSources = [
                      ...mergedSearchSources,
                      ...mediaOutcome.sources.filter((s) => !seenSrc.has(s.url)),
                    ].slice(0, 12);
                  }
                }
                // If timed out before settling, keep `pendingMediaSearch` alive so `runProOpenAiStream`
                // can still reconcile late-arriving verified relevant images safely.
              }

              const providerStartedAt = performance.now();
              try {
                await runProOpenAiStream(
                  env,
                  {
                    ...req,
                    searchResults: mergedSearchSources,
                    usedWebSearch: searchResult.usedWebSearch,
                    ...(mergedSearchImages.length > 0 ? { searchImages: mergedSearchImages } : {}),
                    ...(searchResult.researchBrief ? { researchBrief: searchResult.researchBrief } : {}),
                    ...(passPendingMediaSearch && requiredSearch?.pendingMediaSearch
                      ? {
                          pendingMediaSearch: requiredSearch.pendingMediaSearch,
                          cancelPendingMediaSearch: requiredSearch.cancelPendingMediaSearch,
                        }
                      : {}),
                    intentSpec,
                    ...(relatedKnowledge.length > 0 ? { relatedKnowledge } : {}),
                    ...(chatRouted
                      ? {
                          chatMode: chatRouted.chatMode,
                          preferCriticSpecialist: chatRouted.preferCriticSpecialist,
                        }
                      : {}),
                  },
                  emit,
                  signal,
                  observeText,
                  (stage) => measurement?.stage(stage),
                );
              } finally {
                measurement?.stage({ providerMs: performance.now() - providerStartedAt });
                requiredSearch?.cancelPendingMediaSearch?.();
              }
            }
          }
          if (!completed) signal.throwIfAborted();
          outcome = completed ? "completed" : "upstream_error";
        } catch (err) {
          const code = err instanceof AiGenerationError ? err.code : "UPSTREAM_ERROR";
          outcome = completed ? "completed" : signal.aborted ? "cancelled"
            : code === "UPSTREAM_TIMEOUT" ? "timeout" : code === "INVALID_OUTPUT" ? "invalid_output" : "upstream_error";
          // Refund failed requests and pre-output cancellations, but do not refund client disconnects
          // after substantive model output (map patches, commands, pitch slides, or message text) was delivered.
          if (!completed && (!signal.aborted || !deliveredSubstantiveOutput)) {
            await refundOnce();
          }
          if (!signal.aborted) {
            const isNonZh = Boolean(req.locale && !isChineseLocale(req.locale));
            const msg = err instanceof RequiredWebSearchError
              ? isNonZh ? "Web search did not complete. Please retry to generate." : "联网检索未完成，已停止生成，请重试。"
              : code === "INVALID_OUTPUT"
                ? isNonZh ? "The model response was invalid or too large. Please narrow the request and retry." : "模型输出无效或过大，请缩小问题后重试。"
                : code === "UPSTREAM_TIMEOUT"
                  ? isNonZh ? "AI generation timed out. Please try again." : "AI 生成超时，请稍后重试。"
                  : isNonZh ? "AI generation failed. Please try again later." : "AI 服务生成失败，请稍后重试。";
            emit("error", { code, message: msg });
          }
        } finally {
          measurement?.finish(outcome, modelOutputBytes);
          clearInterval(heartbeat);
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // stream already cancelled
            }
          }
        }
      })();
      ctx?.waitUntil(generation);
    },
    cancel() {
      abortController.abort();
      return generation;
    },
  });

  const headers = securityHeaders({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });

  return new Response(stream, { status: 200, headers });
}
