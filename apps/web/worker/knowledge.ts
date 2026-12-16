import { extractCrossMapLinks, extractTopicSearchEntries, type MindmapDocument } from "@mindmap/core/model";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { sha256HexString } from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { HttpError, json } from "./http.js";
import { accessibleMindmapIdsSql, database, mapAccessSql } from "./permissions.js";

const TOPICS_PER_MAP = 500;
const LINKS_PER_MAP = 200;
const INDEX_WINDOW = 50;
const BACKLINK_PAGE = 100;

export interface KnowledgeSearchHit {
  mapId: string;
  mapTitle: string;
  sheetId: string;
  topicId: string;
  title: string;
  snippet: string;
  updatedAt: string;
  matchKind?: "keyword";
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
 * Incrementally synchronizes the per-map topic search index (`mindmap_topic_index`,
 * backed by External Content Trigram FTS5 triggers) and cross-map link table.
 */
export async function syncKnowledgeIndex(
  db: DbClient,
  mapId: string,
  doc: MindmapDocument,
  options: { revision: number; saveToken: string | null; force?: boolean },
): Promise<{ skipped: boolean; inserted: number; updated: number; deleted: number }> {
  const entries = extractTopicSearchEntries(doc, TOPICS_PER_MAP);
  const links = extractCrossMapLinks(doc).slice(0, LINKS_PER_MAP);
  const indexHash = await sha256HexString(JSON.stringify({ entries, links }));

  const guard = "id = ?1 AND revision = ?2 AND save_token IS ?3 AND deleted_at IS NULL";
  const params = [mapId, options.revision, options.saveToken];
  const skipped = { skipped: true, inserted: 0, updated: 0, deleted: 0 };
  const publish = () => db.prepare(`
    UPDATE mindmaps SET text_index_hash = ?4, text_index_revision = revision, text_index_attempted_at = 0
    WHERE ${guard} RETURNING id
  `).bind(...params, indexHash);
  const current = await db.prepare(`
    SELECT text_index_hash AS hash, text_index_revision AS indexedRevision FROM mindmaps WHERE ${guard}
  `).bind(...params).first<{ hash: string | null; indexedRevision: number }>();
  if (!current) return skipped;
  if (!options.force && current.indexedRevision > 0 && current.hash === indexHash) {
    if (current.indexedRevision !== options.revision) await publish().run();
    return skipped;
  }

  const existingRes = await db.prepare(`
    SELECT id, sheet_id AS sheetId, topic_id AS topicId, title, body, content_hash AS contentHash
    FROM mindmap_topic_index
    WHERE mindmap_id = ?
  `).bind(mapId).all<{
    id: number;
    sheetId: string;
    topicId: string;
    title: string;
    body: string;
    contentHash: string | null;
  }>();

  const existingByKey = new Map<string, (typeof existingRes.results)[number]>();
  for (const row of existingRes.results) {
    existingByKey.set(`${row.sheetId}\0${row.topicId}`, row);
  }

  const seenKeys = new Set<string>();
  const toUpsert: Array<{ sheetId: string; topicId: string; title: string; body: string; hash: string }> = [];
  let insertedCount = 0;
  let updatedCount = 0;

  const HASH_BATCH_SIZE = 64;
  const rowHashes: string[] = new Array(entries.length);
  for (let i = 0; i < entries.length; i += HASH_BATCH_SIZE) {
    const slice = entries.slice(i, i + HASH_BATCH_SIZE);
    const batchHashes = await Promise.all(
      slice.map((entry) => sha256HexString(`${entry.title}\0${entry.body}`)),
    );
    for (let j = 0; j < batchHashes.length; j += 1) {
      rowHashes[i + j] = batchHashes[j];
    }
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const key = `${entry.sheetId}\0${entry.topicId}`;
    seenKeys.add(key);
    const rowHash = rowHashes[i];
    const hashedEntry = { sheetId: entry.sheetId, topicId: entry.topicId, title: entry.title, body: entry.body, hash: rowHash };
    const prev = existingByKey.get(key);
    if (!prev) {
      toUpsert.push(hashedEntry);
      insertedCount += 1;
    } else if (prev.contentHash !== rowHash || prev.title !== entry.title || prev.body !== entry.body) {
      toUpsert.push(hashedEntry);
      updatedCount += 1;
    }
  }

  const toDeleteIds: number[] = [];
  for (const [key, row] of existingByKey) {
    if (!seenKeys.has(key)) {
      toDeleteIds.push(row.id);
    }
  }

  const stmts: D1PreparedStatement[] = [];
  const live = `EXISTS (SELECT 1 FROM mindmaps WHERE ${guard})`;
  if (toDeleteIds.length) {
    stmts.push(db.prepare(`
      DELETE FROM mindmap_topic_index WHERE mindmap_id = ?1 AND ${live}
        AND id IN (SELECT value FROM json_each(?4))
    `).bind(...params, JSON.stringify(toDeleteIds)));
  }

  const chunkSize = 40;
  for (let offset = 0; offset < toUpsert.length; offset += chunkSize) {
    const chunk = toUpsert.slice(offset, offset + chunkSize);
    stmts.push(db.prepare(`
      INSERT INTO mindmap_topic_index (mindmap_id, sheet_id, topic_id, title, body, content_hash)
      SELECT ?1, json_extract(value, '$.sheetId'), json_extract(value, '$.topicId'),
        json_extract(value, '$.title'), json_extract(value, '$.body'), json_extract(value, '$.hash')
      FROM json_each(?4) WHERE ${live}
      ON CONFLICT(mindmap_id, sheet_id, topic_id) DO UPDATE SET
        title = excluded.title, body = excluded.body, content_hash = excluded.content_hash,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    `).bind(...params, JSON.stringify(chunk)));
  }

  stmts.push(db.prepare(`DELETE FROM mindmap_cross_links WHERE source_map_id = ?1 AND ${live}`).bind(...params));
  for (let offset = 0; offset < links.length; offset += chunkSize) {
    const chunk = links.slice(offset, offset + chunkSize);
    stmts.push(db.prepare(`
      INSERT OR REPLACE INTO mindmap_cross_links
        (source_map_id, source_sheet_id, source_topic_id, source_title, target_map_id, target_topic_id, label)
      SELECT ?1, json_extract(value, '$.sourceSheetId'), json_extract(value, '$.sourceTopicId'),
        json_extract(value, '$.sourceTitle'), json_extract(value, '$.targetMapId'),
        json_extract(value, '$.targetTopicId'), json_extract(value, '$.label')
      FROM json_each(?4) WHERE ${live}
    `).bind(...params, JSON.stringify(chunk)));
  }

  const results = await db.batch([...stmts, publish()]);
  if (!results.at(-1)?.results.length) return skipped;
  return { skipped: false, inserted: insertedCount, updated: updatedCount, deleted: toDeleteIds.length };
}

/**
 * Deletes index rows for a mindmap using its indexed `mindmap_id` prefix.
 * External Content FTS5 triggers automatically purge only the deleted rowids (O(K_map), never O(N_global)).
 */
export async function clearKnowledgeIndex(db: DbClient, mapId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId),
    db.prepare("DELETE FROM mindmap_cross_links WHERE source_map_id = ? OR target_map_id = ?").bind(mapId, mapId),
  ]).catch(() => {});
  await db.prepare("DELETE FROM mindmap_topic_embeddings WHERE mindmap_id = ?").bind(mapId).run().catch(() => {});
}

function buildTrigramFtsQuery(raw: string): {
  ftsQuery: string | null;
  hasShortToken: boolean;
  shortTokens: string[];
} {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/"/g, "").trim())
    .filter((token) => token.length > 0)
    .slice(0, 6);
  const longTokens = tokens.filter((token) => [...token].length >= 3);
  const shortTokens = tokens.filter((token) => [...token].length < 3);
  const hasShortToken = shortTokens.length > 0;
  if (longTokens.length === 0) return { ftsQuery: null, hasShortToken, shortTokens };
  return {
    ftsQuery: longTokens.map((token) => `"${token}"`).join(" AND "),
    hasShortToken,
    shortTokens,
  };
}

/** Max recent accessible maps scanned in a single bounded LIKE fallback query (eliminates up to 7 serial 80-map LIKE scans). */
const SHORT_TOKEN_MAX_RECENT_MAPS = 60;

function invalidCursor(): never {
  throw new HttpError(400, "检索游标无效，请重新查询。");
}

function readCursor(raw: string | null, kind: "index" | "recent" | "links", scope: string): string[] {
  if (raw === null) return [];
  if (!raw || raw.length > 8192) return invalidCursor();
  let parts: unknown;
  try {
    parts = JSON.parse(raw);
  } catch {
    return invalidCursor();
  }
  if (!Array.isArray(parts) || !parts.every((value) => typeof value === "string") || parts.shift() !== scope) return invalidCursor();
  const [type, time, id] = parts;
  if (type === "index" && kind === "index" && parts.length === 2 && /^[1-9]\d?$/.test(time) && Number(time) < INDEX_WINDOW) return parts;
  if (!MAP_ID.test(id) || !/^[\dT:Z.+ -]{10,40}$/.test(time) || !Number.isFinite(Date.parse(time))) return invalidCursor();
  if (type === "links" && kind === "links" && parts.length === 6) return parts;
  if ((type === "recent" && kind === "recent" || type === "fallback" && kind === "index") && (parts.length === 3 || parts.length === 5)) return parts;
  return invalidCursor();
}

async function recentMaps(db: DbClient, subject: string, cursor: string[]) {
  const withinMap = cursor.length === 5;
  const { results } = await db.prepare(`
    ${accessibleMindmapIdsSql}
    SELECT m.id, m.updated_at AS updatedAt FROM candidate_ids c
    JOIN mindmaps m ON m.id = c.id
    ${cursor.length ? `WHERE m.updated_at < ?3 OR (m.updated_at = ?3 AND m.id ${withinMap ? ">=" : ">"} ?4)` : ""}
    ORDER BY m.updated_at DESC, m.id
    LIMIT ?2
  `).bind(subject, SHORT_TOKEN_MAX_RECENT_MAPS + 1, ...cursor.slice(1, 3)).all<{ id: string; updatedAt: string }>();
  return results;
}

function scoreKeywordRelevance(hit: KnowledgeSearchHit, queryLower: string, shortTokensLower?: readonly string[]): number {
  const titleLower = hit.title.toLowerCase();
  if (titleLower === queryLower) return 100;
  if (titleLower.startsWith(queryLower)) return 75;
  if (titleLower.includes(queryLower)) return 50;
  const snippetLower = hit.snippet.toLowerCase();
  if (snippetLower.includes(queryLower)) return 25;
  if (shortTokensLower && shortTokensLower.length > 1) {
    const titleTokenHits = shortTokensLower.filter((tok) => titleLower.includes(tok)).length;
    if (titleTokenHits === shortTokensLower.length) return 45;
    if (titleTokenHits > 0) return 20 + titleTokenHits * 5;
  }
  return 10;
}

export async function queryKnowledgeForSubject(
  db: DbClient,
  subject: string,
  rawQuery: string,
  limit = 20,
): Promise<KnowledgeSearchHit[]> {
  return (await knowledgePage(db, subject, rawQuery, limit)).results;
}

async function knowledgePage(db: DbClient, subject: string, rawQuery: string, limit: number, rawCursor?: string | null) {
  const query = rawQuery.trim().slice(0, 160);
  if (!query) return { results: [] };
  const paged = rawCursor !== undefined;
  const size = Math.max(1, Math.min(INDEX_WINDOW, Math.floor(limit)));
  const candidateLimit = Math.min(INDEX_WINDOW, size * 2);
  const { ftsQuery, shortTokens } = buildTrigramFtsQuery(query);
  const scope = paged ? await sha256HexString(query) : "";
  const cursor = readCursor(rawCursor ?? null, ftsQuery ? "index" : "recent", scope);
  const queryLower = query.toLowerCase();
  if (ftsQuery) {
    const matches = await db.prepare(`
      SELECT idx.mindmap_id AS mapId, m.title AS mapTitle, idx.sheet_id AS sheetId, idx.topic_id AS topicId,
        idx.title AS title, substr(idx.body, 1, 220) AS snippet, m.updated_at AS updatedAt
      FROM mindmap_topic_fts f
      JOIN mindmap_topic_index idx ON idx.id = f.rowid
      JOIN mindmaps m ON m.id = idx.mindmap_id
      WHERE mindmap_topic_fts MATCH ? AND ${mapAccessSql()}
      ORDER BY bm25(mindmap_topic_fts, 10.0, 1.0), m.updated_at DESC, idx.id
      LIMIT ?
    `).bind(ftsQuery, subject, subject, subject, subject, paged ? INDEX_WINDOW + 1 : candidateLimit)
      .all<KnowledgeSearchHit>().catch((error: unknown) => {
        if (cursor[0] === "index" || !/fts5:|no such (?:table|module): (?:mindmap_topic_fts|fts5)/i.test(String(error))) throw error;
        return null;
      });
    if (matches) {
      if (cursor[0] === "fallback") return invalidCursor();
      const ranked = matches.results.slice(0, INDEX_WINDOW);
      if (shortTokens.length && ranked.length > 1) {
        const tokens = shortTokens.map((token) => token.toLowerCase());
        const boost = (hit: KnowledgeSearchHit) => {
          const text = `${hit.title} ${hit.snippet}`.toLowerCase();
          return tokens.filter((token) => text.includes(token)).length * 20 + scoreKeywordRelevance(hit, queryLower);
        };
        ranked.sort((left, right) => boost(right) - boost(left) || right.updatedAt.localeCompare(left.updatedAt));
      }
      const offset = Number(cursor[1] ?? 0);
      return {
        results: ranked.slice(offset, offset + size).map((hit) => ({ ...hit, matchKind: "keyword" as const })),
        coverage: { scope: "index", topicsPerMap: TOPICS_PER_MAP, maxResults: INDEX_WINDOW, truncated: matches.results.length > INDEX_WINDOW },
        nextCursor: offset + size < ranked.length ? JSON.stringify([scope, "index", String(offset + size)]) : undefined,
      };
    }
  }

  const window = await recentMaps(db, subject, cursor);
  const ids = window.slice(0, SHORT_TOKEN_MAX_RECENT_MAPS).map((map) => map.id);
  const withinMap = cursor.length === 5;
  const escapeLike = (s: string) => `%${s.replace(/[%_\\]/g, "\\$&")}%`;
  const multiShortTokens =
    !ftsQuery && shortTokens.length > 1 ? [...new Set(shortTokens)].slice(0, 6) : null;
  const likeWhereSql = multiShortTokens
    ? multiShortTokens
        .map(() => "(idx.title LIKE ? ESCAPE '\\' OR idx.body LIKE ? ESCAPE '\\')")
        .join(" AND ")
    : "(idx.title LIKE ? ESCAPE '\\' OR idx.body LIKE ? ESCAPE '\\')";
  const likeBindParams = multiShortTokens
    ? multiShortTokens.flatMap((tok) => {
        const p = escapeLike(tok);
        return [p, p];
      })
    : (() => {
        const p = escapeLike(query);
        return [p, p];
      })();
  const hits = ids.length ? (await db.prepare(`
    SELECT idx.mindmap_id AS mapId, m.title AS mapTitle, idx.sheet_id AS sheetId, idx.topic_id AS topicId,
      idx.title AS title, substr(idx.body, 1, 220) AS snippet, m.updated_at AS updatedAt
    FROM mindmap_topic_index idx JOIN mindmaps m ON m.id = idx.mindmap_id
    WHERE idx.mindmap_id IN (${ids.map(() => "?").join(", ")}) AND ${mapAccessSql()}
      ${withinMap ? "AND (m.id <> ? OR (idx.sheet_id, idx.topic_id) > (?, ?))" : ""}
      AND ${likeWhereSql}
    ORDER BY m.updated_at DESC, m.id, idx.sheet_id, idx.topic_id
    LIMIT ?
  `).bind(...ids, subject, subject, subject, subject, ...(withinMap ? cursor.slice(2) : []), ...likeBindParams,
    paged ? size + 1 : candidateLimit).all<KnowledgeSearchHit>()).results : [];
  const lastHit = hits[size - 1];
  const lastMap = window[SHORT_TOKEN_MAX_RECENT_MAPS - 1];
  const mode = ftsQuery ? "fallback" : "recent";
  const nextCursor = hits.length > size
    ? JSON.stringify([scope, mode, lastHit.updatedAt, lastHit.mapId, lastHit.sheetId, lastHit.topicId])
    : window.length > SHORT_TOKEN_MAX_RECENT_MAPS ? JSON.stringify([scope, mode, lastMap.updatedAt, lastMap.id]) : undefined;
  const shortLower = multiShortTokens ? multiShortTokens.map((t) => t.toLowerCase()) : undefined;
  const ranked = paged ? hits.slice(0, size) : hits;
  ranked.sort((left, right) => scoreKeywordRelevance(right, queryLower, shortLower) - scoreKeywordRelevance(left, queryLower, shortLower)
    || right.updatedAt.localeCompare(left.updatedAt));
  return {
    results: ranked.slice(0, size).map((hit) => ({ ...hit, matchKind: "keyword" as const })), nextCursor,
    coverage: { scope: "recent", topicsPerMap: TOPICS_PER_MAP, mapsPerRequest: SHORT_TOKEN_MAX_RECENT_MAPS, reason: mode },
  };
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
  return json(await knowledgePage(database(env), subject, q, limit, url.searchParams.get("cursor")));
}

export async function handleBacklinks(request: Request, env: Env, subject: string | undefined, mapId: string) {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后查看反向引用。");
  if (request.headers.get(OWNER_HEADER) && request.headers.get(OWNER_HEADER) !== subject) {
    throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  }
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  const cursor = readCursor(new URL(request.url).searchParams.get("cursor"), "links", mapId);
  const { results } = await db.prepare(`
    SELECT l.source_map_id AS sourceMapId, m.title AS sourceMapTitle, l.source_sheet_id AS sourceSheetId,
      l.source_topic_id AS sourceTopicId, l.source_title AS sourceTitle,
      l.target_topic_id AS targetTopicId, l.label AS label, m.updated_at AS updatedAt
    FROM mindmap_cross_links l
    JOIN mindmaps m ON m.id = l.source_map_id
    WHERE l.target_map_id = ? AND ${mapAccessSql()}
      ${cursor.length ? `AND (m.updated_at < ? OR (m.updated_at = ? AND
        (l.source_map_id, l.source_sheet_id, l.source_topic_id, l.target_topic_id) > (?, ?, ?, ?)))` : ""}
    ORDER BY m.updated_at DESC, l.source_map_id, l.source_sheet_id, l.source_topic_id, l.target_topic_id
    LIMIT ?
  `).bind(mapId, subject, subject, subject, subject, ...(cursor.length ? [cursor[1], ...cursor.slice(1)] : []),
    BACKLINK_PAGE + 1).all<BacklinkRecord & { updatedAt: string }>();
  const last = results[BACKLINK_PAGE - 1];
  const nextCursor = results.length > BACKLINK_PAGE
    ? JSON.stringify([mapId, "links", last.updatedAt, last.sourceMapId, last.sourceSheetId, last.sourceTopicId, last.targetTopicId]) : undefined;
  return json({ backlinks: results.slice(0, BACKLINK_PAGE), nextCursor, coverage: { linksPerMap: LINKS_PER_MAP } });
}
