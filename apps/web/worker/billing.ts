import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database } from "./permissions.js";

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const WEBHOOK_TOLERANCE_SECONDS = 300;
const WEBHOOK_EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_WEBHOOK_BODY_BYTES = 128 * 1024;
const encoder = new TextEncoder();

export type BillingPlanTier = "free" | "pro" | "team";
export type BillingStatus = "active" | "trialing" | "past_due" | "canceled";

function isMissingColumnOrTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named|no such table/i.test(msg);
}

export function isStripeBillingConfigured(env: Env): boolean {
  return Boolean(
    env.STRIPE_SECRET_KEY?.trim() &&
    (env.STRIPE_PRO_PRICE_ID?.trim() || env.STRIPE_TEAM_PRICE_ID?.trim()),
  );
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function verifyStripeWebhookSignature(
  payload: string,
  signatureHeader: string | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  let timestamp: number | null = null;
  const v1Signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key === "t" && /^\d{1,15}$/.test(val)) {
      timestamp = Number(val);
    } else if (key === "v1" && val) {
      v1Signatures.push(val);
    }
  }
  if (timestamp === null || v1Signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return false;

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signedPayload = encoder.encode(`${timestamp}.${payload}`);
  for (const candidate of v1Signatures) {
    const sigBytes = hexToBytes(candidate);
    if (!sigBytes) continue;
    const ok = await crypto.subtle.verify(
      "HMAC",
      cryptoKey,
      sigBytes as Uint8Array<ArrayBuffer>,
      signedPayload,
    );
    if (ok) return true;
  }
  return false;
}

function resolveTierAiLimit(env: Env, tier: BillingPlanTier): number {
  const freeDefault = Number(env.AI_FREE_DAILY_LIMIT) || Number(env.AI_PRO_DAILY_LIMIT) || 100;
  const proSubLimit = Number(env.AI_PRO_SUBSCRIBER_DAILY_LIMIT) || Math.max(500, Number(env.AI_PRO_DAILY_LIMIT) || 100);
  const teamSubLimit = Number(env.AI_TEAM_DAILY_LIMIT) || Math.max(2000, proSubLimit * 4);

  if (tier === "team") return teamSubLimit;
  if (tier === "pro") return proSubLimit;
  return freeDefault;
}

function mapStripeStatus(raw: unknown): BillingStatus {
  switch (raw) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "past_due":
    case "unpaid":
    case "incomplete":
      return "past_due";
    case "canceled":
    case "incomplete_expired":
    case "paused":
      return "canceled";
    default:
      return "active";
  }
}

function resolveTierFromPriceOrMetadata(
  env: Env,
  priceId: string | undefined,
  metaTier: unknown,
): BillingPlanTier {
  if (priceId && env.STRIPE_TEAM_PRICE_ID?.trim() && priceId === env.STRIPE_TEAM_PRICE_ID.trim()) {
    return "team";
  }
  if (priceId && env.STRIPE_PRO_PRICE_ID?.trim() && priceId === env.STRIPE_PRO_PRICE_ID.trim()) {
    return "pro";
  }
  if (metaTier === "team") return "team";
  if (metaTier === "pro") return "pro";
  return "pro";
}

function sanitizeReturnPath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/app";
  }
  try {
    const url = new URL(raw, "https://loomind.local");
    if (url.origin !== "https://loomind.local") return "/app";
    return `${url.pathname}${url.search}`;
  } catch {
    return "/app";
  }
}

async function readTextBounded(request: Request, maxBytes: number): Promise<string> {
  const len = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(len) && len > maxBytes) {
    throw new HttpError(413, "请求体过大。");
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, "请求体过大。");
      }
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function handleBilling(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
  path: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  }
  if (!subject) throw new HttpError(401, "请先登录后管理订阅方案。");
  requireOrigin(request, env);

  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new HttpError(503, "自助订阅结账尚未配置。");
  }

  const db = database(env);
  const origin = env.AUTH_ORIGIN.replace(/\/+$/, "");

  if (path === "/api/billing/checkout") {
    const body = await readJson(request, 4096, "请求体过大。");
    const rec = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
    const requestedTier: "pro" | "team" = rec.tier === "team" ? "team" : "pro";
    const priceId = requestedTier === "team"
      ? env.STRIPE_TEAM_PRICE_ID?.trim()
      : env.STRIPE_PRO_PRICE_ID?.trim();
    if (!priceId) {
      throw new HttpError(503, "自助订阅结账尚未配置。");
    }

    const returnPath = sanitizeReturnPath(rec.returnPath);
    let existingCustomerId: string | null = null;
    try {
      const row = await db.prepare(
        "SELECT stripe_customer_id AS customerId FROM account_entitlements WHERE user_sub = ?",
      ).bind(subject).first<{ customerId: string | null }>();
      existingCustomerId = row?.customerId ?? null;
    } catch (err) {
      if (!isMissingColumnOrTableError(err)) throw err;
    }

    const params = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      client_reference_id: subject,
      "metadata[user_sub]": subject,
      "metadata[plan_tier]": requestedTier,
      "subscription_data[metadata][user_sub]": subject,
      "subscription_data[metadata][plan_tier]": requestedTier,
      success_url: `${origin}${returnPath}${returnPath.includes("?") ? "&" : "?"}billing=success`,
      cancel_url: `${origin}${returnPath}`,
      allow_promotion_codes: "true",
    });
    if (existingCustomerId) {
      params.set("customer", existingCustomerId);
    } else if (email?.trim()) {
      params.set("customer_email", email.trim());
    }

    const res = await fetch(`${STRIPE_API_BASE}/checkout/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new HttpError(503, "暂时无法连接支付服务，请稍后重试。");
    });

    const data = await res.json().catch(() => null) as { url?: unknown } | null;
    if (!res.ok || typeof data?.url !== "string" || !data.url.startsWith("https://")) {
      throw new HttpError(503, "暂时无法创建订阅结账会话，请稍后重试。");
    }
    return json({ url: data.url });
  }

  if (path === "/api/billing/portal") {
    const body = request.headers.get("Content-Length") === "0" || !request.body
      ? {}
      : await readJson(request, 4096, "请求体过大。").catch(() => ({}));
    const rec = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
    const returnPath = sanitizeReturnPath(rec.returnPath);

    let customerId: string | null = null;
    try {
      const row = await db.prepare(
        "SELECT stripe_customer_id AS customerId FROM account_entitlements WHERE user_sub = ?",
      ).bind(subject).first<{ customerId: string | null }>();
      customerId = row?.customerId ?? null;
    } catch (err) {
      if (!isMissingColumnOrTableError(err)) throw err;
    }
    if (!customerId) {
      throw new HttpError(404, "未找到关联的订阅账单记录。");
    }

    const params = new URLSearchParams({
      customer: customerId,
      return_url: `${origin}${returnPath}`,
    });
    const res = await fetch(`${STRIPE_API_BASE}/billing_portal/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new HttpError(503, "暂时无法连接支付服务，请稍后重试。");
    });

    const data = await res.json().catch(() => null) as { url?: unknown } | null;
    if (!res.ok || typeof data?.url !== "string" || !data.url.startsWith("https://")) {
      throw new HttpError(503, "暂时无法打开订阅账单管理页面，请稍后重试。");
    }
    return json({ url: data.url });
  }

  return json({ error: "接口不存在。" }, 404);
}

interface StripeWebhookEvent {
  id?: unknown;
  type?: unknown;
  data?: {
    object?: Record<string, unknown>;
  };
}

export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  }
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    throw new HttpError(503, "支付回调签名密钥尚未配置。");
  }

  const rawBody = await readTextBounded(request, MAX_WEBHOOK_BODY_BYTES);
  if (!rawBody) throw new HttpError(400, "缺少请求内容。");

  const validSig = await verifyStripeWebhookSignature(
    rawBody,
    request.headers.get("Stripe-Signature"),
    webhookSecret,
  );
  if (!validSig) {
    throw new HttpError(401, "Webhook 签名校验失败。");
  }

  let event: StripeWebhookEvent;
  try {
    event = JSON.parse(rawBody) as StripeWebhookEvent;
  } catch {
    throw new HttpError(400, "无效的 JSON。");
  }

  const eventId = typeof event?.id === "string" ? event.id.trim() : "";
  const eventType = typeof event?.type === "string" ? event.type.trim() : "";
  const obj = event?.data?.object;
  if (!eventId || !eventType || !obj || typeof obj !== "object") {
    throw new HttpError(400, "请求体无效。");
  }

  const db = database(env);
  const expiresMs = Date.now() + WEBHOOK_EVENT_RETENTION_MS;
  const claimed = await db.prepare(`
    INSERT INTO billing_webhook_events (event_id, event_type, expires_ms)
    VALUES (?, ?, ?)
    ON CONFLICT(event_id) DO NOTHING
    RETURNING event_id
  `).bind(eventId, eventType, expiresMs).first<{ event_id: string }>();

  if (!claimed) {
    return json({ received: true, duplicate: true });
  }

  try {
    await applyStripeEvent(env, db, eventType, obj);
  } catch (err) {
    await db.prepare("DELETE FROM billing_webhook_events WHERE event_id = ?").bind(eventId).run().catch(() => {});
    throw err;
  }

  return json({ received: true });
}

async function resolveUserSubForBillingObject(
  db: ReturnType<typeof database>,
  obj: Record<string, unknown>,
  customerId: string | null,
  subscriptionId: string | null,
): Promise<string | null> {
  const metadata = obj.metadata && typeof obj.metadata === "object" && !Array.isArray(obj.metadata)
    ? (obj.metadata as Record<string, unknown>)
    : {};
  const metaSub = typeof metadata.user_sub === "string" ? metadata.user_sub.trim() : "";
  if (metaSub) return metaSub;

  const clientRef = typeof obj.client_reference_id === "string" ? obj.client_reference_id.trim() : "";
  if (clientRef) return clientRef;

  if (subscriptionId) {
    const bySub = await db.prepare(
      "SELECT user_sub AS userSub FROM account_entitlements WHERE stripe_subscription_id = ? LIMIT 1",
    ).bind(subscriptionId).first<{ userSub: string }>();
    if (bySub?.userSub) return bySub.userSub;
  }

  if (customerId) {
    const byCust = await db.prepare(
      "SELECT user_sub AS userSub FROM account_entitlements WHERE stripe_customer_id = ? LIMIT 1",
    ).bind(customerId).first<{ userSub: string }>();
    if (byCust?.userSub) return byCust.userSub;
  }

  return null;
}

function extractSubscriptionPriceId(obj: Record<string, unknown>): string | undefined {
  const items = obj.items as { data?: Array<{ price?: { id?: unknown } }> } | undefined;
  const firstId = items?.data?.[0]?.price?.id;
  return typeof firstId === "string" ? firstId : undefined;
}

function extractCurrentPeriodEndIso(obj: Record<string, unknown>): string | null {
  const raw = obj.current_period_end;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return new Date(raw * 1000).toISOString();
  }
  return null;
}

async function applyStripeEvent(
  env: Env,
  db: ReturnType<typeof database>,
  eventType: string,
  obj: Record<string, unknown>,
): Promise<void> {
  const metadata = obj.metadata && typeof obj.metadata === "object" && !Array.isArray(obj.metadata)
    ? (obj.metadata as Record<string, unknown>)
    : {};

  if (eventType === "checkout.session.completed") {
    const customerId = typeof obj.customer === "string" ? obj.customer : null;
    const subscriptionId = typeof obj.subscription === "string" ? obj.subscription : null;
    const userSub = await resolveUserSubForBillingObject(db, obj, customerId, subscriptionId);
    if (!userSub) return;

    const tier = resolveTierFromPriceOrMetadata(env, undefined, metadata.plan_tier);
    const aiDailyLimit = resolveTierAiLimit(env, tier);
    await db.prepare(`
      INSERT INTO account_entitlements (
        user_sub, plan_tier, status, ai_daily_limit, mcp_enabled,
        stripe_customer_id, stripe_subscription_id, updated_at
      )
      VALUES (?, ?, 'active', ?, 1, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(user_sub) DO UPDATE SET
        plan_tier = excluded.plan_tier,
        status = 'active',
        ai_daily_limit = excluded.ai_daily_limit,
        mcp_enabled = 1,
        stripe_customer_id = COALESCE(excluded.stripe_customer_id, account_entitlements.stripe_customer_id),
        stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, account_entitlements.stripe_subscription_id),
        updated_at = excluded.updated_at
    `).bind(
      userSub,
      tier,
      aiDailyLimit,
      customerId ?? null,
      subscriptionId ?? null,
    ).run();
    return;
  }

  if (
    eventType === "customer.subscription.created" ||
    eventType === "customer.subscription.updated" ||
    eventType === "customer.subscription.deleted"
  ) {
    const subscriptionId = typeof obj.id === "string" ? obj.id : null;
    const customerId = typeof obj.customer === "string" ? obj.customer : null;
    const userSub = await resolveUserSubForBillingObject(db, obj, customerId, subscriptionId);
    if (!userSub) return;

    const isDeleted = eventType === "customer.subscription.deleted" || obj.status === "canceled";
    const status = isDeleted ? "active" : mapStripeStatus(obj.status);
    const priceId = extractSubscriptionPriceId(obj);
    const tier: BillingPlanTier = isDeleted
      ? "free"
      : resolveTierFromPriceOrMetadata(env, priceId, metadata.plan_tier);
    const aiDailyLimit = resolveTierAiLimit(env, tier);
    const periodEndIso = isDeleted ? null : extractCurrentPeriodEndIso(obj);
    const mcpEnabled = status === "past_due" || status === "canceled" ? 0 : 1;

    await db.prepare(`
      INSERT INTO account_entitlements (
        user_sub, plan_tier, status, ai_daily_limit, mcp_enabled,
        stripe_customer_id, stripe_subscription_id, current_period_end, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(user_sub) DO UPDATE SET
        plan_tier = excluded.plan_tier,
        status = excluded.status,
        ai_daily_limit = excluded.ai_daily_limit,
        mcp_enabled = excluded.mcp_enabled,
        stripe_customer_id = COALESCE(excluded.stripe_customer_id, account_entitlements.stripe_customer_id),
        stripe_subscription_id = excluded.stripe_subscription_id,
        current_period_end = excluded.current_period_end,
        updated_at = excluded.updated_at
    `).bind(
      userSub,
      tier,
      status,
      aiDailyLimit,
      mcpEnabled,
      customerId ?? null,
      isDeleted ? null : (subscriptionId ?? null),
      periodEndIso,
    ).run();
    return;
  }

  if (eventType === "invoice.payment_failed") {
    const customerId = typeof obj.customer === "string" ? obj.customer : null;
    const subscriptionId = typeof obj.subscription === "string" ? obj.subscription : null;
    const userSub = await resolveUserSubForBillingObject(db, obj, customerId, subscriptionId);
    if (!userSub) return;
    await db.prepare(`
      UPDATE account_entitlements
      SET status = 'past_due', mcp_enabled = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE user_sub = ?
    `).bind(userSub).run();
  }
}
