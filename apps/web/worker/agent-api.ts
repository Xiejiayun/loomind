import {
  createDocument,
  createSheet,
  createTopic,
  importFromMarkdown,
  LocalImmerSyncAdapter,
  safeParseMindmapDocument,
  validateDocumentInvariants,
  type MindmapDocument,
  type MindmapStructure,
} from "@mindmap/core";
import { applyAiCommandsDetailed } from "../../../packages/ai/src/actions.js";
import {
  AI_LIMITS,
  AiSafeCommandSchema,
  sanitizeAiSafeCommands,
  serializeAiContext,
  type AiSafeCommand,
} from "../../../packages/ai/src/protocol.js";
import { MAP_ID, mapTitle } from "../src/drafts/shared.js";
import { REVIEW_BODY_LIMIT } from "../src/drafts/reviews.js";
import { recordActivity } from "./activity.js";
import { authenticateApiToken } from "./api-tokens.js";
import { replaceCheckpoint } from "./checkpoints.js";
import { pruneOrphanContentBlobs } from "./content-storage.js";
import { packDocument, pruneRevisionsStatements, unpackDocument, writeDocumentStorage } from "./document-storage.js";
import { HttpError, json, readJson } from "./http.js";
import { queryKnowledgeForSubject, syncKnowledgeIndex } from "./knowledge.js";
import { accessibleMindmapsListSql, database, mapAccessSql, mindmapPermission, visibleMindmap } from "./permissions.js";
import { syncPublicLinkKv } from "./public-links.js";

const MAX_REVISIONS_PER_MAP = 20;
const ACTIVE_EDITOR_PRESENCE_TTL_MS = 20_000;

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named/i.test(msg);
}

function parseIfMatchRevision(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const match = /^"?([1-9]\d{0,14})"?$/.exec(trimmed);
  if (!match) throw new HttpError(412, "If-Match 版本号格式无效。");
  return Number(match[1]);
}

const VALID_STRUCTURES = new Set<MindmapStructure>([
  "mindmap", "logic", "org", "brace", "indented", "timeline", "fishbone", "treeTable", "matrix",
]);

const VALID_COMMAND_KINDS = new Set([
  "addChildren",
  "setTitle",
  "setNote",
  "setSummary",
  "setBoundary",
  "setProvenance",
  "setProperties",
  "setStyle",
  "arrangeRootBranches",
  "setBranchStructure",
  "setImage",
]);

function packAgentOutline(doc: MindmapDocument, requestedSheetId?: string | null) {
  const targetSheetId = requestedSheetId?.trim() || doc.activeSheetId;
  const sheet = doc.sheets.find((s) => s.id === targetSheetId);
  if (!sheet) {
    throw new HttpError(422, "指定的工作表不存在。");
  }
  const snapshot = serializeAiContext(doc, sheet.id, null);
  return {
    ...snapshot,
    sheets: doc.sheets.map((s) => ({
      id: s.id,
      title: s.title,
      structure: s.structure,
      active: s.id === doc.activeSheetId,
    })),
  };
}

function validateAndNormalizeAgentOps(rawOps: unknown[]): AiSafeCommand[] {
  if (rawOps.length > AI_LIMITS.MAX_SAFE_COMMANDS) {
    throw new HttpError(422, `单次请求最多支持 ${AI_LIMITS.MAX_SAFE_COMMANDS} 条命令。`);
  }
  const normalized: AiSafeCommand[] = [];
  for (const raw of rawOps) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new HttpError(422, "包含无效的导图命令。");
    }
    const op = raw as Record<string, unknown>;
    const kind = typeof op.kind === "string" ? op.kind.trim() : "";
    if (!VALID_COMMAND_KINDS.has(kind)) {
      throw new HttpError(422, `不支持的 Agent 命令类型: ${kind || "unknown"}`);
    }
    if (kind === "addChildren") {
      if (!Array.isArray(op.items) || op.items.length === 0) {
        throw new HttpError(422, "addChildren 缺少 targetTopicId 或 items。");
      }
      if (op.items.length > 10) {
        throw new HttpError(422, "addChildren 单次最多支持 10 个子节点。");
      }
      const checkNestedChildren = (items: unknown[], depth: number) => {
        for (const item of items) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw new HttpError(422, "addChildren 包含无效的子节点项。");
          }
          const rec = item as Record<string, unknown>;
          if (typeof rec.title !== "string" || !rec.title.trim()) {
            throw new HttpError(422, "addChildren 子节点缺少有效的 title。");
          }
          if (rec.children !== undefined) {
            if (!Array.isArray(rec.children) || rec.children.length > 8 || depth >= 2) {
              throw new HttpError(422, "addChildren 嵌套子节点层级或数量超出限制。");
            }
            checkNestedChildren(rec.children, depth + 1);
          }
        }
      };
      checkNestedChildren(op.items, 0);
    } else if (kind === "setTitle") {
      if (typeof op.targetTopicId !== "string" || !op.targetTopicId.trim() || typeof op.title !== "string" || !op.title.trim()) {
        throw new HttpError(422, "setTitle 缺少 targetTopicId 或 title。");
      }
    } else if (kind === "setNote") {
      if (typeof op.targetTopicId !== "string" || !op.targetTopicId.trim() || typeof op.markdown !== "string" || !op.markdown.trim()) {
        throw new HttpError(422, "setNote 缺少 targetTopicId 或 markdown。");
      }
    }

    const sanitized = sanitizeAiSafeCommands([raw], { enforceGrounding: false });
    if (sanitized.length === 1) {
      normalized.push(sanitized[0]);
      continue;
    }
    const direct = AiSafeCommandSchema.safeParse(raw);
    if (!direct.success) {
      throw new HttpError(422, "包含无效的导图命令。");
    }
    normalized.push(direct.data);
  }
  return normalized;
}

/**
 * External Bearer-authenticated v1 Agent API powering `@loomind/ai/mcp`,
 * Claude Code, GitHub Copilot, and Cursor bidirectional mindmap workflows.
 */
export async function handleAgentApi(
  request: Request,
  env: Env,
  path: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  const token = await authenticateApiToken(request, env, ctx);
  if (!token) throw new HttpError(401, "API 密钥无效或已撤销。");

  const db = database(env);
  const { subject, email, scope } = token;

  // Enforce `account_entitlements.mcp_enabled` & plan status when a custom entitlement row exists.
  const ent = await db.prepare(
    "SELECT status, mcp_enabled AS mcpEnabled FROM account_entitlements WHERE user_sub = ?",
  ).bind(subject).first<{ status: string; mcpEnabled: number }>();
  if (ent && (ent.mcpEnabled === 0 || ent.status === "canceled" || ent.status === "past_due")) {
    throw new HttpError(403, "当前账户方案未启用 MCP / Agent API 访问权限。");
  }

  const requireWrite = () => {
    if (scope !== "maps:write") throw new HttpError(403, "当前 API 密钥仅具备只读权限。");
  };

  // GET /api/v1/knowledge/search?q=...
  if (path === "/api/v1/knowledge/search") {
    if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
    const url = new URL(request.url);
    const q = url.searchParams.get("q") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? 20);
    const results = await queryKnowledgeForSubject(db, subject, q, Number.isFinite(limit) ? limit : 20);
    return json({ results });
  }

  // GET/POST /api/v1/maps
  if (path === "/api/v1/maps") {
    if (request.method === "GET") {
      const { results } = await db.prepare(accessibleMindmapsListSql).bind(subject, 200).all();
      return json(results);
    }

    if (request.method === "POST") {
      requireWrite();
      const body = await readJson(request, 512 * 1024, "请求体过大。");
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "请求体无效。");
      const rec = body as Record<string, unknown>;
      const rawTitle = typeof rec.title === "string" ? rec.title.trim().slice(0, 120) : "";
      const outlineMarkdown = typeof rec.outlineMarkdown === "string" ? rec.outlineMarkdown.trim() : "";
      const structure = typeof rec.structure === "string" && VALID_STRUCTURES.has(rec.structure as MindmapStructure)
        ? (rec.structure as MindmapStructure)
        : undefined;

      let doc = outlineMarkdown
        ? importFromMarkdown(outlineMarkdown)
        : createDocument([createSheet("sheet-1", rawTitle || "Untitled Mind Map", createTopic("root", rawTitle || "Untitled Mind Map"))]);
      if (rec.document) {
        const parsed = safeParseMindmapDocument(rec.document);
        if (!parsed.success || validateDocumentInvariants(parsed.data).length) {
          throw new HttpError(422, "导图文档格式无效。");
        }
        doc = parsed.data;
      }
      if (structure) doc.sheets[0].structure = structure;
      if (rawTitle) doc.sheets[0].title = rawTitle;

      // Validate the final document unconditionally (including Markdown imports and title/structure overrides).
      const validated = safeParseMindmapDocument(doc);
      if (!validated.success || validateDocumentInvariants(validated.data).length) {
        throw new HttpError(422, "导图文档格式无效。");
      }
      doc = validated.data;

      const title = rawTitle || mapTitle(doc);
      const id = crypto.randomUUID();
      const saveToken = crypto.randomUUID();
      const packed = await packDocument(env, JSON.stringify(doc), title, doc);

      const agentEmail = email ? `${email} (Agent)` : "Loomind Agent";
      const runCreate = (withEmailCol: boolean) => db.batch([
        db.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token, content_bytes) VALUES (?, ?, ?, 1, ?, ?, ?, ?)")
          .bind(id, subject, packed.indexTitle, packed.stored, saveToken, saveToken, packed.bytes),
        ...writeDocumentStorage(db, id, saveToken, 1, packed),
        withEmailCol
          ? db.prepare("INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email) VALUES (?, 1, ?, ?, ?, ?)")
              .bind(id, packed.indexTitle, packed.stored, subject, agentEmail)
          : db.prepare("INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by) VALUES (?, 1, ?, ?, ?)")
              .bind(id, packed.indexTitle, packed.stored, subject),
      ]);
      try {
        await runCreate(true);
      } catch (err) {
        if (!isMissingColumnError(err)) throw err;
        await runCreate(false);
      }
      await Promise.all([
        syncKnowledgeIndex(db, id, doc, { revision: 1, saveToken }).catch(() => console.warn(JSON.stringify({ event: "knowledge_index_pending" }))),
        recordActivity(db, {
          mindmapId: id,
          actorSub: subject,
          actorEmail: agentEmail,
          action: "agent_map_created",
          targetName: packed.indexTitle,
        }),
      ]);
      return json({
        id,
        title: packed.indexTitle,
        revision: 1,
        url: `${env.AUTH_ORIGIN}/app/mindmaps/${id}`,
      }, 201);
    }

    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST" });
  }

  if (!path.startsWith("/api/v1/maps/")) return json({ error: "接口不存在。" }, 404);
  const segments = path.slice("/api/v1/maps/".length).split("/");
  const mapId = segments[0];
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");

  // GET /api/v1/maps/:id
  if (segments.length === 1 && request.method === "GET") {
    const row = await visibleMindmap(db, subject, mapId);
    if (!row) throw new HttpError(404, "导图不存在或无权访问。");
    const doc = await unpackDocument(env, db, mapId, row.document);
    const requestedSheetId = new URL(request.url).searchParams.get("sheetId");
    const outline = packAgentOutline(doc, requestedSheetId);
    return json({ id: mapId, title: mapTitle(doc), revision: row.revision, document: doc, outline });
  }

  // POST /api/v1/maps/:id/commands
  if (segments.length === 2 && segments[1] === "commands" && request.method === "POST") {
    requireWrite();
    const expectedRevision = parseIfMatchRevision(request.headers.get("If-Match"));
    const permit = await mindmapPermission(db, subject, mapId);
    if (!permit || (permit.access !== "owner" && permit.access !== "editor")) {
      throw new HttpError(403, "没有编辑该导图的权限。");
    }
    const body = await readJson(request, 256 * 1024, "命令请求过大。");
    if (!body || typeof body !== "object" || !Array.isArray((body as { ops?: unknown }).ops)) {
      throw new HttpError(400, "请提供 ops 命令数组。");
    }
    const bodyObj = body as { ops: unknown[]; force?: unknown; sheetId?: unknown };
    const validatedOps = validateAndNormalizeAgentOps(bodyObj.ops);
    const force = bodyObj.force === true;
    const requestedSheetId = typeof bodyObj.sheetId === "string" && bodyObj.sheetId.trim()
      ? bodyObj.sheetId.trim()
      : null;

    const row = await visibleMindmap(db, subject, mapId);
    if (!row) throw new HttpError(404, "导图不存在。");

    // Optional If-Match optimistic concurrency precondition for external Agents.
    if (expectedRevision !== null && expectedRevision !== row.revision) {
      return json(
        {
          error: "版本不匹配，云端导图已更新，请重新读取后重试。",
          code: "revision_mismatch",
          expectedRevision,
          currentRevision: row.revision,
        },
        412,
      );
    }

    // Check for active live editors in the room so external non-CRDT Agent writes never silently clobber active human sessions.
    if (!force) {
      const cutoff = Date.now() - ACTIVE_EDITOR_PRESENCE_TTL_MS;
      const activePeers = await db.prepare(`
        SELECT p.peer_id AS peerId, p.display_name AS name, p.actor, p.updated_at AS updatedAt
        FROM mindmap_presence p
        LEFT JOIN mindmaps m ON m.id = p.mindmap_id
        LEFT JOIN workspaces w ON w.id = m.workspace_id
        LEFT JOIN workspace_members wm ON wm.workspace_id = m.workspace_id AND wm.subject = p.actor
        LEFT JOIN mindmap_members mm ON mm.mindmap_id = p.mindmap_id AND mm.subject = p.actor
        WHERE p.mindmap_id = ? AND p.updated_at >= ?
          AND (m.owner = p.actor OR w.owner = p.actor OR wm.role = 'editor' OR mm.role = 'editor')
        ORDER BY p.updated_at DESC
        LIMIT 10
      `).bind(mapId, cutoff).all<{ peerId: string; name: string; actor: string; updatedAt: number }>();
      if (activePeers.results.length > 0) {
        return json(
          {
            error: "当前有活跃协作者正在编辑该导图，为避免覆盖实时协作会话，请稍后重试或携带 force: true。",
            code: "active_live_editors",
            currentRevision: row.revision,
            activeEditors: activePeers.results.map((p) => ({ peerId: p.peerId, name: p.name, updatedAt: p.updatedAt })),
          },
          409,
        );
      }
    }

    const currentDoc = await unpackDocument(env, db, mapId, row.document);
    const targetSheetId = requestedSheetId ?? currentDoc.activeSheetId;
    if (!currentDoc.sheets.some((s) => s.id === targetSheetId)) {
      throw new HttpError(422, "指定的工作表不存在。");
    }
    const adapter = new LocalImmerSyncAdapter(currentDoc);
    const report = applyAiCommandsDetailed(adapter, targetSheetId, validatedOps, `agent:${Date.now()}`, "en");
    const nextDoc = adapter.getDocument();
    if (!safeParseMindmapDocument(nextDoc).success || validateDocumentInvariants(nextDoc).length) {
      throw new HttpError(422, "命令执行结果未通过不变量校验。");
    }

    const nextTitle = mapTitle(nextDoc);
    const packed = await packDocument(env, JSON.stringify(nextDoc), nextTitle, nextDoc);
    const saveToken = crypto.randomUUID();
    const nextRevision = row.revision + 1;
    const agentEmail = email ? `${email} (Agent)` : "Loomind Agent";

    const runAgentWrite = (withEmailCol: boolean) => db.batch([
      db.prepare(`
        UPDATE mindmaps AS m
        SET document = ?, title = ?, save_token = ?, checkpoint_token = ?, content_bytes = ?,
          live_room = NULL, live_cursor = NULL, live_checkpoint_sha = NULL,
          revision = revision + 1,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE m.id = ? AND m.revision = ? AND ${mapAccessSql(true)}
      `).bind(packed.stored, packed.indexTitle, saveToken, saveToken, packed.bytes, mapId, row.revision, subject, subject, subject, subject),
      ...writeDocumentStorage(db, mapId, saveToken, nextRevision, packed),
      // Retire live checkpoints and stale room CRDT frames cleanly on Agent non-CRDT writes.
      ...replaceCheckpoint(db, mapId, saveToken, undefined),
      db.prepare(`
        DELETE FROM mindmap_crdt_updates
        WHERE mindmap_id = ? AND room IS NOT NULL
          AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND save_token = ?)
      `).bind(mapId, mapId, saveToken),
      withEmailCol
        ? db.prepare(`
            INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email)
            SELECT id, revision, title, document, ?, ? FROM mindmaps WHERE id = ? AND save_token = ?
          `).bind(subject, agentEmail, mapId, saveToken)
        : db.prepare(`
            INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
            SELECT id, revision, title, document, ? FROM mindmaps WHERE id = ? AND save_token = ?
          `).bind(subject, mapId, saveToken),
      ...(nextRevision > MAX_REVISIONS_PER_MAP ? pruneRevisionsStatements(db, mapId, saveToken, MAX_REVISIONS_PER_MAP) : []),
    ]);

    let updatedResults: D1Result[];
    try {
      updatedResults = await runAgentWrite(true);
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      updatedResults = await runAgentWrite(false);
    }
    const [updated] = updatedResults;
    if (!updated.meta.changes) {
      throw new HttpError(409, "导图在写入期间被其他端修改，请重试。");
    }
    await Promise.all([
      syncKnowledgeIndex(db, mapId, nextDoc, { revision: nextRevision, saveToken }).catch(() => console.warn(JSON.stringify({ event: "knowledge_index_pending" }))),
      syncPublicLinkKv(env, db, mapId),
      recordActivity(db, {
        workspaceId: permit.workspaceId,
        mindmapId: mapId,
        actorSub: subject,
        actorEmail: agentEmail,
        action: "agent_commands_applied",
        targetName: packed.indexTitle,
        detail: { revision: nextRevision, appliedCount: report.appliedCount, addedNodes: report.addedNodes, updatedNodes: report.updatedNodes },
      }),
      ...(nextRevision > MAX_REVISIONS_PER_MAP ? [pruneOrphanContentBlobs(env, db, { minAgeMs: 0, limit: 16, includeR2: false }).catch(() => {})] : []),
    ]);
    return json({
      id: mapId,
      revision: nextRevision,
      appliedCount: report.appliedCount,
      addedNodes: report.addedNodes,
      updatedNodes: report.updatedNodes,
      summary: `Applied ${report.appliedCount} ops (+${report.addedNodes} added, ${report.updatedNodes} updated).`,
    });
  }

  // GET /api/v1/maps/:id/reviews
  if (segments.length === 2 && segments[1] === "reviews" && request.method === "GET") {
    const permit = await mindmapPermission(db, subject, mapId);
    if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");
    const { results: rawThreads } = await db.prepare(`
      SELECT id, sheet_id AS sheetId, topic_id AS topicId, topic_title AS topicTitle,
        body, author, created_at AS createdAt, resolved_at AS resolvedAt, resolved_by AS resolvedBy
      FROM mindmap_review_threads
      WHERE mindmap_id = ?
      ORDER BY id DESC
      LIMIT 50
    `).bind(mapId).all<{
      id: number;
      sheetId: string;
      topicId: string;
      topicTitle: string;
      body: string;
      author: string;
      createdAt: string;
      resolvedAt: string | null;
      resolvedBy: string | null;
    }>();

    const repliesByThread = new Map<number, Array<{ id: number; threadId: number; body: string; author: string; createdAt: string }>>();
    if (rawThreads.length > 0) {
      const threadIds = rawThreads.map((t) => t.id);
      const placeholders = threadIds.map(() => "?").join(", ");
      const { results: rawReplies } = await db.prepare(`
        SELECT id, thread_id AS threadId, body, author, created_at AS createdAt
        FROM mindmap_review_replies
        WHERE thread_id IN (${placeholders})
        ORDER BY id ASC
      `).bind(...threadIds).all<{
        id: number;
        threadId: number;
        body: string;
        author: string;
        createdAt: string;
      }>();
      for (const reply of rawReplies) {
        let list = repliesByThread.get(reply.threadId);
        if (!list) {
          list = [];
          repliesByThread.set(reply.threadId, list);
        }
        list.push(reply);
      }
    }

    const threads = rawThreads.map((t) => ({
      ...t,
      replies: repliesByThread.get(t.id) ?? [],
    }));
    return json({ mapId, threads });
  }

  // POST /api/v1/maps/:id/reviews/:threadId/reply
  if (segments.length === 4 && segments[1] === "reviews" && segments[3] === "reply" && request.method === "POST") {
    requireWrite();
    const permit = await mindmapPermission(db, subject, mapId);
    if (!permit || (permit.access !== "owner" && permit.access !== "editor")) {
      throw new HttpError(403, "没有回复评论的权限。");
    }
    const threadId = Number(segments[2]);
    if (!Number.isSafeInteger(threadId) || threadId <= 0) throw new HttpError(400, "讨论编号无效。");
    const body = await readJson(request, 8192, "评论内容过大。");
    const text = body && typeof body === "object" && typeof (body as { body?: unknown }).body === "string"
      ? (body as { body: string }).body.trim()
      : "";
    if (!text || text.length > REVIEW_BODY_LIMIT) throw new HttpError(400, `评论须为 1–${REVIEW_BODY_LIMIT} 个字符。`);

    const author = email ? `${email} (Agent)` : "Loomind Agent";
    const reply = await db.prepare(`
      INSERT INTO mindmap_review_replies (thread_id, body, author)
      SELECT id, ?, ? FROM mindmap_review_threads WHERE id = ? AND mindmap_id = ? AND resolved_at IS NULL
      RETURNING id
    `).bind(text, author, threadId, mapId).first<{ id: number }>();
    if (!reply) throw new HttpError(404, "讨论不存在或已解决。");
    return json({ id: reply.id, threadId, author }, 201);
  }

  return json({ error: "接口不存在。" }, 404);
}
