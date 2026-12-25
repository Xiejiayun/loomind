import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerAiRequest } from "../worker/ai-providers.js";
import { clearSearchCache, isBareMediaActionQuery, searchMediaWithGrok, searchWithProGateway } from "../worker/ai-search.js";

const env = {
  PRO_LLM_BASE_URL: "https://gateway.example/v1/",
  PRO_LLM_API_KEY: "test-key",
  PRO_LLM_MODEL: "test-model",
  PRO_CRITIC_BASE_URL: "https://critic.example/v1",
  PRO_CRITIC_MODEL: "test-critic",
} as Env;
const request: WorkerAiRequest = { tier: "pro", intent: "critique", prompt: "RFC 9110", targetTopicId: "root" };
const signal = new AbortController().signal;
const call = { type: "web_search_call", status: "completed", action: { type: "search" } };
const pitchIntent = { scenario: "executive_briefing", density: "balanced", groundingMode: "map_only" } as const;
const citedUrl = "https://www.rfc-editor.org/rfc/rfc9110.html";
const sseHeaders = { "Content-Type": "text/event-stream; charset=utf-8" };

function responseEvent(type: string, fields: Record<string, unknown>) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function useFakeSearchClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // Node's native AbortSignal.timeout uses a separate clock.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
}

beforeEach(() => {
  clearSearchCache();
});

afterEach(() => {
  clearSearchCache();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mandatory Pro gateway search", () => {
  it("uses the main gateway on every request and emits only structured public web sources", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
      status: "completed",
      output: [
        { ...call, action: { ...call.action, sources: [{ url: citedUrl }, { url: "https://www.ietf.org/about/", title: "IETF" }] } },
        { type: "message", content: [{
          type: "output_text",
          text: "HTTP Semantics, RFC 9110.",
          annotations: [
            { type: "url_citation", url: citedUrl, title: "HTTP Semantics" },
            { type: "file_citation", url: "https://fake.example/ignored" },
            { type: "url_citation", url: "http://127.0.0.1/private" },
          ],
        }] },
        { type: "other_call", action: { sources: [{ url: "https://fake.example/unrelated-tool" }] } },
      ],
    }));
    vi.stubGlobal("fetch", fetch);
    const emit = vi.fn();
    const result = await searchWithProGateway(env, request, emit, signal, { researchMode: "off" });
    // Second identical standard call hits the in-isolate TTL cache at $0 cost (no extra upstream fetch)
    const cachedResult = await searchWithProGateway(env, request, emit, signal, { researchMode: "off" });
    expect(cachedResult.webCacheHit).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    // Explicit bypassCache forces a fresh upstream search
    const freshResult = await searchWithProGateway(env, request, emit, signal, { researchMode: "off", bypassCache: true });
    expect(freshResult.webCacheHit).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://gateway.example/v1/responses");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer test-key");
    expect(JSON.parse(String(init.body))).toMatchObject({
      input: "RFC 9110", model: "test-model", tool_choice: "required", tools: [{ type: "web_search_preview" }],
    });
    expect(result).toMatchObject({ usedWebSearch: true, degraded: false, providers: ["pro_gateway"] });
    expect(result.sources).toHaveLength(2);
    expect(result.sources).toContainEqual(expect.objectContaining({
      url: citedUrl, title: "HTTP Semantics", description: "HTTP Semantics, RFC 9110.", provider: "pro_gateway",
    }));
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({
      status: "done", count: 2, sources: expect.arrayContaining([expect.objectContaining({ url: citedUrl, title: "HTTP Semantics" })]),
    }));
  });

  it("allows completed searches with no citations, without promoting text or provider fallback payloads to sources", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      output: [call, { type: "message", content: [{ type: "output_text", text: JSON.stringify([{ url: citedUrl }]) }] }],
      results: [{ url: citedUrl }], choices: [{ message: { content: citedUrl } }],
    })));
    const result = await searchWithProGateway(env, request, vi.fn(), signal);
    expect(result).toMatchObject({ usedWebSearch: true, degraded: false, sources: [] });
  });

  it.each([
    ["no tool call", { output: [{ type: "message", content: [] }] }],
    ["incomplete tool call", { output: [{ ...call, status: "searching" }] }],
    ["no confirmed search action", { output: [{ ...call, action: undefined }] }],
    ["only opened a page", { output: [{ ...call, action: { type: "open_page" } }] }],
    ["failed response", { status: "failed", output: [call] }],
    ["incomplete response", { status: "incomplete", output: [call] }],
    ["response error", { error: { code: "server_error" }, output: [call] }],
    ["incomplete details", { incomplete_details: { reason: "max_output_tokens" }, output: [call] }],
  ])("rejects %s even with HTTP 200", async (_, data) => {
    const fetch = vi.fn(async () => Response.json(data));
    vi.stubGlobal("fetch", fetch);
    const emit = vi.fn();
    await expect(searchWithProGateway(env, request, emit, signal))
      .rejects.toMatchObject({ name: "RequiredWebSearchError", code: "INVALID_OUTPUT" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({ status: "error" }));
  });

  it("propagates gateway failures and enforces the response size limit", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(new Response("not JSON"))
      .mockResolvedValueOnce(new Response(" ".repeat(384 * 1024 + 1)));
    vi.stubGlobal("fetch", fetch);
    for (const code of ["UPSTREAM_ERROR", "INVALID_OUTPUT", "INVALID_OUTPUT"]) {
      await expect(searchWithProGateway(env, request, vi.fn(), signal)).rejects.toMatchObject({ name: "RequiredWebSearchError", code });
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not submit source passages or sibling topics and runs deep research angles independently with coverage tracking", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { input?: string };
      if (body.input === "Databases Replication") {
        return Response.json({
          output: [
            call,
            {
              type: "message",
              content: [{
                type: "output_text",
                text: "Primary replication overview.",
                annotations: [{ type: "url_citation", url: "https://docs.db.example/replication", title: "DB Replication Docs", snippet: "Synchronous replication adds ~2ms RTT." }],
              }],
            },
          ],
        });
      }
      if (body.input === "replication latency metrics") {
        return Response.json({
          output: [
            call,
            {
              type: "message",
              content: [{
                type: "output_text",
                text: "Latency benchmark cases.",
                annotations: [{ type: "url_citation", url: "https://bench.db.example/latency", title: "Latency Benchmarks", snippet: "Cross-region p99 latency measured at 42ms." }],
              }],
            },
          ],
        });
      }
      // Third angle returns 0 citations -> explicitly tracked as an empty coverage gap
      return Response.json({ output: [call] });
    });
    vi.stubGlobal("fetch", fetch);
    const emit = vi.fn();
    const res = await searchWithProGateway(env, {
      ...request, intent: "deepDive", prompt: "", targetTopicId: "target",
      context: { outline: { title: "Databases", children: [
        { id: "target", title: "Replication" }, { id: "other", title: "PRIVATE sibling" },
      ] } },
      sourcePassages: [{ id: "p", sourceName: "PRIVATE attachment", quote: "PRIVATE quote", sourceKind: "pdf" }],
    }, emit, signal, { searchAngles: ["replication latency metrics", "replication trade-offs"] });
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(bodies.map((b) => b.input)).toEqual([
      "Databases Replication",
      "replication latency metrics",
      "replication trade-offs",
    ]);
    expect(JSON.stringify(bodies)).not.toContain("PRIVATE");
    expect(res.angleCoverage).toEqual([
      { angle: "primary", query: "Databases Replication", sourceCount: 1, status: "ok" },
      { angle: "cases", query: "replication latency metrics", sourceCount: 1, status: "ok" },
      { angle: "critique", query: "replication trade-offs", sourceCount: 0, status: "empty" },
    ]);
    expect(res.sources.some((s) => s.angle === "primary" && s.descriptionKind === "snippet")).toBe(true);
    expect(res.sources.some((s) => s.angle === "cases" && s.descriptionKind === "snippet")).toBe(true);
    expect(res.researchBrief).toContain("[Multi-Angle Search Coverage]");
    expect(res.researchBrief).toContain("0 verified sources (gap)");
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({
      status: "done",
      angleCoverage: res.angleCoverage,
      researchBrief: expect.stringContaining("[Multi-Angle Search Coverage]"),
    }));
  });

  it("uses the specific pitch gap or the digest title without sending the deck and notes", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ output: [call] }));
    vi.stubGlobal("fetch", fetch);
    const digest = "# MINDMAP SIGNAL DIGEST: Therapy targets\nPRIVATE confidential note";
    await searchWithProGateway(env, {
      ...request, intent: "pitch_research_gap",
      pitchPayload: { stage: "research_gap", intent: pitchIntent, signalDigest: digest, gapQuery: { slideId: "s1", gapPrompt: "Known trial outcomes" } },
    }, vi.fn(), signal, { searchQuery: "unexpected override" });
    await searchWithProGateway(env, {
      ...request, intent: "pitch_outline", prompt: "",
      pitchPayload: { stage: "outline", intent: pitchIntent, signalDigest: digest, contextNotes: "PRIVATE briefing" },
    }, vi.fn(), signal);
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(bodies.map((body) => body.input)).toEqual(["Known trial outcomes", "Therapy targets"]);
    expect(JSON.stringify(bodies)).not.toContain("PRIVATE");
  });

  it("distinguishes a timeout from client cancellation when a gateway ignores abort", async () => {
    const timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const client = new AbortController();
    const cancelled = searchWithProGateway(env, request, vi.fn(), client.signal);
    const expired = searchWithProGateway(env, request, vi.fn(), signal);
    const reason = new Error("cancelled");
    client.abort(reason);
    timeout.abort();
    await expect(cancelled).rejects.toBe(reason);
    await expect(expired).rejects.toMatchObject({ name: "RequiredWebSearchError", code: "UPSTREAM_TIMEOUT" });
  });

  it.each([
    { provider: "GPT", deadlineMs: 60_000, pendingCount: 2 },
    { provider: "Grok", deadlineMs: 120_000, pendingCount: 1 },
  ])("aborts all pending searches when $provider reaches its $deadlineMs ms deadline", async ({ provider, deadlineMs, pendingCount }) => {
    useFakeSearchClock();
    const pending: AbortSignal[] = [];
    const cancelGrokBody = vi.fn();
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (provider === "Grok" && url === "https://gateway.example/v1/responses") {
        return Promise.resolve(Response.json({ output: [call] }));
      }
      pending.push(init.signal!);
      if (url === "https://critic.example/v1/responses") {
        return Promise.resolve(new Response(new ReadableStream({ cancel: cancelGrokBody }), { headers: sseHeaders }));
      }
      return new Promise<Response>(() => {});
    });
    const grokEnv = { ...env, PRO_CRITIC_MODEL: "grok-4.7", PRO_IMAGE_SEARCH_REQUIRED: "true" };
    const search = searchWithProGateway(grokEnv, request, vi.fn(), signal);
    const failed = expect(search).rejects.toMatchObject({ name: "RequiredWebSearchError", code: "UPSTREAM_TIMEOUT" });

    await vi.advanceTimersByTimeAsync(deadlineMs - 1);
    const activeBeforeDeadline = pending.filter((upstream) => !upstream.aborted).length;
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(activeBeforeDeadline).toBe(pendingCount);
    expect(pending).toHaveLength(pendingCount);
    expect(pending.every((upstream) => upstream.aborted)).toBe(true);
    expect(cancelGrokBody).toHaveBeenCalledOnce();
  });

  it.each(["x_keyword_search", "x_semantic_search"])("accepts Grok web and %s calls completed late in a stream", async (xToolName) => {
    useFakeSearchClock();
    const grokEnv = {
      PRO_LLM_BASE_URL: "https://gpt.example/v1",
      PRO_LLM_API_KEY: "gpt-key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
      PRO_CRITIC_BASE_URL: "https://grok.example/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
      PRO_IMAGE_SEARCH_REQUIRED: "true",
    } as Env;
    const nasaImage = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~thumb.jpg";
    const nasaPage = "https://www.nasa.gov/mars/";
    const xPost = "https://x.com/NASA/status/1900000000000000002";

    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url === "https://gpt.example/v1/responses") {
        expect(body.tools).toEqual([{ type: "web_search_preview" }]);
        return Response.json({
          status: "completed",
          output: [
            call,
            {
              type: "message",
              content: [{
                type: "output_text",
                text: "Mars overview from NASA.",
                annotations: [{ type: "url_citation", url: nasaPage, title: "Mars Exploration" }],
              }],
            },
          ],
        });
      }
      if (url === "https://grok.example/v1/responses") {
        expect(body.model).toBe("grok-4.7");
        expect(body.stream).toBe(true);
        expect(body.tool_choice).toBe("required");
        expect(body.tools).toEqual([
          { type: "web_search", enable_image_search: true },
          { type: "x_search" },
        ]);
        const completed = {
          model: "grok-4.7",
          status: "completed",
          output: [
            {
              type: "web_search_call",
              status: "completed",
              action: { type: "search", sources: [{ url: nasaPage, title: "Mars Photo", image_url: nasaImage }] },
            },
            {
              type: "custom_tool_call",
              name: xToolName,
              input: JSON.stringify({ query: "NASA Mars" }),
              status: "completed",
              results: [{ url: xPost, title: "@NASA", text: "Perseverance latest sample" }],
            },
          ],
        };
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(responseEvent("response.in_progress", { response: { status: "in_progress" } })));
            setTimeout(() => {
              controller.enqueue(encoder.encode(responseEvent("response.completed", { response: completed }) + "data: [DONE]\n\n"));
              controller.close();
            }, 85_600);
          },
        }), { headers: sseHeaders });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const emit = vi.fn();
    const [res] = await Promise.all([
      searchWithProGateway(grokEnv, { ...request, intent: "critique", prompt: "NASA Mars" }, emit, signal),
      vi.advanceTimersByTimeAsync(85_600),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.usedWebSearch).toBe(true);
    expect(res.usedImageSearch).toBe(true);
    expect(res.usedXSearch).toBe(true);
    expect(res.images).toEqual([
      expect.objectContaining({ imageUrl: nasaImage, sourceUrl: nasaPage, domain: "images-assets.nasa.gov" }),
    ]);
    expect(res.sources).toContainEqual(expect.objectContaining({ url: xPost, sourceType: "social", provider: "grok_x" }));
    expect(res.sources.some((s) => s.url === nasaPage && s.imageUrl === nasaImage)).toBe(true);
  });

  it.each([
    ["stream ending without a terminal response", ""],
    ["[DONE] without a terminal response", "data: [DONE]\n\n"],
    ["failed response", responseEvent("response.failed", { response: { status: "failed", output: [call] } })],
  ])("rejects Grok tool progress followed by %s", async (_, ending) => {
    const progress = responseEvent("response.output_item.done", { item: call });
    const grokEnv = { ...env, PRO_CRITIC_MODEL: "grok-4.7", PRO_IMAGE_SEARCH_REQUIRED: "true" };
    const fetch = vi.fn(async (url: string) => url === "https://critic.example/v1/responses"
      ? new Response(progress + ending, { headers: sseHeaders })
      : Response.json({ output: [call] }));
    vi.stubGlobal("fetch", fetch);
    await expect(searchWithProGateway(grokEnv, request, vi.fn(), signal))
      .rejects.toMatchObject({ name: "RequiredWebSearchError" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([406, 400])("retries Grok once as JSON when HTTP %i explicitly rejects streaming", async (status) => {
    const grokEnv = { ...env, PRO_CRITIC_MODEL: "grok-4.7", PRO_IMAGE_SEARCH_REQUIRED: "true" };
    const grok = vi.fn(async (init: RequestInit) => {
      if (JSON.parse(String(init.body)).stream) {
        return status === 406 ? new Response(null, { status }) :
          Response.json({ error: { code: "unsupported_parameter", param: "stream" } }, { status });
      }
      return Response.json({ status: "completed", output: [call] });
    });
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => url === "https://critic.example/v1/responses"
      ? grok(init)
      : Promise.resolve(Response.json({ output: [call] })));
    const result = await searchWithProGateway(grokEnv, request, vi.fn(), signal);
    expect(result.usedImageSearch).toBe(true);
    expect(grok).toHaveBeenCalledTimes(2);
    const [streamed, fallback] = grok.mock.calls.map(([init]) => JSON.parse(String(init.body)));
    expect(streamed).toMatchObject({ stream: true, model: "grok-4.7", tool_choice: "required" });
    expect(fallback.stream ?? false).toBe(false);
    expect({ ...fallback, stream: true }).toEqual(streamed);
    expect(new Headers(grok.mock.calls[1][0].headers).get("Accept")).not.toBe("text/event-stream");
  });

  it.each([
    { status: 200, code: "INVALID_OUTPUT", data: { status: "completed", output: [{ type: "message", content: [] }] } },
    { status: 502, code: "UPSTREAM_ERROR", data: {} },
    { status: 400, code: "UPSTREAM_ERROR", data: { error: { code: "unsupported_parameter", param: "model" } } },
  ])("stops without retrying failed mandatory Grok search (HTTP $status)", async ({ status, code, data }) => {
    const grokEnv = { ...env, PRO_CRITIC_MODEL: "grok-4.7", PRO_IMAGE_SEARCH_REQUIRED: "true" };
    const fetch = vi.fn(async (url: string) => url === "https://critic.example/v1/responses"
      ? Response.json(data, { status })
      : Response.json({ status: "completed", output: [call] }));
    vi.stubGlobal("fetch", fetch);
    await expect(searchWithProGateway(grokEnv, { ...request, intent: "generate_map" }, vi.fn(), signal))
      .rejects.toMatchObject({ name: "RequiredWebSearchError", code });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("supports decoupled PRO_SEARCH_* routing (e.g. Grok search -> Gemini synthesis)", async () => {
    const decoupledEnv = {
      PRO_LLM_BASE_URL: "https://gemini.example/v1",
      PRO_LLM_API_KEY: "gemini-key",
      PRO_LLM_MODEL: "gemini-4-neon",
      PRO_SEARCH_BASE_URL: "https://grok.example/v1",
      PRO_SEARCH_API_KEY: "grok-key",
      PRO_SEARCH_MODEL: "grok-4.7",
      PRO_SEARCH_TOOL: "web_search",
    } as Env;
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://grok.example/v1/responses");
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer grok-key");
      const body = JSON.parse(String(init.body));
      expect(body.model).toBe("grok-4.7");
      expect(body.stream).toBe(true);
      expect(body.tools).toEqual([{ type: "web_search", enable_image_search: true }]);
      return Response.json({
        status: "completed",
        output: [
          {
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [{ url: citedUrl, title: "RFC 9110", image_url: "https://www.rfc-editor.org/assets/http.png" }],
            },
          },
        ],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await searchWithProGateway(decoupledEnv, { ...request, intent: "generate_map" }, vi.fn(), signal);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.providers).toEqual(["grok_web"]);
    expect(res.images).toHaveLength(1);
    expect(res.sources.some((s) => s.url === citedUrl)).toBe(true);
  });

  it("unblocks primary web search immediately in default progressive mode while Grok image search finishes in background", async () => {
    useFakeSearchClock();
    const grokEnv = {
      PRO_LLM_BASE_URL: "https://gpt.example/v1",
      PRO_LLM_API_KEY: "gpt-key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
      PRO_CRITIC_BASE_URL: "https://grok.example/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    } as Env;
    const nasaImage = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~thumb.jpg";
    const nasaPage = "https://www.nasa.gov/mars/";
    let finishGrok!: (response: Response) => void;
    const grokDeferred = new Promise<Response>((resolve) => {
      finishGrok = resolve;
    });

    const fetchMock = vi.fn(async (url: string) => {
      if (url === "https://gpt.example/v1/responses") {
        return Response.json({
          status: "completed",
          output: [
            call,
            {
              type: "message",
              content: [{
                type: "output_text",
                text: "Mars overview from NASA.",
                annotations: [{ type: "url_citation", url: nasaPage, title: "Mars Exploration" }],
              }],
            },
          ],
        });
      }
      if (url === "https://grok.example/v1/responses") {
        return grokDeferred;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const emit = vi.fn();
    // Primary web search resolves immediately without waiting for Grok!
    const res = await searchWithProGateway(grokEnv, { ...request, intent: "generate_map", prompt: "NASA Mars" }, emit, signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.usedWebSearch).toBe(true);
    expect(res.sources).toHaveLength(1);
    expect(res.pendingMediaSearch).toBeDefined();
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({ id: "media-search", status: "running" }));
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({ id: "web-search", status: "done" }));

    // Now Grok completes later with verified imagery and emits its own media-search completion step.
    finishGrok(Response.json({
      status: "completed",
      output: [
        {
          type: "web_search_call",
          status: "completed",
          action: { type: "search", sources: [{ url: nasaPage, title: "Mars Photo", image_url: nasaImage }] },
        },
      ],
    }));
    const mediaOutcome = await res.pendingMediaSearch!;
    expect(mediaOutcome.usedImageSearch).toBe(true);
    expect(mediaOutcome.images).toEqual([
      expect.objectContaining({ imageUrl: nasaImage, sourceUrl: nasaPage, domain: "images-assets.nasa.gov" }),
    ]);
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({
      id: "media-search",
      status: "done",
      sources: expect.arrayContaining([expect.objectContaining({ imageUrl: nasaImage })]),
      images: expect.arrayContaining([expect.objectContaining({ imageUrl: nasaImage, sourceUrl: nasaPage })]),
    }));
    const emittedStepTitles = emit.mock.calls
      .filter(([ev]) => ev === "step")
      .map(([, payload]) => String((payload as { title?: unknown }).title ?? ""));
    for (const title of emittedStepTitles) {
      expect(title).not.toMatch(/grok|gpt|gemini|in parallel|while images load|并行|骨干导图/i);
    }
  });

  it("gracefully skips imagery without failing the turn when background Grok media search errors in progressive mode", async () => {
    const grokEnv = { ...env, PRO_CRITIC_MODEL: "grok-4.7" };
    let rejectGrok!: (res: Response) => void;
    const grokDeferred = new Promise<Response>((resolve) => {
      rejectGrok = resolve;
    });
    const fetchMock = vi.fn((url: string) =>
      url === "https://critic.example/v1/responses"
        ? grokDeferred
        : Promise.resolve(Response.json({ status: "completed", output: [call] })),
    );
    vi.stubGlobal("fetch", fetchMock);

    const emit = vi.fn();
    const res = await searchWithProGateway(grokEnv, { ...request, intent: "generate_map", prompt: "Mars" }, emit, signal);
    expect(res.usedWebSearch).toBe(true);
    expect(res.pendingMediaSearch).toBeDefined();

    rejectGrok(new Response(null, { status: 502 }));
    const mediaOutcome = await res.pendingMediaSearch!;
    expect(mediaOutcome.images).toEqual([]);
    expect(mediaOutcome.failedReason).toBe("UPSTREAM_ERROR");
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({
      id: "media-search",
      status: "done",
    }));
  });

  it("emits all verified search images in step.images including multiple images from the same page and primary gateway image payloads", async () => {
    const img1 = "https://images-assets.nasa.gov/image/PIA00001/PIA00001~thumb.jpg";
    const img2 = "https://images-assets.nasa.gov/image/PIA00002/PIA00002~thumb.jpg";
    const nasaPage = "https://www.nasa.gov/mars/";
    const fetchMock = vi.fn(async () => Response.json({
      status: "completed",
      output: [
        {
          ...call,
          action: {
            ...call.action,
            sources: [
              {
                url: nasaPage,
                title: "NASA Mars",
                snippet: "Mars overview.",
                images: [
                  { image_url: img1, source_url: nasaPage, title: "Rover 1" },
                  { image_url: img2, source_url: nasaPage, title: "Rover 2" },
                ],
              },
            ],
          },
        },
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const emit = vi.fn();
    const res = await searchWithProGateway(env, { ...request, intent: "generate_map", prompt: "Mars Rover" }, emit, signal);
    expect(res.images.map((i) => i.imageUrl)).toEqual([img1, img2]);
    expect(emit).toHaveBeenCalledWith("step", expect.objectContaining({
      status: "done",
      images: [
        expect.objectContaining({ imageUrl: img1, sourceUrl: nasaPage, title: "Rover 1" }),
        expect.objectContaining({ imageUrl: img2, sourceUrl: nasaPage, title: "Rover 2" }),
      ],
    }));
  });

  it("extracts a synthesized researchBrief and wider citation snippets while never promoting prose URLs to sources", async () => {
    const longLead = "Palace Museum tickets release 7 days ahead at 20:00 via official mini-program; closed Mondays. ".repeat(3);
    const citedSpan = "Adult peak ticket costs 60 CNY (Apr-Oct) and off-peak 40 CNY (Nov-Mar); enter via Meridian Gate (Wumen) and exit Shenwumen.";
    const longTail = " Badaling Great Wall high-speed train departs Beijingbei/Qinghe in ~30 min (approx 20-26 CNY) with cableway round-trip 140 CNY.".repeat(2);
    const fullText = `${longLead}${citedSpan}${longTail}`;
    const startIdx = longLead.length;
    const endIdx = startIdx + citedSpan.length;

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      status: "completed",
      output: [
        call,
        {
          type: "message",
          content: [{
            type: "output_text",
            text: `${fullText}\nUnverified prose link: https://unverified-prose.example/fake`,
            annotations: [{
              type: "url_citation",
              url: "https://www.dpm.org.cn/Visit.html",
              title: "Palace Museum Visit Info",
              start_index: startIdx,
              end_index: endIdx,
            }],
          }],
        },
      ],
    })));

    const res = await searchWithProGateway(env, { ...request, intent: "generate_map", prompt: "北京五日经典路线" }, vi.fn(), signal);
    expect(res.sources).toHaveLength(1);
    expect(res.sources[0].url).toBe("https://www.dpm.org.cn/Visit.html");
    expect(res.sources[0].description).toContain("60 CNY");
    expect(res.sources[0].description).toContain("Badaling Great Wall");
    expect(res.researchBrief).toBeDefined();
    expect(res.researchBrief).toContain("Palace Museum tickets release 7 days ahead");
    expect(res.researchBrief).toContain("140 CNY");
    // Prose URL must never be promoted into verified sources
    expect(res.sources.some((s) => s.url.includes("unverified-prose.example"))).toBe(false);
  });

  it("anchors bare chat media-request prompts to the map root/target title instead of searching generic action verbs", async () => {
    const grokEnv = {
      ...env,
      PRO_CRITIC_BASE_URL: "https://grok.example/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
      PRO_IMAGE_SEARCH_REQUIRED: "true",
    } as Env;
    const palaceImg = "https://upload.wikimedia.org/wikipedia/commons/a/a7/Forbidden_City_Beijing_Shenwumen_Gate.jpg";
    const palacePage = "https://en.wikipedia.org/wiki/Forbidden_City";
    const capturedInputs: Array<{ url: string; input: string; instructions: string }> = [];

    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { input: string; instructions: string };
      capturedInputs.push({ url, input: body.input, instructions: body.instructions });
      if (url === "https://grok.example/v1/responses") {
        return Response.json({
          status: "completed",
          output: [{
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [{ url: palacePage, title: "Forbidden City Beijing", image_url: palaceImg }],
            },
          }],
        });
      }
      return Response.json({ status: "completed", output: [call] });
    }));

    expect(isBareMediaActionQuery("添加三张图片")).toBe(true);
    expect(isBareMediaActionQuery("add 3 images")).toBe(true);
    expect(isBareMediaActionQuery("添加三张太和殿的图片")).toBe(false);

    const res = await searchWithProGateway(grokEnv, {
      tier: "pro",
      intent: "chat",
      prompt: "添加三张图片",
      targetTopicId: "root",
      locale: "zh",
      context: {
        outline: {
          id: "root",
          title: "北京故宫：从紫禁城到博物院",
          children: [
            { id: "b1", title: "建筑与中轴线" },
            { id: "b2", title: "珍宝馆与钟表馆" },
          ],
        },
      },
    }, vi.fn(), signal);

    expect(res.images).toEqual([
      expect.objectContaining({ imageUrl: palaceImg, title: "Forbidden City Beijing" }),
    ]);
    const primaryReq = capturedInputs.find((c) => c.url === "https://gateway.example/v1/responses");
    const grokReq = capturedInputs.find((c) => c.url === "https://grok.example/v1/responses");
    expect(primaryReq?.input).toBe("北京故宫：从紫禁城到博物院");
    expect(grokReq?.input).toContain("北京故宫：从紫禁城到博物院");
    expect(grokReq?.input).not.toContain("添加三张图片");
    expect(grokReq?.instructions).toContain("STRICT RELEVANCE RULE");
    expect(grokReq?.instructions).toContain('{"images":[]}');
    expect(grokReq?.instructions).toContain("NEVER substitute unrelated");
  });

  it("skips Grok media search and cache writes on bare action-only queries without map context", async () => {
    const grokEnv = {
      ...env,
      PRO_CRITIC_BASE_URL: "https://grok.example/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    } as Env;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await searchMediaWithGrok(
      grokEnv,
      { query: "添加三张图片", promptDomains: [], entityTokens: [], officialIntent: false },
      signal,
    );
    expect(res).toEqual({ sources: [], images: [], usedXSearch: false, cacheHit: false });
    expect(fetchMock).not.toHaveBeenCalled();

    const enRes = await searchMediaWithGrok(
      grokEnv,
      { query: "add 3 images", promptDomains: [], entityTokens: [], officialIntent: false },
      signal,
    );
    expect(enRes).toEqual({ sources: [], images: [], usedXSearch: false, cacheHit: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
