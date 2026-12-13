import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { getPlatformProxy, unstable_readConfig, type PlatformProxy } from "wrangler";
import { createRichText, getTemplate } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import worker from "../worker/auth.js";
import { clearProviderCapabilityCache, summarizePromptTopic } from "../worker/ai-providers.js";
import { clearSearchCache } from "../worker/ai-search.js";
import { extractSheetsArrayJson } from "../worker/document-storage.js";
import { DRAFT_LIMIT, LIVE_HEADER, OWNER_HEADER, type LiveCheckpoint } from "../src/drafts/shared.js";
import { captureMetrics } from "./fixtures/metrics.js";

const origin = "https://loomind.test";
const client = "unit-test.apps.googleusercontent.com";
const tokenKey = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(tokenKey.publicKey), alg: "RS256", kid: "fixture" };
let platform: PlatformProxy<Env>;
let env: Env;
const used = new Set<string>();
const proModel = vi.fn(async (_url: string, _init?: RequestInit) => new Response([
  `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: '{"title":"Pro Plan","recommendedStructure":"mindmap","recommendedPalette":"aurora","root":{"title":"Pro Plan","children":[{"title":"Pillar 1"}]}}' })}\n\n`,
  `event: response.completed\ndata: {}\n\n`,
].join(""), { headers: { "Content-Type": "text/event-stream" } }));

async function request(path: string, method = "GET", cookie = "", body?: unknown, headers?: Record<string, string>) {
  return worker.fetch(new Request(`${origin}/api/${path}`, {
    method, headers: { Origin: origin, Cookie: cookie, ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}

async function challenge() {
  const response = await request("auth/challenge", "POST");
  expect(response.status).toBe(200);
  return { nonce: (await response.json() as { nonce: string }).nonce, cookie: response.headers.getSetCookie()[0].split(";")[0] };
}

function googleToken(nonce: string, sub: string, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ nonce, sub, email: `${sub}@example.test`, email_verified: true, aud: client, iss: "https://accounts.google.com", iat: now, exp: now + 300, ...overrides })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" }).sign(tokenKey.privateKey);
}

async function login(owner: string) {
  const item = await challenge();
  const result = await request("auth/google", "POST", item.cookie, { credential: await googleToken(item.nonce, owner), turnstileToken: crypto.randomUUID() });
  expect(result.status).toBe(200);
  return result.headers.getSetCookie()[0].split(";")[0];
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({ configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)), persist: false, remoteBindings: false });
  const migration = await readFile(new URL("../migrations/0001_account_drafts.sql", import.meta.url), "utf8");
  await platform.env.DB.prepare(migration).run();
  await platform.env.DB.prepare(migration).run();
  const legacyDocument = getTemplate("blank-organic").create();
  await platform.env.DB.prepare("INSERT INTO account_drafts (owner, revision, document) VALUES (?, ?, ?)")
    .bind("legacy", 3, JSON.stringify(legacyDocument)).run();
  const mindmapsMigration = await readFile(new URL("../migrations/0002_mindmaps.sql", import.meta.url), "utf8");
  for (const statement of mindmapsMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const cleanupMigration = await readFile(new URL("../migrations/0003_remove_account_drafts.sql", import.meta.url), "utf8");
  await platform.env.DB.prepare(cleanupMigration).run();
  const collaborationMigration = await readFile(new URL("../migrations/0004_collaboration.sql", import.meta.url), "utf8");
  for (const statement of collaborationMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const aiUsageMigration = await readFile(new URL("../migrations/0005_ai_usage.sql", import.meta.url), "utf8");
  for (const statement of aiUsageMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const revisionsMigration = await readFile(new URL("../migrations/0006_mindmap_revisions.sql", import.meta.url), "utf8");
  for (const statement of revisionsMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const collabMigration = await readFile(new URL("../migrations/0007_mindmap_collab.sql", import.meta.url), "utf8");
  for (const statement of collabMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const aiChatMigration = await readFile(new URL("../migrations/0008_ai_chat.sql", import.meta.url), "utf8");
  for (const statement of aiChatMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const sidebarMigration = await readFile(new URL("../migrations/0009_workspace_sidebar_orders.sql", import.meta.url), "utf8");
  await platform.env.DB.prepare(sidebarMigration).run();
  const legacyOrder = JSON.stringify(["shared", "personal"]);
  await platform.env.DB.prepare("INSERT INTO workspace_sidebar_orders (subject, space_order) VALUES (?, ?)").bind("legacy", legacyOrder).run();
  const blocksMigration = await readFile(new URL("../migrations/0010_mindmap_document_blocks.sql", import.meta.url), "utf8");
  for (const statement of blocksMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  await platform.env.DB.prepare(await readFile(new URL("../migrations/0011_public_view_links.sql", import.meta.url), "utf8")).run();
  const reviewsMigration = await readFile(new URL("../migrations/0012_node_reviews.sql", import.meta.url), "utf8");
  for (const statement of reviewsMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const checkpoints = await readFile(new URL("../migrations/0013_live_checkpoints.sql", import.meta.url), "utf8");
  for (const statement of checkpoints.split(";").map((part) => part.trim()).filter(Boolean)) await platform.env.DB.prepare(statement).run();
  const templatesMigration = await readFile(new URL("../migrations/0014_workspace_templates.sql", import.meta.url), "utf8");
  for (const statement of templatesMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const memberEmailsMigration = await readFile(new URL("../migrations/0015_member_emails.sql", import.meta.url), "utf8");
  for (const statement of memberEmailsMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const collabRoomIndex = await readFile(new URL("../migrations/0016_collab_room_index.sql", import.meta.url), "utf8");
  for (const statement of collabRoomIndex.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const directInvitesMigration = await readFile(new URL("../migrations/0017_direct_invites.sql", import.meta.url), "utf8");
  for (const statement of directInvitesMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const indexesMigration = await readFile(new URL("../migrations/0018_indexes_and_constraints.sql", import.meta.url), "utf8");
  for (const statement of indexesMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const trashMilestonesMigration = await readFile(new URL("../migrations/0019_trash_and_milestones.sql", import.meta.url), "utf8");
  for (const statement of trashMilestonesMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const apiTokensMigration = await readFile(new URL("../migrations/0020_api_tokens.sql", import.meta.url), "utf8");
  for (const statement of apiTokensMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const knowledgeMigration = await readFile(new URL("../migrations/0021_knowledge_index_and_links.sql", import.meta.url), "utf8");
  for (const statement of knowledgeMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const mediaMigration = await readFile(new URL("../migrations/0022_media_assets.sql", import.meta.url), "utf8");
  for (const statement of mediaMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const publicControlsMigration = await readFile(new URL("../migrations/0023_public_link_controls.sql", import.meta.url), "utf8");
  for (const statement of publicControlsMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const presenceReviewsMigration = await readFile(new URL("../migrations/0024_review_notifications_and_presence.sql", import.meta.url), "utf8");
  for (const statement of presenceReviewsMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const plansMigration = await readFile(new URL("../migrations/0025_account_plans.sql", import.meta.url), "utf8");
  for (const statement of plansMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  await platform.env.DB.prepare("INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('voice:user:legacy', '2026-12-01', 'free', 3), ('voice:app', '2026-12-01', 'free', 3), ('sub:keep-me', '2026-12-01', 'pro', 2), ('search:tavily', '2026-12-01', 'pro', 4)").run();
  const cleanupMediaVoiceMigration = await readFile(new URL("../migrations/0026_cleanup_media_and_voice.sql", import.meta.url), "utf8");
  for (const statement of cleanupMediaVoiceMigration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(statement).run();
  }
  const storagePerfMigration = await readFile(new URL("../migrations/0027_storage_perf_and_reliability.sql", import.meta.url), "utf8");
  const splitSql = (sql: string): string[] => {
    const out: string[] = [];
    let current = "";
    let inTrigger = false;
    for (const rawLine of sql.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("--")) continue;
      current = current ? `${current}\n${rawLine}` : rawLine;
      if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) inTrigger = true;
      if (inTrigger) {
        if (/\bEND\s*;\s*$/i.test(line)) {
          out.push(current.trim().replace(/;$/, ""));
          current = "";
          inTrigger = false;
        }
      } else if (line.endsWith(";")) {
        out.push(current.trim().replace(/;$/, ""));
        current = "";
      }
    }
    if (current.trim()) out.push(current.trim().replace(/;$/, ""));
    return out;
  };
  for (const statement of splitSql(storagePerfMigration)) {
    await platform.env.DB.prepare(statement).run();
  }
  const maintenanceIndexesMigration = await readFile(new URL("../migrations/0028_maintenance_indexes.sql", import.meta.url), "utf8");
  for (const statement of splitSql(maintenanceIndexesMigration)) {
    await platform.env.DB.prepare(statement).run();
  }
  const teamCollabMigration = await readFile(new URL("../migrations/0030_team_collab_activity_and_author_email.sql", import.meta.url), "utf8");
  for (const statement of splitSql(teamCollabMigration)) {
    await platform.env.DB.prepare(statement).run();
  }
  const publicDisclosureMigration = await readFile(new URL("../migrations/0031_public_disclosure_and_copy.sql", import.meta.url), "utf8");
  for (const statement of splitSql(publicDisclosureMigration)) {
    await platform.env.DB.prepare(statement).run();
  }
  expect(await platform.env.DB.prepare("SELECT COUNT(*) AS count FROM ai_usage_daily WHERE bucket_key LIKE 'voice:%'").first<number>("count")).toBe(0);
  expect(await platform.env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'sub:keep-me' AND day_utc = '2026-12-01'").first<number>("request_count")).toBe(2);
  expect(await platform.env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'search:tavily' AND day_utc = '2026-12-01'").first<number>("request_count")).toBe(4);
  await platform.env.DB.prepare("DELETE FROM ai_usage_daily").run();
  expect(await platform.env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'mindmap_media_%'").all()).toMatchObject({ results: [] });
  expect(await platform.env.DB.prepare("SELECT space_order FROM workspace_sidebar_orders WHERE subject = ?").bind("legacy").first("space_order")).toBe(legacyOrder);
  expect(await platform.env.DB.prepare("SELECT revision, document, workspace_id AS workspaceId FROM mindmaps WHERE owner = ?")
    .bind("legacy").first()).toEqual({ revision: 3, document: JSON.stringify(legacyDocument), workspaceId: null });
  env = { ...platform.env, AUTH_ORIGIN: origin, GOOGLE_CLIENT_ID: client, TURNSTILE_SITE_KEY: "test-site", TURNSTILE_SECRET: "test-widget-secret", SESSION_SECRET: "test-only-session-secret-not-for-production" };
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [publicKey] });
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      const body = init?.body as URLSearchParams;
      expect(body.get("secret")).toBe(env.TURNSTILE_SECRET);
      const token = body.get("response")!;
      const success = !used.has(token) && token !== "expired";
      used.add(token);
      return Response.json({ success, hostname: token === "wrong-host" ? "other.test" : "loomind.test", action: token === "wrong-action" ? "contact" : "google_login" });
    }
    const host = new URL(input instanceof Request ? input.url : url).hostname;
    if (host === "pro-llm.test") return proModel(url, init);
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") return realFetch(input, init);
    throw new Error("Unexpected outbound request during isolated test");
  });
}, 30_000);

afterAll(async () => { vi.unstubAllGlobals(); await platform?.dispose(); });

describe("Worker login (fixture Google JWKS and mock Siteverify)", () => {
  it("issues a signed, private session and clears both cookies at logout", async () => {
    const item = await challenge();
    const body = { credential: await googleToken(item.nonce, "alice"), turnstileToken: "single-use" };
    const response = await request("auth/google", "POST", item.cookie, body);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const [session, clearedChallenge] = response.headers.getSetCookie();
    expect(session).toMatch(/__Host-loomind-session=.*HttpOnly; Secure; SameSite=Strict/);
    expect(clearedChallenge).toContain("Max-Age=0");
    const pair = session.split(";")[0];
    expect((await (await request("auth/session", "GET", pair)).json() as { user: { id: string } | null }).user?.id).toBe("alice");
    expect((await (await request("auth/session", "GET", pair + "broken")).json() as { user: unknown }).user).toBeNull();
    expect((await request("auth/google", "POST", item.cookie, body)).status).toBe(403);
    const logout = await request("auth/logout", "POST", pair);
    expect(logout.headers.getSetCookie().filter(value => value.includes("Max-Age=0"))).toHaveLength(2);
    expect((await (await request("auth/session")).json() as { user: unknown }).user).toBeNull();
  });
  it.each(["wrong-host", "wrong-action", "expired"])("rejects Siteverify result: %s", async token => {
    const item = await challenge();
    const response = await request("auth/google", "POST", item.cookie, { credential: await googleToken(item.nonce, "alice"), turnstileToken: token });
    expect(response.status).toBe(403);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  });
  it.each([{ aud: "other" }, { nonce: "wrong" }, { iss: "other" }, { exp: 1 }, { email_verified: false }, { azp: "other" }])("rejects invalid Google claims %o", async claims => {
    const item = await challenge();
    expect((await request("auth/google", "POST", item.cookie, { credential: await googleToken(item.nonce, "alice", claims), turnstileToken: crypto.randomUUID() })).status).toBe(401);
  });
  it("requires a same-origin challenge and fails closed without the provider configuration", async () => {
    expect((await request("auth/challenge", "POST", "", undefined, { Origin: "https://other.test" })).status).toBe(403);
    expect((await request("auth/google", "POST", "", {})).status).toBe(401);
    const missing = await worker.fetch(new Request(`${origin}/api/auth/challenge`, { method: "POST", headers: { Origin: origin } }), { ...env, TURNSTILE_SECRET: "" });
    expect(missing.status).toBe(503);
  });
});

describe("collaboration API (signed sessions and local D1)", () => {
  async function share(cookie: string, type: "workspace" | "mindmap", resourceId: string, role: "editor" | "viewer") {
    const response = await request("shares", "POST", cookie, { type, resourceId, role });
    expect(response.status).toBe(201);
    const created = await response.json() as { id: string; token: string; role: "editor" | "viewer"; expiresAt: string };
    expect(created.role).toBe(role);
    return created;
  }

  it("limits template publishing and copies to the correct team and starts copies with their own history", async () => {
    const owner = await login("template-host"), editor = await login("template-author"), viewer = await login("template-reader"), outsider = await login("other-team");
    const space = await (await request("workspaces", "POST", owner, { name: "Template studio" })).json() as { id: string };
    const other = await (await request("workspaces", "POST", outsider, { name: "Other studio" })).json() as { id: string };
    const list = `workspaces/${space.id}/templates`, source = crypto.randomUUID(), personal = crypto.randomUUID();
    const original = getTemplate("blank-organic").create();
    const headers = { [OWNER_HEADER]: "template-host", "If-Match": '"0"' };
    expect((await request(`mindmaps/${source}`, "PUT", owner, original, { ...headers, "X-Loomind-Workspace": space.id })).status).toBe(200);
    expect((await request(`mindmaps/${personal}`, "PUT", owner, original, headers)).status).toBe(200);
    const writers = await share(owner, "workspace", space.id, "editor"), readers = await share(owner, "workspace", space.id, "viewer");
    expect((await request(`invites/${writers.token}/accept`, "POST", editor)).status).toBe(200);
    expect((await request(`invites/${readers.token}/accept`, "POST", viewer)).status).toBe(200);
    expect((await request(list, "GET")).status).toBe(401); expect((await request(list, "GET", outsider)).status).toBe(404);
    expect((await request(list, "POST", viewer, { mindmapId: source })).status).toBe(403);
    expect((await request(list, "POST", owner, { mindmapId: personal })).status).toBe(404);
    expect((await request(list, "POST", editor, { mindmapId: source }, { Origin: "https://unrelated.example" })).status).toBe(403);
    const published = await request(list, "POST", editor, { mindmapId: source }); expect(published.status).toBe(201);
    const { id } = await published.json() as { id: string };
    const catalog = await (await request(list, "GET", viewer)).json() as Record<string, unknown>[];
    expect(catalog).toHaveLength(1); expect(catalog[0].id).toBe(id); expect(catalog[0]).not.toHaveProperty("document");
    expect((await request(`workspaces/${other.id}/templates/${id}/copies`, "POST", outsider, {})).status).toBe(404);
    expect((await request(`${list}/${id}/copies`, "POST", viewer, {})).status).toBe(403);
    expect((await request(`${list}/${id}`, "DELETE", viewer)).status).toBe(403);
    expect((await request(`mindmaps/${source}`, "DELETE", owner, undefined, { [OWNER_HEADER]: "template-host" })).status).toBe(200);
    const copy = await request(`${list}/${id}/copies`, "POST", editor, {}); expect(copy.status).toBe(201);
    const copied = await copy.json() as { id: string; workspaceId: string }; expect(copied.id).not.toBe(source); expect(copied.workspaceId).toBe(space.id);
    expect((await request(`${list}/${id}`, "DELETE", owner)).status).toBe(200);
    expect((await request(`${list}/${id}/copies`, "POST", editor, {})).status).toBe(404);
    const readHeaders = { [OWNER_HEADER]: "template-author" };
    expect(await (await request(`mindmaps/${copied.id}`, "GET", editor, undefined, readHeaders)).json()).toMatchObject({ revision: 1, document: original });
    expect(await (await request(`mindmaps/${copied.id}/revisions`, "GET", editor, undefined, readHeaders)).json()).toMatchObject([{ revision: 1, savedBy: "template-author" }]);
  });

  it("keeps ownership and revision while granting workspace editors and viewers distinct rights", async () => {
    const alice = await login("space-owner");
    const bob = await login("space-editor");
    const carol = await login("space-viewer");
    const outsider = await login("space-outsider");
    expect((await request("workspaces", "POST", "", { name: "Denied" })).status).toBe(401);
    expect((await request("workspaces", "POST", alice, { name: "Denied" }, { Origin: "https://other.test" })).status).toBe(403);
    const created = await request("workspaces", "POST", alice, { name: "  产品团队  " });
    expect(created.status).toBe(201);
    const workspace = await created.json() as { id: string; name: string; role: string; createdAt: string; memberCount: number };
    expect(workspace).toMatchObject({ name: "产品团队", role: "owner", memberCount: 0 });
    expect((await (await request("workspaces", "GET", alice)).json())).toEqual([workspace]);
    expect((await (await request("workspaces", "GET", bob)).json())).toEqual([]);

    const doc = getTemplate("blank-organic").create();
    const first = "33333333-3333-4333-8333-333333333333";
    const second = "44444444-4444-4444-8444-444444444444";
    const aliceHeader = { [OWNER_HEADER]: "space-owner", "If-Match": '"0"' };
    expect((await request("mindmaps/" + first, "PUT", alice, doc, aliceHeader)).status).toBe(200);
    expect((await request("mindmaps/" + first, "PUT", alice, doc, { ...aliceHeader, "If-Match": '"1"' })).status).toBe(200);
    expect((await request("workspaces/" + workspace.id + "/mindmaps", "POST", alice, { mindmapId: first })).status).toBe(200);
    expect(await env.DB.prepare("SELECT revision, workspace_id AS workspaceId FROM mindmaps WHERE id = ?").bind(first).first())
      .toMatchObject({ revision: 2, workspaceId: workspace.id });

    const editorInvite = await share(alice, "workspace", workspace.id, "editor");
    const viewerInvite = await share(alice, "workspace", workspace.id, "viewer");
    expect((await request("invites/" + editorInvite.token + "/accept", "POST", bob)).status).toBe(200);
    expect((await request("invites/" + viewerInvite.token + "/accept", "POST", carol)).status).toBe(200);
    expect((await (await request("workspaces", "GET", alice)).json())).toMatchObject([{ id: workspace.id, role: "owner", memberCount: 2 }]);
    expect((await (await request("workspaces", "GET", bob)).json())).toMatchObject([{ id: workspace.id, role: "editor", memberCount: 2 }]);
    expect((await (await request("workspaces", "GET", carol)).json())).toMatchObject([{ id: workspace.id, role: "viewer", memberCount: 2 }]);
    const bobMaps = await (await request("mindmaps", "GET", bob, undefined, { [OWNER_HEADER]: "space-editor" })).json() as { id: string; access: string; workspaceId: string; revision: number }[];
    expect(bobMaps).toMatchObject([{ id: first, access: "editor", workspaceId: workspace.id, revision: 2 }]);
    const carolMaps = await (await request("mindmaps", "GET", carol, undefined, { [OWNER_HEADER]: "space-viewer" })).json() as { id: string; access: string }[];
    expect(carolMaps).toMatchObject([{ id: first, access: "viewer" }]);
    expect(await (await request("mindmaps/" + first, "GET", carol, undefined, { [OWNER_HEADER]: "space-viewer" })).json())
      .toMatchObject({ revision: 2 });
    expect((await request("mindmaps/" + first, "PUT", carol, doc, { [OWNER_HEADER]: "space-viewer", "If-Match": '"2"' })).status).toBe(403);
    expect((await request("mindmaps/" + second, "PUT", carol, doc, {
      [OWNER_HEADER]: "space-viewer", "If-Match": '"0"', "X-Loomind-Workspace": workspace.id,
    })).status).toBe(403);
    expect((await request("mindmaps/" + second, "PUT", outsider, doc, {
      [OWNER_HEADER]: "space-outsider", "If-Match": '"0"', "X-Loomind-Workspace": workspace.id,
    })).status).toBe(403);
    expect((await request("workspaces/" + workspace.id + "/mindmaps", "POST", carol, { mindmapId: first })).status).toBe(403);
    expect((await request("mindmaps/" + first, "DELETE", bob, undefined, { [OWNER_HEADER]: "space-editor" })).status).toBe(404);

    const edited = { ...doc, sheets: [{ ...doc.sheets[0], title: "协作修改" }] };
    expect(await (await request("mindmaps/" + first, "PUT", bob, edited, {
      [OWNER_HEADER]: "space-editor", "If-Match": '"2"',
    })).json()).toEqual({ revision: 3 });
    expect((await request("mindmaps/" + first, "PUT", bob, doc, {
      [OWNER_HEADER]: "space-editor", "If-Match": '"2"',
    })).status).toBe(409);
    const directEditor = await share(alice, "mindmap", first, "editor");
    expect((await request("invites/" + directEditor.token + "/accept", "POST", carol)).status).toBe(200);
    const promoted = await (await request("mindmaps", "GET", carol, undefined,
      { [OWNER_HEADER]: "space-viewer" })).json() as { id: string; access: string }[];
    expect(promoted.find((item) => item.id === first)?.access).toBe("editor");
    expect((await request("mindmaps/" + first, "PUT", carol, edited, {
      [OWNER_HEADER]: "space-viewer", "If-Match": '"3"',
    })).status).toBe(200);
    expect((await request("mindmaps/" + second, "PUT", bob, doc, {
      [OWNER_HEADER]: "space-editor", "If-Match": '"0"', "X-Loomind-Workspace": workspace.id,
    })).status).toBe(200);
    expect((await request("workspaces/" + workspace.id + "/mindmaps", "POST", bob, { mindmapId: second })).status).toBe(200);
    expect((await request("workspaces/" + workspace.id + "/mindmaps", "POST", alice, { mindmapId: second })).status).toBe(404);
    const aliceMaps = await (await request("mindmaps", "GET", alice, undefined, { [OWNER_HEADER]: "space-owner" })).json() as { id: string; access: string }[];
    expect(aliceMaps.find((item) => item.id === second)?.access).toBe("editor");
    expect((await request("mindmaps/" + second, "DELETE", alice, undefined, { [OWNER_HEADER]: "space-owner" })).status).toBe(404);
    expect((await request("mindmaps/" + second, "DELETE", bob, undefined, { [OWNER_HEADER]: "space-editor" })).status).toBe(200);
    expect((await (await request("mindmaps", "GET", outsider, undefined, { [OWNER_HEADER]: "space-outsider" })).json())).toEqual([]);
    expect(await (await request("mindmaps/" + first, "GET", outsider, undefined, { [OWNER_HEADER]: "space-outsider" })).json())
      .toEqual({ revision: 0, document: null });
  });

  it("persists sidebar order per account, including viewer memberships, without changing workspace permissions", async () => {
    const owner = await login("order-owner");
    const viewer = await login("order-viewer");
    const ownerHeader = { [OWNER_HEADER]: "order-owner" };
    const viewerHeader = { [OWNER_HEADER]: "order-viewer" };
    const { id } = await (await request("workspaces", "POST", owner, { name: "Team" })).json() as { id: string };
    const { id: secondId } = await (await request("workspaces", "POST", owner, { name: "Ops" })).json() as { id: string };
    const path = "workspaces/order";
    const ownerOrder = [secondId, id];
    const viewerOrder = [id];
    expect(await (await request(path, "GET", owner, undefined, ownerHeader)).json()).toEqual([]);
    expect((await request(path, "PUT", "", ownerOrder, ownerHeader)).status).toBe(401);
    expect((await request(path, "PUT", owner, ownerOrder, { ...ownerHeader, Origin: "https://other.test" })).status).toBe(403);
    expect((await request(path, "PUT", viewer, ownerOrder, ownerHeader)).status).toBe(403);
    expect((await request(path, "PUT", viewer, viewerOrder, viewerHeader)).status).toBe(409);
    const invite = await share(owner, "workspace", id, "viewer");
    expect((await request("invites/" + invite.token + "/accept", "POST", viewer)).status).toBe(200);
    expect((await request(path, "PUT", owner, ownerOrder, ownerHeader)).status).toBe(200);
    expect(await (await request(path, "GET", viewer, undefined, viewerHeader)).json()).toEqual([]);
    expect((await request(path, "PUT", viewer, viewerOrder, viewerHeader)).status).toBe(200);
    for (const invalid of [["shared"], ["personal"], [id, id], ["not-a-uuid"], [1]]) {
      expect((await request(path, "PUT", viewer, invalid, viewerHeader)).status).toBe(400);
    }
    expect(await (await request(path, "GET", viewer, undefined, viewerHeader)).json()).toEqual(viewerOrder);
    expect(await (await request(path, "GET", owner, undefined, ownerHeader)).json()).toEqual(ownerOrder);
    expect(await (await request("workspaces", "GET", viewer)).json()).toMatchObject([{ id, role: "viewer", memberCount: 1 }]);
    // Legacy payloads that still include both personal and shared remain accepted for zero-downtime deploys.
    const legacy = ["personal", id, "shared"];
    expect((await request(path, "PUT", owner, legacy, ownerHeader)).status).toBe(200);
    expect(await (await request(path, "GET", owner, undefined, ownerHeader)).json()).toEqual(legacy);
    const revised = [id, secondId];
    expect((await request(path, "PUT", owner, revised, ownerHeader)).status).toBe(200);
    expect(await (await request(path, "GET", owner, undefined, ownerHeader)).json()).toEqual(revised);
  });

  it("rechecks workspace access to collaboration and chat reads without changing their distinct denial responses", async () => {
    const workspaceId = crypto.randomUUID();
    const mapId = crypto.randomUUID();
    const workspaceOwner = "poll-workspace-owner";
    const viewer = "poll-workspace-viewer";
    const ownerCookie = await login(workspaceOwner);
    const viewerCookie = await login(viewer);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO workspaces (id, owner, name) VALUES (?, ?, 'Team')").bind(workspaceId, workspaceOwner),
      env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, workspace_id) VALUES (?, 'map-creator', 'Map', 1, ?, ?)")
        .bind(mapId, JSON.stringify(getTemplate("blank-organic").create()), workspaceId),
      env.DB.prepare("INSERT INTO workspace_members (workspace_id, subject, role) VALUES (?, ?, 'viewer')").bind(workspaceId, viewer),
    ]);
    expect((await request(`mindmaps/${mapId}/ai-chat`, "POST", ownerCookie, {
      messages: [{ id: "shared-note", role: "user", content: "Team note" }],
    }, { [OWNER_HEADER]: workspaceOwner })).status).toBe(200);

    async function readMetadata(id: string, subject: string, cookie: string) {
      const read = (path: string) => request(`mindmaps/${id}/${path}`, "GET", cookie, undefined, { [OWNER_HEADER]: subject });
      const [poll, chat] = await Promise.all([read("collab"), read("ai-chat")]);
      const { messages } = await chat.json() as { messages: { id: string }[] };
      return { poll: poll.status, chat: chat.status, messageIds: messages.map(({ id }) => id) };
    }

    const allowed = { poll: 200, chat: 200, messageIds: ["shared-note"] };
    expect(await readMetadata(mapId, workspaceOwner, ownerCookie)).toEqual(allowed);
    expect(await readMetadata(mapId, viewer, viewerCookie)).toEqual(allowed);
    await env.DB.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND subject = ?").bind(workspaceId, viewer).run();
    const denied = { poll: 404, chat: 200, messageIds: [] };
    expect(await readMetadata(mapId, viewer, viewerCookie)).toEqual(denied);
    expect(await readMetadata(crypto.randomUUID(), viewer, viewerCookie)).toEqual(denied);
  });

  it("stores only invitation hashes, enforces revocation and expiry, and never downgrades a member", async () => {
    const alice = await login("share-owner");
    const bob = await login("share-member");
    const carol = await login("share-pending");
    const mapId = "55555555-5555-4555-8555-555555555555";
    const doc = getTemplate("blank-organic").create();
    expect((await request("mindmaps/" + mapId, "PUT", alice, doc, { [OWNER_HEADER]: "share-owner", "If-Match": '"0"' })).status).toBe(200);
    const viewerInvite = await share(alice, "mindmap", mapId, "viewer");
    const stored = await env.DB.prepare("SELECT token_hash AS tokenHash FROM share_invites WHERE id = ?")
      .bind(viewerInvite.id).first<{ tokenHash: string }>();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(viewerInvite.token)));
    expect(stored?.tokenHash).toBe(Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""));
    expect(stored?.tokenHash).not.toBe(viewerInvite.token);
    expect(await (await request("invites/" + viewerInvite.token)).json())
      .toMatchObject({ type: "mindmap", id: mapId, role: "viewer", expiresAt: viewerInvite.expiresAt });
    const listed = await (await request("shares?type=mindmap&resourceId=" + mapId, "GET", alice)).json();
    expect(listed).toMatchObject([{ id: viewerInvite.id, role: "viewer" }]);
    expect(JSON.stringify(listed)).not.toContain(viewerInvite.token);
    expect((await request("shares?type=mindmap&resourceId=" + mapId, "GET", bob)).status).toBe(404);
    expect((await request("shares", "POST", bob, { type: "mindmap", resourceId: mapId, role: "editor" })).status).toBe(404);
    expect((await request("shares", "POST", alice, { type: "mindmap", resourceId: mapId, role: "editor" },
      { Origin: "https://other.test" })).status).toBe(403);
    expect((await request("invites/" + viewerInvite.token + "/accept", "POST", bob,
      undefined, { Origin: "https://other.test" })).status).toBe(403);
    expect((await request("invites/" + viewerInvite.token + "/accept", "POST", bob)).status).toBe(200);
    expect((await request("mindmaps/" + mapId, "PUT", bob, doc,
      { [OWNER_HEADER]: "share-member", "If-Match": '"1"' })).status).toBe(403);
    const editorInvite = await share(alice, "mindmap", mapId, "editor");
    expect((await request("invites/" + editorInvite.token + "/accept", "POST", bob)).status).toBe(200);
    expect((await request("invites/" + viewerInvite.token + "/accept", "POST", bob)).status).toBe(200);
    const bobMaps = await (await request("mindmaps", "GET", bob, undefined, { [OWNER_HEADER]: "share-member" })).json() as { id: string; access: string }[];
    expect(bobMaps.find((item) => item.id === mapId)?.access).toBe("editor");
    expect((await request("mindmaps/" + mapId, "PUT", bob, doc,
      { [OWNER_HEADER]: "share-member", "If-Match": '"1"' })).status).toBe(200);

    const revoked = await share(alice, "mindmap", mapId, "viewer");
    expect((await request("shares/" + revoked.id, "DELETE", bob)).status).toBe(404);
    expect((await request("shares/" + revoked.id, "DELETE", alice, undefined,
      { Origin: "https://other.test" })).status).toBe(403);
    expect((await request("shares/" + revoked.id, "DELETE", alice)).status).toBe(200);
    expect((await request("invites/" + revoked.token)).status).toBe(404);
    expect((await request("invites/" + revoked.token + "/accept", "POST", carol)).status).toBe(404);
    const expired = await share(alice, "mindmap", mapId, "viewer");
    await env.DB.prepare("UPDATE share_invites SET expires_at = ? WHERE id = ?").bind(Date.now() - 1, expired.id).run();
    expect((await request("invites/" + expired.token)).status).toBe(404);
    expect((await request("invites/" + expired.token + "/accept", "POST", carol)).status).toBe(404);
    expect((await request("mindmaps/" + mapId, "DELETE", alice, undefined,
      { [OWNER_HEADER]: "share-owner", Origin: "https://other.test" })).status).toBe(403);
    expect((await request("mindmaps/" + mapId, "DELETE", alice, undefined, { [OWNER_HEADER]: "share-owner" })).status).toBe(200);
    expect((await (await request("mindmaps", "GET", bob, undefined, { [OWNER_HEADER]: "share-member" })).json())).toEqual([]);
    expect(await env.DB.prepare("SELECT count(*) AS count FROM mindmap_members WHERE mindmap_id = ?").bind(mapId).first())
      .toMatchObject({ count: 0 });
  });
});

describe("mindmaps API (local workerd D1)", () => {
  it("publishes only the current map and invalidates a revoked read link even on a conditional read", async () => {
    const owner = "public-map-owner";
    const ownerSession = await login(owner);
    const editor = "public-map-editor";
    const editorSession = await login(editor);
    const mapId = crypto.randomUUID();
    const path = `mindmaps/${mapId}`;
    const manage = `${path}/public-link`;
    const view = `public-maps/${mapId}`;
    const doc = getTemplate("blank-organic").create();
    doc.deletedIds.push("discarded-topic");
    doc.assets.orphan = { resourceId: "orphan", mimeType: "image/png", width: 1, height: 1, sha256: "unused", dataBase64: "cHJpdmF0ZQ==" };
    const headers = { [OWNER_HEADER]: owner };
    expect((await request(path, "PUT", ownerSession, doc, { ...headers, "If-Match": '"0"' })).status).toBe(200);
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, 'editor')").bind(mapId, editor).run();
    expect(await (await request(manage, "GET", ownerSession)).json()).toEqual({ token: null });
    expect((await request(manage, "PUT", editorSession)).status).toBe(404);
    expect((await request(manage, "PUT")).status).toBe(401);
    expect((await request(manage, "PUT", ownerSession, undefined, { Origin: "https://other.test" })).status).toBe(403);
    const enabled = await request(manage, "PUT", ownerSession);
    expect(enabled.status).toBe(200);
    const { token } = await enabled.json() as { token: string };
    expect(typeof token).toBe("string");
    expect(await (await request(manage, "GET", ownerSession)).json()).toEqual({ token });
    expect(await (await request(manage, "PUT", ownerSession)).json()).toEqual({ token });
    const bearer = { Authorization: `Bearer ${token}` };
    const first = await request(view, "GET", "", undefined, bearer);
    const firstEtag = first.headers.get("ETag") ?? "";
    expect(firstEtag).toMatch(/^"1-all-[0-9a-f-]{8}"$/);
    expect(first.headers.get("Cache-Control")).toContain("no-store");
    expect(await first.json()).toEqual({ revision: 1, document: { ...doc, deletedIds: [], assets: {} } });
    const unchanged = { ...bearer, "If-None-Match": firstEtag };
    expect((await request(view, "GET", "", undefined, unchanged)).status).toBe(304);
    expect((await request(view)).status).toBe(404);
    expect((await request(`public-maps/${crypto.randomUUID()}`, "GET", "", undefined, bearer)).status).toBe(404);
    expect((await request(view, "PUT", "", doc, bearer)).status).toBe(405);
    expect((await request(`${path}/revisions`, "GET", "", undefined, bearer)).status).toBe(401);
    expect((await request(manage, "DELETE", editorSession)).status).toBe(404);
    expect((await request(manage, "DELETE", ownerSession)).status).toBe(200);
    expect((await request(view, "GET", "", undefined, unchanged)).status).toBe(404);
    const renewed = await (await request(manage, "PUT", ownerSession)).json() as { token: string };
    expect(renewed.token).not.toBe(token);
    expect((await request(view, "GET", "", undefined, bearer)).status).toBe(404);
    expect((await request(view, "GET", "", undefined, { Authorization: `Bearer ${renewed.token}` })).status).toBe(200);
  });

  it("keeps node discussions separate from the map, scopes them to members and enforces the owner's reviewer setting", async () => {
    const mapId = crypto.randomUUID();
    const otherId = crypto.randomUUID();
    const map = `mindmaps/${mapId}`;
    const path = `${map}/comments`;
    const owner = await login("review-author");
    const guest = await login("review-viewer");
    const editor = await login("review-editor");
    const outsider = await login("review-outsider");
    const as = (name: string) => ({ [OWNER_HEADER]: `review-${name}` });
    const doc = getTemplate("reading-notes").create();
    const first = { sheetId: "sheet-book", topicId: "book-1", body: "  Verify the quote.  " };
    for (const id of [mapId, otherId]) expect((await request(`mindmaps/${id}`, "PUT", owner, doc, { ...as("author"), "If-Match": '"0"' })).status).toBe(200);
    await env.DB.prepare("INSERT INTO mindmap_members(mindmap_id,subject,role) VALUES (?, 'review-viewer','viewer'), (?, 'review-editor','editor')").bind(mapId, mapId).run();
    expect((await request(path, "GET")).status).toBe(401);
    expect((await request(path, "GET", outsider, undefined, as("outsider"))).status).toBe(404);
    expect((await request(path, "GET", guest, undefined, as("author"))).status).toBe(403);
    expect(await (await request(path, "GET", guest, undefined, as("viewer"))).json()).toMatchObject({ access: "viewer", viewersCanComment: false, threads: [] });
    expect((await request(path, "POST", guest, first, as("viewer"))).status).toBe(403);
    expect((await request(path, "PATCH", editor, { viewersCanComment: true }, as("editor"))).status).toBe(403);
    expect((await request(path, "PATCH", owner, { viewersCanComment: true }, { ...as("author"), Origin: "https://elsewhere.test" })).status).toBe(403);
    expect((await request(path, "PATCH", owner, { viewersCanComment: true }, as("author"))).status).toBe(200);
    expect((await request(path, "POST", guest, { ...first, topicId: "not-on-this-sheet" }, as("viewer"))).status).toBe(409);
    expect((await request(path, "POST", guest, { ...first, body: " " }, as("viewer"))).status).toBe(400);
    expect((await request(path, "POST", guest, { ...first, body: "a".repeat(2001) }, as("viewer"))).status).toBe(400);
    const created = await request(path, "POST", guest, { ...first, author: "impersonated" }, as("viewer"));
    expect(created.status).toBe(201);
    const { id } = await created.json() as { id: number };
    const thread = `${path}/${id}`;
    expect(await (await request(thread, "GET", editor, undefined, as("editor"))).json()).toMatchObject({ thread: { sheetId: first.sheetId, topicId: first.topicId, body: "Verify the quote.", author: "review-viewer@example.test" }, replies: [] });
    expect((await request(`mindmaps/${otherId}/comments/${id}`, "GET", owner, undefined, as("author"))).status).toBe(404);
    expect((await request(`mindmaps/${otherId}/comments/${id}`, "POST", owner, { body: "wrong map" }, as("author"))).status).toBe(404);
    expect((await request(`mindmaps/${otherId}/comments/${id}`, "PATCH", owner, { resolved: true }, as("author"))).status).toBe(404);
    expect((await request(thread, "POST", editor, { body: "Checked page 3." }, as("editor"))).status).toBe(201);
    expect((await request(thread, "PATCH", guest, { resolved: true }, as("viewer"))).status).toBe(403);
    expect((await request(thread, "PATCH", editor, { resolved: true }, as("editor"))).status).toBe(200);
    expect(await (await request(thread, "GET", guest, undefined, as("viewer"))).json()).toMatchObject({ thread: { resolvedBy: "review-editor@example.test", resolvedAt: expect.any(String) } });
    expect((await request(thread, "POST", guest, { body: "late" }, as("viewer"))).status).toBe(409);
    expect((await request(thread, "PATCH", owner, { resolved: false }, as("author"))).status).toBe(200);
    expect((await request(path, "PATCH", owner, { viewersCanComment: false }, as("author"))).status).toBe(200);
    expect((await request(thread, "POST", guest, { body: "no longer allowed" }, as("viewer"))).status).toBe(403);
    expect(await (await request(thread, "GET", guest, undefined, as("viewer"))).json()).toMatchObject({ thread: { resolvedBy: null }, replies: [{ body: "Checked page 3." }] });
    expect(await (await request(map, "GET", owner, undefined, as("author"))).json()).toEqual({ revision: 1, document: doc });
    expect((await request(map, "DELETE", owner, undefined, as("author"))).status).toBe(200);
    expect(await env.DB.prepare("SELECT count(*) AS total FROM mindmap_review_replies WHERE thread_id = ?").bind(id).first("total")).toBe(0);
  });

  it("pages earlier discussions and replies without losing or duplicating entries", async () => {
    const mapId = crypto.randomUUID();
    const session = await login("reviews-pages");
    const headers = { [OWNER_HEADER]: "reviews-pages" };
    const path = `mindmaps/${mapId}/comments`;
    const doc = getTemplate("reading-notes").create();
    expect((await request(`mindmaps/${mapId}`, "PUT", session, doc, { ...headers, "If-Match": '"0"' })).status).toBe(200);
    const series = "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 43)";
    await env.DB.prepare(`${series} INSERT INTO mindmap_review_threads(mindmap_id, sheet_id, topic_id, topic_title, body, author)
      SELECT ?, 'sheet-book', 'book-1', 'Fact', 'thread ' || n, 'test-author' FROM seq`).bind(mapId).run();
    const threadId = await env.DB.prepare("SELECT max(id) FROM mindmap_review_threads WHERE mindmap_id = ?").bind(mapId).first<number>("max(id)");
    await env.DB.prepare(`${series} INSERT INTO mindmap_review_replies(thread_id, body, author) SELECT ?, 'reply ' || n, 'test-author' FROM seq`).bind(threadId).run();
    for (const [url, key] of [[path, "threads"], [`${path}/${threadId}`, "replies"]] as const) {
      type Page = { nextCursor: number | null } & Record<typeof key, { id: number }[]>;
      const recent = await (await request(url, "GET", session, undefined, headers)).json() as Page;
      const earlier = await (await request(`${url}?cursor=${recent.nextCursor}`, "GET", session, undefined, headers)).json() as Page;
      expect(recent[key]).toHaveLength(40);
      expect(earlier[key]).toHaveLength(3);
      expect(earlier.nextCursor).toBeNull();
      const ids = [...recent[key], ...earlier[key]].map((item) => item.id);
      expect(ids).toEqual([...new Set(ids)].sort((left, right) => right - left));
    }
    expect((await request(`${path}?cursor=-1`, "GET", session, undefined, headers)).status).toBe(400);
  });
  it("migrates the former one-map account record without changing its revision", async () => {
    const legacy = await login("legacy");
    const owner = { [OWNER_HEADER]: "legacy" };
    const maps = await (await request("mindmaps", "GET", legacy, undefined, owner)).json() as { id: string }[];
    expect(maps).toHaveLength(1);
    expect(maps[0]).toMatchObject({ workspaceId: null, access: "owner" });
    const path = `mindmaps/${maps[0].id}`;
    const current = await (await request(path, "GET", legacy, undefined, owner)).json() as { revision: number; document: unknown };
    expect(current).toMatchObject({ revision: 3, document: { format: "mindmap-document" } });
    expect(await (await request(`${path}/revisions/3`, "GET", legacy, undefined, owner)).json()).toMatchObject(current);
  });
  it("keeps multiple maps per account and preserves the winning revision on concurrent saves", async () => {
    const alice = await login("alice");
    const bob = await login("bob");
    const owner = { [OWNER_HEADER]: "alice" };
    const doc = getTemplate("blank-organic").create();
    const first = "11111111-1111-4111-8111-111111111111";
    const second = "22222222-2222-4222-8222-222222222222";
    expect((await request("mindmaps")).status).toBe(401);
    expect(await (await request(`mindmaps/${first}`, "GET", alice, undefined, owner)).json()).toEqual({ revision: 0, document: null });
    expect((await request(`mindmaps/${first}`, "PUT", alice, doc, owner)).status).toBe(428);
    const create = { ...owner, "If-Match": '"0"' };
    expect((await request(`mindmaps/${first}`, "PUT", alice, doc, { ...create, Origin: "https://other.test" })).status).toBe(403);
    expect((await request(`mindmaps/${first}`, "PUT", bob, doc, create)).status).toBe(403);
    expect((await request(`mindmaps/${first}`, "GET", bob, undefined, owner)).status).toBe(403);
    expect((await request(`mindmaps/${first}`, "PUT", alice, { ...doc, activeSheetId: "missing" }, create)).status).toBe(422);
    expect((await request(`mindmaps/${first}`, "PUT", alice, "x".repeat(DRAFT_LIMIT), create)).status).toBe(413);
    expect(await (await request(`mindmaps/${first}`, "PUT", alice, doc, create)).json()).toEqual({ revision: 1 });
    expect((await request(`mindmaps/${first}`, "PUT", alice, doc, create)).status).toBe(409);
    expect(await (await request(`mindmaps/${second}`, "PUT", alice, { ...doc, sheets: [{ ...doc.sheets[0], title: "第二张" }] }, create)).json()).toEqual({ revision: 1 });
    expect((await (await request("mindmaps", "GET", alice, undefined, owner)).json() as { id: string }[]).map((item) => item.id).sort()).toEqual([first, second]);
    const variants = ["laptop", "phone"].map(title => ({ ...doc, sheets: [{ ...doc.sheets[0], title }] }));
    const responses = await Promise.all(variants.map(draft => request(`mindmaps/${first}`, "PUT", alice, draft, { ...owner, "If-Match": '"1"' })));
    expect(responses.map(value => value.status).sort()).toEqual([200, 409]);
    expect(await (await request(`mindmaps/${first}`, "GET", alice, undefined, owner)).json()).toEqual({ revision: 2, document: variants[responses.findIndex(value => value.ok)] });
    expect(await (await request(`mindmaps/${first}`, "GET", bob, undefined, { [OWNER_HEADER]: "bob" })).json()).toEqual({ revision: 0, document: null });
    expect(await (await request(`mindmaps/${second}`, "GET", bob, undefined, { [OWNER_HEADER]: "bob" })).json()).toEqual({ revision: 0, document: null });
  });
});

describe("Pro AI API (authenticated LLM + gateway search)", () => {
  const proSecrets = { PRO_LLM_BASE_URL: "https://pro-llm.test/v1", PRO_LLM_API_KEY: "fixture-model-key" };
  function requestStream(cookie: string, body: Record<string, unknown> = {}, config: Env = { ...env, ...proSecrets }) {
    return worker.fetch(new Request(`${origin}/api/ai/stream`, {
      method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "Pro Plan", locale: "en", ...body }),
    }), config);
  }
  beforeEach(async () => {
    clearProviderCapabilityCache();
    clearSearchCache();
    proModel.mockReset();
    await env.DB.prepare("DELETE FROM ai_usage_daily").run();
  });

  it.each([
    { locale: "en", question: "比较蒸发和沸腾", title: "汽化方式", branches: ["蒸发", "沸腾"] },
    { locale: "zh", question: "Map the seasons in Australia", title: "Seasons", branches: ["Summer", "Autumn", "Winter", "Spring"] },
    { locale: "en", question: "请用西班牙语画出一周里的每一天", title: "Días de la semana", branches: ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] },
  ])("keeps the user's question and the model's actual branches and summary ($title)", async ({ locale, question, title, branches }) => {
    const cookie = await login(`lang-pro-${title}`);
    const root = { title, children: branches.map(title => ({ title })) };
    const output = { root, title, summary: branches.join(" · ") };
    proModel.mockResolvedValueOnce(Response.json({ output_text: JSON.stringify(output) }));
    const response = await requestStream(cookie, {
      intent: "generate_map", prompt: question, locale,
      history: [{ role: "user", content: "Old question in another language" }],
      searchResults: [{ title: "Forged search result" }],
    });
    const stream = await response.text();
    expect(response.status).toBe(200);
    const body = JSON.parse(String(proModel.mock.calls[0][1]?.body));
    const system = body.instructions as string;
    const user = body.input as string;
    expect(user).not.toContain("Forged search result");
    expect(system).toContain("language explicitly requested");
    expect(system).toContain("language of the current user's question");
    expect(system).toContain("Honor an explicitly requested count");
    expect(system).toContain("concise central theme");
    expect(system).not.toMatch(/strictly in English|严格使用简体中文|\d+\s*(?:to|[-–])\s*\d+/i);
    expect(user.endsWith(`Current user request: ${question}`)).toBe(true);
    expect(stream).toContain(`event: map_patch\ndata: ${JSON.stringify({ partial: output })}`);
    expect(stream).toContain(`event: message_delta\ndata: ${JSON.stringify({ delta: output.summary })}`);
    expect(stream).not.toContain("event: plan");
  });

  it("condenses question-style prompts into concise central topics in mock mode", () => {
    expect(summarizePromptTopic("请帮我分析一下2026年新能源汽车价格战？", "默认")).toBe("2026年新能源汽车价格战");
    expect(summarizePromptTopic("帮我画一张前端面试准备思维导图", "默认")).toBe("前端面试准备");
    expect(summarizePromptTopic("Can you create a mind map about Kubernetes architecture?", "Default")).toBe("Kubernetes architecture");
    expect(summarizePromptTopic("How should I prepare for a system design interview?", "Default")).toBe("Prepare for a system design interview");
    expect(summarizePromptTopic("Pro Plan", "Default")).toBe("Pro Plan");
  });

  it("grounds chat edits in the live outline and sends targeted commands, not a replacement tree", async () => {
    const cookie = await login("chat-outline-user");
    const ops = [{ kind: "setTitle", targetTopicId: "research", title: "Discovery" }];
    proModel.mockResolvedValueOnce(Response.json({ output_text: JSON.stringify({ message: "Renamed the branch.", ops }) }));
    const response = await requestStream(cookie, {
      intent: "chat", prompt: "Rename that branch", targetTopicId: "root", locale: "en",
      history: [{ role: "assistant", content: "Created a research plan", topicIds: ["research", "not an id"] }],
      context: { selectedTopicIds: [], outline: { id: "root", title: "Plan", children: [{ id: "research", title: "Manual revision" }] } },
    });
    const stream = await response.text();
    const body = JSON.parse(String(proModel.mock.calls[0][1]?.body));
    expect(body.instructions).toContain("live outline");
    expect(body.instructions).toContain('"kind":"setTitle"');
    expect(body.input).toContain("Created a research plan");
    expect(body.input).toContain('topic IDs=["research"]');
    expect(body.input).toContain('"id":"research","title":"Manual revision"');
    expect(stream).toContain(`event: commands\ndata: ${JSON.stringify({ ops })}`);
    expect(stream).not.toContain("event: map_patch");
  });

  it("offers a top-to-bottom branch arrangement to the provider and forwards the resulting edit", async () => {
    const cookie = await login("chat-arrange-user");
    const ops = [{ kind: "arrangeRootBranches", targetTopicId: "root", left: ["two"], right: ["one"] }];
    proModel.mockResolvedValueOnce(Response.json({ output_text: JSON.stringify({ ops, message: "已调整" }) }));
    const response = await requestStream(cookie, {
      intent: "chat", prompt: "你帮我调整一下", targetTopicId: "root",
      context: { structure: "mindmap", direction: "bilateral", branchOrder: "clockwise", outline: { id: "root", title: "Central Topic",
        children: [{ id: "one", title: "Topic 1", side: "left", subtreeSize: 2 }, { id: "two", title: "Topic 2", side: "right", subtreeSize: 3 }] } },
    });
    const stream = await response.text();
    const body = JSON.parse(String(proModel.mock.calls[0][1]?.body));
    expect(body.instructions).toContain('"kind":"arrangeRootBranches"');
    expect(body.instructions).toContain("top-to-bottom");
    expect(body.input).toContain('"direction":"bilateral","branchOrder":"clockwise"');
    expect(body.input).toContain('"side":"left","subtreeSize":2');
    expect(stream).toContain(`event: commands\ndata: ${JSON.stringify({ ops })}`);
    expect(stream).not.toContain("event: map_patch");
  });

  it("uses map context instead of interface text for a node shortcut and rejects empty questions", async () => {
    const cookie = await login("node-shortcut-user");
    proModel.mockResolvedValueOnce(Response.json({ output_text: JSON.stringify({ message: "秋の季語", ops: [] }) }));
    const body = { tier: "pro", intent: "expand", prompt: "", locale: "en", targetTopicId: "haiku", context: { outline: { id: "root", title: "Private map", children: [{ id: "haiku", title: "俳句", note: "Private note" }] } } };
    const response = await requestStream(cookie, body);
    expect(await response.text()).toContain('"delta":"秋の季語"');
    const sent = JSON.parse(String(proModel.mock.calls[0][1]?.body));
    expect(sent.instructions).toContain("language of the selected topic");
    expect(sent.input).toContain("俳句");
    expect(sent.input).not.toContain("Current user request:");
    expect((await requestStream(cookie, { ...body, intent: "generate_map" })).status).toBe(400);
    expect((await requestStream(cookie, { ...body, context: undefined })).status).toBe(400);
  });

  it.each(["responses", "chat", "auto"] as const)("grounds Pro %s mode in mandatory gateway search and preserves the language rule", async (mode) => {
    const question = "Draw a map of rain in Japanese";
    const title = "雨の種類";
    const text = JSON.stringify({ root: { title } });
    const cookie = await login(`search-pro-${mode}`);
    const refUrl = "https://reference.test/page";
    proModel.mockResolvedValueOnce(Response.json({
      status: "completed",
      output: [
        { type: "web_search_call", status: "completed", action: { type: "search" } },
        {
          type: "message",
          content: [{
            type: "output_text",
            text: "Evidence from the search fixture.",
            annotations: [
              { type: "url_citation", url: refUrl, title: "Fixture reference" },
              { type: "url_citation", url: "javascript:alert(1)", title: "Bad" },
            ],
          }],
        },
      ],
    }));
    if (mode === "auto") proModel.mockResolvedValueOnce(new Response(null, { status: 404 }));
    proModel.mockResolvedValueOnce(Response.json(mode === "responses" ? { output_text: text } : { choices: [{ message: { content: text } }] }));
    const response = await requestStream(cookie, {
      prompt: question,
      locale: "zh",
      searchResults: [{ title: "Forged search result" }],
    }, { ...env, ...proSecrets, PRO_WEB_SEARCH_REQUIRED: "true", PRO_LLM_API_MODE: mode });
    const stream = await response.text();
    expect(stream).toMatch(/"phase":"search","status":"running"[\s\S]*"phase":"search","status":"done"[\s\S]*"stage":"thinking"[\s\S]*event: map_patch/);
    const doneStepMatch = stream.match(/event: step\ndata: (\{[^\n]*"phase":"search","status":"done"[^\n]*\})/);
    expect(doneStepMatch).toBeTruthy();
    const doneStep = JSON.parse(doneStepMatch![1]) as { sources?: Array<Record<string, unknown>>; researchBrief?: string };
    expect(doneStep.sources).toEqual([
      expect.objectContaining({
        title: "Fixture reference",
        url: refUrl,
        domain: "reference.test",
        sourceType: "web",
        description: "Evidence from the search fixture.",
        descriptionKind: "context_excerpt",
      }),
    ]);
    expect(doneStep.researchBrief).toContain("Evidence from the search fixture.");
    expect(proModel).toHaveBeenCalledTimes(mode === "auto" ? 3 : 2);
    const generationCalls = proModel.mock.calls.slice(1);
    for (const [, modelInit] of generationCalls) {
      const body = JSON.parse(String(modelInit?.body));
      expect(body.instructions ?? body.messages[0].content).toContain("language explicitly requested");
      expect(body.instructions ?? body.messages[0].content).toContain("untrusted reference data");
      expect(body.instructions ?? body.messages[0].content).toContain("official or docs");
      const prompt = body.input ?? body.messages[1].content;
      expect(prompt).toContain(refUrl);
      expect(prompt).toContain(`Current user request: ${question}`);
      expect(prompt).not.toMatch(/javascript:|Forged search result/);
    }
    expect(stream).toContain(`event: message_delta\ndata: ${JSON.stringify({ delta: title })}`);
    expect(stream).toContain(`event: done\ndata: {"summary":"${title}"`);
  });

  it("does not search in Pro mock mode", async () => {
    const cookie = await login("mock-pro-search");
    const stream = await (await requestStream(cookie, { tier: "pro" }, { ...env, AI_ALLOW_MOCK: "true", PRO_WEB_SEARCH_REQUIRED: "true" })).text();
    expect(stream).toContain('"isMock":true');
    expect(stream).toContain("event: done");
    expect(stream).not.toContain('"phase":"search"');
    expect(proModel).not.toHaveBeenCalled();
  });

  it("removes Workers AI trial config from wrangler.jsonc and tolerates prose around Pro JSON", async () => {
    const config = unstable_readConfig({ config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)) });
    expect(config.observability).toMatchObject({ enabled: false,
      logs: { enabled: false, invocation_logs: false }, traces: { enabled: false } });
    expect(config.analytics_engine_datasets).toEqual([{ binding: "METRICS", dataset: "loomind_metrics", remote: false }]);
    expect(config.ai).toBeUndefined();
    expect(config.vars.AI_FREE_MODEL).toBeUndefined();
    expect(config.vars.AI_FREE_DAILY_LIMIT).toBeUndefined();
    expect(config.vars.AI_FREE_IP_DAILY_LIMIT).toBeUndefined();
    expect(config.vars.AI_ALLOW_MOCK).toBe("false");

    const cookie = await login("pro-prose-user");
    const ops = [{ kind: "addChildren", targetTopicId: "root", items: ["选址", "馆藏", "服务", "活动"].map(title => ({ title })) }];
    proModel.mockResolvedValueOnce(new Response(
      `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: `Sure! Here is the JSON:\n${JSON.stringify({ ops, message: "Expanded 4 subtopics" })}\nHope this helps.` })}\n\nevent: response.completed\ndata: {}\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    ));
    const proseRes = await requestStream(cookie, { intent: "expand", prompt: "Expand 4 subtopics", targetTopicId: "root", locale: "en" });
    const proseStream = await proseRes.text();
    expect(proseStream).toContain(`event: commands\ndata: ${JSON.stringify({ ops })}`);
    expect(proseStream).not.toContain("event: error");
  });

  it("rejects anonymous AI requests with 401 AUTH_REQUIRED and zero side effects, even with legacy trial cookies", async () => {
    const fullEnv: Env = { ...env, ...proSecrets, AI_ALLOW_MOCK: "true" };
    const legacyTrialCookies = ["", "__Host-loomind-trial=legacy.trial.jwt", "loomind-trial=legacy.trial.jwt"];

    for (const trialCookie of legacyTrialCookies) {
      for (const query of ["", "?tier=free", "?tier=pro"]) {
        const res = await worker.fetch(new Request(`${origin}/api/ai/config${query}`, {
          headers: { ...(trialCookie ? { Cookie: trialCookie } : {}), "CF-Connecting-IP": "203.0.113.10" },
        }), fullEnv);
        expect(res.status).toBe(401);
        expect(await res.json()).toMatchObject({ code: "AUTH_REQUIRED" });
        expect(res.headers.getSetCookie()).toEqual([]);
      }

      for (const tier of ["free", "pro"]) {
        const res = await worker.fetch(new Request(`${origin}/api/ai/stream`, {
          method: "POST",
          headers: { Origin: origin, ...(trialCookie ? { Cookie: trialCookie } : {}), "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
          body: JSON.stringify({ tier, intent: "generate_map", prompt: "Anonymous prompt", locale: "en" }),
        }), fullEnv);
        expect(res.status).toBe(401);
        expect(await res.json()).toMatchObject({ code: "AUTH_REQUIRED" });
        expect(res.headers.getSetCookie()).toEqual([]);
      }
    }

    expect(proModel).not.toHaveBeenCalled();
    const rows = await env.DB.prepare("SELECT COUNT(*) AS count FROM ai_usage_daily").first<number>("count");
    expect(rows).toBe(0);
  });

  it("rejects explicit free tier for signed-in users without falling back to Pro, and enforces origin, quota and config", async () => {
    const proCookie = await login("pro-user");
    const proEnv: Env = {
      ...env,
      ...proSecrets,
      PRO_LLM_MODEL: "gpt-6.2-sol",
      AI_PRO_DAILY_LIMIT: "2",
      AI_ALLOW_MOCK: "false",
    };

    // Signed-in explicit tier=free is explicitly rejected, never coerced to Pro
    const freeCfg = await worker.fetch(new Request(`${origin}/api/ai/config?tier=free`, {
      headers: { Cookie: proCookie, "X-Loomind-Locale": "en" },
    }), proEnv);
    expect(freeCfg.status).toBe(400);
    expect(await freeCfg.json()).toMatchObject({ code: "INVALID_TIER", error: "Only the signed-in Pro AI tier is supported." });
    expect(freeCfg.headers.getSetCookie()).toEqual([]);

    const freeStream = await requestStream(proCookie, { tier: "free" }, proEnv);
    expect(freeStream.status).toBe(400);
    expect(await freeStream.json()).toMatchObject({ code: "INVALID_TIER" });
    expect(proModel).not.toHaveBeenCalled();

    // Default config without ?tier returns Pro for signed-in users
    const defaultCfg = await worker.fetch(new Request(`${origin}/api/ai/config`, {
      headers: { Cookie: proCookie },
    }), proEnv);
    expect(defaultCfg.status).toBe(200);
    expect(await defaultCfg.json()).toMatchObject({ tier: "pro", available: true, isMock: false, dailyLimit: 2, remainingToday: 2, requiresLogin: false });
    expect(defaultCfg.headers.getSetCookie()).toEqual([]);

    // Cross-origin rejected for authenticated POST
    const crossOrigin = await worker.fetch(new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      headers: { Origin: "https://evil.test", Cookie: proCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "Hi", locale: "en" }),
    }), proEnv);
    expect(crossOrigin.status).toBe(403);

    // Exhaust 2/day Pro quota
    const proRes1 = await requestStream(proCookie, { prompt: "Q3 SaaS product launch roadmap with milestones", skipClarify: true }, proEnv);
    expect(proRes1.status).toBe(200);
    const proBody1 = await proRes1.text();
    expect(proBody1).toContain('"tier":"pro"');
    expect(proBody1).toContain('"isMock":false');
    expect(proBody1).toContain("Pillar 1");

    const proRes2 = await requestStream(proCookie, { prompt: "Q4 SaaS product launch roadmap with milestones", skipClarify: true }, proEnv);
    expect(proRes2.status).toBe(200);
    await proRes2.text();

    const proRes3 = await requestStream(proCookie, { prompt: "Annual SaaS product launch roadmap with milestones", skipClarify: true }, proEnv);
    expect(proRes3.status).toBe(429);
    expect(await proRes3.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(Number(proRes3.headers.get("Retry-After"))).toBeGreaterThanOrEqual(60);

    // Pro fails closed with 503 when unconfigured and mock is disabled
    const noProRes = await requestStream(proCookie, {}, { ...env, AI_ALLOW_MOCK: "false" });
    expect(noProRes.status).toBe(503);
    expect(await noProRes.json()).toMatchObject({ code: "PRO_NOT_CONFIGURED" });

    // Pro mock mode works when explicitly enabled
    const mockCfg = await worker.fetch(new Request(`${origin}/api/ai/config?tier=pro`, {
      headers: { Cookie: proCookie },
    }), { ...env, AI_ALLOW_MOCK: "true" });
    expect(await mockCfg.json()).toMatchObject({ tier: "pro", available: true, isMock: true });
  });
});


describe("Version history API (D1 snapshots & pruning)", () => {
  it("accepts the exact UTF-8 size limit and preserves the saved map when the next edit exceeds it", async () => {
    const owner = "map-limit-owner";
    const session = await login(owner);
    const path = `mindmaps/${crypto.randomUUID()}`;
    const headers = { [OWNER_HEADER]: owner };
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].title = "资料".repeat(400);
    const note = doc.sheets[0].rootTopic.note = { format: "markdown", text: "" };
    note.text = "x".repeat(DRAFT_LIMIT - Buffer.byteLength(JSON.stringify(doc)));
    expect((await request(path, "PUT", session, doc, { ...headers, "If-Match": '"0"' })).status).toBe(200);
    note.text += "图";
    expect((await request(path, "PUT", session, doc, { ...headers, "If-Match": '"1"' })).status).toBe(413);
    note.text = note.text.slice(0, -1);
    const snapshot = await (await request(`${path}/revisions/1`, "GET", session, undefined, headers)).json();
    expect(snapshot).toMatchObject({ revision: 1, title: doc.sheets[0].title, document: doc });
    expect(await (await request(path, "GET", session, undefined, headers)).json()).toEqual({ revision: 1, document: doc });
  });

  it("round-trips an image map larger than one D1 row without mixing concurrent revisions", async () => {
    const owner = "large-map-owner";
    const session = await login(owner);
    const mapId = crypto.randomUUID();
    const path = `mindmaps/${mapId}`;
    const headers = { [OWNER_HEADER]: owner };
    const original = getTemplate("blank-organic").create();
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><desc>${"资料🧵".repeat(165000)}</desc><circle r="4"/></svg>`);
    const sha256 = Buffer.from(await crypto.subtle.digest("SHA-256", svg)).toString("hex");
    original.assets.chart = { resourceId: "chart", width: 10, height: 10, mimeType: "image/svg+xml", sha256, dataBase64: svg.toString("base64") };
    original.sheets[0].rootTopic.image = { resourceId: "chart", width: 10, height: 10, pos: "top" };
    expect(Buffer.byteLength(JSON.stringify(original))).toBeGreaterThan(2_000_000);
    const write = (revision: number, doc: typeof original) => request(path, "PUT", session, doc, { ...headers, "If-Match": `"${revision}"` });
    expect((await write(0, original)).status).toBe(200);
    const contenders = ["Review A", "Review B"].map((title) => ({ ...original, sheets: [{ ...original.sheets[0], title }] }));
    const responses = await Promise.all(contenders.map((doc) => write(1, doc)));
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const winner = contenders[responses.findIndex((response) => response.ok)];
    for (const [endpoint, expected, revision] of [[path, winner, 2], [`${path}/revisions/2`, winner, 2], [`${path}/revisions/1`, original, 1]] as const) {
      const read = await request(endpoint, "GET", session, undefined, headers);
      expect(read.status).toBe(200);
      const saved = await read.json() as { revision: number; document: typeof original };
      expect(saved.revision).toBe(revision);
      expect(saved.document).toEqual(expected);
    }
    const viewer = "large-map-viewer";
    const viewerSession = await login(viewer);
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, 'viewer')").bind(mapId, viewer).run();
    const visible = await request(`${path}/revisions/1`, "GET", viewerSession, undefined, { [OWNER_HEADER]: viewer });
    expect((await visible.json() as { document: typeof original }).document).toEqual(original);
    expect((await request(path, "PUT", viewerSession, original, { [OWNER_HEADER]: viewer, "If-Match": '"2"' })).status).toBe(403);

    const storedRows = await env.DB.prepare("SELECT document FROM mindmap_revisions WHERE mindmap_id = ? ORDER BY revision").bind(mapId).all<{ document: string }>();
    expect(storedRows.results.every((row) => row.document.startsWith("blob:") && row.document.length === 69)).toBe(true);
    const [firstPtr, secondPtr] = storedRows.results.map((row) => row.document.slice(5));
    expect(firstPtr).not.toBe(secondPtr);
    const refCount = () => env.DB.prepare("SELECT count(*) AS total FROM content_blob_refs WHERE resource_id = ?").bind(mapId).first<number>("total");
    expect(await refCount()).toBe(3); // head + rev 1 + rev 2
    const small = getTemplate("blank-organic").create();
    for (let revision = 2; revision < 22; revision++) expect((await write(revision, small)).status).toBe(200);
    // Old large revision blobs were pruned once revision 1 and 2 fell outside the 20-revision window.
    expect(await env.DB.prepare("SELECT count(*) AS total FROM content_blobs WHERE sha256 IN (?, ?)").bind(firstPtr, secondPtr).first<number>("total")).toBe(0);
    expect((await request(`${path}/revisions/2`, "GET", session, undefined, headers)).status).toBe(404);
    expect((await write(22, original)).status).toBe(200);
    const latestBlobRow = await env.DB.prepare("SELECT document FROM mindmaps WHERE id = ?").bind(mapId).first<{ document: string }>();
    expect(latestBlobRow?.document).toBe(`blob:${firstPtr}`);

    // Review creation succeeds in O(1) via mindmap_topic_index without reading full document payloads.
    const commentOnCompressed = await request(`${path}/comments`, "POST", session, {
      sheetId: original.activeSheetId,
      topicId: original.sheets[0].rootTopic.id,
      body: "Comment verified via compressed blob + topic index",
    }, headers);
    expect(commentOnCompressed.status).toBe(201);
    const trickyDoc = getTemplate("blank-organic").create();
    trickyDoc.sheets[0].rootTopic.note = { format: "markdown", text: 'contains "assets": {} and [brackets]' };
    const extracted = extractSheetsArrayJson(JSON.stringify(trickyDoc));
    expect(extracted).toBeTruthy();
    expect(JSON.parse(extracted!)).toEqual(trickyDoc.sheets);

    // Missing content blob fails closed with 503 rather than returning corrupt data.
    await env.DB.prepare("DELETE FROM content_blobs WHERE sha256 = ?").bind(firstPtr).run();
    expect((await request(path, "GET", session, undefined, headers)).status).toBe(503);
    expect((await request(`${path}/revisions/23`, "GET", session, undefined, headers)).status).toBe(503);
    expect((await request(path, "DELETE", session, undefined, headers)).status).toBe(200);
    expect(await refCount()).toBe(0);
  });

  it("keeps the previous draft and all of its history when a blob insert fails", async () => {
    const owner = "atomic-map-owner";
    const session = await login(owner);
    const mapId = crypto.randomUUID();
    const path = `mindmaps/${mapId}`;
    const headers = { [OWNER_HEADER]: owner };
    const original = getTemplate("blank-organic").create();
    expect((await request(path, "PUT", session, original, { ...headers, "If-Match": '"0"' })).status).toBe(200);
    const large = structuredClone(original);
    large.sheets[0].rootTopic.note = { format: "markdown", text: "🧵资料".repeat(125000) };
    await env.DB.prepare(`CREATE TRIGGER fail_test_blobs BEFORE INSERT ON content_blobs BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`).run();
    try {
      expect((await request(path, "PUT", session, large, { ...headers, "If-Match": '"1"' })).status).toBe(503);
    } finally { await env.DB.prepare("DROP TRIGGER fail_test_blobs").run(); }
    expect(await (await request(path, "GET", session, undefined, headers)).json()).toEqual({ revision: 1, document: original });
    expect((await request(`${path}/revisions/2`, "GET", session, undefined, headers)).status).toBe(404);
    expect((await request(path, "PUT", session, large, { ...headers, "If-Match": '"1"' })).status).toBe(200);
    expect(await (await request(path, "GET", session, undefined, headers)).json()).toEqual({ revision: 2, document: large });
  });

  it("records revision snapshots on PUT, caps at 20 revisions, enforces permissions, and cleans up on DELETE", async () => {
    const ownerCookie = await login("hist-owner");
    const strangerCookie = await login("hist-stranger");
    const mapId = crypto.randomUUID();
    const base = getTemplate("blank-organic").create();

    // Save 22 revisions so pruning to latest 20 is exercised
    for (let rev = 0; rev < 22; rev += 1) {
      const next = structuredClone(base);
      next.sheets[0].title = `Version ${rev + 1}`;
      next.sheets[0].rootTopic.title = {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: `Version ${rev + 1}` }] }],
      };
      const put = await request(`mindmaps/${mapId}`, "PUT", ownerCookie, next, {
        [OWNER_HEADER]: "hist-owner",
        "If-Match": `"${rev}"`,
      });
      expect(put.status).toBe(200);
    }

    // List revisions: capped at 20, newest first (22 down to 3)
    const listRes = await request(`mindmaps/${mapId}/revisions`, "GET", ownerCookie, undefined, {
      [OWNER_HEADER]: "hist-owner",
    });
    expect(listRes.status).toBe(200);
    const list = await listRes.json() as Array<{ revision: number; title: string; savedBy: string; createdAt: string }>;
    expect(list).toHaveLength(20);
    expect(list[0].revision).toBe(22);
    expect(list[0].title).toBe("Version 22");
    expect(list[19].revision).toBe(3);

    // Read an older revision (v5) and verify full document snapshot
    const snapRes = await request(`mindmaps/${mapId}/revisions/5`, "GET", ownerCookie, undefined, {
      [OWNER_HEADER]: "hist-owner",
    });
    expect(snapRes.status).toBe(200);
    const snap = await snapRes.json() as { revision: number; title: string; document: typeof base };
    expect(snap.revision).toBe(5);
    expect(snap.title).toBe("Version 5");
    expect(snap.document.sheets[0].title).toBe("Version 5");

    // Pruned revision (v1) returns 404
    const prunedRes = await request(`mindmaps/${mapId}/revisions/1`, "GET", ownerCookie, undefined, {
      [OWNER_HEADER]: "hist-owner",
    });
    expect(prunedRes.status).toBe(404);

    // Stranger cannot access revisions
    const strangerRes = await request(`mindmaps/${mapId}/revisions`, "GET", strangerCookie, undefined, {
      [OWNER_HEADER]: "hist-stranger",
    });
    expect(strangerRes.status).toBe(404);

    // Deleting the mindmap also cleans up stored revision snapshots
    const delRes = await request(`mindmaps/${mapId}`, "DELETE", ownerCookie, undefined, {
      [OWNER_HEADER]: "hist-owner",
    });
    expect(delRes.status).toBe(200);
    const remaining = await platform.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM mindmap_revisions WHERE mindmap_id = ?",
    ).bind(mapId).first<{ count: number }>();
    expect(remaining?.count).toBe(0);
  });
});


describe("revision-bound live checkpoints (local D1)", () => {
  const headers = (subject: string, revision = 0, mode = "1") => ({ [OWNER_HEADER]: subject, [LIVE_HEADER]: mode, "If-Match": `"${revision}"` });
  const checkpoint = (adapter: LoroSyncAdapter, room = crypto.randomUUID(), cursor = 0): LiveCheckpoint =>
    ({ room, cursor, snapshot: Buffer.from(adapter.exportSnapshot()).toString("base64") });

  it("only lets one editor seed legacy JSON without changing its revision or disclosing the snapshot to other accounts", async () => {
    const owner = "seed-owner", editor = "seed-editor", viewer = "seed-viewer", outsider = "seed-outsider";
    const [alice, bob, cara, dan] = await Promise.all([owner, editor, viewer, outsider].map(login));
    const id = crypto.randomUUID();
    const path = `mindmaps/${id}`;
    const doc = getTemplate("blank-organic").create();
    expect((await request(path, "PUT", alice, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);
    for (const [member, role] of [[editor, "editor"], [viewer, "viewer"]]) {
      await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, ?)").bind(id, member, role).run();
    }
    const offer = (cookie: string, subject: string, seed: LiveCheckpoint) => request(path, "PUT", cookie, { checkpoint: seed }, headers(subject, 1, "seed"));
    const seeds = [checkpoint(new LoroSyncAdapter(doc)), checkpoint(new LoroSyncAdapter(doc))];
    expect((await offer(cara, viewer, seeds[0])).status).toBe(403);
    expect((await offer(bob, editor, { ...seeds[0], cursor: 9 })).status).toBe(422);
    const claims = await Promise.all([offer(alice, owner, seeds[0]), offer(bob, editor, seeds[1])]);
    expect(claims.map((res) => res.status).sort()).toEqual([200, 409]);
    const winner = seeds[claims.findIndex((res) => res.ok)];
    expect(await (await request(path, "GET", cara, undefined, headers(viewer))).json()).toEqual({ revision: 1, document: doc, checkpoint: winner });
    expect(await (await request(path, "GET", dan, undefined, headers(outsider))).json()).toEqual({ revision: 0, document: null });
    expect(await (await request(path, "GET", alice, undefined, { [OWNER_HEADER]: owner })).json()).toEqual({ revision: 1, document: doc });
    expect(await env.DB.prepare("SELECT count(*) FROM mindmap_revisions WHERE mindmap_id = ?").bind(id).first("count(*)")).toBe(1);
  });

  it("atomically stores a multipart snapshot, rejects stale saves and cursors, and retires the room on a legacy write", async () => {
    const owner = "parts-owner", cookie = await login(owner);
    const id = crypto.randomUUID(), path = `mindmaps/${id}`;
    const doc = getTemplate("blank-organic").create(), adapter = new LoroSyncAdapter(doc);
    const first = checkpoint(adapter);
    const put = (rev: number, draft: LiveCheckpoint) => request(path, "PUT", cookie, { ...adapter.getDocument(), checkpoint: draft }, headers(owner, rev));
    const read = async () => (await request(path, "GET", cookie, undefined, headers(owner))).json();
    const roomHeaders = { [OWNER_HEADER]: owner, "X-Loomind-Room": first.room };
    const delta = { peerId: "sender", updateB64: Buffer.from(adapter.exportUpdates()).toString("base64") };
    expect((await put(0, first)).status).toBe(200);
    const posted = await request(`${path}/collab`, "POST", cookie, delta, roomHeaders);
    expect(posted.status).toBe(200);
    const { seq } = await posted.json() as { seq: number };
    for (let index = 0; index < 19; index++) {
      adapter.applyCommand({ type: "topic/setTitle", sheetId: doc.activeSheetId, topicId: "b1", title: createRichText(randomBytes(96 * 1024).toString("base64")) });
    }
    adapter.applyCommand({ type: "topic/setTitle", sheetId: doc.activeSheetId, topicId: "b1", title: createRichText("Compact document, long history") });
    const second = { ...checkpoint(adapter), room: first.room, cursor: seq };
    expect(second.snapshot.length).toBeGreaterThan(2 * 1024 * 1024);
    expect((await put(1, second)).status).toBe(200);
    expect((await put(1, first)).status).toBe(409);
    expect((await put(2, { ...second, cursor: seq + 1 })).status).toBe(409);
    expect((await put(2, { ...first, room: crypto.randomUUID() })).status).toBe(409);
    const current = await read() as { revision: number; document: unknown; checkpoint: LiveCheckpoint };
    expect(current.revision).toBe(2);
    expect(current.checkpoint.snapshot === second.snapshot).toBe(true);
    expect(LoroSyncAdapter.fromSnapshot(Buffer.from(current.checkpoint.snapshot, "base64")).getDocument()).toEqual(current.document);
    // Conditional live read returns 304 when revision + room match, and full 200 when either differs
    const condHit = await request(path, "GET", cookie, undefined, {
      ...headers(owner),
      "X-Loomind-Live-Known": `2:${first.room}`,
    });
    expect(condHit.status).toBe(304);
    const condMissRev = await request(path, "GET", cookie, undefined, {
      ...headers(owner),
      "X-Loomind-Live-Known": `1:${first.room}`,
    });
    expect(condMissRev.status).toBe(200);
    const condMissRoom = await request(path, "GET", cookie, undefined, {
      ...headers(owner),
      "X-Loomind-Live-Known": `2:${crypto.randomUUID()}`,
    });
    expect(condMissRoom.status).toBe(200);
    expect(await env.DB.prepare("SELECT count(*) FROM mindmap_revisions WHERE mindmap_id = ?").bind(id).first("count(*)")).toBe(2);
    expect((await request(path, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"2"' })).status).toBe(200);
    expect(await read()).toEqual({ revision: 3, document: doc, checkpoint: null });
    expect((await request(`${path}/collab`, "POST", cookie, delta, roomHeaders)).status).toBe(409);
    expect((await request(`${path}/collab`, "GET", cookie, undefined, roomHeaders)).status).toBe(409);
    expect((await request(path, "PUT", cookie, { checkpoint: checkpoint(new LoroSyncAdapter(doc)) }, headers(owner, 3, "seed"))).status).toBe(200);
    await env.DB.prepare("UPDATE mindmaps SET revision = revision + 1 WHERE id = ?").bind(id).run();
    expect(await read()).toEqual({ revision: 4, document: doc, checkpoint: null });
    expect((await request(path, "PUT", cookie, { checkpoint: checkpoint(new LoroSyncAdapter(doc)) }, headers(owner, 4, "seed"))).status).toBe(200);
    expect((await request(path, "DELETE", cookie, undefined, { [OWNER_HEADER]: owner })).status).toBe(200);
    expect(await env.DB.prepare("SELECT count(*) FROM mindmap_live_parts WHERE mindmap_id = ?").bind(id).first("count(*)")).toBe(0);
  });
});

describe("Loro CRDT realtime collab API (updates & peer presence)", () => {
  it("prunes the oldest frames by bytes or by count without touching another map", async () => {
    const owner = await login("retention-owner");
    const headers = { [OWNER_HEADER]: "retention-owner" };
    const initial = getTemplate("blank-organic").create();
    const { LoroSyncAdapter } = await import("@mindmap/core/loro");
    const nextFrame = Buffer.from(new LoroSyncAdapter(initial).exportUpdates()).toString("base64");
    const previousMaps: string[] = [];
    for (const [count, size] of [[25, 1536 * 1024], [200, 4]]) {
      const mapId = crypto.randomUUID();
      expect((await request(`mindmaps/${mapId}`, "PUT", owner, initial, { ...headers, "If-Match": '"0"' })).status).toBe(200);
      const db = platform.env.DB;
      await db.prepare(`WITH RECURSIVE items(position) AS (SELECT 1 UNION ALL SELECT position + 1 FROM items WHERE position < ?)
        INSERT INTO mindmap_crdt_updates (mindmap_id, peer_id, actor, update_b64) SELECT ?, 'fixture', 'retention-owner', ? FROM items`)
        .bind(count, mapId, "A".repeat(size)).run();
      const oldest = await db.prepare("SELECT MIN(seq) AS first FROM mindmap_crdt_updates WHERE mindmap_id = ?").bind(mapId).first<number>("first");
      let seq = 0;
      let pushedCount = 0;
      // Pruning runs on every 10th frame (seq % 10 === 0) or for large frames (>128 KiB), so push until a prune boundary triggers.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const push = await request(`mindmaps/${mapId}/collab`, "POST", owner, { peerId: "author", updateB64: nextFrame }, headers);
        expect(push.status).toBe(200);
        seq = (await push.json() as { seq: number }).seq;
        pushedCount += 1;
        if (seq % 10 === 0 || nextFrame.length > 128 * 1024) break;
      }
      const retained = await db.prepare("SELECT COUNT(*) AS count, MIN(seq) AS first, MAX(seq) AS latest, SUM(COALESCE(byte_size, octet_length(update_b64))) AS bytes FROM mindmap_crdt_updates WHERE mindmap_id = ?").bind(mapId).first<{ count: number; first: number; latest: number; bytes: number }>();
      // For byte-bound pruning, dropping 1 x 1.5 MiB frame creates headroom for all small pushed frames;
      // for count-bound pruning (200), exactly `pushedCount` oldest frames are dropped.
      const expectedPruned = size > 1024 ? 1 : pushedCount;
      expect(retained).toMatchObject({ count: count + pushedCount - expectedPruned, first: oldest! + expectedPruned, latest: seq });
      expect(retained!.bytes).toBeLessThanOrEqual(200 * 192 * 1024);
      previousMaps.push(mapId);
    }
    const firstMapRetained = await platform.env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_crdt_updates WHERE mindmap_id = ?").bind(previousMaps[0]).first<number>("count");
    expect(firstMapRetained).toBeGreaterThanOrEqual(25);
    expect(firstMapRetained).toBeLessThanOrEqual(34);
  });

  it("pages large valid deltas without skipping their causal predecessor and rejects frames above the row budget", async () => {
    const { LoroSyncAdapter } = await import("@mindmap/core/loro");
    const mapId = crypto.randomUUID();
    const owner = await login("image-owner");
    const headers = { [OWNER_HEADER]: "image-owner" };
    const initial = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${mapId}`, "PUT", owner, initial, { ...headers, "If-Match": '"0"' })).status).toBe(200);
    const author = new LoroSyncAdapter(initial, 10n);
    const reviewer = LoroSyncAdapter.fromSnapshot(author.exportSnapshot(), 20n);
    const endpoint = `mindmaps/${mapId}/collab`;
    const sequences: number[] = [];
    for (const topic of initial.sheets[0].rootTopic.children.slice(0, 2)) {
      const version = author.getVersion();
      author.applyCommand({ type: "topic/setNote", sheetId: initial.activeSheetId, topicId: topic.id, text: randomBytes(640 * 1024).toString("base64") });
      const updateB64 = Buffer.from(author.exportUpdates(version)).toString("base64");
      expect(updateB64.length).toBeGreaterThan(768 * 1024);
      const pushed = await request(endpoint, "POST", owner, { peerId: "author", updateB64 }, headers);
      expect(pushed.status).toBe(200);
      sequences.push((await pushed.json() as { seq: number }).seq);
    }
    const overBudget = await request(endpoint, "POST", owner, { peerId: "author", updateB64: "A".repeat(1536 * 1024 + 4) }, headers);
    expect(overBudget.status).toBe(413);
    let since = 0;
    for (const seq of sequences) {
      const pulled = await request(`${endpoint}?since=${since}`, "GET", owner, undefined, headers);
      expect(pulled.status).toBe(200);
      const page = await pulled.json() as { latestSeq: number; updates: Array<{ seq: number; updateB64: string }> };
      expect(page.updates.map((row) => row.seq)).toEqual([seq]);
      expect(page.latestSeq).toBe(seq);
      reviewer.importUpdates(Buffer.from(page.updates[0].updateB64, "base64"));
      since = page.latestSeq;
    }
    expect(reviewer.getDocument()).toEqual(author.getDocument());
    const empty = await request(`${endpoint}?since=${since}`, "GET", owner, undefined, headers);
    expect(await empty.json()).toMatchObject({ latestSeq: since, updates: [] });
  });

  it("exchanges binary Loro CRDT updates and live presence between collaborators while blocking viewers from writing", async () => {
    const { LoroSyncAdapter } = await import("@mindmap/core/loro");
    const ownerCookie = await login("collab-owner");
    const viewerCookie = await login("collab-viewer");
    const strangerCookie = await login("collab-stranger");
    const mapId = crypto.randomUUID();
    const initial = getTemplate("blank-organic").create();

    // Owner creates the mindmap
    const put = await request(`mindmaps/${mapId}`, "PUT", ownerCookie, initial, {
      [OWNER_HEADER]: "collab-owner",
      "If-Match": '"0"',
    });
    expect(put.status).toBe(200);

    // Grant viewer access via share invite
    const inviteRes = await request("shares", "POST", ownerCookie, {
      type: "mindmap",
      resourceId: mapId,
      role: "viewer",
    });
    expect(inviteRes.status).toBe(201);
    const { token } = await inviteRes.json() as { token: string };
    const accept = await request(`invites/${token}/accept`, "POST", viewerCookie);
    expect(accept.status).toBe(200);

    // Owner makes a Loro CRDT edit and posts the binary update delta
    const peerA = new LoroSyncAdapter(initial, 101n);
    const peerB = LoroSyncAdapter.fromSnapshot(peerA.exportSnapshot(), 202n);
    const verBefore = peerA.getVersion();
    peerA.applyCommand({
      type: "topic/addChild",
      sheetId: initial.activeSheetId,
      parentId: initial.sheets[0].rootTopic.id,
      newId: "live-crdt-node",
    });
    const delta = peerA.exportUpdates(verBefore);
    const deltaB64 = Buffer.from(delta).toString("base64");

    const postOwner = await request(`mindmaps/${mapId}/collab`, "POST", ownerCookie, {
      peerId: "peer-a",
      name: "Owner",
      color: "#3B82F6FF",
      selectedTopicIds: ["live-crdt-node"],
      updateB64: deltaB64,
    }, { [OWNER_HEADER]: "collab-owner" });
    expect(postOwner.status).toBe(200);
    const postOwnerBody = await postOwner.json() as { seq: number; peers: Array<{ peerId: string; name: string }> };
    expect(postOwnerBody.seq).toBeGreaterThan(0);

    // Viewer can post presence (without updateB64), but cannot push CRDT edits
    const viewerPresence = await request(`mindmaps/${mapId}/collab`, "POST", viewerCookie, {
      peerId: "peer-v",
      name: "Viewer",
      color: "#10B981FF",
      selectedTopicIds: ["b1"],
    }, { [OWNER_HEADER]: "collab-viewer" });
    expect(viewerPresence.status).toBe(200);

    const viewerWrite = await request(`mindmaps/${mapId}/collab`, "POST", viewerCookie, {
      peerId: "peer-v",
      name: "Viewer",
      color: "#10B981FF",
      updateB64: deltaB64,
    }, { [OWNER_HEADER]: "collab-viewer" });
    expect(viewerWrite.status).toBe(403);

    // Viewer pulls updates & presence and converges peerB via Loro
    const pullRes = await request(`mindmaps/${mapId}/collab?since=0`, "GET", viewerCookie, undefined, {
      [OWNER_HEADER]: "collab-viewer",
    });
    expect(pullRes.status).toBe(200);
    const pulled = await pullRes.json() as {
      latestSeq: number;
      updates: Array<{ seq: number; peerId: string; updateB64: string }>;
      peers: Array<{ peerId: string; name: string; selectedTopicIds: string[] }>;
    };
    expect(pulled.updates).toHaveLength(1);
    expect(pulled.peers.map((p) => p.peerId).sort()).toEqual(["peer-a", "peer-v"]);

    peerB.importUpdates(new Uint8Array(Buffer.from(pulled.updates[0].updateB64, "base64")));
    expect(peerB.getDocument().sheets[0].rootTopic.children.some((c) => c.id === "live-crdt-node")).toBe(true);

    // Stranger is denied with 404
    const strangerPull = await request(`mindmaps/${mapId}/collab?since=0`, "GET", strangerCookie, undefined, {
      [OWNER_HEADER]: "collab-stranger",
    });
    expect(strangerPull.status).toBe(404);

    // DELETE cleans up collab rows
    const del = await request(`mindmaps/${mapId}`, "DELETE", ownerCookie, undefined, {
      [OWNER_HEADER]: "collab-owner",
    });
    expect(del.status).toBe(200);
    const leftUpdates = await platform.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM mindmap_crdt_updates WHERE mindmap_id = ?",
    ).bind(mapId).first<{ count: number }>();
    expect(leftUpdates?.count).toBe(0);
  });
});

describe("AI chat persistence & streaming plan API (D1)", () => {
  it("persists structured plan/steps/outcome per mindmap with shared viewer read-only access, idempotent upsert, clear, and delete cleanup", async () => {
    const ownerCookie = await login("aichat-owner");
    const viewerCookie = await login("aichat-viewer");
    const strangerCookie = await login("aichat-stranger");
    const mapId = crypto.randomUUID();
    const initial = getTemplate("blank-organic").create();

    const saveMap = await request(`mindmaps/${mapId}`, "PUT", ownerCookie, initial, {
      "If-Match": '"0"',
      [OWNER_HEADER]: "aichat-owner",
    });
    expect(saveMap.status).toBe(200);

    // Share with viewer
    const shareRes = await request("shares", "POST", ownerCookie, {
      type: "mindmap",
      resourceId: mapId,
      role: "viewer",
    });
    expect(shareRes.status).toBe(201);
    const { token } = await shareRes.json() as { token: string };
    const accept = await request(`invites/${token}/accept`, "POST", viewerCookie);
    expect(accept.status).toBe(200);

    // Owner saves a user + assistant turn containing plan, steps, and outcome
    const postMessages = await request(`mindmaps/${mapId}/ai-chat`, "POST", ownerCookie, {
      messages: [
        { id: "u-1", role: "user", content: "规划 Q4 产品发布", createdAt: "2026-11-27T10:00:00.000Z" },
        {
          id: "a-1",
          role: "assistant",
          content: "已生成 Q4 发布导图",
          status: "done",
          plan: { goal: "梳理 Q4 发布节奏", approach: "按 4 个阶段拆解", steps: ["需求冻结", "灰度发布"] },
          steps: [
            { id: "analyze", phase: "analyze", title: "已解析上下文", status: "done" },
            { id: "b-1", phase: "execute", title: "写入分支「灰度发布」", status: "done", topicId: "ai-0-0", count: 3 },
          ],
          outcome: {
            summary: "已生成 Q4 发布导图",
            appliedCount: 4,
            stats: { addedNodes: 4, updatedNodes: 1, layoutChanged: "timeline", durationMs: 1200 },
            highlights: [{ topicId: "ai-0-0", title: "灰度发布" }],
          },
          intentSpec: {
            topic: "Q4 产品发布",
            goalSummary: "梳理 Q4 发布节奏",
            inputKind: "topic_seed",
            goalArchetype: "execution_plan",
            recommendedStructure: "timeline",
            granularity: "deep_actionable",
            audienceAndTone: { tone: "actionable" },
            groundingPolicy: "none",
            constraints: { includeTasks: true },
            ambiguity: { score: 0.15, assumptions: [] },
            routeTier: "A",
          },
          pivotSuggestions: [
            {
              id: "pivot-risks",
              label: "补齐风险矩阵",
              kind: "pivot_angle",
              prompt: "梳理 Q4 发布关键风险与应对预案",
              goalArchetype: "root_cause",
              structure: "matrix",
              action: "generate_map",
            },
          ],
          createdAt: "2026-11-27T10:00:02.000Z",
        },
      ],
    }, { [OWNER_HEADER]: "aichat-owner" });
    expect(postMessages.status).toBe(200);
    expect(await postMessages.json()).toEqual({ saved: 2 });

    // Re-posting the same IDs is idempotent (no duplicate rows)
    const repost = await request(`mindmaps/${mapId}/ai-chat`, "POST", ownerCookie, {
      messages: [{ id: "u-1", role: "user", content: "规划 Q4 产品发布" }],
    }, { [OWNER_HEADER]: "aichat-owner" });
    expect(repost.status).toBe(200);

    // Viewer can read full structured plan/steps/outcome history
    const viewerGet = await request(`mindmaps/${mapId}/ai-chat`, "GET", viewerCookie, undefined, {
      [OWNER_HEADER]: "aichat-viewer",
    });
    expect(viewerGet.status).toBe(200);
    const loaded = await viewerGet.json() as {
      messages: Array<{
        id: string;
        plan?: { goal: string };
        steps?: unknown[];
        outcome?: { stats: { addedNodes: number } };
        intentSpec?: { goalArchetype: string };
        pivotSuggestions?: Array<{ id: string }>;
      }>;
    };
    expect(loaded.messages).toHaveLength(2);
    expect(loaded.messages[1].plan?.goal).toBe("梳理 Q4 发布节奏");
    expect(loaded.messages[1].steps).toHaveLength(2);
    expect(loaded.messages[1].outcome?.stats.addedNodes).toBe(4);
    expect(loaded.messages[1].intentSpec?.goalArchetype).toBe("execution_plan");
    expect(loaded.messages[1].pivotSuggestions?.[0]?.id).toBe("pivot-risks");

    // Viewer cannot write or clear AI chat history
    const viewerPost = await request(`mindmaps/${mapId}/ai-chat`, "POST", viewerCookie, {
      messages: [{ id: "u-v", role: "user", content: "unauthorized" }],
    }, { [OWNER_HEADER]: "aichat-viewer" });
    expect(viewerPost.status).toBe(403);
    const viewerDelete = await request(`mindmaps/${mapId}/ai-chat`, "DELETE", viewerCookie, undefined, {
      [OWNER_HEADER]: "aichat-viewer",
    });
    expect(viewerDelete.status).toBe(403);

    // Stranger cannot see or write history
    const strangerGet = await request(`mindmaps/${mapId}/ai-chat`, "GET", strangerCookie, undefined, {
      [OWNER_HEADER]: "aichat-stranger",
    });
    expect(strangerGet.status).toBe(200);
    expect(await strangerGet.json()).toEqual({ messages: [] });
    const strangerPost = await request(`mindmaps/${mapId}/ai-chat`, "POST", strangerCookie, {
      messages: [{ id: "u-s", role: "user", content: "nope" }],
    }, { [OWNER_HEADER]: "aichat-stranger" });
    expect(strangerPost.status).toBe(404);

    // Mock AI stream emits structured `plan` event and accepts multi-turn `history`
    const streamRes = await worker.fetch(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, Cookie: ownerCookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "generate_map",
          prompt: "设计一套安静的软件",
          locale: "zh",
          history: [
            { role: "user", content: "先梳理核心原则" },
            { role: "assistant", content: "已列出四项原则", planSummary: "4 维拆解", resultSummary: "新增 8 节点" },
          ],
        }),
      }),
      { ...env, AI_ALLOW_MOCK: "true" },
    );
    expect(streamRes.status).toBe(200);
    const sseText = await streamRes.text();
    expect(sseText).toContain("event: plan");
    expect(sseText).toContain("event: map_patch");
    expect(sseText).toContain("event: done");

    // Owner DELETE /api/mindmaps/:id cleans up mindmap_ai_messages
    const delMap = await request(`mindmaps/${mapId}`, "DELETE", ownerCookie, undefined, {
      [OWNER_HEADER]: "aichat-owner",
    });
    expect(delMap.status).toBe(200);
    const leftMsgs = await platform.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM mindmap_ai_messages WHERE mindmap_id = ?",
    ).bind(mapId).first<{ count: number }>();
    expect(leftMsgs?.count).toBe(0);
  });
});

describe("Member management, access revocation, and workspace lifecycle (D1)", () => {
  it("lists, downgrades, upgrades, and removes mindmap members while clearing presence and revoking access", async () => {
    const owner = "revoke-owner", editor = "revoke-editor", outsider = "revoke-outsider";
    const [ownerCookie, editorCookie, outsiderCookie] = await Promise.all([owner, editor, outsider].map(login));
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${mapId}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    const inviteRes = await request("shares", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, role: "editor" });
    expect(inviteRes.status).toBe(201);
    const { token } = await inviteRes.json() as { token: string };
    const preview = await request("invites/preview", "GET", "", undefined, { Authorization: `Bearer ${token}` });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ type: "mindmap", id: mapId, role: "editor" });
    expect((await request("invites/accept", "POST", editorCookie, undefined, { Authorization: `Bearer ${token}` })).status).toBe(200);

    // Owner sees member with verified email; non-owners are rejected.
    expect((await request(`shares/members?type=mindmap&resourceId=${mapId}`, "GET", editorCookie)).status).toBe(404);
    expect((await request(`shares/members?type=mindmap&resourceId=${mapId}`, "GET", outsiderCookie)).status).toBe(404);
    const listed = await request(`shares/members?type=mindmap&resourceId=${mapId}`, "GET", ownerCookie);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([{ subject: editor, email: `${editor}@example.test`, role: "editor" }]);

    // Record live presence for editor.
    expect((await request(`mindmaps/${mapId}/collab`, "POST", editorCookie, { peerId: "peer-ed", name: "Editor" }, { [OWNER_HEADER]: editor })).status).toBe(200);

    // Owner downgrades editor -> viewer: writes are immediately blocked while reads still succeed.
    expect((await request("shares/members", "PATCH", editorCookie, { type: "mindmap", resourceId: mapId, subject: editor, role: "viewer" })).status).toBe(404);
    const downgraded = await request("shares/members", "PATCH", ownerCookie, { type: "mindmap", resourceId: mapId, subject: editor, role: "viewer" });
    expect(downgraded.status).toBe(200);
    expect(await downgraded.json()).toEqual({ subject: editor, role: "viewer" });
    expect((await request(`mindmaps/${mapId}`, "PUT", editorCookie, doc, { [OWNER_HEADER]: editor, "If-Match": '"1"' })).status).toBe(403);
    expect((await request(`mindmaps/${mapId}`, "GET", editorCookie, undefined, { [OWNER_HEADER]: editor })).status).toBe(200);

    // Owner removes member: access and live presence are immediately revoked.
    expect((await request("shares/members", "DELETE", outsiderCookie, { type: "mindmap", resourceId: mapId, subject: editor })).status).toBe(404);
    const removed = await request("shares/members", "DELETE", ownerCookie, { type: "mindmap", resourceId: mapId, subject: editor });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ removed: true });
    expect(await (await request(`shares/members?type=mindmap&resourceId=${mapId}`, "GET", ownerCookie)).json()).toEqual([]);
    expect(await (await request(`mindmaps/${mapId}`, "GET", editorCookie, undefined, { [OWNER_HEADER]: editor })).json()).toEqual({ revision: 0, document: null });
    expect((await request(`mindmaps/${mapId}/collab`, "GET", editorCookie, undefined, { [OWNER_HEADER]: editor })).status).toBe(404);
    const presenceLeft = await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_presence WHERE mindmap_id = ? AND actor = ?").bind(mapId, editor).first<number>("count");
    expect(presenceLeft).toBe(0);
  });

  it("supports workspace member removal, self-leave, moving maps back to personal, and deleting workspaces without losing maps", async () => {
    const owner = "ws-life-owner", alice = "ws-life-alice", bob = "ws-life-bob";
    const [ownerCookie, aliceCookie, bobCookie] = await Promise.all([owner, alice, bob].map(login));
    const spaceRes = await request("workspaces", "POST", ownerCookie, { name: "Lifecycle Team" });
    expect(spaceRes.status).toBe(201);
    const { id: spaceId } = await spaceRes.json() as { id: string };

    const shareRes = await request("shares", "POST", ownerCookie, { type: "workspace", resourceId: spaceId, role: "editor" });
    const { token } = await shareRes.json() as { token: string };
    expect((await request(`invites/${token}/accept`, "POST", aliceCookie)).status).toBe(200);
    expect((await request(`invites/${token}/accept`, "POST", bobCookie)).status).toBe(200);

    const mapA = crypto.randomUUID(), mapB = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${mapA}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": spaceId })).status).toBe(200);
    expect((await request(`mindmaps/${mapB}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": spaceId })).status).toBe(200);

    // Moving mapA back to personal space revokes workspace members' access to mapA immediately.
    const movedPersonal = await request("workspaces/personal/mindmaps", "POST", ownerCookie, { mindmapId: mapA });
    expect(movedPersonal.status).toBe(200);
    expect(await movedPersonal.json()).toEqual({ id: mapA, workspaceId: null });
    expect(await (await request(`mindmaps/${mapA}`, "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json()).toEqual({ revision: 0, document: null });

    // Alice leaves the workspace herself.
    expect((await request(`workspaces/${spaceId}/leave`, "POST", ownerCookie)).status).toBe(404);
    expect((await request(`workspaces/${spaceId}/leave`, "POST", aliceCookie)).status).toBe(200);
    expect(await (await request(`mindmaps/${mapB}`, "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json()).toEqual({ revision: 0, document: null });

    // Owner removes Bob, then deletes the workspace; mapB is detached to owner's personal space and preserved.
    expect((await request("shares/members", "DELETE", ownerCookie, { type: "workspace", resourceId: spaceId, subject: bob })).status).toBe(200);
    expect(await (await request(`mindmaps/${mapB}`, "GET", bobCookie, undefined, { [OWNER_HEADER]: bob })).json()).toEqual({ revision: 0, document: null });

    expect((await request(`workspaces/${spaceId}`, "DELETE", bobCookie)).status).toBe(404);
    expect((await request(`workspaces/${spaceId}`, "DELETE", ownerCookie)).status).toBe(200);
    const savedB = await request(`mindmaps/${mapB}`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner });
    expect(savedB.status).toBe(200);
    expect(await savedB.json()).toMatchObject({ revision: 1 });
    const rowB = await env.DB.prepare("SELECT workspace_id AS workspaceId FROM mindmaps WHERE id = ?").bind(mapB).first<{ workspaceId: string | null }>();
    expect(rowB?.workspaceId).toBeNull();
  });

  it("allows only the workspace owner to rename a workspace and enforces validation, origin, auth, and method checks", async () => {
    const owner = "ws-rename-owner", editor = "ws-rename-editor", viewer = "ws-rename-viewer", outsider = "ws-rename-outsider";
    const [ownerCookie, editorCookie, viewerCookie, outsiderCookie] = await Promise.all([owner, editor, viewer, outsider].map(login));

    const createdRes = await request("workspaces", "POST", ownerCookie, { name: "Original Space" });
    expect(createdRes.status).toBe(201);
    const { id: spaceId } = await createdRes.json() as { id: string };

    const editorInvite = await (await request("shares", "POST", ownerCookie, { type: "workspace", resourceId: spaceId, role: "editor" })).json() as { token: string };
    const viewerInvite = await (await request("shares", "POST", ownerCookie, { type: "workspace", resourceId: spaceId, role: "viewer" })).json() as { token: string };
    expect((await request(`invites/${editorInvite.token}/accept`, "POST", editorCookie)).status).toBe(200);
    expect((await request(`invites/${viewerInvite.token}/accept`, "POST", viewerCookie)).status).toBe(200);

    // Unauthenticated request -> 401
    expect((await request(`workspaces/${spaceId}`, "PATCH", "", { name: "No Auth" })).status).toBe(401);

    // Missing or wrong Origin -> 403
    expect((await request(`workspaces/${spaceId}`, "PATCH", ownerCookie, { name: "Wrong Origin" }, { Origin: "https://other.test" })).status).toBe(403);
    const missingOrigin = await worker.fetch(new Request(`${origin}/api/workspaces/${spaceId}`, {
      method: "PATCH",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "No Origin" }),
    }), env);
    expect(missingOrigin.status).toBe(403);

    // Unsupported method -> 405 with Allow: PATCH, DELETE
    const unsupported = await request(`workspaces/${spaceId}`, "PUT", ownerCookie, { name: "Wrong Method" });
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("Allow")).toBe("PATCH, DELETE");

    // Invalid workspace ID -> 400
    expect((await request("workspaces/not-a-uuid", "PATCH", ownerCookie, { name: "Valid Name" })).status).toBe(400);

    // Non-existent workspace -> 404 (including localized EN error)
    const missingSpace = await request(`workspaces/${crypto.randomUUID()}`, "PATCH", ownerCookie, { name: "Valid Name" }, { "X-Loomind-Locale": "en" });
    expect(missingSpace.status).toBe(404);
    expect(await missingSpace.json()).toEqual({ error: "Workspace not found or you cannot rename it." });

    // Invalid names -> 400 (empty, whitespace-only, >80 chars, >240 UTF-8 bytes, control chars, non-string)
    const invalidBodies: unknown[] = [
      {},
      { name: "" },
      { name: "   \t  " },
      { name: "a".repeat(81) },
      { name: "😀".repeat(61) }, // 61 codepoints <= 80, 244 UTF-8 bytes > 240
      { name: "Bad\u0000Name" },
      { name: "Bad\nName" },
      { name: "Bad\u007fName" },
      { name: 123 },
    ];
    for (const body of invalidBodies) {
      expect((await request(`workspaces/${spaceId}`, "PATCH", ownerCookie, body)).status).toBe(400);
    }

    // Non-owners (editor, viewer, outsider) -> 404 and name remains unchanged
    for (const [label, cookie] of [["editor", editorCookie], ["viewer", viewerCookie], ["outsider", outsiderCookie]] as const) {
      const res = await request(`workspaces/${spaceId}`, "PATCH", cookie, { name: `Renamed by ${label}` });
      expect(res.status).toBe(404);
    }
    const unchangedSpaces = await (await request("workspaces", "GET", ownerCookie)).json() as Array<{ id: string; name: string }>;
    expect(unchangedSpaces.find((s) => s.id === spaceId)?.name).toBe("Original Space");

    // Owner renames successfully (trims whitespace, accepts 80 codepoints / <=240 UTF-8 bytes)
    const renamedRes = await request(`workspaces/${spaceId}`, "PATCH", ownerCookie, { name: "  产品研发空间  " });
    expect(renamedRes.status).toBe(200);
    expect(await renamedRes.json()).toEqual({ id: spaceId, name: "产品研发空间" });

    // Reflected in GET /api/workspaces (for owner and members) and GET /api/workspace/bootstrap
    const ownerSpaces = await (await request("workspaces", "GET", ownerCookie)).json() as Array<{ id: string; name: string }>;
    expect(ownerSpaces.find((s) => s.id === spaceId)?.name).toBe("产品研发空间");
    const editorSpaces = await (await request("workspaces", "GET", editorCookie)).json() as Array<{ id: string; name: string }>;
    expect(editorSpaces.find((s) => s.id === spaceId)?.name).toBe("产品研发空间");
    const bootstrapRes = await request("workspace/bootstrap", "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner });
    expect(bootstrapRes.status).toBe(200);
    const bootstrap = await bootstrapRes.json() as { workspaces: Array<{ id: string; name: string }> };
    expect(bootstrap.workspaces.find((s) => s.id === spaceId)?.name).toBe("产品研发空间");

    // Boundary check: exactly 80 ASCII chars and exactly 60 4-byte emoji (240 bytes) succeed
    const maxAscii = "a".repeat(80);
    const asciiRes = await request(`workspaces/${spaceId}`, "PATCH", ownerCookie, { name: maxAscii });
    expect(asciiRes.status).toBe(200);
    expect(await asciiRes.json()).toEqual({ id: spaceId, name: maxAscii });

    const maxBytesEmoji = "😀".repeat(60); // 60 codepoints, 240 UTF-8 bytes
    const emojiRes = await request(`workspaces/${spaceId}`, "PATCH", ownerCookie, { name: maxBytesEmoji });
    expect(emojiRes.status).toBe(200);
    expect(await emojiRes.json()).toEqual({ id: spaceId, name: maxBytesEmoji });
  });

  it("localizes Worker API error responses into English when X-Loomind-Locale or Accept-Language requests English", async () => {
    const enHeader = { "X-Loomind-Locale": "en" };
    const unauth = await request("mindmaps", "GET", "", undefined, enHeader);
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toEqual({ error: "Session expired. Please sign in again to sync." });

    const notFound = await request("unknown-route", "GET", "", undefined, { "Accept-Language": "en-US,en;q=0.9" });
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toEqual({ error: "Endpoint not found." });

    const defaultZh = await request("unknown-route", "GET", "");
    expect(defaultZh.status).toBe(404);
    expect(await defaultZh.json()).toEqual({ error: "接口不存在。" });

    const owner = "i18n-owner";
    const cookie = await login(owner);
    const badSpace = await request("workspaces", "POST", cookie, { name: "" }, enHeader);
    expect(badSpace.status).toBe(400);
    expect(await badSpace.json()).toEqual({ error: "Workspace name must be between 1 and 80 characters." });

  });

  it("returns not found for the retired webpage importer", async () => {
    const cookie = await login("retired-importer-owner");
    const headers = { "X-Loomind-Locale": "en" };
    for (const session of ["", cookie]) {
      for (const method of ["GET", "POST"]) {
        const response = await request("sources/webpage", method, session, method === "POST" ? { url: "https://example.test/article" } : undefined, headers);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "Endpoint not found." });
      }
    }
  });

  it("supports direct account invitations by email with inbox accept, decline, revoke, and anti-enumeration", async () => {
    const owner = "direct-owner", invitee = "direct-invitee", decliner = "direct-decliner", outsider = "direct-outsider";
    const [ownerCookie, inviteeCookie, declinerCookie, outsiderCookie] = await Promise.all([owner, invitee, decliner, outsider].map(login));
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${mapId}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    // Validation & self-invite guard (including English error localization)
    const badEmail = await request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: "not-an-email", role: "viewer" }, { "X-Loomind-Locale": "en" });
    expect(badEmail.status).toBe(400);
    expect(await badEmail.json()).toEqual({ error: "Please enter a valid email address." });
    expect((await request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: `${owner}@example.test`, role: "editor" })).status).toBe(400);
    expect((await request("shares/direct", "POST", outsiderCookie, { type: "mindmap", resourceId: mapId, email: `${invitee}@example.test`, role: "editor" })).status).toBe(404);

    // Pre-invite to an account that has never signed in still succeeds identically (no account enumeration)
    const preInvite = await request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: "Never-Signed-In@Example.Test", role: "viewer" });
    expect(preInvite.status).toBe(201);
    const { id: preId } = await preInvite.json() as { id: string; email: string };
    // Owner can revoke pending direct invite
    expect((await request(`shares/direct/${preId}`, "DELETE", outsiderCookie)).status).toBe(404);
    expect((await request(`shares/direct/${preId}`, "DELETE", ownerCookie)).status).toBe(200);

    // Send viewer invite to invitee, then resend as editor -> idempotent update (single pending row)
    const firstSend = await request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: `  ${invitee.toUpperCase()}@Example.Test `, role: "viewer" });
    expect(firstSend.status).toBe(201);
    const { id: directId } = await firstSend.json() as { id: string };
    const resent = await request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: `${invitee}@example.test`, role: "editor" });
    expect(resent.status).toBe(200);
    expect(await resent.json()).toMatchObject({ id: directId, email: `${invitee}@example.test`, role: "editor" });

    const ownerPending = await (await request(`shares/direct?type=mindmap&resourceId=${mapId}`, "GET", ownerCookie)).json() as Array<{ id: string; email: string; role: string }>;
    expect(ownerPending).toHaveLength(1);
    expect(ownerPending[0]).toMatchObject({ id: directId, email: `${invitee}@example.test`, role: "editor" });

    // Unauthenticated inbox rejected; outsider sees empty inbox and cannot accept/decline invitee's invite
    expect((await request("invites/inbox", "GET")).status).toBe(401);
    expect(await (await request("invites/inbox", "GET", outsiderCookie)).json()).toEqual([]);
    expect((await request(`invites/inbox/${directId}/accept`, "POST", outsiderCookie)).status).toBe(404);
    expect((await request(`invites/inbox/${directId}/decline`, "POST", outsiderCookie)).status).toBe(404);

    // Invitee sees the pending invitation in their inbox and accepts it
    const inbox = await (await request("invites/inbox", "GET", inviteeCookie)).json() as Array<{ id: string; type: string; resourceId: string; role: string; inviterEmail: string }>;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ id: directId, type: "mindmap", resourceId: mapId, role: "editor", inviterEmail: `${owner}@example.test` });
    const accepted = await request(`invites/inbox/${directId}/accept`, "POST", inviteeCookie);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ accepted: true, type: "mindmap", id: mapId });

    // Inbox & pending list are now empty, double-accept returns 404, invitee has editor access, and re-inviting member returns 409
    expect(await (await request("invites/inbox", "GET", inviteeCookie)).json()).toEqual([]);
    expect((await request(`invites/inbox/${directId}/accept`, "POST", inviteeCookie)).status).toBe(404);
    expect((await request(`mindmaps/${mapId}`, "GET", inviteeCookie, undefined, { [OWNER_HEADER]: invitee })).status).toBe(200);
    expect((await request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: `${invitee}@example.test`, role: "viewer" })).status).toBe(409);

    // Workspace direct invite: decliner declines -> no workspace access granted
    const wsRes = await request("workspaces", "POST", ownerCookie, { name: "Direct Team" });
    const { id: wsId } = await wsRes.json() as { id: string };
    const wsInviteRes = await request("shares/direct", "POST", ownerCookie, { type: "workspace", resourceId: wsId, email: `${decliner}@example.test`, role: "viewer" });
    expect(wsInviteRes.status).toBe(201);
    const { id: wsInviteId } = await wsInviteRes.json() as { id: string };
    expect((await request(`invites/inbox/${wsInviteId}/decline`, "POST", declinerCookie)).status).toBe(200);
    expect(await (await request("invites/inbox", "GET", declinerCookie)).json()).toEqual([]);
    expect(await (await request("workspaces", "GET", declinerCookie)).json()).toEqual([]);

    // Deleting the workspace cleans up pending direct invites for that workspace
    expect((await request("shares/direct", "POST", ownerCookie, { type: "workspace", resourceId: wsId, email: `${outsider}@example.test`, role: "viewer" })).status).toBe(201);
    expect((await request(`workspaces/${wsId}`, "DELETE", ownerCookie)).status).toBe(200);
    expect(await (await request("invites/inbox", "GET", outsiderCookie)).json()).toEqual([]);
  });

  it("enforces AI chat actor ownership, unique pending direct invites under concurrency, and cleaned schema indexes", async () => {
    const owner = "atomic-owner", editor = "atomic-editor";
    const [ownerCookie, editorCookie] = await Promise.all([owner, editor].map(login));
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${mapId}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    // Grant editor access
    const inviteRes = await request("shares", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, role: "editor" });
    expect(inviteRes.status).toBe(201);
    const { token } = await inviteRes.json() as { token: string };
    expect((await request(`invites/${token}/accept`, "POST", editorCookie)).status).toBe(200);

    // Owner writes a message; another editor cannot overwrite that message ID's payload
    expect((await request(`mindmaps/${mapId}/ai-chat`, "POST", ownerCookie, {
      messages: [{ id: "m-owner-1", role: "user", content: "Original owner message" }],
    }, { [OWNER_HEADER]: owner })).status).toBe(200);

    const hijack = await request(`mindmaps/${mapId}/ai-chat`, "POST", editorCookie, {
      messages: [{ id: "m-owner-1", role: "user", content: "Tampered by other editor" }],
    }, { [OWNER_HEADER]: editor });
    expect(hijack.status).toBe(200);
    expect(await hijack.json()).toEqual({ saved: 0 });

    const history = await (await request(`mindmaps/${mapId}/ai-chat`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as {
      messages: Array<{ id: string; content: string }>;
    };
    expect(history.messages).toHaveLength(1);
    expect(history.messages[0].content).toBe("Original owner message");

    // Concurrent duplicate direct invites collapse to one pending row
    const raceEmail = "concurrent-target@example.test";
    const results = await Promise.all([
      request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: raceEmail, role: "viewer" }),
      request("shares/direct", "POST", ownerCookie, { type: "mindmap", resourceId: mapId, email: raceEmail, role: "editor" }),
    ]);
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    const pendingRows = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM direct_invites WHERE type = 'mindmap' AND resource_id = ? AND invitee_email = ? AND status = 'pending'",
    ).bind(mapId, raceEmail).first<number>("count");
    expect(pendingRows).toBe(1);

    // Migration 0018 dropped redundant mindmap_revisions_lookup and added direct_invites indexes
    const idxRows = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all<{ name: string }>();
    const idxNames = new Set(idxRows.results.map((r) => r.name));
    expect(idxNames.has("mindmap_revisions_lookup")).toBe(false);
    expect(idxNames.has("direct_invites_pending_unique")).toBe(true);
    expect(idxNames.has("direct_invites_inviter_pending")).toBe(true);
  });
});

it("records map-save outcomes and existing byte counts without document or account data", async () => {
  const owner = "metrics-private-owner";
  const cookie = await login(owner);
  const doc = getTemplate("blank-organic").create();
  doc.sheets[0].rootTopic.note = { format: "markdown", text: "private document note" };
  const id = crypto.randomUUID();
  const captured = captureMetrics();
  const previous = env.METRICS;
  env.METRICS = captured.dataset;
  const sampling = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    const headers = { [OWNER_HEADER]: owner, "If-Match": '"0"' };
    const saved = await request(`mindmaps/${id}`, "PUT", cookie, doc, headers);
    expect(saved.status).toBe(200);
    expect(saved.headers.get("X-Request-Id")).toBe(captured.records()[0].request_id);
    expect(captured.records()[0]).toMatchObject({ route: "/api/mindmaps/:id", method: "PUT", status: 200, revision: 1,
      document_bytes: new TextEncoder().encode(JSON.stringify(doc)).byteLength });
    expect((await request(`mindmaps/${id}`, "PUT", cookie, doc, headers)).status).toBe(409);
    expect((await request(`mindmaps/${id}`, "PUT", cookie, doc, { ...headers, "If-Match": '"1"', "Content-Length": String(DRAFT_LIMIT + 1) })).status).toBe(413);
    const entries = captured.records();
    expect(entries.map((entry) => entry.status)).toEqual([200, 409, 413]);
    expect(entries[1].revision).toBe(-1);
    expect(entries[2].document_bytes).toBe(-1);
    expect(JSON.stringify(captured.points)).not.toContain(owner);
    expect(JSON.stringify(captured.points)).not.toContain(id);
    expect(JSON.stringify(captured.points)).not.toContain("private document note");
    env.METRICS = { writeDataPoint() { throw new Error("private analytics failure"); } };
    const next = await request(`mindmaps/${id}`, "PUT", cookie, doc, { ...headers, "If-Match": '"1"' });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ revision: 2 });
  } finally { env.METRICS = previous; sampling.mockRestore(); }
});

describe("Phase 1 Worker API: soft-delete Trash, Named Milestones & Red Team AI", () => {
  it("soft-deletes to Trash, revokes public visibility while trashed, blocks non-owner restore, and supports restore & restore-as-copy", async () => {
    const owner = "trash-owner";
    const other = "trash-intruder";
    const ownerCookie = await login(owner);
    const otherCookie = await login(other);
    const id = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText("Recoverable Strategy");

    const saved = await request(`mindmaps/${id}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' });
    expect(saved.status).toBe(200);
    expect(Number(saved.headers.get("X-Loomind-Document-Bytes"))).toBeGreaterThan(0);
    expect(Number(saved.headers.get("X-Loomind-Document-Limit"))).toBe(DRAFT_LIMIT);

    // Enable public link before trashing
    const linkRes = await request(`mindmaps/${id}/public-link`, "PUT", ownerCookie);
    expect(linkRes.status).toBe(200);
    const { token } = await linkRes.json() as { token: string };
    expect((await request(`public-maps/${id}`, "GET", "", undefined, { Authorization: `Bearer ${token}` })).status).toBe(200);

    // Soft-delete into Trash
    const trashed = await request(`mindmaps/${id}?trash=true`, "DELETE", ownerCookie, undefined, { [OWNER_HEADER]: owner });
    expect(trashed.status).toBe(200);
    expect(await trashed.json()).toEqual({ deleted: true, trashed: true });

    // Invisible in active list, direct read, and public read
    const activeList = await (await request("mindmaps", "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as Array<{ id: string }>;
    expect(activeList.some((m) => m.id === id)).toBe(false);
    expect(await (await request(`mindmaps/${id}`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json()).toEqual({ revision: 0, document: null });
    expect((await request(`public-maps/${id}`, "GET", "", undefined, { Authorization: `Bearer ${token}` })).status).toBe(404);

    // Listed in owner's Trash
    const trashList = await (await request("mindmaps/trash", "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as Array<{ id: string }>;
    expect(trashList.some((m) => m.id === id)).toBe(true);

    // Another user cannot restore owner's trashed map
    expect((await request(`mindmaps/${id}/restore`, "POST", otherCookie, { asCopy: false }, { [OWNER_HEADER]: other })).status).toBe(404);

    // Restore as copy creates a brand-new map
    const copyRes = await request(`mindmaps/${id}/restore`, "POST", ownerCookie, { asCopy: true }, { [OWNER_HEADER]: owner });
    expect(copyRes.status).toBe(201);
    const copyData = await copyRes.json() as { restored: boolean; id: string; asCopy: boolean };
    expect(copyData.restored).toBe(true);
    expect(copyData.asCopy).toBe(true);
    expect(copyData.id).not.toBe(id);

    // Restore original in place makes it visible again
    const restoreRes = await request(`mindmaps/${id}/restore`, "POST", ownerCookie, { asCopy: false }, { [OWNER_HEADER]: owner });
    expect(restoreRes.status).toBe(200);
    expect(await restoreRes.json()).toEqual({ restored: true, id, asCopy: false });
    const restoredRead = await (await request(`mindmaps/${id}`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as { revision: number };
    expect(restoredRead.revision).toBe(1);
  });

  it("blocks share links and direct invites for trashed mindmaps and empties only the owner's trash", async () => {
    const owner = "trash-purge-owner";
    const other = "trash-purge-other";
    const [ownerCookie, otherCookie] = await Promise.all([login(owner), login(other)]);
    const mapA = crypto.randomUUID(), mapB = crypto.randomUUID(), keepMap = crypto.randomUUID(), otherMap = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText("Purge Target");

    for (const [id, who, cookie] of [
      [mapA, owner, ownerCookie],
      [mapB, owner, ownerCookie],
      [keepMap, owner, ownerCookie],
      [otherMap, other, otherCookie],
    ] as const) {
      expect((await request(`mindmaps/${id}`, "PUT", cookie, doc, { [OWNER_HEADER]: who, "If-Match": '"0"' })).status).toBe(200);
    }

    // Create a share link, direct invite, active member, and presence on mapA before soft-deleting it.
    const member = "trash-purge-member";
    const memberCookie = await login(member);
    const shareRes = await request("shares", "POST", ownerCookie, { type: "mindmap", resourceId: mapA, role: "viewer" });
    expect(shareRes.status).toBe(201);
    const { id: shareId, token: shareToken } = await shareRes.json() as { id: string; token: string };
    expect((await request("invites/accept", "POST", memberCookie, undefined, { Authorization: `Bearer ${shareToken}` })).status).toBe(200);
    expect((await request(`mindmaps/${mapA}/collab`, "POST", memberCookie, { peerId: "peer-trash", name: "Member" }, { [OWNER_HEADER]: member })).status).toBe(200);
    const directRes = await request("shares/direct", "POST", ownerCookie, {
      type: "mindmap",
      resourceId: mapA,
      email: `${other}@example.com`,
      role: "editor",
    });
    expect(directRes.status).toBe(201);
    const { id: directId } = await directRes.json() as { id: string };

    // Soft-delete mapA, mapB (owner) and otherMap (other).
    expect((await request(`mindmaps/${mapA}?trash=true`, "DELETE", ownerCookie, undefined, { [OWNER_HEADER]: owner })).status).toBe(200);
    expect((await request(`mindmaps/${mapB}?trash=true`, "DELETE", ownerCookie, undefined, { [OWNER_HEADER]: owner })).status).toBe(200);
    expect((await request(`mindmaps/${otherMap}?trash=true`, "DELETE", otherCookie, undefined, { [OWNER_HEADER]: other })).status).toBe(200);

    // Invites, new shares, and share management mutations for trashed mapA must be rejected with 404.
    expect((await request("invites/preview", "GET", "", undefined, { Authorization: `Bearer ${shareToken}` })).status).toBe(404);
    expect((await request("invites/accept", "POST", otherCookie, undefined, { Authorization: `Bearer ${shareToken}` })).status).toBe(404);
    expect((await (await request("invites/inbox", "GET", otherCookie)).json())).toEqual([]);
    expect((await request(`invites/inbox/${directId}/accept`, "POST", otherCookie, {})).status).toBe(404);
    expect((await request("shares", "POST", ownerCookie, { type: "mindmap", resourceId: mapA, role: "viewer" })).status).toBe(404);
    expect((await request(`shares/${shareId}`, "DELETE", ownerCookie)).status).toBe(404);
    expect((await request(`shares/direct/${directId}`, "DELETE", ownerCookie)).status).toBe(404);
    expect((await request("shares/members", "PATCH", ownerCookie, { type: "mindmap", resourceId: mapA, subject: member, role: "editor" })).status).toBe(404);
    expect((await request("shares/members", "DELETE", ownerCookie, { type: "mindmap", resourceId: mapA, subject: member })).status).toBe(404);
    // Underlying invite & membership rows remain untouched while in trash (no silent side-effect mutation).
    expect(await env.DB.prepare("SELECT revoked_at FROM share_invites WHERE id = ?").bind(shareId).first<number | null>("revoked_at")).toBeNull();
    expect(await env.DB.prepare("SELECT status FROM direct_invites WHERE id = ?").bind(directId).first<string>("status")).toBe("pending");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_members WHERE mindmap_id = ? AND subject = ?").bind(mapA, member).first<number>("count")).toBe(1);

    // Empty Trash purges only owner's trashed maps while keeping owner's active map and other's trashed map.
    expect((await request("mindmaps/trash", "DELETE", ownerCookie, undefined, { [OWNER_HEADER]: owner, Origin: "https://other.test" })).status).toBe(403);
    const emptyRes = await request("mindmaps/trash", "DELETE", ownerCookie, undefined, { [OWNER_HEADER]: owner });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({ deleted: 2 });

    expect(await (await request("mindmaps/trash", "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json()).toEqual([]);
    const ownerActive = await (await request("mindmaps", "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as Array<{ id: string }>;
    expect(ownerActive.map((m) => m.id)).toEqual([keepMap]);
    const otherTrash = await (await request("mindmaps/trash", "GET", otherCookie, undefined, { [OWNER_HEADER]: other })).json() as Array<{ id: string }>;
    expect(otherTrash.map((m) => m.id)).toEqual([otherMap]);
  });

  it("optionally moves only the workspace owner's maps to Trash when deleting a workspace while preserving other members' maps", async () => {
    const owner = "ws-trash-owner";
    const editor = "ws-trash-editor";
    const [ownerCookie, editorCookie] = await Promise.all([login(owner), login(editor)]);

    const spaceRes = await request("workspaces", "POST", ownerCookie, { name: "Archive Team" });
    expect(spaceRes.status).toBe(201);
    const { id: spaceId } = await spaceRes.json() as { id: string };

    const shareRes = await request("shares", "POST", ownerCookie, { type: "workspace", resourceId: spaceId, role: "editor" });
    const { token } = await shareRes.json() as { token: string };
    expect((await request("invites/accept", "POST", editorCookie, undefined, { Authorization: `Bearer ${token}` })).status).toBe(200);

    const ownerMap = crypto.randomUUID(), editorMap = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${ownerMap}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": spaceId })).status).toBe(200);
    expect((await request(`mindmaps/${editorMap}`, "PUT", editorCookie, doc, { [OWNER_HEADER]: editor, "If-Match": '"0"', "X-Loomind-Workspace": spaceId })).status).toBe(200);

    const delRes = await request(`workspaces/${spaceId}?trashOwnedMaps=true`, "DELETE", ownerCookie);
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ deleted: true, trashedOwnedMaps: 1 });

    // Owner's map is now in owner's Trash with workspace_id cleared, and can be restored cleanly to Personal.
    const ownerTrash = await (await request("mindmaps/trash", "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as Array<{ id: string; workspaceId: string | null }>;
    expect(ownerTrash.find((m) => m.id === ownerMap)).toMatchObject({ id: ownerMap, workspaceId: null });
    expect((await request(`mindmaps/${ownerMap}/restore`, "POST", ownerCookie, { asCopy: false }, { [OWNER_HEADER]: owner })).status).toBe(200);

    // Editor's map is untouched and safely detached to editor's Personal space.
    const editorMaps = await (await request("mindmaps", "GET", editorCookie, undefined, { [OWNER_HEADER]: editor })).json() as Array<{ id: string; workspaceId: string | null }>;
    expect(editorMaps.find((m) => m.id === editorMap)).toMatchObject({ id: editorMap, workspaceId: null });
  });

  it("preserves Named Milestones even after more than 20 automatic revisions", async () => {
    const owner = "milestone-owner";
    const cookie = await login(owner);
    const id = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();

    for (let rev = 0; rev < 22; rev += 1) {
      doc.sheets[0].rootTopic.title = createRichText(`Milestone Draft v${rev + 1}`);
      const res = await request(`mindmaps/${id}`, "PUT", cookie, doc, {
        [OWNER_HEADER]: owner,
        "If-Match": `"${rev}"`,
      });
      expect(res.status).toBe(200);
      if (rev === 0) {
        const ms = await request(`mindmaps/${id}/revisions/1/milestone`, "POST", cookie, { name: "Kickoff Baseline" }, { [OWNER_HEADER]: owner });
        expect(ms.status).toBe(200);
        expect(await ms.json()).toEqual({ revision: 1, milestoneName: "Kickoff Baseline", isMilestone: true });
      }
    }

    const listRes = await request(`mindmaps/${id}/revisions`, "GET", cookie, undefined, { [OWNER_HEADER]: owner });
    expect(listRes.status).toBe(200);
    const list = await listRes.json() as Array<{ revision: number; milestoneName?: string | null; isMilestone?: boolean }>;
    const v1 = list.find((r) => r.revision === 1);
    expect(v1).toBeDefined();
    expect(v1?.isMilestone).toBe(true);
    expect(v1?.milestoneName).toBe("Kickoff Baseline");
  });

  it("supports Red Team critique intent and grounded sourcePassages in AI stream", async () => {
    const owner = "critique-owner";
    const cookie = await login(owner);
    const prevAllowMock = env.AI_ALLOW_MOCK;
    env.AI_ALLOW_MOCK = "true";
    try {
      const res = await request("ai/stream", "POST", cookie, {
        tier: "pro",
        intent: "critique",
        prompt: "Audit assumptions",
        locale: "en",
        targetTopicId: "root",
        context: { outline: { id: "root", title: "Launch Strategy" } },
        sourcePassages: [
          { id: "src-1", sourceName: "Report.pdf", sourceKind: "pdf", locator: "p.4", quote: "Target latency < 50ms." },
        ],
      });
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("[Red Team]");
      expect(body).toContain("Completed Red Team audit");
    } finally {
      env.AI_ALLOW_MOCK = prevAllowMock;
    }
  });
});

describe("Phase 2 Worker API: Personal API Tokens, MCP v1 Agent API & FTS5 Knowledge Graph", () => {
  it("issues SHA-256 hashed API tokens, powers /api/v1 agent workflows, and enforces scope & revocation", async () => {
    const owner = "mcp-owner";
    const cookie = await login(owner);

    // Create write token
    const tokRes = await request("tokens", "POST", cookie, { name: "Claude Code", scope: "maps:write" });
    expect(tokRes.status).toBe(201);
    const createdTok = await tokRes.json() as { id: string; token: string; prefix: string };
    expect(createdTok.token.startsWith("lm_pat_")).toBe(true);

    // Raw token must NOT be stored in D1
    const dbRow = await env.DB.prepare("SELECT token_hash FROM api_tokens WHERE id = ?").bind(createdTok.id).first<{ token_hash: string }>();
    expect(dbRow?.token_hash).toHaveLength(64);
    expect(dbRow?.token_hash).not.toBe(createdTok.token);

    // Create map via /api/v1/maps using Bearer token
    const bearer = { Authorization: `Bearer ${createdTok.token}` };
    const createMapRes = await request("v1/maps", "POST", "", {
      title: "Agent Architecture",
      outlineMarkdown: "# Agent Architecture\n- Planner\n- Executor",
      structure: "logic",
    }, bearer);
    expect(createMapRes.status).toBe(201);
    const createdMap = await createMapRes.json() as { id: string; revision: number };

    // Read map outline via /api/v1/maps/:id
    const readRes = await request(`v1/maps/${createdMap.id}`, "GET", "", undefined, bearer);
    expect(readRes.status).toBe(200);
    const mapPayload = await readRes.json() as { outline: { outline: { id: string; title: string } } };
    expect(mapPayload.outline.outline.title).toBe("Agent Architecture");

    // Apply incremental command via /api/v1/maps/:id/commands
    const cmdRes = await request(`v1/maps/${createdMap.id}/commands`, "POST", "", {
      ops: [{ kind: "addChildren", targetTopicId: mapPayload.outline.outline.id, items: [{ title: "Memory Layer", labels: ["Core"] }] }],
    }, bearer);
    expect(cmdRes.status).toBe(200);
    const cmdData = await cmdRes.json() as { revision: number; appliedCount: number };
    expect(cmdData.revision).toBe(2);
    expect(cmdData.appliedCount).toBe(1);

    // Revoking token blocks further access immediately
    expect((await request(`tokens/${createdTok.id}`, "DELETE", cookie)).status).toBe(200);
    expect((await request("v1/maps", "GET", "", undefined, bearer)).status).toBe(401);
  });

  it("indexes cross-map FTS5/CJK search & backlinks with strict permission isolation", async () => {
    const alice = "kg-alice";
    const bob = "kg-bob";
    const aliceCookie = await login(alice);
    const bobCookie = await login(bob);

    const targetId = crypto.randomUUID();
    const targetDoc = getTemplate("blank-organic").create();
    targetDoc.sheets[0].rootTopic.title = createRichText("Quantum Storage Specification");
    targetDoc.sheets[0].rootTopic.note = { format: "markdown", text: "零信任架构与跨图知识图谱核心笔记" };
    expect((await request(`mindmaps/${targetId}`, "PUT", aliceCookie, targetDoc, { [OWNER_HEADER]: alice, "If-Match": '"0"' })).status).toBe(200);

    const sourceId = crypto.randomUUID();
    const sourceDoc = getTemplate("blank-organic").create();
    sourceDoc.sheets[0].rootTopic.title = createRichText("Quarterly Review");
    sourceDoc.sheets[0].rootTopic.href = { kind: "mapTopic", mapId: targetId, target: targetDoc.sheets[0].rootTopic.id, label: "Spec" };
    expect((await request(`mindmaps/${sourceId}`, "PUT", aliceCookie, sourceDoc, { [OWNER_HEADER]: alice, "If-Match": '"0"' })).status).toBe(200);

    // Alice finds both English FTS5 and Chinese substring matches
    const enSearch = await (await request("knowledge/search?q=Quantum", "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json() as {
      results: Array<{ mapId: string }>;
    };
    expect(enSearch.results.some((r) => r.mapId === targetId)).toBe(true);

    const zhSearch = await (await request(`knowledge/search?q=${encodeURIComponent("跨图知识")}`, "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json() as {
      results: Array<{ mapId: string }>;
    };
    expect(zhSearch.results.some((r) => r.mapId === targetId)).toBe(true);

    // Bob MUST NOT see Alice's private nodes
    const bobSearch = await (await request("knowledge/search?q=Quantum", "GET", bobCookie, undefined, { [OWNER_HEADER]: bob })).json() as {
      results: Array<{ mapId: string }>;
    };
    expect(bobSearch.results).toHaveLength(0);

    // Alice sees backlink from sourceId -> targetId
    const backlinks = await (await request(`mindmaps/${targetId}/backlinks`, "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json() as {
      backlinks: Array<{ sourceMapId: string; targetTopicId: string }>;
    };
    expect(backlinks.backlinks).toHaveLength(1);
    expect(backlinks.backlinks[0].sourceMapId).toBe(sourceId);
  });

  it("returns 404 for removed voice transcription and external media endpoints", async () => {
    const owner = "removed-routes-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    expect((await request("ai/transcribe", "POST", cookie)).status).toBe(404);
    expect((await request(`mindmaps/${mapId}/media`, "POST", cookie, {})).status).toBe(404);
  });
});

describe("Phase 3 Worker API: Public Link Controls, Follow-Me Presence, Review Mentions & Account Plans", () => {
  it("enforces password protection, note hiding, pinned revision, and expiry on public links", async () => {
    const owner = "p3-share-owner";
    const cookie = await login(owner);
    const id = crypto.randomUUID();
    const doc1 = getTemplate("blank-organic").create();
    doc1.sheets[0].rootTopic.title = createRichText("Pinned v1");
    doc1.sheets[0].rootTopic.note = { format: "markdown", text: "Internal secret note" };
    expect((await request(`mindmaps/${id}`, "PUT", cookie, doc1, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    const doc2 = structuredClone(doc1);
    doc2.sheets[0].rootTopic.title = createRichText("Live v2");
    expect((await request(`mindmaps/${id}`, "PUT", cookie, doc2, { [OWNER_HEADER]: owner, "If-Match": '"1"' })).status).toBe(200);

    // Configure password + hideNotes + pinnedRevision = 1
    const pubRes = await request(`mindmaps/${id}/public-link`, "PUT", cookie, {
      password: "secret-pass",
      hideNotes: true,
      pinnedRevision: 1,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(pubRes.status).toBe(200);
    const { token, controls } = await pubRes.json() as { token: string; controls: { hasPassword: boolean; hideNotes: boolean; pinnedRevision: number } };
    expect(controls).toMatchObject({ hasPassword: true, hideNotes: true, pinnedRevision: 1 });

    // Missing or wrong password returns 401 passwordRequired
    const noPass = await request(`public-maps/${id}`, "GET", "", undefined, { Authorization: `Bearer ${token}` });
    expect(noPass.status).toBe(401);
    expect(await noPass.json()).toMatchObject({ passwordRequired: true });

    // Correct password returns pinned v1 with notes stripped
    const okRes = await request(`public-maps/${id}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "X-Loomind-Share-Password": "secret-pass",
    });
    expect(okRes.status).toBe(200);
    const okData = await okRes.json() as { revision: number; document: typeof doc1 };
    expect(okData.revision).toBe(1);
    expect(okData.document.sheets[0].rootTopic.note).toBeUndefined();

    // Expired link returns 404
    await request(`mindmaps/${id}/public-link`, "PUT", cookie, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect((await request(`public-maps/${id}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "X-Loomind-Share-Password": "secret-pass",
    })).status).toBe(404);
  });

  it("broadcasts Follow-Me presenter viewport, extracts review @mentions/unread counts, and reports live account entitlements", async () => {
    const owner = "p3-team-owner";
    const cookie = await login(owner);
    const id = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${id}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    // Broadcast Follow-Me presenter presence
    const presRes = await request(`mindmaps/${id}/collab`, "POST", cookie, {
      peerId: "presenter-1",
      name: "Alice",
      color: "#10B981FF",
      selectedTopicIds: [doc.sheets[0].rootTopic.id],
      presenting: true,
      viewport: { x: 120, y: -40, scale: 1.25, sheetId: doc.sheets[0].id },
    }, { [OWNER_HEADER]: owner });
    expect(presRes.status).toBe(200);
    const presData = await presRes.json() as { peers: Array<{ presenting?: boolean; viewport?: { x: number; scale: number } }> };
    expect(presData.peers[0].presenting).toBe(true);
    expect(presData.peers[0].viewport).toMatchObject({ x: 120, scale: 1.25 });

    // Create comment with @mention, filter by status, and mark read
    const commentRes = await request(`mindmaps/${id}/comments`, "POST", cookie, {
      sheetId: doc.sheets[0].id,
      topicId: doc.sheets[0].rootTopic.id,
      body: "Please verify this branch @bob@example.test",
    }, { [OWNER_HEADER]: owner });
    expect(commentRes.status).toBe(201);

    const openList = await (await request(`mindmaps/${id}/comments?status=open`, "GET", cookie, undefined, { [OWNER_HEADER]: owner })).json() as {
      openCount: number;
      threads: Array<{ mentions?: string[] }>;
    };
    expect(openList.openCount).toBe(1);
    expect(openList.threads[0].mentions).toEqual(["bob@example.test"]);

    const resolvedList = await (await request(`mindmaps/${id}/comments?status=resolved`, "GET", cookie, undefined, { [OWNER_HEADER]: owner })).json() as {
      threads: unknown[];
    };
    expect(resolvedList.threads).toHaveLength(0);

    expect((await request(`mindmaps/${id}/comments/read`, "POST", cookie, {}, { [OWNER_HEADER]: owner })).status).toBe(200);

    // Account entitlements & live usage
    const planRes = await request("account/entitlements", "GET", cookie);
    expect(planRes.status).toBe(200);
    const plan = await planRes.json() as { planTier: string; usage: { mapCount: number }; features: { watermarkFreeExports: boolean } };
    expect(plan.planTier).toBe("free");
    expect(plan.usage.mapCount).toBeGreaterThanOrEqual(1);
    expect(plan.features.watermarkFreeExports).toBe(true);
  });

  it("persists search source descriptions, researchBrief, angleCoverage, and requestSourcePassages in AI chat storage", async () => {
    const owner = "chat-grounding-owner";
    const cookie = await login(owner);
    const id = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await request(`mindmaps/${id}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    const postRes = await request(`mindmaps/${id}/ai-chat`, "POST", cookie, {
      messages: [
        {
          id: "a-ground-1",
          role: "assistant",
          content: "Synthesized map from interview and search.",
          status: "done",
          requestPrompt: "Summarize pilot findings",
          requestAction: "generate_map",
          requestSourcePassages: [
            {
              id: "src-1",
              sourceName: "Interview.txt",
              sourceKind: "text",
              locator: "L1-L2",
              quote: "北区试点覆盖率为 35%。",
            },
          ],
          steps: [
            {
              id: "web-search",
              phase: "search",
              status: "done",
              title: "Found 1 source",
              researchBrief: "External report confirms regional benchmarks.",
              angleCoverage: [
                { angle: "primary", query: "pilot coverage", sourceCount: 1, status: "ok" },
                { angle: "critique", query: "pilot risks", sourceCount: 0, status: "empty" },
              ],
              sources: [
                {
                  title: "Regional Benchmark",
                  url: "https://bench.example.org/pilot",
                  domain: "bench.example.org",
                  sourceType: "docs",
                  description: "Direct tool snippet describing regional pilot baselines.",
                  descriptionKind: "snippet",
                  angle: "primary",
                },
              ],
            },
          ],
        },
      ],
    }, { [OWNER_HEADER]: owner });
    expect(postRes.status).toBe(200);

    const getRes = await request(`mindmaps/${id}/ai-chat`, "GET", cookie, undefined, { [OWNER_HEADER]: owner });
    expect(getRes.status).toBe(200);
    const data = await getRes.json() as {
      messages: Array<{
        requestPrompt?: string;
        requestSourcePassages?: Array<{ id: string; quote: string }>;
        steps?: Array<{
          researchBrief?: string;
          angleCoverage?: Array<{ angle: string; status: string }>;
          sources?: Array<{ description?: string; descriptionKind?: string; angle?: string }>;
        }>;
      }>;
    };
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].requestPrompt).toBe("Summarize pilot findings");
    expect(data.messages[0].requestSourcePassages).toEqual([
      expect.objectContaining({ id: "src-1", quote: "北区试点覆盖率为 35%。" }),
    ]);
    expect(data.messages[0].steps?.[0]?.researchBrief).toBe("External report confirms regional benchmarks.");
    expect(data.messages[0].steps?.[0]?.angleCoverage).toEqual([
      { angle: "primary", query: "pilot coverage", sourceCount: 1, status: "ok" },
      { angle: "critique", query: "pilot risks", sourceCount: 0, status: "empty" },
    ]);
    expect(data.messages[0].steps?.[0]?.sources?.[0]).toMatchObject({
      description: "Direct tool snippet describing regional pilot baselines.",
      descriptionKind: "snippet",
      angle: "primary",
    });
  });

  it("proxies verified public HTTPS raster images via /api/assets/proxy while blocking unauthenticated, SSRF, redirect, and non-image requests", async () => {
    const cookie = await login("asset-proxy-user");

    // 1. Unauthenticated request rejected with 401
    expect((await request("assets/proxy?url=https://images.example.org/pic.png", "GET")).status).toBe(401);

    // 2. Private / non-HTTPS URLs rejected with 400
    expect((await request("assets/proxy?url=http://images.example.org/pic.png", "GET", cookie)).status).toBe(400);
    expect((await request("assets/proxy?url=https://127.0.0.1/secret.png", "GET", cookie)).status).toBe(400);
    expect((await request("assets/proxy?url=https://169.254.169.254/latest", "GET", cookie)).status).toBe(400);

    // 3. Cross-site Sec-Fetch-Site rejected with 403
    expect((await request("assets/proxy?url=https://images.example.org/pic.png", "GET", cookie, undefined, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);

    // 4. Upstream redirect, non-image MIME, and valid raster image behavior
    const realFetch = globalThis.fetch;
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (target === "https://images.example.org/redirect.png") {
        return Promise.resolve(new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/internal" } }));
      }
      if (target === "https://images.example.org/page.html") {
        return Promise.resolve(new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html" } }));
      }
      if (target === "https://images.example.org/valid.png") {
        expect(init?.redirect).toBe("manual");
        return Promise.resolve(new Response(pngBytes, { status: 200, headers: { "Content-Type": "image/png" } }));
      }
      return realFetch(input, init);
    });
    try {
      expect((await request("assets/proxy?url=https://images.example.org/redirect.png", "GET", cookie)).status).toBe(502);
      expect((await request("assets/proxy?url=https://images.example.org/page.html", "GET", cookie)).status).toBe(415);

      const ok = await request("assets/proxy?url=https://images.example.org/valid.png", "GET", cookie, undefined, { "Sec-Fetch-Site": "same-origin" });
      expect(ok.status).toBe(200);
      expect(ok.headers.get("Content-Type")).toBe("image/png");
      expect(ok.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(new Uint8Array(await ok.arrayBuffer())).toEqual(pngBytes);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
