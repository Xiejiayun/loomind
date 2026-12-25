import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { handleAi } from "../worker/ai.js";
import { AI_STREAM_LIMITS } from "../worker/ai-lifecycle.js";
import { clearProviderCapabilityCache } from "../worker/ai-providers.js";
import { clearSearchCache } from "../worker/ai-search.js";
import { RequestMetrics } from "../worker/metrics.js";
import { readSseFrames } from "../worker/sse.js";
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
beforeEach(async () => { clearProviderCapabilityCache(); clearSearchCache(); await platform.env.DB.prepare("DELETE FROM ai_usage_daily").run(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("required Pro web search through the Worker", () => {
  const subject = "required-search-user";
  const endpoint = "https://required-search.test/v1/responses";
  const citation = { type: "url_citation", url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "HTTP Semantics" };
  const pitchGap = {
    stage: "research_gap", intent: { scenario: "executive_briefing", density: "balanced", groundingMode: "map_only" },
    signalDigest: "# MINDMAP SIGNAL DIGEST: HTTP\nPrivate notes", gapQuery: { slideId: "s1", gapPrompt: "HTTP caching benchmarks" },
  };
  function requiredEnv(): Env {
    return {
      ...platform.env, AUTH_ORIGIN: origin, PRO_WEB_SEARCH_REQUIRED: "true",
      PRO_LLM_BASE_URL: "https://required-search.test/v1", PRO_LLM_API_KEY: "fixture-model-key",
    };
  }
  function stubGateway(searchResponse: () => Response) {
    const realFetch = globalThis.fetch;
    const gateway = vi.fn((body: { tool_choice?: string; input: string }) =>
      body.tool_choice === "required" ? searchResponse() : Response.json({ output_text: answer }));
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === endpoint) return Promise.resolve(gateway(JSON.parse(String(init?.body))));
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });
    return gateway;
  }
  async function stream(env: Env, body: Record<string, unknown> = {}) {
    const request = new Request(`${origin}/api/ai/stream`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "chat", prompt: "Explain HTTP", locale: "en", ...body }),
    });
    const response = await handleAi(request, env, subject, "/api/ai/stream");
    expect(response.status).toBe(200);
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    for await (const { event, data } of readSseFrames(response.body!)) {
      events.push({ event, data: JSON.parse(data) });
    }
    return events;
  }

  it("advertises mandatory search for factual queries and honors explicit researchMode off without user discrimination", async () => {
    const env = requiredEnv();
    const config = await handleAi(new Request(`${origin}/api/ai/config?tier=pro`), env, subject, "/api/ai/config");
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ isMock: false, available: true, webSearchAvailable: true, webSearchRequired: true });

    const gateway = stubGateway(() => Response.json({
      output: [
        { type: "web_search_call", status: "completed", action: { type: "search" } },
        { type: "message", content: [{ type: "output_text", text: "The HTTP Semantics standard.", annotations: [citation] }] },
      ],
      results: [{ url: "https://unverified.example/", title: "Uncited" }],
    }));
    const events = await stream(env);
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(gateway.mock.calls[0][0]).toMatchObject({ tool_choice: "required", tools: [{ type: "web_search_preview" }] });
    expect(gateway.mock.calls[1][0].input).toContain(citation.url);
    expect(gateway.mock.calls[1][0].input).not.toContain("unverified.example");
    expect(events).toContainEqual({ event: "meta", data: expect.objectContaining({ isMock: false, webSearchRequired: true }) });
    expect(events).toContainEqual({ event: "step", data: expect.objectContaining({
      phase: "search", status: "done", sources: [expect.objectContaining({ url: citation.url, title: citation.title })],
    }) });
    expect(events.at(-1)?.event).toBe("done");
    expect(await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = ?")
      .bind(`sub:${subject}`).first<number>("request_count")).toBe(1);

    // Explicit `researchMode: "off"` skips public web search cleanly
    gateway.mockClear();
    const offEvents = await stream(env, { researchMode: "off" });
    expect(gateway).toHaveBeenCalledTimes(1);
    expect(gateway.mock.calls[0][0].tool_choice).toBeUndefined();
    expect(offEvents.at(-1)?.event).toBe("done");
  });

  it.each([
    { event: "clarify", body: { prompt: "growth" } },
    { event: "outline_draft", body: { prompt: "Plan the release", userIntentHints: { preferOutlineReview: true } } },
  ])("returns a free $event turn immediately without burning a premature web search", async ({ event, body }) => {
    const env = requiredEnv();
    const gateway = stubGateway(() => Response.json({ output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }] }));
    const events = await stream(env, { intent: "generate_map", ...body });
    expect(gateway).not.toHaveBeenCalled();
    expect(events.some((e) => e.event === event)).toBe(true);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { awaitingInput: event } });
    expect(await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = ?")
      .bind(`sub:${subject}`).first<number>("request_count")).toBe(0);
  });

  it("skips public web search in Sources Only mode when user sourcePassages are attached, unless deep research is requested", async () => {
    const env = requiredEnv();
    const realFetch = globalThis.fetch;
    const mapAnswer = JSON.stringify({
      title: "Internal Interview Summary",
      recommendedStructure: "mindmap",
      root: {
        title: "Internal Interview Summary",
        children: [{ title: "North Pilot", subtitle: "35% coverage" }],
      },
      summary: "Grounded in internal interview passages.",
    });
    const gateway = vi.fn((body: { tool_choice?: string; input: string }) =>
      body.tool_choice === "required"
        ? Response.json({
            output: [
              { type: "web_search_call", status: "completed", action: { type: "search" } },
              { type: "message", content: [{ type: "output_text", text: "Public benchmark", annotations: [citation] }] },
            ],
          })
        : Response.json({ output_text: mapAnswer }));
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === endpoint) return Promise.resolve(gateway(JSON.parse(String(init?.body))));
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });
    const passages = [
      { id: "src-1", sourceName: "Internal Interview", sourceKind: "text", locator: "L1", quote: "North pilot coverage is 35%." },
    ];
    const events = await stream(env, {
      intent: "generate_map",
      prompt: "Summarize the internal interview",
      skipClarify: true,
      sourcePassages: passages,
      userIntentHints: { groundingPolicy: "user_sources_only", researchMode: "auto" },
      researchMode: "auto",
    });
    // Only the generation call runs (no web_search_preview call)
    expect(gateway).toHaveBeenCalledTimes(1);
    expect(gateway.mock.calls[0][0].tool_choice).toBeUndefined();
    expect(events).toContainEqual({
      event: "step",
      data: expect.objectContaining({ id: "sources-only", phase: "analyze", status: "done" }),
    });
    expect(events.at(-1)?.event).toBe("done");

    // Deep research explicitly opts back into public web search even with sourcePassages
    gateway.mockClear();
    const deepEvents = await stream(env, {
      intent: "generate_map",
      prompt: "Summarize the internal interview with market benchmarks",
      skipClarify: true,
      sourcePassages: passages,
      userIntentHints: { groundingPolicy: "user_sources_only", researchMode: "deep" },
      researchMode: "deep",
    });
    expect(gateway.mock.calls.some(([b]) => b.tool_choice === "required")).toBe(true);
    expect(deepEvents.at(-1)?.event).toBe("done");
  });

  it.each([
    { intent: "chat", code: "INVALID_OUTPUT", search: () => Response.json({ output: [{ type: "message", content: [] }] }) },
    { intent: "pitch_research_gap", code: "UPSTREAM_ERROR", search: () => new Response(null, { status: 503 }) },
  ])("stops $intent after a $code search failure and refunds the request", async ({ intent, code, search }) => {
    const env = requiredEnv();
    const gateway = stubGateway(search);
    const events = await stream(env, { intent, ...(intent === "pitch_research_gap" ? { pitchPayload: pitchGap } : {}) });
    expect(gateway).toHaveBeenCalledTimes(1);
    expect(gateway.mock.calls[0][0].tool_choice).toBe("required");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code, message: expect.stringContaining("Web search") } });
    expect(events.every(({ event }) => ["meta", "status", "step", "error"].includes(event))).toBe(true);
    const usage = await env.DB.prepare("SELECT bucket_key, request_count FROM ai_usage_daily ORDER BY bucket_key")
      .all<{ bucket_key: string; request_count: number }>();
    const buckets = intent === "pitch_research_gap" ? [`pitch_gap_daily:${subject}`, `sub:${subject}`] : [`sub:${subject}`];
    expect(usage.results).toEqual(buckets.map((bucket_key) => ({ bucket_key, request_count: 0 })));
  });

  it("streams generated map skeleton immediately after GPT web search and incrementally patches verified Grok images on arrival", async () => {
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-progressive.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const nasaImage = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~thumb.jpg";
    const nasaPage = "https://www.nasa.gov/mars/";
    const generatedMap = {
      title: "Mars Exploration",
      recommendedStructure: "mindmap",
      root: {
        title: "Mars Exploration",
        children: [
          { title: "Perseverance Rover", subtitle: "Sample caching on Jezero Crater" },
          { title: "Ingenuity Helicopter", subtitle: "First powered flight on Mars" },
        ],
      },
      summary: "Structured overview of Mars exploration.",
    };

    let resolveGrok!: (response: Response) => void;
    const grokDeferred = new Promise<Response>((resolve) => {
      resolveGrok = resolve;
    });
    let generationStarted = false;
    const realFetch = globalThis.fetch;

    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-progressive.test/v1/responses") {
        return grokDeferred;
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [
              { type: "web_search_call", status: "completed", action: { type: "search" } },
              {
                type: "message",
                content: [{
                  type: "output_text",
                  text: "Mars missions from NASA.",
                  annotations: [{ type: "url_citation", url: nasaPage, title: "Mars Exploration" }],
                }],
              },
            ],
          }));
        }
        // Main map generation runs BEFORE Grok resolves!
        generationStarted = true;
        return Promise.resolve(Response.json({ output_text: JSON.stringify(generatedMap) }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        // Semantic image-to-node matcher call on primary endpoint when PRO_ROUTER_MODEL is unset
        return Promise.resolve(Response.json({
          choices: [{ message: { content: JSON.stringify({ assignments: [{ path: "0-0", imageIndex: 0, alt: "Perseverance Rover" }] }) } }],
        }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const request = new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "NASA Mars Exploration", locale: "en", skipClarify: true }),
    });
    const response = await handleAi(request, env, subject, "/api/ai/stream");
    expect(response.status).toBe(200);

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const readerPromise = (async () => {
      for await (const { event, data } of readSseFrames(response.body!)) {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        events.push({ event, data: parsed });
        // Once the skeleton map_patch is emitted on the wire, release the slow Grok image search!
        if (event === "map_patch" && !((parsed.partial as { root?: { image?: unknown } })?.root?.image)) {
          resolveGrok(Response.json({
            status: "completed",
            output: [{
              type: "web_search_call",
              status: "completed",
              action: {
                type: "search",
                sources: [{ url: nasaPage, title: "Mars Exploration Rover Photo", image_url: nasaImage }],
              },
            }],
          }));
        }
      }
    })();

    await readerPromise;
    expect(generationStarted).toBe(true);

    const mapPatches = events.filter((e) => e.event === "map_patch");
    expect(mapPatches.length).toBeGreaterThanOrEqual(2);
    // First map_patch contains the skeleton without images yet
    const firstRoot = (mapPatches[0].data.partial as { root: { title: string; image?: unknown; children?: Array<{ title: string }> } }).root;
    expect(firstRoot.title).toBe("Mars Exploration");
    expect(firstRoot.image).toBeUndefined();
    expect(firstRoot.children).toHaveLength(2);

    // Final map_patch preserves all nodes and attaches the verified Grok image incrementally
    const lastRoot = (mapPatches.at(-1)!.data.partial as { root: { title: string; image?: { url?: string }; children?: Array<{ title: string; image?: { url?: string } }> } }).root;
    expect(lastRoot.title).toBe("Mars Exploration");
    expect(lastRoot.children?.map((c) => c.title)).toEqual(["Perseverance Rover", "Ingenuity Helicopter"]);
    const attachedUrls = [
      lastRoot.image?.url,
      ...(lastRoot.children ?? []).map((c) => c.image?.url),
    ].filter(Boolean);
    expect(attachedUrls).toContain(nasaImage);
    // The rover photo should land specifically on the "Perseverance Rover" leaf node, not root!
    expect(lastRoot.image).toBeUndefined();
    expect(lastRoot.children?.[0]?.image?.url).toBe(nasaImage);

    // Verify media-search step carries the verified imageUrl so client Stage 3 quality keeps it
    expect(events).toContainEqual({
      event: "step",
      data: expect.objectContaining({
        id: "media-search",
        phase: "search",
        status: "done",
        sources: expect.arrayContaining([expect.objectContaining({ imageUrl: nasaImage })]),
      }),
    });
    expect(events.at(-1)?.event).toBe("done");
  });

  it("matches cross-language images onto exact leaf nodes via semantic matcher and never forces images onto root/categories when matcher returns empty", async () => {
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-vangogh.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const starryUrl = "https://upload.wikimedia.org/wikipedia/commons/e/ea/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg";
    const sunflowersUrl = "https://upload.wikimedia.org/wikipedia/commons/4/46/Vincent_Willem_van_Gogh_127.jpg";
    const potatoesUrl = "https://upload.wikimedia.org/wikipedia/commons/b/b1/Van-willem-vincent-gogh-die-kartoffelesser-03850.jpg";
    const vanGoghMap = {
      title: "梵高经典作品导览",
      recommendedStructure: "mindmap",
      root: {
        title: "梵高经典作品导览",
        children: [
          {
            title: "夜景与灯光",
            children: [
              { title: "《星月夜》", subtitle: "1889年6月 MoMA" },
            ],
          },
          {
            title: "人物与室内",
            children: [
              { title: "《吃土豆的人》", subtitle: "1885年 梵高博物馆" },
            ],
          },
          {
            title: "花卉与田野",
            children: [
              { title: "《向日葵》", subtitle: "1888年 伦敦国家美术馆" },
            ],
          },
          {
            title: "入门路线与对照看法",
            children: [
              { title: "三幅入门：手、黄、笔触" },
            ],
          },
        ],
      },
      summary: "梵高代表画作结构导览。",
    };

    const matcherCalls: Array<Record<string, unknown>> = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-vangogh.test/v1/responses") {
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(Response.json({
              status: "completed",
              output: [{
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [
                    { url: "https://en.wikipedia.org/wiki/The_Starry_Night", title: "The Starry Night", image_url: starryUrl },
                    { url: "https://en.wikipedia.org/wiki/Sunflowers_(Van_Gogh_series)", title: "Sunflowers", image_url: sunflowersUrl },
                    { url: "https://en.wikipedia.org/wiki/The_Potato_Eaters", title: "The Potato Eaters", image_url: potatoesUrl },
                  ],
                },
              }],
            }));
          }, 15);
        });
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }],
          }));
        }
        return Promise.resolve(Response.json({ output_text: JSON.stringify(vanGoghMap) }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
        matcherCalls.push(JSON.parse(body.messages[1].content) as Record<string, unknown>);
        return Promise.resolve(Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                assignments: [
                  { path: "0-0-0", imageIndex: 0, alt: "《星月夜》" },
                  { path: "0-2-0", imageIndex: 1, alt: "《向日葵》" },
                  { path: "0-1-0", imageIndex: 2, alt: "《吃土豆的人》" },
                ],
              }),
            },
          }],
        }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const events = await stream(env, {
      intent: "generate_map",
      prompt: "梳理梵高经典作品导览",
      locale: "zh",
      skipClarify: true,
    });

    expect(matcherCalls).toHaveLength(1);
    const matcherNodes = matcherCalls[0].nodes as Array<{ path: string; role: string }>;
    expect(matcherNodes.find((n) => n.path === "0")?.role).toBe("root");
    expect(matcherNodes.find((n) => n.path === "0-0")?.role).toBe("category");
    expect(matcherNodes.find((n) => n.path === "0-0-0")?.role).toBe("leaf");

    const mapPatches = events.filter((e) => e.event === "map_patch");
    const lastRoot = (mapPatches.at(-1)!.data.partial as {
      root: {
        image?: { url?: string };
        children: Array<{
          title: string;
          image?: { url?: string };
          children: Array<{ title: string; image?: { url?: string } }>;
        }>;
      };
    }).root;

    // Root and abstract category nodes stay clean; exact leaf nodes receive their exact paintings!
    expect(lastRoot.image).toBeUndefined();
    expect(lastRoot.children.every((branch) => branch.image === undefined)).toBe(true);
    expect(lastRoot.children[0].children[0].image?.url).toBe(starryUrl);
    expect(lastRoot.children[1].children[0].image?.url).toBe(potatoesUrl);
    expect(lastRoot.children[2].children[0].image?.url).toBe(sunflowersUrl);
    expect(lastRoot.children[3].children[0].image).toBeUndefined();
    expect(events.at(-1)?.event).toBe("done");
  });

  it("reserves shared-source images before using the primary matcher for candidates left by an empty router", async () => {
    const ngSunflowersPage = "https://www.nationalgallery.org.uk/paintings/vincent-van-gogh-sunflowers";
    const momaStarryPage = "https://www.moma.org/collection/works/79802";
    const sunflowersImg = "https://www.nationalgallery.org.uk/media/33443/n-3863-00-000084-hd.jpg";
    const starryImg = "https://www.moma.org/media/W1siZiIsIjQ2NzUxNyJdXQ.jpg";

    const env = {
      ...requiredEnv(),
      PRO_ROUTER_MODEL: "gemini-4-neon",
      PRO_ROUTER_BASE_URL: "https://router-empty.test/v1",
      PRO_ROUTER_API_KEY: "router-key",
      PRO_CRITIC_BASE_URL: "https://grok-fast.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };

    const vanGoghMap = {
      title: "梵高经典画作导览",
      recommendedStructure: "mindmap",
      root: {
        title: "梵高经典画作导览",
        children: [
          {
            title: "花卉与田野",
            children: [
              {
                title: "《向日葵》",
                subtitle: "伦敦国家美术馆 1888",
                citations: [
                  { id: "c1", sourceName: "The National Gallery", sourceKind: "search", url: ngSunflowersPage },
                ],
              },
            ],
          },
          {
            title: "夜景与星空",
            children: [
              {
                title: "《星月夜》",
                subtitle: "MoMA 1889",
                // No exact page citation: this remaining cross-language candidate needs the model.
              },
            ],
          },
        ],
      },
      summary: "梵高经典画作导览。",
    };

    let routerMatcherCalls = 0;
    let primaryMatcherCalls = 0;
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      // Grok finishes IMMEDIATELY (before primary GPT search completes), so images arrive via req.searchImages
      // instead of pendingMediaSearch!
      if (url === "https://grok-fast.test/v1/responses") {
        return Promise.resolve(Response.json({
          status: "completed",
          output: [{
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [
                { url: ngSunflowersPage, title: "Sunflowers", image_url: sunflowersImg },
                { url: momaStarryPage, title: "The Starry Night", image_url: starryImg },
              ],
            },
          }],
        }));
      }
      if (url === "https://router-empty.test/v1/chat/completions") {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
        if (body.messages[0]?.content.includes("Intent Router")) {
          return Promise.resolve(Response.json({
            choices: [{
              message: {
                content: JSON.stringify({
                  topic: "梵高经典画作导览",
                  goalSummary: "Van Gogh paintings guide",
                  goalArchetype: "knowledge_study",
                  recommendedStructure: "mindmap",
                  granularity: "standard",
                  groundingPolicy: "web_verify",
                  ambiguityScore: 0.1,
                }),
              },
            }],
          }));
        }
        routerMatcherCalls += 1;
        // Simulate dedicated router conservatively returning empty assignments
        return Promise.resolve(Response.json({
          choices: [{ message: { content: JSON.stringify({ assignments: [] }) } }],
        }));
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string; instructions?: string };
        if (body.tool_choice === "required") {
          // Delay primary search slightly so Grok finishes first and takes the pre-fetched searchImages path
          return new Promise<Response>((resolve) => {
            setTimeout(() => {
              resolve(Response.json({
                status: "completed",
                output: [
                  { type: "web_search_call", status: "completed", action: { type: "search" } },
                  {
                    type: "message",
                    content: [{
                      type: "output_text",
                      text: "National Gallery Sunflowers and MoMA Starry Night.",
                      annotations: [
                        { type: "url_citation", url: ngSunflowersPage, title: "Sunflowers | National Gallery" },
                        { type: "url_citation", url: momaStarryPage, title: "The Starry Night | MoMA" },
                      ],
                    }],
                  },
                ],
              }));
            }, 15);
          });
        }
        if (body.instructions?.includes("image-to-node matcher")) {
          primaryMatcherCalls += 1;
          // Sunflowers is already attached and excluded from this request. Remaining image 0 is Starry Night.
          return Promise.resolve(Response.json({
            output_text: JSON.stringify({
              assignments: [{ path: "0-1-0", imageIndex: "0", alt: "《星月夜》" }],
            }),
          }));
        }
        // Main map generation omits node.image even though req.searchImages was supplied
        return Promise.resolve(Response.json({ output_text: JSON.stringify(vanGoghMap) }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        // Primary gateway rejects /chat/completions with 405, forcing fallback to /responses
        return Promise.resolve(new Response("Method Not Allowed", { status: 405 }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const events = await stream(env, {
      intent: "generate_map",
      prompt: "梳理梵高经典画作导览",
      locale: "zh",
      skipClarify: true,
    });

    expect(routerMatcherCalls).toBe(1);
    expect(primaryMatcherCalls).toBe(1);
    const mapPatches = events.filter((e) => e.event === "map_patch");
    const lastRoot = (mapPatches.at(-1)!.data.partial as {
      root: {
        image?: { url?: string };
        children: Array<{
          title: string;
          image?: { url?: string };
          children: Array<{ title: string; image?: { url?: string } }>;
        }>;
      };
    }).root;

    // Both leaf artworks receive their verified museum images (Starry Night via primary semantic matcher,
    // Sunflowers via exact shared citation URL), while root & categories remain clean.
    expect(lastRoot.image).toBeUndefined();
    expect(lastRoot.children.every((branch) => branch.image === undefined)).toBe(true);
    expect(lastRoot.children[0].children[0].image?.url).toBe(sunflowersImg);
    expect(lastRoot.children[1].children[0].image?.url).toBe(starryImg);
    const enrichDone = events.find(
      (e) => e.event === "step" && e.data.id === "media-enrich" && e.data.status === "done",
    );
    expect(enrichDone?.data).toMatchObject({
      count: 2,
      detail: expect.stringContaining("语义匹配 1"),
    });
    expect(events.at(-1)?.event).toBe("done");
  });

  it("records clear diagnostic detail when semantic matcher fails and no deterministic matches exist", async () => {
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-nomatch.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const generatedMap = {
      title: "抽象方法论",
      recommendedStructure: "mindmap",
      root: {
        title: "抽象方法论",
        children: [{ title: "原则一", children: [{ title: "第一性原理" }] }],
      },
      summary: "抽象方法论。",
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-nomatch.test/v1/responses") {
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(Response.json({
              status: "completed",
              output: [{
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [{
                    url: "https://example.org/unrelated",
                    title: "Unrelated Landscape",
                    image_url: "https://images.example.org/landscape.jpg",
                  }],
                },
              }],
            }));
          }, 15);
        });
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string; instructions?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }],
          }));
        }
        if (body.instructions?.includes("image-to-node matcher")) {
          return Promise.resolve(new Response("Upstream error", { status: 500 }));
        }
        return Promise.resolve(Response.json({ output_text: JSON.stringify(generatedMap) }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        return Promise.resolve(new Response("Upstream error", { status: 500 }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const events = await stream(env, {
      intent: "generate_map",
      prompt: "抽象方法论",
      locale: "zh",
      skipClarify: true,
    });
    const enrichDone = events.find(
      (e) => e.event === "step" && e.data.id === "media-enrich" && e.data.status === "done",
    );
    expect(enrichDone?.data).toMatchObject({
      title: "找到 1 张图片 · 已配 0 张 · 待确认 1 张",
      detail: "语义匹配未返回有效结果，规则匹配也未命中",
    });
  });

  it("caches unavailable dedicated router for matcher calls and accepts large (>64 KiB) primary matcher responses", async () => {
    const starryUrl = "https://cdn.britannica.com/78/43678-050-F4DC8D93/Starry-Night-canvas-Vincent-van-Gogh-New-1889.jpg";
    const env = {
      ...requiredEnv(),
      PRO_ROUTER_MODEL: "gemini-4-neon",
      PRO_ROUTER_BASE_URL: "https://router-auth-fail.test/v1",
      PRO_ROUTER_API_KEY: "bad-key",
      PRO_CRITIC_BASE_URL: "https://grok-large-matcher.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const vanGoghMap = {
      title: "梵高代表作导读",
      recommendedStructure: "mindmap",
      root: {
        title: "梵高代表作导读",
        children: [{ title: "圣雷米时期", children: [{ title: "《星月夜》" }] }],
      },
      summary: "梵高代表作导读。",
    };

    let routerIntentAttempts = 0;
    let routerMatcherAttempts = 0;
    let primaryChatMatcherAttempts = 0;
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-large-matcher.test/v1/responses") {
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(Response.json({
              status: "completed",
              output: [{
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [{
                    url: "https://www.britannica.com/topic/The-Starry-Night",
                    title: "The Starry Night",
                    image_url: starryUrl,
                  }],
                },
              }],
            }));
          }, 10);
        });
      }
      if (url === "https://router-auth-fail.test/v1/chat/completions") {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
        if (body.messages[0]?.content.includes("Intent Router")) {
          routerIntentAttempts += 1;
          return Promise.resolve(new Response("Unauthorized", { status: 401 }));
        }
        routerMatcherAttempts += 1;
        return Promise.resolve(new Response("Unauthorized", { status: 401 }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        primaryChatMatcherAttempts += 1;
        // Simulate a large (>64 KiB) primary response envelope (e.g. verbose reasoning/metadata)
        // that previously failed readAiText(..., 64 * 1024).
        return Promise.resolve(Response.json({
          metadata: "x".repeat(72 * 1024),
          choices: [{
            message: {
              content: JSON.stringify({
                assignments: [{ path: "0-0-0", imageIndex: 0, alt: "《星月夜》" }],
              }),
            },
          }],
        }));
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }],
          }));
        }
        return Promise.resolve(Response.json({ output_text: JSON.stringify(vanGoghMap) }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    // First turn: intent router returns 401 -> cached as routerUnavailable + matcherUnavailable;
    // image matcher immediately skips the broken router and succeeds with a >64 KiB primary response.
    const events1 = await stream(env, {
      intent: "generate_map",
      prompt: "梵高作品",
      locale: "zh",
      skipClarify: true,
    });
    const lastRoot1 = (events1.filter((e) => e.event === "map_patch").at(-1)!.data.partial as {
      root: { children: Array<{ children: Array<{ image?: { url?: string } }> }> };
    }).root;
    expect(lastRoot1.children[0].children[0].image?.url).toBe(starryUrl);
    expect(routerIntentAttempts).toBe(1);
    expect(routerMatcherAttempts).toBe(0);
    expect(primaryChatMatcherAttempts).toBe(1);

    // Second turn: skips the cached failing router in BOTH Stage 1 routing and Stage 3.5 image matching
    const events2 = await stream(env, {
      intent: "generate_map",
      prompt: "梵高作品",
      locale: "zh",
      skipClarify: true,
    });
    const lastRoot2 = (events2.filter((e) => e.event === "map_patch").at(-1)!.data.partial as {
      root: { children: Array<{ children: Array<{ image?: { url?: string } }> }> };
    }).root;
    expect(lastRoot2.children[0].children[0].image?.url).toBe(starryUrl);
    expect(routerIntentAttempts).toBe(1);
    expect(routerMatcherAttempts).toBe(0);
    expect(primaryChatMatcherAttempts).toBe(2);
  });

  it("cleanly closes the media-enrich step without failing the turn when image matching hits overall timeout", async () => {
    const starryUrl = "https://cdn.britannica.com/78/43678-050-F4DC8D93/Starry-Night-canvas-Vincent-van-Gogh-New-1889.jpg";
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-timeout-enrich.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const vanGoghMap = {
      title: "梵高代表作导读",
      recommendedStructure: "mindmap",
      root: {
        title: "梵高代表作导读",
        children: [{ title: "圣雷米时期", children: [{ title: "《星月夜》" }] }],
      },
      summary: "梵高代表作导读。",
    };

    let markMatcherStarted!: () => void;
    const matcherStarted = new Promise<void>((resolve) => { markMatcherStarted = resolve; });
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-timeout-enrich.test/v1/responses") {
        return Promise.resolve(Response.json({
          status: "completed",
          output: [{
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [{
                url: "https://www.britannica.com/topic/The-Starry-Night",
                title: "The Starry Night",
                image_url: starryUrl,
              }],
            },
          }],
        }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        markMatcherStarted();
        // Simulate matcher call hanging until the overall generation deadline fires
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted")), { once: true });
        });
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }],
          }));
        }
        return Promise.resolve(Response.json({ output_text: JSON.stringify(vanGoghMap) }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    // Keep AbortSignal.timeout's matcher timeout from firing before the overall totalMs deadline
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
    try {
      const streamPromise = stream(env, {
        intent: "generate_map",
        prompt: "梵高作品",
        locale: "zh",
        skipClarify: true,
      });
      await matcherStarted;
      await vi.advanceTimersByTimeAsync(AI_STREAM_LIMITS.totalMs + 100);
      vi.useRealTimers();
      const events = await streamPromise;
      const enrichDone = events.find(
        (e) => e.event === "step" && e.data.id === "media-enrich" && e.data.status === "done",
      );
      expect(enrichDone?.data).toMatchObject({
        title: "找到 1 张图片 · 已配 0 张 · 待确认 1 张",
        detail: "配图超时；已保留 0 张证据匹配图片",
      });
      expect(events.some((e) => e.event === "error")).toBe(false);
      expect(events.at(-1)?.event).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("completes map generation cleanly even when background Grok image search fails in progressive mode", async () => {
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-failing.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const generatedMap = {
      title: "Mars Exploration",
      recommendedStructure: "mindmap",
      root: { title: "Mars Exploration", children: [{ title: "Orbiters" }] },
      summary: "Done without images.",
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-failing.test/v1/responses") {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string };
        return Promise.resolve(body.tool_choice === "required"
          ? Response.json({ output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }] })
          : Response.json({ output_text: JSON.stringify(generatedMap) }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const events = await stream(env, { intent: "generate_map", prompt: "Mars Exploration", skipClarify: true });
    expect(events.some((e) => e.event === "map_patch")).toBe(true);
    expect(events.some((e) => e.event === "error")).toBe(false);
    expect(events.at(-1)?.event).toBe("done");
  });

  it("allows in-flight Grok image search to finish in chat turns and attaches matching image when user asks for images", async () => {
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-chat.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const nasaImage = "https://images-assets.nasa.gov/image/PIA99999/PIA99999~large.jpg";
    const nasaPage = "https://www.nasa.gov/mars/";
    const chatReply = {
      plan: { goal: "Add mars photo", steps: ["Find mars image"] },
      message: "已为你找到火星探测器的实拍图。",
      summary: "补充火星配图",
      ops: [],
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-chat.test/v1/responses") {
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(Response.json({
              status: "completed",
              output: [{
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [{ url: nasaPage, title: "Mars Photo", image_url: nasaImage }],
                },
              }],
            }));
          }, 20);
        });
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string; input?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }],
          }));
        }
        // If searchImages were already folded in before primary generation, emit setImage directly;
        // otherwise return ops:[] so late pendingMediaSearch resolution attaches via semantic matcher.
        if (body.input?.includes(nasaImage)) {
          return Promise.resolve(Response.json({
            output_text: JSON.stringify({
              ...chatReply,
              ops: [{ kind: "setImage", targetTopicId: "topic-mars", image: { url: nasaImage, sourceUrl: nasaPage, alt: "Mars Photo", pos: "top" } }],
            }),
          }));
        }
        return Promise.resolve(Response.json({ output_text: JSON.stringify(chatReply) }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        return Promise.resolve(Response.json({
          choices: [{ message: { content: JSON.stringify({ assignments: [{ path: "0", imageIndex: 0, alt: "火星实拍图" }] }) } }],
        }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const events = await stream(env, {
      intent: "chat",
      prompt: "给这个节点找几张火星配图",
      targetTopicId: "topic-mars",
    });

    expect(events).toContainEqual({
      event: "step",
      data: expect.objectContaining({
        id: "media-search",
        phase: "search",
        status: "done",
        images: expect.arrayContaining([expect.objectContaining({ imageUrl: nasaImage })]),
      }),
    });
    expect(events).toContainEqual({
      event: "commands",
      data: {
        ops: [
          expect.objectContaining({
            kind: "setImage",
            targetTopicId: "topic-mars",
            image: expect.objectContaining({ url: nasaImage }),
          }),
        ],
      },
    });
    expect(events.at(-1)?.event).toBe("done");
  });

  it("refuses to force-attach unrelated Grok images onto a Forbidden City chat turn when semantic matcher finds no match", async () => {
    const env = {
      ...requiredEnv(),
      PRO_CRITIC_BASE_URL: "https://grok-chat-unrelated.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
    };
    const fallingwaterImg = "https://upload.wikimedia.org/wikipedia/commons/e/e6/Fallingwater_-_Frank_Lloyd_Wright.jpg";
    const chatReply = {
      plan: { goal: "Check images for Forbidden City", steps: ["Inspect image candidates"] },
      message: "目前没有找到与北京故宫直接匹配的可用图片。",
      summary: "未找到匹配配图",
      ops: [],
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://grok-chat-unrelated.test/v1/responses") {
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(Response.json({
              status: "completed",
              output: [{
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [{
                    url: "https://en.wikipedia.org/wiki/Fallingwater",
                    title: "Fallingwater architecture",
                    image_url: fallingwaterImg,
                  }],
                },
              }],
            }));
          }, 20);
        });
      }
      if (url === endpoint) {
        const body = JSON.parse(String(init?.body)) as { tool_choice?: string };
        if (body.tool_choice === "required") {
          return Promise.resolve(Response.json({
            status: "completed",
            output: [{ type: "web_search_call", status: "completed", action: { type: "search" } }],
          }));
        }
        return Promise.resolve(Response.json({ output_text: JSON.stringify(chatReply) }));
      }
      if (url === "https://required-search.test/v1/chat/completions") {
        return Promise.resolve(Response.json({
          choices: [{ message: { content: JSON.stringify({ assignments: [] }) } }],
        }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected upstream: ${url}`);
      return realFetch(input, init);
    });

    const events = await stream(env, {
      intent: "chat",
      prompt: "添加三张图片",
      targetTopicId: "root",
      locale: "zh",
      context: {
        outline: {
          id: "root",
          title: "北京故宫：从紫禁城到博物院",
          children: [
            { id: "n-1", title: "太和殿与中轴线" },
            { id: "n-2", title: "钟表馆与珍宝馆" },
          ],
        },
      },
    });

    expect(events.filter((e) => e.event === "commands")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { appliedCount: 0 } });
  });
});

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
      if (String(input).startsWith("https://model.test/")) return model(init?.signal ?? undefined);
      return realFetch(input, init);
    });
    const env = {
      ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "test-only-refund-session-secret",
      PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "fixture-model-key",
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
    if (String(input).startsWith("https://model.test/")) {
      return Promise.resolve(Response.json({ output_text: valid ? answer : "invalid model output" }));
    }
    return realFetch(input, init);
  });
  const writeDataPoint = vi.fn(() => { throw new Error("private metrics failure"); });
  const env = {
    ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "fixture-only",
    PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "fixture-model-key",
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
    if (String(input).startsWith("https://model.test/")) {
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    }
    return realFetch(input, init);
  });
  const env = {
    ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "fixture-only",
    PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "fixture-model-key",
  } as unknown as Env;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const response = await handleAi(new Request(`${origin}/api/ai/stream`, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "Map", locale: "en", skipClarify: true }),
  }), env, "preview-budget-user", "/api/ai/stream", { waitUntil: (promise) => { jobs.push(promise); } });
  const output = response.text();
  const encoder = new TextEncoder();
  let modelBytes = 0;
  for (let index = 0; index < 80 && cancel.mock.calls.length === 0; index++) {
    const delta = (index === 0 ? '{"root":{"title":"Map","note":"' : "") + "x".repeat(40 * 1024);
    modelBytes += encoder.encode(delta).byteLength;
    controller.enqueue(encoder.encode(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`));
    await vi.advanceTimersByTimeAsync(460);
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
