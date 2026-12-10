import { isChineseLocale } from "@mindmap/core/i18n";
import type { StreamEmit, WorkerAiRequest } from "./ai-providers.js";
import { readJson } from "./http.js";

const MAX_SOURCES = 5;
const TAVILY_RECALL_RESULTS = 10;
const TAVILY_FOLLOWUP_RESULTS = 5;
const MAX_DESCRIPTION_CHARS = 1_000;
const MONTHLY_SEARCH_LIMIT = 1_000;
const USER_DAILY_SEARCH_LIMIT = 20;
const SEARCH_TIMEOUT_MS = 12_000;
const TAVILY_CACHE_TTL_SECONDS = 15 * 60;
const IN_MAP_SHORTCUT_INTENTS = new Set<WorkerAiRequest["intent"]>([
  "restyle",
  "cluster",
  "summarize",
  "pitch_outline",
  "pitch_synthesize",
  "pitch_slide_op",
]);

const LOW_SIGNAL_DOMAINS = [
  "blog.csdn.net",
  "baijiahao.baidu.com",
  "wenku.baidu.com",
  "jb51.net",
  "jianshu.com",
  "360doc.com",
  "docin.com",
  "book118.com",
  "w3cschool.cn",
  "runoob.com",
] as const;

const TWO_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.cn", "org.cn", "net.cn", "gov.cn", "edu.cn",
  "co.jp", "or.jp", "ne.jp", "ac.jp", "go.jp",
  "com.au", "org.au", "edu.au", "gov.au",
  "com.hk", "edu.hk", "gov.hk",
  "com.tw", "org.tw", "edu.tw", "gov.tw",
  "co.kr", "or.kr", "go.kr", "ac.kr",
  "com.sg", "org.sg", "edu.sg", "gov.sg",
  "com.br", "org.br", "gov.br",
  "co.in", "org.in", "gov.in", "ac.in",
]);

const DOCS_SUBDOMAIN_RE = /^(?:docs?|developers?|dev|api|learn|help|support|reference|spec|specs|manual|handbook|wiki|guides?)\./i;
const DOCS_PATH_RE = /\/(?:docs?|documentation|reference|api|guide|guides|manual|handbook|spec|specs|learn|changelog|release-notes|pricing|features)(?:\/|$)/i;
const OFFICIAL_TLD_RE = /\.(?:gov|edu|int)(?:\.[a-z]{2})?$/i;

const OFFICIAL_STANDARD_HOSTS = new Set([
  "w3.org",
  "ietf.org",
  "datatracker.ietf.org",
  "rfc-editor.org",
  "iso.org",
  "who.int",
  "unicode.org",
  "tc39.es",
]);

const AUTHORITATIVE_DOCS_HOSTS = new Set([
  "developer.mozilla.org",
  "learn.microsoft.com",
  "docs.aws.amazon.com",
  "cloud.google.com",
  "developers.cloudflare.com",
  "docs.github.com",
  "nodejs.org",
  "python.org",
  "typescriptlang.org",
  "react.dev",
  "vuejs.org",
  "vitejs.dev",
  "nextjs.org",
  "kubernetes.io",
  "postgresql.org",
  "sqlite.org",
  "platform.openai.com",
  "docs.anthropic.com",
  "docs.tavily.com",
]);

const COMMUNITY_HOSTS = new Set([
  "stackoverflow.com",
  "stackexchange.com",
  "reddit.com",
  "zhihu.com",
  "zhuanlan.zhihu.com",
  "medium.com",
  "dev.to",
  "juejin.cn",
  "v2ex.com",
  "quora.com",
  "news.ycombinator.com",
  "substack.com",
  "cnblogs.com",
  "segmentfault.com",
  "51cto.com",
  "csdn.net",
  "blog.csdn.net",
  "jianshu.com",
  "toutiao.com",
  "youtube.com",
  "bilibili.com",
]);

const ENTITY_STOPWORDS = new Set([
  "the", "and", "for", "with", "about", "from", "into", "over", "under", "that", "this", "these", "those",
  "what", "when", "where", "which", "who", "whom", "whose", "why", "how", "can", "could", "would", "should",
  "will", "shall", "may", "might", "must", "need", "help", "please", "draw", "create", "make", "build",
  "generate", "design", "write", "explain", "summarize", "summary", "outline", "mind", "map", "mindmap",
  "plan", "pro", "free", "new", "best", "top", "compare", "comparison", "overview", "guide", "tutorial",
  "features", "feature", "pricing", "price", "official", "website", "site", "docs", "doc", "documentation",
  "reference", "api", "sdk", "cli", "spec", "specification", "changelog", "release", "notes", "version",
  "expand", "subtopics", "subtopic", "topic", "topics", "branch", "branches", "node", "nodes", "rename",
  "layout", "theme", "palette", "style", "english", "chinese", "japanese", "french", "spanish", "german",
  "korean", "http", "https", "www", "com", "org", "net", "io", "dev", "app",
]);

const OFFICIAL_INTENT_RE = /(?:官网|官方|官方文档|文档|白皮书|手册|规范|标准|定价|价格|收费|套餐|版本|发布说明|更新日志|\b(?:official|documentation|docs|reference|spec(?:ification)?|changelog|release\s+notes|pricing|api|sdk|cli)\b)/iu;
const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u;
const PURE_STYLE_ZH_RE = /^(?:请)?(?:帮我)?(?:把(?:这张|当前)?(?:导图|画布)?)?(?:切换|换|改|调整)(?:成|为)?(?:思维导图|逻辑图|组织结构图?|括号图|时间轴|鱼骨图|树型?表格|矩阵图|极光|暖纸|霓虹|森林|彩虹|配色|主题|布局|结构)[^？?]*[。！!]?$/u;
const PURE_STYLE_EN_RE = /^(?:please\s+)?(?:switch|change|set|apply)\s+(?:the\s+)?(?:canvas\s+|map\s+)?(?:layout|structure|palette|theme|style)(?:\s+to)?\s+[\w\s-]{1,40}[.!]?$/i;
const VALID_SOURCE_TYPES = new Set<SearchSourceType>(["official", "docs", "community", "web"]);

class SearchQuotaReached extends Error {}

export type SearchSourceType = "official" | "docs" | "community" | "web";

export interface SearchSource {
  title: string;
  url: string;
  domain: string;
  sourceType: SearchSourceType;
  description?: string;
}

export interface SearchSourceContext {
  entityTokens?: string[];
  promptDomains?: string[];
  maxSources?: number;
  singleDomainTarget?: boolean;
}

export interface SearchPlan {
  query: string;
  promptDomains: string[];
  entityTokens: string[];
  officialIntent: boolean;
}

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function parseRootDomain(hostname: string): { rootDomain: string; primaryLabel: string; labels: string[] } {
  const host = normalizeHost(hostname);
  const labels = host.split(".").filter(Boolean);
  if (labels.length >= 3 && TWO_PART_TLDS.has(labels.slice(-2).join("."))) {
    return {
      rootDomain: labels.slice(-3).join("."),
      primaryLabel: labels[labels.length - 3],
      labels,
    };
  }
  if (labels.length >= 2) {
    return {
      rootDomain: labels.slice(-2).join("."),
      primaryLabel: labels[labels.length - 2],
      labels,
    };
  }
  return { rootDomain: host, primaryLabel: host, labels };
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function extractPromptDomains(text: string): string[] {
  const domains: string[] = [];
  const seen = new Set<string>();
  const addDomain = (rawHost: string) => {
    const host = normalizeHost(rawHost.replace(/[),.;:!?]+$/, ""));
    if (!host || !host.includes(".") || host.length > 120 || seen.has(host)) return;
    seen.add(host);
    domains.push(host);
  };

  for (const match of text.matchAll(/https?:\/\/[^\s"'<>)\]}]+/gi)) {
    const candidate = match[0].replace(/[),.;:!?]+$/, "");
    if (!URL.canParse(candidate)) continue;
    const parsed = new URL(candidate);
    if (["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password) {
      addDomain(parsed.hostname);
    }
  }

  const withoutUrls = text.replace(/https?:\/\/[^\s"'<>)\]}]+/gi, " ");
  for (const match of withoutUrls.matchAll(/\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com|org|net|io|dev|ai|app|cloud|gov|edu|cn|co|uk|jp|de|fr|sh|so|me|tech))\b/gi)) {
    addDomain(match[1]);
  }
  return domains.slice(0, 5);
}

export function cleanSearchQuery(raw: string): string {
  const original = raw.trim().replace(/\s+/gu, " ");
  if (!original) return "";

  let cleaned = original
    // Strip Chinese mind-map wrapper phrasing while keeping the core subject intact.
    .replace(/^(?:请|麻烦|能不能|可以)?(?:帮我|给我|替我)?(?:画一张|画一个|绘制一张|绘制一个|画|生成一张|生成一个|生成|做一张|做一个|创建一张|创建一个|整理一下|整理|梳理一下|梳理|总结一下|总结|分析一下|介绍一下)(?:关于)?\s*/u, "")
    .replace(/\s*(?:的)?(?:思维导图|脑图|导图|大纲|结构图|鱼骨图|时间轴)\s*[。？?！!]*$/u, "")
    // Strip English mind-map wrapper phrasing.
    .replace(/^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|help\s+me\s+)?(?:draw|create|generate|build|make|design)\s+(?:a\s+|an\s+)?(?:mind\s*map|map|diagram|outline)\s+(?:about|of|for|on)\s+/i, "")
    .replace(/[？?！!。]+$/u, "")
    .trim();

  if (cleaned.length < 2) cleaned = original;
  return cleaned.slice(0, 256);
}

export function extractEntityTokens(text: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const hasCjk = CJK_RE.test(text);

  const pushToken = (rawToken: string) => {
    const clean = normalizeToken(rawToken);
    if (clean.length < 2 || ENTITY_STOPWORDS.has(clean) || seen.has(clean)) return;
    seen.add(clean);
    tokens.push(clean);
  };

  for (const match of text.matchAll(/[「《"“]([^」》"”]{2,40})[」》"”]/gu)) {
    const inner = match[1].trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._ -]{1,39}$/.test(inner)) {
      for (const part of inner.split(/\s+/)) pushToken(part);
    }
  }

  const withoutUrls = text.replace(/https?:\/\/[^\s"'<>)\]}]+/gi, " ");
  for (const match of withoutUrls.matchAll(/\b[A-Za-z][A-Za-z0-9.+-]{1,31}\b/g)) {
    const token = match[0];
    const lower = token.toLowerCase();
    if (ENTITY_STOPWORDS.has(lower) || ENTITY_STOPWORDS.has(normalizeToken(token))) continue;
    const isProperOrTech =
      /[A-Z]/.test(token) ||
      /[0-9]/.test(token) ||
      token.includes(".") ||
      token.includes("+") ||
      hasCjk;
    if (isProperOrTech) pushToken(token);
  }

  return tokens.slice(0, 8);
}

function resolveRawSearchText(req: WorkerAiRequest): string {
  let text = req.prompt;
  if (!text) {
    const pending = [req.context?.outline];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== "object") continue;
      if ("id" in node && node.id === req.targetTopicId && "title" in node && typeof node.title === "string") {
        text = node.title;
        break;
      }
      if ("children" in node && Array.isArray(node.children)) {
        for (const child of node.children) pending.push(child);
      }
    }
  }
  return text.trim().replace(/\s+/gu, " ").slice(0, 256);
}

export function buildSearchPlan(req: WorkerAiRequest): SearchPlan {
  const rawText = resolveRawSearchText(req);
  const promptDomains = extractPromptDomains(rawText);
  const query = cleanSearchQuery(rawText);
  const entityTokens = extractEntityTokens(query);
  const officialIntent = OFFICIAL_INTENT_RE.test(rawText) || promptDomains.length > 0;
  return { query, promptDomains, entityTokens, officialIntent };
}

function isPureInMapRequest(req: WorkerAiRequest): boolean {
  // Pitch pipeline operates strictly on the mindmap digest + user context (never mandatory Tavily pre-search).
  if (req.intent === "pitch_outline" || req.intent === "pitch_synthesize" || req.intent === "pitch_slide_op") {
    return true;
  }
  // Pure structural/visual shortcuts without an explicit written question operate only on the existing map.
  if (IN_MAP_SHORTCUT_INTENTS.has(req.intent) && !req.prompt) {
    return true;
  }
  const prompt = req.prompt.trim();
  if (!prompt) return false;
  if (extractPromptDomains(prompt).length > 0 || OFFICIAL_INTENT_RE.test(prompt)) return false;
  if (req.intent === "restyle" && prompt.length <= 80) {
    return true;
  }
  if (req.intent === "chat" && req.context?.outline && (PURE_STYLE_ZH_RE.test(prompt) || PURE_STYLE_EN_RE.test(prompt))) {
    return true;
  }
  return false;
}

function matchesEntityDomain(
  hostname: string,
  pathname: string,
  entityTokens: string[],
): boolean {
  if (!entityTokens.length) return false;
  const { rootDomain, primaryLabel, labels } = parseRootDomain(hostname);
  const cleanPrimary = normalizeToken(primaryLabel);

  for (const token of entityTokens) {
    if (token.length < 3 && token !== cleanPrimary) continue;
    if (cleanPrimary === token) return true;
    if (token.length >= 4 && cleanPrimary.length >= 4 && (cleanPrimary.startsWith(token) || token.startsWith(cleanPrimary))) {
      return true;
    }
    // Check official GitHub org/repo pages such as github.com/cloudflare/...
    if (rootDomain === "github.com") {
      const firstSegment = normalizeToken(pathname.split("/").filter(Boolean)[0] ?? "");
      if (firstSegment && firstSegment === token) return true;
    }
    // Check product subdomains on non-community hosts (e.g. cloudflare.pages.dev or docs.foo.com)
    if (!COMMUNITY_HOSTS.has(hostname) && !COMMUNITY_HOSTS.has(rootDomain)) {
      if (labels.some((label) => normalizeToken(label) === token)) return true;
    }
  }
  return false;
}

function hasDocsSubdomain(hostname: string): boolean {
  const host = normalizeHost(hostname);
  const { rootDomain } = parseRootDomain(host);
  return host !== rootDomain && DOCS_SUBDOMAIN_RE.test(host);
}

export function classifySearchSource(
  url: URL,
  context: Pick<SearchSourceContext, "entityTokens" | "promptDomains"> = {},
): SearchSourceType {
  const hostname = normalizeHost(url.hostname);
  const { rootDomain } = parseRootDomain(hostname);
  const promptDomains = context.promptDomains ?? [];
  const entityTokens = context.entityTokens ?? [];

  if (promptDomains.some((d) => hostname === d || hostname.endsWith(`.${d}`))) {
    return "official";
  }
  if (OFFICIAL_TLD_RE.test(hostname) || OFFICIAL_STANDARD_HOSTS.has(hostname) || OFFICIAL_STANDARD_HOSTS.has(rootDomain)) {
    return "official";
  }
  if (matchesEntityDomain(hostname, url.pathname, entityTokens)) {
    return "official";
  }
  if (COMMUNITY_HOSTS.has(hostname) || COMMUNITY_HOSTS.has(rootDomain)) {
    return "community";
  }
  if (
    AUTHORITATIVE_DOCS_HOSTS.has(hostname) ||
    hasDocsSubdomain(hostname) ||
    DOCS_PATH_RE.test(url.pathname)
  ) {
    return "docs";
  }
  return "web";
}

function isDeepOfficialOrDocs(source: SearchSource): boolean {
  if (source.sourceType !== "official" && source.sourceType !== "docs") return false;
  if (!URL.canParse(source.url)) return false;
  const parsed = new URL(source.url);
  return parsed.pathname.length > 1 || hasDocsSubdomain(parsed.hostname);
}

function scoreCandidate(
  source: SearchSource,
  parsedUrl: URL,
  rawScore: number | undefined,
  index: number,
  total: number,
): number {
  const hostname = normalizeHost(parsedUrl.hostname);
  const relevance = typeof rawScore === "number" && Number.isFinite(rawScore)
    ? Math.max(0, Math.min(1, rawScore))
    : Math.max(0, 1 - index / Math.max(total, 1)) * 0.6;

  let authority = 0;
  if (source.sourceType === "official") {
    authority += 0.55;
    if (hasDocsSubdomain(hostname) || DOCS_PATH_RE.test(parsedUrl.pathname)) {
      authority += 0.18;
    } else if (parsedUrl.pathname === "/" || parsedUrl.pathname === "") {
      authority -= 0.06;
    }
  } else if (source.sourceType === "docs") {
    authority += 0.30;
    if (hasDocsSubdomain(hostname)) authority += 0.08;
  } else if (source.sourceType === "community") {
    authority -= 0.18;
  }

  if (source.description && source.description.length >= 160) {
    authority += 0.04;
  }
  return relevance + authority;
}

export function normalizeSearchSources(
  items: unknown[],
  context: SearchSourceContext = {},
): SearchSource[] {
  const limit = context.maxSources ?? MAX_SOURCES;
  const candidates: Array<{ source: SearchSource; score: number; index: number; host: string }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object" || !("url" in item) || typeof item.url !== "string" || item.url.length > 1024) continue;
    const url = URL.canParse(item.url) ? new URL(item.url) : null;
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
    url.hash = "";
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    const domain = normalizeHost(url.hostname);
    const title = "title" in item && typeof item.title === "string" ? item.title.trim().slice(0, 160) : "";
    const description = "content" in item && typeof item.content === "string" ? item.content.trim().slice(0, MAX_DESCRIPTION_CHARS) : "";
    const explicitType = "sourceType" in item && typeof item.sourceType === "string" && VALID_SOURCE_TYPES.has(item.sourceType as SearchSourceType)
      ? (item.sourceType as SearchSourceType)
      : undefined;
    const sourceType = explicitType ?? classifySearchSource(url, context);
    const rawScore = "score" in item && typeof item.score === "number" ? item.score : undefined;

    const source: SearchSource = {
      title: title || domain,
      url: url.href,
      domain,
      sourceType,
      ...(description && { description }),
    };
    candidates.push({
      source,
      score: scoreCandidate(source, url, rawScore, i, items.length),
      index: i,
      host: domain,
    });
  }

  // Keep persisted/caller order untouched when no ranking context is provided and items already fit.
  const shouldRank = Boolean(context.entityTokens?.length || context.promptDomains?.length || candidates.length > limit || candidates.some((c) => c.source.sourceType !== "web"));
  if (shouldRank) {
    candidates.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  }

  const maxPerHost = context.singleDomainTarget ? limit : 3;
  const hostCounts = new Map<string, number>();
  const selected: SearchSource[] = [];
  for (const candidate of candidates) {
    const used = hostCounts.get(candidate.host) ?? 0;
    if (used >= maxPerHost) continue;
    hostCounts.set(candidate.host, used + 1);
    selected.push(candidate.source);
    if (selected.length === limit) break;
  }
  return selected;
}

function buildExcludeDomains(plan: SearchPlan): string[] {
  const excluded: string[] = [];
  for (const host of LOW_SIGNAL_DOMAINS) {
    const { rootDomain, primaryLabel } = parseRootDomain(host);
    const mentionedInPrompt =
      plan.promptDomains.some((d) => d === host || d === rootDomain) ||
      plan.entityTokens.some((t) => t === normalizeToken(primaryLabel));
    if (!mentionedInPrompt) excluded.push(host);
  }
  return excluded;
}

function findOfficialDomainCandidate(sources: SearchSource[], entityTokens: string[]): string | null {
  if (!entityTokens.length) return null;
  for (const source of sources) {
    if (source.sourceType !== "official") continue;
    if (!URL.canParse(source.url)) continue;
    const { rootDomain } = parseRootDomain(new URL(source.url).hostname);
    if (rootDomain && rootDomain !== "github.com" && !COMMUNITY_HOSTS.has(rootDomain)) {
      return rootDomain;
    }
  }
  return null;
}

function getDefaultEdgeCache(): Cache | null {
  try {
    return typeof caches !== "undefined" && "default" in caches
      ? (caches as unknown as { default: Cache }).default
      : null;
  } catch {
    return null;
  }
}

function normalizeCacheValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.trim().replace(/\s+/gu, " ").toLowerCase();
  }
  if (Array.isArray(value)) {
    const normalized = value.map(normalizeCacheValue);
    if (normalized.every((item) => typeof item === "string")) {
      return [...(normalized as string[])].sort();
    }
    return normalized;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) out[key] = normalizeCacheValue(val);
    }
    return out;
  }
  return value;
}

async function tavilyCacheRequest(payload: Record<string, unknown>): Promise<Request> {
  const canonical = JSON.stringify(normalizeCacheValue(payload));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return new Request(`https://edge-cache.loomind.internal/tavily-search/${hex}`);
}

async function reserveSearchCredit(env: Env, subject?: string): Promise<void> {
  if (subject) {
    const userBucket = `search:tavily:user:${subject}`;
    const [, userUpdate, monthlyReservation] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, date('now'), 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(userBucket),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro' AND request_count < ?
           AND COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'search:tavily' AND day_utc = date('now', 'start of month') AND tier = 'pro'), 0) < ?
         RETURNING request_count AS count`,
      ).bind(userBucket, USER_DAILY_SEARCH_LIMIT, MONTHLY_SEARCH_LIMIT),
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         SELECT 'search:tavily', date('now', 'start of month'), 'pro', 1
         WHERE COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro'), 0) <= ?
           AND COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro'), 0) > 0
         ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET request_count = request_count + 1,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE request_count < ?`,
      ).bind(userBucket, USER_DAILY_SEARCH_LIMIT, userBucket, MONTHLY_SEARCH_LIMIT),
    ]);
    const userRows = (userUpdate as { results?: Array<{ count: number }> }).results ?? [];
    if (userRows.length === 0) {
      if (monthlyReservation.meta.changes) {
        await env.DB.prepare(
          `UPDATE ai_usage_daily SET request_count = MAX(0, request_count - 1) WHERE bucket_key = 'search:tavily' AND day_utc = date('now', 'start of month') AND tier = 'pro'`,
        ).run().catch(() => undefined);
      }
      throw new SearchQuotaReached();
    }
    if (!monthlyReservation.meta.changes) {
      await env.DB.prepare(
        `UPDATE ai_usage_daily SET request_count = MAX(0, request_count - 1) WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro'`,
      ).bind(userBucket).run().catch(() => undefined);
      throw new SearchQuotaReached();
    }
    return;
  }

  const reservation = await env.DB.prepare(`INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
    VALUES ('search:tavily', date('now', 'start of month'), 'pro', 1)
    ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET request_count = request_count + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE request_count < ?`)
    .bind(MONTHLY_SEARCH_LIMIT).run();
  if (!reservation.meta.changes) throw new SearchQuotaReached();
}

async function executeTavilyQuery(
  env: Env,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  subject?: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<unknown[]> {
  const apiKey = env.TAVILY_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing Tavily API key");

  const cache = getDefaultEdgeCache();
  let cacheKey: Request | null = null;
  if (cache) {
    try {
      cacheKey = await tavilyCacheRequest(payload);
      const cached = await cache.match(cacheKey);
      if (cached) {
        const parsed = await cached.json().catch(() => null);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Cache lookup is best-effort; proceed to live search.
    }
  }

  await reserveSearchCredit(env, subject);
  signal.throwIfAborted();
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 432 || response.status === 433) throw new SearchQuotaReached();
    throw new Error(`Tavily HTTP ${response.status}`);
  }
  const data = await readJson(response, 256 * 1024, "Web search response too large", signal);
  if (!data || typeof data !== "object" || !("results" in data) || !Array.isArray(data.results)) {
    throw new Error("Invalid web search response");
  }
  if (cache && cacheKey) {
    const cacheResponse = new Response(JSON.stringify(data.results), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${TAVILY_CACHE_TTL_SECONDS}`,
      },
    });
    const write = cache.put(cacheKey, cacheResponse).catch(() => undefined);
    if (ctx) ctx.waitUntil(write);
    else await write;
  }
  return data.results;
}

async function fetchSources(
  env: Env,
  plan: SearchPlan,
  signal: AbortSignal,
  subject?: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<SearchSource[]> {
  const excludeDomains = buildExcludeDomains(plan);
  const firstPayload: Record<string, unknown> = {
    query: plan.query,
    search_depth: "basic",
    auto_parameters: false,
    max_results: TAVILY_RECALL_RESULTS,
    include_answer: false,
    include_raw_content: false,
    ...(plan.promptDomains.length > 0
      ? { include_domains: plan.promptDomains }
      : excludeDomains.length > 0
        ? { exclude_domains: excludeDomains }
        : {}),
  };

  const firstRaw = await executeTavilyQuery(env, firstPayload, signal, subject, ctx);
  const context: SearchSourceContext = {
    entityTokens: plan.entityTokens,
    promptDomains: plan.promptDomains,
    singleDomainTarget: plan.promptDomains.length === 1,
  };
  const firstRanked = normalizeSearchSources(firstRaw, { ...context, maxSources: TAVILY_RECALL_RESULTS });

  // Optional best-effort pass 2: when official docs are likely relevant and pass 1 lacks deep official pages,
  // target the discovered official root domain (or bias toward official docs) without ever failing the request.
  const deepOfficialCount = firstRanked.filter(isDeepOfficialOrDocs).length;
  const officialDomain = findOfficialDomainCandidate(firstRanked, plan.entityTokens);
  const needsOfficialFollowup =
    plan.promptDomains.length === 0 &&
    deepOfficialCount < 2 &&
    (Boolean(officialDomain) || (plan.officialIntent && firstRanked.filter((s) => s.sourceType === "official" || s.sourceType === "docs").length === 0));

  if (!needsOfficialFollowup) {
    return firstRanked.slice(0, MAX_SOURCES);
  }

  try {
    signal.throwIfAborted();
    const followupPayload: Record<string, unknown> = officialDomain
      ? {
          query: plan.query,
          search_depth: "basic",
          auto_parameters: false,
          max_results: TAVILY_FOLLOWUP_RESULTS,
          include_answer: false,
          include_raw_content: false,
          include_domains: [officialDomain],
        }
      : {
          query: `${plan.query} ${CJK_RE.test(plan.query) && !/[A-Za-z]/.test(plan.query) ? "官网 官方文档" : "official documentation"}`.slice(0, 256),
          search_depth: "basic",
          auto_parameters: false,
          max_results: TAVILY_FOLLOWUP_RESULTS,
          include_answer: false,
          include_raw_content: false,
          ...(excludeDomains.length > 0 ? { exclude_domains: excludeDomains } : {}),
        };

    const secondRaw = await executeTavilyQuery(env, followupPayload, signal, subject, ctx);
    return normalizeSearchSources([...secondRaw, ...firstRaw], {
      ...context,
      maxSources: MAX_SOURCES,
    });
  } catch {
    if (signal.aborted) throw signal.reason;
    return firstRanked.slice(0, MAX_SOURCES);
  }
}

export interface SearchBeforeGenerationOptions {
  /** Authenticated user subject for per-user daily Tavily quota enforcement. */
  subject?: string;
  /** Stage 1 grounding policy. When `"none"` or `"user_sources_only"`, search is skipped without error. */
  groundingPolicy?: "none" | "user_sources_only" | "web_verify";
  /** Optional Stage 1 rewritten search query. */
  searchQuery?: string;
  /** Optional Worker execution context for background cache writes. */
  ctx?: Pick<ExecutionContext, "waitUntil">;
}

export interface SearchBeforeGenerationResult {
  sources: SearchSource[];
  usedWebSearch: boolean;
  degraded: boolean;
  degradeReason?: string;
}

export async function searchBeforeGenerationDetailed(
  env: Env,
  req: WorkerAiRequest,
  emit: StreamEmit,
  signal: AbortSignal,
  options?: SearchBeforeGenerationOptions,
): Promise<SearchBeforeGenerationResult> {
  const isEn = Boolean(req.locale && !isChineseLocale(req.locale));
  signal.throwIfAborted();
  if (isPureInMapRequest(req)) {
    return { sources: [], usedWebSearch: false, degraded: false };
  }

  // Conditional grounding: skip Tavily completely when Stage 1 determines web verification is unnecessary
  if (options?.groundingPolicy === "none" || options?.groundingPolicy === "user_sources_only") {
    return { sources: [], usedWebSearch: false, degraded: false };
  }

  const basePlan = buildSearchPlan(req);
  const query = options?.searchQuery?.trim()
    ? cleanSearchQuery(options.searchQuery)
    : basePlan.query;
  if (!query) {
    return { sources: [], usedWebSearch: false, degraded: false };
  }
  const plan: SearchPlan = {
    ...basePlan,
    query,
    entityTokens: options?.searchQuery ? extractEntityTokens(query) : basePlan.entityTokens,
  };

  const step = { id: "web-search", phase: "search" };

  // Graceful degradation: missing TAVILY_API_KEY or DB never blocks generation (no 503!)
  if (!env.TAVILY_API_KEY?.trim() || !env.DB) {
    const title = isEn
      ? "Web search unavailable; generating from model knowledge & your input"
      : "联网检索暂不可用，已基于模型知识与输入内容生成";
    emit("step", { ...step, status: "done", title, count: 0 });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason: "unconfigured" };
  }

  emit("step", { ...step, status: "running", title: isEn ? "Searching official & web sources…" : "正在优先检索官网与网页资料…", detail: plan.query });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
  let onAbort: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const sources = await Promise.race([fetchSources(env, plan, deadline, options?.subject, options?.ctx), interrupted]);
    deadline.throwIfAborted();
    const count = sources.length;
    const officialCount = sources.filter((s) => s.sourceType === "official" || s.sourceType === "docs").length;
    const title = count
      ? (isEn
        ? `Found ${count} web ${count === 1 ? "source" : "sources"}${officialCount > 0 ? ` (${officialCount} official/docs)` : ""}`
        : `找到 ${count} 个网页来源${officialCount > 0 ? `（含 ${officialCount} 个官方/文档）` : ""}`)
      : (isEn ? "No web sources found; using your input only" : "未找到网页来源，仅依据你的输入继续");
    emit("step", {
      ...step,
      status: "done",
      title,
      count,
      sources: sources.map(({ title, url, domain, sourceType }) => ({ title, url, domain, sourceType })),
    });
    return { sources, usedWebSearch: true, degraded: false };
  } catch (error) {
    signal.throwIfAborted();
    // Graceful degradation on quota exhaustion, timeout, or upstream error — NEVER block generation!
    const degradeReason =
      error instanceof SearchQuotaReached
        ? "quota_reached"
        : deadline.aborted
          ? "timeout"
          : "upstream_error";
    const title =
      degradeReason === "quota_reached"
        ? (isEn
          ? "Web search quota reached; generating from model knowledge & your input"
          : "联网检索额度已用完，已基于模型知识与输入内容继续生成")
        : degradeReason === "timeout"
          ? (isEn
            ? "Web search timed out; generating from model knowledge & your input"
            : "联网检索超时，已基于模型知识与输入内容继续生成")
          : (isEn
            ? "Web search unavailable; generating from model knowledge & your input"
            : "联网检索暂不可用，已基于模型知识与输入内容继续生成");
    emit("step", { ...step, status: "done", title, count: 0 });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason };
  } finally {
    deadline.removeEventListener("abort", onAbort!);
  }
}

export interface PitchGapSearchOptions {
  subject: string;
  query: string;
  maxSearches?: 1 | 2;
  locale?: string;
}

/**
 * Bounded opt-in Tavily search for `pitch_research_gap`.
 * Enforces a hard cap of `<= 2` Tavily calls per request and respects global monthly quota.
 * Never throws on missing API key, quota exhaustion, or timeout — degrades gracefully instead.
 */
export async function searchPitchGapDetailed(
  env: Env,
  options: PitchGapSearchOptions,
  emit: StreamEmit,
  signal: AbortSignal,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<SearchBeforeGenerationResult> {
  const normalizedLocale = options.locale?.trim().toLowerCase() ?? "zh";
  const isEn = normalizedLocale !== "zh" && !normalizedLocale.startsWith("zh-");
  signal.throwIfAborted();
  const cleanQuery = cleanSearchQuery(options.query);
  if (!cleanQuery) {
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason: "empty_query" };
  }

  const step = { id: "pitch-gap-search", phase: "search" };
  if (!env.TAVILY_API_KEY?.trim() || !env.DB) {
    const title = isEn
      ? "Web search is not configured; returning honest gap guidance without web lookup"
      : "联网检索未配置，已返回无联网情况下的缺口核验建议";
    emit("step", { ...step, status: "done", title, count: 0 });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason: "unconfigured" };
  }

  const maxSearches = options.maxSearches === 2 ? 2 : 1;
  const plan: SearchPlan = {
    query: cleanQuery,
    promptDomains: extractPromptDomains(options.query),
    entityTokens: extractEntityTokens(cleanQuery),
    officialIntent: OFFICIAL_INTENT_RE.test(options.query),
  };

  emit("step", {
    ...step,
    status: "running",
    title: isEn ? "Researching evidence gap across web sources…" : "正在检索外部资料以核验缺口…",
    detail: cleanQuery,
  });

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
  let onAbort: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener("abort", onAbort, { once: true });
  });

  try {
    const excludeDomains = buildExcludeDomains(plan);
    const firstPayload: Record<string, unknown> = {
      query: plan.query,
      search_depth: "basic",
      auto_parameters: false,
      max_results: TAVILY_RECALL_RESULTS,
      include_answer: false,
      include_raw_content: false,
      ...(plan.promptDomains.length > 0
        ? { include_domains: plan.promptDomains }
        : excludeDomains.length > 0
          ? { exclude_domains: excludeDomains }
          : {}),
    };

    const runBounded = async (): Promise<SearchSource[]> => {
      const firstRaw = await executeTavilyQuery(env, firstPayload, deadline, options.subject, ctx);
      const context: SearchSourceContext = {
        entityTokens: plan.entityTokens,
        promptDomains: plan.promptDomains,
        singleDomainTarget: plan.promptDomains.length === 1,
      };
      const firstRanked = normalizeSearchSources(firstRaw, { ...context, maxSources: TAVILY_RECALL_RESULTS });
      if (maxSearches < 2 || firstRanked.filter(isDeepOfficialOrDocs).length >= 2) {
        return firstRanked.slice(0, MAX_SOURCES);
      }
      const officialDomain = findOfficialDomainCandidate(firstRanked, plan.entityTokens);
      try {
        deadline.throwIfAborted();
        const secondPayload: Record<string, unknown> = officialDomain
          ? {
              query: plan.query,
              search_depth: "basic",
              auto_parameters: false,
              max_results: TAVILY_FOLLOWUP_RESULTS,
              include_answer: false,
              include_raw_content: false,
              include_domains: [officialDomain],
            }
          : {
              query: `${plan.query} ${CJK_RE.test(plan.query) && !/[A-Za-z]/.test(plan.query) ? "权威 数据 报告" : "benchmark report statistics"}`.slice(0, 256),
              search_depth: "basic",
              auto_parameters: false,
              max_results: TAVILY_FOLLOWUP_RESULTS,
              include_answer: false,
              include_raw_content: false,
              ...(excludeDomains.length > 0 ? { exclude_domains: excludeDomains } : {}),
            };
        const secondRaw = await executeTavilyQuery(env, secondPayload, deadline, options.subject, ctx);
        return normalizeSearchSources([...secondRaw, ...firstRaw], { ...context, maxSources: MAX_SOURCES });
      } catch {
        if (signal.aborted) throw signal.reason;
        return firstRanked.slice(0, MAX_SOURCES);
      }
    };

    const sources = await Promise.race([runBounded(), interrupted]);
    deadline.throwIfAborted();
    emit("step", {
      ...step,
      status: "done",
      title: sources.length > 0
        ? (isEn ? `Found ${sources.length} web source(s) for evidence gap` : `找到 ${sources.length} 个相关网页来源`)
        : (isEn ? "No matching web sources found for this gap" : "未检索到匹配的外部网页来源"),
      count: sources.length,
      sources: sources.map(({ title, url, domain, sourceType }) => ({ title, url, domain, sourceType })),
    });
    return { sources, usedWebSearch: true, degraded: false };
  } catch (error) {
    signal.throwIfAborted();
    const degradeReason =
      error instanceof SearchQuotaReached
        ? "quota_reached"
        : deadline.aborted
          ? "timeout"
          : "upstream_error";
    emit("step", {
      ...step,
      status: "done",
      title: isEn ? "Web search unavailable; returning gap guidance" : "联网检索暂不可用，已降级返回核验建议",
      count: 0,
    });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason };
  } finally {
    deadline.removeEventListener("abort", onAbort!);
  }
}
