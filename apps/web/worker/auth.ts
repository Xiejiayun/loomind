import { createRemoteJWKSet, errors, jwtVerify, SignJWT } from "jose";
import { LOGIN_ACTION, SESSION_TTL_SECONDS as sessionTtl, type AuthUser, type LoginChallenge, type Session } from "../src/auth/shared.js";
import { handleAi } from "./ai.js";
import { handleAiChat } from "./ai-chat.js";
import { handleDeleteAccount } from "./account.js";
import { handleMindmapActivity, handleWorkspaceActivity } from "./activity.js";
import { handleAssetProxy } from "./asset-proxy.js";
import { handleAgentApi } from "./agent-api.js";
import { handleApiTokens } from "./api-tokens.js";
import { handleBilling, handleStripeWebhook } from "./billing.js";
import { handleCollab } from "./collab.js";
import { attachSessionBookmark, createRequestDbScope } from "./db-session.js";
import { handleDraft, handleMilestone, handleRestore, handleRevisions, handleTrash } from "./drafts.js";
import { HttpError, json, readJson, requireOrigin, signingKey } from "./http.js";
import { handleBacklinks, handleKnowledgeSearch } from "./knowledge.js";
import { runMaintenance } from "./maintenance.js";
import { handleMcpHttp } from "./mcp-http.js";
import { handleMindmapDirectory, handleNotifications, handleWorkspaceDirectory } from "./notifications.js";
import { handleAccountEntitlements } from "./plans.js";
import { copyPublicMap, managePublicLink, previewPublicDisclosure, readPublicMap } from "./public-links.js";
import { handleNodeReviews } from "./reviews.js";
import { handleInboxInvite, handleInvite, handleShare } from "./sharing.js";
import { handleDuplicateMindmap, handleMindmapSummary, handleWorkspace, handleWorkspaceBootstrap } from "./workspaces.js";
import { RequestMetrics } from "./metrics.js";
import { localizeErrorResponse, localizeWorkerError, resolveRequestLocale } from "./error-i18n.js";

const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const challengeCookie = "__Host-loomind-login";
const sessionCookie = "__Host-loomind-session";
const challengeTtl = 10 * 60;
const guest: Session = { user: null, expiresAt: null };

function cookie(name: string, value = "", maxAge = 0) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

function issue(env: Env, audience: string, subject: string, expires: number, email?: string) {
  return new SignJWT(email ? { email } : {}).setProtectedHeader({ alg: "HS256" })
    .setIssuer(env.AUTH_ORIGIN).setAudience(audience).setSubject(subject)
    .setIssuedAt().setExpirationTime(expires).sign(signingKey(env));
}

async function readCookie(request: Request, env: Env, name: string) {
  const entry = request.headers.get("Cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (!entry) return null;
  const key = signingKey(env);
  try {
    const { payload } = await jwtVerify(entry.slice(name.length + 1), key, {
      algorithms: ["HS256"], audience: name, issuer: env.AUTH_ORIGIN, requiredClaims: ["exp", "sub"],
    });
    return payload;
  } catch (err) {
    if (err instanceof errors.JOSEError) return null;
    throw err;
  }
}

async function loginBody(request: Request) {
  const input = await readJson(request, 16_384, "登录请求过大。");
  if (!input || typeof input !== "object" || !("credential" in input) || !("turnstileToken" in input) ||
      typeof input.credential !== "string" || !input.credential || input.credential.length > 12_288 ||
      typeof input.turnstileToken !== "string" || !input.turnstileToken || input.turnstileToken.length > 2048) {
    throw new HttpError(400, "缺少或无效的登录凭证。");
  }
  return { credential: input.credential, turnstileToken: input.turnstileToken };
}

async function verifyTurnstile(env: Env, token: string, ip: string | null) {
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  if (ip) body.set("remoteip", ip);
  const unavailable = () => new HttpError(503, "暂时无法验证人机挑战，请稍后重试。");
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", body, signal: AbortSignal.timeout(8_000),
  }).catch(() => { throw unavailable(); });
  if (!response.ok) throw unavailable();
  const result = await response.json<{ success?: boolean; hostname?: string; action?: string }>().catch(() => { throw unavailable(); });
  if (result?.success !== true || result.hostname !== new URL(env.AUTH_ORIGIN).hostname || result.action !== LOGIN_ACTION) {
    throw new HttpError(403, "人机验证失败或已过期，请重新验证。");
  }
}

async function verifyGoogle(env: Env, credential: string, nonce: string): Promise<AuthUser> {
  const invalid = () => new HttpError(401, "Google 登录凭证无效或已过期，请重新登录。");
  const { payload } = await jwtVerify(credential, googleKeys, {
    algorithms: ["RS256"], issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience: env.GOOGLE_CLIENT_ID, requiredClaims: ["exp", "iat", "sub", "nonce"], maxTokenAge: "10m",
  }).catch((err: unknown) => {
    if (err instanceof errors.JWTClaimValidationFailed || err instanceof errors.JWTExpired ||
        err instanceof errors.JWSInvalid || err instanceof errors.JWTInvalid || err instanceof errors.JOSEAlgNotAllowed ||
        err instanceof errors.JWSSignatureVerificationFailed || err instanceof errors.JWKSNoMatchingKey) throw invalid();
    throw new HttpError(503, "暂时无法向 Google 验证身份，请稍后重试。");
  });
  if (payload.nonce !== nonce || typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 255 || payload.email_verified !== true ||
      typeof payload.email !== "string" || !payload.email ||
      ((payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) && payload.azp !== env.GOOGLE_CLIENT_ID)) {
    throw invalid();
  }
  return { id: payload.sub, email: payload.email };
}

async function handle(request: Request, env: Env, metrics: RequestMetrics, ctx?: ExecutionContext) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/mcp") return handleMcpHttp(request, env, ctx);
  if (path === "/api/webhooks/stripe") return handleStripeWebhook(request, env);
  if (path.startsWith("/api/v1/")) return handleAgentApi(request, env, path, ctx);
  if (path.startsWith("/api/public-maps/")) {
    const rest = path.slice("/api/public-maps/".length);
    const segments = rest.split("/");
    if (segments.length === 2 && segments[1] === "copy") {
      const session = await readCookie(request, env, sessionCookie);
      const sessionEmail = typeof session?.email === "string" ? session.email : undefined;
      return copyPublicMap(request, env, session?.sub, sessionEmail, segments[0]);
    }
    if (segments.length === 1) {
      return readPublicMap(request, env, segments[0], ctx);
    }
    return json({ error: "接口不存在。" }, 404);
  }
  if (path === "/api/tokens" || path.startsWith("/api/tokens/")) {
    const session = await readCookie(request, env, sessionCookie);
    const id = path === "/api/tokens" ? undefined : path.slice("/api/tokens/".length);
    return handleApiTokens(request, env, session?.sub, typeof session?.email === "string" ? session.email : undefined, id);
  }
  if (path === "/api/account/entitlements") {
    const session = await readCookie(request, env, sessionCookie);
    return handleAccountEntitlements(request, env, session?.sub);
  }
  if (path === "/api/account") {
    const session = await readCookie(request, env, sessionCookie);
    return handleDeleteAccount(
      request,
      env,
      session?.sub,
      typeof session?.email === "string" ? session.email : undefined,
      [cookie(sessionCookie), cookie(challengeCookie)],
      ctx,
    );
  }
  if (path === "/api/billing/checkout" || path === "/api/billing/portal") {
    const session = await readCookie(request, env, sessionCookie);
    return handleBilling(
      request,
      env,
      session?.sub,
      typeof session?.email === "string" ? session.email : undefined,
      path,
    );
  }
  if (path === "/api/knowledge/search") {
    const session = await readCookie(request, env, sessionCookie);
    return handleKnowledgeSearch(request, env, session?.sub);
  }
  if (path === "/api/workspace/bootstrap") {
    const session = await readCookie(request, env, sessionCookie);
    return handleWorkspaceBootstrap(request, env, session?.sub, typeof session?.email === "string" ? session.email : undefined);
  }
  if (path === "/api/notifications" || path === "/api/notifications/read") {
    const session = await readCookie(request, env, sessionCookie);
    return handleNotifications(request, env, session?.sub, typeof session?.email === "string" ? session.email : undefined, path);
  }
  if (path === "/api/mindmaps" || path.startsWith("/api/mindmaps/")) {
    const session = await readCookie(request, env, sessionCookie);
    const sessionEmail = typeof session?.email === "string" ? session.email : undefined;
    if (path === "/api/mindmaps") return handleDraft(request, env, session?.sub, undefined, metrics, ctx);
    if (path === "/api/mindmaps/trash") return handleTrash(request, env, session?.sub);
    const rest = path.slice("/api/mindmaps/".length);
    const segments = rest.split("/");
    if (segments.length === 1) {
      return handleDraft(request, env, session?.sub, segments[0], metrics, ctx, sessionEmail);
    }
    if (segments[1] === "summary" && segments.length === 2) return handleMindmapSummary(request, env, session?.sub, segments[0]);
    if (segments[1] === "restore" && segments.length === 2) {
      return handleRestore(request, env, session?.sub, segments[0], sessionEmail);
    }
    if (segments[1] === "duplicate" && segments.length === 2) {
      return handleDuplicateMindmap(request, env, session?.sub, sessionEmail, segments[0]);
    }
    if (segments[1] === "members" && segments.length === 2) {
      return handleMindmapDirectory(request, env, session?.sub, sessionEmail, segments[0]);
    }
    if (segments[1] === "activity" && segments.length === 2) {
      return handleMindmapActivity(request, env, session?.sub, segments[0]);
    }
    if (segments[1] === "backlinks" && segments.length === 2) return handleBacklinks(request, env, session?.sub, segments[0]);
    if (segments[1] === "public-link" && segments.length === 2) return managePublicLink(request, env, session?.sub, segments[0]);
    if (segments[1] === "public-link" && segments[2] === "preview" && segments.length === 3) {
      return previewPublicDisclosure(request, env, session?.sub, segments[0]);
    }
    if (segments[1] === "comments" && (segments.length === 2 || segments.length === 3 || segments.length === 5)) {
      return handleNodeReviews(request, env, session?.sub, session?.email, segments[0], segments[2], segments[3], segments[4]);
    }
    if (segments[1] === "revisions" && segments.length === 4 && segments[3] === "milestone") {
      return handleMilestone(request, env, session?.sub, segments[0], segments[2], sessionEmail);
    }
    if (segments[1] === "revisions" && (segments.length === 2 || segments.length === 3)) {
      return handleRevisions(request, env, session?.sub, segments[0], segments[2]);
    }
    if (segments[1] === "collab" && segments.length === 2) {
      return handleCollab(request, env, session?.sub, segments[0], sessionEmail);
    }
    if (segments[1] === "ai-chat" && segments.length === 2) {
      return handleAiChat(request, env, session?.sub, segments[0]);
    }
    return json({ error: "接口不存在。" }, 404);
  }
  if (path === "/api/workspaces" || path.startsWith("/api/workspaces/")) {
    const session = await readCookie(request, env, sessionCookie);
    const sessionEmail = typeof session?.email === "string" ? session.email : undefined;
    const membersMatch = /^\/api\/workspaces\/([^/]+)\/members$/.exec(path);
    if (membersMatch) return handleWorkspaceDirectory(request, env, session?.sub, sessionEmail, membersMatch[1]);
    const activityMatch = /^\/api\/workspaces\/([^/]+)\/activity$/.exec(path);
    if (activityMatch) return handleWorkspaceActivity(request, env, session?.sub, activityMatch[1]);
    return handleWorkspace(request, env, session?.sub, path, sessionEmail);
  }
  if (path === "/api/shares" || path.startsWith("/api/shares/")) {
    const session = await readCookie(request, env, sessionCookie);
    return handleShare(request, env, session?.sub, typeof session?.email === "string" ? session.email : undefined, path, ctx);
  }
  if (path === "/api/invites/inbox" || path.startsWith("/api/invites/inbox/")) {
    const session = await readCookie(request, env, sessionCookie);
    return handleInboxInvite(request, env, session?.sub, typeof session?.email === "string" ? session.email : undefined, path);
  }
  if (path.startsWith("/api/invites/")) {
    const session = request.method === "GET" ? null : await readCookie(request, env, sessionCookie);
    return handleInvite(request, env, session?.sub, typeof session?.email === "string" ? session.email : undefined, path);
  }
  if (path === "/api/ai/config" || path === "/api/ai/stream") {
    const session = await readCookie(request, env, sessionCookie);
    return handleAi(request, env, session?.sub, path, ctx, metrics);
  }
  if (path === "/api/assets/proxy") {
    const session = await readCookie(request, env, sessionCookie);
    return handleAssetProxy(request, session?.sub, env, ctx);
  }
  if (!["/api/auth/session", "/api/auth/challenge", "/api/auth/google", "/api/auth/logout"].includes(path)) {
    return json({ error: "接口不存在。" }, 404);
  }
  const method = path === "/api/auth/session" ? "GET" : "POST";
  if (request.method !== method) return json({ error: "请求方法不支持。" }, 405, [], { Allow: method });
  if (method === "GET") {
    const payload = await readCookie(request, env, sessionCookie);
    if (payload?.sub && payload.exp && typeof payload.email === "string") {
      const now = Math.floor(Date.now() / 1000);
      const remaining = payload.exp - now;
      if (remaining < sessionTtl / 2) {
        const nextExpires = now + sessionTtl;
        const signed = await issue(env, sessionCookie, payload.sub, nextExpires, payload.email);
        return json(
          { user: { id: payload.sub, email: payload.email }, expiresAt: nextExpires * 1000 } satisfies Session,
          200,
          [cookie(sessionCookie, signed, sessionTtl)],
        );
      }
      return json({ user: { id: payload.sub, email: payload.email }, expiresAt: payload.exp * 1000 } satisfies Session);
    }
    return json(guest);
  }
  if (path !== "/api/auth/logout" && (!env.GOOGLE_CLIENT_ID || !env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET)) {
    throw new HttpError(503, "账号登录尚未配置。");
  }
  requireOrigin(request, env);
  if (path === "/api/auth/logout") return json(guest, 200, [cookie(sessionCookie), cookie(challengeCookie)]);

  const now = Math.floor(Date.now() / 1000);
  if (path === "/api/auth/challenge") {
    const nonce = crypto.randomUUID();
    const proof = await issue(env, challengeCookie, nonce, now + challengeTtl);
    const challenge: LoginChallenge = { nonce, googleClientId: env.GOOGLE_CLIENT_ID, turnstileSiteKey: env.TURNSTILE_SITE_KEY };
    return json(challenge, 200, [cookie(challengeCookie, proof, challengeTtl)]);
  }
  const challenge = await readCookie(request, env, challengeCookie);
  if (!challenge?.sub) throw new HttpError(401, "登录请求已过期，请重试。");
  const { credential, turnstileToken } = await loginBody(request);
  await verifyTurnstile(env, turnstileToken, request.headers.get("CF-Connecting-IP"));
  const user = await verifyGoogle(env, credential, challenge.sub);
  const expires = now + sessionTtl;
  const signed = await issue(env, sessionCookie, user.id, expires, user.email);
  return json({ user, expiresAt: expires * 1000 } satisfies Session, 200, [cookie(sessionCookie, signed, sessionTtl), cookie(challengeCookie)]);
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const metrics = new RequestMetrics(request, env.METRICS);
    const locale = resolveRequestLocale(request);
    const dbScope = createRequestDbScope(request, env);
    try {
      const response = await handle(request, dbScope.env, metrics, ctx);
      const localized = await localizeErrorResponse(response, locale);
      return metrics.respond(attachSessionBookmark(localized, dbScope.getSession()));
    } catch (err) {
      if (err instanceof HttpError) {
        return metrics.respond(attachSessionBookmark(json({ error: localizeWorkerError(err.message, locale) }, err.status, [], err.headers), dbScope.getSession()));
      }
      console.error(JSON.stringify({
        event: "unhandled_api_error",
        requestId: metrics.requestId,
        route: metrics.routeTemplate,
        method: request.method,
      }));
      return metrics.respond(json({ error: localizeWorkerError("服务暂不可用，请稍后重试。", locale) }, 503));
    }
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runMaintenance(env).then((report) => {
      if (report.pendingKnowledgeMaps || report.failedKnowledgeMaps) console.warn(JSON.stringify({
        event: "knowledge_reconciliation_incomplete", failed: report.failedKnowledgeMaps, repaired: report.reconciledKnowledgeMaps,
        pending: report.pendingKnowledgeMaps, oldestPendingUpdate: report.oldestPendingUpdate,
      }));
    }).catch((err) => {
      console.error(JSON.stringify({ event: "scheduled_maintenance_error", message: err instanceof Error ? err.message : "unknown" }));
    }));
  },
};
