import { extractCrossMapLinks, extractTopicSearchEntries, type MindmapDocument } from "@mindmap/core/model";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { sha256HexString } from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { HttpError, json } from "./http.js";
import { database, mapAccessSql } from "./permissions.js";

const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";
const MAX_EMBED_TOPICS_PER_SYNC = 40;
const MAX_EMBED_SCAN_ROWS = 600;
const EMBEDDING_TIMEOUT_MS = 4_500;
const RRF_K = 60;

export interface KnowledgeSearchHit {
  mapId: string;
  mapTitle: string;
  sheetId: string;
  topicId: string;
  title: string;
  snippet: string;
  updatedAt: string;
  matchKind?: "keyword" | "semantic" | "hybrid";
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

export function hasAzureEmbeddingConfig(env?: Pick<Env, "AZURE_EMBEDDING_ENDPOINT" | "AZURE_EMBEDDING_API_KEY">): boolean {
  return Boolean(env?.AZURE_EMBEDDING_ENDPOINT?.trim() && env?.AZURE_EMBEDDING_API_KEY?.trim());
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

async function fetchAzureEmbeddings(
  env: Pick<Env, "AZURE_EMBEDDING_ENDPOINT" | "AZURE_EMBEDDING_API_KEY" | "AZURE_EMBEDDING_MODEL">,
  inputs: string[],
  signal?: AbortSignal,
): Promise<number[][] | null> {
  if (!hasAzureEmbeddingConfig(env) || inputs.length === 0) return null;
  const endpoint = env.AZURE_EMBEDDING_ENDPOINT!.trim().replace(/\/+$/, "");
  const apiKey = env.AZURE_EMBEDDING_API_KEY!.trim();
  const model = env.AZURE_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
  const targetUrl = /\/embeddings(?:\?|$)/i.test(endpoint) ? endpoint : `${endpoint}/embeddings`;

  try {
    const deadline = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)])
      : AbortSignal.timeout(EMBEDDING_TIMEOUT_MS);
    const res = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-key": apiKey,
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        input: inputs.map((t) => t.slice(0, 1_500)),
      }),
      redirect: "manual",
      signal: deadline,
    });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const payload = (await res.json().catch(() => null)) as { data?: Array<{ index?: number; embedding?: unknown }> } | null;
    if (!Array.isArray(payload?.data) || payload.data.length !== inputs.length) return null;
    const sorted = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors: number[][] = [];
    for (const item of sorted) {
      if (!Array.isArray(item.embedding) || item.embedding.length === 0) return null;
      const vec = item.embedding.map((n) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 1e5) / 1e5 : 0));
      vectors.push(vec);
    }
    return vectors;
  } catch {
    return null;
  }
}

async function syncTopicEmbeddingsBestEffort(
  db: DbClient,
  env: Pick<Env, "AZURE_EMBEDDING_ENDPOINT" | "AZURE_EMBEDDING_API_KEY" | "AZURE_EMBEDDING_MODEL"> | undefined,
  mapId: string,
  entries: Array<{ sheetId: string; topicId: string; title: string; body: string; hash: string }>,
  removedTopicKeys: Array<{ sheetId: string; topicId: string }>,
): Promise<void> {
  if (!env || !hasAzureEmbeddingConfig(env)) return;
  try {
    // Prune embeddings for deleted topics first.
    for (const removed of removedTopicKeys.slice(0, 40)) {
      await db.prepare(
        "DELETE FROM mindmap_topic_embeddings WHERE mindmap_id = ? AND sheet_id = ? AND topic_id = ?",
      ).bind(mapId, removed.sheetId, removed.topicId).run();
    }

    const candidates = entries
      .filter((e) => (e.title.length + e.body.length) >= 4)
      .slice(0, MAX_EMBED_TOPICS_PER_SYNC);
    if (candidates.length === 0) return;

    const existing = await db.prepare(
      "SELECT sheet_id AS sheetId, topic_id AS topicId, content_hash AS contentHash FROM mindmap_topic_embeddings WHERE mindmap_id = ?",
    ).bind(mapId).all<{ sheetId: string; topicId: string; contentHash: string }>();

    const existingHash = new Map<string, string>();
    for (const row of existing.results) {
      existingHash.set(`${row.sheetId}\0${row.topicId}`, row.contentHash);
    }

    const needEmbed = candidates.filter((c) => existingHash.get(`${c.sheetId}\0${c.topicId}`) !== c.hash);
    if (needEmbed.length === 0) return;

    const model = env.AZURE_EMBEDDING_MODEL?.trim() || DEFAULT_EMBEDDING_MODEL;
    const vectors = await fetchAzureEmbeddings(
      env,
      needEmbed.map((item) => (item.body ? `${item.title}\n${item.body}` : item.title)),
    );
    if (!vectors) return;

    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < needEmbed.length; i++) {
      const item = needEmbed[i];
      const vec = vectors[i];
      if (!vec || vec.length === 0) continue;
      stmts.push(
        db.prepare(
          `INSERT INTO mindmap_topic_embeddings (mindmap_id, sheet_id, topic_id, content_hash, model, dims, vector_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(mindmap_id, sheet_id, topic_id) DO UPDATE SET
             content_hash = excluded.content_hash,
             model = excluded.model,
             dims = excluded.dims,
             vector_json = excluded.vector_json,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        ).bind(mapId, item.sheetId, item.topicId, item.hash, model, vec.length, JSON.stringify(vec)),
      );
    }
    if (stmts.length > 0) {
      await db.batch(stmts.slice(0, 40));
    }
  } catch {
    // Gracefully ignore missing table on pre-0029 schemas or transient embedding outages.
  }
}

/**
 * Incrementally synchronizes the per-map topic search index (`mindmap_topic_index`,
 * backed by External Content Trigram FTS5 triggers), optional semantic topic embeddings,
 * and cross-map link table.
 */
export async function syncKnowledgeIndex(
  db: DbClient,
  mapId: string,
  doc: MindmapDocument,
  options: { force?: boolean; env?: Env } = {},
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
  const allWithHash: Array<{ sheetId: string; topicId: string; title: string; body: string; hash: string }> = [];
  let insertedCount = 0;
  let updatedCount = 0;

  for (const entry of entries) {
    const key = `${entry.sheetId}\0${entry.topicId}`;
    seenKeys.add(key);
    const rowHash = await sha256HexString(`${entry.title}\0${entry.body}`);
    const hashedEntry = { sheetId: entry.sheetId, topicId: entry.topicId, title: entry.title, body: entry.body, hash: rowHash };
    allWithHash.push(hashedEntry);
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
  const removedKeys: Array<{ sheetId: string; topicId: string }> = [];
  for (const [key, row] of existingByKey) {
    if (!seenKeys.has(key)) {
      toDeleteIds.push(row.id);
      removedKeys.push({ sheetId: row.sheetId, topicId: row.topicId });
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

  // Upsert new and modified topics together in 25-row multi-row statements (25 * 6 = 150 params/stmt).
  const ENTRY_CHUNK = 25;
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

  // Replace cross-map links (bounded to 200 per map).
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

  // Optional best-effort semantic embeddings sync (no-op unless AZURE_EMBEDDING_ENDPOINT is set).
  await syncTopicEmbeddingsBestEffort(db, options.env, mapId, allWithHash, removedKeys);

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

function buildTrigramFtsQuery(raw: string): { ftsQuery: string | null; hasShortToken: boolean } {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/"/g, "").trim())
    .filter((token) => token.length > 0)
    .slice(0, 6);
  const longTokens = tokens.filter((token) => [...token].length >= 3);
  const hasShortToken = tokens.some((token) => [...token].length < 3);
  if (longTokens.length === 0) return { ftsQuery: null, hasShortToken: tokens.length > 0 };
  return {
    ftsQuery: longTokens.map((token) => `"${token}"`).join(" AND "),
    hasShortToken,
  };
}

async function listAccessibleMapIds(db: DbClient, subject: string): Promise<string[]> {
  const { results } = await db.prepare(`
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
    LIMIT 500
  `).bind(subject).all<{ id: string }>();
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

async function querySemanticHits(
  db: DbClient,
  env: Pick<Env, "AZURE_EMBEDDING_ENDPOINT" | "AZURE_EMBEDDING_API_KEY" | "AZURE_EMBEDDING_MODEL">,
  accessibleIds: string[],
  query: string,
  limit: number,
): Promise<Array<{ hit: KnowledgeSearchHit; similarity: number }>> {
  if (!hasAzureEmbeddingConfig(env) || accessibleIds.length === 0) return [];
  const queryVectors = await fetchAzureEmbeddings(env, [query]);
  const queryVec = queryVectors?.[0];
  if (!queryVec) return [];

  const scored: Array<{ hit: KnowledgeSearchHit; similarity: number }> = [];
  const ID_BATCH = 80;
  let scanned = 0;

  try {
    for (let i = 0; i < accessibleIds.length && scanned < MAX_EMBED_SCAN_ROWS; i += ID_BATCH) {
      const slice = accessibleIds.slice(i, i + ID_BATCH);
      const placeholders = slice.map(() => "?").join(", ");
      const remainingScan = MAX_EMBED_SCAN_ROWS - scanned;
      const res = await db.prepare(`
        SELECT e.mindmap_id AS mapId, m.title AS mapTitle, e.sheet_id AS sheetId, e.topic_id AS topicId,
          idx.title AS title, substr(idx.body, 1, 220) AS snippet, m.updated_at AS updatedAt,
          e.vector_json AS vectorJson
        FROM mindmap_topic_embeddings e
        JOIN mindmap_topic_index idx
          ON idx.mindmap_id = e.mindmap_id AND idx.sheet_id = e.sheet_id AND idx.topic_id = e.topic_id
        JOIN mindmaps m ON m.id = e.mindmap_id
        WHERE e.mindmap_id IN (${placeholders}) AND m.deleted_at IS NULL
        ORDER BY m.updated_at DESC
        LIMIT ?
      `).bind(...slice, remainingScan).all<KnowledgeSearchHit & { vectorJson: string }>();

      scanned += res.results.length;
      for (const row of res.results) {
        try {
          const vec = JSON.parse(row.vectorJson) as number[];
          if (!Array.isArray(vec) || vec.length !== queryVec.length) continue;
          const similarity = cosineSimilarity(queryVec, vec);
          if (similarity >= 0.35) {
            scored.push({
              hit: {
                mapId: row.mapId,
                mapTitle: row.mapTitle,
                sheetId: row.sheetId,
                topicId: row.topicId,
                title: row.title,
                snippet: row.snippet,
                updatedAt: row.updatedAt,
                matchKind: "semantic",
              },
              similarity,
            });
          }
        } catch {
          // Ignore corrupt vector row
        }
      }
    }
  } catch {
    // Gracefully tolerate pre-0029 schema without mindmap_topic_embeddings table.
    return [];
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit);
}

export async function queryKnowledgeForSubject(
  db: DbClient,
  subject: string,
  rawQuery: string,
  limit = 20,
  options?: { env?: Pick<Env, "AZURE_EMBEDDING_ENDPOINT" | "AZURE_EMBEDDING_API_KEY" | "AZURE_EMBEDDING_MODEL"> },
): Promise<KnowledgeSearchHit[]> {
  const q = rawQuery.trim().slice(0, 160);
  if (!q) return [];
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const fetchCap = Math.min(50, safeLimit * 2);
  const likePattern = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
  const { ftsQuery, hasShortToken } = buildTrigramFtsQuery(q);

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
    } catch {
      // Fall through cleanly to user-scoped LIKE below if FTS5 syntax fails.
      ftsFailed = true;
    }
  }

  const semanticEnabled = hasAzureEmbeddingConfig(options?.env);
  let accessibleIds: string[] | null = null;

  // Run LIKE fallback when query has a <3-char token, FTS5 threw, or FTS returned fewer hits than requested.
  if ((!ftsQuery || hasShortToken || ftsFailed) && keywordHits.length < safeLimit) {
    accessibleIds = await listAccessibleMapIds(db, subject);
    if (accessibleIds.length > 0) {
      const likeCandidates: KnowledgeSearchHit[] = [];
      const ID_BATCH = 80;
      for (let i = 0; i < accessibleIds.length && likeCandidates.length < fetchCap; i += ID_BATCH) {
        const slice = accessibleIds.slice(i, i + ID_BATCH);
        const remaining = fetchCap - likeCandidates.length;
        const placeholders = slice.map(() => "?").join(", ");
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
        `).bind(...slice, likePattern, likePattern, remaining).all<KnowledgeSearchHit>();
        for (const row of likeRes.results) {
          const key = `${row.mapId}:${row.sheetId}:${row.topicId}`;
          if (!keywordKeys.has(key)) {
            keywordKeys.add(key);
            likeCandidates.push({ ...row, matchKind: "keyword" });
          }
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

  // Optional hybrid RRF fusion with Azure Embeddings semantic search (strictly tenant-isolated to accessibleIds).
  if (semanticEnabled && options?.env) {
    if (!accessibleIds) accessibleIds = await listAccessibleMapIds(db, subject);
    const semanticHits = await querySemanticHits(db, options.env, accessibleIds, q, fetchCap);
    if (semanticHits.length > 0) {
      const rrfScores = new Map<string, { hit: KnowledgeSearchHit; score: number; inKeyword: boolean; inSemantic: boolean }>();
      keywordHits.forEach((hit, idx) => {
        const key = `${hit.mapId}:${hit.sheetId}:${hit.topicId}`;
        rrfScores.set(key, {
          hit,
          score: 1 / (RRF_K + idx + 1),
          inKeyword: true,
          inSemantic: false,
        });
      });
      semanticHits.forEach(({ hit }, idx) => {
        const key = `${hit.mapId}:${hit.sheetId}:${hit.topicId}`;
        const existing = rrfScores.get(key);
        const add = 1 / (RRF_K + idx + 1);
        if (existing) {
          existing.score += add;
          existing.inSemantic = true;
        } else {
          rrfScores.set(key, {
            hit,
            score: add,
            inKeyword: false,
            inSemantic: true,
          });
        }
      });
      return Array.from(rrfScores.values())
        .sort((a, b) => (b.score - a.score) || b.hit.updatedAt.localeCompare(a.hit.updatedAt))
        .slice(0, safeLimit)
        .map((entry) => ({
          ...entry.hit,
          matchKind: entry.inKeyword && entry.inSemantic ? "hybrid" : entry.inSemantic ? "semantic" : "keyword",
        }));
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
  const results = await queryKnowledgeForSubject(database(env), subject, q, limit, { env });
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
