import { HttpError, json } from "./http.js";
import { database } from "./permissions.js";

export interface AccountEntitlementsResponse {
  planTier: "free" | "pro" | "team";
  status: "active" | "trialing" | "past_due" | "canceled";
  usage: {
    mapCount: number;
    trashedCount: number;
    activeTokenCount: number;
    aiUsedToday: number;
    aiDailyLimit: number;
    mediaBytesUsed: number;
    storageLimitBytes: number;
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
  const defaultAiLimit = Number(env.AI_PRO_DAILY_LIMIT) || 100;

  const [entRes, mapRes, trashRes, tokRes, aiRes, mediaRes] = await db.batch([
    db.prepare("SELECT plan_tier AS planTier, status, ai_daily_limit AS aiDailyLimit, storage_limit_bytes AS storageLimitBytes, mcp_enabled AS mcpEnabled FROM account_entitlements WHERE user_sub = ?").bind(subject),
    db.prepare("SELECT COUNT(*) AS count FROM mindmaps WHERE owner = ? AND deleted_at IS NULL").bind(subject),
    db.prepare("SELECT COUNT(*) AS count FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL").bind(subject),
    db.prepare("SELECT COUNT(*) AS count FROM api_tokens WHERE user_sub = ? AND revoked_at IS NULL").bind(subject),
    db.prepare("SELECT request_count AS count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro'").bind(`sub:${subject}`, dayKey),
    db.prepare("SELECT COALESCE(SUM(byte_size), 0) AS bytes FROM mindmap_media_blobs WHERE owner_sub = ?").bind(subject),
  ]);

  const ent = entRes.results[0] as {
    planTier?: "free" | "pro" | "team";
    status?: "active" | "trialing" | "past_due" | "canceled";
    aiDailyLimit?: number;
    storageLimitBytes?: number;
    mcpEnabled?: number;
  } | undefined;

  const planTier = ent?.planTier ?? "free";
  const status = ent?.status ?? "active";
  const aiDailyLimit = ent?.aiDailyLimit ?? defaultAiLimit;
  const storageLimitBytes = ent?.storageLimitBytes ?? (planTier === "team" ? 10 * 1024 ** 3 : planTier === "pro" ? 2 * 1024 ** 3 : 512 * 1024 ** 2);

  const response: AccountEntitlementsResponse = {
    planTier,
    status,
    usage: {
      mapCount: Number((mapRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      trashedCount: Number((trashRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      activeTokenCount: Number((tokRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      aiUsedToday: Number((aiRes.results[0] as { count?: number } | undefined)?.count ?? 0),
      aiDailyLimit,
      mediaBytesUsed: Number((mediaRes.results[0] as { bytes?: number } | undefined)?.bytes ?? 0),
      storageLimitBytes,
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
