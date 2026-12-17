import { isStripeBillingConfigured } from "./billing.js";
import { HttpError, json } from "./http.js";
import { database } from "./permissions.js";

export interface AccountEntitlementsResponse {
  planTier: "free" | "pro" | "team";
  status: "active" | "trialing" | "past_due" | "canceled";
  billing: {
    configured: boolean;
    proAvailable: boolean;
    teamAvailable: boolean;
    hasBillingCustomer: boolean;
    currentPeriodEnd: string | null;
  };
  usage: {
    mapCount: number;
    trashedCount: number;
    activeTokenCount: number;
    aiUsedToday: number;
    aiDailyLimit: number;
  };
  features: {
    watermarkFreeExports: boolean;
    spatialDiffReview: boolean;
    evidenceProvenance: boolean;
    mcpAgentBridge: boolean;
    crossMapKnowledgeSearch: boolean;
    directorPitch: boolean;
    publicLinkControls: boolean;
  };
}

export async function handleAccountEntitlements(request: Request, env: Env, subject: string | undefined) {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后查看账户方案与用量。");

  const db = database(env);
  const dayKey = new Date().toISOString().slice(0, 10);
  const proDefaultAiLimit = Number(env.AI_PRO_DAILY_LIMIT) || 100;
  const parsedFreeLimit = Number(env.AI_FREE_DAILY_LIMIT);
  const freeDefaultAiLimit =
    Number.isInteger(parsedFreeLimit) && parsedFreeLimit > 0 ? parsedFreeLimit : proDefaultAiLimit;

  const queryBatch = (withBillingCols: boolean) => db.batch([
    withBillingCols
      ? db.prepare(
          "SELECT plan_tier AS planTier, status, ai_daily_limit AS aiDailyLimit, mcp_enabled AS mcpEnabled, stripe_customer_id AS stripeCustomerId, current_period_end AS currentPeriodEnd FROM account_entitlements WHERE user_sub = ?",
        ).bind(subject)
      : db.prepare(
          "SELECT plan_tier AS planTier, status, ai_daily_limit AS aiDailyLimit, mcp_enabled AS mcpEnabled FROM account_entitlements WHERE user_sub = ?",
        ).bind(subject),
    db.prepare("SELECT COUNT(*) AS count FROM mindmaps WHERE owner = ? AND deleted_at IS NULL").bind(subject),
    db.prepare("SELECT COUNT(*) AS count FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL").bind(subject),
    db.prepare("SELECT COUNT(*) AS count FROM api_tokens WHERE user_sub = ? AND revoked_at IS NULL").bind(subject),
    db.prepare("SELECT request_count AS count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'").bind(`sub:${subject}`, dayKey),
  ]);

  let batchRes: D1Result[];
  try {
    batchRes = await queryBatch(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/no such column|has no column named/i.test(msg)) throw err;
    batchRes = await queryBatch(false);
  }
  const [entRes, mapRes, trashRes, tokRes, aiRes] = batchRes;
  const ent = entRes.results[0] as {
    planTier?: "free" | "pro" | "team";
    status?: "active" | "trialing" | "past_due" | "canceled";
    aiDailyLimit?: number;
    mcpEnabled?: number;
    stripeCustomerId?: string | null;
    currentPeriodEnd?: string | null;
  } | undefined;

  const planTier = ent?.planTier ?? "free";
  const status = ent?.status ?? "active";
  const tierDefaultLimit = planTier === "pro" || planTier === "team" ? proDefaultAiLimit : freeDefaultAiLimit;
  const aiDailyLimit = ent?.aiDailyLimit ?? tierDefaultLimit;

  const response: AccountEntitlementsResponse = {
    planTier,
    status,
    billing: {
      configured: isStripeBillingConfigured(env),
      proAvailable: Boolean(env.STRIPE_SECRET_KEY?.trim() && env.STRIPE_PRO_PRICE_ID?.trim()),
      teamAvailable: Boolean(env.STRIPE_SECRET_KEY?.trim() && env.STRIPE_TEAM_PRICE_ID?.trim()),
      hasBillingCustomer: Boolean(ent?.stripeCustomerId),
      currentPeriodEnd: ent?.currentPeriodEnd ?? null,
    },
    usage: {
      mapCount: Number((mapRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      trashedCount: Number((trashRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      activeTokenCount: Number((tokRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      aiUsedToday: Number((aiRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      aiDailyLimit,
    },
    features: {
      watermarkFreeExports: true,
      spatialDiffReview: true,
      evidenceProvenance: true,
      mcpAgentBridge: ent ? Boolean(ent.mcpEnabled) : true,
      crossMapKnowledgeSearch: true,
      directorPitch: true,
      publicLinkControls: true,
    },
  };

  return json(response);
}
