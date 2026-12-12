import type { MindmapDocument, MindmapSheet } from "@mindmap/core/model";
import type { GroundedText, PitchDeckV2, SlideBlock } from "@mindmap/core";
import { errors, jwtVerify, SignJWT } from "jose";
import { MAP_ID } from "../src/drafts/shared.js";
import { blobR2Key, gunzipBytes, parseBlobPointer } from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { unpackDocument } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin, securityHeaders, signingKey } from "./http.js";
import { database } from "./permissions.js";

const audience = "loomind:public-view:v1";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PBKDF2_ITERATIONS = 100_000;
const MIN_SHARE_PASSWORD_LEN = 6;
const PUBLIC_PW_FAIL_IP_LIMIT = 5;
const PUBLIC_PW_FAIL_MAP_LIMIT = 20;
const unavailable = () => new HttpError(404, "分享链接未启用或已撤销。");

interface PublicLinkKvEntry {
  grantId: string;
  revision: number;
  expiresAt: string | null;
  passwordHash: string | null;
  hideNotes: boolean;
  pinnedRevision: number | null;
  contentSha: string | null;
  encoding?: "raw" | "gzip";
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

export async function syncPublicLinkKv(
  env: Env,
  db: DbClient,
  id: string,
  options: { strict?: boolean } = {},
): Promise<void> {
  if (!env.PUBLIC_LINKS_KV) return;
  const row = await db.prepare(`
    SELECT m.revision, m.document, m.public_view_grant AS grantId, m.public_expires_at AS expiresAt,
      m.public_password_hash AS passwordHash, m.public_hide_notes AS hideNotes,
      m.public_pinned_revision AS pinnedRevision,
      r.document AS pinnedDocument
    FROM mindmaps m
    LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = m.public_pinned_revision
    WHERE m.id = ? AND m.deleted_at IS NULL AND m.public_view_grant IS NOT NULL
  `).bind(id).first<{
    revision: number;
    document: string;
    grantId: string;
    expiresAt: string | null;
    passwordHash: string | null;
    hideNotes: number;
    pinnedRevision: number | null;
    pinnedDocument: string | null;
  }>();
  if (!row) {
    await invalidatePublicLinkKv(env, id, options);
    return;
  }
  const activeDoc = row.pinnedRevision ? row.pinnedDocument : row.document;
  const contentSha = activeDoc ? parseBlobPointer(activeDoc) : null;
  let encoding: "raw" | "gzip" | undefined;
  if (contentSha) {
    const blobMeta = await db.prepare("SELECT encoding, storage_backend AS storageBackend FROM content_blobs WHERE sha256 = ?")
      .bind(contentSha).first<{ encoding: "raw" | "gzip"; storageBackend: "d1" | "r2" }>();
    if (blobMeta?.storageBackend === "r2") {
      encoding = blobMeta.encoding;
    }
  }
  const entry: PublicLinkKvEntry = {
    grantId: row.grantId,
    revision: row.revision,
    expiresAt: row.expiresAt,
    passwordHash: row.passwordHash,
    hideNotes: Boolean(row.hideNotes),
    pinnedRevision: row.pinnedRevision,
    contentSha: encoding ? contentSha : null,
    ...(encoding ? { encoding } : {}),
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

export async function managePublicLink(request: Request, env: Env, subject: string | undefined, id: string) {
  if (!subject) throw new HttpError(401, "请先登录后管理分享。");
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");
  if (!["GET", "PUT", "DELETE"].includes(request.method)) return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, PUT, DELETE" });
  if (request.method !== "GET") requireOrigin(request, env);
  const db = database(env);

  let row: {
    grantId: string | null;
    expiresAt: string | null;
    hasPassword: number;
    hideNotes: number;
    pinnedRevision: number | null;
  } | null;

  if (request.method === "GET") {
    row = await db.prepare(`
      SELECT public_view_grant AS grantId, public_expires_at AS expiresAt,
        CASE WHEN public_password_hash IS NOT NULL THEN 1 ELSE 0 END AS hasPassword,
        public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
      FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL
    `).bind(id, subject).first();
  } else if (request.method === "DELETE") {
    row = await db.prepare(`
      UPDATE mindmaps
      SET public_view_grant = NULL, public_expires_at = NULL, public_password_hash = NULL,
        public_hide_notes = 0, public_pinned_revision = NULL
      WHERE id = ? AND owner = ? AND deleted_at IS NULL
      RETURNING public_view_grant AS grantId, public_expires_at AS expiresAt, 0 AS hasPassword,
        public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
    `).bind(id, subject).first();
  } else {
    // PUT: enable link and optionally configure expiry, password, hideNotes, or pinnedRevision
    let body: Record<string, unknown> | null = null;
    if (request.headers.get("content-type")?.includes("application/json")) {
      const parsed = await readJson(request, 8192, "分享设置过大。").catch(() => null);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    }
    const existing = await db.prepare(`
      SELECT public_expires_at AS expiresAt, public_password_hash AS passwordHash,
        public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
      FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL
    `).bind(id, subject).first<{
      expiresAt: string | null;
      passwordHash: string | null;
      hideNotes: number;
      pinnedRevision: number | null;
    }>();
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

    row = await db.prepare(`
      UPDATE mindmaps
      SET public_view_grant = COALESCE(public_view_grant, ?),
        public_expires_at = ?, public_password_hash = ?, public_hide_notes = ?, public_pinned_revision = ?
      WHERE id = ? AND owner = ? AND deleted_at IS NULL
      RETURNING public_view_grant AS grantId, public_expires_at AS expiresAt,
        CASE WHEN public_password_hash IS NOT NULL THEN 1 ELSE 0 END AS hasPassword,
        public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
    `).bind(crypto.randomUUID(), expiresAt, passwordHash, hideNotes, pinnedRevision, id, subject).first();
  }

  if (!row) throw new HttpError(404, "导图不存在或无权分享。");
  if (request.method === "DELETE") {
    await invalidatePublicLinkKv(env, id, { strict: true });
  } else if (request.method === "PUT") {
    await syncPublicLinkKv(env, db, id, { strict: true });
  }
  const token = row.grantId ? await new SignJWT({}).setProtectedHeader({ alg: "HS256" })
    .setIssuer(env.AUTH_ORIGIN).setAudience(audience).setSubject(id).setJti(row.grantId).sign(signingKey(env)) : null;

  const hasCustomControls = Boolean(row.expiresAt || row.hasPassword || row.hideNotes || row.pinnedRevision !== null);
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
          },
        }
      : { token },
  );
}

function sanitizeGroundedForPublic(gt: GroundedText, hideNotes: boolean): GroundedText {
  const sourceRefs = gt.sourceRefs.map((ref) => ({ ...ref }));
  if (!hideNotes) {
    return { ...gt, sourceRefs };
  }
  const { placeholderPrompt: _p, groundingWarning: _w, ...rest } = gt;
  return { ...rest, sourceRefs };
}

function sanitizeSlideBlockForPublic(
  block: SlideBlock,
  hideNotes: boolean,
  referencedAssets: Set<string>,
): SlideBlock | null {
  switch (block.kind) {
    case "callout":
      if (hideNotes && block.tone === "gap") return null;
      return { ...block, content: sanitizeGroundedForPublic(block.content, hideNotes) };
    case "cards":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          body: sanitizeGroundedForPublic(item.body, hideNotes),
          ...(item.metric ? { metric: { ...item.metric } } : {}),
        })),
      };
    case "table":
      return {
        ...block,
        columns: [...block.columns],
        rows: block.rows.map((row) => ({
          ...row,
          cells: row.cells.map((cell) => sanitizeGroundedForPublic(cell, hideNotes)),
        })),
      };
    case "timeline":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          detail: sanitizeGroundedForPublic(item.detail, hideNotes),
        })),
      };
    case "bullets":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          ...(item.detail ? { detail: sanitizeGroundedForPublic(item.detail, hideNotes) } : {}),
        })),
      };
    case "subtree-diagram":
      return {
        ...block,
        ...(block.highlightTopicIds ? { highlightTopicIds: [...block.highlightTopicIds] } : {}),
        ...(block.caption ? { caption: sanitizeGroundedForPublic(block.caption, hideNotes) } : {}),
      };
    case "quote":
      return {
        ...block,
        ...(block.implication ? { implication: sanitizeGroundedForPublic(block.implication, hideNotes) } : {}),
      };
    case "visual-media":
      if (block.mediaKind === "image" && block.resourceId) {
        referencedAssets.add(block.resourceId);
      }
      return {
        ...block,
        ...(block.categories ? { categories: [...block.categories] } : {}),
        ...(block.series ? { series: block.series.map((s) => ({ name: s.name, values: [...s.values] })) } : {}),
        ...(block.caption ? { caption: sanitizeGroundedForPublic(block.caption, hideNotes) } : {}),
      };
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
          rationale: sanitizeGroundedForPublic(item.rationale, hideNotes),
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
  referencedAssets: Set<string>,
): PitchDeckV2 | undefined {
  const visibleSlides = deck.slides.filter((slide) => !slide.hidden);
  if (visibleSlides.length === 0) return undefined;

  const slides = visibleSlides.map((slide) => {
    const { sourceCitations, ...slideContent } = slide;
    const blocks: SlideBlock[] = [];
    for (const blk of slide.blocks) {
      const sanitized = sanitizeSlideBlockForPublic(blk, hideNotes, referencedAssets);
      if (sanitized) blocks.push(sanitized);
    }
    const footerTakeaway = slide.footerTakeaway
      ? sanitizeGroundedForPublic(slide.footerTakeaway, hideNotes)
      : undefined;
    const speakerNotes = hideNotes
      ? { talkingPoints: [], caveatsAndSources: [] }
      : {
          ...slide.speakerNotes,
          talkingPoints: [...slide.speakerNotes.talkingPoints],
          caveatsAndSources: [...slide.speakerNotes.caveatsAndSources],
        };
    return {
      ...slideContent,
      blocks,
      ...(footerTakeaway ? { footerTakeaway } : {}),
      speakerNotes,
      ...(!hideNotes && sourceCitations ? { sourceCitations: sourceCitations.map((citation) => ({ ...citation })) } : {}),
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
            suggestedAnswer: sanitizeGroundedForPublic(item.suggestedAnswer, false),
            relatedSlideIds: item.relatedSlideIds.filter((sid) => visibleIds.has(sid)),
          })),
        }
      : {}),
  };
}

export function publicDocument(doc: MindmapDocument, hideNotes = false): MindmapDocument {
  const referenced = new Set<string>();
  const stripTopic = (topic: MindmapDocument["sheets"][number]["rootTopic"]): MindmapDocument["sheets"][number]["rootTopic"] => {
    if (topic.image) referenced.add(topic.image.resourceId);
    const nextChildren = topic.children.map(stripTopic);
    if (!hideNotes) return { ...topic, children: nextChildren };
    const { note: _removed, ...rest } = topic;
    return { ...rest, children: nextChildren };
  };
  const sheets = doc.sheets.map((sheet) => {
    const { pitchPlan, pitchDeck, ...restSheet } = sheet;
    const sanitizedDeck = pitchDeck ? sanitizePitchDeckForPublic(pitchDeck, hideNotes, referenced) : undefined;
    return {
      ...restSheet,
      rootTopic: stripTopic(sheet.rootTopic),
      floatingTopics: sheet.floatingTopics.map(stripTopic),
      summaries: sheet.summaries.map((s) => ({ ...s, topic: stripTopic(s.topic) })),
      ...(pitchPlan ? { pitchPlan: sanitizePitchPlanForPublic(pitchPlan, hideNotes) } : {}),
      ...(sanitizedDeck ? { pitchDeck: sanitizedDeck } : {}),
    };
  });
  return { ...doc, sheets, deletedIds: [], assets: Object.fromEntries(Object.entries(doc.assets).filter(([id]) => referenced.has(id))) };
}

export async function readPublicMap(request: Request, env: Env, id: string, ctx?: ExecutionContext) {
  if (request.method !== "GET") return json({ error: "该分享仅供查看。" }, 405, [], { Allow: "GET" });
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
  const ifNoneMatch = request.headers.get("If-None-Match")?.trim() ?? "";

  // Fast edge path: when PUBLIC_LINKS_KV is bound, validate grant/expiry/password at the edge
  // without hitting D1, and serve directly from Edge Cache or R2 when the compressed blob lives in R2.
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
  let passwordProtected: boolean;
  let pinnedRevision: number | null;
  let storedDoc: string | undefined;
  let kvR2Sha: string | null = null;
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

  if (kvEntry) {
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
    passwordProtected = Boolean(kvEntry.passwordHash);
    pinnedRevision = kvEntry.pinnedRevision;
    kvR2Sha = kvEntry.contentSha;
    kvR2Encoding = kvEntry.encoding ?? "gzip";
  } else {
    db = database(env);
    // Single D1 query fetches metadata + document (plus pinned revision if configured), eliminating 2nd round-trip.
    const metaRow = await db.prepare(`
      SELECT m.revision, m.document, m.public_expires_at AS expiresAt,
        m.public_password_hash AS passwordHash, m.public_hide_notes AS hideNotes,
        m.public_pinned_revision AS pinnedRevision,
        r.document AS pinnedDocument
      FROM mindmaps m
      LEFT JOIN mindmap_revisions r ON r.mindmap_id = m.id AND r.revision = m.public_pinned_revision
      WHERE m.id = ? AND m.public_view_grant = ? AND m.deleted_at IS NULL
    `).bind(id, grant).first<{
      revision: number;
      document: string;
      expiresAt: string | null;
      passwordHash: string | null;
      hideNotes: number;
      pinnedRevision: number | null;
      pinnedDocument: string | null;
    }>();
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

  // Include `hideNotes` and a grant prefix in ETag & Edge Cache key so toggling note redaction
  // or rotating the grant never serves stale cached/304 responses.
  const grantTag = grant.slice(0, 8);
  const viewTag = hideNotes ? "hn" : "all";
  const etag = `"${effectiveRevision}-${viewTag}-${grantTag}"`;
  const responseHeaders = securityHeaders({ ETag: etag, "Cache-Control": "no-store" });
  if (ifNoneMatch === etag) return new Response(null, { status: 304, headers: responseHeaders });

  // Edge cache for all non-password-protected public maps (`effectiveRevision`, `viewTag`, and `grantTag` are in the cache key).
  const cache = !passwordProtected ? edgeCache() : null;
  const cacheKeyUrl = `https://edge-cache.loomind.internal/public-map/${id}/rev-${effectiveRevision}-${viewTag}-${grantTag}`;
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
  if (kvR2Sha && env.CONTENT_BUCKET) {
    const obj = await env.CONTENT_BUCKET.get(blobR2Key(kvR2Sha));
    if (obj) {
      const bytes = new Uint8Array(await obj.arrayBuffer());
      const decoded = kvR2Encoding === "gzip" ? await gunzipBytes(bytes) : bytes;
      rawDoc = JSON.parse(decoder.decode(decoded)) as MindmapDocument;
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

  const doc = publicDocument(rawDoc, hideNotes);
  const payload = JSON.stringify({ revision: effectiveRevision, document: doc });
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
