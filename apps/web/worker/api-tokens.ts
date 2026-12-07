import { MAP_ID } from "../src/drafts/shared.js";
import { getRawDatabase } from "./db-session.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database } from "./permissions.js";

const TOKEN_PREFIX = "lm_pat_";
const MAX_TOKENS_PER_USER = 20;
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
const encoder = new TextEncoder();

export interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AuthenticatedToken {
  id: string;
  subject: string;
  email: string;
  scope: string;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function generateRawToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  const b64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${TOKEN_PREFIX}${b64url}`;
}

export async function authenticateApiToken(
  request: Request,
  env: Env,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<AuthenticatedToken | null> {
  const auth = request.headers.get("Authorization") ?? "";
  if (!auth.startsWith(`Bearer ${TOKEN_PREFIX}`)) return null;
  const raw = auth.slice(7).trim();
  if (raw.length < 24 || raw.length > 256) return null;

  const hash = await sha256Hex(raw);
  const db = database(env);
  const row = await db.prepare(`
    SELECT id, user_sub AS subject, user_email AS email, scope, last_used_at AS lastUsedAt
    FROM api_tokens
    WHERE token_hash = ? AND revoked_at IS NULL
  `).bind(hash).first<AuthenticatedToken & { lastUsedAt: string | null }>();
  if (!row) return null;

  // Throttle `last_used_at` updates to at most once every 5 minutes so read-only Agent/MCP requests
  // do not serialize behind D1 Primary writes. Use the raw D1 binding for background `waitUntil`
  // updates so they never outlive or race with the request-scoped Read Replication session.
  const lastUsedMs = row.lastUsedAt ? Date.parse(row.lastUsedAt) : Number.NaN;
  if (!Number.isFinite(lastUsedMs) || Date.now() - lastUsedMs >= LAST_USED_THROTTLE_MS) {
    const touchDb = ctx ? (getRawDatabase(env) ?? db) : db;
    const touch = touchDb.prepare("UPDATE api_tokens SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .bind(row.id)
      .run()
      .catch(() => {});
    if (ctx) ctx.waitUntil(touch);
    else await touch;
  }
  return { id: row.id, subject: row.subject, email: row.email, scope: row.scope };
}

export async function handleApiTokens(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
  id?: string,
) {
  if (!subject) throw new HttpError(401, "请先登录后管理 API 密钥。");
  const allowed = id ? "DELETE" : "GET, POST";
  if (!allowed.split(", ").includes(request.method)) {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: allowed });
  }
  if (request.method !== "GET") requireOrigin(request, env);
  const db = database(env);

  if (request.method === "GET") {
    const { results } = await db.prepare(`
      SELECT id, name, prefix, scope, created_at AS createdAt, last_used_at AS lastUsedAt
      FROM api_tokens
      WHERE user_sub = ? AND revoked_at IS NULL
      ORDER BY created_at DESC
      LIMIT 50
    `).bind(subject).all<ApiTokenSummary>();
    return json(results);
  }

  if (request.method === "DELETE") {
    if (!id || !MAP_ID.test(id)) throw new HttpError(400, "密钥 ID 无效。");
    const res = await db.prepare(`
      UPDATE api_tokens
      SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_sub = ? AND revoked_at IS NULL
    `).bind(id, subject).run();
    if (!res.meta.changes) throw new HttpError(404, "未找到该 API 密钥或已撤销。");
    return json({ revoked: true, id });
  }

  // POST: create new personal API token
  const body = await readJson(request, 4096, "请求体过大。");
  const rawName = body && typeof body === "object" && typeof (body as { name?: unknown }).name === "string"
    ? (body as { name: string }).name.trim().slice(0, 64)
    : "";
  if (!rawName) throw new HttpError(400, "请输入 API 密钥名称（1–64 字符）。");
  const rawScope = body && typeof body === "object" && typeof (body as { scope?: unknown }).scope === "string"
    ? (body as { scope: string }).scope.trim()
    : "maps:write";
  const scope = rawScope === "maps:read" ? "maps:read" : "maps:write";

  const tokenId = crypto.randomUUID();
  const rawToken = generateRawToken();
  const hash = await sha256Hex(rawToken);
  const prefix = rawToken.slice(0, 14);
  const nowIso = new Date().toISOString();

  // Atomically enforce the 20-token cap inside SQL so concurrent POSTs cannot bypass the limit.
  const inserted = await db.prepare(`
    INSERT INTO api_tokens (id, user_sub, user_email, name, token_hash, prefix, scope, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM api_tokens WHERE user_sub = ? AND revoked_at IS NULL) < ?
  `).bind(tokenId, subject, email ?? "", rawName, hash, prefix, scope, nowIso, subject, MAX_TOKENS_PER_USER).run();

  if (!inserted.meta.changes) {
    throw new HttpError(400, `最多同时保留 ${MAX_TOKENS_PER_USER} 个有效 API 密钥，请先撤销旧密钥。`);
  }

  return json({
    id: tokenId,
    name: rawName,
    prefix,
    scope,
    createdAt: nowIso,
    token: rawToken,
  }, 201);
}
