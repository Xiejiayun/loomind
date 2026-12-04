import { decodeBase64Utf8, isSafeSvgContent } from "@mindmap/core/model";
import { jwtVerify } from "jose";
import { MAP_ID, OWNER_HEADER } from "../src/drafts/shared.js";
import { HttpError, json, readJson, requireOrigin, signingKey } from "./http.js";
import { canViewMindmap, database, mindmapPermission } from "./permissions.js";

const ALLOWED_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]);
const MAX_MEDIA_B64_CHARS = 6 * 1024 * 1024;
const CHUNK_CHARS = 256 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;
const PUBLIC_AUDIENCE = "loomind:public-view:v1";

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function computeSha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hasPublicMediaGrant(request: Request, env: Env, db: D1Database, mapId: string): Promise<boolean> {
  const auth = request.headers.get("Authorization") ?? "";
  const urlToken = new URL(request.url).searchParams.get("token");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : (urlToken ?? "").trim();
  if (!token || token.length > 1024) return false;
  try {
    const { payload } = await jwtVerify(token, signingKey(env), {
      algorithms: ["HS256"],
      audience: PUBLIC_AUDIENCE,
      issuer: env.AUTH_ORIGIN,
      subject: mapId,
      requiredClaims: ["jti"],
    });
    if (!payload.jti || !MAP_ID.test(payload.jti)) return false;
    const row = await db.prepare("SELECT 1 FROM mindmaps WHERE id = ? AND public_view_grant = ? AND deleted_at IS NULL")
      .bind(mapId, payload.jti).first();
    return row !== null;
  } catch {
    return false;
  }
}

export async function handleMedia(
  request: Request,
  env: Env,
  subject: string | undefined,
  mapId: string,
  sha256Param?: string,
) {
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");
  const db = database(env);

  if (request.method === "POST" && !sha256Param) {
    if (!subject) throw new HttpError(401, "请先登录后上传媒体。");
    if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
    requireOrigin(request, env);

    const permit = await mindmapPermission(db, subject, mapId);
    if (!permit || (permit.access !== "owner" && permit.access !== "editor")) {
      throw new HttpError(403, "没有向该导图上传媒体的权限。");
    }

    const input = await readJson(request, MAX_MEDIA_B64_CHARS + 16_384, "图片超过单张媒体上传上限。");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "媒体请求格式无效。");
    const rec = input as Record<string, unknown>;
    const mimeType = typeof rec.mimeType === "string" ? rec.mimeType : "";
    const dataBase64 = typeof rec.dataBase64 === "string" ? rec.dataBase64.trim() : "";
    const width = Number(rec.width);
    const height = Number(rec.height);

    if (!ALLOWED_MIMES.has(mimeType)) throw new HttpError(400, "不支持的图片格式。");
    if (!dataBase64 || dataBase64.length > MAX_MEDIA_B64_CHARS || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      throw new HttpError(400, "图片 Base64 数据无效。");
    }
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      throw new HttpError(400, "图片尺寸无效。");
    }
    if (mimeType === "image/svg+xml") {
      const decoded = decodeBase64Utf8(dataBase64);
      if (decoded === null || !isSafeSvgContent(decoded)) {
        throw new HttpError(422, "SVG 图片包含不允许的活动内容或外部引用。");
      }
    }

    const bytes = base64ToBytes(dataBase64);
    const sha256 = await computeSha256(bytes);
    const ownerSub = permit.owner;

    const existing = await db.prepare("SELECT byte_size AS byteSize FROM mindmap_media_blobs WHERE owner_sub = ? AND sha256 = ?")
      .bind(ownerSub, sha256).first<{ byteSize: number }>();

    if (!existing) {
      if (env.MEDIA_BUCKET) {
        await env.MEDIA_BUCKET.put(`media/${ownerSub}/${sha256}`, bytes, {
          httpMetadata: { contentType: mimeType, cacheControl: "private, max-age=31536000, immutable" },
        });
        await db.prepare(`
          INSERT OR IGNORE INTO mindmap_media_blobs (sha256, owner_sub, mime_type, width, height, byte_size, chunk_count)
          VALUES (?, ?, ?, ?, ?, ?, 0)
        `).bind(sha256, ownerSub, mimeType, Math.round(width), Math.round(height), bytes.byteLength).run();
      } else {
        const chunks: string[] = [];
        for (let offset = 0; offset < dataBase64.length; offset += CHUNK_CHARS) {
          chunks.push(dataBase64.slice(offset, offset + CHUNK_CHARS));
        }
        await db.batch([
          db.prepare(`
            INSERT OR IGNORE INTO mindmap_media_blobs (sha256, owner_sub, mime_type, width, height, byte_size, chunk_count)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).bind(sha256, ownerSub, mimeType, Math.round(width), Math.round(height), bytes.byteLength, chunks.length),
          ...chunks.map((chunk, idx) =>
            db.prepare("INSERT OR IGNORE INTO mindmap_media_chunks (owner_sub, sha256, chunk_index, data_b64) VALUES (?, ?, ?, ?)")
              .bind(ownerSub, sha256, idx, chunk),
          ),
        ]);
      }
    }

    await db.prepare("INSERT OR IGNORE INTO mindmap_media_refs (mindmap_id, owner_sub, sha256) VALUES (?, ?, ?)")
      .bind(mapId, ownerSub, sha256).run();

    return json({
      sha256,
      url: `/api/mindmaps/${mapId}/media/${sha256}`,
      mimeType,
      width: Math.round(width),
      height: Math.round(height),
      byteSize: bytes.byteLength,
      deduplicated: Boolean(existing),
    }, existing ? 200 : 201);
  }

  if (request.method === "GET" && sha256Param) {
    if (!SHA256_RE.test(sha256Param)) throw new HttpError(400, "媒体校验和无效。");

    let allowed = false;
    if (subject) {
      allowed = await canViewMindmap(db, subject, mapId);
    }
    if (!allowed) {
      allowed = await hasPublicMediaGrant(request, env, db, mapId);
    }
    if (!allowed) throw new HttpError(404, "媒体不存在或无权访问。");

    const ref = await db.prepare(`
      SELECT r.owner_sub AS ownerSub, b.mime_type AS mimeType, b.chunk_count AS chunkCount
      FROM mindmap_media_refs r
      JOIN mindmap_media_blobs b ON b.owner_sub = r.owner_sub AND b.sha256 = r.sha256
      WHERE r.mindmap_id = ? AND r.sha256 = ?
    `).bind(mapId, sha256Param).first<{ ownerSub: string; mimeType: string; chunkCount: number }>();
    if (!ref) throw new HttpError(404, "媒体不存在。");

    const headers = {
      "Content-Type": ref.mimeType,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };

    if (ref.chunkCount === 0 && env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get(`media/${ref.ownerSub}/${sha256Param}`);
      if (!obj) throw new HttpError(404, "媒体对象丢失。");
      return new Response(obj.body, { status: 200, headers });
    }

    const { results } = await db.prepare(`
      SELECT data_b64 AS dataB64
      FROM mindmap_media_chunks
      WHERE owner_sub = ? AND sha256 = ?
      ORDER BY chunk_index ASC
    `).bind(ref.ownerSub, sha256Param).all<{ dataB64: string }>();
    if (!results.length) throw new HttpError(404, "媒体分片不完整。");

    const bytes = base64ToBytes(results.map((r) => r.dataB64).join(""));
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    return new Response(body, { status: 200, headers });
  }

  return json({ error: "请求方法不支持。" }, 405, [], { Allow: sha256Param ? "GET" : "POST" });
}
