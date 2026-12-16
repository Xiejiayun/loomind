import type {
  InlineAsset,
  MindmapBoundary,
  MindmapDocument,
  MindmapRelationship,
  MindmapSheet,
  MindmapSummary,
  MindmapTopic,
  TopicCitation,
} from "@mindmap/core/model";
import { createTopicEvidenceBinding, isTopicEvidenceRequired, richTextToPlainText } from "@mindmap/core/model";
import type { GroundedText, PitchDeckV2, SlideBlock } from "@mindmap/core";
import { errors, jwtVerify, SignJWT } from "jose";
import { MAP_ID, mapTitle } from "../src/drafts/shared.js";
import { recordActivity } from "./activity.js";
import { blobR2Key, gunzipBytes, parseBlobPointer } from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { hydrateExternalizedAssets, packDocument, unpackDocument, writeDocumentStorage } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin, securityHeaders, signingKey } from "./http.js";
import { syncKnowledgeIndex } from "./knowledge.js";
import { database } from "./permissions.js";

const audience = "loomind:public-view:v1";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PBKDF2_ITERATIONS = 100_000;
const MIN_SHARE_PASSWORD_LEN = 6;
const PUBLIC_PW_FAIL_IP_LIMIT = 5;
const PUBLIC_PW_FAIL_MAP_LIMIT = 20;
const unavailable = () => new HttpError(404, "分享链接未启用或已撤销。");

export type PublicCitationDisclosure = "legacy" | "none" | "metadata" | "excerpts";
export type ExplicitCitationDisclosure = Exclude<PublicCitationDisclosure, "legacy">;

export interface PublicDocumentOptions {
  hideNotes?: boolean;
  citations?: PublicCitationDisclosure;
}

export interface PublicDisclosurePreview {
  citations: PublicCitationDisclosure;
  hideNotes: boolean;
  allowCopy: boolean;
  pinnedRevision: number | null;
  revision: number;
  sheetCount: number;
  topicCount: number;
  noteCount: number;
  citationCount: number;
  quoteCount: number;
  assetCount: number;
  slideCount: number;
  strippedNotes: number;
  strippedCitations: number;
  strippedQuotes: number;
  strippedCrossMapLinks: number;
  strippedTaskOwners: number;
  strippedSourceTasks: number;
}

interface PublicLinkKvEntry {
  grantId: string;
  revision: number;
  expiresAt: string | null;
  passwordHash: string | null;
  hideNotes: boolean;
  pinnedRevision: number | null;
  citations?: ExplicitCitationDisclosure | null;
  allowCopy?: boolean;
  contentSha: string | null;
  contentKey?: string;
  encoding?: "raw" | "gzip";
}

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named/i.test(msg);
}

function parseStoredCitationDisclosure(value: unknown): PublicCitationDisclosure {
  if (value === "none" || value === "metadata" || value === "excerpts") return value;
  return "legacy";
}

function isExplicitCitationDisclosure(value: unknown): value is ExplicitCitationDisclosure {
  return value === "none" || value === "metadata" || value === "excerpts";
}

function isCrossMapHrefUrl(target: string): boolean {
  const trimmed = target.trim().toLowerCase();
  return (
    trimmed.startsWith("loomind://") ||
    trimmed.startsWith("/app/mindmaps/") ||
    /^https?:\/\/[^/]+\/app\/mindmaps\//i.test(trimmed)
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePbkdf2Hex(password: string, saltBytes: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes as BufferSource, iterations },
    key,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

async function hashSharePassword(password: string): Promise<string> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await derivePbkdf2Hex(password, saltBytes, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${saltHex}$${hashHex}`;
}

async function verifySharePassword(password: string, storedHash: string): Promise<boolean> {
  if (storedHash.startsWith("pbkdf2_sha256$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 600_000) return false;
    const saltBytes = hexToBytes(parts[2]);
    const expectedBytes = hexToBytes(parts[3]);
    if (!saltBytes || !expectedBytes) return false;
    const computedHex = await derivePbkdf2Hex(password, saltBytes, iterations);
    const computedBytes = hexToBytes(computedHex);
    return Boolean(computedBytes && constantTimeEqual(computedBytes, expectedBytes));
  }
  // Backward compatibility for legacy single-round SHA-256 hashes (`<salt>:<hex>`).
  const [salt, expected] = storedHash.split(":");
  if (!salt || !expected) return false;
  const expectedBytes = hexToBytes(expected);
  if (!expectedBytes) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(`${salt}:${password}`)));
  return constantTimeEqual(digest, expectedBytes);
}

function publicLinkKvKey(id: string): string {
  return `pub:${id}`;
}

function utcMinuteKey(): string {
  return new Date().toISOString().slice(0, 16);
}

function secondsUntilNextMinute(): number {
  return Math.max(5, 60 - new Date().getUTCSeconds());
}

async function ipBucketHash(request: Request): Promise<string> {
  const rawIp = request.headers.get("CF-Connecting-IP")?.trim() || "anon";
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(rawIp));
  return bytesToHex(new Uint8Array(digest)).slice(0, 16);
}

/**
 * Checks whether a caller IP or map has already hit the per-minute password-failure cap
 * BEFORE executing expensive 100k-iteration PBKDF2 derivation (blocks brute-force & CPU DoS).
 */
async function checkPublicPasswordRateLimit(
  env: Env,
  db: DbClient | null,
  mapId: string,
  ipHash: string,
): Promise<{ blocked: boolean; retryAfterSec?: number }> {
  const minuteKey = utcMinuteKey();
  const ipBucket = `pub_pw:${mapId}:${ipHash}`;
  const mapBucket = `pub_pw:${mapId}:*`;

  // On the KV fast path, check KV counters first so edge password reads never touch D1.
  if (!db && env.PUBLIC_LINKS_KV) {
    try {
      const [ipRaw, mapRaw] = await Promise.all([
        env.PUBLIC_LINKS_KV.get(`rl:${ipBucket}:${minuteKey}`),
        env.PUBLIC_LINKS_KV.get(`rl:${mapBucket}:${minuteKey}`),
      ]);
      const ipFails = Number(ipRaw ?? 0);
      const mapFails = Number(mapRaw ?? 0);
      if (ipFails >= PUBLIC_PW_FAIL_IP_LIMIT || mapFails >= PUBLIC_PW_FAIL_MAP_LIMIT) {
        return { blocked: true, retryAfterSec: secondsUntilNextMinute() };
      }
      return { blocked: false };
    } catch {
      return { blocked: false };
    }
  }

  const client = db ?? env.DB;
  if (!client) return { blocked: false };
  try {
    const [ipRes, mapRes] = await client.batch([
      client.prepare("SELECT request_count AS count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'")
        .bind(ipBucket, minuteKey),
      client.prepare("SELECT request_count AS count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'")
        .bind(mapBucket, minuteKey),
    ]);
    const ipFails = Number((ipRes.results[0] as { count?: number } | undefined)?.count ?? 0);
    const mapFails = Number((mapRes.results[0] as { count?: number } | undefined)?.count ?? 0);
    if (ipFails >= PUBLIC_PW_FAIL_IP_LIMIT || mapFails >= PUBLIC_PW_FAIL_MAP_LIMIT) {
      return { blocked: true, retryAfterSec: secondsUntilNextMinute() };
    }
    return { blocked: false };
  } catch {
    return { blocked: false };
  }
}

async function recordPublicPasswordFailure(
  env: Env,
  db: DbClient | null,
  mapId: string,
  ipHash: string,
): Promise<void> {
  const minuteKey = utcMinuteKey();
  const ipBucket = `pub_pw:${mapId}:${ipHash}`;
  const mapBucket = `pub_pw:${mapId}:*`;

  // Update KV counters on the KV fast path (TTL 120s) without touching D1.
  if (!db && env.PUBLIC_LINKS_KV) {
    try {
      const ipKey = `rl:${ipBucket}:${minuteKey}`;
      const mapKey = `rl:${mapBucket}:${minuteKey}`;
      const [ipRaw, mapRaw] = await Promise.all([
        env.PUBLIC_LINKS_KV.get(ipKey),
        env.PUBLIC_LINKS_KV.get(mapKey),
      ]);
      await Promise.all([
        env.PUBLIC_LINKS_KV.put(ipKey, String(Number(ipRaw ?? 0) + 1), { expirationTtl: 120 }),
        env.PUBLIC_LINKS_KV.put(mapKey, String(Number(mapRaw ?? 0) + 1), { expirationTtl: 120 }),
      ]);
      return;
    } catch {
      // fall through to best-effort D1 recording if available
    }
  }

  try {
    const client = db ?? env.DB;
    if (!client) return;
    await client.batch([
      client.prepare(`
        INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
        VALUES (?, ?, 'pro', 1)
        ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET
          request_count = request_count + 1,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      `).bind(ipBucket, minuteKey),
      client.prepare(`
        INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
        VALUES (?, ?, 'pro', 1)
        ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET
          request_count = request_count + 1,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      `).bind(mapBucket, minuteKey),
    ]);
  } catch {
    // Best-effort counter recording
  }
}

export async function invalidatePublicLinkKv(
  env: Env,
  id: string,
  options: { strict?: boolean } = {},
): Promise<void> {
  if (!env.PUBLIC_LINKS_KV) return;
  const key = publicLinkKvKey(id);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await env.PUBLIC_LINKS_KV.delete(key);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  console.error(JSON.stringify({ event: "public_link_kv_invalidate_failed", attemptCount: 2 }));
  if (options.strict && lastError) {
    throw new HttpError(503, "服务暂不可用，请稍后重试。");
  }
}

interface SyncKvRow {
  revision: number;
  document: string;
  grantId: string;
  expiresAt: string | null;
  passwordHash: string | null;
  hideNotes: number;
  pinnedRevision: number | null;
  citations: string | null;
  allowCopy: number;
  pinnedDocument: string | null;
}

export async function syncPublicLinkKv(
  env: Env,
  db: DbClient,
  id: string,
  options: { strict?: boolean } = {},
): Promise<void> {
  if (!env.PUBLIC_LINKS_KV) return;
  let row: SyncKvRow | null;
  try {
    row = await db.prepare(`
      SELECT m.revision, m.document, m.public_view_grant AS grantId, m.public_expires_at AS expiresAt,
        m.public_password_hash AS passwordHash, m.public_hide_notes AS hideNotes,
        m.public_pinned_revision AS pinnedRevision,
        m.public_citation_disclosure AS citations, m.public_allow_copy AS allowCopy,
        r.document AS pinnedDocument
      FROM mindmaps m
      LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = m.public_pinned_revision
      WHERE m.id = ? AND m.deleted_at IS NULL AND m.public_view_grant IS NOT NULL
    `).bind(id).first<SyncKvRow>();
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const legacyRow = await db.prepare(`
      SELECT m.revision, m.document, m.public_view_grant AS grantId, m.public_expires_at AS expiresAt,
        m.public_password_hash AS passwordHash, m.public_hide_notes AS hideNotes,
        m.public_pinned_revision AS pinnedRevision,
        r.document AS pinnedDocument
      FROM mindmaps m
      LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = m.public_pinned_revision
      WHERE m.id = ? AND m.deleted_at IS NULL AND m.public_view_grant IS NOT NULL
    `).bind(id).first<Omit<SyncKvRow, "citations" | "allowCopy">>();
    row = legacyRow ? { ...legacyRow, citations: null, allowCopy: 0 } : null;
  }
  if (!row) {
    await invalidatePublicLinkKv(env, id, options);
    return;
  }
  const activeDoc = row.pinnedRevision ? row.pinnedDocument : row.document;
  const contentSha = activeDoc ? parseBlobPointer(activeDoc) : null;
  let encoding: "raw" | "gzip" | undefined;
  let contentKey: string | undefined;
  if (contentSha) {
    const blobMeta = await db.prepare("SELECT encoding, storage_backend AS storageBackend, r2_key AS r2Key FROM content_blobs WHERE sha256 = ?")
      .bind(contentSha).first<{ encoding: "raw" | "gzip"; storageBackend: "d1" | "r2"; r2Key: string | null }>();
    if (blobMeta?.storageBackend === "r2") {
      encoding = blobMeta.encoding;
      contentKey = blobMeta.r2Key ?? blobR2Key(contentSha);
    }
  }
  const explicitCitations = isExplicitCitationDisclosure(row.citations) ? row.citations : null;
  const entry: PublicLinkKvEntry = {
    grantId: row.grantId,
    revision: row.revision,
    expiresAt: row.expiresAt,
    passwordHash: row.passwordHash,
    hideNotes: Boolean(row.hideNotes),
    pinnedRevision: row.pinnedRevision,
    ...(explicitCitations ? { citations: explicitCitations } : {}),
    ...(row.allowCopy ? { allowCopy: true } : {}),
    contentSha: encoding ? contentSha : null,
    ...(encoding ? { encoding, contentKey } : {}),
  };
  const key = publicLinkKvKey(id);
  const serialized = JSON.stringify(entry);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await env.PUBLIC_LINKS_KV.put(key, serialized);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  // Best-effort delete stale KV cache so future reads fall back to authoritative D1 state.
  await env.PUBLIC_LINKS_KV.delete(key).catch(() => {});
  console.error(JSON.stringify({ event: "public_link_kv_sync_failed", attemptCount: 2 }));
  if (options.strict && lastError) {
    throw new HttpError(503, "服务暂不可用，请稍后重试。");
  }
}

function edgeCache(): Cache | null {
  try {
    const store = (globalThis as { caches?: { default?: Cache } }).caches;
    return store?.default ?? null;
  } catch {
    return null;
  }
}

interface ManagePublicLinkRow {
  grantId: string | null;
  expiresAt: string | null;
  hasPassword: number;
  hideNotes: number;
  pinnedRevision: number | null;
  citations: string | null;
  allowCopy: number;
}

export async function managePublicLink(request: Request, env: Env, subject: string | undefined, id: string) {
  if (!subject) throw new HttpError(401, "请先登录后管理分享。");
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");
  if (!["GET", "PUT", "DELETE"].includes(request.method)) return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, PUT, DELETE" });
  if (request.method !== "GET") requireOrigin(request, env);
  const db = database(env);

  let row: ManagePublicLinkRow | null;

  if (request.method === "GET") {
    try {
      row = await db.prepare(`
        SELECT public_view_grant AS grantId, public_expires_at AS expiresAt,
          CASE WHEN public_password_hash IS NOT NULL THEN 1 ELSE 0 END AS hasPassword,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision,
          public_citation_disclosure AS citations, public_allow_copy AS allowCopy
        FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL
      `).bind(id, subject).first<ManagePublicLinkRow>();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      const legacy = await db.prepare(`
        SELECT public_view_grant AS grantId, public_expires_at AS expiresAt,
          CASE WHEN public_password_hash IS NOT NULL THEN 1 ELSE 0 END AS hasPassword,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
        FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL
      `).bind(id, subject).first<Omit<ManagePublicLinkRow, "citations" | "allowCopy">>();
      row = legacy ? { ...legacy, citations: null, allowCopy: 0 } : null;
    }
  } else if (request.method === "DELETE") {
    try {
      row = await db.prepare(`
        UPDATE mindmaps
        SET public_view_grant = NULL, public_expires_at = NULL, public_password_hash = NULL,
          public_hide_notes = 0, public_pinned_revision = NULL,
          public_citation_disclosure = NULL, public_allow_copy = 0
        WHERE id = ? AND owner = ? AND deleted_at IS NULL
        RETURNING public_view_grant AS grantId, public_expires_at AS expiresAt, 0 AS hasPassword,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision,
          public_citation_disclosure AS citations, public_allow_copy AS allowCopy
      `).bind(id, subject).first<ManagePublicLinkRow>();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      const legacy = await db.prepare(`
        UPDATE mindmaps
        SET public_view_grant = NULL, public_expires_at = NULL, public_password_hash = NULL,
          public_hide_notes = 0, public_pinned_revision = NULL
        WHERE id = ? AND owner = ? AND deleted_at IS NULL
        RETURNING public_view_grant AS grantId, public_expires_at AS expiresAt, 0 AS hasPassword,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
      `).bind(id, subject).first<Omit<ManagePublicLinkRow, "citations" | "allowCopy">>();
      row = legacy ? { ...legacy, citations: null, allowCopy: 0 } : null;
    }
  } else {
    // PUT: enable link and optionally configure expiry, password, hideNotes, pinnedRevision, citations, allowCopy
    let body: Record<string, unknown> | null = null;
    if (request.headers.get("content-type")?.includes("application/json")) {
      const parsed = await readJson(request, 8192, "分享设置过大。").catch(() => null);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    }
    interface ExistingPublicLinkRow {
      expiresAt: string | null;
      passwordHash: string | null;
      hideNotes: number;
      pinnedRevision: number | null;
      citations: string | null;
      allowCopy: number;
    }
    let existing: ExistingPublicLinkRow | null;
    let hasDisclosureCols = true;
    try {
      existing = await db.prepare(`
        SELECT public_expires_at AS expiresAt, public_password_hash AS passwordHash,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision,
          public_citation_disclosure AS citations, public_allow_copy AS allowCopy
        FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL
      `).bind(id, subject).first<ExistingPublicLinkRow>();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      hasDisclosureCols = false;
      const legacy = await db.prepare(`
        SELECT public_expires_at AS expiresAt, public_password_hash AS passwordHash,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
        FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL
      `).bind(id, subject).first<Omit<ExistingPublicLinkRow, "citations" | "allowCopy">>();
      existing = legacy ? { ...legacy, citations: null, allowCopy: 0 } : null;
    }
    if (!existing) throw new HttpError(404, "导图不存在或无权分享。");

    let expiresAt = existing.expiresAt;
    if (body && "expiresAt" in body) {
      if (body.expiresAt === null || body.expiresAt === "") expiresAt = null;
      else if (typeof body.expiresAt === "string" && !Number.isNaN(Date.parse(body.expiresAt))) {
        expiresAt = new Date(body.expiresAt).toISOString();
      } else {
        throw new HttpError(400, "分享到期时间格式无效。");
      }
    }

    let passwordHash = existing.passwordHash;
    if (body?.clearPassword === true || body?.password === null || body?.password === "") {
      passwordHash = null;
    } else if (typeof body?.password === "string" && body.password.length > 0) {
      if (body.password.length < MIN_SHARE_PASSWORD_LEN || body.password.length > 128) {
        throw new HttpError(400, `访问密码需为 ${MIN_SHARE_PASSWORD_LEN}–128 位字符。`);
      }
      passwordHash = await hashSharePassword(body.password);
    }

    let hideNotes = existing.hideNotes;
    if (typeof body?.hideNotes === "boolean") hideNotes = body.hideNotes ? 1 : 0;

    let pinnedRevision = existing.pinnedRevision;
    if (body && "pinnedRevision" in body) {
      if (body.pinnedRevision === null) pinnedRevision = null;
      else if (typeof body.pinnedRevision === "number" && Number.isInteger(body.pinnedRevision) && body.pinnedRevision > 0) {
        const revExists = await db.prepare(
          "SELECT 1 AS ok FROM mindmap_revisions WHERE mindmap_id = ? AND revision = ? LIMIT 1",
        ).bind(id, body.pinnedRevision).first<{ ok: number }>();
        if (!revExists) {
          throw new HttpError(404, "指定的历史版本不存在，无法固定。");
        }
        pinnedRevision = body.pinnedRevision;
      } else {
        throw new HttpError(400, "固定版本号无效。");
      }
    }

    let citations: string | null = existing.citations;
    if (body && "citations" in body) {
      if (body.citations === null || body.citations === "legacy") {
        citations = null;
      } else if (isExplicitCitationDisclosure(body.citations)) {
        citations = body.citations;
      } else {
        throw new HttpError(400, "公开引文披露策略无效。");
      }
    }

    let allowCopy = existing.allowCopy;
    if (body && "allowCopy" in body) {
      if (typeof body.allowCopy !== "boolean") {
        throw new HttpError(400, "复制权限设置无效。");
      }
      allowCopy = body.allowCopy ? 1 : 0;
    }

    if (hasDisclosureCols) {
      row = await db.prepare(`
        UPDATE mindmaps
        SET public_view_grant = COALESCE(public_view_grant, ?),
          public_expires_at = ?, public_password_hash = ?, public_hide_notes = ?, public_pinned_revision = ?,
          public_citation_disclosure = ?, public_allow_copy = ?
        WHERE id = ? AND owner = ? AND deleted_at IS NULL
        RETURNING public_view_grant AS grantId, public_expires_at AS expiresAt,
          CASE WHEN public_password_hash IS NOT NULL THEN 1 ELSE 0 END AS hasPassword,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision,
          public_citation_disclosure AS citations, public_allow_copy AS allowCopy
      `).bind(crypto.randomUUID(), expiresAt, passwordHash, hideNotes, pinnedRevision, citations, allowCopy, id, subject).first<ManagePublicLinkRow>();
    } else {
      if (citations !== null || allowCopy !== 0) {
        throw new HttpError(503, "服务暂不可用，请稍后重试。");
      }
      const legacy = await db.prepare(`
        UPDATE mindmaps
        SET public_view_grant = COALESCE(public_view_grant, ?),
          public_expires_at = ?, public_password_hash = ?, public_hide_notes = ?, public_pinned_revision = ?
        WHERE id = ? AND owner = ? AND deleted_at IS NULL
        RETURNING public_view_grant AS grantId, public_expires_at AS expiresAt,
          CASE WHEN public_password_hash IS NOT NULL THEN 1 ELSE 0 END AS hasPassword,
          public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
      `).bind(crypto.randomUUID(), expiresAt, passwordHash, hideNotes, pinnedRevision, id, subject).first<Omit<ManagePublicLinkRow, "citations" | "allowCopy">>();
      row = legacy ? { ...legacy, citations: null, allowCopy: 0 } : null;
    }
  }

  if (!row) throw new HttpError(404, "导图不存在或无权分享。");
  if (request.method === "DELETE") {
    await invalidatePublicLinkKv(env, id, { strict: true });
  } else if (request.method === "PUT") {
    await syncPublicLinkKv(env, db, id, { strict: true });
  }
  const token = row.grantId ? await new SignJWT({}).setProtectedHeader({ alg: "HS256" })
    .setIssuer(env.AUTH_ORIGIN).setAudience(audience).setSubject(id).setJti(row.grantId).sign(signingKey(env)) : null;

  const citationDisclosure = parseStoredCitationDisclosure(row.citations);
  const hasCustomControls = Boolean(
    row.expiresAt ||
    row.hasPassword ||
    row.hideNotes ||
    row.pinnedRevision !== null ||
    citationDisclosure !== "legacy" ||
    row.allowCopy,
  );
  const wantControls = new URL(request.url).searchParams.get("controls") === "1" || hasCustomControls;
  return json(
    wantControls
      ? {
          token,
          controls: {
            expiresAt: row.expiresAt,
            hasPassword: Boolean(row.hasPassword),
            hideNotes: Boolean(row.hideNotes),
            pinnedRevision: row.pinnedRevision,
            citations: citationDisclosure,
            allowCopy: Boolean(row.allowCopy),
          },
        }
      : { token },
  );
}

/**
 * Owner-only server-side disclosure preview (`POST /api/mindmaps/:id/public-link/preview`)
 * showing exactly what anonymous readers will receive under a proposed policy before saving.
 */
export async function previewPublicDisclosure(
  request: Request,
  env: Env,
  subject: string | undefined,
  id: string,
): Promise<Response> {
  if (!subject) throw new HttpError(401, "请先登录后管理分享。");
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  requireOrigin(request, env);

  let body: Record<string, unknown> = {};
  if (request.headers.get("content-type")?.includes("application/json")) {
    const parsed = await readJson(request, 8192, "分享设置过大。").catch(() => null);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  }

  let citations: PublicCitationDisclosure = "none";
  if ("citations" in body) {
    if (body.citations === null || body.citations === "legacy") citations = "legacy";
    else if (isExplicitCitationDisclosure(body.citations)) citations = body.citations;
    else throw new HttpError(400, "公开引文披露策略无效。");
  }
  const hideNotes = typeof body.hideNotes === "boolean" ? body.hideNotes : false;
  const allowCopy = typeof body.allowCopy === "boolean" ? body.allowCopy : false;
  let pinnedRevision: number | null = null;
  if ("pinnedRevision" in body && body.pinnedRevision !== null) {
    if (typeof body.pinnedRevision === "number" && Number.isInteger(body.pinnedRevision) && body.pinnedRevision > 0) {
      pinnedRevision = body.pinnedRevision;
    } else {
      throw new HttpError(400, "固定版本号无效。");
    }
  }

  const db = database(env);
  const mapRow = await db.prepare(`
    SELECT m.revision, m.document, r.document AS pinnedDocument
    FROM mindmaps m
    LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = ?
    WHERE m.id = ? AND m.owner = ? AND m.deleted_at IS NULL
  `).bind(pinnedRevision ?? -1, id, subject).first<{
    revision: number;
    document: string;
    pinnedDocument: string | null;
  }>();
  if (!mapRow) throw new HttpError(404, "导图不存在或无权分享。");
  if (pinnedRevision !== null && !mapRow.pinnedDocument) {
    throw new HttpError(404, "指定的历史版本不存在，无法固定。");
  }

  const rawDoc = await unpackDocument(env, db, id, pinnedRevision !== null ? mapRow.pinnedDocument! : mapRow.document);
  const projected = publicDocument(rawDoc, { hideNotes, citations });
  const summary = summarizePublicDisclosure(rawDoc, projected, {
    citations,
    hideNotes,
    allowCopy,
    pinnedRevision,
    revision: pinnedRevision ?? mapRow.revision,
  });
  return json({ summary, document: projected });
}

function projectCitation(citation: TopicCitation, disclosure: PublicCitationDisclosure): TopicCitation | null {
  if (disclosure === "none") return null;
  if (disclosure === "metadata") {
    const { quote: _removedQuote, ...meta } = citation;
    return { ...meta };
  }
  return { ...citation };
}

function sanitizeGroundedForPublic(
  gt: GroundedText,
  hideNotes: boolean,
  disclosure: PublicCitationDisclosure,
): GroundedText {
  const sourceRefs = gt.sourceRefs.map((ref) => {
    if (disclosure === "none") {
      const { citationId: _cid, locator: _loc, ...topicRef } = ref;
      return { ...topicRef };
    }
    return { ...ref };
  });
  if (!hideNotes) {
    return { ...gt, sourceRefs };
  }
  const { placeholderPrompt: _p, groundingWarning: _w, ...rest } = gt;
  return { ...rest, sourceRefs };
}

function sanitizeSlideBlockForPublic(
  block: SlideBlock,
  hideNotes: boolean,
  disclosure: PublicCitationDisclosure,
  referencedAssets: Set<string>,
): SlideBlock | null {
  const explicitPolicy = disclosure !== "legacy";
  switch (block.kind) {
    case "callout":
      if (hideNotes && block.tone === "gap") return null;
      return { ...block, content: sanitizeGroundedForPublic(block.content, hideNotes, disclosure) };
    case "cards":
      return {
        ...block,
        items: block.items.map((item) => {
          if (item.imageResourceId) referencedAssets.add(item.imageResourceId);
          const next = {
            ...item,
            body: sanitizeGroundedForPublic(item.body, hideNotes, disclosure),
            ...(item.metric ? { metric: { ...item.metric } } : {}),
          };
          if (disclosure === "none") {
            delete next.imageSourceUrl;
            delete next.imageAlt;
          }
          return next;
        }),
      };
    case "table":
      return {
        ...block,
        columns: [...block.columns],
        rows: block.rows.map((row) => ({
          ...row,
          cells: row.cells.map((cell) => sanitizeGroundedForPublic(cell, hideNotes, disclosure)),
        })),
      };
    case "timeline":
      return {
        ...block,
        items: block.items.map((item) => {
          const { owner, ...restItem } = item;
          return {
            ...restItem,
            ...(!explicitPolicy && owner !== undefined ? { owner } : {}),
            detail: sanitizeGroundedForPublic(item.detail, hideNotes, disclosure),
          };
        }),
      };
    case "bullets":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          ...(item.detail ? { detail: sanitizeGroundedForPublic(item.detail, hideNotes, disclosure) } : {}),
        })),
      };
    case "subtree-diagram":
      return {
        ...block,
        ...(block.highlightTopicIds ? { highlightTopicIds: [...block.highlightTopicIds] } : {}),
        ...(block.caption ? { caption: sanitizeGroundedForPublic(block.caption, hideNotes, disclosure) } : {}),
      };
    case "quote":
      // Under explicit `none` or `metadata` disclosure, verbatim private excerpts are not disclosed.
      if (disclosure === "none" || disclosure === "metadata") {
        return null;
      }
      return {
        ...block,
        ...(block.implication ? { implication: sanitizeGroundedForPublic(block.implication, hideNotes, disclosure) } : {}),
      };
    case "visual-media": {
      if (block.mediaKind === "image" && block.resourceId) {
        referencedAssets.add(block.resourceId);
      }
      const next = {
        ...block,
        ...(block.categories ? { categories: [...block.categories] } : {}),
        ...(block.series ? { series: block.series.map((s) => ({ name: s.name, values: [...s.values] })) } : {}),
        ...(block.caption ? { caption: sanitizeGroundedForPublic(block.caption, hideNotes, disclosure) } : {}),
      };
      if (disclosure === "none") {
        delete next.imageSourceUrl;
      }
      return next;
    }
    case "quadrant":
      return {
        ...block,
        xAxis: [block.xAxis[0], block.xAxis[1]],
        yAxis: [block.yAxis[0], block.yAxis[1]],
        ...(block.quadrantLabels
          ? { quadrantLabels: [block.quadrantLabels[0], block.quadrantLabels[1], block.quadrantLabels[2], block.quadrantLabels[3]] }
          : {}),
        items: block.items.map((item) => ({
          ...item,
          rationale: sanitizeGroundedForPublic(item.rationale, hideNotes, disclosure),
        })),
      };
  }
}

function sanitizePitchPlanForPublic(
  plan: NonNullable<MindmapSheet["pitchPlan"]>,
  hideNotes: boolean,
): NonNullable<MindmapSheet["pitchPlan"]> {
  return {
    slides: plan.slides
      .filter((slide) => !slide.hidden)
      .map((slide) => {
        if (!hideNotes) return { ...slide };
        const { customNote: _removed, ...rest } = slide;
        return rest;
      }),
  };
}

function sanitizePitchDeckForPublic(
  deck: PitchDeckV2,
  hideNotes: boolean,
  disclosure: PublicCitationDisclosure,
  referencedAssets: Set<string>,
): PitchDeckV2 | undefined {
  const visibleSlides = deck.slides.filter((slide) => !slide.hidden);
  if (visibleSlides.length === 0) return undefined;

  const slides = visibleSlides.map((slide) => {
    const { sourceCitations, ...slideContent } = slide;
    const blocks: SlideBlock[] = [];
    for (const blk of slide.blocks) {
      const sanitized = sanitizeSlideBlockForPublic(blk, hideNotes, disclosure, referencedAssets);
      if (sanitized) blocks.push(sanitized);
    }
    const footerTakeaway = slide.footerTakeaway
      ? sanitizeGroundedForPublic(slide.footerTakeaway, hideNotes, disclosure)
      : undefined;
    const speakerNotes = hideNotes
      ? { talkingPoints: [], caveatsAndSources: [] }
      : {
          ...slide.speakerNotes,
          talkingPoints: [...slide.speakerNotes.talkingPoints],
          caveatsAndSources: disclosure === "none" ? [] : [...slide.speakerNotes.caveatsAndSources],
        };

    let projectedCitations: TopicCitation[] | undefined;
    if (!hideNotes && sourceCitations && sourceCitations.length > 0) {
      const filtered = sourceCitations
        .map((citation) => projectCitation(citation, disclosure))
        .filter((item): item is TopicCitation => item !== null);
      if (filtered.length > 0) projectedCitations = filtered;
    }

    return {
      ...slideContent,
      blocks,
      ...(footerTakeaway ? { footerTakeaway } : {}),
      speakerNotes,
      ...(projectedCitations ? { sourceCitations: projectedCitations } : {}),
      sourceTopicIds: [...slide.sourceTopicIds],
      sourceHashes: { ...slide.sourceHashes },
    };
  });

  const visibleIds = new Set(slides.map((s) => s.slideId));
  const { qaBrief, ...restDeck } = deck;
  return {
    ...restDeck,
    ...(deck.intent
      ? {
          intent: hideNotes
            ? (() => {
                const { goal: _g, audience: _a, ...publicIntent } = deck.intent;
                return publicIntent;
              })()
            : { ...deck.intent },
        }
      : {}),
    theme: { ...deck.theme },
    slides,
    ...(!hideNotes && qaBrief
      ? {
          qaBrief: qaBrief.map((item) => ({
            ...item,
            suggestedAnswer: sanitizeGroundedForPublic(item.suggestedAnswer, false, disclosure),
            relatedSlideIds: item.relatedSlideIds.filter((sid) => visibleIds.has(sid)),
          })),
        }
      : {}),
  };
}

function sanitizeRichTextLinksForPublic(title: MindmapTopic["title"], stripCrossMap: boolean): MindmapTopic["title"] {
  if (!stripCrossMap) return title;
  return {
    ...title,
    content: title.content.map((para) => {
      if (!para.content) return { ...para };
      return {
        ...para,
        content: para.content.map((node) => {
          if (!node.marks?.length) return { ...node };
          const nextMarks = node.marks.filter((mark) => {
            if (mark.type !== "link" || !mark.attrs?.href) return true;
            return !isCrossMapHrefUrl(mark.attrs.href);
          });
          if (nextMarks.length === 0) {
            const { marks: _removed, ...restNode } = node;
            return restNode;
          }
          return { ...node, marks: nextMarks };
        }),
      };
    }),
  };
}

function projectTopicForPublic(
  topic: MindmapTopic,
  hideNotes: boolean,
  disclosure: PublicCitationDisclosure,
  referenced: Set<string>,
): MindmapTopic {
  const explicitPolicy = disclosure !== "legacy";
  if (topic.image) referenced.add(topic.image.resourceId);
  const nextChildren = topic.children.map((child) => projectTopicForPublic(child, hideNotes, disclosure, referenced));

  if (!explicitPolicy) {
    if (!hideNotes) return { ...topic, children: nextChildren };
    const { note: _removed, ...rest } = topic;
    return { ...rest, children: nextChildren };
  }

  // Explicit disclosure policy: server-side allowlist projection across sensitive fields.
  const {
    note: _rawNote,
    href: rawHref,
    task: rawTask,
    provenance: rawProvenance,
    callout: rawCallout,
    ...baseTopic
  } = topic;

  let nextHref = rawHref;
  if (rawHref) {
    if (rawHref.kind === "mapTopic") {
      nextHref = undefined;
    } else if (rawHref.kind === "url" && isCrossMapHrefUrl(rawHref.target)) {
      nextHref = undefined;
    }
  }

  let nextTask = rawTask;
  if (rawTask) {
    const { owner: _removedOwner, ...publicTask } = rawTask;
    nextTask = publicTask;
  }

  let nextProvenance: MindmapTopic["provenance"];
  if (rawProvenance) {
    const projectedCitations = (rawProvenance.citations ?? [])
      .map((c) => projectCitation(c, disclosure))
      .filter((c): c is TopicCitation => c !== null);
    const { evidenceBinding: _strippedBinding, citations: _oldCitations, ...restProv } = rawProvenance;
    nextProvenance = {
      ...restProv,
      ...(projectedCitations.length > 0 ? { citations: projectedCitations } : {}),
    };
  }

  const nextCallout = rawCallout
    ? {
        ...rawCallout,
        title: sanitizeRichTextLinksForPublic(rawCallout.title, true),
      }
    : undefined;

  return {
    ...baseTopic,
    title: sanitizeRichTextLinksForPublic(topic.title, true),
    ...(!hideNotes && topic.note ? { note: { ...topic.note } } : {}),
    ...(nextHref ? { href: { ...nextHref } } : {}),
    ...(nextTask ? { task: nextTask } : {}),
    ...(nextCallout ? { callout: nextCallout } : {}),
    ...(nextProvenance ? { provenance: nextProvenance } : {}),
    children: nextChildren,
  };
}

function projectAssetForPublic(asset: InlineAsset, disclosure: PublicCitationDisclosure): InlineAsset {
  if (disclosure === "legacy") return { ...asset };
  if (disclosure === "none") {
    const { sourceUrl: _removedSource, alt: _removedAlt, ...rest } = asset;
    return { ...rest };
  }
  return { ...asset };
}

export function publicDocument(
  doc: MindmapDocument,
  options: boolean | PublicDocumentOptions = false,
): MindmapDocument {
  const hideNotes = typeof options === "boolean" ? options : Boolean(options.hideNotes);
  const disclosure: PublicCitationDisclosure = typeof options === "boolean" ? "legacy" : (options.citations ?? "legacy");
  const explicitPolicy = disclosure !== "legacy";
  const referenced = new Set<string>();

  const sheets = doc.sheets.map((sheet) => {
    const { pitchPlan, pitchDeck, sourceTask, intent, ...restSheet } = sheet;
    const sanitizedDeck = pitchDeck
      ? sanitizePitchDeckForPublic(pitchDeck, hideNotes, disclosure, referenced)
      : undefined;
    let nextIntent = intent;
    if (explicitPolicy && intent) {
      const { sourceSummary: _removedSummary, audience: _removedAudience, ...publicIntent } = intent;
      nextIntent = hideNotes ? undefined : publicIntent;
    }
    return {
      ...restSheet,
      ...(!explicitPolicy && sourceTask ? { sourceTask } : {}),
      ...(nextIntent ? { intent: { ...nextIntent } } : {}),
      rootTopic: projectTopicForPublic(sheet.rootTopic, hideNotes, disclosure, referenced),
      floatingTopics: sheet.floatingTopics.map((topic) => projectTopicForPublic(topic, hideNotes, disclosure, referenced)),
      summaries: sheet.summaries.map((s) => ({
        ...s,
        topic: projectTopicForPublic(s.topic, hideNotes, disclosure, referenced),
      })),
      ...(pitchPlan ? { pitchPlan: sanitizePitchPlanForPublic(pitchPlan, hideNotes) } : {}),
      ...(sanitizedDeck ? { pitchDeck: sanitizedDeck } : {}),
    };
  });

  const projectedAssets = Object.fromEntries(
    Object.entries(doc.assets)
      .filter(([assetId]) => referenced.has(assetId))
      .map(([assetId, asset]) => [assetId, projectAssetForPublic(asset, disclosure)]),
  );

  return {
    ...doc,
    sheets,
    deletedIds: [],
    assets: projectedAssets,
  };
}

function collectDocumentCounts(doc: MindmapDocument) {
  let topicCount = 0;
  let noteCount = 0;
  let citationCount = 0;
  let quoteCount = 0;
  let crossMapLinks = 0;
  let taskOwners = 0;
  let sourceTasks = 0;
  let slideCount = 0;

  const walk = (topic: MindmapTopic) => {
    topicCount += 1;
    if (topic.note?.text.trim()) noteCount += 1;
    if (topic.task?.owner?.trim()) taskOwners += 1;
    if (topic.href && (topic.href.kind === "mapTopic" || (topic.href.kind === "url" && isCrossMapHrefUrl(topic.href.target)))) {
      crossMapLinks += 1;
    }
    for (const c of topic.provenance?.citations ?? []) {
      citationCount += 1;
      if (c.quote?.trim()) quoteCount += 1;
    }
    for (const child of topic.children) walk(child);
  };

  for (const sheet of doc.sheets) {
    if (sheet.sourceTask) sourceTasks += 1;
    walk(sheet.rootTopic);
    for (const f of sheet.floatingTopics) walk(f);
    for (const s of sheet.summaries) walk(s.topic);
    if (sheet.pitchDeck) {
      for (const slide of sheet.pitchDeck.slides) {
        if (slide.hidden) continue;
        slideCount += 1;
        for (const c of slide.sourceCitations ?? []) {
          citationCount += 1;
          if (c.quote?.trim()) quoteCount += 1;
        }
        for (const blk of slide.blocks) {
          if (blk.kind === "quote" && blk.verbatim.trim()) quoteCount += 1;
        }
      }
    }
  }

  return {
    sheetCount: doc.sheets.length,
    topicCount,
    noteCount,
    citationCount,
    quoteCount,
    assetCount: Object.keys(doc.assets).length,
    slideCount,
    crossMapLinks,
    taskOwners,
    sourceTasks,
  };
}

export function summarizePublicDisclosure(
  sourceDoc: MindmapDocument,
  projectedDoc: MindmapDocument,
  meta: {
    citations: PublicCitationDisclosure;
    hideNotes: boolean;
    allowCopy: boolean;
    pinnedRevision: number | null;
    revision: number;
  },
): PublicDisclosurePreview {
  const before = collectDocumentCounts(sourceDoc);
  const after = collectDocumentCounts(projectedDoc);
  return {
    ...meta,
    sheetCount: after.sheetCount,
    topicCount: after.topicCount,
    noteCount: after.noteCount,
    citationCount: after.citationCount,
    quoteCount: after.quoteCount,
    assetCount: after.assetCount,
    slideCount: after.slideCount,
    strippedNotes: Math.max(0, before.noteCount - after.noteCount),
    strippedCitations: Math.max(0, before.citationCount - after.citationCount),
    strippedQuotes: Math.max(0, before.quoteCount - after.quoteCount),
    strippedCrossMapLinks: Math.max(0, before.crossMapLinks - after.crossMapLinks),
    strippedTaskOwners: Math.max(0, before.taskOwners - after.taskOwners),
    strippedSourceTasks: Math.max(0, before.sourceTasks - after.sourceTasks),
  };
}

/**
 * Deeply remaps all sheet, topic, callout, boundary, summary, relationship, and pitch IDs
 * in a projected public document so copying creates a completely isolated mindmap with
 * revalidated (non-reviewed) evidence bindings and zero inherited private task/review metadata.
 */
export function remapCopiedPublicDocument(projectedDoc: MindmapDocument): MindmapDocument {
  const sheetIdMap = new Map<string, string>();
  const topicIdMap = new Map<string, string>();
  const makeId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  const collectTopicIds = (topic: MindmapTopic) => {
    topicIdMap.set(topic.id, makeId("tp"));
    for (const child of topic.children) collectTopicIds(child);
  };

  for (const sheet of projectedDoc.sheets) {
    sheetIdMap.set(sheet.id, makeId("sh"));
    collectTopicIds(sheet.rootTopic);
    for (const floating of sheet.floatingTopics) collectTopicIds(floating);
    for (const summary of sheet.summaries) collectTopicIds(summary.topic);
  }

  const mapTopicId = (id: string) => topicIdMap.get(id) ?? id;
  const mapSheetId = (id: string) => sheetIdMap.get(id) ?? id;

  const remapTopic = (topic: MindmapTopic): MindmapTopic => {
    let nextHref = topic.href;
    if (topic.href) {
      if (topic.href.kind === "topic") {
        nextHref = { ...topic.href, target: mapTopicId(topic.href.target) };
      } else if (topic.href.kind === "sheet") {
        nextHref = { ...topic.href, target: mapSheetId(topic.href.target) };
      } else if (topic.href.kind === "mapTopic") {
        nextHref = undefined;
      }
    }

    const nextCallout = topic.callout ? { ...topic.callout, id: makeId("co") } : undefined;
    const nextProvenance = topic.provenance
      ? {
          origin: topic.provenance.origin,
          ...(topic.provenance.citations?.length
            ? { citations: topic.provenance.citations.map((c) => ({ ...c })) }
            : {}),
          ...(topic.provenance.evidenceRequired !== undefined
            ? { evidenceRequired: topic.provenance.evidenceRequired }
            : {}),
        }
      : undefined;

    return {
      ...topic,
      id: mapTopicId(topic.id),
      ...(nextHref ? { href: nextHref } : { href: undefined }),
      ...(nextCallout ? { callout: nextCallout } : {}),
      ...(nextProvenance ? { provenance: nextProvenance } : {}),
      children: topic.children.map(remapTopic),
    };
  };

  const remapGrounded = (gt: GroundedText): GroundedText => ({
    ...gt,
    sourceRefs: gt.sourceRefs.map((ref) => ({
      ...ref,
      topicId: mapTopicId(ref.topicId),
    })),
  });

  const remapBlock = (block: SlideBlock): SlideBlock => {
    const id = makeId("blk");
    switch (block.kind) {
      case "callout":
        return { ...block, id, content: remapGrounded(block.content) };
      case "cards":
        return {
          ...block,
          id,
          items: block.items.map((item) => ({ ...item, id: makeId("card"), body: remapGrounded(item.body) })),
        };
      case "table":
        return {
          ...block,
          id,
          columns: [...block.columns],
          rows: block.rows.map((row) => ({ ...row, cells: row.cells.map(remapGrounded) })),
        };
      case "timeline":
        return {
          ...block,
          id,
          items: block.items.map((item) => ({ ...item, detail: remapGrounded(item.detail) })),
        };
      case "bullets":
        return {
          ...block,
          id,
          items: block.items.map((item) => ({
            ...item,
            ...(item.detail ? { detail: remapGrounded(item.detail) } : {}),
          })),
        };
      case "subtree-diagram":
        return {
          ...block,
          id,
          rootTopicId: mapTopicId(block.rootTopicId),
          ...(block.highlightTopicIds ? { highlightTopicIds: block.highlightTopicIds.map(mapTopicId) } : {}),
          ...(block.caption ? { caption: remapGrounded(block.caption) } : {}),
        };
      case "quote":
        return {
          ...block,
          id,
          ...(block.implication ? { implication: remapGrounded(block.implication) } : {}),
        };
      case "visual-media":
        return {
          ...block,
          id,
          ...(block.caption ? { caption: remapGrounded(block.caption) } : {}),
        };
      case "quadrant":
        return {
          ...block,
          id,
          items: block.items.map((item) => ({
            ...item,
            id: makeId("qi"),
            rationale: remapGrounded(item.rationale),
          })),
        };
    }
  };

  const remapPitchDeck = (deck: PitchDeckV2): PitchDeckV2 => {
    const slideIdMap = new Map<string, string>();
    for (const slide of deck.slides) slideIdMap.set(slide.slideId, makeId("sl"));
    return {
      ...deck,
      slides: deck.slides.map((slide) => {
        const nextHashes: Record<string, string> = {};
        for (const [oldTid, hash] of Object.entries(slide.sourceHashes)) {
          nextHashes[mapTopicId(oldTid)] = hash;
        }
        return {
          ...slide,
          slideId: slideIdMap.get(slide.slideId) ?? slide.slideId,
          blocks: slide.blocks.map(remapBlock),
          ...(slide.footerTakeaway ? { footerTakeaway: remapGrounded(slide.footerTakeaway) } : {}),
          sourceTopicIds: slide.sourceTopicIds.map(mapTopicId),
          sourceHashes: nextHashes,
        };
      }),
      ...(deck.qaBrief
        ? {
            qaBrief: deck.qaBrief.map((item) => ({
              ...item,
              id: makeId("qa"),
              suggestedAnswer: remapGrounded(item.suggestedAnswer),
              relatedSlideIds: item.relatedSlideIds.map((sid) => slideIdMap.get(sid) ?? sid),
            })),
          }
        : {}),
    };
  };

  const rebindCopiedSheetEvidence = (sheet: MindmapSheet): MindmapSheet => {
    const attach = (topic: MindmapTopic): MindmapTopic => {
      const nextChildren = topic.children.map(attach);
      if (!topic.provenance?.citations?.length) {
        return { ...topic, children: nextChildren };
      }
      const binding = createTopicEvidenceBinding(sheet, topic.id, { kind: "generated" });
      return {
        ...topic,
        provenance: {
          ...topic.provenance,
          ...(binding ? { evidenceBinding: binding } : {}),
          ...(isTopicEvidenceRequired(topic) ? { evidenceRequired: true } : {}),
        },
        children: nextChildren,
      };
    };
    return {
      ...sheet,
      rootTopic: attach(sheet.rootTopic),
      floatingTopics: sheet.floatingTopics.map(attach),
      summaries: sheet.summaries.map((s) => ({ ...s, topic: attach(s.topic) })),
    };
  };

  const remappedSheets: MindmapSheet[] = projectedDoc.sheets.map((sheet) => {
    const { sourceTask: _strippedSourceTask, ...restSheet } = sheet;
    const remappedBoundaries: MindmapBoundary[] = sheet.boundaries.map((b) => ({
      ...b,
      id: makeId("bd"),
      target:
        b.target.kind === "subtree"
          ? { kind: "subtree", topicId: mapTopicId(b.target.topicId) }
          : { ...b.target, parentId: mapTopicId(b.target.parentId) },
    }));
    const remappedSummaries: MindmapSummary[] = sheet.summaries.map((s) => ({
      ...s,
      id: makeId("sm"),
      parentId: mapTopicId(s.parentId),
      topic: remapTopic(s.topic),
    }));
    const remappedRelationships: MindmapRelationship[] = sheet.relationships.map((r) => ({
      ...r,
      id: makeId("rel"),
      fromId: mapTopicId(r.fromId),
      toId: mapTopicId(r.toId),
    }));

    const baseSheet: MindmapSheet = {
      ...restSheet,
      id: mapSheetId(sheet.id),
      rootTopic: remapTopic(sheet.rootTopic),
      floatingTopics: sheet.floatingTopics.map(remapTopic),
      boundaries: remappedBoundaries,
      summaries: remappedSummaries,
      relationships: remappedRelationships,
      ...(sheet.pitchPlan
        ? {
            pitchPlan: {
              slides: sheet.pitchPlan.slides.map((s) => ({
                ...s,
                id: makeId("ps"),
                topicId: mapTopicId(s.topicId),
              })),
            },
          }
        : {}),
      ...(sheet.pitchDeck ? { pitchDeck: remapPitchDeck(sheet.pitchDeck) } : {}),
    };
    return rebindCopiedSheetEvidence(baseSheet);
  });

  return {
    ...projectedDoc,
    activeSheetId: mapSheetId(projectedDoc.activeSheetId),
    sheets: remappedSheets,
    deletedIds: [],
  };
}

interface AuthoritativePublicLinkRow {
  revision: number;
  document: string;
  expiresAt: string | null;
  passwordHash: string | null;
  hideNotes: number;
  pinnedRevision: number | null;
  citations: string | null;
  allowCopy: number;
  pinnedDocument: string | null;
}

async function queryAuthoritativePublicLink(
  db: DbClient,
  id: string,
  grant: string,
): Promise<AuthoritativePublicLinkRow | null> {
  try {
    return await db.prepare(`
      SELECT m.revision, m.document, m.public_expires_at AS expiresAt,
        m.public_password_hash AS passwordHash, m.public_hide_notes AS hideNotes,
        m.public_pinned_revision AS pinnedRevision,
        m.public_citation_disclosure AS citations, m.public_allow_copy AS allowCopy,
        r.document AS pinnedDocument
      FROM mindmaps m
      LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = m.public_pinned_revision
      WHERE m.id = ? AND m.public_view_grant = ? AND m.deleted_at IS NULL
    `).bind(id, grant).first<AuthoritativePublicLinkRow>();
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    const legacy = await db.prepare(`
      SELECT m.revision, m.document, m.public_expires_at AS expiresAt,
        m.public_password_hash AS passwordHash, m.public_hide_notes AS hideNotes,
        m.public_pinned_revision AS pinnedRevision,
        r.document AS pinnedDocument
      FROM mindmaps m
      LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = m.public_pinned_revision
      WHERE m.id = ? AND m.public_view_grant = ? AND m.deleted_at IS NULL
    `).bind(id, grant).first<Omit<AuthoritativePublicLinkRow, "citations" | "allowCopy">>();
    return legacy ? { ...legacy, citations: null, allowCopy: 0 } : null;
  }
}

async function verifyPublicBearerToken(request: Request, env: Env, id: string): Promise<string> {
  const authorization = request.headers.get("Authorization") ?? "";
  if (!MAP_ID.test(id) || !authorization.startsWith("Bearer ") || authorization.length > 1024) throw unavailable();
  let grant: string | undefined;
  try {
    const { payload } = await jwtVerify(authorization.slice(7), signingKey(env), {
      algorithms: ["HS256"], audience, issuer: env.AUTH_ORIGIN, subject: id, requiredClaims: ["jti"],
    });
    grant = payload.jti;
  } catch (reason) {
    if (reason instanceof errors.JOSEError) throw unavailable();
    throw reason;
  }
  if (!grant || !MAP_ID.test(grant)) throw unavailable();
  return grant;
}

export async function readPublicMap(request: Request, env: Env, id: string, ctx?: ExecutionContext) {
  if (request.method !== "GET") return json({ error: "该分享仅供查看。" }, 405, [], { Allow: "GET" });
  const grant = await verifyPublicBearerToken(request, env, id);
  const ifNoneMatch = request.headers.get("If-None-Match")?.trim() ?? "";

  // Fast edge path: when PUBLIC_LINKS_KV is bound, inspect KV metadata first.
  // Legacy links keep the zero-D1 KV+R2 fast path; explicit disclosure policies (none/metadata/excerpts)
  // verify authoritative grant/policy in D1 before serving cached content so revocation is enforced
  // immediately without relying solely on KV edge propagation.
  let kvEntry: PublicLinkKvEntry | null = null;
  if (env.PUBLIC_LINKS_KV) {
    const rawKv = await env.PUBLIC_LINKS_KV.get(publicLinkKvKey(id)).catch(() => null);
    if (rawKv) {
      try {
        kvEntry = JSON.parse(rawKv) as PublicLinkKvEntry;
      } catch {
        kvEntry = null;
      }
    }
  }

  let effectiveRevision: number;
  let hideNotes: boolean;
  let citations: PublicCitationDisclosure;
  let allowCopy: boolean;
  let passwordProtected: boolean;
  let pinnedRevision: number | null;
  let storedDoc: string | undefined;
  let kvR2Key: string | null = null;
  let kvR2Encoding: "raw" | "gzip" = "gzip";
  let db: DbClient | null = null;

  const verifyPasswordGuarded = async (storedHash: string): Promise<Response | null> => {
    const supplied = request.headers.get("X-Loomind-Share-Password") ?? "";
    if (!supplied) {
      return json({ error: "该分享需要访问密码。", passwordRequired: true }, 401);
    }
    const ipHash = await ipBucketHash(request);
    const rate = await checkPublicPasswordRateLimit(env, db, id, ipHash);
    if (rate.blocked) {
      const retryAfterSec = rate.retryAfterSec ?? 30;
      return json(
        { error: "密码尝试次数过多，请稍后再试。", passwordRequired: true, retryAfterSec },
        429,
        [],
        { "Retry-After": String(retryAfterSec) },
      );
    }
    const valid = await verifySharePassword(supplied, storedHash);
    if (!valid) {
      await recordPublicPasswordFailure(env, db, id, ipHash);
      return json({ error: "该分享需要访问密码。", passwordRequired: true }, 401);
    }
    return null;
  };

  const kvIsExplicitPolicy = Boolean(kvEntry && (isExplicitCitationDisclosure(kvEntry.citations) || kvEntry.allowCopy));

  if (kvEntry && !kvIsExplicitPolicy) {
    if (kvEntry.grantId !== grant) throw unavailable();
    if (kvEntry.expiresAt && Date.parse(kvEntry.expiresAt) <= Date.now()) {
      throw new HttpError(404, "分享链接已过期。");
    }
    if (kvEntry.passwordHash) {
      const denied = await verifyPasswordGuarded(kvEntry.passwordHash);
      if (denied) return denied;
    }
    effectiveRevision = kvEntry.pinnedRevision ?? kvEntry.revision;
    hideNotes = kvEntry.hideNotes;
    citations = "legacy";
    allowCopy = false;
    passwordProtected = Boolean(kvEntry.passwordHash);
    pinnedRevision = kvEntry.pinnedRevision;
    kvR2Key = kvEntry.contentSha ? kvEntry.contentKey ?? blobR2Key(kvEntry.contentSha) : null;
    kvR2Encoding = kvEntry.encoding ?? "gzip";
  } else {
    db = database(env);
    const metaRow = await queryAuthoritativePublicLink(db, id, grant);
    if (!metaRow) throw unavailable();
    if (metaRow.expiresAt && Date.parse(metaRow.expiresAt) <= Date.now()) {
      throw new HttpError(404, "分享链接已过期。");
    }
    if (metaRow.passwordHash) {
      const denied = await verifyPasswordGuarded(metaRow.passwordHash);
      if (denied) return denied;
    }
    effectiveRevision = metaRow.pinnedRevision ?? metaRow.revision;
    hideNotes = Boolean(metaRow.hideNotes);
    citations = parseStoredCitationDisclosure(metaRow.citations);
    allowCopy = Boolean(metaRow.allowCopy);
    passwordProtected = Boolean(metaRow.passwordHash);
    pinnedRevision = metaRow.pinnedRevision;
    // Never silently fall back to the live unpublished draft when a pinned revision was explicitly requested.
    if (metaRow.pinnedRevision !== null) {
      if (!metaRow.pinnedDocument) throw unavailable();
      storedDoc = metaRow.pinnedDocument;
    } else {
      storedDoc = metaRow.document;
    }
  }

  // Include disclosure policy, copy permission, note redaction, and grant prefix in ETag & Edge Cache key
  // so changing any control or rotating the grant never serves stale cached/304 responses.
  const grantTag = grant.slice(0, 8);
  const viewTag = hideNotes ? "hn" : "all";
  const disclosureTag = citations === "legacy" && !allowCopy
    ? ""
    : `-c_${citations}-${allowCopy ? "cp1" : "cp0"}`;
  const etag = `"${effectiveRevision}-${viewTag}-${grantTag}${disclosureTag}"`;
  const responseHeaders = securityHeaders({ ETag: etag, "Cache-Control": "no-store" });
  if (ifNoneMatch === etag) return new Response(null, { status: 304, headers: responseHeaders });

  // Edge cache for non-password-protected public maps keyed by revision + full disclosure identity + grant.
  const cache = !passwordProtected ? edgeCache() : null;
  const cacheKeyUrl = `https://edge-cache.loomind.internal/public-map/${id}/rev-${effectiveRevision}-${viewTag}-${grantTag}${disclosureTag}`;
  if (cache) {
    const cacheKey = new Request(cacheKeyUrl);
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) {
      const headers = new Headers(responseHeaders);
      headers.set("Content-Type", "application/json");
      return new Response(hit.body, { status: 200, headers });
    }
  }

  let rawDoc: MindmapDocument;
  if (kvR2Key && env.CONTENT_BUCKET) {
    const obj = await env.CONTENT_BUCKET.get(kvR2Key);
    if (obj) {
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const decoded = kvR2Encoding === "gzip" ? await gunzipBytes(bytes) : bytes;
      const parsed = JSON.parse(decoder.decode(decoded)) as MindmapDocument;
      const hasExternalizedAssets = Boolean(
        parsed.assets &&
        typeof parsed.assets === "object" &&
        Object.values(parsed.assets).some(
          (asset) => typeof asset?.dataBase64 === "string" && asset.dataBase64.startsWith("asset-blob:"),
        ),
      );
      if (hasExternalizedAssets) {
        db = db ?? database(env);
        rawDoc = await hydrateExternalizedAssets(env, db, parsed);
      } else {
        rawDoc = parsed;
      }
    } else {
      db = db ?? database(env);
      const fallback = await db.prepare(
        pinnedRevision
          ? "SELECT document FROM mindmap_revisions WHERE mindmap_id = ? AND revision = ?"
          : "SELECT document FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL",
      ).bind(id, pinnedRevision ?? grant).first<{ document: string }>();
      if (!fallback?.document) throw unavailable();
      rawDoc = await unpackDocument(env, db, id, fallback.document);
    }
  } else {
    db = db ?? database(env);
    if (!storedDoc) {
      const fallback = await db.prepare(
        pinnedRevision
          ? "SELECT document FROM mindmap_revisions WHERE mindmap_id = ? AND revision = ?"
          : "SELECT document FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL",
      ).bind(id, pinnedRevision ?? grant).first<{ document: string }>();
      storedDoc = fallback?.document;
    }
    if (!storedDoc) throw unavailable();
    rawDoc = await unpackDocument(env, db, id, storedDoc);
  }

  const doc = publicDocument(rawDoc, { hideNotes, citations });
  const includePublicMeta = citations !== "legacy" || allowCopy;
  const payload = JSON.stringify(
    includePublicMeta
      ? {
          revision: effectiveRevision,
          document: doc,
          publicMeta: {
            citations,
            hideNotes,
            allowCopy,
            pinnedRevision,
          },
        }
      : {
          revision: effectiveRevision,
          document: doc,
        },
  );
  if (cache) {
    const cacheKey = new Request(cacheKeyUrl);
    const cacheWrite = cache.put(
      cacheKey,
      new Response(payload, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=31536000, immutable",
        },
      }),
    ).catch(() => undefined);
    if (ctx) ctx.waitUntil(cacheWrite);
    else await cacheWrite;
  }

  const headers = new Headers(responseHeaders);
  headers.set("Content-Type", "application/json");
  return new Response(payload, { status: 200, headers });
}

/**
 * Controlled "Copy as my task" (`POST /api/public-maps/:id/copy`).
 * Requires a signed-in user, valid public grant (and share password when configured),
 * and authoritative D1 check that `public_allow_copy = 1`.
 * Only the server-projected public view is copied, with fresh IDs and revalidated bindings.
 */
export async function copyPublicMap(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
  id: string,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  if (!subject) throw new HttpError(401, "请先登录后再复制到我的工作区。");
  requireOrigin(request, env);
  const grant = await verifyPublicBearerToken(request, env, id);

  const db = database(env);
  const metaRow = await queryAuthoritativePublicLink(db, id, grant);
  if (!metaRow) throw unavailable();
  if (metaRow.expiresAt && Date.parse(metaRow.expiresAt) <= Date.now()) {
    throw new HttpError(404, "分享链接已过期。");
  }
  if (!metaRow.allowCopy) {
    throw new HttpError(403, "所有者未允许复制此公开简报。");
  }
  if (metaRow.passwordHash) {
    const supplied = request.headers.get("X-Loomind-Share-Password") ?? "";
    if (!supplied) {
      return json({ error: "该分享需要访问密码。", passwordRequired: true }, 401);
    }
    const ipHash = await ipBucketHash(request);
    const rate = await checkPublicPasswordRateLimit(env, db, id, ipHash);
    if (rate.blocked) {
      const retryAfterSec = rate.retryAfterSec ?? 30;
      return json(
        { error: "密码尝试次数过多，请稍后再试。", passwordRequired: true, retryAfterSec },
        429,
        [],
        { "Retry-After": String(retryAfterSec) },
      );
    }
    const valid = await verifySharePassword(supplied, metaRow.passwordHash);
    if (!valid) {
      await recordPublicPasswordFailure(env, db, id, ipHash);
      return json({ error: "该分享需要访问密码。", passwordRequired: true }, 401);
    }
  }

  let storedDoc: string;
  if (metaRow.pinnedRevision !== null) {
    if (!metaRow.pinnedDocument) throw unavailable();
    storedDoc = metaRow.pinnedDocument;
  } else {
    storedDoc = metaRow.document;
  }

  const rawDoc = await unpackDocument(env, db, id, storedDoc);
  const citations = parseStoredCitationDisclosure(metaRow.citations);
  const hideNotes = Boolean(metaRow.hideNotes);
  const projected = publicDocument(rawDoc, { hideNotes, citations });
  const copiedDoc = remapCopiedPublicDocument(projected);

  let requestedTitle = "";
  if (request.headers.get("content-type")?.includes("application/json")) {
    const body = await readJson(request, 2048, "请求过大。").catch(() => null);
    if (body && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).title === "string") {
      requestedTitle = ((body as Record<string, unknown>).title as string).trim().slice(0, 120);
    }
  }
  const baseTitle = mapTitle(copiedDoc) || richTextToPlainText(copiedDoc.sheets[0]?.rootTopic.title) || "Untitled";
  const copyTitle = requestedTitle || `${baseTitle} (Copy)`.slice(0, 120);

  const packed = await packDocument(env, JSON.stringify(copiedDoc), copyTitle, copiedDoc);
  const newId = crypto.randomUUID();
  const saveToken = crypto.randomUUID();
  const normalizedEmail = email?.trim().toLowerCase() ?? null;

  const writeCopy = (withEmailCol: boolean) => db.batch([
    db.prepare(`
      INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token, workspace_id, content_bytes)
      VALUES (?, ?, ?, 1, ?, ?, ?, NULL, ?)
    `).bind(newId, subject, packed.indexTitle, packed.stored, saveToken, saveToken, packed.bytes),
    ...writeDocumentStorage(db, newId, saveToken, 1, packed),
    withEmailCol
      ? db.prepare(`
          INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email)
          VALUES (?, 1, ?, ?, ?, ?)
        `).bind(newId, packed.indexTitle, packed.stored, subject, normalizedEmail)
      : db.prepare(`
          INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
          VALUES (?, 1, ?, ?, ?)
        `).bind(newId, packed.indexTitle, packed.stored, subject),
  ]);

  try {
    await writeCopy(true);
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    await writeCopy(false);
  }

  await Promise.all([
    syncKnowledgeIndex(db, newId, copiedDoc, { revision: 1, saveToken }).catch(() => console.warn(JSON.stringify({ event: "knowledge_index_pending" }))),
    recordActivity(db, {
      workspaceId: null,
      mindmapId: newId,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: "map_copied",
      targetName: packed.indexTitle,
      detail: { copiedFromPublic: true, citationDisclosure: citations },
    }),
  ]);

  return json({ id: newId, title: packed.indexTitle, revision: 1 }, 201);
}
