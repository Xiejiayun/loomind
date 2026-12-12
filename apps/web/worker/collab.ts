import { MAP_ID, OWNER_HEADER, ROOM_HEADER } from "../src/drafts/shared.js";
import type { DbClient } from "./db-session.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { activeLiveRoomSql, database, mapAccessSql, type Access } from "./permissions.js";

const MAX_UPDATE_B64_LEN = 1536 * 1024;
const MAX_COLLAB_BODY = MAX_UPDATE_B64_LEN + 8 * 1024;
const MAX_UPDATES_PER_MAP = 200;
const MAX_RETAINED_B64_BYTES = MAX_UPDATES_PER_MAP * 192 * 1024;
const LARGE_FRAME_PRUNE_THRESHOLD = 128 * 1024;
const PRUNE_EVERY_N_FRAMES = 10;
const PRESENCE_TTL_MS = 20_000;
const PRESENCE_PRUNE_MS = 60_000;
const PEER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6,8}$/;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const CURRENT_ROOM = `(? IS NULL OR (${activeLiveRoomSql}) = ?)`;

export interface CollabUpdateRow {
  seq: number;
  peerId: string;
  actor: string;
  updateB64: string;
}

export interface CollabViewport {
  x: number;
  y: number;
  scale: number;
  sheetId?: string;
}

export interface CollabPeerRecord {
  peerId: string;
  name: string;
  email?: string;
  color: string;
  selectedTopicIds: string[];
  viewport?: CollabViewport;
  presenting?: boolean;
  updatedAt: number;
}

export interface CollabSyncMeta {
  myRole: Access;
  reviewRevision: number;
  latestReviewId: number;
  openReviewCount: number;
  unreadReviewCount: number;
  latestDocRevision: number;
  viewersCanComment: boolean;
}

type RawPeerRow = {
  peerId: string;
  displayName: string;
  email?: string | null;
  color: string;
  selectedJson: string;
  viewportJson?: string | null;
  presenting?: number | null;
  updatedAt: number;
};

type RawReviewMetaRow = {
  latestThreadId: number | null;
  latestReplyId: number | null;
  threadCount: number | null;
  replyCount: number | null;
  openCount: number | null;
  resolvedCount: number | null;
  unreadThreadCount: number | null;
  unreadReplyCount: number | null;
  latestEditMarker: string | null;
};

function parsePeerRow(row: RawPeerRow): CollabPeerRecord {
  let selectedTopicIds: string[] = [];
  try {
    const parsed = JSON.parse(row.selectedJson) as unknown;
    if (Array.isArray(parsed)) {
      selectedTopicIds = parsed.filter((x): x is string => typeof x === "string").slice(0, 20);
    }
  } catch {
    selectedTopicIds = [];
  }
  let viewport: CollabViewport | undefined;
  if (row.viewportJson) {
    try {
      const vp = JSON.parse(row.viewportJson) as { x?: unknown; y?: unknown; scale?: unknown; sheetId?: unknown };
      if (
        typeof vp.x === "number" && Number.isFinite(vp.x) &&
        typeof vp.y === "number" && Number.isFinite(vp.y) &&
        typeof vp.scale === "number" && Number.isFinite(vp.scale) && vp.scale > 0
      ) {
        viewport = {
          x: vp.x,
          y: vp.y,
          scale: vp.scale,
          ...(typeof vp.sheetId === "string" && vp.sheetId.length > 0 ? { sheetId: vp.sheetId } : {}),
        };
      }
    } catch {
      viewport = undefined;
    }
  }
  const email = typeof row.email === "string" && row.email.trim() ? row.email.trim() : undefined;
  return {
    peerId: row.peerId,
    name: row.displayName,
    ...(email ? { email } : {}),
    color: row.color,
    selectedTopicIds,
    ...(viewport ? { viewport } : {}),
    ...(row.presenting ? { presenting: true } : {}),
    updatedAt: row.updatedAt,
  };
}

function hashMarkerToInt(marker: string): number {
  let h = 2166136261;
  for (let i = 0; i < marker.length; i += 1) {
    h ^= marker.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 100_000;
}

function buildSyncMeta(
  myRole: Access,
  latestDocRevision: number,
  viewersCanComment: number,
  reviewRow: RawReviewMetaRow | undefined,
): CollabSyncMeta {
  const latestThreadId = Number(reviewRow?.latestThreadId ?? 0);
  const latestReplyId = Number(reviewRow?.latestReplyId ?? 0);
  const threadCount = Number(reviewRow?.threadCount ?? 0);
  const replyCount = Number(reviewRow?.replyCount ?? 0);
  const openCount = Number(reviewRow?.openCount ?? 0);
  const resolvedCount = Number(reviewRow?.resolvedCount ?? 0);
  const unreadThreadCount = Number(reviewRow?.unreadThreadCount ?? 0);
  const unreadReplyCount = Number(reviewRow?.unreadReplyCount ?? 0);
  const latestReviewId = Math.max(latestThreadId, latestReplyId);
  const editHash = reviewRow?.latestEditMarker ? hashMarkerToInt(reviewRow.latestEditMarker) : 0;
  // Deterministic non-negative integer that changes whenever any thread/reply is created, edited, resolved/reopened, or deleted.
  const reviewRevision =
    (latestThreadId * 31 + latestReplyId * 17 + threadCount * 7 + replyCount * 5 + resolvedCount * 13 + editHash) >>> 0;
  return {
    myRole,
    reviewRevision,
    latestReviewId,
    openReviewCount: openCount,
    unreadReviewCount: unreadThreadCount + unreadReplyCount,
    latestDocRevision,
    viewersCanComment: Boolean(viewersCanComment),
  };
}

function activePeersQuery(db: DbClient, mapId: string, nowMs: number, includeEmailColumn: boolean) {
  const cutoff = nowMs - PRESENCE_TTL_MS;
  return db.prepare(`
    SELECT peer_id AS peerId, display_name AS displayName,
      ${includeEmailColumn ? "email," : "NULL AS email,"}
      color, selected_json AS selectedJson,
      viewport_json AS viewportJson, presenting, updated_at AS updatedAt
    FROM mindmap_presence
    WHERE mindmap_id = ? AND updated_at >= ?
    ORDER BY updated_at DESC
    LIMIT 24
  `).bind(mapId, cutoff);
}

function reviewMetaQuery(
  db: DbClient,
  mapId: string,
  subject: string,
  normalizedEmail: string,
  includeEditedAt: boolean,
) {
  const threadEditExpr = includeEditedAt ? "COALESCE(MAX(t.edited_at), '')" : "''";
  const replyEditExpr = includeEditedAt ? "COALESCE(MAX(r.edited_at), '')" : "''";
  return db.prepare(`
    WITH last_read AS (
      SELECT COALESCE((SELECT last_read_at FROM mindmap_review_reads WHERE mindmap_id = ?1 AND user_sub = ?2), '') AS ts
    ),
    t_agg AS (
      SELECT
        COALESCE(MAX(t.id), 0) AS latestThreadId,
        COUNT(*) AS threadCount,
        COALESCE(SUM(CASE WHEN t.resolved_at IS NULL THEN 1 ELSE 0 END), 0) AS openCount,
        COALESCE(SUM(CASE WHEN t.resolved_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS resolvedCount,
        COALESCE(SUM(CASE WHEN lower(t.author) != ?3 AND t.created_at > (SELECT ts FROM last_read) THEN 1 ELSE 0 END), 0) AS unreadThreadCount,
        ${threadEditExpr} AS maxThreadEdit
      FROM mindmap_review_threads t
      WHERE t.mindmap_id = ?1
    ),
    r_agg AS (
      SELECT
        COALESCE(MAX(r.id), 0) AS latestReplyId,
        COUNT(*) AS replyCount,
        COALESCE(SUM(CASE WHEN lower(r.author) != ?3 AND r.created_at > (SELECT ts FROM last_read) THEN 1 ELSE 0 END), 0) AS unreadReplyCount,
        ${replyEditExpr} AS maxReplyEdit
      FROM mindmap_review_replies r
      JOIN mindmap_review_threads t ON t.id = r.thread_id
      WHERE t.mindmap_id = ?1
    )
    SELECT
      t_agg.latestThreadId,
      r_agg.latestReplyId,
      t_agg.threadCount,
      r_agg.replyCount,
      t_agg.openCount,
      t_agg.resolvedCount,
      t_agg.unreadThreadCount,
      r_agg.unreadReplyCount,
      (t_agg.maxThreadEdit || '|' || r_agg.maxReplyEdit) AS latestEditMarker
    FROM t_agg, r_agg
  `).bind(mapId, subject, normalizedEmail);
}

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named/i.test(msg);
}

function parseViewportInput(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const vp = raw as { x?: unknown; y?: unknown; scale?: unknown; sheetId?: unknown };
  if (
    typeof vp.x !== "number" || !Number.isFinite(vp.x) ||
    typeof vp.y !== "number" || !Number.isFinite(vp.y) ||
    typeof vp.scale !== "number" || !Number.isFinite(vp.scale) || vp.scale <= 0
  ) {
    return null;
  }
  return JSON.stringify({
    x: Math.round(vp.x * 10) / 10,
    y: Math.round(vp.y * 10) / 10,
    scale: Math.round(vp.scale * 1000) / 1000,
    ...(typeof vp.sheetId === "string" && vp.sheetId.trim() ? { sheetId: vp.sheetId.trim().slice(0, 64) } : {}),
  });
}

export async function handleCollab(
  request: Request,
  env: Env,
  subject: string | undefined,
  id: string,
  email?: string,
) {
  if (request.method !== "GET" && request.method !== "POST") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST" });
  }
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (request.method === "POST") requireOrigin(request, env);
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  const nowMs = Date.now();
  const room = request.headers.get(ROOM_HEADER);
  if (room !== null && !MAP_ID.test(room)) throw new HttpError(400, "无效的协作房间。");
  const normalizedEmail = typeof email === "string" && email.trim() ? email.trim().toLowerCase() : "";

  if (request.method === "GET") {
    const url = new URL(request.url);
    const sinceRaw = url.searchParams.get("since") ?? "0";
    const since = /^\d{1,15}$/.test(sinceRaw) ? Number(sinceRaw) : 0;

    // Single permission evaluation in headRes (resolves role, revision, room, viewersCanComment);
    // updates, peers, and lightweight review metadata are discarded unless headRes authorizes access.
    const runGetBatch = (modernSchema: boolean) => db.batch([
      db.prepare(`
        SELECT m.revision, m.viewers_can_comment AS viewersCanComment, (${activeLiveRoomSql}) AS room,
          CASE
            WHEN m.owner = ?1 THEN 'owner'
            WHEN w.owner = ?1 OR wm.role = 'editor' OR mm.role = 'editor' THEN 'editor'
            WHEN wm.role = 'viewer' OR mm.role = 'viewer' THEN 'viewer'
            ELSE NULL
          END AS access
        FROM mindmaps AS m
        LEFT JOIN workspaces w ON w.id = m.workspace_id
        LEFT JOIN workspace_members wm ON wm.workspace_id = m.workspace_id AND wm.subject = ?1
        LEFT JOIN mindmap_members mm ON mm.mindmap_id = m.id AND mm.subject = ?1
        WHERE m.id = ?2 AND m.deleted_at IS NULL
      `).bind(subject, id),
      db.prepare(`
        WITH candidates AS (
          SELECT seq, COALESCE(byte_size, octet_length(update_b64)) AS size FROM mindmap_crdt_updates
          WHERE mindmap_id = ? AND room IS ? AND seq > ?
          ORDER BY seq LIMIT 100
        ), page AS (
          SELECT seq, SUM(size) OVER (ORDER BY seq) AS bytes FROM candidates
        )
        SELECT entry.seq, entry.peer_id AS peerId, entry.actor, entry.update_b64 AS updateB64
        FROM page JOIN mindmap_crdt_updates AS entry ON entry.seq = page.seq
        WHERE page.bytes <= ? OR page.seq = (SELECT MIN(seq) FROM page)
        ORDER BY entry.seq
      `).bind(id, room, since, MAX_UPDATE_B64_LEN),
      activePeersQuery(db, id, nowMs, modernSchema),
      reviewMetaQuery(db, id, subject, normalizedEmail, modernSchema),
    ]);

    let batchResults: D1Result[];
    try {
      batchResults = await runGetBatch(true);
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      batchResults = await runGetBatch(false);
    }
    const [headRes, updatesRes, peersRes, reviewRes] = batchResults;

    const head = headRes.results[0] as {
      revision: number;
      viewersCanComment: number;
      room: string | null;
      access: Access | null;
    } | undefined;
    if (!head?.access) throw new HttpError(404, "导图不存在或无权访问。");
    if (room && room !== head.room) throw new HttpError(409, "协作历史已更新，请同步云端版本。");

    const updates = updatesRes.results as CollabUpdateRow[];
    const peers = (peersRes.results as RawPeerRow[]).map(parsePeerRow);
    const latestSeq = updates.length > 0 ? updates[updates.length - 1].seq : since;
    const meta = buildSyncMeta(
      head.access,
      head.revision,
      head.viewersCanComment,
      reviewRes.results[0] as RawReviewMetaRow | undefined,
    );
    return json({ latestSeq, updates, peers, meta, ...(room && { revision: head.revision }) });
  }

  // POST: validate payload before hitting D1, check access/room once, then perform guarded writes.
  const body = await readJson(request, MAX_COLLAB_BODY, "协作同步数据过大。");
  if (!body || typeof body !== "object") throw new HttpError(400, "协作同步请求无效。");
  const rec = body as Record<string, unknown>;

  const peerId = typeof rec.peerId === "string" ? rec.peerId.trim() : "";
  if (!PEER_ID_RE.test(peerId)) throw new HttpError(400, "无效的协作者标识。");

  const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim().slice(0, 40) : "Collaborator";
  const color = typeof rec.color === "string" && HEX_COLOR_RE.test(rec.color) ? rec.color.toUpperCase() : "#3B82F6FF";
  const selectedTopicIds = Array.isArray(rec.selectedTopicIds)
    ? rec.selectedTopicIds.filter((x): x is string => typeof x === "string" && x.length <= 64).slice(0, 20)
    : [];
  const viewportJson = parseViewportInput(rec.viewport);
  const presenting = rec.presenting === true ? 1 : 0;

  const updateB64 = typeof rec.updateB64 === "string" && rec.updateB64.length > 0 ? rec.updateB64 : null;
  if (updateB64) {
    if (updateB64.length > MAX_UPDATE_B64_LEN) throw new HttpError(413, "协作同步数据过大。");
    if (!BASE64_RE.test(updateB64)) {
      throw new HttpError(400, "无效的 CRDT 更新数据。");
    }
  }

  // Single head access check eliminates repeated mapAccessSql() subqueries across presence, CRDT insert, and prune statements.
  // For CRDT writes, we still keep the room/write predicate atomic on the INSERT statement to guard against concurrent room switches or revocations.
  const headQuery = db.prepare(`
    SELECT m.revision, m.viewers_can_comment AS viewersCanComment, (${activeLiveRoomSql}) AS room,
      CASE
        WHEN m.owner = ?1 THEN 'owner'
        WHEN w.owner = ?1 OR wm.role = 'editor' OR mm.role = 'editor' THEN 'editor'
        WHEN wm.role = 'viewer' OR mm.role = 'viewer' THEN 'viewer'
        ELSE NULL
      END AS access
    FROM mindmaps m
    LEFT JOIN workspaces w ON w.id = m.workspace_id
    LEFT JOIN workspace_members wm ON wm.workspace_id = m.workspace_id AND wm.subject = ?1
    LEFT JOIN mindmap_members mm ON mm.mindmap_id = m.id AND mm.subject = ?1
    WHERE m.id = ?2 AND m.deleted_at IS NULL
  `).bind(subject, id);

  const runPostBatch = (modernSchema: boolean) => {
    const batch: D1PreparedStatement[] = [headQuery];
    if (updateB64) {
      batch.push(db.prepare(
        `INSERT INTO mindmap_crdt_updates (mindmap_id, peer_id, actor, update_b64, room, byte_size)
         SELECT m.id, ?, ?, ?, ?, ? FROM mindmaps m
         WHERE m.id = ? AND ${mapAccessSql(true)} AND ${CURRENT_ROOM}`,
      ).bind(peerId, subject, updateB64, room, updateB64.length, id, subject, subject, subject, subject, room, room));
    }
    if (modernSchema) {
      batch.push(
        db.prepare(`
          INSERT INTO mindmap_presence (mindmap_id, peer_id, actor, display_name, email, color, selected_json, viewport_json, presenting, updated_at)
          SELECT m.id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM mindmaps m WHERE m.id = ? AND ${mapAccessSql()} AND ${CURRENT_ROOM}
          ON CONFLICT(mindmap_id, peer_id) DO UPDATE SET
            display_name = excluded.display_name,
            email = COALESCE(excluded.email, mindmap_presence.email),
            color = excluded.color,
            selected_json = excluded.selected_json,
            viewport_json = excluded.viewport_json,
            presenting = excluded.presenting,
            updated_at = excluded.updated_at
          WHERE mindmap_presence.actor = excluded.actor
        `).bind(
          peerId,
          subject,
          name,
          normalizedEmail || null,
          color,
          JSON.stringify(selectedTopicIds),
          viewportJson,
          presenting,
          nowMs,
          id,
          subject,
          subject,
          subject,
          subject,
          room,
          room,
        ),
      );
    } else {
      batch.push(
        db.prepare(`
          INSERT INTO mindmap_presence (mindmap_id, peer_id, actor, display_name, color, selected_json, viewport_json, presenting, updated_at)
          SELECT m.id, ?, ?, ?, ?, ?, ?, ?, ? FROM mindmaps m WHERE m.id = ? AND ${mapAccessSql()} AND ${CURRENT_ROOM}
          ON CONFLICT(mindmap_id, peer_id) DO UPDATE SET
            display_name = excluded.display_name,
            color = excluded.color,
            selected_json = excluded.selected_json,
            viewport_json = excluded.viewport_json,
            presenting = excluded.presenting,
            updated_at = excluded.updated_at
          WHERE mindmap_presence.actor = excluded.actor
        `).bind(
          peerId,
          subject,
          name,
          color,
          JSON.stringify(selectedTopicIds),
          viewportJson,
          presenting,
          nowMs,
          id,
          subject,
          subject,
          subject,
          subject,
          room,
          room,
        ),
      );
    }
    batch.push(activePeersQuery(db, id, nowMs, modernSchema));
    return db.batch(batch);
  };

  let results: D1Result[];
  try {
    results = await runPostBatch(true);
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    results = await runPostBatch(false);
  }

  const head = results[0].results[0] as {
    revision: number;
    viewersCanComment: number;
    access: Access | null;
    room: string | null;
  } | undefined;
  if (!head?.access) throw new HttpError(404, "导图不存在或无权访问。");
  if (room && room !== head.room) throw new HttpError(409, "协作历史已更新，请同步云端版本。");
  if (updateB64 && head.access !== "owner" && head.access !== "editor") {
    throw new HttpError(403, "只读协作者不能提交编辑更新。");
  }
  if (updateB64 && !results[1].meta.changes) throw new HttpError(409, "协作历史已更新，请同步云端版本。");

  const seq = updateB64 ? Number(results[1].meta.last_row_id) : 0;
  // Post-authorization maintenance writes (never executed for unauthorized requests):
  // 1) Probabilistic stale presence pruning (~1 in 20 writes)
  // 2) Throttled CRDT frame retention pruning (every 10th frame or frames > 128 KiB), cutting write amplification ~10x.
  const maintenanceBatch: D1PreparedStatement[] = [];
  if (Math.random() < 0.05) {
    maintenanceBatch.push(
      db.prepare("DELETE FROM mindmap_presence WHERE mindmap_id = ? AND updated_at < ?")
        .bind(id, nowMs - PRESENCE_PRUNE_MS),
    );
  }
  if (updateB64 && (seq % PRUNE_EVERY_N_FRAMES === 0 || updateB64.length > LARGE_FRAME_PRUNE_THRESHOLD)) {
    maintenanceBatch.push(
      db.prepare(`
        DELETE FROM mindmap_crdt_updates WHERE mindmap_id = ?
          AND seq <= (
            SELECT MAX(seq) FROM (
              SELECT seq, ROW_NUMBER() OVER (ORDER BY seq DESC) AS position,
                SUM(COALESCE(byte_size, octet_length(update_b64))) OVER (ORDER BY seq DESC) AS bytes
              FROM mindmap_crdt_updates WHERE mindmap_id = ?
            ) WHERE position > ? OR bytes > ?
          )
      `).bind(id, id, MAX_UPDATES_PER_MAP, MAX_RETAINED_B64_BYTES),
    );
  }
  if (maintenanceBatch.length > 0) {
    await db.batch(maintenanceBatch).catch(() => {});
  }

  const peers = (results[results.length - 1].results as RawPeerRow[]).map(parsePeerRow);
  return json({
    seq,
    peers,
    meta: {
      myRole: head.access,
      latestDocRevision: head.revision,
      viewersCanComment: Boolean(head.viewersCanComment),
    },
  });
}
