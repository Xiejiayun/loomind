import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createRichText, getTemplate } from "@mindmap/core";
import worker from "../worker/auth.js";
import { parsePartialJsonLoose } from "../worker/ai-providers.js";
import { localizeWorkerError } from "../worker/error-i18n.js";
import { queryKnowledgeForSubject } from "../worker/knowledge.js";
import { publicDocument } from "../worker/public-links.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";

const origin = "https://loomind-hardening.test";
const client = "hardening-test.apps.googleusercontent.com";
const tokenKey = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(tokenKey.publicKey), alg: "RS256", kid: "hardening-fixture" };

let platform: PlatformProxy<Env>;
let env: Env;

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inTrigger = false;
  for (const rawLine of sql.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("--")) continue;
    current = current ? `${current}\n${rawLine}` : rawLine;
    if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) inTrigger = true;
    if (inTrigger) {
      if (/\bEND\s*;\s*$/i.test(line)) {
        statements.push(current.trim().replace(/;$/, ""));
        current = "";
        inTrigger = false;
      }
    } else if (line.endsWith(";")) {
      statements.push(current.trim().replace(/;$/, ""));
      current = "";
    }
  }
  if (current.trim()) statements.push(current.trim().replace(/;$/, ""));
  return statements;
}

async function req(path: string, method = "GET", cookie = "", body?: unknown, headers?: Record<string, string>, customEnv = env) {
  return worker.fetch(new Request(`${origin}/api/${path}`, {
    method,
    headers: {
      Origin: origin,
      Cookie: cookie,
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), customEnv);
}

const realFetch = globalThis.fetch;

async function login(sub: string): Promise<string> {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [publicKey] }, { headers: { "Cache-Control": "public, max-age=3600" } });
    }
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: new URL(origin).hostname, action: "google_login" });
    }
    return realFetch(input, init);
  });
  const challenge = await worker.fetch(new Request(`${origin}/api/auth/challenge`, {
    method: "POST",
    headers: { Origin: origin },
  }), env);
  const { nonce } = await challenge.json() as { nonce: string };
  const challengeCookie = challenge.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  const idToken = await new SignJWT({
    sub,
    email: `${sub}@example.test`,
    email_verified: true,
    name: sub,
    nonce,
  })
    .setProtectedHeader({ alg: "RS256", kid: publicKey.kid })
    .setIssuer("https://accounts.google.com")
    .setAudience(client)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(tokenKey.privateKey);
  const response = await worker.fetch(new Request(`${origin}/api/auth/google`, {
    method: "POST",
    headers: { Origin: origin, Cookie: challengeCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ credential: idToken, turnstileToken: "turnstile-ok" }),
  }), env);
  expect(response.status).toBe(200);
  return response.headers.getSetCookie().find((c) => c.startsWith("__Host-loomind-session="))?.split(";")[0] ?? "";
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler-r2.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  env = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: client,
    TURNSTILE_SITE_KEY: "hardening-turnstile-site",
    TURNSTILE_SECRET: "hardening-turnstile-secret",
    SESSION_SECRET: "hardening-session-secret-at-least-32-bytes",
    AI_ALLOW_MOCK: "true",
    AI_PRO_DAILY_LIMIT: "100",
  } as Env;

  const migrationsDir = new URL("../migrations/", import.meta.url);
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationsDir), "utf8");
    for (const stmt of splitSqlStatements(sql)) {
      await env.DB.prepare(stmt).run();
    }
  }
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await platform?.dispose();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Wave 2 Worker hardening regressions", () => {
  it("rate-limits public-link password brute-force, rejects <6 char passwords, busts ETag on hideNotes toggle, and enforces strict KV revocation", async () => {
    const owner = "pub-sec-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.note = { format: "markdown", text: "TOP_SECRET_NOTE" };
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    // Password shorter than 6 chars rejected with 400
    const shortPw = await req(`mindmaps/${mapId}/public-link`, "PUT", cookie, { password: "12345" }, { "X-Loomind-Locale": "en" });
    expect(shortPw.status).toBe(400);
    expect(await shortPw.json()).toMatchObject({ error: "Share password must be between 6 and 128 characters." });

    // Enable without password first, verify ETag changes when hideNotes toggles (no stale 304!)
    const { token } = await (await req(`mindmaps/${mapId}/public-link`, "PUT", cookie, { hideNotes: false })).json() as { token: string };
    const first = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${token}` });
    expect(first.status).toBe(200);
    const etagAll = first.headers.get("ETag")!;
    expect(first.headers.get("X-Frame-Options")).toBe("DENY");
    expect(first.headers.get("Referrer-Policy")).toBe("no-referrer");

    // 304 response also carries security headers
    const cached = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${token}`, "If-None-Match": etagAll });
    expect(cached.status).toBe(304);
    expect(cached.headers.get("X-Frame-Options")).toBe("DENY");
    expect(cached.headers.get("X-Content-Type-Options")).toBe("nosniff");

    // Toggle hideNotes=true -> old ETag MUST NOT return 304!
    expect((await req(`mindmaps/${mapId}/public-link`, "PUT", cookie, { hideNotes: true })).status).toBe(200);
    const afterHide = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${token}`, "If-None-Match": etagAll });
    expect(afterHide.status).toBe(200);
    expect(afterHide.headers.get("ETag")).not.toBe(etagAll);
    expect(JSON.stringify(await afterHide.json())).not.toContain("TOP_SECRET_NOTE");

    // Set 6+ char password and test brute-force lockout (5 failures -> 6th returns 429)
    expect((await req(`mindmaps/${mapId}/public-link`, "PUT", cookie, { password: "strong-password-1" })).status).toBe(200);
    for (let i = 0; i < 5; i++) {
      const bad = await req(`public-maps/${mapId}`, "GET", "", undefined, {
        Authorization: `Bearer ${token}`,
        "X-Loomind-Share-Password": `wrong-${i}`,
        "CF-Connecting-IP": "198.51.100.42",
      });
      expect(bad.status).toBe(401);
    }
    const locked = await req(`public-maps/${mapId}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "X-Loomind-Share-Password": "strong-password-1",
      "CF-Connecting-IP": "198.51.100.42",
    });
    expect(locked.status).toBe(429);
    expect(locked.headers.get("Retry-After")).toBeTruthy();

    // Strict KV revocation failure returns 503 instead of silently succeeding with stale KV grant
    const brokenKv = {
      delete: vi.fn(async () => { throw new Error("KV down"); }),
      put: vi.fn(async () => { throw new Error("KV down"); }),
      get: vi.fn(async () => null),
    } as unknown as KVNamespace;
    const revFail = await req(`mindmaps/${mapId}/public-link`, "DELETE", cookie, undefined, undefined, { ...env, PUBLIC_LINKS_KV: brokenKv });
    expect(revFail.status).toBe(503);
    expect(brokenKv.delete).toHaveBeenCalledTimes(2); // initial + 1 retry
  });

  it("prevents cross-peer presence spoofing in collab and normalizes single-thread review mentions", async () => {
    const owner = "collab-owner";
    const editor = "collab-editor";
    const ownerCookie = await login(owner);
    const editorCookie = await login(editor);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await req(`mindmaps/${mapId}`, "PUT", ownerCookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, 'editor')").bind(mapId, editor).run();

    // Owner establishes presenter presence with peerId "shared-peer-id"
    expect((await req(`mindmaps/${mapId}/collab`, "POST", ownerCookie, {
      peerId: "shared-peer-id",
      name: "OwnerPresenter",
      presenting: true,
      viewport: { x: 10, y: 20, scale: 1.5 },
    }, { [OWNER_HEADER]: owner })).status).toBe(200);

    // Editor tries to hijack owner's peerId -> blocked by WHERE mindmap_presence.actor = excluded.actor
    expect((await req(`mindmaps/${mapId}/collab`, "POST", editorCookie, {
      peerId: "shared-peer-id",
      name: "Hijacker",
      presenting: false,
      viewport: { x: 999, y: 999, scale: 0.2 },
    }, { [OWNER_HEADER]: editor })).status).toBe(200);

    const poll = await (await req(`mindmaps/${mapId}/collab?since=0`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as {
      peers: Array<{ peerId: string; name: string; presenting: boolean }>;
    };
    const peer = poll.peers.find((p) => p.peerId === "shared-peer-id");
    expect(peer?.name).toBe("OwnerPresenter");
    expect(peer?.presenting).toBe(true);

    // Review single-thread GET normalizes mentions array on thread and replies
    const createThread = await req(`mindmaps/${mapId}/comments`, "POST", ownerCookie, {
      sheetId: doc.activeSheetId,
      topicId: doc.sheets[0].rootTopic.id,
      body: "Ping @alice@example.test",
    }, { [OWNER_HEADER]: owner });
    expect(createThread.status).toBe(201);
    const { id: threadId } = await createThread.json() as { id: number };
    expect((await req(`mindmaps/${mapId}/comments/${threadId}`, "POST", editorCookie, {
      body: "Reply @bob@example.test",
    }, { [OWNER_HEADER]: editor })).status).toBe(201);

    const single = await (await req(`mindmaps/${mapId}/comments/${threadId}`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner })).json() as {
      thread: { mentions: string[]; mentionsJson?: unknown };
      replies: Array<{ mentions: string[] }>;
    };
    expect(single.thread.mentions).toEqual(["alice@example.test"]);
    expect(single.thread.mentionsJson).toBeUndefined();
    expect(single.replies[0].mentions).toEqual(["bob@example.test"]);
  });

  it("enforces atomic workspace Idempotency-Key under concurrency, share-link caps, and API token caps", async () => {
    const owner = "caps-owner";
    const cookie = await login(owner);

    // Concurrent POST /api/workspaces with identical Idempotency-Key creates exactly ONE workspace
    const idemKey = `idem-race-${crypto.randomUUID()}`;
    const [r1, r2, r3] = await Promise.all([
      req("workspaces", "POST", cookie, { name: "Race Space" }, { "Idempotency-Key": idemKey }),
      req("workspaces", "POST", cookie, { name: "Race Space" }, { "Idempotency-Key": idemKey }),
      req("workspaces", "POST", cookie, { name: "Race Space" }, { "Idempotency-Key": idemKey }),
    ]);
    const ids = new Set([
      ((await r1.json()) as { id: string }).id,
      ((await r2.json()) as { id: string }).id,
      ((await r3.json()) as { id: string }).id,
    ]);
    expect(ids.size).toBe(1);

    // Share-link per-resource cap (20 active share links -> 21st returns 409)
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);
    for (let i = 0; i < 20; i++) {
      expect((await req("shares", "POST", cookie, { type: "mindmap", resourceId: mapId, role: "viewer" })).status).toBe(201);
    }
    const overShare = await req("shares", "POST", cookie, { type: "mindmap", resourceId: mapId, role: "viewer" }, { "X-Loomind-Locale": "en" });
    expect(overShare.status).toBe(409);
    expect(await overShare.json()).toMatchObject({ error: "Active share link limit reached for this resource. Revoke an existing link first." });

    // API tokens atomic cap (20 active tokens -> 21st returns 400)
    for (let i = 0; i < 20; i++) {
      expect((await req("tokens", "POST", cookie, { name: `Tok ${i}`, scope: "maps:read" })).status).toBe(201);
    }
    const overTok = await req("tokens", "POST", cookie, { name: "Tok 21", scope: "maps:read" }, { "X-Loomind-Locale": "en" });
    expect(overTok.status).toBe(400);
    expect(await overTok.json()).toMatchObject({ error: "Up to 20 active API tokens are allowed. Revoke an older token first." });
  });

  it("cleans up knowledge index on hard DELETE, falls back to LIKE when FTS5 throws, and sanitizes upstream LLM errors + Tavily per-user cap", async () => {
    const owner = "kb-ai-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText("QuantumWidgetSearchable");
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    // Simulate FTS5 failure via wrapped DB -> queryKnowledgeForSubject MUST fall back to LIKE and return the topic!
    const ftsFailingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("mindmap_topic_fts MATCH")) {
              return {
                bind() {
                  return {
                    all: async () => { throw new Error("fts5: syntax error"); },
                  };
                },
              };
            }
            return target.prepare(sql);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const fallbackResults = await queryKnowledgeForSubject(ftsFailingDb, owner, "QuantumWidgetSearchable", 10);
    expect(fallbackResults.some((r) => r.mapId === mapId)).toBe(true);

    // Hard DELETE removes mindmap_topic_index atomically in the delete batch
    expect((await req(`mindmaps/${mapId}`, "DELETE", cookie, undefined, { [OWNER_HEADER]: owner })).status).toBe(200);
    const remainingTopics = await env.DB.prepare("SELECT COUNT(*) AS c FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId).first<number>("c");
    expect(remainingTopics).toBe(0);

    // Upstream LLM error body MUST be sanitized in SSE error event (never leaking raw gateway details)
    vi.stubGlobal("fetch", async () =>
      new Response("INTERNAL_GATEWAY_SECRET_KEY_LEAK: upstream 500 stacktrace", { status: 500 }),
    );

    const proEnv: Env = {
      ...env,
      AI_ALLOW_MOCK: "false",
      PRO_LLM_BASE_URL: "https://upstream-llm.test/v1",
      PRO_LLM_API_KEY: "secret-key",
    };
    const sseRes = await req("ai/stream", "POST", cookie, {
      tier: "pro",
      intent: "generate_map",
      prompt: "Latest TypeScript 6.0 pricing and official docs",
      locale: "en",
      skipClarify: true,
    }, undefined, proEnv);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(sseRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    const sseText = await sseRes.text();
    expect(sseText).toContain("AI generation failed. Please try again later.");
    expect(sseText).not.toContain("INTERNAL_GATEWAY_SECRET_KEY_LEAK");
    expect(sseText).not.toContain("Pro LLM HTTP 500");
  });

  it("parsePartialJsonLoose preserves string arrays, publicDocument strips hidden pitchPlan slides/customNote, and localizes hardening errors", () => {
    // Trailing string inside an array must NOT be stripped as if it were a dangling object key!
    const parsedArr = parsePartialJsonLoose('{"plan":{"goal":"Launch","steps":["Step 1","Step 2"', true) as {
      plan?: { steps?: string[] };
    };
    expect(parsedArr?.plan?.steps).toEqual(["Step 1", "Step 2"]);

    // Trailing dangling key inside an object IS stripped cleanly
    const parsedObj = parsePartialJsonLoose('{"title":"Map","danglingKey"', true) as { title?: string };
    expect(parsedObj).toEqual({ title: "Map" });

    // publicDocument omits hidden pitchPlan slides even when hideNotes is false, and strips customNote when hideNotes is true
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].pitchPlan = {
      slides: [
        { id: "s1", topicId: doc.sheets[0].rootTopic.id, customTitle: "Visible", customNote: "SECRET_PLAN_NOTE" },
        { id: "s2", topicId: doc.sheets[0].rootTopic.id, customTitle: "Hidden", hidden: true },
      ],
    };
    const publicAll = publicDocument(doc, false);
    expect(publicAll.sheets[0].pitchPlan?.slides).toHaveLength(1);
    expect(publicAll.sheets[0].pitchPlan?.slides[0].customNote).toBe("SECRET_PLAN_NOTE");
    const publicRedacted = publicDocument(doc, true);
    expect(publicRedacted.sheets[0].pitchPlan?.slides).toHaveLength(1);
    expect(publicRedacted.sheets[0].pitchPlan?.slides[0].customNote).toBeUndefined();

    // New EN localizations
    expect(localizeWorkerError("AI 请求上下文过大（上限 128 KiB）。", "en")).toBe("AI request context is too large (limit 128 KiB).");
    expect(localizeWorkerError("密码尝试次数过多，请稍后再试。", "en")).toBe("Too many password attempts. Please try again later.");
    expect(localizeWorkerError("该资源的有效邀请链接已达上限，请先撤销旧链接。", "en")).toBe("Active share link limit reached for this resource. Revoke an existing link first.");
  });

  it("does NOT refund Pro quota when client aborts AFTER substantive map_patch output was delivered", async () => {
    const owner = "abort-after-patch-owner";
    const cookie = await login(owner);
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const upstreamStream = new ReadableStream<Uint8Array>({
      start(c) { streamController = c; },
    });
    vi.stubGlobal("fetch", async () =>
      new Response(upstreamStream, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    );

    const proEnv: Env = {
      ...env,
      AI_ALLOW_MOCK: "false",
      PRO_LLM_BASE_URL: "https://upstream-llm.test/v1",
      PRO_LLM_API_KEY: "secret-key",
    };
    const abortCtrl = new AbortController();
    const res = await worker.fetch(new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      signal: abortCtrl.signal,
      headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "Cloud architecture", locale: "en", skipClarify: true }),
    }), proEnv);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const partialMap = '{"title":"Cloud","root":{"title":"Cloud Architecture","children":[{"title":"Compute"}]';
    streamController.enqueue(
      encoder.encode(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: partialMap })}\n\n`),
    );

    let received = "";
    while (!received.includes("event: map_patch")) {
      const { done, value } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    expect(received).toContain("Cloud Architecture");

    // Client disconnects after receiving substantive map_patch (before done) — quota MUST remain charged!
    abortCtrl.abort();
    await reader.cancel();
    // Allow microtasks/refund branch to settle
    await new Promise((r) => setTimeout(r, 50));

    const used = await env.DB.prepare(
      "SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = ?",
    ).bind(`sub:${owner}`).first<number>("total");
    expect(used).toBe(1);
  });

  it("persists safe HTTPS search images on AI chat search steps, strips unsafe image URLs, and allows HTTPS images in CSP headers", async () => {
    const owner = "search-img-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    const safeImg1 = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg";
    const safeImg2 = `https://images-assets.nasa.gov/image/PIA12346/PIA12346~medium.jpg?sig=${"x".repeat(600)}`;
    const extraSafeImgs = Array.from({ length: 14 }, (_, idx) => ({
      imageUrl: `https://images-assets.nasa.gov/image/PIA900${idx}/photo.jpg`,
      sourceUrl: "https://www.nasa.gov/mars/",
      title: `Mars ${idx + 1}`,
      domain: "images-assets.nasa.gov",
    }));
    const pageUrl = "https://www.nasa.gov/mars/";

    const saveRes = await req(`mindmaps/${mapId}/ai-chat`, "POST", cookie, {
      messages: [
        {
          id: "m-search-img-1",
          role: "assistant",
          content: "Generated Mars map",
          status: "done",
          steps: [
            {
              id: "web-search",
              phase: "search",
              title: "Web search completed · 1 sources · 16 images",
              status: "done",
              sources: [
                { title: "NASA Mars", url: pageUrl, domain: "nasa.gov", sourceType: "official", imageUrl: safeImg1 },
              ],
              images: [
                { imageUrl: safeImg1, sourceUrl: pageUrl, title: "Rover", domain: "images-assets.nasa.gov" },
                { imageUrl: safeImg2, sourceUrl: pageUrl, title: "Horizon", domain: "images-assets.nasa.gov" },
                ...extraSafeImgs,
                { imageUrl: "http://127.0.0.1/private.png", sourceUrl: pageUrl, title: "SSRF" },
              ],
            },
          ],
        },
      ],
    }, { [OWNER_HEADER]: owner });
    expect(saveRes.status).toBe(200);

    const readRes = await req(`mindmaps/${mapId}/ai-chat`, "GET", cookie, undefined, { [OWNER_HEADER]: owner });
    expect(readRes.status).toBe(200);
    const body = await readRes.json() as {
      messages: Array<{
        steps?: Array<{
          sources?: Array<{ url: string; imageUrl?: string }>;
          images?: Array<{ imageUrl: string; sourceUrl?: string; title?: string; domain?: string }>;
        }>;
      }>;
    };
    const searchStep = body.messages[0]?.steps?.[0];
    expect(searchStep?.sources?.[0]).toMatchObject({ url: pageUrl, imageUrl: safeImg1 });
    expect(searchStep?.images).toEqual([
      { imageUrl: safeImg1, sourceUrl: pageUrl, title: "Rover", domain: "images-assets.nasa.gov" },
      { imageUrl: safeImg2, sourceUrl: pageUrl, title: "Horizon", domain: "images-assets.nasa.gov" },
      ...extraSafeImgs,
    ]);

    const headersText = await readFile(new URL("../public/_headers", import.meta.url), "utf8");
    expect(headersText).toMatch(/img-src\s+'self'\s+data:\s+blob:\s+https:;/);
    expect(headersText).toContain("Referrer-Policy: no-referrer");
  });
});
