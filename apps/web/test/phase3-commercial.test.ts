import { applyMigrations } from "./fixtures/migrations.js";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createRichText, getTemplate } from "@mindmap/core";
import worker from "../worker/auth.js";
import { verifyStripeWebhookSignature } from "../worker/billing.js";
import { SESSION_TTL_SECONDS } from "../src/auth/shared.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";
import { clearStagedTryImport, readStagedTryImport, stageTryDocument } from "../src/try-handoff.js";

const origin = "https://phase3-commercial.test";
const sessionSecret = "test-only-phase3-commercial-secret-32-bytes";
const webhookSecret = "whsec_test_phase3_hmac_secret";

let platform: PlatformProxy<Env>;
let baseEnv: Env;

async function signCookie(sub: string, email = `${sub}@example.test`): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origin)
    .setAudience("__Host-loomind-session")
    .setSubject(sub)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + SESSION_TTL_SECONDS)
    .sign(new TextEncoder().encode(sessionSecret));
  return `__Host-loomind-session=${jwt}`;
}

async function signStripeHeader(payload: string, secret: string, timestampSec: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestampSec}.${payload}`)),
  );
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestampSec},v1=${hex}`;
}

async function api(
  path: string,
  method = "GET",
  cookie = "",
  body?: unknown,
  headers?: Record<string, string>,
  envOverride?: Partial<Env>,
): Promise<Response> {
  return worker.fetch(
    new Request(`${origin}/api/${path}`, {
      method,
      headers: {
        Origin: origin,
        "X-Loomind-Locale": "en",
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { ...baseEnv, ...envOverride } as Env,
  );
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  await applyMigrations(platform.env.DB);
  baseEnv = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    SESSION_SECRET: sessionSecret,
    GOOGLE_CLIENT_ID: "unit-client",
    TURNSTILE_SITE_KEY: "test-site",
    TURNSTILE_SECRET: "test-secret",
  } as unknown as Env;
}, 30_000);

afterAll(async () => {
  await platform?.dispose();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Phase 3 PLG, Monetization, HTTP MCP & Compliance", () => {
  it("stages and restores valid sandbox documents and chat turns via sessionStorage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].title = "Sandbox Strategy";
    const ok = stageTryDocument(doc, [{ id: "m1", role: "user", content: "Expand market entry" }]);
    expect(ok).toBe(true);

    expect(store.size).toBe(1);
    const restored = readStagedTryImport();
    expect(restored?.document.sheets[0].title).toBe("Sandbox Strategy");
    expect(restored?.chat).toEqual([{ id: "m1", role: "user", content: "Expand market entry" }]);

    store.set("loomind:try-chat-import:v1", JSON.stringify([{ id: "stale", role: "user", content: "Old chat" }]));
    expect(stageTryDocument(doc)).toBe(true);
    expect(readStagedTryImport()?.chat).toBeNull();

    clearStagedTryImport();
    expect(readStagedTryImport()).toBeNull();
    expect(store.size).toBe(0);
  });

  it("delivers Resend transactional emails on direct share invites and falls back cleanly when unconfigured", async () => {
    const ownerSub = `owner-${crypto.randomUUID()}`;
    const cookie = await signCookie(ownerSub, "founder@loomind.test");
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].title = "Board Deck";
    doc.sheets[0].rootTopic.title = createRichText("Board Deck");

    const saveRes = await api(`mindmaps/${mapId}`, "PUT", cookie, doc, {
      [OWNER_HEADER]: ownerSub,
      "If-Match": '"0"',
    });
    expect(saveRes.status).toBe(200);

    // 1. Without RESEND_API_KEY, returns truthful `in_app_only`
    const resNoEmail = await api("shares/direct", "POST", cookie, {
      type: "mindmap",
      resourceId: mapId,
      email: "teammate1@loomind.test",
      role: "editor",
    });
    expect(resNoEmail.status).toBe(201);
    const dataNoEmail = await resNoEmail.json() as { emailDelivery?: string };
    expect(dataNoEmail.emailDelivery).toBe("in_app_only");

    // 2. With RESEND_API_KEY + EMAIL_FROM, posts to Resend API and returns `sent`
    const realFetch = globalThis.fetch;
    let resendCalls = 0;
    let capturedBody: Record<string, unknown> | null = null;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.resend.com/emails") {
        resendCalls += 1;
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: "re_msg_123" }), { status: 200 });
      }
      return realFetch(input, init);
    });

    const resWithEmail = await api(
      "shares/direct",
      "POST",
      cookie,
      {
        type: "mindmap",
        resourceId: mapId,
        email: "teammate2@loomind.test",
        role: "viewer",
      },
      undefined,
      {
        RESEND_API_KEY: "re_test_key",
        EMAIL_FROM: "Loomind <noreply@loomind.test>",
      },
    );
    expect(resWithEmail.status).toBe(201);
    const dataWithEmail = await resWithEmail.json() as { emailDelivery?: string };
    expect(dataWithEmail.emailDelivery).toBe("sent");
    expect(resendCalls).toBe(1);
    expect(capturedBody).toMatchObject({
      from: "Loomind <noreply@loomind.test>",
      to: ["teammate2@loomind.test"],
    });
  });

  it("verifies Stripe HMAC-SHA256 webhooks, enforces event idempotency, and updates Pro/Free entitlements + Checkout/Portal", async () => {
    const userSub = `billing-user-${crypto.randomUUID()}`;
    const cookie = await signCookie(userSub, "pro-buyer@loomind.test");

    // Verify signature rejection on invalid signature & stale timestamp
    const samplePayload = JSON.stringify({ id: "evt_bad", type: "checkout.session.completed", data: { object: {} } });
    const nowSec = Math.floor(Date.now() / 1000);
    const staleSig = await signStripeHeader(samplePayload, webhookSecret, nowSec - 900);
    expect(await verifyStripeWebhookSignature(samplePayload, staleSig, webhookSecret, nowSec)).toBe(false);
    expect(await verifyStripeWebhookSignature(samplePayload, "t=123,v1=deadbeef", webhookSecret, 123)).toBe(false);

    // Checkout session creation
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.stripe.com/v1/checkout/sessions") {
        const bodyText = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? "");
        expect(bodyText).toContain(`client_reference_id=${encodeURIComponent(userSub)}`);
        expect(bodyText).toContain("price_pro_monthly");
        return new Response(JSON.stringify({ url: "https://checkout.stripe.com/c/pay/cs_test_123" }), { status: 200 });
      }
      if (url === "https://api.stripe.com/v1/billing_portal/sessions") {
        return new Response(JSON.stringify({ url: "https://billing.stripe.com/p/session/bps_test_123" }), { status: 200 });
      }
      return realFetch(input, init);
    });

    const checkoutRes = await api(
      "billing/checkout",
      "POST",
      cookie,
      { tier: "pro", returnPath: "/app" },
      undefined,
      {
        STRIPE_SECRET_KEY: "sk_test_123",
        STRIPE_PRO_PRICE_ID: "price_pro_monthly",
      },
    );
    expect(checkoutRes.status).toBe(200);
    expect(await checkoutRes.json()).toEqual({ url: "https://checkout.stripe.com/c/pay/cs_test_123" });

    // Webhook upgrades user to Pro (restore globalThis.fetch first so Miniflare D1 proxy isn't intercepted)
    vi.unstubAllGlobals();
    const completedEvent = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`,
      type: "checkout.session.completed",
      data: {
        object: {
          client_reference_id: userSub,
          customer: "cus_test_abc",
          subscription: "sub_test_xyz",
          metadata: { user_sub: userSub, plan_tier: "pro" },
        },
      },
    });
    const validSig = await signStripeHeader(completedEvent, webhookSecret, Math.floor(Date.now() / 1000));
    const whRes1 = await worker.fetch(
      new Request(`${origin}/api/webhooks/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Stripe-Signature": validSig },
        body: completedEvent,
      }),
      { ...baseEnv, STRIPE_WEBHOOK_SECRET: webhookSecret, AI_PRO_SUBSCRIBER_DAILY_LIMIT: "600" } as Env,
    );
    expect(whRes1.status).toBe(200);
    expect(await whRes1.json()).toEqual({ received: true });

    // Duplicate delivery of the same event ID is idempotently ignored
    const whResDup = await worker.fetch(
      new Request(`${origin}/api/webhooks/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Stripe-Signature": validSig },
        body: completedEvent,
      }),
      { ...baseEnv, STRIPE_WEBHOOK_SECRET: webhookSecret } as Env,
    );
    expect(whResDup.status).toBe(200);
    expect(await whResDup.json()).toEqual({ received: true, duplicate: true });

    // Entitlements now reflect PRO plan, 600 daily quota, and active billing customer
    const entRes = await api("account/entitlements", "GET", cookie, undefined, undefined, {
      STRIPE_SECRET_KEY: "sk_test_123",
      STRIPE_PRO_PRICE_ID: "price_pro_monthly",
    });
    expect(entRes.status).toBe(200);
    const entJson = await entRes.json() as {
      planTier: string;
      usage: { aiDailyLimit: number };
      billing: { hasBillingCustomer: boolean; configured: boolean };
    };
    expect(entJson.planTier).toBe("pro");
    expect(entJson.usage.aiDailyLimit).toBe(600);
    expect(entJson.billing.hasBillingCustomer).toBe(true);
    expect(entJson.billing.configured).toBe(true);

    // Billing portal now succeeds for this customer
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.stripe.com/v1/billing_portal/sessions") {
        return new Response(JSON.stringify({ url: "https://billing.stripe.com/p/session/bps_test_123" }), { status: 200 });
      }
      return realFetch(input, init);
    });
    const portalRes = await api(
      "billing/portal",
      "POST",
      cookie,
      { returnPath: "/app" },
      undefined,
      { STRIPE_SECRET_KEY: "sk_test_123", STRIPE_PRO_PRICE_ID: "price_pro_monthly" },
    );
    expect(portalRes.status).toBe(200);
    expect(await portalRes.json()).toEqual({ url: "https://billing.stripe.com/p/session/bps_test_123" });
    vi.unstubAllGlobals();

    // Subscription deletion webhook cleanly reverts account back to Free
    const deletedEvent = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`,
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_test_xyz",
          customer: "cus_test_abc",
          status: "canceled",
        },
      },
    });
    const delSig = await signStripeHeader(deletedEvent, webhookSecret, Math.floor(Date.now() / 1000));
    const whDel = await worker.fetch(
      new Request(`${origin}/api/webhooks/stripe`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Stripe-Signature": delSig },
        body: deletedEvent,
      }),
      { ...baseEnv, STRIPE_WEBHOOK_SECRET: webhookSecret } as Env,
    );
    expect(whDel.status).toBe(200);

    const entAfterCancel = await (await api("account/entitlements", "GET", cookie)).json() as { planTier: string; status: string };
    expect(entAfterCancel.planTier).toBe("free");
    expect(entAfterCancel.status).toBe("active");
  });

  it("serves zero-install Streamable HTTP MCP JSON-RPC 2.0 at POST /api/mcp with scope enforcement", async () => {
    const mcpUser = `mcp-user-${crypto.randomUUID()}`;
    const cookie = await signCookie(mcpUser, "agent-dev@loomind.test");

    // Issue write token and read-only token
    const writeTokRes = await api("tokens", "POST", cookie, { name: "Cursor Write", scope: "maps:write" });
    expect(writeTokRes.status).toBe(201);
    const writeToken = ((await writeTokRes.json()) as { token: string }).token;

    const readTokRes = await api("tokens", "POST", cookie, { name: "Copilot Read", scope: "maps:read" });
    expect(readTokRes.status).toBe(201);
    const readToken = ((await readTokRes.json()) as { token: string }).token;

    // 1. initialize
    const initRes = await api("mcp", "POST", "", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    }, { Authorization: `Bearer ${writeToken}` });
    expect(initRes.status).toBe(200);
    const initJson = await initRes.json() as { result?: { serverInfo?: { name: string } } };
    expect(initJson.result?.serverInfo?.name).toBe("loomind-mcp");

    // 2. Notification without id returns 202 Accepted
    const notifRes = await api("mcp", "POST", "", {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }, { Authorization: `Bearer ${writeToken}` });
    expect(notifRes.status).toBe(202);

    // 3. tools/call -> loomind_create_map & loomind_apply_commands
    const createCall = await api("mcp", "POST", "", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "loomind_create_map",
        arguments: {
          title: "HTTP MCP Architecture",
          outlineMarkdown: "# HTTP MCP Architecture\n- Zero Install\n- Bearer Auth",
        },
      },
    }, { Authorization: `Bearer ${writeToken}` });
    expect(createCall.status).toBe(200);
    const createBody = await createCall.json() as { result: { content: Array<{ text: string }> } };
    const createdMap = JSON.parse(createBody.result.content[0].text) as { id: string; revision: number };
    expect(createdMap.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(createdMap.revision).toBe(1);

    // 4. Read-only token can read map, but fails on loomind_create_map
    const readCall = await api("mcp", "POST", "", {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "loomind_read_map",
        arguments: { mapId: createdMap.id },
      },
    }, { Authorization: `Bearer ${readToken}` });
    expect(readCall.status).toBe(200);
    const readBody = await readCall.json() as { result?: { content: Array<{ text: string }> } };
    expect(readBody.result?.content[0].text).toContain("HTTP MCP Architecture");

    const forbiddenWrite = await api("mcp", "POST", "", {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "loomind_create_map",
        arguments: { title: "Should Fail" },
      },
    }, { Authorization: `Bearer ${readToken}` });
    expect(forbiddenWrite.status).toBe(200);
    const forbiddenBody = await forbiddenWrite.json() as { error?: { code: number; message: string } };
    expect(forbiddenBody.error?.code).toBe(-32000);
  });

  it("permanently purges owned maps, workspaces, tokens, and session cookies on DELETE /api/account", async () => {
    const victimSub = `delete-me-${crypto.randomUUID()}`;
    const victimEmail = "erase-me@loomind.test";
    const cookie = await signCookie(victimSub, victimEmail);

    // Create a workspace, a mindmap, and an API token
    const wsRes = await api("workspaces", "POST", cookie, { name: "Doomed Space" });
    expect(wsRes.status).toBe(201);
    const ws = await wsRes.json() as { id: string };

    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    const putRes = await api(`mindmaps/${mapId}`, "PUT", cookie, doc, {
      [OWNER_HEADER]: victimSub,
      "If-Match": '"0"',
      "X-Loomind-Workspace": ws.id,
    });
    expect(putRes.status).toBe(200);

    const tokRes = await api("tokens", "POST", cookie, { name: "Doomed Token", scope: "maps:write" });
    expect(tokRes.status).toBe(201);
    const rawTok = ((await tokRes.json()) as { token: string }).token;

    // Wrong confirmation email is rejected with 400
    const badDel = await api("account", "DELETE", cookie, { confirmEmail: "wrong@loomind.test" });
    expect(badDel.status).toBe(400);

    // Exact confirmation email purges everything and clears cookies
    const goodDel = await api("account", "DELETE", cookie, { confirmEmail: victimEmail });
    expect(goodDel.status).toBe(200);
    expect(await goodDel.json()).toEqual({
      deleted: true,
      deletedMaps: 1,
      deletedWorkspaces: 1,
    });
    expect(goodDel.headers.getSetCookie().some((c) => c.startsWith("__Host-loomind-session=; Max-Age=0"))).toBe(true);

    // Token is immediately revoked/deleted (401 on /api/mcp)
    const afterMcp = await api("mcp", "POST", "", { jsonrpc: "2.0", id: 1, method: "ping" }, {
      Authorization: `Bearer ${rawTok}`,
    });
    expect(afterMcp.status).toBe(401);

    // D1 rows are completely gone
    const remainingMaps = await platform.env.DB.prepare("SELECT COUNT(*) AS count FROM mindmaps WHERE owner = ?").bind(victimSub).first<{ count: number }>();
    const remainingSpaces = await platform.env.DB.prepare("SELECT COUNT(*) AS count FROM workspaces WHERE owner = ?").bind(victimSub).first<{ count: number }>();
    expect(remainingMaps?.count).toBe(0);
    expect(remainingSpaces?.count).toBe(0);
  });
});
