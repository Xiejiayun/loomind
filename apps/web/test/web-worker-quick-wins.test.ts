import { applyMigrations } from "./fixtures/migrations.js";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createRichText, getTemplate } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import worker from "../worker/auth.js";
import { SESSION_TTL_SECONDS } from "../src/auth/shared.js";
import { clearProviderCapabilityCache, runProOpenAiStream } from "../worker/ai-providers.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";
import { CollabSession } from "../src/drafts/collab.js";
import { clearAiConfigCache, fetchAiConfig, getCachedAiConfig, setCachedAiConfig } from "../src/ai.js";

const origin = "https://quickwins.test";
const sessionSecret = "test-only-quick-wins-session-secret-32-bytes";
let platform: PlatformProxy<Env>;
let env: Env;

async function signSessionCookie(sub: string, email: string, expSecondsFromNow: number): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origin)
    .setAudience("__Host-loomind-session")
    .setSubject(sub)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + expSecondsFromNow)
    .sign(new TextEncoder().encode(sessionSecret));
  return `__Host-loomind-session=${jwt}`;
}

function createFakeCache() {
  const store = new Map<string, Response>();
  const cache = {
    match: vi.fn(async (req: Request | string) => {
      const key = typeof req === "string" ? req : req.url;
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    }),
    put: vi.fn(async (req: Request | string, res: Response) => {
      const key = typeof req === "string" ? req : req.url;
      store.set(key, res.clone());
    }),
    delete: vi.fn(async (req: Request | string) => {
      const key = typeof req === "string" ? req : req.url;
      return store.delete(key);
    }),
  };
  return { cache, store };
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  await applyMigrations(platform.env.DB);
  env = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    SESSION_SECRET: sessionSecret,
    GOOGLE_CLIENT_ID: "unit-client",
    TURNSTILE_SITE_KEY: "test-site",
    TURNSTILE_SECRET: "test-secret",
    PRO_LLM_BASE_URL: "https://provider-cache.test/v1",
    PRO_LLM_API_KEY: "fixture-key",
    PRO_WEB_SEARCH_REQUIRED: "true",
  } as unknown as Env;
}, 30_000);

afterAll(async () => {
  await platform?.dispose();
});

beforeEach(async () => {
  clearProviderCapabilityCache();
  clearAiConfigCache();
  await env.DB.prepare("DELETE FROM ai_usage_daily").run();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Web & Worker quick-wins", () => {
  it("does not expose scalar configuration as workerd entrypoints", async () => {
    const entry = await import("../worker/auth.js");
    expect(Object.entries(entry).filter(([, value]) => typeof value !== "function" && typeof value !== "object")).toEqual([]);
  });

  it("serves /api/workspace/bootstrap in one call with maps (incl. shared flag), workspaces, order, and inboxInvites", async () => {
    const owner = "boot-owner";
    const collaborator = "boot-collab";
    const ownerCookie = await signSessionCookie(owner, "boot-owner@example.test", SESSION_TTL_SECONDS);
    const collabCookie = await signSessionCookie(collaborator, "boot-collab@example.test", SESSION_TTL_SECONDS);

    // Rejects unauthenticated, wrong method, and mismatched owner header.
    expect((await worker.fetch(new Request(`${origin}/api/workspace/bootstrap`), env)).status).toBe(401);
    expect((await worker.fetch(new Request(`${origin}/api/workspace/bootstrap`, { method: "POST", headers: { Cookie: ownerCookie, [OWNER_HEADER]: owner } }), env)).status).toBe(405);
    expect((await worker.fetch(new Request(`${origin}/api/workspace/bootstrap`, { headers: { Cookie: ownerCookie, [OWNER_HEADER]: collaborator } }), env)).status).toBe(403);

    // Create workspace, 2 maps (one private, one in workspace), sidebar order, and a direct invite to collaborator.
    const wsRes = await worker.fetch(new Request(`${origin}/api/workspaces`, {
      method: "POST",
      headers: { Origin: origin, Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bootstrap Space" }),
    }), env);
    const ws = await wsRes.json() as { id: string; name: string };
    const doc = getTemplate("blank-organic").create();
    const privateMapId = crypto.randomUUID();
    const teamMapId = crypto.randomUUID();
    expect((await worker.fetch(new Request(`${origin}/api/mindmaps/${privateMapId}`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, [OWNER_HEADER]: owner, "If-Match": '"0"', "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    }), env)).status).toBe(200);
    expect((await worker.fetch(new Request(`${origin}/api/mindmaps/${teamMapId}`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": ws.id, "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    }), env)).status).toBe(200);
    expect((await worker.fetch(new Request(`${origin}/api/workspaces/order`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, [OWNER_HEADER]: owner, "Content-Type": "application/json" },
      body: JSON.stringify([ws.id]),
    }), env)).status).toBe(200);
    expect((await worker.fetch(new Request(`${origin}/api/shares/direct`, {
      method: "POST",
      headers: { Origin: origin, Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "mindmap", resourceId: privateMapId, email: "boot-collab@example.test", role: "editor" }),
    }), env)).status).toBe(201);

    const ownerBoot = await worker.fetch(new Request(`${origin}/api/workspace/bootstrap`, {
      headers: { Cookie: ownerCookie, [OWNER_HEADER]: owner },
    }), env);
    expect(ownerBoot.status).toBe(200);
    const ownerData = await ownerBoot.json() as {
      maps: Array<{ id: string; shared?: boolean; workspaceId: string | null }>;
      workspaces: Array<{ id: string; name: string }>;
      order: string[];
      inboxInvites: unknown[];
    };
    expect(ownerData.workspaces).toMatchObject([{ id: ws.id, name: "Bootstrap Space" }]);
    expect(ownerData.order).toEqual([ws.id]);
    expect(ownerData.inboxInvites).toEqual([]);
    expect(ownerData.maps.find((m) => m.id === privateMapId)).toMatchObject({ workspaceId: null, shared: false });
    expect(ownerData.maps.find((m) => m.id === teamMapId)).toMatchObject({ workspaceId: ws.id, shared: true });

    const collabBoot = await worker.fetch(new Request(`${origin}/api/workspace/bootstrap`, {
      headers: { Cookie: collabCookie, [OWNER_HEADER]: collaborator },
    }), env);
    expect(collabBoot.status).toBe(200);
    const collabData = await collabBoot.json() as { inboxInvites: Array<{ resourceId: string; role: string }> };
    expect(collabData.inboxInvites).toMatchObject([{ resourceId: privateMapId, role: "editor" }]);
  });

  it("resolves the 501st map independently of bootstrap with its current membership and no document payload", async () => {
    const owner = "summary-owner";
    const viewer = "summary-viewer";
    const ownerCookie = await signSessionCookie(owner, "owner@summary.test", SESSION_TTL_SECONDS);
    const viewerCookie = await signSessionCookie(viewer, "member@summary.test", SESSION_TTL_SECONDS);
    const mapId = crypto.randomUUID();
    const get = (path: string, subject = owner, cookie = ownerCookie) => worker.fetch(new Request(origin + path, {
      headers: { Cookie: cookie, [OWNER_HEADER]: subject },
    }), env);
    const path = `/api/mindmaps/${mapId}/summary`;
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(num) AS (VALUES (1) UNION ALL SELECT num + 1 FROM seq WHERE num < 500)
        INSERT INTO mindmaps (id, owner, title, revision, document)
        SELECT lower(hex(randomblob(16))), ?, 'Recent', 1, '{}' FROM seq`).bind(owner),
      env.DB.prepare(`INSERT INTO mindmaps (id, owner, title, revision, document, updated_at)
        VALUES (?, ?, 'Out of page', 7, '{}', '2020-01-01')`).bind(mapId, owner),
    ]);
    const page = await (await get("/api/workspace/bootstrap")).json() as { maps: Array<{ id: string }> };
    expect(page.maps).toHaveLength(500);
    expect(page.maps.some((map) => map.id === mapId)).toBe(false);
    expect(await (await get(path)).json()).toEqual({
      id: mapId, title: "Out of page", updatedAt: "2020-01-01", revision: 7, workspaceId: null, access: "owner", shared: false,
    });
    expect((await get(path, viewer)).status).toBe(403);
    expect((await get(path, viewer, viewerCookie)).status).toBe(404);
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, 'viewer')").bind(mapId, viewer).run();
    expect(await (await get(path, viewer, viewerCookie)).json()).toMatchObject({ id: mapId, access: "viewer", shared: true });
    expect(await (await get(path)).json()).toMatchObject({ access: "owner", shared: true });
    await env.DB.prepare("DELETE FROM mindmap_members WHERE mindmap_id = ?").bind(mapId).run();
    expect((await get(path, viewer, viewerCookie)).status).toBe(404);
    await env.DB.prepare("UPDATE mindmaps SET deleted_at = '2024-01-02' WHERE id = ?").bind(mapId).run();
    expect((await get(path)).status).toBe(404);
  });

  it("silently renews sliding session cookie in GET /api/auth/session when remaining TTL < 50%", async () => {
    // Fresh session (>50% TTL left): no Set-Cookie renewal.
    const freshCookie = await signSessionCookie("slide-fresh", "fresh@example.test", SESSION_TTL_SECONDS - 60);
    const freshRes = await worker.fetch(new Request(`${origin}/api/auth/session`, {
      headers: { Cookie: freshCookie },
    }), env);
    expect(freshRes.status).toBe(200);
    expect(freshRes.headers.getSetCookie()).toEqual([]);

    // Aging session (<50% TTL left): re-signs and sends refreshed HttpOnly; Secure; SameSite=Strict cookie.
    const agingCookie = await signSessionCookie("slide-aging", "aging@example.test", Math.floor(SESSION_TTL_SECONDS * 0.25));
    const agingRes = await worker.fetch(new Request(`${origin}/api/auth/session`, {
      headers: { Cookie: agingCookie },
    }), env);
    expect(agingRes.status).toBe(200);
    const cookies = agingRes.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^__Host-loomind-session=[^;]+; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    const body = await agingRes.json() as { user: { id: string; email: string }; expiresAt: number };
    expect(body.user).toEqual({ id: "slide-aging", email: "aging@example.test" });
    expect(body.expiresAt).toBeGreaterThan(Date.now() + (SESSION_TTL_SECONDS - 120) * 1000);
  });

  it("offloads FTS5 knowledge indexing to ctx.waitUntil on draft PUT while preserving synchronous fallback and viewer 403", async () => {
    const owner = "wt-owner";
    const viewer = "wt-viewer";
    const ownerCookie = await signSessionCookie(owner, "wt-owner@example.test", SESSION_TTL_SECONDS);
    const viewerCookie = await signSessionCookie(viewer, "wt-viewer@example.test", SESSION_TTL_SECONDS);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText("WaitUntilIndexedTitle");

    const jobs: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => { jobs.push(promise); }),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    const putRes = await worker.fetch(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, [OWNER_HEADER]: owner, "If-Match": '"0"', "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    }), env, ctx);
    expect(putRes.status).toBe(200);
    expect(ctx.waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(jobs);

    const indexed = await env.DB.prepare("SELECT title FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId).all<{ title: string }>();
    expect(indexed.results.some((r) => r.title === "WaitUntilIndexedTitle")).toBe(true);

    // Add viewer and verify viewer PUT still returns 403 (not 409) without happy-path pre-read.
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, 'viewer')").bind(mapId, viewer).run();
    const viewerPut = await worker.fetch(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: viewerCookie, [OWNER_HEADER]: viewer, "If-Match": '"1"', "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    }), env, ctx);
    expect(viewerPut.status).toBe(403);
  });

  it("memoizes AI provider endpoint & schema capabilities across calls in isolate memory", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url, body });
      if (url.endsWith("/responses")) {
        return new Response("unknown url /responses", { status: 404 });
      }
      if (body.response_format) {
        return new Response("unsupported parameter: response_format", { status: 400 });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ title: "Cached", root: { title: "Cached", children: [{ title: "A" }] } }) } }],
      });
    }));

    const emit = vi.fn();
    const baseReq = {
      tier: "pro" as const,
      intent: "generate_map" as const,
      prompt: "Build a concise roadmap",
      locale: "ja" as const,
      targetTopicId: "root",
      searchResults: [],
    };

    // Call 1 probes: /responses (404) -> /chat/completions + schema (400) -> /chat/completions no schema (200).
    await runProOpenAiStream(env, baseReq, emit, new AbortController().signal);
    expect(calls).toHaveLength(3);

    // Call 2 hits cached capability directly: 1 call to /chat/completions without response_format.
    calls.length = 0;
    await runProOpenAiStream(env, baseReq, emit, new AbortController().signal);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://provider-cache.test/v1/chat/completions");
    expect(calls[0].body.response_format).toBeUndefined();
  });

  it("enables Edge Cache for hideNotes and pinnedRevision public links while keeping passwordProtected bypassed", async () => {
    const { cache } = createFakeCache();
    vi.stubGlobal("caches", { default: cache });

    const owner = "pub-cache-owner";
    const ownerCookie = await signSessionCookie(owner, "pub-cache@example.test", SESSION_TTL_SECONDS);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.note = { format: "markdown", text: "Secret internal note" };
    expect((await worker.fetch(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, [OWNER_HEADER]: owner, "If-Match": '"0"', "Content-Type": "application/json" },
      body: JSON.stringify(doc),
    }), env)).status).toBe(200);

    // Enable public link with hideNotes + pinnedRevision = 1 (no password).
    const pubRes = await worker.fetch(new Request(`${origin}/api/mindmaps/${mapId}/public-link`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ hideNotes: true, pinnedRevision: 1 }),
    }), env);
    expect(pubRes.status).toBe(200);
    const { token } = await pubRes.json() as { token: string };

    const read1 = await worker.fetch(new Request(`${origin}/api/public-maps/${mapId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    expect(read1.status).toBe(200);
    const body1 = await read1.json() as { revision: number; document: { sheets: Array<{ rootTopic: { note?: unknown } }> } };
    expect(body1.revision).toBe(1);
    expect(body1.document.sheets[0].rootTopic.note).toBeUndefined();
    expect(cache.put).toHaveBeenCalledTimes(1);

    // Second read hits Edge Cache directly.
    const read2 = await worker.fetch(new Request(`${origin}/api/public-maps/${mapId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    expect(read2.status).toBe(200);
    expect(cache.match).toHaveBeenCalledTimes(2);
    expect(cache.put).toHaveBeenCalledTimes(1);

    // Enabling a password bypasses Edge Cache.
    const pwdRes = await worker.fetch(new Request(`${origin}/api/mindmaps/${mapId}/public-link`, {
      method: "PUT",
      headers: { Origin: origin, Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ hideNotes: true, pinnedRevision: 1, password: "secret-password" }),
    }), env);
    const { token: pwdToken } = await pwdRes.json() as { token: string };
    cache.match.mockClear();
    cache.put.mockClear();
    const pwdRead = await worker.fetch(new Request(`${origin}/api/public-maps/${mapId}`, {
      headers: { Authorization: `Bearer ${pwdToken}`, "X-Loomind-Share-Password": "secret-password" },
    }), env);
    expect(pwdRead.status).toBe(200);
    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("throttles solo private maps in CollabSession and wakes up immediately when shared", async () => {
    vi.useFakeTimers();
    const requests: Array<{ method: string; url: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ method: init?.method ?? "GET", url: String(input) });
      return Response.json({ revision: 1, latestSeq: 0, updates: [], peers: [], seq: 0 });
    }));

    const adapter = new LoroSyncAdapter(getTemplate("blank-organic").create());
    const session = new CollabSession(
      "solo-owner",
      crypto.randomUUID(),
      "Solo",
      adapter,
      false,
      () => {},
      crypto.randomUUID(),
      0,
      1,
      () => {},
      true,
    );

    session.start();
    await vi.advanceTimersByTimeAsync(100);
    // Initial start polls once, skips empty presence POST when solo.
    expect(requests.filter((r) => r.method === "GET")).toHaveLength(1);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);

    // Selection-only changes do NOT trigger server POSTs while solo.
    session.setLocalSelection(["topic-1"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
    // Still has not re-polled at 5s (stretched to 30s when solo).
    expect(requests.filter((r) => r.method === "GET")).toHaveLength(1);

    // At 30s, solo active poll fires.
    await vi.advanceTimersByTimeAsync(26_000);
    expect(requests.filter((r) => r.method === "GET")).toHaveLength(2);

    // Marking map as shared wakes CollabSession immediately (sends presence POST + immediate GET poll).
    session.setSoloPrivate(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(requests.filter((r) => r.method === "GET")).toHaveLength(3);

    session.close();
  });

  it.each([false, true])("suppresses solo POST storm, flushes on HTTP peer discovery, and shortens solo poll without releasing held edits (held=%s)", async (holdEvidence) => {
    vi.useFakeTimers();
    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot());
    const peerVersion = peer.getVersion();
    const sheetId = initial.sheets[0].id, topicId = initial.sheets[0].rootTopic.id;
    peer.applyCommand({ type: "topic/setNote", sheetId, topicId, text: "Remote decision" });
    const remoteUpdate = Buffer.from(peer.exportUpdates(peerVersion)).toString("base64");
    const packets: Array<{ kind: string }> = [];
    vi.stubGlobal("BroadcastChannel", class {
      onmessage = null;
      postMessage(packet: { kind: string }) { packets.push(packet); }
      close() {}
    });
    let reads = 0, deltas = 0;
    const remotePeer = () => ({ peerId: "reviewer", name: "Reviewer", color: "#3B82F6FF", selectedTopicIds: [], updatedAt: Date.now() });
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { updateB64?: string };
        if (body.updateB64) { deltas += 1; return Response.json({ seq: deltas, peers: [remotePeer()] }); }
        return Response.json({ seq: 0, peers: [remotePeer()] });
      }
      reads += 1;
      return Response.json({
        revision: 1,
        latestSeq: reads === 1 ? 0 : 2,
        updates: reads === 2 ? [{ seq: 2, peerId: "reviewer", actor: "reviewer", updateB64: remoteUpdate }] : [],
        peers: reads === 1 ? [] : [remotePeer()],
      });
    }));
    const session = new CollabSession("solo-owner", crypto.randomUUID(), "Solo", adapter, false, vi.fn(), crypto.randomUUID(), 0, 1, vi.fn(), true, initial);
    try {
      session.start();
      await vi.advanceTimersByTimeAsync(100);
      expect(reads).toBe(1);
      // Local edit on solo private map broadcasts locally via BroadcastChannel but suppresses D1 POST /collab storm.
      adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId, title: createRichText("Local evidence") });
      await vi.advanceTimersByTimeAsync(500);
      expect(deltas).toBe(0);
      expect(packets.filter((packet) => packet.kind === "update")).toHaveLength(1);
      if (holdEvidence) {
        adapter.applyCommand({
          type: "sheet/setSourceTask",
          sheetId,
          sourceTask: { version: 1, taskId: "held-task", selectionHash: "a".repeat(64), mode: "sources_only" },
        });
      }
      // Next solo poll at 30s discovers the remote peer via HTTP -> pulls remote update, shortens poll cadence to sub-second (<1s),
      // and flushes buffered local delta ONLY when not held by source-evidence publication rules.
      await vi.advanceTimersByTimeAsync(29_500);
      expect(reads).toBe(2);
      expect(adapter.getDocument().sheets[0].rootTopic.note?.text).toBe("Remote decision");
      expect(session.cursor).toBe(2);

      // Flush timer (100ms) runs if unheld; held edits stay strictly suppressed.
      await vi.advanceTimersByTimeAsync(150);
      expect(deltas).toBe(holdEvidence ? 0 : 1);

      // Active sub-second poll fires within 850ms of peer activity (replacing the 30s solo cadence) without duplicate loops.
      await vi.advanceTimersByTimeAsync(800);
      expect(reads).toBe(3);
      expect(packets.filter((packet) => packet.kind === "update")).toHaveLength(1);
      if (holdEvidence) expect(adapter.getDocument().sheets[0].sourceTask?.taskId).toBe("held-task");
    } finally { session.close(); }
  });

  it("caches client AiConfigResponse per (owner, tier) across map switches", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        tier: "pro",
        available: true,
        webSearchAvailable: true,
        isMock: false,
        providerLabel: "Loomind AI",
        modelLabel: "gpt-6.2-sol",
        dailyLimit: 100,
        remainingToday: 95,
        requiresLogin: false,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(getCachedAiConfig("pro", "user-a")).toBeNull();
    const fetched = await fetchAiConfig("pro", "user-a");
    expect(fetched?.remainingToday).toBe(95);
    expect(getCachedAiConfig("pro", "user-a")?.remainingToday).toBe(95);
    expect(getCachedAiConfig("pro", "user-b")).toBeNull();

    setCachedAiConfig("pro", { ...fetched!, remainingToday: 94 }, "user-a");
    expect(getCachedAiConfig("pro", "user-a")?.remainingToday).toBe(94);
  });

  it("preserves full 10-language Locale on /api/ai/stream and batches entitlements + usage in /api/ai/config", async () => {
    const owner = "locale-owner";
    const cookie = await signSessionCookie(owner, "locale@example.test", SESSION_TTL_SECONDS);
    await env.DB.prepare(
      "INSERT INTO account_entitlements (user_sub, plan_tier, status, ai_daily_limit) VALUES (?, 'pro', 'active', 42)",
    ).bind(owner).run();

    const cfgRes = await worker.fetch(new Request(`${origin}/api/ai/config?tier=pro`, {
      headers: { Cookie: cookie },
    }), env);
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toMatchObject({ dailyLimit: 42, remainingToday: 42 });

    let capturedLocaleSeenByModel = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://provider-cache.test/")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          tool_choice?: string;
          instructions?: string;
          messages?: Array<{ content: string }>;
        };
        if (body.tool_choice === "required") {
          return Response.json({
            status: "completed",
            output: [
              {
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [{ url: "https://example.org/ja-plan", title: "プロジェクト計画ガイド" }],
                },
              },
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: "プロジェクト計画の基本構成。",
                    annotations: [{ type: "url_citation", url: "https://example.org/ja-plan", title: "プロジェクト計画ガイド" }],
                  },
                ],
              },
            ],
          });
        }
        const text = body.instructions ?? body.messages?.[0]?.content ?? "";
        if (text.includes("Japanese") || text.includes("日本語")) capturedLocaleSeenByModel = true;
        return Response.json({
          output_text: JSON.stringify({ title: "日本語テスト", root: { title: "日本語テスト", children: [{ title: "項目1" }] } }),
        });
      }
      return Response.json({ results: [] });
    }));

    const streamRes = await worker.fetch(new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "日本語でプロジェクト計画を作成", locale: "ja-JP", skipClarify: true }),
    }), env);
    expect(streamRes.status).toBe(200);
    const sse = await streamRes.text();
    expect(sse).toContain("event: done");
    expect(capturedLocaleSeenByModel).toBe(true);
  });
});
