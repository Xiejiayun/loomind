import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { isPublicHttpsImageUrl, isPublicWebUrl, normalizeSearchSources } from "./ai-search.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { canViewMindmap, database, mapAccessSql, mindmapPermission } from "./permissions.js";
import { utf8ByteLength } from "./sse.js";
import {
  ClarifyingQuestionSchema,
  MindmapIntentSpecSchema,
  OutlineDraftSchema,
  PivotSuggestionSchema,
} from "../../../packages/ai/src/intent.js";

const MAX_CHAT_BODY = 1024 * 1024;
const MAX_MESSAGES_PER_MAP = 100;
const MAX_BATCH_MESSAGES = 40;
const MAX_MSG_PAYLOAD_BYTES = 64 * 1024;
const MAX_STORED_SEARCH_SOURCES = 20;
const MAX_STORED_SOURCE_DESC_CHARS = 400;
const MAX_STORED_RESEARCH_BRIEF_CHARS = 2_000;
const MAX_STORED_SOURCE_PASSAGES = 24;
const MAX_STORED_PASSAGE_QUOTE_CHARS = 600;
const MSG_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const VALID_PASSAGE_KINDS = new Set(["pdf", "web", "text"]);
const VALID_COVERAGE_STATUSES = new Set(["ok", "empty", "error"]);

function sanitizeStoredSourcePassages(raw: unknown): Array<{
  id: string;
  sourceName: string;
  sourceKind: "pdf" | "web" | "text";
  locator?: string;
  quote: string;
  url?: string;
}> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{
    id: string;
    sourceName: string;
    sourceKind: "pdf" | "web" | "text";
    locator?: string;
    quote: string;
    url?: string;
  }> = [];
  for (let i = 0; i < raw.length && out.length < MAX_STORED_SOURCE_PASSAGES; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const quote = typeof obj.quote === "string" ? obj.quote.trim().slice(0, MAX_STORED_PASSAGE_QUOTE_CHARS) : "";
    if (!quote) continue;
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim().slice(0, 64) : `src-${out.length + 1}`;
    const sourceName = typeof obj.sourceName === "string" && obj.sourceName.trim()
      ? obj.sourceName.trim().slice(0, 120)
      : "Source";
    const sourceKind = typeof obj.sourceKind === "string" && VALID_PASSAGE_KINDS.has(obj.sourceKind)
      ? (obj.sourceKind as "pdf" | "web" | "text")
      : "text";
    const locator = typeof obj.locator === "string" && obj.locator.trim()
      ? obj.locator.trim().slice(0, 80)
      : undefined;
    const rawUrl = typeof obj.url === "string" ? obj.url.trim() : "";
    let url: string | undefined;
    if (rawUrl && isPublicWebUrl(rawUrl)) {
      const parsed = new URL(rawUrl);
      parsed.hash = "";
      url = parsed.href;
    }
    out.push({
      id,
      sourceName,
      sourceKind,
      ...(locator ? { locator } : {}),
      quote,
      ...(url ? { url } : {}),
    });
  }
  return out;
}

function sanitizeStoredAngleCoverage(raw: unknown): Array<{
  angle: string;
  query: string;
  sourceCount: number;
  status: "ok" | "empty" | "error";
}> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ angle: string; query: string; sourceCount: number; status: "ok" | "empty" | "error" }> = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const angle = typeof obj.angle === "string" && obj.angle.trim() ? obj.angle.trim().slice(0, 32) : "";
    const query = typeof obj.query === "string" ? obj.query.trim().slice(0, 180) : "";
    const status = typeof obj.status === "string" && VALID_COVERAGE_STATUSES.has(obj.status)
      ? (obj.status as "ok" | "empty" | "error")
      : null;
    if (!angle || !status) continue;
    const sourceCount = typeof obj.sourceCount === "number" && Number.isFinite(obj.sourceCount)
      ? Math.max(0, Math.floor(obj.sourceCount))
      : 0;
    out.push({ angle, query, sourceCount, status });
  }
  return out;
}

function sanitizeStoredSearchImages(raw: unknown): Array<{
  imageUrl: string;
  sourceUrl?: string;
  title?: string;
  domain: string;
}> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ imageUrl: string; sourceUrl?: string; title?: string; domain: string }> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const imageUrl = typeof obj.imageUrl === "string" ? obj.imageUrl.trim() : "";
    if (!isPublicHttpsImageUrl(imageUrl) || seen.has(imageUrl)) continue;
    seen.add(imageUrl);
    const rawSourceUrl = typeof obj.sourceUrl === "string" ? obj.sourceUrl.trim() : "";
    let sourceUrl: string | undefined;
    if (rawSourceUrl && isPublicWebUrl(rawSourceUrl)) {
      const parsed = new URL(rawSourceUrl);
      parsed.hash = "";
      sourceUrl = parsed.href;
    }
    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim().slice(0, 120) : undefined;
    const domain = new URL(imageUrl).hostname.toLowerCase().replace(/^www\./, "");
    out.push({
      imageUrl,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(title ? { title } : {}),
      domain,
    });
  }
  return out;
}

interface StoredChatRow {
  id: string;
  actor: string;
  role: "user" | "assistant";
  payload: string;
  createdAt: string;
}

function sanitizeIncomingMessage(raw: unknown, actor: string): {
  id: string;
  role: "user" | "assistant";
  payload: string;
  createdAt: string;
} | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!MSG_ID_RE.test(id)) return null;
  const role = obj.role === "user" ? "user" : obj.role === "assistant" ? "assistant" : null;
  if (!role) return null;
  const content = typeof obj.content === "string" ? obj.content.slice(0, 4_000) : "";
  const createdAt =
    typeof obj.createdAt === "string" && obj.createdAt.length <= 40
      ? obj.createdAt
      : new Date().toISOString();

  const clean: Record<string, unknown> = {
    id,
    role,
    content,
    createdAt,
    actor: typeof obj.actor === "string" && obj.actor.trim() ? obj.actor.trim().slice(0, 80) : actor,
  };

  if (typeof obj.sourceTaskId === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(obj.sourceTaskId)) {
    clean.sourceTaskId = obj.sourceTaskId;
  }

  if (typeof obj.contextLabel === "string" && obj.contextLabel.trim()) {
    clean.contextLabel = obj.contextLabel.trim().slice(0, 160);
  }
  if (obj.status === "done" || obj.status === "stopped" || obj.status === "error") {
    clean.status = obj.status;
  }
  if (obj.plan && typeof obj.plan === "object" && !Array.isArray(obj.plan)) {
    const p = obj.plan as Record<string, unknown>;
    const goal = typeof p.goal === "string" ? p.goal.trim().slice(0, 220) : "";
    const approach = typeof p.approach === "string" && p.approach.trim() ? p.approach.trim().slice(0, 280) : undefined;
    const steps = Array.isArray(p.steps)
      ? p.steps
          .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          .map((s) => s.trim().slice(0, 120))
          .slice(0, 8)
      : [];
    if (goal || steps.length > 0) {
      clean.plan = { goal: goal || steps[0] || "", ...(approach ? { approach } : {}), steps };
    }
  }
  if (Array.isArray(obj.steps)) {
    const validPhases = new Set(["analyze", "search", "plan", "execute", "verify"]);
    const validStatuses = new Set(["pending", "running", "done", "error"]);
    const steps = obj.steps
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object" && !Array.isArray(s)))
      .slice(0, 24)
      .map((s, idx) => {
        const sid = typeof s.id === "string" && s.id.trim() ? s.id.trim().slice(0, 80) : `s-${idx}`;
        const phase = typeof s.phase === "string" && validPhases.has(s.phase) ? s.phase : "execute";
        const status = typeof s.status === "string" && validStatuses.has(s.status) ? s.status : "done";
        const title = typeof s.title === "string" ? s.title.trim().slice(0, 160) : "";
        const detail = typeof s.detail === "string" && s.detail.trim() ? s.detail.trim().slice(0, 220) : undefined;
        const topicId = typeof s.topicId === "string" && s.topicId.trim() ? s.topicId.trim().slice(0, 120) : undefined;
        const count = typeof s.count === "number" && Number.isFinite(s.count) ? Math.max(0, Math.floor(s.count)) : undefined;
        const researchBrief =
          phase === "search" && typeof s.researchBrief === "string" && s.researchBrief.trim()
            ? s.researchBrief.trim().slice(0, MAX_STORED_RESEARCH_BRIEF_CHARS)
            : undefined;
        const angleCoverage = phase === "search" ? sanitizeStoredAngleCoverage(s.angleCoverage) : [];
        return {
          id: sid,
          phase,
          title,
          ...(detail ? { detail } : {}),
          status,
          ...(topicId ? { topicId } : {}),
          ...(count !== undefined ? { count } : {}),
          ...(phase === "search" && Array.isArray(s.sources) ? {
            sources: normalizeSearchSources(s.sources, { maxSources: MAX_STORED_SEARCH_SOURCES }).map(
              ({ title, url, domain, sourceType, imageUrl, description, descriptionKind, angle }) => ({
                title,
                url,
                domain,
                sourceType,
                ...(imageUrl ? { imageUrl } : {}),
                ...(description ? { description: description.slice(0, MAX_STORED_SOURCE_DESC_CHARS) } : {}),
                ...(description && descriptionKind ? { descriptionKind } : {}),
                ...(angle ? { angle } : {}),
              }),
            ),
          } : {}),
          ...(phase === "search" && Array.isArray(s.images) ? (() => {
            const images = sanitizeStoredSearchImages(s.images);
            return images.length > 0 ? { images } : {};
          })() : {}),
          ...(researchBrief ? { researchBrief } : {}),
          ...(angleCoverage.length > 0 ? { angleCoverage } : {}),
        };
      })
      .filter((s) => s.title.length > 0);
    if (steps.length > 0) clean.steps = steps;
  }
  if (obj.outcome && typeof obj.outcome === "object" && !Array.isArray(obj.outcome)) {
    const o = obj.outcome as Record<string, unknown>;
    const summary = typeof o.summary === "string" ? o.summary.trim().slice(0, 300) : "";
    const appliedCount = typeof o.appliedCount === "number" && Number.isFinite(o.appliedCount)
      ? Math.max(0, Math.floor(o.appliedCount))
      : 0;
    const rawStats = (o.stats && typeof o.stats === "object" && !Array.isArray(o.stats) ? o.stats : {}) as Record<string, unknown>;
    const stats: Record<string, unknown> = {
      addedNodes: typeof rawStats.addedNodes === "number" && Number.isFinite(rawStats.addedNodes) ? Math.max(0, Math.floor(rawStats.addedNodes)) : 0,
      updatedNodes: typeof rawStats.updatedNodes === "number" && Number.isFinite(rawStats.updatedNodes) ? Math.max(0, Math.floor(rawStats.updatedNodes)) : 0,
    };
    if (typeof rawStats.layoutChanged === "string" && rawStats.layoutChanged.trim()) {
      stats.layoutChanged = rawStats.layoutChanged.trim().slice(0, 40);
    }
    if (typeof rawStats.paletteChanged === "string" && rawStats.paletteChanged.trim()) {
      stats.paletteChanged = rawStats.paletteChanged.trim().slice(0, 40);
    }
    if (typeof rawStats.durationMs === "number" && Number.isFinite(rawStats.durationMs)) {
      stats.durationMs = Math.max(0, Math.floor(rawStats.durationMs));
    }
    const highlights = Array.isArray(o.highlights)
      ? o.highlights
          .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === "object" && !Array.isArray(h)))
          .slice(0, 8)
          .map((h) => ({
            topicId: typeof h.topicId === "string" ? h.topicId.trim().slice(0, 120) : "",
            title: typeof h.title === "string" ? h.title.trim().slice(0, 120) : "",
          }))
          .filter((h) => h.topicId && h.title)
      : [];
    clean.outcome = { summary, appliedCount, stats, highlights };
  }
  if (obj.mutation && typeof obj.mutation === "object" && !Array.isArray(obj.mutation)) {
    const m = obj.mutation as Record<string, unknown>;
    const summary = typeof m.summary === "string" ? m.summary.trim().slice(0, 260) : "";
    const targetTopicId = typeof m.targetTopicId === "string" && m.targetTopicId.trim() ? m.targetTopicId.trim().slice(0, 120) : undefined;
    if (summary) clean.mutation = { summary, ...(targetTopicId ? { targetTopicId } : {}) };
  }
  if (obj.intentSpec && typeof obj.intentSpec === "object" && !Array.isArray(obj.intentSpec)) {
    const parsedSpec = MindmapIntentSpecSchema.safeParse(obj.intentSpec);
    if (parsedSpec.success) {
      clean.intentSpec = parsedSpec.data;
    }
  }
  if (obj.clarification && typeof obj.clarification === "object" && !Array.isArray(obj.clarification)) {
    const c = obj.clarification as Record<string, unknown>;
    const parsedSpec = MindmapIntentSpecSchema.safeParse(c.spec);
    const parsedQuestions = Array.isArray(c.questions)
      ? c.questions.slice(0, 2).flatMap((q) => {
          const r = ClarifyingQuestionSchema.safeParse(q);
          return r.success ? [r.data] : [];
        })
      : [];
    if (parsedSpec.success && parsedQuestions.length > 0) {
      clean.clarification = {
        spec: parsedSpec.data,
        questions: parsedQuestions,
        ...(typeof c.quotaCharged === "boolean" ? { quotaCharged: c.quotaCharged } : {}),
      };
    }
  }
  if (obj.outlineDraft && typeof obj.outlineDraft === "object" && !Array.isArray(obj.outlineDraft)) {
    const d = obj.outlineDraft as Record<string, unknown>;
    const parsedOutline = OutlineDraftSchema.safeParse(d.outline ?? d);
    if (parsedOutline.success) {
      const parsedSpec = d.spec ? MindmapIntentSpecSchema.safeParse(d.spec) : null;
      clean.outlineDraft = parsedSpec?.success
        ? {
            spec: parsedSpec.data,
            outline: parsedOutline.data,
            ...(typeof d.quotaCharged === "boolean" ? { quotaCharged: d.quotaCharged } : {}),
          }
        : parsedOutline.data;
    }
  }
  if (Array.isArray(obj.pivotSuggestions)) {
    const validPivots = obj.pivotSuggestions
      .slice(0, 6)
      .flatMap((item) => {
        const r = PivotSuggestionSchema.safeParse(item);
        return r.success ? [r.data] : [];
      });
    if (validPivots.length > 0) {
      clean.pivotSuggestions = validPivots;
    }
  }

  if (typeof obj.requestPrompt === "string" && obj.requestPrompt.trim()) {
    clean.requestPrompt = obj.requestPrompt.trim().slice(0, 2_000);
  }
  if (typeof obj.requestAction === "string" && obj.requestAction.trim()) {
    clean.requestAction = obj.requestAction.trim().slice(0, 40);
  }
  if (typeof obj.requestTargetTopicId === "string" && obj.requestTargetTopicId.trim()) {
    clean.requestTargetTopicId = obj.requestTargetTopicId.trim().slice(0, 120);
  }
  if (!clean.sourceTaskId && Array.isArray(obj.requestSourcePassages)) {
    const passages = sanitizeStoredSourcePassages(obj.requestSourcePassages);
    if (passages.length > 0) {
      clean.requestSourcePassages = passages;
    }
  }

  let payload = JSON.stringify(clean);
  const fitsBudget = (raw: string) => utf8ByteLength(raw) <= MAX_MSG_PAYLOAD_BYTES;

  if (!fitsBudget(payload)) {
    // Stage 1: trim verbose research briefs & source descriptions while preserving core URLs/titles
    if (Array.isArray(clean.steps)) {
      for (const st of clean.steps as Array<Record<string, unknown>>) {
        if (typeof st.researchBrief === "string" && st.researchBrief.length > 600) {
          st.researchBrief = st.researchBrief.slice(0, 600);
        }
        if (Array.isArray(st.sources)) {
          for (const src of st.sources as Array<Record<string, unknown>>) {
            if (typeof src.description === "string" && src.description.length > 140) {
              src.description = src.description.slice(0, 140);
            }
          }
        }
      }
    }
    payload = JSON.stringify(clean);

    // Stage 2: compact requestSourcePassages quotes, then drop if still over budget
    if (!fitsBudget(payload) && Array.isArray(clean.requestSourcePassages)) {
      clean.requestSourcePassages = (clean.requestSourcePassages as Array<Record<string, unknown>>).map((p) => ({
        ...p,
        quote: typeof p.quote === "string" ? p.quote.slice(0, 240) : "",
      }));
      payload = JSON.stringify(clean);
    }
    if (!fitsBudget(payload) && clean.requestSourcePassages) {
      delete clean.requestSourcePassages;
      payload = JSON.stringify(clean);
    }

    // Stage 3: trim extra image previews & verbose step descriptions while keeping citations intact
    if (!fitsBudget(payload) && Array.isArray(clean.steps)) {
      for (const st of clean.steps as Array<Record<string, unknown>>) {
        delete st.researchBrief;
        if (Array.isArray(st.images) && st.images.length > 6) {
          st.images = st.images.slice(0, 6);
        }
        if (Array.isArray(st.sources)) {
          for (const src of st.sources as Array<Record<string, unknown>>) {
            delete src.description;
            delete src.descriptionKind;
          }
        }
      }
      payload = JSON.stringify(clean);
    }

    // Stage 4: drop low-priority UI metadata (pivotSuggestions, outlineDraft, intentSpec, plan, requestPrompt, proposals)
    if (!fitsBudget(payload)) {
      delete clean.pivotSuggestions;
      delete clean.outlineDraft;
      delete clean.clarification;
      delete clean.intentSpec;
      delete clean.plan;
      delete clean.requestPrompt;
      delete clean.proposals;
      payload = JSON.stringify(clean);
    }

    // Stage 5: drop image previews & non-search steps, retaining search citation URLs + core turn content
    if (!fitsBudget(payload) && Array.isArray(clean.steps)) {
      const searchSteps = (clean.steps as Array<Record<string, unknown>>)
        .filter((st) => st.phase === "search" || Array.isArray(st.sources))
        .map((st) => {
          const compact: Record<string, unknown> = {
            id: st.id,
            phase: st.phase,
            title: st.title,
            status: st.status,
          };
          if (Array.isArray(st.sources)) {
            compact.sources = (st.sources as Array<Record<string, unknown>>).slice(0, 12).map((src) => ({
              title: src.title,
              url: src.url,
              ...(src.domain ? { domain: src.domain } : {}),
              ...(src.sourceType ? { sourceType: src.sourceType } : {}),
            }));
          }
          return compact;
        });
      clean.steps = searchSteps;
      payload = JSON.stringify(clean);
    }

    // Stage 6: last resort — truncate oversized content safely to guarantee the turn is persisted with citations
    if (!fitsBudget(payload) && typeof clean.content === "string" && clean.content.length > 1_200) {
      clean.content = `${clean.content.slice(0, 1_199)}…`;
      payload = JSON.stringify(clean);
    }
    if (!fitsBudget(payload)) {
      delete clean.steps;
      delete clean.outcome;
      payload = JSON.stringify(clean);
    }
  }
  if (!fitsBudget(payload)) return null;
  return { id, role, payload, createdAt };
}

export async function handleAiChat(
  request: Request,
  env: Env,
  subject: string | undefined,
  id: string,
) {
  if (request.method !== "GET" && request.method !== "POST" && request.method !== "DELETE") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST, DELETE" });
  }
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (request.method !== "GET") requireOrigin(request, env);
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);

  if (request.method === "GET") {
    const visible = await canViewMindmap(db, subject, id);
    if (!visible) return json({ messages: [] });
    const rows = await db.prepare(`
      SELECT id, actor, role, payload, created_at AS createdAt
      FROM mindmap_ai_messages
      WHERE mindmap_id = ?
      ORDER BY seq ASC
      LIMIT ?
    `).bind(id, MAX_MESSAGES_PER_MAP).all<StoredChatRow>();
    const messages = rows.results.flatMap((row) => {
      try {
        const parsed = JSON.parse(row.payload) as Record<string, unknown>;
        return [{ ...parsed, id: row.id, role: row.role, actor: parsed.actor ?? row.actor, createdAt: parsed.createdAt ?? row.createdAt }];
      } catch {
        return [];
      }
    });
    return json({ messages });
  }

  const permit = await mindmapPermission(db, subject, id);
  if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");
  if (permit.access !== "owner" && permit.access !== "editor") {
    throw new HttpError(403, "只读协作者不能修改 AI 对话记录。");
  }

  if (request.method === "DELETE") {
    await db.prepare(`
      DELETE FROM mindmap_ai_messages
      WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql(true)})
    `).bind(id, subject, subject, subject, subject).run();
    return json({ cleared: true });
  }

  const body = await readJson(request, MAX_CHAT_BODY, "AI 对话数据过大。");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "无效的 AI 对话请求体。");
  }
  const rawList = (body as { messages?: unknown }).messages;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new HttpError(400, "缺少要保存的消息列表。");
  }

  const sanitized = rawList
    .slice(0, MAX_BATCH_MESSAGES)
    .map((item) => sanitizeIncomingMessage(item, subject))
    .filter((m): m is NonNullable<typeof m> => m !== null);

  if (sanitized.length === 0) {
    throw new HttpError(400, "没有有效的消息可保存。");
  }

  const statements: D1PreparedStatement[] = sanitized.map((msg) =>
    db.prepare(`
      INSERT INTO mindmap_ai_messages (id, mindmap_id, actor, role, payload, created_at)
      SELECT ?, m.id, ?, ?, ?, ? FROM mindmaps m WHERE m.id = ? AND ${mapAccessSql(true)}
      ON CONFLICT(mindmap_id, id) DO UPDATE SET
        payload = excluded.payload
      WHERE mindmap_ai_messages.actor = excluded.actor
    `).bind(msg.id, subject, msg.role, msg.payload, msg.createdAt, id, subject, subject, subject, subject),
  );
  statements.push(
    db.prepare(`
      DELETE FROM mindmap_ai_messages WHERE mindmap_id = ?
        AND EXISTS (SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql(true)})
        AND seq NOT IN (
          SELECT seq FROM mindmap_ai_messages WHERE mindmap_id = ? ORDER BY seq DESC LIMIT ?
        )
    `).bind(id, subject, subject, subject, subject, id, MAX_MESSAGES_PER_MAP),
  );

  const results = await db.batch(statements);
  const saved = results.slice(0, sanitized.length).reduce((total, res) => total + Number(res.meta.changes ?? 0), 0);
  return json({ saved });
}
