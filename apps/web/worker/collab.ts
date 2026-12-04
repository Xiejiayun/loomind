import { MAP_ID, OWNER_HEADER, ROOM_HEADER } from "../src/drafts/shared.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database, mapAccessSql, type Access } from "./permissions.js";

const MAX_UPDATE_B64_LEN = 1536 * 1024;
const MAX_COLLAB_BODY = MAX_UPDATE_B64_LEN + 8 * 1024;
const MAX_UPDATES_PER_MAP = 200;
const MAX_RETAINED_B64_BYTES = MAX_UPDATES_PER_MAP * 192 * 1024;
const PRESENCE_TTL_MS = 20_000;
const PRESENCE_PRUNE_MS = 60_000;
const PEER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6,8}$/;
const BASE64_RE = /^[A-Za-z0-9+/=]+$/;
const CURRENT_ROOM = `(? IS NULL OR EXISTS (SELECT 1 FROM mindmap_live_parts part WHERE part.mindmap_id = m.id
  AND part.part = 0 AND part.revision = m.revision AND part.token = m.checkpoint_token AND part.room = ?))`;

export interface CollabUpdateRow {
  seq: number;
  peerId: string;
  actor: string;
  updateB64: string;
}

export interface CollabPeerRecord {
  peerId: string;
  name: string;
  color: string;
  selectedTopicIds: string[];
  viewport?: { x: number; y: number; scale: number; sheetId?: string };
  presenting?: boolean;
  updatedAt: number;
}

function parsePeerRow(row: {
  peerId: string;
  displayName: string;
  color: string;
  selectedJson: string;
  viewportJson?: string | null;
  presenting?: number | null;
  updatedAt: number;
}): CollabPeerRecord {
  let selectedTopicIds: string[] = [];
  try {
    const parsed = JSON.parse(row.selectedJson) as unknown;
    if (Array.isArray(parsed)) {
      selectedTopicIds = parsed.filter((x): x is string => typeof x === "string").slice(0, 20);
    }
  } catch {
    selectedTopicIds = [];
  }
  let viewport: CollabPeerRecord["viewport"];
  if (row.viewportJson) {
    try {
      const vp = JSON.parse(row.viewportJson) as { x?: unknown; y?: unknown; scale?: unknown; sheetId?: unknown };
      if (typeof vp.x === "number" && typeof vp.y === "number" && typeof vp.scale === "number") {
        viewport = {
          x: vp.x,
          y: vp.y,
          scale: vp.scale,
          ...(typeof vp.sheetId === "string" ? { sheetId: vp.sheetId } : {}),
        };
      }
    } catch {
      viewport = undefined;
    }
  }
  return {
    peerId: row.peerId,
    name: row.displayName,
    color: row.color,
    selectedTopicIds,
    ...(viewport ? { viewport } : {}),
    ...(row.presenting ? { presenting: true } : {}),
    updatedAt: row.updatedAt,
  };
}

function activePeersQuery(db: D1Database, subject: string, mapId: string, nowMs: number) {
  const cutoff = nowMs - PRESENCE_TTL_MS;
  return db.prepare(`
    SELECT peer_id AS peerId, display_name AS displayName, color, selected_json AS selectedJson,
      viewport_json AS viewportJson, presenting, updated_at AS updatedAt
    FROM mindmap_presence
    WHERE mindmap_id = ? AND updated_at >= ? AND EXISTS (SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql()})
    ORDER BY updated_at DESC
    LIMIT 24
  `).bind(mapId, cutoff, subject, subject, subject, subject);
}

type RawPeerRow = {
  peerId: string;
  displayName: string;
  color: string;
  selectedJson: string;
  viewportJson?: string | null;
  presenting?: number | null;
  updatedAt: number;
};

export async function handleCollab(
  request: Request,
  env: Env,
  subject: string | undefined,
  id: string,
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

  if (request.method === "GET") {
    const url = new URL(request.url);
    const sinceRaw = url.searchParams.get("since") ?? "0";
    const since = /^\d{1,15}$/.test(sinceRaw) ? Number(sinceRaw) : 0;

    const [headRes, updatesRes, peersRes] = await db.batch([
      db.prepare(`
        SELECT m.revision, part.room
        FROM mindmaps AS m
        LEFT JOIN mindmap_live_parts AS part
          ON part.mindmap_id = m.id AND part.token = m.checkpoint_token AND part.revision = m.revision AND part.part = 0
        WHERE m.id = ? AND ${mapAccessSql()}
      `).bind(id, subject, subject, subject, subject),
      db.prepare(`
        WITH candidates AS (
          SELECT seq, octet_length(update_b64) AS size FROM mindmap_crdt_updates
          WHERE mindmap_id = ? AND room IS ? AND seq > ? AND EXISTS (
            SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql()} AND ${CURRENT_ROOM})
          ORDER BY seq LIMIT 100
        ), page AS (
          SELECT seq, SUM(size) OVER (ORDER BY seq) AS bytes FROM candidates
        )
        SELECT entry.seq, entry.peer_id AS peerId, entry.actor, entry.update_b64 AS updateB64
        FROM page JOIN mindmap_crdt_updates AS entry ON entry.seq = page.seq
        WHERE page.bytes <= ? ORDER BY entry.seq
      `).bind(id, room, since, subject, subject, subject, subject, room, room, MAX_UPDATE_B64_LEN),
      activePeersQuery(db, subject, id, nowMs),
    ]);

    const head = headRes.results[0] as { revision: number; room: string | null } | undefined;
    if (!head) throw new HttpError(404, "导图不存在或无权访问。");
    if (room && room !== head.room) throw new HttpError(409, "协作历史已更新，请同步云端版本。");

    const updates = updatesRes.results as CollabUpdateRow[];
    const peers = (peersRes.results as RawPeerRow[]).map(parsePeerRow);
    const latestSeq = updates.length > 0 ? updates[updates.length - 1].seq : since;
    return json({ latestSeq, updates, peers, ...(room && { revision: head.revision }) });
  }

  // POST: validate payload before hitting D1, then execute access/room check + writes in a single batch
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
  const rawViewport = rec.viewport && typeof rec.viewport === "object" && !Array.isArray(rec.viewport)
    ? rec.viewport as { x?: unknown; y?: unknown; scale?: unknown; sheetId?: unknown }
    : null;
  const viewportJson =
    rawViewport && typeof rawViewport.x === "number" && Number.isFinite(rawViewport.x) &&
    typeof rawViewport.y === "number" && Number.isFinite(rawViewport.y) &&
    typeof rawViewport.scale === "number" && Number.isFinite(rawViewport.scale) && rawViewport.scale > 0
      ? JSON.stringify({
          x: Math.round(rawViewport.x * 10) / 10,
          y: Math.round(rawViewport.y * 10) / 10,
          scale: Math.round(rawViewport.scale * 1000) / 1000,
          ...(typeof rawViewport.sheetId === "string" ? { sheetId: rawViewport.sheetId.slice(0, 64) } : {}),
        })
      : null;
  const presenting = rec.presenting === true ? 1 : 0;

  const updateB64 = typeof rec.updateB64 === "string" && rec.updateB64.length > 0 ? rec.updateB64 : null;
  if (updateB64) {
    if (updateB64.length > MAX_UPDATE_B64_LEN) throw new HttpError(413, "协作同步数据过大。");
    if (!BASE64_RE.test(updateB64)) {
      throw new HttpError(400, "无效的 CRDT 更新数据。");
    }
  }

  const headQuery = db.prepare(`
    SELECT part.room,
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
    LEFT JOIN mindmap_live_parts part
      ON part.mindmap_id = m.id AND part.token = m.checkpoint_token AND part.revision = m.revision AND part.part = 0
    WHERE m.id = ?2
  `).bind(subject, id);

  const batch: D1PreparedStatement[] = [headQuery];
  if (updateB64) {
    batch.push(db.prepare(
      `INSERT INTO mindmap_crdt_updates (mindmap_id, peer_id, actor, update_b64, room) SELECT m.id, ?, ?, ?, ? FROM mindmaps m
        WHERE m.id = ? AND ${mapAccessSql(true)} AND ${CURRENT_ROOM}`,
    ).bind(peerId, subject, updateB64, room, id, subject, subject, subject, subject, room, room));
  }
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
    `).bind(peerId, subject, name, color, JSON.stringify(selectedTopicIds), viewportJson, presenting, nowMs, id, subject, subject, subject, subject, room, room),
    db.prepare(`DELETE FROM mindmap_presence WHERE mindmap_id = ? AND updated_at < ?
      AND EXISTS (SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql()})`)
      .bind(id, nowMs - PRESENCE_PRUNE_MS, subject, subject, subject, subject),
  );
  if (updateB64) {
    batch.push(
      db.prepare(`
        DELETE FROM mindmap_crdt_updates WHERE mindmap_id = ?
          AND EXISTS (SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql(true)})
          AND seq <= (
            SELECT MAX(seq) FROM (
              SELECT seq, ROW_NUMBER() OVER (ORDER BY seq DESC) AS position,
                SUM(octet_length(update_b64)) OVER (ORDER BY seq DESC) AS bytes
              FROM mindmap_crdt_updates WHERE mindmap_id = ?
            ) WHERE position > ? OR bytes > ?
          )
      `).bind(id, subject, subject, subject, subject, id, MAX_UPDATES_PER_MAP, MAX_RETAINED_B64_BYTES),
    );
  }
  batch.push(activePeersQuery(db, subject, id, nowMs));

  const results = await db.batch(batch);
  const head = results[0].results[0] as { access: Access | null; room: string | null } | undefined;
  if (!head?.access) throw new HttpError(404, "导图不存在或无权访问。");
  if (room && room !== head.room) throw new HttpError(409, "协作历史已更新，请同步云端版本。");
  if (updateB64 && head.access !== "owner" && head.access !== "editor") {
    throw new HttpError(403, "只读协作者不能提交编辑更新。");
  }
  if (updateB64 && !results[1].meta.changes) throw new HttpError(409, "协作历史已更新，请同步云端版本。");
  const seq = updateB64 ? Number(results[1].meta.last_row_id) : 0;
  const peers = (results[results.length - 1].results as RawPeerRow[]).map(parsePeerRow);
  return json({ seq, peers });
}
