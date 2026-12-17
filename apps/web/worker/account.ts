import { pruneOrphanContentBlobs } from "./content-storage.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database } from "./permissions.js";
import { invalidatePublicLinkKv } from "./public-links.js";

const CHUNK_SIZE = 40;

function isMissingTableOrColError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table|no such column|has no column named/i.test(msg);
}

async function cancelStripeSubscriptionBestEffort(
  env: Env,
  subscriptionId: string | null | undefined,
): Promise<void> {
  const secretKey = env.STRIPE_SECRET_KEY?.trim();
  const subId = subscriptionId?.trim();
  if (!secretKey || !subId) return;
  try {
    await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    console.warn(JSON.stringify({ event: "account_delete_stripe_cancel_failed" }));
  }
}

export async function handleDeleteAccount(
  request: Request,
  env: Env,
  subject: string | undefined,
  sessionEmail: string | undefined,
  clearAuthCookies: string[],
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  if (request.method !== "DELETE") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "DELETE" });
  }
  if (!subject || !sessionEmail?.trim()) {
    throw new HttpError(401, "请先登录后再注销账号。");
  }
  requireOrigin(request, env);

  const body = await readJson(request, 2048, "请求体过大。");
  const confirmEmail = body && typeof body === "object" && !Array.isArray(body) && typeof (body as { confirmEmail?: unknown }).confirmEmail === "string"
    ? (body as { confirmEmail: string }).confirmEmail.trim().toLowerCase()
    : "";
  const expectedEmail = sessionEmail.trim().toLowerCase();
  if (!confirmEmail || confirmEmail !== expectedEmail) {
    throw new HttpError(400, "确认邮箱与当前登录账号不一致。");
  }

  const db = database(env);

  let stripeSubscriptionId: string | null = null;
  try {
    const entRow = await db.prepare(
      "SELECT stripe_subscription_id AS subId FROM account_entitlements WHERE user_sub = ?",
    ).bind(subject).first<{ subId: string | null }>();
    stripeSubscriptionId = entRow?.subId ?? null;
  } catch (err) {
    if (!isMissingTableOrColError(err)) throw err;
  }

  if (stripeSubscriptionId) {
    await cancelStripeSubscriptionBestEffort(env, stripeSubscriptionId);
  }

  const [ownedMapsRes, ownedSpacesRes] = await db.batch([
    db.prepare("SELECT id FROM mindmaps WHERE owner = ?").bind(subject),
    db.prepare("SELECT id FROM workspaces WHERE owner = ?").bind(subject),
  ]);
  const ownedMapIds = (ownedMapsRes.results as Array<{ id: string }>).map((r) => r.id);
  const ownedWorkspaceIds = (ownedSpacesRes.results as Array<{ id: string }>).map((r) => r.id);

  // 1. Purge all owned mindmaps & dependent records in bounded chunks
  for (let i = 0; i < ownedMapIds.length; i += CHUNK_SIZE) {
    const chunk = ownedMapIds.slice(i, i + CHUNK_SIZE);
    const ph = chunk.map(() => "?").join(", ");
    const runMapChunk = (includeActivity: boolean) => db.batch([
      db.prepare(`DELETE FROM mindmap_ai_messages WHERE mindmap_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM mindmap_crdt_updates WHERE mindmap_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM mindmap_presence WHERE mindmap_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM mindmap_revisions WHERE mindmap_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM share_invites WHERE type = 'mindmap' AND resource_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM direct_invites WHERE type = 'mindmap' AND resource_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM mindmap_topic_index WHERE mindmap_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM mindmap_topic_embeddings WHERE mindmap_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM mindmap_cross_links WHERE source_map_id IN (${ph}) OR target_map_id IN (${ph})`).bind(...chunk, ...chunk),
      ...(includeActivity ? [db.prepare(`DELETE FROM workspace_activity WHERE mindmap_id IN (${ph})`).bind(...chunk)] : []),
      db.prepare(`DELETE FROM content_blob_refs WHERE resource_id IN (${ph}) AND ref_kind IN ('mindmap', 'revision', 'checkpoint')`).bind(...chunk),
      db.prepare(`DELETE FROM mindmaps WHERE id IN (${ph}) AND owner = ?`).bind(...chunk, subject),
    ]);
    try {
      await runMapChunk(true);
    } catch (err) {
      if (!isMissingTableOrColError(err)) throw err;
      await runMapChunk(false);
    }
    await Promise.all(chunk.map((mapId) => invalidatePublicLinkKv(env, mapId)));
  }

  // 2. Purge all owned workspaces & detach any collaborator-owned maps inside them
  for (let i = 0; i < ownedWorkspaceIds.length; i += CHUNK_SIZE) {
    const chunk = ownedWorkspaceIds.slice(i, i + CHUNK_SIZE);
    const ph = chunk.map(() => "?").join(", ");
    const runSpaceChunk = (includeActivity: boolean) => db.batch([
      db.prepare(`DELETE FROM content_blob_refs WHERE ref_kind = 'template' AND resource_id IN (SELECT id FROM workspace_templates WHERE workspace_id IN (${ph}))`).bind(...chunk),
      db.prepare(`UPDATE mindmaps SET workspace_id = NULL WHERE workspace_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM share_invites WHERE type = 'workspace' AND resource_id IN (${ph})`).bind(...chunk),
      db.prepare(`DELETE FROM direct_invites WHERE type = 'workspace' AND resource_id IN (${ph})`).bind(...chunk),
      ...(includeActivity ? [db.prepare(`DELETE FROM workspace_activity WHERE workspace_id IN (${ph})`).bind(...chunk)] : []),
      db.prepare(`DELETE FROM workspaces WHERE id IN (${ph}) AND owner = ?`).bind(...chunk, subject),
    ]);
    try {
      await runSpaceChunk(true);
    } catch (err) {
      if (!isMissingTableOrColError(err)) throw err;
      await runSpaceChunk(false);
    }
  }

  // 3. Purge user memberships, API tokens, entitlements, invites, notifications, presence, and AI quota rows
  await db.batch([
    db.prepare("DELETE FROM workspace_members WHERE subject = ?").bind(subject),
    db.prepare("DELETE FROM mindmap_members WHERE subject = ?").bind(subject),
    db.prepare("DELETE FROM workspace_sidebar_orders WHERE subject = ?").bind(subject),
    db.prepare("DELETE FROM api_tokens WHERE user_sub = ?").bind(subject),
    db.prepare("DELETE FROM account_entitlements WHERE user_sub = ?").bind(subject),
    db.prepare("DELETE FROM share_invites WHERE created_by = ?").bind(subject),
    db.prepare("DELETE FROM direct_invites WHERE inviter_subject = ? OR invitee_email = ?").bind(subject, expectedEmail),
    db.prepare("DELETE FROM mindmap_review_reads WHERE user_sub = ?").bind(subject),
    db.prepare("DELETE FROM mindmap_review_mentions WHERE mentioned_email = ?").bind(expectedEmail),
    db.prepare("DELETE FROM mindmap_presence WHERE actor = ?").bind(subject),
    db.prepare("DELETE FROM idempotency_keys WHERE owner = ?").bind(subject),
    db.prepare("DELETE FROM ai_usage_daily WHERE bucket_key = ?").bind(`sub:${subject}`),
  ]);

  try {
    await db.prepare("DELETE FROM workspace_activity WHERE actor_sub = ?").bind(subject).run();
  } catch (err) {
    if (!isMissingTableOrColError(err)) throw err;
  }

  const cleanupOrphans = () =>
    pruneOrphanContentBlobs(env, db, { minAgeMs: 0, limit: 100, includeR2: false }).catch(() => {});
  if (ctx) {
    ctx.waitUntil(cleanupOrphans());
  } else {
    await cleanupOrphans();
  }

  return json(
    {
      deleted: true,
      deletedMaps: ownedMapIds.length,
      deletedWorkspaces: ownedWorkspaceIds.length,
    },
    200,
    clearAuthCookies,
  );
}
