import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { handleAi } from "../worker/ai.js";
import { AI_STREAM_LIMITS } from "../worker/ai-lifecycle.js";
import { RequestMetrics } from "../worker/metrics.js";
import { captureMetrics } from "./fixtures/metrics.js";

const origin = "https://refunds.test";
const answer = JSON.stringify({ message: "A completed answer", ops: [] });
let platform: PlatformProxy<Env>;

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({ configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)), persist: false, remoteBindings: false });
  const migration = await readFile(new URL("../migrations/0005_ai_usage.sql", import.meta.url), "utf8");
  for (const sql of migration.split(";").map((part) => part.trim()).filter(Boolean)) await platform.env.DB.prepare(sql).run();
});
afterAll(async () => { await platform?.dispose(); });
beforeEach(async () => { await platform.env.DB.prepare("DELETE FROM ai_usage_daily").run(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("pro stream quota cleanup with local D1", () => {
  it.each(["timeout", "invalid", "cancel-body", "cancel-request"])("refunds only the failed %s request and keeps previous usage", async (failure) => {
    const captured = captureMetrics();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const realFetch = globalThis.fetch;
    const jobs: Promise<unknown>[] = [];
    const ctx = { waitUntil: vi.fn((promise: Promise<unknown>) => { jobs.push(promise); }) };
    let failing = false;
    let started!: () => void;
    const modelStarted = new Promise<void>((resolve) => { started = resolve; });
    let upstreamSignal: AbortSignal | undefined;
    const upstreamCancel = vi.fn();
    const model = (signal?: AbortSignal) => {
      upstreamSignal = signal;
      if (!failing) return Promise.resolve(Response.json({ output_text: answer }));
      started();
      if (failure === "invalid") return Promise.resolve(new Response("x".repeat(AI_STREAM_LIMITS.responseBytes + 1)));
      const body = new ReadableStream<Uint8Array>({ cancel: upstreamCancel });
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    };
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "https://api.tavily.com/search") return Promise.resolve(Response.json({ results: [] }));
      if (String(input).startsWith("https://model.test/")) return model(init?.signal ?? undefined);
      return realFetch(input, init);
    });
    const env = {
      ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "test-only-refund-session-secret",
      PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "fixture-model-key", TAVILY_API_KEY: "fixture-search-key",
      AI_PRO_DAILY_LIMIT: "10",
    } as unknown as Env;
    const configuration = await handleAi(new Request(`${origin}/api/ai/config?tier=pro`), env, "refund-user", "/api/ai/config");
    expect(configuration.status).toBe(200);
    expect(configuration.headers.getSetCookie()).toEqual([]);
    const client = new AbortController();
    const invoke = () => {
      const request = new Request(`${origin}/api/ai/stream`, {
        method: "POST", signal: client.signal,
        headers: { Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.90" },
        body: JSON.stringify({ tier: "pro", intent: "chat", targetTopicId: "root", prompt: "Explain this map", locale: "en" }),
      });
      return handleAi(request, env, "refund-user", "/api/ai/stream", ctx, new RequestMetrics(request, captured.dataset));
    };
    const usage = async () => (await env.DB.prepare("SELECT bucket_key, request_count FROM ai_usage_daily WHERE bucket_key NOT LIKE 'search:tavily%' ORDER BY bucket_key").all<{ bucket_key: string; request_count: number }>()).results;

    expect(await (await invoke()).text()).toContain("event: done");
    await Promise.all(jobs);
    const baseline = await usage();
    expect(baseline).toHaveLength(1);
    expect(baseline.every((row) => row.request_count === 1)).toBe(true);

    failing = true;
    if (failure === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const response = await invoke();
    const reader = response.body!.getReader();
    const output = (async () => {
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        text += decoder.decode(value, { stream: true });
      }
    })();
    await modelStarted;
    if (failure === "timeout") {
      await vi.advanceTimersByTimeAsync(AI_STREAM_LIMITS.firstTextMs);
      vi.useRealTimers();
    } else if (failure === "cancel-body") await reader.cancel();
    else if (failure === "cancel-request") client.abort();
    const text = await output;
    reader.releaseLock();
    await Promise.all(jobs);
    expect(ctx.waitUntil).toHaveBeenCalledTimes(2);
    expect(text).not.toContain("event: done");
    if (failure === "timeout" || failure === "invalid") {
      expect(text).toContain(`"code":"${failure === "timeout" ? "UPSTREAM_TIMEOUT" : "INVALID_OUTPUT"}"`);
    } else expect(text).not.toContain("event: error");
    expect(upstreamSignal?.aborted).toBe(true);
    if (failure !== "invalid") expect(upstreamCancel).toHaveBeenCalledTimes(1);
    expect(await usage()).toEqual(baseline);
    client.abort();
    await response.body!.cancel();
    expect(await usage()).toEqual(baseline);
    const search = await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'search:tavily'").first<number>("request_count");
    expect(search ?? 0).toBe(2);
    const records = captured.records();
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ event: "ai_generation", tier: "pro", provider: "pro", outcome: "completed", output_bytes: new TextEncoder().encode(answer).byteLength });
    expect(records[1]).toMatchObject({ event: "ai_generation", tier: "pro", provider: "pro", outcome: failure === "timeout" ? "timeout" : failure === "invalid" ? "invalid_output" : "cancelled" });
    expect(records[0].request_id).not.toBe(records[1].request_id);
    expect(JSON.stringify(records)).not.toMatch(/A completed answer|fixture-model-key|fixture-search-key|refund-user|203\.0\.113\.90|Explain this map/);
  });
});

it("preserves completed output and failed-request refunds when metrics writes throw", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0);
  const realFetch = globalThis.fetch;
  const jobs: Promise<unknown>[] = [];
  let valid = true;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "https://api.tavily.com/search") return Promise.resolve(Response.json({ results: [] }));
    if (String(input).startsWith("https://model.test/")) {
      return Promise.resolve(Response.json({ output_text: valid ? answer : "invalid model output" }));
    }
    return realFetch(input, init);
  });
  const writeDataPoint = vi.fn(() => { throw new Error("private metrics failure"); });
  const env = {
    ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "fixture-only",
    PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "fixture-model-key", TAVILY_API_KEY: "fixture-search-key",
  } as unknown as Env;
  const invoke = () => {
    const request = new Request(`${origin}/api/ai/stream`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "chat", prompt: "Explain", locale: "en" }),
    });
    return handleAi(request, env, "metrics-user", "/api/ai/stream", { waitUntil: (promise) => { jobs.push(promise); } },
      new RequestMetrics(request, { writeDataPoint }));
  };
  expect(await (await invoke()).text()).toContain("event: done");
  valid = false;
  expect(await (await invoke()).text()).toContain('"code":"INVALID_OUTPUT"');
  await Promise.all(jobs);
  expect(writeDataPoint).toHaveBeenCalledTimes(2);
  expect(await env.DB.prepare("SELECT SUM(request_count) FROM ai_usage_daily WHERE bucket_key = 'sub:metrics-user'").first<number>("SUM(request_count)")).toBe(1);
});

it("bounds repeated map previews and refunds when their combined output exceeds the response budget", async () => {
  const realFetch = globalThis.fetch;
  const jobs: Promise<unknown>[] = [];
  const cancel = vi.fn();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel });
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "https://api.tavily.com/search") return Promise.resolve(Response.json({ results: [] }));
    if (String(input).startsWith("https://model.test/")) {
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    }
    return realFetch(input, init);
  });
  const env = {
    ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "fixture-only",
    PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "fixture-model-key", TAVILY_API_KEY: "fixture-search-key",
  } as unknown as Env;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const response = await handleAi(new Request(`${origin}/api/ai/stream`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "Map", locale: "en", skipClarify: true }),
  }), env, "preview-budget-user", "/api/ai/stream", { waitUntil: (promise) => { jobs.push(promise); } });
  const output = response.text();
  const encoder = new TextEncoder();
  let modelBytes = 0;
  for (let index = 0; index < 50 && cancel.mock.calls.length === 0; index++) {
    const delta = (index === 0 ? '{"root":{"title":"Map","note":"' : "") + "x".repeat(40 * 1024);
    modelBytes += encoder.encode(delta).byteLength;
    controller.enqueue(encoder.encode(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`));
    await vi.advanceTimersByTimeAsync(185);
  }
  vi.useRealTimers();
  const text = await output;
  await Promise.all(jobs);
  expect(modelBytes).toBeLessThan(AI_STREAM_LIMITS.textBytes);
  expect(text).toContain("event: map_patch");
  expect(text).toContain('"code":"INVALID_OUTPUT"');
  expect(text).not.toContain("event: done");
  expect(encoder.encode(text).byteLength).toBeLessThan(AI_STREAM_LIMITS.emittedBytes + 512);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(await env.DB.prepare("SELECT SUM(request_count) FROM ai_usage_daily WHERE bucket_key = 'sub:preview-budget-user'").first<number>("SUM(request_count)")).toBe(0);
});
