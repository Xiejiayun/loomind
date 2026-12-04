import { extractCrossMapLinks, extractTopicSearchEntries, type MindmapDocument } from "@mindmap/core/model";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { HttpError, json } from "./http.js";
import { database, mapAccessSql } from "./permissions.js";

export interface KnowledgeSearchHit {
  mapId: string;
  mapTitle: string;
  sheetId: string;
  topicId: string;
  title: string;
  snippet: string;
  updatedAt: string;
}

export interface BacklinkRecord {
  sourceMapId: string;
  sourceMapTitle: string;
  sourceSheetId: string;
  sourceTopicId: string;
  sourceTitle: string;
  targetTopicId: string;
  label: string | null;
}

/**
 * Rebuilds the per-map topic search index (regular table + FTS5) and cross-map link table.
 * Best-effort so search indexing failures never block a cloud document save.
 */
export async function syncKnowledgeIndex(db: D1Database, mapId: string, doc: MindmapDocument): Promise<void> {
  const entries = extractTopicSearchEntries(doc, 500);
  const links = extractCrossMapLinks(doc).slice(0, 200);

  const stmts: D1PreparedStatement[] = [
    db.prepare("DELETE FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId),
    db.prepare("DELETE FROM mindmap_topic_fts WHERE mindmap_id = ?").bind(mapId),
    db.prepare("DELETE FROM mindmap_cross_links WHERE source_map_id = ?").bind(mapId),
  ];

  // Multi-row inserts stay well under SQLite's 999 parameter limit (16 rows * 5 params = 80 params/stmt)
  const ENTRY_CHUNK = 16;
  for (let i = 0; i < entries.length; i += ENTRY_CHUNK) {
    const slice = entries.slice(i, i + ENTRY_CHUNK);
    const placeholders = slice.map(() => "(?, ?, ?, ?, ?)").join(", ");
    const params: string[] = [];
    for (const entry of slice) {
      params.push(mapId, entry.sheetId, entry.topicId, entry.title, entry.body);
    }
    stmts.push(
      db.prepare(`INSERT INTO mindmap_topic_index (mindmap_id, sheet_id, topic_id, title, body) VALUES ${placeholders}`).bind(...params),
      db.prepare(`INSERT INTO mindmap_topic_fts (mindmap_id, sheet_id, topic_id, title, body) VALUES ${placeholders}`).bind(...params),
    );
  }

  const LINK_CHUNK = 12;
  for (let i = 0; i < links.length; i += LINK_CHUNK) {
    const slice = links.slice(i, i + LINK_CHUNK);
    const placeholders = slice.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ");
    const params: (string | null)[] = [];
    for (const link of slice) {
      params.push(mapId, link.sourceSheetId, link.sourceTopicId, link.sourceTitle, link.targetMapId, link.targetTopicId, link.label ?? null);
    }
    stmts.push(
      db.prepare(`
        INSERT OR REPLACE INTO mindmap_cross_links
          (source_map_id, source_sheet_id, source_topic_id, source_title, target_map_id, target_topic_id, label)
        VALUES ${placeholders}
      `).bind(...params),
    );
  }

  await db.batch(stmts);
}

export async function clearKnowledgeIndex(db: D1Database, mapId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId),
    db.prepare("DELETE FROM mindmap_topic_fts WHERE mindmap_id = ?").bind(mapId),
    db.prepare("DELETE FROM mindmap_cross_links WHERE source_map_id = ?").bind(mapId),
  ]).catch(() => {});
}

function buildFtsQuery(raw: string): string | null {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/["'()*^:]/g, "").trim())
    .filter((token) => token.length >= 2)
    .slice(0, 6);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"*`).join(" AND ");
}

export async function queryKnowledgeForSubject(
  db: D1Database,
  subject: string,
  rawQuery: string,
  limit = 20,
): Promise<KnowledgeSearchHit[]> {
  const q = rawQuery.trim().slice(0, 160);
  if (!q) return [];
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const likePattern = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const ftsQuery = buildFtsQuery(q);

  const hitsByKey = new Map<string, KnowledgeSearchHit>();

  if (ftsQuery) {
    try {
      const ftsRes = await db.prepare(`
        SELECT f.mindmap_id AS mapId, m.title AS mapTitle, f.sheet_id AS sheetId, f.topic_id AS topicId,
          f.title AS title, substr(f.body, 1, 220) AS snippet, m.updated_at AS updatedAt
        FROM mindmap_topic_fts f
        JOIN mindmaps m ON m.id = f.mindmap_id
        WHERE mindmap_topic_fts MATCH ? AND ${mapAccessSql()}
        ORDER BY m.updated_at DESC
        LIMIT ?
      `).bind(ftsQuery, subject, subject, subject, subject, safeLimit).all<KnowledgeSearchHit>();
      for (const row of ftsRes.results) {
        hitsByKey.set(`${row.mapId}:${row.sheetId}:${row.topicId}`, row);
      }
    } catch {
      // Fall through cleanly to LIKE substring search (handles CJK & punctuation queries)
    }
  }

  if (hitsByKey.size < safeLimit) {
    const remaining = safeLimit - hitsByKey.size;
    const likeRes = await db.prepare(`
      SELECT idx.mindmap_id AS mapId, m.title AS mapTitle, idx.sheet_id AS sheetId, idx.topic_id AS topicId,
        idx.title AS title, substr(idx.body, 1, 220) AS snippet, m.updated_at AS updatedAt
      FROM mindmap_topic_index idx
      JOIN mindmaps m ON m.id = idx.mindmap_id
      WHERE (idx.title LIKE ? ESCAPE '\\' OR idx.body LIKE ? ESCAPE '\\') AND ${mapAccessSql()}
      ORDER BY m.updated_at DESC
      LIMIT ?
    `).bind(likePattern, likePattern, subject, subject, subject, subject, remaining).all<KnowledgeSearchHit>();
    for (const row of likeRes.results) {
      const key = `${row.mapId}:${row.sheetId}:${row.topicId}`;
      if (!hitsByKey.has(key)) hitsByKey.set(key, row);
    }
  }

  return Array.from(hitsByKey.values()).slice(0, safeLimit);
}

export async function handleKnowledgeSearch(request: Request, env: Env, subject: string | undefined) {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后检索知识库。");
  if (request.headers.get(OWNER_HEADER) && request.headers.get(OWNER_HEADER) !== subject) {
    throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  }
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const limitRaw = Number(url.searchParams.get("limit") ?? 20);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 20;
  const results = await queryKnowledgeForSubject(database(env), subject, q, limit);
  return json({ results });
}

export async function handleBacklinks(request: Request, env: Env, subject: string | undefined, mapId: string) {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后查看反向引用。");
  if (request.headers.get(OWNER_HEADER) && request.headers.get(OWNER_HEADER) !== subject) {
    throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  }
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  const { results } = await db.prepare(`
    SELECT l.source_map_id AS sourceMapId, m.title AS sourceMapTitle, l.source_sheet_id AS sourceSheetId,
      l.source_topic_id AS sourceTopicId, l.source_title AS sourceTitle,
      l.target_topic_id AS targetTopicId, l.label AS label
    FROM mindmap_cross_links l
    JOIN mindmaps m ON m.id = l.source_map_id
    WHERE l.target_map_id = ? AND ${mapAccessSql()}
    ORDER BY m.updated_at DESC
    LIMIT 100
  `).bind(mapId, subject, subject, subject, subject).all<BacklinkRecord>();

  return json({ backlinks: results });
}
