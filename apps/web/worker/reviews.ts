import { collectAllTopics, IdSchema, richTextToPlainText } from "@mindmap/core/model";
import { REVIEW_BODY_LIMIT, type ReviewMessage, type ReviewThread } from "../src/drafts/reviews.js";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { recordActivity } from "./activity.js";
import { unpackDocumentSheets } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database, mapPermissionSql, mindmapPermission, visibleMindmap } from "./permissions.js";

const threadColumnsModern = `t.id, t.sheet_id AS sheetId, t.topic_id AS topicId, t.topic_title AS topicTitle, t.body, t.author,
  t.mentions_json AS mentionsJson, t.created_at AS createdAt, t.edited_at AS editedAt,
  t.resolved_at AS resolvedAt, t.resolved_by AS resolvedBy,
  (SELECT COUNT(*) FROM mindmap_review_replies r WHERE r.thread_id = t.id) AS replyCount`;

const threadColumnsLegacy = `t.id, t.sheet_id AS sheetId, t.topic_id AS topicId, t.topic_title AS topicTitle, t.body, t.author,
  t.mentions_json AS mentionsJson, t.created_at AS createdAt, NULL AS editedAt,
  t.resolved_at AS resolvedAt, t.resolved_by AS resolvedBy,
  (SELECT COUNT(*) FROM mindmap_review_replies r WHERE r.thread_id = t.id) AS replyCount`;

const mayRead = "EXISTS (SELECT 1 FROM permit WHERE access IS NOT NULL)";
const mayPost = "EXISTS (SELECT 1 FROM permit WHERE access IN ('owner','editor') OR (access = 'viewer' AND viewersCanComment = 1))";
const pageSize = 40;

export function extractMentions(text: string): string[] {
  const matches = text.match(/@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.slice(1).toLowerCase()))).slice(0, 10);
}

function numericId(raw: string) {
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new HttpError(400, "讨论编号无效。");
  return Number(raw);
}

function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null) return null;
  if (!/^\d{1,15}$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new HttpError(400, "讨论编号无效。");
  return Number(raw);
}

function pageOf<T extends { id: number }>(rows: T[]) {
  return { items: rows.slice(0, pageSize), nextCursor: rows.length > pageSize ? rows[pageSize - 1].id : null };
}

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named/i.test(msg);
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

function decorateMessage<T extends ReviewMessage>(
  row: T & { mentionsJson?: string | null },
  normalizedEmail: string,
  access: string,
): T {
  const { mentionsJson, ...rest } = row;
  let mentions: string[] | undefined;
  if (mentionsJson) {
    try {
      const parsed = JSON.parse(mentionsJson) as unknown;
      if (Array.isArray(parsed)) mentions = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      mentions = undefined;
    }
  }
  const isAuthor = row.author.trim().toLowerCase() === normalizedEmail;
  return {
    ...rest,
    ...(mentions ? { mentions } : {}),
    canEdit: isAuthor,
    canDelete: isAuthor || access === "owner",
  } as unknown as T;
}

export async function handleNodeReviews(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: unknown,
  mapId: string,
  rawId?: string,
  rawSubResource?: string,
  rawReplyId?: string,
) {
  if (!subject || typeof email !== "string" || !email) throw new HttpError(401, "请先登录后查看评论。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");
  const normalizedEmail = email.trim().toLowerCase();
  const { method } = request;
  if (!["GET", "POST", "PATCH", "DELETE"].includes(method)) {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST, PATCH, DELETE" });
  }
  if (method !== "GET") requireOrigin(request, env);

  const db = database(env);
  const guarded = (sql: string, ...args: (string | number | null)[]) =>
    db.prepare(`WITH permit AS (${mapPermissionSql}) ${sql}`).bind(subject, mapId, ...args);
  const missing = () => new HttpError(404, "讨论不存在或已移除。");

  // Sub-route: /api/mindmaps/:id/comments/:threadId/replies/:replyId (PATCH edit / DELETE remove)
  if (rawSubResource !== undefined) {
    if (rawSubResource !== "replies" || !rawId || !rawReplyId) {
      return json({ error: "接口不存在。" }, 404);
    }
    if (method !== "PATCH" && method !== "DELETE") {
      return json({ error: "请求方法不支持。" }, 405, [], { Allow: "PATCH, DELETE" });
    }
    const threadId = numericId(rawId);
    const replyId = numericId(rawReplyId);
    const permit = await mindmapPermission(db, subject, mapId);
    if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");

    const existing = await db.prepare(`
      SELECT r.id, r.author, t.resolved_at AS resolvedAt
      FROM mindmap_review_replies r
      JOIN mindmap_review_threads t ON t.id = r.thread_id
      WHERE r.id = ? AND r.thread_id = ? AND t.mindmap_id = ?
    `).bind(replyId, threadId, mapId).first<{ id: number; author: string; resolvedAt: string | null }>();
    if (!existing) throw missing();

    const isAuthor = existing.author.trim().toLowerCase() === normalizedEmail;
    if (method === "DELETE") {
      if (!isAuthor && permit.access !== "owner") {
        throw new HttpError(403, "只能删除自己的评论，或由导图所有者删除。");
      }
      const [deleted] = await db.batch([
        db.prepare("DELETE FROM mindmap_review_replies WHERE id = ? AND thread_id = ?").bind(replyId, threadId),
        db.prepare("DELETE FROM mindmap_review_mentions WHERE source_type = 'reply' AND source_id = ? AND mindmap_id = ?").bind(replyId, mapId),
      ]);
      if (!deleted.meta.changes) throw missing();
      return json({ deleted: true, id: replyId });
    }

    // PATCH reply body (author only)
    if (!isAuthor) throw new HttpError(403, "只能编辑自己发表的评论。");
    const input = await reviewInput(request);
    const body = messageBody(input);
    const mentions = extractMentions(body);
    const mentionsJson = mentions.length > 0 ? JSON.stringify(mentions) : null;
    const editedAt = new Date().toISOString();

    const runEditReply = (modern: boolean) => db.batch([
      db.prepare(
        modern
          ? "UPDATE mindmap_review_replies SET body = ?, mentions_json = ?, edited_at = ? WHERE id = ? AND thread_id = ?"
          : "UPDATE mindmap_review_replies SET body = ?, mentions_json = ? WHERE id = ? AND thread_id = ?",
      ).bind(...(modern ? [body, mentionsJson, editedAt, replyId, threadId] : [body, mentionsJson, replyId, threadId])),
      db.prepare("DELETE FROM mindmap_review_mentions WHERE source_type = 'reply' AND source_id = ? AND mindmap_id = ?")
        .bind(replyId, mapId),
      ...mentions.map((mentioned) =>
        db.prepare(`
          INSERT OR IGNORE INTO mindmap_review_mentions (mentioned_email, source_type, source_id, mindmap_id, thread_id)
          VALUES (?, 'reply', ?, ?, ?)
        `).bind(mentioned, replyId, mapId, threadId),
      ),
    ]);
    try {
      await runEditReply(true);
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      await runEditReply(false);
    }
    return json({ id: replyId, body, editedAt, mentions });
  }

  const threadId = rawId === undefined || rawId === "read" ? null : numericId(rawId);

  // Single-batch GET list: combines permission lookup, paginated threads, openCount, unreadCount, and latestReviewId in 1 D1 round-trip.
  if (method === "GET" && threadId === null) {
    const url = new URL(request.url);
    const rawCursor = url.searchParams.get("cursor");
    const rawSinceId = url.searchParams.get("sinceId");
    const statusFilter = url.searchParams.get("status");
    const cursor = rawCursor === null ? Number.MAX_SAFE_INTEGER : numericId(rawCursor);
    const sinceId = parseNonNegativeInt(rawSinceId);
    const statusClause =
      statusFilter === "open"
        ? "AND t.resolved_at IS NULL"
        : statusFilter === "resolved"
          ? "AND t.resolved_at IS NOT NULL"
          : "";
    const sinceClause = sinceId !== null ? "AND t.id > ?" : "";

    const runListBatch = (modern: boolean) => {
      const cols = modern ? threadColumnsModern : threadColumnsLegacy;
      const listArgs: (string | number)[] = sinceId !== null
        ? [mapId, cursor, sinceId, pageSize + 1]
        : [mapId, cursor, pageSize + 1];
      return db.batch([
        db.prepare(mapPermissionSql).bind(subject, mapId),
        db.prepare(`SELECT ${cols} FROM mindmap_review_threads t WHERE t.mindmap_id = ? AND t.id < ? ${sinceClause} ${statusClause} ORDER BY t.id DESC LIMIT ?`)
          .bind(...listArgs),
        db.prepare("SELECT COUNT(*) AS count FROM mindmap_review_threads WHERE mindmap_id = ? AND resolved_at IS NULL").bind(mapId),
        db.prepare(`
          WITH last_read AS (
            SELECT COALESCE((SELECT last_read_at FROM mindmap_review_reads WHERE mindmap_id = ? AND user_sub = ?), '') AS ts
          )
          SELECT
            (SELECT COUNT(*) FROM mindmap_review_threads t, last_read lr
              WHERE t.mindmap_id = ? AND lower(t.author) != ? AND t.created_at > lr.ts) +
            (SELECT COUNT(*) FROM mindmap_review_replies r
              JOIN mindmap_review_threads t ON t.id = r.thread_id, last_read lr
              WHERE t.mindmap_id = ? AND lower(r.author) != ? AND r.created_at > lr.ts) AS count
        `).bind(mapId, subject, mapId, normalizedEmail, mapId, normalizedEmail),
        db.prepare(`
          SELECT
            MAX(COALESCE((SELECT MAX(id) FROM mindmap_review_threads WHERE mindmap_id = ?), 0),
                COALESCE((SELECT MAX(r.id) FROM mindmap_review_replies r JOIN mindmap_review_threads t ON t.id = r.thread_id WHERE t.mindmap_id = ?), 0)) AS latestReviewId
        `).bind(mapId, mapId),
      ]);
    };

    let listResults: D1Result[];
    try {
      listResults = await runListBatch(true);
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      listResults = await runListBatch(false);
    }
    const [permitRes, rowsRes, openRes, unreadRes, latestRes] = listResults;
    const permit = permitRes.results[0] as { access: string | null; viewersCanComment: number } | undefined;
    if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");
    const rights = { access: permit.access, viewersCanComment: Boolean(permit.viewersCanComment) };
    const results = rowsRes.results as Array<ReviewThread & { mentionsJson?: string | null }>;
    const openCount = Number((openRes.results[0] as { count?: number } | undefined)?.count ?? 0);
    const unreadCount = Number((unreadRes.results[0] as { count?: number } | undefined)?.count ?? 0);
    const latestReviewId = Number((latestRes.results[0] as { latestReviewId?: number } | undefined)?.latestReviewId ?? 0);
    const { items, nextCursor } = pageOf(results.map((row) => decorateMessage(row, normalizedEmail, permit.access!)));
    return json({ ...rights, threads: items, nextCursor, openCount, unreadCount, latestReviewId });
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

    const runDetailBatch = (modern: boolean) => {
      const cols = modern ? threadColumnsModern : threadColumnsLegacy;
      const replyCols = modern
        ? "id, author, body, mentions_json AS mentionsJson, created_at AS createdAt, edited_at AS editedAt"
        : "id, author, body, mentions_json AS mentionsJson, created_at AS createdAt, NULL AS editedAt";
      return db.batch([
        guarded(`SELECT ${cols} FROM mindmap_review_threads t WHERE t.mindmap_id = ?2 AND t.id = ?3 AND ${mayRead}`, threadId!),
        guarded(`SELECT ${replyCols} FROM mindmap_review_replies WHERE thread_id = ?3 AND id < ?4 AND ${mayRead} ORDER BY id DESC LIMIT ?5`,
          threadId!, cursor, pageSize + 1),
      ]);
    };

    let detailResults: D1Result[];
    try {
      detailResults = await runDetailBatch(true);
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      detailResults = await runDetailBatch(false);
    }
    const [threadRes, repliesRes] = detailResults;
    const rawThread = threadRes.results[0] as (ReviewThread & { mentionsJson?: string | null }) | undefined;
    if (!rawThread) throw missing();
    const thread = decorateMessage(rawThread, normalizedEmail, permit.access);
    const rawReplies = repliesRes.results as Array<ReviewMessage & { mentionsJson?: string | null }>;
    const { items, nextCursor } = pageOf(rawReplies.map((row) => decorateMessage(row, normalizedEmail, permit.access!)));
    return json({ ...rights, thread, replies: items, nextCursor });
  }

  if (method === "DELETE") {
    if (threadId === null) return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST, PATCH" });
    const existing = await db.prepare(
      "SELECT id, author, topic_title AS topicTitle FROM mindmap_review_threads WHERE mindmap_id = ? AND id = ?",
    ).bind(mapId, threadId).first<{ id: number; author: string; topicTitle: string }>();
    if (!existing) throw missing();
    const isAuthor = existing.author.trim().toLowerCase() === normalizedEmail;
    if (!isAuthor && permit.access !== "owner") {
      throw new HttpError(403, "只能删除自己的评论，或由导图所有者删除。");
    }
    // Atomically delete mentions (for both thread and its replies), replies, and thread.
    const results = await db.batch([
      db.prepare("DELETE FROM mindmap_review_mentions WHERE thread_id = ? AND mindmap_id = ?").bind(threadId, mapId),
      db.prepare("DELETE FROM mindmap_review_replies WHERE thread_id = ?").bind(threadId),
      db.prepare("DELETE FROM mindmap_review_threads WHERE id = ? AND mindmap_id = ?").bind(threadId, mapId),
    ]);
    if (!results[2].meta.changes) throw missing();
    return json({ deleted: true, id: threadId });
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
    const input = await reviewInput(request);
    const hasResolved = "resolved" in input;
    const hasBody = "body" in input;
    if (!hasResolved && !hasBody) throw new HttpError(400, "讨论状态无效。");

    // Validate ALL requested operations and permissions BEFORE executing any D1 write so
    // rejected 400/403/404 requests are strictly atomic with zero partial mutations.
    let resolvedValue: boolean | undefined;
    if (hasResolved) {
      if (permit.access === "viewer") throw new HttpError(403, "只有编辑者和所有者可以处理讨论。");
      if (typeof input.resolved !== "boolean") throw new HttpError(400, "讨论状态无效。");
      resolvedValue = input.resolved;
    }

    let bodyValue: string | undefined;
    let bodyMentions: string[] = [];
    let bodyMentionsJson: string | null = null;
    if (hasBody) {
      bodyValue = messageBody(input);
      const existing = await db.prepare(
        "SELECT id, author FROM mindmap_review_threads WHERE mindmap_id = ? AND id = ?",
      ).bind(mapId, threadId!).first<{ id: number; author: string }>();
      if (!existing) throw missing();
      if (existing.author.trim().toLowerCase() !== normalizedEmail) {
        throw new HttpError(403, "只能编辑自己发表的评论。");
      }
      bodyMentions = extractMentions(bodyValue);
      bodyMentionsJson = bodyMentions.length > 0 ? JSON.stringify(bodyMentions) : null;
    }

    const editedAt = hasBody ? new Date().toISOString() : undefined;

    if (hasBody && !hasResolved) {
      const runEditThread = (modern: boolean) => db.batch([
        db.prepare(
          modern
            ? "UPDATE mindmap_review_threads SET body = ?, mentions_json = ?, edited_at = ? WHERE mindmap_id = ? AND id = ?"
            : "UPDATE mindmap_review_threads SET body = ?, mentions_json = ? WHERE mindmap_id = ? AND id = ?",
        ).bind(...(modern ? [bodyValue!, bodyMentionsJson, editedAt!, mapId, threadId!] : [bodyValue!, bodyMentionsJson, mapId, threadId!])),
        db.prepare("DELETE FROM mindmap_review_mentions WHERE source_type = 'thread' AND source_id = ? AND mindmap_id = ?")
          .bind(threadId!, mapId),
        ...bodyMentions.map((mentioned) =>
          db.prepare(`
            INSERT OR IGNORE INTO mindmap_review_mentions (mentioned_email, source_type, source_id, mindmap_id, thread_id)
            VALUES (?, 'thread', ?, ?, ?)
          `).bind(mentioned, threadId!, mapId, threadId!),
        ),
      ]);
      try {
        await runEditThread(true);
      } catch (err) {
        if (!isMissingColumnError(err)) throw err;
        await runEditThread(false);
      }
      return json({ id: threadId!, body: bodyValue!, editedAt: editedAt!, mentions: bodyMentions });
    }

    if (hasBody && hasResolved) {
      // Execute body edit + mention sync + resolve state atomically in one D1 batch.
      const runCombined = (modern: boolean) => db.batch([
        guarded(`UPDATE mindmap_review_threads SET
          body = ?3,
          mentions_json = ?4,
          ${modern ? "edited_at = ?5," : ""}
          resolved_at = CASE WHEN ?${modern ? 6 : 5} THEN COALESCE(resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ELSE NULL END,
          resolved_by = CASE WHEN ?${modern ? 6 : 5} THEN COALESCE(resolved_by, ?${modern ? 7 : 6}) ELSE NULL END
          WHERE mindmap_id = ?2 AND id = ?${modern ? 8 : 7} AND EXISTS (SELECT 1 FROM permit WHERE access IN ('owner','editor'))
          RETURNING id, topic_title AS topicTitle`,
          ...(modern
            ? [bodyValue!, bodyMentionsJson, editedAt!, Number(resolvedValue!), email, threadId!]
            : [bodyValue!, bodyMentionsJson, Number(resolvedValue!), email, threadId!])),
        db.prepare("DELETE FROM mindmap_review_mentions WHERE source_type = 'thread' AND source_id = ? AND mindmap_id = ?")
          .bind(threadId!, mapId),
        ...bodyMentions.map((mentioned) =>
          db.prepare(`
            INSERT OR IGNORE INTO mindmap_review_mentions (mentioned_email, source_type, source_id, mindmap_id, thread_id)
            VALUES (?, 'thread', ?, ?, ?)
          `).bind(mentioned, threadId!, mapId, threadId!),
        ),
      ]);
      let combinedRes: D1Result[];
      try {
        combinedRes = await runCombined(true);
      } catch (err) {
        if (!isMissingColumnError(err)) throw err;
        combinedRes = await runCombined(false);
      }
      const updated = combinedRes[0].results[0] as { id: number; topicTitle: string } | undefined;
      if (!updated) throw missing();
      await recordActivity(db, {
        workspaceId: permit.workspaceId,
        mindmapId: mapId,
        actorSub: subject,
        actorEmail: normalizedEmail,
        action: resolvedValue ? "comment_resolved" : "comment_reopened",
        targetName: updated.topicTitle,
        detail: { threadId: updated.id },
      });
      return json({ id: updated.id, body: bodyValue!, editedAt: editedAt!, mentions: bodyMentions });
    }

    const updated = await guarded(`UPDATE mindmap_review_threads SET
      resolved_at = CASE WHEN ?3 THEN COALESCE(resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ELSE NULL END,
      resolved_by = CASE WHEN ?3 THEN COALESCE(resolved_by, ?4) ELSE NULL END
      WHERE mindmap_id = ?2 AND id = ?5 AND EXISTS (SELECT 1 FROM permit WHERE access IN ('owner','editor')) RETURNING id, topic_title AS topicTitle`,
      Number(resolvedValue!), email, threadId!).first<{ id: number; topicTitle: string }>();
    if (!updated) throw missing();
    await recordActivity(db, {
      workspaceId: permit.workspaceId,
      mindmapId: mapId,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: resolvedValue ? "comment_resolved" : "comment_reopened",
      targetName: updated.topicTitle,
      detail: { threadId: updated.id },
    });
    return json({ id: updated.id });
  }

  if (permit.access === "viewer" && !permit.viewersCanComment) throw new HttpError(403, "所有者尚未允许查看者发表评论。");
  const input = await reviewInput(request);
  const body = messageBody(input);
  const mentions = extractMentions(body);
  const mentionsJson = mentions.length > 0 ? JSON.stringify(mentions) : null;

  if (threadId !== null) {
    // Atomically insert reply + all @mentions in a single D1 batch using the inserted row's id via subquery or sequential guarded batch.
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
      ));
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
    ));
  }
  return json(created, 201);
}
