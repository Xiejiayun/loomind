import { extractCrossMapLinks, extractTopicSearchEntries, type MindmapDocument } from "@mindmap/core/model";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { sha256HexString } from "./content-storage.js";
import type { DbClient } from "./db-session.js";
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
  options: { force?: boolean } = {},
): Promise<{ skipped: boolean; inserted: number; updated: number; deleted: number }> {
  const entries = extractTopicSearchEntries(doc, 500);
  const links = extractCrossMapLinks(doc).slice(0, 200);
  const indexHash = await sha256HexString(JSON.stringify({ entries, links }));

  if (!options.force) {
    const current = await db.prepare("SELECT text_index_hash AS hash FROM mindmaps WHERE id = ?")
      .bind(mapId).first<{ hash: string | null }>();
    if (current?.hash === indexHash) {
      return { skipped: true, inserted: 0, updated: 0, deleted: 0 };
    }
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

  // Delete removed topics in batches by primary key `id` (triggers clean exact FTS5 rowids in O(ΔK)).
  const ID_CHUNK = 80;
  for (let i = 0; i < toDeleteIds.length; i += ID_CHUNK) {
    const slice = toDeleteIds.slice(i, i + ID_CHUNK);
    const placeholders = slice.map(() => "?").join(", ");
    stmts.push(
      db.prepare(`DELETE FROM mindmap_topic_index WHERE mindmap_id = ? AND id IN (${placeholders})`)
        .bind(mapId, ...slice),
    );
  }

  // Upsert new and modified topics together in 16-row multi-row statements (16 * 6 = 96 params/stmt, safely <= D1's 100 bind-param limit).
  const ENTRY_CHUNK = 16;
  for (let i = 0; i < toUpsert.length; i += ENTRY_CHUNK) {
    const slice = toUpsert.slice(i, i + ENTRY_CHUNK);
    const placeholders = slice.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
    const params: string[] = [];
    for (const entry of slice) {
      params.push(mapId, entry.sheetId, entry.topicId, entry.title, entry.body, entry.hash);
    }
    stmts.push(
      db.prepare(`
        INSERT INTO mindmap_topic_index (mindmap_id, sheet_id, topic_id, title, body, content_hash)
        VALUES ${placeholders}
        ON CONFLICT(mindmap_id, sheet_id, topic_id) DO UPDATE SET
          title = excluded.title,
          body = excluded.body,
          content_hash = excluded.content_hash,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      `).bind(...params),
    );
  }

  // Replace cross-map links (bounded to 200 per map; 14 * 7 = 98 params/stmt <= D1's 100 bind-param limit).
  stmts.push(db.prepare("DELETE FROM mindmap_cross_links WHERE source_map_id = ?").bind(mapId));
  const LINK_CHUNK = 14;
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

  stmts.push(db.prepare("UPDATE mindmaps SET text_index_hash = ? WHERE id = ?").bind(indexHash, mapId));

  // Execute in chunks of <= 40 statements to remain safely below D1 Free's 50-statement per-invocation budget.
  const BATCH_LIMIT = 40;
  for (let i = 0; i < stmts.length; i += BATCH_LIMIT) {
    await db.batch(stmts.slice(i, i + BATCH_LIMIT));
  }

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

async function listRecentAccessibleMapIds(db: DbClient, subject: string, limit = SHORT_TOKEN_MAX_RECENT_MAPS): Promise<string[]> {
  const { results } = await db.prepare(`
    WITH candidate_ids AS (
      SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
      UNION
      SELECT m.id FROM mindmaps m
      JOIN workspaces w ON w.id = m.workspace_id
      WHERE w.owner = ?1 AND m.deleted_at IS NULL
      UNION
      SELECT m.id FROM workspace_members wm
      JOIN mindmaps m ON m.workspace_id = wm.workspace_id
      WHERE wm.subject = ?1 AND m.deleted_at IS NULL
      UNION
      SELECT mm.mindmap_id AS id FROM mindmap_members mm
      JOIN mindmaps m ON m.id = mm.mindmap_id
      WHERE mm.subject = ?1 AND m.deleted_at IS NULL
    )
    SELECT m.id FROM candidate_ids c
    JOIN mindmaps m ON m.id = c.id
    ORDER BY m.updated_at DESC, m.id
    LIMIT ?2
  `).bind(subject, limit).all<{ id: string }>();
  return results.map((r) => r.id);
}

function scoreKeywordRelevance(hit: KnowledgeSearchHit, queryLower: string): number {
  const titleLower = hit.title.toLowerCase();
  if (titleLower === queryLower) return 100;
  if (titleLower.startsWith(queryLower)) return 75;
  if (titleLower.includes(queryLower)) return 50;
  const snippetLower = hit.snippet.toLowerCase();
  if (snippetLower.includes(queryLower)) return 25;
  return 10;
}

export async function queryKnowledgeForSubject(
  db: DbClient,
  subject: string,
  rawQuery: string,
  limit = 20,
): Promise<KnowledgeSearchHit[]> {
  const q = rawQuery.trim().slice(0, 160);
  if (!q) return [];
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const fetchCap = Math.min(50, safeLimit * 2);
  const likePattern = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const { ftsQuery, shortTokens } = buildTrigramFtsQuery(q);

  const keywordHits: KnowledgeSearchHit[] = [];
  const keywordKeys = new Set<string>();
  let ftsFailed = false;

  if (ftsQuery) {
    try {
      // Rank Trigram FTS5 results by BM25 relevance (title weighted 10x over body), then recency tie-breaker.
      const ftsRes = await db.prepare(`
        SELECT idx.mindmap_id AS mapId, m.title AS mapTitle, idx.sheet_id AS sheetId, idx.topic_id AS topicId,
          idx.title AS title, substr(idx.body, 1, 220) AS snippet, m.updated_at AS updatedAt
        FROM mindmap_topic_fts f
        JOIN mindmap_topic_index idx ON idx.id = f.rowid
        JOIN mindmaps m ON m.id = idx.mindmap_id
        WHERE mindmap_topic_fts MATCH ? AND ${mapAccessSql()}
        ORDER BY bm25(mindmap_topic_fts, 10.0, 1.0) ASC, m.updated_at DESC
        LIMIT ?
      `).bind(ftsQuery, subject, subject, subject, subject, fetchCap).all<KnowledgeSearchHit>();
      for (const row of ftsRes.results) {
        const key = `${row.mapId}:${row.sheetId}:${row.topicId}`;
        if (!keywordKeys.has(key)) {
          keywordKeys.add(key);
          keywordHits.push({ ...row, matchKind: "keyword" });
        }
      }
      if (shortTokens.length > 0 && keywordHits.length > 1) {
        // Re-rank FTS5 results in memory to prioritize topics that also contain the short tokens
        // (e.g. "AI", "Go", "Q3", or 2-char CJK words) with zero extra SQL queries.
        const shortLower = shortTokens.map((t) => t.toLowerCase());
        const qLower = q.toLowerCase();
        const shortBoost = (hit: KnowledgeSearchHit) => {
          const hay = `${hit.title} ${hit.snippet}`.toLowerCase();
          let matched = 0;
          for (const token of shortLower) {
            if (hay.includes(token)) matched += 1;
          }
          return matched * 20 + scoreKeywordRelevance(hit, qLower);
        };
        keywordHits.sort((a, b) => shortBoost(b) - shortBoost(a) || b.updatedAt.localeCompare(a.updatedAt));
      }
    } catch {
      // Fall through cleanly to user-scoped LIKE below if FTS5 syntax fails.
      ftsFailed = true;
    }
  }

  // Only run a single strictly bounded LIKE fallback when Trigram FTS5 could not run at all
  // (pure short-token query with no >=3-codepoint tokens, or FTS5 syntax failure).
  // Never trigger multi-batch LIKE full-table scans when a valid FTS5 query already executed!
  if (!ftsQuery || ftsFailed) {
    const accessibleIds = await listRecentAccessibleMapIds(db, subject, SHORT_TOKEN_MAX_RECENT_MAPS);
    if (accessibleIds.length > 0) {
      const placeholders = accessibleIds.map(() => "?").join(", ");
      const likeRes = await db.prepare(`
        SELECT idx.mindmap_id AS mapId, m.title AS mapTitle, idx.sheet_id AS sheetId, idx.topic_id AS topicId,
          idx.title AS title, substr(idx.body, 1, 220) AS snippet, m.updated_at AS updatedAt
        FROM mindmap_topic_index idx
        JOIN mindmaps m ON m.id = idx.mindmap_id
        WHERE idx.mindmap_id IN (${placeholders})
          AND m.deleted_at IS NULL
          AND (idx.title LIKE ? ESCAPE '\\' OR idx.body LIKE ? ESCAPE '\\')
        ORDER BY m.updated_at DESC
        LIMIT ?
      `).bind(...accessibleIds, likePattern, likePattern, fetchCap).all<KnowledgeSearchHit>();
      const likeCandidates: KnowledgeSearchHit[] = [];
      for (const row of likeRes.results) {
        const key = `${row.mapId}:${row.sheetId}:${row.topicId}`;
        if (!keywordKeys.has(key)) {
          keywordKeys.add(key);
          likeCandidates.push({ ...row, matchKind: "keyword" });
        }
      }
      // Relevance-sort LIKE hits (exact title > title prefix > title substring > body substring, then recency).
      const qLower = q.toLowerCase();
      likeCandidates.sort((a, b) =>
        (scoreKeywordRelevance(b, qLower) - scoreKeywordRelevance(a, qLower)) ||
        b.updatedAt.localeCompare(a.updatedAt),
      );
      keywordHits.push(...likeCandidates);
    }
  }

  return keywordHits.slice(0, safeLimit);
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
