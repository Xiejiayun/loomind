import {
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  findTopicLocation,
  generateId,
  importFromMarkdown,
  LocalImmerSyncAdapter,
  MindmapDocumentSchema,
  richTextToPlainText,
  validateDocumentInvariants,
  type MindmapDocument,
  type MindmapStructure,
  type MindmapTopic,
  type PaletteId,
  type SkeletonId,
  type TopicCitation,
  type TopicOrigin,
} from "@mindmap/core";
import { MAP_ID, mapTitle } from "../src/drafts/shared.js";
import { REVIEW_BODY_LIMIT } from "../src/drafts/reviews.js";
import { authenticateApiToken } from "./api-tokens.js";
import { packDocument, unpackDocument, writeBlocks } from "./document-storage.js";
import { HttpError, json, readJson } from "./http.js";
import { queryKnowledgeForSubject, syncKnowledgeIndex } from "./knowledge.js";
import { database, mapAccessSql, mindmapPermission, visibleMindmap } from "./permissions.js";

const VALID_STRUCTURES = new Set<MindmapStructure>([
  "mindmap", "logic", "org", "brace", "indented", "timeline", "fishbone", "treeTable", "matrix",
]);

const VALID_PALETTES = new Set<PaletteId>([
  "workspace", "xmind-rainbow", "aurora", "warm-paper", "midnight-neon",
  "obsidian-gold", "minimal-ink", "prism-vibrant", "forest-calm", "sunset-coral", "blueprint",
]);

const VALID_SKELETONS = new Set<SkeletonId>([
  "xmind-organic", "classic-cards", "minimal-pill", "editorial-underline", "technical-elbow",
]);

interface CompactOutlineNode {
  id: string;
  title: string;
  subtitle?: string;
  labels?: string[];
  task?: "todo" | "done";
  note?: string;
  origin?: TopicOrigin;
  citationsCount?: number;
  children?: CompactOutlineNode[];
}

function packAgentOutline(doc: MindmapDocument) {
  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const visit = (topic: MindmapTopic, depth: number): CompactOutlineNode => ({
    id: topic.id,
    title: richTextToPlainText(topic.title).trim().slice(0, 120),
    ...(topic.subtitle ? { subtitle: topic.subtitle.slice(0, 120) } : {}),
    ...(topic.labels?.length ? { labels: topic.labels } : {}),
    ...(topic.task ? { task: topic.task.status } : {}),
    ...(topic.note?.text ? { note: topic.note.text.slice(0, 500) } : {}),
    ...(topic.provenance ? { origin: topic.provenance.origin, citationsCount: topic.provenance.citations?.length ?? 0 } : {}),
    ...(depth < 8 && topic.children.length ? { children: topic.children.map((c) => visit(c, depth + 1)) } : {}),
  });
  return {
    sheetId: sheet.id,
    structure: sheet.structure,
    paletteId: sheet.theme?.paletteId ?? doc.theme.paletteId,
    outline: visit(sheet.rootTopic, 0),
  };
}

function applyAgentOps(adapter: LocalImmerSyncAdapter, sheetId: string, rawOps: unknown[]) {
  let appliedCount = 0;
  let addedNodes = 0;
  let updatedNodes = 0;

  for (const raw of rawOps) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(422, "包含无效的导图命令。");
    const op = raw as Record<string, unknown>;
    const kind = typeof op.kind === "string" ? op.kind : "";
    const targetTopicId = typeof op.targetTopicId === "string" ? op.targetTopicId.trim() : "";
    const doc = adapter.getDocument();
    const sheet = doc.sheets.find((s) => s.id === sheetId);
    if (!sheet) break;
    const deletedSet = new Set(doc.deletedIds);

    switch (kind) {
      case "setTitle": {
        const title = typeof op.title === "string" ? op.title.trim().slice(0, 120) : "";
        if (!targetTopicId || !title) throw new HttpError(422, "setTitle 缺少 targetTopicId 或 title。");
        if (!findTopicLocation(sheet, targetTopicId)) break;
        adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId: targetTopicId, title: createRichText(title) });
        appliedCount += 1;
        updatedNodes += 1;
        break;
      }
      case "addChildren": {
        if (!targetTopicId || !Array.isArray(op.items) || op.items.length === 0) {
          throw new HttpError(422, "addChildren 缺少 targetTopicId 或 items。");
        }
        if (!findTopicLocation(sheet, targetTopicId)) break;
        for (const rawItem of op.items.slice(0, 20)) {
          if (!rawItem || typeof rawItem !== "object") continue;
          const item = rawItem as Record<string, unknown>;
          const title = typeof item.title === "string" ? item.title.trim().slice(0, 120) : "";
          if (!title) continue;
          const newId = generateId("agt", deletedSet);
          deletedSet.add(newId);
          adapter.applyCommand({ type: "topic/addChild", sheetId, parentId: targetTopicId, newId, title: createRichText(title) });
          if (typeof item.subtitle === "string" && item.subtitle.trim()) {
            adapter.applyCommand({ type: "topic/setSubtitle", sheetId, topicId: newId, subtitle: item.subtitle.trim().slice(0, 120) });
          }
          if (Array.isArray(item.labels)) {
            const labels = item.labels.filter((l): l is string => typeof l === "string" && l.trim().length > 0).slice(0, 6);
            if (labels.length) adapter.applyCommand({ type: "topic/setLabels", sheetId, topicId: newId, labels });
          }
          if (item.task === "todo" || item.task === "done") {
            adapter.applyCommand({ type: "topic/toggleTask", sheetId, topicId: newId, status: item.task });
          }
          if (item.origin === "source" || item.origin === "ai" || item.origin === "human" || Array.isArray(item.citations)) {
            adapter.applyCommand({
              type: "topic/setProvenance",
              sheetId,
              topicId: newId,
              provenance: {
                origin: item.origin === "source" || item.origin === "human" ? item.origin : "ai",
                ...(Array.isArray(item.citations) ? { citations: item.citations as TopicCitation[] } : {}),
              },
            });
          }
          appliedCount += 1;
          addedNodes += 1;
        }
        break;
      }
      case "setNote": {
        const markdown = typeof op.markdown === "string" ? op.markdown.trim().slice(0, 8000) : "";
        if (!targetTopicId || !markdown) throw new HttpError(422, "setNote 缺少 targetTopicId 或 markdown。");
        if (!findTopicLocation(sheet, targetTopicId)) break;
        adapter.applyCommand({ type: "topic/setNote", sheetId, topicId: targetTopicId, text: markdown });
        appliedCount += 1;
        updatedNodes += 1;
        break;
      }
      case "setSummary": {
        const title = typeof op.title === "string" ? op.title.trim().slice(0, 120) : "";
        const loc = targetTopicId ? findTopicLocation(sheet, targetTopicId) : null;
        if (!title || !loc || loc.topic.children.length === 0) break;
        adapter.applyCommand({
          type: "summary/upsert",
          sheetId,
          summary: {
            id: generateId("sum", deletedSet),
            parentId: targetTopicId,
            startIndex: 0,
            endIndex: loc.topic.children.length - 1,
            brace: "curly",
            topic: createTopic(generateId("sumt", deletedSet), title),
          },
        });
        appliedCount += 1;
        updatedNodes += 1;
        break;
      }
      case "setBoundary": {
        const title = typeof op.title === "string" ? op.title.trim().slice(0, 60) : "";
        if (!targetTopicId || !title || !findTopicLocation(sheet, targetTopicId)) break;
        adapter.applyCommand({
          type: "boundary/upsert",
          sheetId,
          boundary: { id: generateId("bnd", deletedSet), target: { kind: "subtree", topicId: targetTopicId }, shape: "rounded", title },
        });
        appliedCount += 1;
        updatedNodes += 1;
        break;
      }
      case "setProvenance": {
        const origin = op.origin === "source" || op.origin === "ai" || op.origin === "human" ? op.origin : null;
        if (!targetTopicId || !origin || !findTopicLocation(sheet, targetTopicId)) break;
        adapter.applyCommand({
          type: "topic/setProvenance",
          sheetId,
          topicId: targetTopicId,
          provenance: { origin, ...(Array.isArray(op.citations) ? { citations: op.citations as TopicCitation[] } : {}) },
        });
        appliedCount += 1;
        updatedNodes += 1;
        break;
      }
      case "setStyle": {
        if (typeof op.structure === "string" && VALID_STRUCTURES.has(op.structure as MindmapStructure)) {
          adapter.applyCommand({ type: "sheet/setLayout", sheetId, structure: op.structure as MindmapStructure });
          appliedCount += 1;
        }
        const patch: { paletteId?: PaletteId; skeletonId?: SkeletonId } = {};
        if (typeof op.paletteId === "string" && VALID_PALETTES.has(op.paletteId as PaletteId)) {
          patch.paletteId = op.paletteId as PaletteId;
        }
        if (typeof op.skeletonId === "string" && VALID_SKELETONS.has(op.skeletonId as SkeletonId)) {
          patch.skeletonId = op.skeletonId as SkeletonId;
        }
        if (patch.paletteId || patch.skeletonId) {
          adapter.applyCommand({ type: "theme/set", patch });
          appliedCount += 1;
        }
        break;
      }
      default:
        throw new HttpError(422, `不支持的 Agent 命令类型: ${kind || "unknown"}`);
    }
  }
  return { appliedCount, addedNodes, updatedNodes };
}

/**
 * External Bearer-authenticated v1 Agent API powering `@loomind/ai/mcp`,
 * Claude Code, GitHub Copilot, and Cursor bidirectional mindmap workflows.
 */
export async function handleAgentApi(request: Request, env: Env, path: string): Promise<Response> {
  const token = await authenticateApiToken(request, env);
  if (!token) throw new HttpError(401, "API 密钥无效或已撤销。");

  const db = database(env);
  const { subject, email, scope } = token;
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
      const { results } = await db.prepare(`
        SELECT m.id, m.title, m.revision, m.updated_at AS updatedAt, m.workspace_id AS workspaceId,
          CASE
            WHEN m.owner = ? THEN 'owner'
            WHEN w.owner = ? OR wm.role = 'editor' OR mm.role = 'editor' THEN 'editor'
            ELSE 'viewer'
          END AS access
        FROM mindmaps m
        LEFT JOIN workspaces w ON w.id = m.workspace_id
        LEFT JOIN workspace_members wm ON wm.workspace_id = m.workspace_id AND wm.subject = ?
        LEFT JOIN mindmap_members mm ON mm.mindmap_id = m.id AND mm.subject = ?
        WHERE m.deleted_at IS NULL AND (m.owner = ? OR m.workspace_id IN (
          SELECT id FROM workspaces WHERE owner = ?
          UNION SELECT workspace_id FROM workspace_members WHERE subject = ?
        ) OR m.id IN (SELECT mindmap_id FROM mindmap_members WHERE subject = ?))
        ORDER BY m.updated_at DESC, m.id
        LIMIT 200
      `).bind(subject, subject, subject, subject, subject, subject, subject, subject).all();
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
        const parsed = MindmapDocumentSchema.safeParse(rec.document);
        if (!parsed.success || validateDocumentInvariants(parsed.data).length) {
          throw new HttpError(422, "导图文档格式无效。");
        }
        doc = parsed.data;
      }
      if (structure) doc.sheets[0].structure = structure;
      if (rawTitle) doc.sheets[0].title = rawTitle;

      const title = rawTitle || mapTitle(doc);
      const id = crypto.randomUUID();
      const saveToken = crypto.randomUUID();
      const packed = await packDocument(JSON.stringify(doc), title);

      await db.batch([
        db.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token) VALUES (?, ?, ?, 1, ?, ?, ?)")
          .bind(id, subject, packed.indexTitle, packed.stored, saveToken, saveToken),
        ...writeBlocks(db, id, saveToken, packed.blocks),
        db.prepare("INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by) VALUES (?, 1, ?, ?, ?)")
          .bind(id, packed.indexTitle, packed.stored, subject),
      ]);
      await syncKnowledgeIndex(db, id, doc).catch(() => {});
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
    const doc = await unpackDocument(db, mapId, row.document);
    const outline = packAgentOutline(doc);
    return json({ id: mapId, title: mapTitle(doc), revision: row.revision, document: doc, outline });
  }

  // POST /api/v1/maps/:id/commands
  if (segments.length === 2 && segments[1] === "commands" && request.method === "POST") {
    requireWrite();
    const permit = await mindmapPermission(db, subject, mapId);
    if (!permit || (permit.access !== "owner" && permit.access !== "editor")) {
      throw new HttpError(403, "没有编辑该导图的权限。");
    }
    const body = await readJson(request, 256 * 1024, "命令请求过大。");
    if (!body || typeof body !== "object" || !Array.isArray((body as { ops?: unknown }).ops)) {
      throw new HttpError(400, "请提供 ops 命令数组。");
    }
    const rawOps = (body as { ops: unknown[] }).ops.slice(0, 40);

    const row = await visibleMindmap(db, subject, mapId);
    if (!row) throw new HttpError(404, "导图不存在。");
    const currentDoc = await unpackDocument(db, mapId, row.document);
    const adapter = new LocalImmerSyncAdapter(currentDoc);
    const report = applyAgentOps(adapter, currentDoc.activeSheetId, rawOps);
    const nextDoc = adapter.getDocument();
    if (!MindmapDocumentSchema.safeParse(nextDoc).success || validateDocumentInvariants(nextDoc).length) {
      throw new HttpError(422, "命令执行结果未通过不变量校验。");
    }

    const nextTitle = mapTitle(nextDoc);
    const packed = await packDocument(JSON.stringify(nextDoc), nextTitle);
    const saveToken = crypto.randomUUID();
    const [updated] = await db.batch([
      db.prepare(`
        UPDATE mindmaps AS m
        SET document = ?, title = ?, save_token = ?, checkpoint_token = ?, revision = revision + 1,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE m.id = ? AND m.revision = ? AND ${mapAccessSql(true)}
      `).bind(packed.stored, packed.indexTitle, saveToken, saveToken, mapId, row.revision, subject, subject, subject, subject),
      ...writeBlocks(db, mapId, saveToken, packed.blocks),
      db.prepare(`
        INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
        SELECT id, revision, title, document, ? FROM mindmaps WHERE id = ? AND save_token = ?
      `).bind(subject, mapId, saveToken),
    ]);
    if (!updated.meta.changes) throw new HttpError(409, "导图在写入期间被其他端修改，请重试。");
    await syncKnowledgeIndex(db, mapId, nextDoc).catch(() => {});
    return json({
      id: mapId,
      revision: row.revision + 1,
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
    const { results: threads } = await db.prepare(`
      SELECT id, sheet_id AS sheetId, topic_id AS topicId, topic_title AS topicTitle,
        body, author, created_at AS createdAt, resolved_at AS resolvedAt, resolved_by AS resolvedBy
      FROM mindmap_review_threads
      WHERE mindmap_id = ?
      ORDER BY id DESC
      LIMIT 50
    `).bind(mapId).all();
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
