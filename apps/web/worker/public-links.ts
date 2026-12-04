import { collectAllTopics, type MindmapDocument } from "@mindmap/core/model";
import { errors, jwtVerify, SignJWT } from "jose";
import { MAP_ID } from "../src/drafts/shared.js";
import { unpackDocument } from "./document-storage.js";
import { HttpError, json, requireOrigin, signingKey } from "./http.js";
import { database } from "./permissions.js";
import { knownRevision } from "./snapshot-response.js";

const audience = "loomind:public-view:v1";
const unavailable = () => new HttpError(404, "分享链接未启用或已撤销。");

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
  const operation = request.method === "GET"
    ? db.prepare("SELECT public_view_grant AS grantId FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL").bind(id, subject)
    : request.method === "PUT"
      ? db.prepare("UPDATE mindmaps SET public_view_grant = COALESCE(public_view_grant, ?) WHERE id = ? AND owner = ? AND deleted_at IS NULL RETURNING public_view_grant AS grantId").bind(crypto.randomUUID(), id, subject)
      : db.prepare("UPDATE mindmaps SET public_view_grant = NULL WHERE id = ? AND owner = ? AND deleted_at IS NULL RETURNING public_view_grant AS grantId").bind(id, subject);
  const row = await operation.first<{ grantId: string | null }>();
  if (!row) throw new HttpError(404, "导图不存在或无权分享。");
  const token = row.grantId ? await new SignJWT({}).setProtectedHeader({ alg: "HS256" })
    .setIssuer(env.AUTH_ORIGIN).setAudience(audience).setSubject(id).setJti(row.grantId).sign(signingKey(env)) : null;
  return json({ token });
}

function publicDocument(doc: MindmapDocument): MindmapDocument {
  const referenced = new Set<string>();
  for (const sheet of doc.sheets) for (const topic of collectAllTopics(sheet).values()) {
    if (topic.image) referenced.add(topic.image.resourceId);
  }
  return { ...doc, deletedIds: [], assets: Object.fromEntries(Object.entries(doc.assets).filter(([id]) => referenced.has(id))) };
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

  // Check grant and revision first so revoked links fail immediately and edge cache hits skip blob reads.
  const cache = edgeCache();
  if (cache) {
    const head = await db.prepare("SELECT revision FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL")
      .bind(id, grant).first<{ revision: number }>();
    if (!head) throw unavailable();
    const responseHeaders = { ETag: `"${head.revision}"`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    if (head.revision === known) return new Response(null, { status: 304, headers: responseHeaders });

    const cacheKey = new Request(`https://edge-cache.loomind.internal/public-map/${id}/rev-${head.revision}`);
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) {
      const headers = new Headers(responseHeaders);
      headers.set("Content-Type", "application/json");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Frame-Options", "DENY");
      return new Response(hit.body, { status: 200, headers });
    }
  }

  const row = await db.prepare(`SELECT revision, CASE WHEN revision = ? THEN '' ELSE document END AS document
    FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL`).bind(known, id, grant).first<{ revision: number; document: string }>();
  if (!row) throw unavailable();
  const responseHeaders = { ETag: `"${row.revision}"`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (row.revision === known) return new Response(null, { status: 304, headers: responseHeaders });

  const doc = publicDocument(await unpackDocument(db, id, row.document));
  const payload = JSON.stringify({ revision: row.revision, document: doc });
  if (cache) {
    const cacheKey = new Request(`https://edge-cache.loomind.internal/public-map/${id}/rev-${row.revision}`);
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
