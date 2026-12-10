import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapAiChatPersistence } from "../src/drafts/ai-chat.js";
import { AI_STREAM_LIMITS, createTextBudget, readAiText } from "../worker/ai-lifecycle.js";
import { clearProviderCapabilityCache, runProOpenAiStream, type WorkerAiRequest } from "../worker/ai-providers.js";
import { readSseFrames } from "../worker/sse.js";

const encoder = new TextEncoder();
const request: WorkerAiRequest = { tier: "pro", intent: "chat", prompt: "Explain this map", targetTopicId: "root", locale: "en" };
const providerKinds = ["responses", "chat"] as const;
type ProviderKind = typeof providerKinds[number];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function pendingBody(initial = "") {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; if (initial) controller.enqueue(encoder.encode(initial)); },
    cancel,
  });
  return { body, controller, cancel };
}

function textFrame(kind: ProviderKind, text: string) {
  const payload = kind === "chat" ? { choices: [{ delta: { content: text } }] }
    : { type: "response.output_text.delta", delta: text };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function startProvider(kind: ProviderKind, body: Promise<ReadableStream<Uint8Array>>, clientSignal = new AbortController().signal) {
  let signal!: AbortSignal;
  const emit = vi.fn();
  const fetch = vi.fn((_input: unknown, init?: RequestInit) => {
    signal = init!.signal!;
    return body.then((value) => new Response(value, { headers: { "Content-Type": "text/event-stream" } }));
  });
  vi.stubGlobal("fetch", fetch);
  const env = { PRO_LLM_BASE_URL: "https://fixture.test/v1", PRO_LLM_API_KEY: "fixture-only", PRO_LLM_API_MODE: kind } as unknown as Env;
  const work = runProOpenAiStream(env, { ...request, searchResults: [] }, emit, clientSignal);
  return { work, emit, signal: () => signal };
}

describe("model deadlines and client cancellation", () => {
  beforeEach(() => { clearProviderCapabilityCache(); vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each(providerKinds)("%s times out pending headers and cancels a late response body", async (kind) => {
    const pending = deferred<ReadableStream<Uint8Array>>();
    const provider = startProvider(kind, pending.promise);
    const failed = expect(provider.work).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(AI_STREAM_LIMITS.firstTextMs - 1);
    expect(provider.signal().aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(provider.signal().aborted).toBe(true);
    const late = pendingBody();
    pending.resolve(late.body);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.cancel).toHaveBeenCalledTimes(1);
    expect(provider.emit.mock.calls.some(([event]) => event === "done")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(providerKinds)("%s keepalives and whitespace do not extend the first-text deadline", async (kind) => {
    const upstream = pendingBody(`: ping\n\ndata: {}\n\n${textFrame(kind, " ")}`);
    const provider = startProvider(kind, Promise.resolve(upstream.body));
    const failed = expect(provider.work).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(AI_STREAM_LIMITS.firstTextMs);
    await failed;
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
    expect(upstream.body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(providerKinds)("%s stops at the total deadline after receiving text", async (kind) => {
    const upstream = pendingBody(textFrame(kind, '{"message":"'));
    const provider = startProvider(kind, Promise.resolve(upstream.body));
    const failed = expect(provider.work).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(AI_STREAM_LIMITS.totalMs - 1);
    expect(provider.signal().aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(providerKinds)("%s client cancellation stops pending reads even if upstream cancellation never settles", async (kind) => {
    const client = new AbortController();
    const upstream = pendingBody(textFrame(kind, '{"message":"'));
    upstream.cancel.mockImplementation(() => new Promise<void>(() => {}));
    const provider = startProvider(kind, Promise.resolve(upstream.body), client.signal);
    const failed = expect(provider.work).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(0);
    client.abort();
    await failed;
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
    expect(upstream.body.locked).toBe(false);
    expect(provider.signal().aborted).toBe(true);
    expect(provider.emit.mock.calls.some(([event]) => event === "done")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("Pro automatic fallback retains its original %s text deadline", async (hasText) => {
    const first = deferred<Response>();
    const upstream = pendingBody(hasText ? textFrame("chat", '{"message":"') : ": ping\n\n");
    const fetch = vi.fn().mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(new Response(upstream.body, { headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetch);
    const env = { PRO_LLM_BASE_URL: "https://fixture.test/v1", PRO_LLM_API_KEY: "fixture-only" } as Env;
    const work = runProOpenAiStream(env, { ...request, tier: "pro", searchResults: [] }, vi.fn(), new AbortController().signal);
    const failed = expect(work).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(55_000);
    first.resolve(new Response(null, { status: 404 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].signal).toBe(fetch.mock.calls[0][1].signal);
    await vi.advanceTimersByTimeAsync((hasText ? AI_STREAM_LIMITS.totalMs : AI_STREAM_LIMITS.firstTextMs) - 55_000);
    await failed;
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(providerKinds)("%s cancels a body arriving after a client abort", async (kind) => {
    const client = new AbortController();
    const pending = deferred<ReadableStream<Uint8Array>>();
    const provider = startProvider(kind, pending.promise, client.signal);
    const failed = expect(provider.work).rejects.toMatchObject({ name: "AbortError" });
    client.abort();
    await failed;
    const late = pendingBody();
    pending.resolve(late.body);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(providerKinds)("%s clears its timers after valid output", async (kind) => {
    const text = JSON.stringify({ message: "Finished 中文", ops: [] });
    const body = new Response(textFrame(kind, text)).body!;
    const provider = startProvider(kind, Promise.resolve(body));
    await provider.work;
    expect(provider.emit).toHaveBeenCalledWith("done", { summary: "Finished 中文", appliedCount: 0 });
    expect(provider.signal().aborted).toBe(false);
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("bounded upstream output", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const signal = () => new AbortController().signal;

  it("counts UTF-8 bytes across chunks and cancels at limit + 1", async () => {
    const text = "中🙂";
    const bytes = encoder.encode(text);
    expect(await readAiText(new Response(bytes), signal(), bytes.length)).toBe(text);
    const upstream = pendingBody();
    for (const byte of bytes) upstream.controller.enqueue(Uint8Array.of(byte));
    await expect(readAiText(new Response(upstream.body), signal(), bytes.length - 1)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
    expect(upstream.body.locked).toBe(false);
  });

  it("bounds whole SSE frames, including comments, separately from total raw bytes", async () => {
    const text = ": note\ndata: 中🙂\n\n";
    const bytes = encoder.encode(text).length;
    const collect = async (body: ReadableStream<Uint8Array>, responseBytes: number, frameBytes: number) => {
      const frames = [];
      for await (const frame of readSseFrames(body, signal(), { responseBytes, frameBytes })) frames.push(frame);
      return frames;
    };
    expect(await collect(new Response(text).body!, bytes, bytes - 1)).toEqual([{ event: "", data: "中🙂" }]);
    await expect(collect(new Response(text).body!, bytes, bytes - 2)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    await expect(collect(new Response(text + text).body!, bytes * 2 - 1, bytes)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    await expect(collect(new Response("data: " + "x".repeat(20)).body!, 100, 25)).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("counts a surrogate pair split between model deltas exactly at the text budget", () => {
    const append = createTextBudget();
    append("x".repeat(AI_STREAM_LIMITS.textBytes - 4));
    append("\ud83d");
    expect(() => append("\ude42")).not.toThrow();
    expect(() => append("x")).toThrowError(expect.objectContaining({ code: "INVALID_OUTPUT" }));
  });

  it.each(["error", "fallback"])("bounds Pro %s bodies while they are being read", async (kind) => {
    const upstream = pendingBody();
    const limit = kind === "error" ? AI_STREAM_LIMITS.errorBytes : AI_STREAM_LIMITS.responseBytes;
    upstream.controller.enqueue(new Uint8Array(limit + 1));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(upstream.body, { status: kind === "error" ? 500 : 200 })));
    const env = { PRO_LLM_BASE_URL: "https://fixture.test/v1", PRO_LLM_API_KEY: "fixture-only", PRO_LLM_API_MODE: "chat" } as Env;
    await expect(runProOpenAiStream(env, { ...request, tier: "pro", searchResults: [] }, vi.fn(), signal())).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(upstream.cancel).toHaveBeenCalledTimes(1);
    expect(upstream.body.locked).toBe(false);
  });
});

describe("incremental AI chat persistence", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("uploads only newly added or modified messages after loadRemote and prior saveMessages", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    const postedBodies: Array<{ messages: Array<{ id: string; content: string }> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") {
        return Response.json({ messages: [{ id: "m1", role: "user", content: "First" }] });
      }
      postedBodies.push(JSON.parse(String(init.body)));
      return Response.json({ saved: 1 });
    }));

    const persistence = createMapAiChatPersistence("owner-1", "11111111-1111-4111-8111-111111111111", false);
    const loaded = await persistence.loadRemote!();
    expect(loaded).toHaveLength(1);
    expect(postedBodies).toHaveLength(0);

    // Saving existing + 1 new message only uploads the new message
    await persistence.saveMessages([
      { id: "m1", role: "user", content: "First" },
      { id: "m2", role: "assistant", content: "Reply" },
    ]);
    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0].messages.map((m) => m.id)).toEqual(["m2"]);

    // Saving the exact same list again performs zero network requests
    await persistence.saveMessages([
      { id: "m1", role: "user", content: "First" },
      { id: "m2", role: "assistant", content: "Reply" },
    ]);
    expect(postedBodies).toHaveLength(1);

    // Saving a new turn only uploads the new messages
    await persistence.saveMessages([
      { id: "m1", role: "user", content: "First" },
      { id: "m2", role: "assistant", content: "Reply" },
      { id: "m3", role: "user", content: "Follow-up" },
    ]);
    expect(postedBodies).toHaveLength(2);
    expect(postedBodies[1].messages.map((m) => m.id)).toEqual(["m3"]);
  });
});
