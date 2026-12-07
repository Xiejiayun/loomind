import { collectAllTopics, IdSchema, richTextToPlainText } from "@mindmap/core/model";
import { REVIEW_BODY_LIMIT, type ReviewMessage, type ReviewThread } from "../src/drafts/reviews.js";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { unpackDocumentSheets } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database, mapPermissionSql, mindmapPermission, visibleMindmap } from "./permissions.js";

const columns = `id, sheet_id AS sheetId, topic_id AS topicId, topic_title AS topicTitle, body, author,
  mentions_json AS mentionsJson, created_at AS createdAt, resolved_at AS resolvedAt, resolved_by AS resolvedBy`;
const mayRead = "EXISTS (SELECT 1 FROM permit WHERE access IS NOT NULL)";
const mayPost = "EXISTS (SELECT 1 FROM permit WHERE access IN ('owner','editor') OR (access = 'viewer' AND viewersCanComment = 1))";
const pageSize = 40;

function extractMentions(text: string): string[] {
  const matches = text.match(/@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.slice(1).toLowerCase()))).slice(0, 10);
}

function numericId(raw: string) {
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new HttpError(400, "讨论编号无效。");
  return Number(raw);
}

function pageOf<T extends { id: number }>(rows: T[]) {
  return { items: rows.slice(0, pageSize), nextCursor: rows.length > pageSize ? rows[pageSize - 1].id : null };
}

async function reviewInput(request: Request) {
  const input = await readJson(request, 16_384, "评论请求过大。");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "评论请求无效。");
  return input as Record<string, unknown>;
}

function messageBody(input: Record<string, unknown>) {
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body || body.length > REVIEW_BODY_LIMIT) throw new HttpError(400, `评论须为 1–${REVIEW_BODY_LIMIT} 个字符。`);
  return body;
}

export async function handleNodeReviews(request: Request, env: Env, subject: string | undefined, email: unknown, mapId: string, rawId?: string) {
  if (!subject || typeof email !== "string" || !email) throw new HttpError(401, "请先登录后查看评论。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");
  const { method } = request;
  if (!["GET", "POST", "PATCH"].includes(method)) return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST, PATCH" });
  if (method !== "GET") requireOrigin(request, env);
  const threadId = rawId === undefined || rawId === "read" ? null : numericId(rawId);
  const db = database(env);
  const guarded = (sql: string, ...args: (string | number | null)[]) =>
    db.prepare(`WITH permit AS (${mapPermissionSql}) ${sql}`).bind(subject, mapId, ...args);
  const missing = () => new HttpError(404, "讨论不存在或已移除。");

  // Single-batch GET list: combines permission lookup, paginated threads, openCount, and unreadCount in 1 D1 round-trip.
  if (method === "GET" && threadId === null) {
    const url = new URL(request.url);
    const rawCursor = url.searchParams.get("cursor");
    const statusFilter = url.searchParams.get("status");
    const cursor = rawCursor === null ? Number.MAX_SAFE_INTEGER : numericId(rawCursor);
    const statusClause =
      statusFilter === "open"
        ? "AND resolved_at IS NULL"
        : statusFilter === "resolved"
          ? "AND resolved_at IS NOT NULL"
          : "";
    const [permitRes, rowsRes, openRes, unreadRes] = await db.batch([
      db.prepare(mapPermissionSql).bind(subject, mapId),
      db.prepare(`SELECT ${columns} FROM mindmap_review_threads WHERE mindmap_id = ? AND id < ? ${statusClause} ORDER BY id DESC LIMIT ?`)
        .bind(mapId, cursor, pageSize + 1),
      db.prepare("SELECT COUNT(*) AS count FROM mindmap_review_threads WHERE mindmap_id = ? AND resolved_at IS NULL").bind(mapId),
      db.prepare(`
        SELECT COUNT(*) AS count FROM mindmap_review_threads t
        WHERE t.mindmap_id = ? AND t.author != ?
          AND t.created_at > COALESCE((SELECT last_read_at FROM mindmap_review_reads WHERE mindmap_id = ? AND user_sub = ?), '')
      `).bind(mapId, email, mapId, subject),
    ]);
    const permit = permitRes.results[0] as { access: string | null; viewersCanComment: number } | undefined;
    if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");
    const rights = { access: permit.access, viewersCanComment: Boolean(permit.viewersCanComment) };
    const results = rowsRes.results as Array<ReviewThread & { mentionsJson?: string | null }>;
    const openCount = Number((openRes.results[0] as { count?: number } | undefined)?.count ?? 0);
    const unreadCount = Number((unreadRes.results[0] as { count?: number } | undefined)?.count ?? 0);
    const { items, nextCursor } = pageOf(results.map(({ mentionsJson, ...rest }) => ({
      ...rest,
      ...(mentionsJson ? { mentions: JSON.parse(mentionsJson) as string[] } : {}),
    })));
    return json({ ...rights, threads: items, nextCursor, openCount, unreadCount });
  }

  const permit = await mindmapPermission(db, subject, mapId);
  if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");

  if (method === "POST" && rawId === "read") {
    await db.prepare(`
      INSERT INTO mindmap_review_reads (mindmap_id, user_sub, last_read_at)
      VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(mindmap_id, user_sub) DO UPDATE SET last_read_at = excluded.last_read_at
    `).bind(mapId, subject).run();
    return json({ read: true });
  }

  if (method === "GET") {
    const rights = { access: permit.access, viewersCanComment: Boolean(permit.viewersCanComment) };
    const url = new URL(request.url);
    const rawCursor = url.searchParams.get("cursor");
    const cursor = rawCursor === null ? Number.MAX_SAFE_INTEGER : numericId(rawCursor);
    const [threadRes, repliesRes] = await db.batch([
      guarded(`SELECT ${columns} FROM mindmap_review_threads WHERE mindmap_id = ?2 AND id = ?3 AND ${mayRead}`, threadId!),
      guarded(`SELECT id, author, body, mentions_json AS mentionsJson, created_at AS createdAt FROM mindmap_review_replies WHERE thread_id = ?3 AND id < ?4 AND ${mayRead} ORDER BY id DESC LIMIT ?5`,
        threadId!, cursor, pageSize + 1),
    ]);
    const rawThread = threadRes.results[0] as (ReviewThread & { mentionsJson?: string | null }) | undefined;
    if (!rawThread) throw missing();
    const { mentionsJson: threadMentionsJson, ...threadRest } = rawThread;
    const thread: ReviewThread = {
      ...threadRest,
      ...(threadMentionsJson ? { mentions: JSON.parse(threadMentionsJson) as string[] } : {}),
    };
    const rawReplies = repliesRes.results as Array<ReviewMessage & { mentionsJson?: string | null }>;
    const { items, nextCursor } = pageOf(rawReplies.map(({ mentionsJson, ...rest }) => ({
      ...rest,
      ...(mentionsJson ? { mentions: JSON.parse(mentionsJson) as string[] } : {}),
    })));
    return json({ ...rights, thread, replies: items, nextCursor });
  }

  if (method === "PATCH" && threadId === null) {
    if (permit.access !== "owner") throw new HttpError(403, "只有所有者可以更改评论权限。");
    const { viewersCanComment } = await reviewInput(request);
    if (typeof viewersCanComment !== "boolean") throw new HttpError(400, "评论权限设置无效。");
    const changed = await db.prepare("UPDATE mindmaps SET viewers_can_comment = ? WHERE id = ? AND owner = ? RETURNING id")
      .bind(Number(viewersCanComment), mapId, subject).first();
    if (!changed) throw missing();
    return json({ viewersCanComment });
  }
  if (method === "PATCH") {
    if (permit.access === "viewer") throw new HttpError(403, "只有编辑者和所有者可以处理讨论。");
    const { resolved } = await reviewInput(request);
    if (typeof resolved !== "boolean") throw new HttpError(400, "讨论状态无效。");
    const updated = await guarded(`UPDATE mindmap_review_threads SET
      resolved_at = CASE WHEN ?3 THEN COALESCE(resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ELSE NULL END,
      resolved_by = CASE WHEN ?3 THEN COALESCE(resolved_by, ?4) ELSE NULL END
      WHERE mindmap_id = ?2 AND id = ?5 AND EXISTS (SELECT 1 FROM permit WHERE access IN ('owner','editor')) RETURNING id`,
      Number(resolved), email, threadId).first();
    if (!updated) throw missing();
    return json(updated);
  }

  if (permit.access === "viewer" && !permit.viewersCanComment) throw new HttpError(403, "所有者尚未允许查看者发表评论。");
  const input = await reviewInput(request);
  const body = messageBody(input);
  const mentions = extractMentions(body);
  const mentionsJson = mentions.length > 0 ? JSON.stringify(mentions) : null;
  if (threadId !== null) {
    const reply = await guarded(`INSERT INTO mindmap_review_replies(thread_id, body, author, mentions_json)
      SELECT id, ?3, ?4, ?5 FROM mindmap_review_threads WHERE mindmap_id = ?2 AND id = ?6 AND resolved_at IS NULL AND ${mayPost} RETURNING id`,
      body, email, mentionsJson, threadId).first<{ id: number }>();
    if (!reply) {
      if (!await db.prepare("SELECT id FROM mindmap_review_threads WHERE id = ? AND mindmap_id = ?").bind(threadId, mapId).first()) throw missing();
      throw new HttpError(409, "讨论已解决或权限已更改，请刷新后重试。");
    }
    if (mentions.length > 0) {
      await db.batch(mentions.map((mentioned) =>
        db.prepare(`
          INSERT OR IGNORE INTO mindmap_review_mentions (mentioned_email, source_type, source_id, mindmap_id, thread_id)
          VALUES (?, 'reply', ?, ?, ?)
        `).bind(mentioned, reply.id, mapId, threadId),
      )).catch(() => {});
    }
    return json(reply, 201);
  }
  const sheetId = IdSchema.safeParse(input.sheetId);
  const topicId = IdSchema.safeParse(input.topicId);
  if (!sheetId.success || !topicId.success) throw new HttpError(400, "节点或工作表编号无效。");

  // Fast O(1) lookup via mindmap_topic_index avoids decompressing/parsing multi-MiB documents on comment creation;
  // falls back to unpackDocumentSheets if the map has not yet been indexed (e.g., legacy or >500-topic map).
  let resolvedTopicTitle: string;
  let checkedRevision: number;
  const indexed = await db.prepare(`
    SELECT idx.title, m.revision
    FROM mindmap_topic_index idx
    JOIN mindmaps m ON m.id = idx.mindmap_id
    WHERE idx.mindmap_id = ? AND idx.sheet_id = ? AND idx.topic_id = ? AND m.deleted_at IS NULL
  `).bind(mapId, sheetId.data, topicId.data).first<{ title: string; revision: number }>();
  if (indexed) {
    resolvedTopicTitle = indexed.title.slice(0, 240);
    checkedRevision = indexed.revision;
  } else {
    const saved = await visibleMindmap(db, subject, mapId);
    if (!saved) throw missing();
    const sheets = await unpackDocumentSheets(env, db, mapId, saved.document);
    const sheet = sheets.find((item) => item.id === sheetId.data);
    const topic = sheet && collectAllTopics(sheet).get(topicId.data);
    if (!topic) throw new HttpError(409, "请先将该节点保存到云端，再发起讨论。");
    resolvedTopicTitle = richTextToPlainText(topic.title).slice(0, 240);
    checkedRevision = saved.revision;
  }

  const created = await guarded(`INSERT INTO mindmap_review_threads(mindmap_id, sheet_id, topic_id, topic_title, body, author, mentions_json)
    SELECT id, ?3, ?4, ?5, ?6, ?7, ?8 FROM mindmaps WHERE id = ?2 AND revision = ?9 AND ${mayPost} RETURNING id`,
    sheetId.data, topicId.data, resolvedTopicTitle, body, email, mentionsJson, checkedRevision).first<{ id: number }>();
  if (!created) throw new HttpError(409, "导图或权限已更改，请刷新后重试。");
  if (mentions.length > 0) {
    await db.batch(mentions.map((mentioned) =>
      db.prepare(`
        INSERT OR IGNORE INTO mindmap_review_mentions (mentioned_email, source_type, source_id, mindmap_id, thread_id)
        VALUES (?, 'thread', ?, ?, ?)
      `).bind(mentioned, created.id, mapId, created.id),
    )).catch(() => {});
  }
  return json(created, 201);
}
