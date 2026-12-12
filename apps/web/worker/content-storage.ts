import { HttpError } from "./http.js";
import type { DbClient } from "./db-session.js";

export const BLOB_POINTER_PREFIX = "blob:";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const MIN_COMPRESS_BYTES = 128;
/** Keep single D1 BLOB rows safely under Cloudflare D1's ~2 MiB row/parameter ceiling when R2 is not bound. */
export const MAX_D1_BLOB_BYTES = 1_500_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type BlobRefKind = "mindmap" | "revision" | "template" | "checkpoint";

export interface PreparedBlob {
  sha256: string;
  pointer: string;
  encoding: "raw" | "gzip";
  storageBackend: "d1" | "r2";
  byteSize: number;
  rawBytes: number;
  r2Key: string | null;
  d1Payload: Uint8Array | null;
}

export function isBlobPointer(stored: string): boolean {
  return stored.startsWith(BLOB_POINTER_PREFIX) && SHA256_HEX_RE.test(stored.slice(BLOB_POINTER_PREFIX.length));
}

export function parseBlobPointer(stored: string): string | null {
  if (!isBlobPointer(stored)) return null;
  return stored.slice(BLOB_POINTER_PREFIX.length);
}

export function blobR2Key(sha256: string): string {
  return `blobs/${sha256.slice(0, 2)}/${sha256}`;
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256HexString(text: string): Promise<string> {
  return sha256HexBytes(encoder.encode(text));
}

export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes as BufferSource).then(() => writer.close());
  const readPromise = new Response(stream.readable).arrayBuffer();
  const [, buf] = await Promise.all([writePromise, readPromise]);
  return new Uint8Array(buf);
}

export async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes as BufferSource).then(() => writer.close());
  const readPromise = new Response(stream.readable).arrayBuffer();
  const [, buf] = await Promise.all([writePromise, readPromise]);
  return new Uint8Array(buf);
}

export function toUint8Array(raw: unknown): Uint8Array | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw as number[]);
  return null;
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return btoa(binary);
}

/**
 * Compresses and content-addresses a payload.
 * When `env.CONTENT_BUCKET` (Cloudflare R2) is bound, writes the compressed object to R2
 * directly so D1 stores only metadata (`payload = NULL`).
 * Without R2, returns a compressed BLOB for the standard RowID `content_blobs` table when it
 * fits under `MAX_D1_BLOB_BYTES`, or `null` so the caller can fall back to chunked storage.
 */
export async function prepareContentBlob(
  env: Env,
  rawInput: string | Uint8Array,
  options: { skipR2Head?: boolean; skipCompress?: boolean } = {},
): Promise<PreparedBlob | null> {
  const raw = typeof rawInput === "string" ? encoder.encode(rawInput) : rawInput;
  const shouldCompress = !options.skipCompress && raw.byteLength >= MIN_COMPRESS_BYTES;
  const [sha256, compressed] = await Promise.all([
    sha256HexBytes(raw),
    shouldCompress ? gzipBytes(raw) : Promise.resolve<Uint8Array | null>(null),
  ]);
  let storedBytes = raw;
  let encoding: "raw" | "gzip" = "raw";
  if (compressed && compressed.byteLength < raw.byteLength) {
    storedBytes = compressed;
    encoding = "gzip";
  }

  const pointer = `${BLOB_POINTER_PREFIX}${sha256}`;
  const bucket = env.CONTENT_BUCKET;
  if (bucket) {
    const key = blobR2Key(sha256);
    // Content-addressed R2 puts are idempotent: skip the extra `bucket.head()` RTT on freshly
    // hashed puts (eliminates 1 R2 Class B op + network RTT per write while preventing any
    // head/delete race). Callers can pass `skipR2Head: false` when explicitly deduplicating.
    const skipHead = options.skipR2Head ?? true;
    const existing = skipHead ? null : await bucket.head(key).catch(() => null);
    if (!existing) {
      await bucket.put(key, storedBytes, {
        httpMetadata: {
          contentType: "application/octet-stream",
          cacheControl: "public, max-age=31536000, immutable",
        },
        customMetadata: {
          encoding,
          rawBytes: String(raw.byteLength),
        },
      });
    }
    return {
      sha256,
      pointer,
      encoding,
      storageBackend: "r2",
      byteSize: storedBytes.byteLength,
      rawBytes: raw.byteLength,
      r2Key: key,
      d1Payload: null,
    };
  }

  if (storedBytes.byteLength > MAX_D1_BLOB_BYTES) {
    return null;
  }

  return {
    sha256,
    pointer,
    encoding,
    storageBackend: "d1",
    byteSize: storedBytes.byteLength,
    rawBytes: raw.byteLength,
    r2Key: null,
    d1Payload: storedBytes,
  };
}

export function upsertContentBlobStatement(db: DbClient, blob: PreparedBlob): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO content_blobs (sha256, encoding, storage_backend, byte_size, raw_bytes, r2_key, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sha256) DO UPDATE SET
      encoding = excluded.encoding,
      storage_backend = CASE WHEN excluded.storage_backend = 'r2' THEN 'r2' ELSE content_blobs.storage_backend END,
      byte_size = excluded.byte_size,
      raw_bytes = excluded.raw_bytes,
      r2_key = COALESCE(excluded.r2_key, content_blobs.r2_key),
      payload = CASE WHEN excluded.storage_backend = 'r2' THEN NULL ELSE COALESCE(content_blobs.payload, excluded.payload) END
  `).bind(
    blob.sha256,
    blob.encoding,
    blob.storageBackend,
    blob.byteSize,
    blob.rawBytes,
    blob.r2Key,
    blob.d1Payload,
  );
}

/**
 * Conditionally upserts a blob row only if the CAS token on `mindmaps` matched,
 * ensuring stale/conflicting saves never write orphan blob rows into D1.
 */
export function upsertMindmapContentBlobStatement(
  db: DbClient,
  mapId: string,
  token: string,
  blob: PreparedBlob,
  tokenColumn: "save_token" | "checkpoint_token" = "save_token",
): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO content_blobs (sha256, encoding, storage_backend, byte_size, raw_bytes, r2_key, payload)
    SELECT ?, ?, ?, ?, ?, ?, ? FROM mindmaps WHERE id = ? AND ${tokenColumn} = ?
    ON CONFLICT(sha256) DO UPDATE SET
      encoding = excluded.encoding,
      storage_backend = CASE WHEN excluded.storage_backend = 'r2' THEN 'r2' ELSE content_blobs.storage_backend END,
      byte_size = excluded.byte_size,
      raw_bytes = excluded.raw_bytes,
      r2_key = COALESCE(excluded.r2_key, content_blobs.r2_key),
      payload = CASE WHEN excluded.storage_backend = 'r2' THEN NULL ELSE COALESCE(content_blobs.payload, excluded.payload) END
  `).bind(
    blob.sha256,
    blob.encoding,
    blob.storageBackend,
    blob.byteSize,
    blob.rawBytes,
    blob.r2Key,
    blob.d1Payload,
    mapId,
    token,
  );
}

/**
 * Conditionally writes a blob reference only when the CAS save token matches the mindmap row,
 * guaranteeing failed/stale writes never mutate reference counts.
 */
export function upsertMindmapBlobRefStatement(
  db: DbClient,
  mapId: string,
  token: string,
  refKind: "mindmap" | "revision" | "checkpoint",
  refKey: string,
  sha256: string,
  tokenColumn: "save_token" | "checkpoint_token" = "save_token",
): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
    SELECT id, ?, ?, ? FROM mindmaps WHERE id = ? AND ${tokenColumn} = ?
    ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256
  `).bind(refKind, refKey, sha256, mapId, token);
}

export function upsertResourceBlobRefStatement(
  db: DbClient,
  resourceId: string,
  refKind: BlobRefKind,
  refKey: string,
  sha256: string,
): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256
  `).bind(resourceId, refKind, refKey, sha256);
}

export async function readContentBlobBytes(env: Env, db: DbClient, sha256: string): Promise<Uint8Array> {
  const row = await db.prepare(`
    SELECT encoding, storage_backend AS storageBackend, r2_key AS r2Key, payload
    FROM content_blobs
    WHERE sha256 = ?
  `).bind(sha256).first<{
    encoding: "raw" | "gzip";
    storageBackend: "d1" | "r2";
    r2Key: string | null;
    payload: unknown;
  }>();
  if (!row) {
    throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
  }

  let storedBytes: Uint8Array | null = null;
  if (row.storageBackend === "r2" || (row.r2Key && env.CONTENT_BUCKET)) {
    const key = row.r2Key ?? blobR2Key(sha256);
    if (env.CONTENT_BUCKET) {
      const obj = await env.CONTENT_BUCKET.get(key);
      if (obj) {
        storedBytes = new Uint8Array(await obj.arrayBuffer());
      }
    }
    if (!storedBytes) {
      storedBytes = toUint8Array(row.payload);
    }
  } else {
    storedBytes = toUint8Array(row.payload);
  }

  if (!storedBytes) {
    throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
  }
  return row.encoding === "gzip" ? gunzipBytes(storedBytes) : storedBytes;
}

const CONTENT_BLOB_BATCH_LIMIT = 80;

export async function readContentBlobBytesBatch(
  env: Env,
  db: DbClient,
  sha256s: readonly string[],
): Promise<Map<string, Uint8Array>> {
  const unique = Array.from(new Set(sha256s.filter((s) => SHA256_HEX_RE.test(s))));
  const out = new Map<string, Uint8Array>();
  if (unique.length === 0) return out;
  if (unique.length === 1) {
    out.set(unique[0], await readContentBlobBytes(env, db, unique[0]));
    return out;
  }

  type BlobRow = {
    sha256: string;
    encoding: "raw" | "gzip";
    storageBackend: "d1" | "r2";
    r2Key: string | null;
    payload: unknown;
  };
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += CONTENT_BLOB_BATCH_LIMIT) {
    chunks.push(unique.slice(i, i + CONTENT_BLOB_BATCH_LIMIT));
  }
  const chunkRows = await Promise.all(
    chunks.map(async (chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      const { results } = await db.prepare(`
        SELECT sha256, encoding, storage_backend AS storageBackend, r2_key AS r2Key, payload
        FROM content_blobs
        WHERE sha256 IN (${placeholders})
      `).bind(...chunk).all<BlobRow>();
      return results;
    }),
  );

  const rowBySha = new Map<string, BlobRow>();
  for (const results of chunkRows) {
    for (const row of results) {
      rowBySha.set(row.sha256, row);
    }
  }
  await Promise.all(unique.map(async (sha256) => {
    const row = rowBySha.get(sha256);
    if (!row) {
      throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
    }
    let storedBytes: Uint8Array | null = null;
    if (row.storageBackend === "r2" || (row.r2Key && env.CONTENT_BUCKET)) {
      const key = row.r2Key ?? blobR2Key(sha256);
      if (env.CONTENT_BUCKET) {
        const obj = await env.CONTENT_BUCKET.get(key);
        if (obj) {
          storedBytes = new Uint8Array(await obj.arrayBuffer());
        }
      }
      if (!storedBytes) {
        storedBytes = toUint8Array(row.payload);
      }
    } else {
      storedBytes = toUint8Array(row.payload);
    }
    if (!storedBytes) {
      throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
    }
    out.set(sha256, row.encoding === "gzip" ? await gunzipBytes(storedBytes) : storedBytes);
  }));
  return out;
}

export async function readContentBlobText(env: Env, db: DbClient, sha256: string): Promise<string> {
  return decoder.decode(await readContentBlobBytes(env, db, sha256));
}

export function deleteResourceBlobRefsStatement(db: DbClient, resourceId: string): D1PreparedStatement {
  return db.prepare("DELETE FROM content_blob_refs WHERE resource_id = ?").bind(resourceId);
}

export function deleteMindmapBlobRefStatement(
  db: DbClient,
  mapId: string,
  token: string,
  refKind: "mindmap" | "revision" | "checkpoint",
  refKey: string,
  tokenColumn: "save_token" | "checkpoint_token" = "save_token",
): D1PreparedStatement {
  return db.prepare(`
    DELETE FROM content_blob_refs
    WHERE resource_id = ? AND ref_kind = ? AND ref_key = ?
      AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND ${tokenColumn} = ?)
  `).bind(mapId, refKind, refKey, mapId, token);
}

/**
 * Deletes orphan `content_blobs` older than `minAgeMs` in bounded batches.
 * R2-backed blobs are NEVER swept with `minAgeMs === 0` unless explicitly requested by
 * scheduled maintenance (with a grace window), preventing a TOCTOU race where a concurrent
 * writer skips `bucket.put` on `bucket.head` right before an inline R2 delete runs.
 */
export async function pruneOrphanContentBlobs(
  env: Env,
  db: DbClient,
  options: { minAgeMs?: number; limit?: number; includeR2?: boolean } = {},
): Promise<{ deletedD1: number; deletedR2: number }> {
  const includeR2 = options.includeR2 ?? true;
  const effectiveMinAgeMs = options.minAgeMs ?? 5 * 60 * 1000;
  const cutoff = Date.now() - effectiveMinAgeMs;
  const limit = Math.max(1, Math.min(500, options.limit ?? 200));
  const backendClause = includeR2 ? "" : "AND b.storage_backend = 'd1' AND b.r2_key IS NULL";
  const { results } = await db.prepare(`
    SELECT b.sha256, b.storage_backend AS storageBackend, b.r2_key AS r2Key
    FROM content_blobs b
    WHERE b.created_at_ms <= ?
      ${backendClause}
      AND NOT EXISTS (SELECT 1 FROM content_blob_refs r WHERE r.sha256 = b.sha256)
    LIMIT ?
  `).bind(cutoff, limit).all<{ sha256: string; storageBackend: "d1" | "r2"; r2Key: string | null }>();

  if (results.length === 0) return { deletedD1: 0, deletedR2: 0 };

  let deletedD1 = 0;
  let deletedR2 = 0;

  // Delete from D1 first only when still unreferenced to avoid racing a concurrent writer reusing the same sha256.
  const stmts = results.map((row) =>
    db.prepare(`
      DELETE FROM content_blobs
      WHERE sha256 = ? AND NOT EXISTS (SELECT 1 FROM content_blob_refs r WHERE r.sha256 = ?)
    `).bind(row.sha256, row.sha256),
  );
  const res = await db.batch(stmts);
  const actuallyDeletedR2Keys: string[] = [];
  for (let i = 0; i < results.length; i += 1) {
    if (Number(res[i].meta.changes ?? 0) > 0) {
      const row = results[i];
      if (row.storageBackend === "r2" || row.r2Key) {
        actuallyDeletedR2Keys.push(row.r2Key ?? blobR2Key(row.sha256));
        deletedR2 += 1;
      } else {
        deletedD1 += 1;
      }
    }
  }

  if (includeR2 && env.CONTENT_BUCKET && actuallyDeletedR2Keys.length > 0) {
    await env.CONTENT_BUCKET.delete(actuallyDeletedR2Keys).catch(() => {});
  }
  return { deletedD1, deletedR2 };
}

