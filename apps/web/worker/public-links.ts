import type { MindmapDocument } from "@mindmap/core/model";
import { errors, jwtVerify, SignJWT } from "jose";
import { MAP_ID } from "../src/drafts/shared.js";
import { unpackDocument } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin, signingKey } from "./http.js";
import { database } from "./permissions.js";
import { knownRevision } from "./snapshot-response.js";

const audience = "loomind:public-view:v1";
const encoder = new TextEncoder();
const unavailable = () => new HttpError(404, "分享链接未启用或已撤销。");

async function hashSharePassword(password: string, salt?: string): Promise<string> {
  const actualSalt = salt ?? crypto.randomUUID().replace(/-/g, "");
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${actualSalt}:${password}`));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${actualSalt}:${hex}`;
}

async function verifySharePassword(password: string, storedHash: string): Promise<boolean> {
  const [salt, expected] = storedHash.split(":");
  if (!salt || !expected) return false;
  const computed = await hashSharePassword(password, salt);
  return computed === `${salt}:${expected}`;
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
      if (body.password.length < 4 || body.password.length > 128) throw new HttpError(400, "访问密码需为 4–128 位字符。");
      passwordHash = await hashSharePassword(body.password);
    }

    let hideNotes = existing.hideNotes;
    if (typeof body?.hideNotes === "boolean") hideNotes = body.hideNotes ? 1 : 0;

    let pinnedRevision = existing.pinnedRevision;
    if (body && "pinnedRevision" in body) {
      if (body.pinnedRevision === null) pinnedRevision = null;
      else if (typeof body.pinnedRevision === "number" && Number.isInteger(body.pinnedRevision) && body.pinnedRevision > 0) {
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

function publicDocument(doc: MindmapDocument, hideNotes = false): MindmapDocument {
  const referenced = new Set<string>();
  const stripTopic = (topic: MindmapDocument["sheets"][number]["rootTopic"]): MindmapDocument["sheets"][number]["rootTopic"] => {
    if (topic.image) referenced.add(topic.image.resourceId);
    const nextChildren = topic.children.map(stripTopic);
    if (!hideNotes) return { ...topic, children: nextChildren };
    const { note: _removed, ...rest } = topic;
    return { ...rest, children: nextChildren };
  };
  const sheets = doc.sheets.map((sheet) => ({
    ...sheet,
    rootTopic: stripTopic(sheet.rootTopic),
    floatingTopics: sheet.floatingTopics.map(stripTopic),
    summaries: sheet.summaries.map((s) => ({ ...s, topic: stripTopic(s.topic) })),
  }));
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
  const db = database(env);
  const known = knownRevision(request);

  const metaRow = await db.prepare(`
    SELECT revision, public_expires_at AS expiresAt, public_password_hash AS passwordHash,
      public_hide_notes AS hideNotes, public_pinned_revision AS pinnedRevision
    FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL
  `).bind(id, grant).first<{
    revision: number;
    expiresAt: string | null;
    passwordHash: string | null;
    hideNotes: number;
    pinnedRevision: number | null;
  }>();
  if (!metaRow) throw unavailable();
  if (metaRow.expiresAt && Date.parse(metaRow.expiresAt) <= Date.now()) {
    throw new HttpError(404, "分享链接已过期。");
  }
  if (metaRow.passwordHash) {
    const supplied = request.headers.get("X-Loomind-Share-Password") ?? "";
    if (!supplied || !(await verifySharePassword(supplied, metaRow.passwordHash))) {
      return json({ error: "该分享需要访问密码。", passwordRequired: true }, 401);
    }
  }

  const effectiveRevision = metaRow.pinnedRevision ?? metaRow.revision;
  const responseHeaders = { ETag: `"${effectiveRevision}"`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (effectiveRevision === known) return new Response(null, { status: 304, headers: responseHeaders });

  // Edge cache only for un-protected, un-filtered current public maps
  const cache = !metaRow.passwordHash && !metaRow.hideNotes && !metaRow.pinnedRevision ? edgeCache() : null;
  if (cache) {
    const cacheKey = new Request(`https://edge-cache.loomind.internal/public-map/${id}/rev-${effectiveRevision}`);
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) {
      const headers = new Headers(responseHeaders);
      headers.set("Content-Type", "application/json");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      return new Response(hit.body, { status: 200, headers });
    }
  }

  let storedDoc: string | undefined;
  if (metaRow.pinnedRevision) {
    const revRow = await db.prepare("SELECT document FROM mindmap_revisions WHERE mindmap_id = ? AND revision = ?")
      .bind(id, metaRow.pinnedRevision).first<{ document: string }>();
    storedDoc = revRow?.document;
  }
  if (!storedDoc) {
    const liveRow = await db.prepare("SELECT document FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL")
      .bind(id, grant).first<{ document: string }>();
    storedDoc = liveRow?.document;
  }
  if (!storedDoc) throw unavailable();

  const doc = publicDocument(await unpackDocument(db, id, storedDoc), Boolean(metaRow.hideNotes));
  const payload = JSON.stringify({ revision: effectiveRevision, document: doc });
  if (cache) {
    const cacheKey = new Request(`https://edge-cache.loomind.internal/public-map/${id}/rev-${effectiveRevision}`);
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
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return new Response(payload, { status: 200, headers });
}
