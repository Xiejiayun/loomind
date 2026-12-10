import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkerAiRequest } from "../worker/ai-providers.js";
import { searchWithProGateway } from "../worker/ai-search.js";

const env = {
  PRO_LLM_BASE_URL: "https://gateway.example/v1/",
  PRO_LLM_API_KEY: "test-key",
  PRO_LLM_MODEL: "test-model",
  PRO_CRITIC_BASE_URL: "https://critic.example/v1",
  PRO_CRITIC_MODEL: "test-critic",
  AZURE_BING_GROUNDING_ENDPOINT: "https://bing.example/search",
  AZURE_BING_GROUNDING_API_KEY: "test-bing",
  TAVILY_API_KEY: "test-tavily",
} as Env;
const request: WorkerAiRequest = { tier: "pro", intent: "critique", prompt: "RFC 9110", targetTopicId: "root" };
const signal = new AbortController().signal;
const call = { type: "web_search_call", status: "completed", action: { type: "search" } };
const pitchIntent = { scenario: "executive_briefing", density: "balanced", groundingMode: "map_only" } as const;
const citedUrl = "https://www.rfc-editor.org/rfc/rfc9110.html";

afterEach(() => {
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
    await searchWithProGateway(env, request, emit, signal, { researchMode: "off" });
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

  it("does not submit source passages or sibling topics and includes deep research angles", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ output: [call] }));
    vi.stubGlobal("fetch", fetch);
    await searchWithProGateway(env, {
      ...request, intent: "deepDive", prompt: "", targetTopicId: "target",
      context: { outline: { title: "Databases", children: [
        { id: "target", title: "Replication" }, { id: "other", title: "PRIVATE sibling" },
      ] } },
      sourcePassages: [{ id: "p", sourceName: "PRIVATE attachment", quote: "PRIVATE quote", sourceKind: "pdf" }],
    }, vi.fn(), signal, { searchAngles: ["replication latency metrics", "replication trade-offs"] });
    const body = JSON.parse(String(fetch.mock.calls[0][1].body));
    expect(body.input).toBe("Databases Replication\nreplication latency metrics\nreplication trade-offs");
    expect(JSON.stringify(body)).not.toContain("PRIVATE");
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
});
