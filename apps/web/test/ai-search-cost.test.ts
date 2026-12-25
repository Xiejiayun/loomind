import { applyMigrations } from "./fixtures/migrations.js";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { CHAT_MEDIA_REQUEST_GRACE_MS, handleAi, resolveWebSearchDecision } from "../worker/ai.js";
import { handleAiChat } from "../worker/ai-chat.js";
import * as knowledge from "../worker/knowledge.js";
import * as webSearch from "../worker/ai-search.js";
import * as provider from "../worker/ai-providers.js";
import { buildDeterministicIntentSpec, routeChatIntent, routeGenerateMapIntent } from "../worker/ai-intent-router.js";
import {
  applyProgressiveMediaEnrichment,
  clearProviderCapabilityCache,
  matchHighConfidenceImagesDeterministically,
  pruneOutlineToCharBudget,
  pruneStructuredJsonToBudget,
  type GroundedAiRequest,
  type MapImageCandidateNode,
} from "../worker/ai-providers.js";
import {
  clearSearchCache,
  isLowQualityImageUrl,
  normalizeSearchCacheQuery,
  normalizeSearchSources,
  searchMediaWithGrok,
  searchWithProGateway,
} from "../worker/ai-search.js";
import { utf8ByteLength } from "../worker/sse.js";
import { RequestMetrics } from "../worker/metrics.js";
import { captureMetrics } from "./fixtures/metrics.js";

const origin = "https://cost-opt.test";
let platform: PlatformProxy<Env>;

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  await applyMigrations(platform.env.DB);
});

afterAll(async () => {
  await platform?.dispose();
});

beforeEach(async () => {
  clearProviderCapabilityCache();
  clearSearchCache();
  await platform.env.DB.prepare("DELETE FROM ai_usage_daily").run().catch(() => {});
  await platform.env.DB.prepare("DELETE FROM mindmap_ai_messages").run().catch(() => {});
  await platform.env.DB.prepare("DELETE FROM mindmaps").run().catch(() => {});
});

afterEach(() => {
  clearSearchCache();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("intent-aware web search, media gating, and cost optimization", () => {
  it("skips public web search on pure structural/editorial intents and explicit off/sources_only while keeping factual intents grounded", () => {
    const baseReq = { tier: "pro" as const, prompt: "", targetTopicId: "t1", locale: "en" as const };

    // Structural & editorial intents skip web search and media search by default
    for (const intent of ["restyle", "summarize", "cluster", "tasks", "elaborateNote"] as const) {
      const decision = resolveWebSearchDecision(
        { ...baseReq, intent, prompt: "Organize these notes into clean bullets" },
        { webSearchRequired: true },
      );
      expect(decision.shouldSearch).toBe(false);
      expect(decision.includeMediaSearch).toBe(false);
    }

    // `elaborateNote` with explicit factual web cue opts back into web search (text-only, no wasted Grok media)
    const factualNote = resolveWebSearchDecision(
      { ...baseReq, intent: "elaborateNote", prompt: "Add latest 2026 Cloudflare D1 pricing and official limits" },
      { webSearchRequired: true },
    );
    expect(factualNote.shouldSearch).toBe(true);
    expect(factualNote.includeMediaSearch).toBe(false);

    // Pure `map_edit` chat skips web & media search
    const pureEdit = resolveWebSearchDecision(
      { ...baseReq, intent: "chat", prompt: "Balance left and right branches" },
      { webSearchRequired: true, chatRouted: { chatMode: "map_edit", needsMediaSearch: false } },
    );
    expect(pureEdit.shouldSearch).toBe(false);
    expect(pureEdit.includeMediaSearch).toBe(false);

    // Factual `generate_map` runs web + media search; `critique` runs web + X search; `pitch_research_gap` runs web only
    const genMap = resolveWebSearchDecision(
      { ...baseReq, intent: "generate_map", prompt: "NASA Artemis mission" },
      { webSearchRequired: true },
    );
    expect(genMap).toMatchObject({ shouldSearch: true, includeMediaSearch: true, includeXSearch: false });

    const critique = resolveWebSearchDecision(
      { ...baseReq, intent: "critique", prompt: "Audit architecture risks" },
      { webSearchRequired: true },
    );
    expect(critique).toMatchObject({ shouldSearch: true, includeMediaSearch: false, includeXSearch: true });

    const pitchGap = resolveWebSearchDecision(
      { ...baseReq, intent: "pitch_research_gap", prompt: "Find benchmark" },
      { webSearchRequired: true },
    );
    expect(pitchGap).toMatchObject({ shouldSearch: true, includeMediaSearch: false });

    // Non-web pitch skips search
    const pitchOutline = resolveWebSearchDecision(
      {
        ...baseReq,
        intent: "pitch_outline",
        pitchPayload: {
          stage: "outline",
          intent: { scenario: "executive_briefing", density: "balanced", groundingMode: "map_only" },
          signalDigest: "# MINDMAP SIGNAL DIGEST: Q3 Plan",
        },
      },
      { webSearchRequired: true },
    );
    expect(pitchOutline.shouldSearch).toBe(false);

    // Explicit `researchMode: "off"` skips search
    const explicitOff = resolveWebSearchDecision(
      { ...baseReq, intent: "generate_map", prompt: "NASA Mars Exploration", researchMode: "off" },
      { webSearchRequired: true, effectiveResearchMode: "off" },
    );
    expect(explicitOff.shouldSearch).toBe(false);
  });

  it("caches normalized web and media search results in-isolate at $0 cost and bypasses cache in deep mode", async () => {
    const webEnv = {
      PRO_LLM_BASE_URL: "https://cache-gpt.test/v1",
      PRO_LLM_API_KEY: "gpt-key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
      PRO_CRITIC_BASE_URL: "https://cache-grok.test/v1",
      PRO_CRITIC_API_KEY: "grok-key",
      PRO_CRITIC_MODEL: "grok-4.7",
      PRO_IMAGE_SEARCH_REQUIRED: "true",
    } as Env;

    let gptCalls = 0;
    let grokCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url === "https://cache-gpt.test/v1/responses") {
        gptCalls += 1;
        return Response.json({
          status: "completed",
          output: [
            { type: "web_search_call", status: "completed", action: { type: "search" } },
            {
              type: "message",
              content: [{
                type: "output_text",
                text: "- Cloudflare D1 supports read replication.\n- Free tier includes 5M rows read/day.",
                annotations: [{ type: "url_citation", url: "https://developers.cloudflare.com/d1/", title: "Cloudflare D1 Docs" }],
              }],
            },
          ],
        });
      }
      if (url === "https://cache-grok.test/v1/responses") {
        grokCalls += 1;
        return Response.json({
          status: "completed",
          output: [{
            type: "web_search_call",
            status: "completed",
            action: {
              type: "search",
              sources: [{
                url: "https://developers.cloudflare.com/d1/",
                title: "Cloudflare D1 Architecture",
                image_url: "https://images.example.org/d1-architecture.png",
              }],
            },
          }],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }));

    expect(normalizeSearchCacheQuery("  Cloudflare D1!!  ")).toBe("cloudflare d1");
    expect(normalizeSearchCacheQuery("请帮我画一张关于 Cloudflare D1 的思维导图")).toBe("cloudflare d1");

    const signal = new AbortController().signal;
    const req1 = { tier: "pro" as const, intent: "generate_map" as const, prompt: "Cloudflare D1!", targetTopicId: "root", locale: "en" as const };
    const req2 = { tier: "pro" as const, intent: "generate_map" as const, prompt: "  cloudflare d1? ", targetTopicId: "root", locale: "en" as const };

    const first = await searchWithProGateway(webEnv, req1, vi.fn(), signal);
    expect(first.webCacheHit).toBe(false);
    expect(first.mediaCacheHit).toBe(false);
    expect(gptCalls).toBe(1);
    expect(grokCalls).toBe(1);

    // Normalized equivalent query hits both web & media cache with 0 upstream API calls
    const second = await searchWithProGateway(webEnv, req2, vi.fn(), signal);
    expect(second.webCacheHit).toBe(true);
    expect(second.mediaCacheHit).toBe(true);
    expect(second.sources).toHaveLength(first.sources.length);
    expect(second.images).toHaveLength(1);
    expect(gptCalls).toBe(1);
    expect(grokCalls).toBe(1);

    // Deep research bypasses cache to ensure fresh multi-angle results
    const deepRes = await searchWithProGateway(webEnv, req1, vi.fn(), signal, { researchMode: "deep" });
    expect(deepRes.webCacheHit).toBe(false);
    expect(gptCalls).toBeGreaterThan(1);

    // Direct searchMediaWithGrok cache hit check
    const mediaHit = await searchMediaWithGrok(
      webEnv,
      { query: "Cloudflare D1", promptDomains: [], entityTokens: ["cloudflare", "d1"], officialIntent: false },
      signal,
    );
    expect(mediaHit.cacheHit).toBe(true);
  });

  it("skips unnecessary PRO_ROUTER_MODEL calls on deterministic Tier B/C and unambiguous pure chat edits", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const routerEnv = {
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_ROUTER_MODEL: "gemini-4-neon",
      PRO_ROUTER_BASE_URL: "https://router.test/v1",
      PRO_ROUTER_API_KEY: "router-key",
    } as unknown as Env;

    const signal = new AbortController().signal;
    // Tier B ultra-vague prompt exits before calling external router model
    const tierB = await routeGenerateMapIntent(routerEnv, {
      tier: "pro", intent: "generate_map", prompt: "growth", targetTopicId: "root", locale: "en",
    }, signal);
    expect(tierB.routeTier).toBe("B");
    expect(tierB.routerUsedModel).toBe(false);

    // Tier C outline review exits before calling external router model
    const tierC = await routeGenerateMapIntent(routerEnv, {
      tier: "pro", intent: "generate_map", prompt: "Plan launch", targetTopicId: "root", locale: "en",
      userIntentHints: { preferOutlineReview: true },
    }, signal);
    expect(tierC.routeTier).toBe("C");
    expect(tierC.routerUsedModel).toBe(false);

    // Pure structural chat edit skips external router model
    const pureEdit = await routeChatIntent(routerEnv, {
      tier: "pro", intent: "chat", prompt: "把左右分支平衡一下", targetTopicId: "root", locale: "zh",
    }, signal);
    expect(pureEdit.chatMode).toBe("map_edit");
    expect(pureEdit.routerUsedModel).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("resolves high-confidence leaf images in <1ms deterministically without invoking the LLM matcher, and bounds slow media tail waits", async () => {
    const candidates: MapImageCandidateNode[] = [
      { path: "0", depth: 0, title: "NASA Mars Exploration", isLeaf: false, node: {} },
      { path: "0-0", depth: 1, title: "Perseverance Rover", isLeaf: true, node: {} },
      { path: "0-1", depth: 1, title: "Ingenuity Helicopter", isLeaf: true, node: {} },
    ];
    const images = [
      { imageUrl: "https://images-assets.nasa.gov/image/perseverance.jpg", title: "NASA Perseverance Rover on Mars", domain: "images-assets.nasa.gov" },
      { imageUrl: "https://images-assets.nasa.gov/image/ingenuity.jpg", title: "Ingenuity Mars Helicopter Flight", domain: "images-assets.nasa.gov" },
    ];

    const directMatches = matchHighConfidenceImagesDeterministically(candidates, images);
    expect(directMatches.get("0-0")?.imageUrl).toBe(images[0].imageUrl);
    expect(directMatches.get("0-1")?.imageUrl).toBe(images[1].imageUrl);

    // End-to-end inside applyProgressiveMediaEnrichment: ZERO LLM matcher fetch calls!
    const llmFetch = vi.fn();
    vi.stubGlobal("fetch", llmFetch);
    const map = {
      title: "NASA Mars Exploration",
      root: {
        title: "NASA Mars Exploration",
        children: [
          { title: "Perseverance Rover", subtitle: "Sample caching" },
          { title: "Ingenuity Helicopter", subtitle: "First Mars flight" },
        ],
      },
    };
    const req: GroundedAiRequest = {
      tier: "pro", intent: "generate_map", prompt: "NASA Mars Exploration", targetTopicId: "root", locale: "en",
      searchResults: [], searchImages: images,
    };
    const env = {
      PRO_LLM_BASE_URL: "https://matcher.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
    } as Env;
    const stages: Array<Record<string, unknown>> = [];
    const res = await applyProgressiveMediaEnrichment(env, req, map, vi.fn(), new AbortController().signal, undefined, (s) => stages.push({ ...s }));
    expect(res.attachedCount).toBe(2);
    expect(res.usedSemanticMatcher).toBe(false);
    expect(llmFetch).not.toHaveBeenCalled();
    expect(stages[0]).toMatchObject({ imageMatcherLlmUsed: false, imageMatcherSkipped: true, imageDeterministicMatched: 2 });

    // Bounded tail wait: hanging pendingMediaSearch times out cleanly after grace window instead of freezing 180s
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("Timeout", "TimeoutError")), ms);
      return c.signal;
    });
    const cancelSpy = vi.fn();
    const slowReq: GroundedAiRequest = {
      ...req,
      searchImages: [images[0]],
      pendingMediaSearch: new Promise(() => { /* Hung Grok response */ }),
      cancelPendingMediaSearch: cancelSpy,
    };
    const slowPromise = applyProgressiveMediaEnrichment(env, slowReq, structuredClone(map), vi.fn(), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_000);
    const slowRes = await slowPromise;
    expect(slowRes.attachedCount).toBe(1);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps aspect-ratio labels in image paths without ignoring explicit low resolutions", () => {
    for (const ratio of ["4x3", "3x4", "16x9", "9x16", "3x2", "2x3", "4x5", "5x4"]) {
      expect(isLowQualityImageUrl(`https://cdn.example.com/Monet_cathedrals_${ratio}.jpg`), ratio).toBe(false);
    }
    for (const path of ["img-1x1.gif", "photo_4x3.jpg?w=4&h=3", "4x3/thumb-64x64.jpg", "photo-16x9-1200x150.jpg"]) {
      expect(isLowQualityImageUrl(`https://cdn.example.com/${path}`), path).toBe(true);
    }
  });

  it("filters low-res/extreme-aspect banners and downranks SEO farms while ranking authoritative docs higher", () => {
    expect(isLowQualityImageUrl("https://cdn.example.com/banners/promo.jpg")).toBe(true);
    expect(isLowQualityImageUrl("https://pixel.example.com/hit.png")).toBe(true);
    expect(isLowQualityImageUrl("https://cdn.example.com/photo.jpg?w=1200&h=80")).toBe(true);
    expect(isLowQualityImageUrl("https://cdn.example.com/thumb-64x64.png")).toBe(true);
    expect(isLowQualityImageUrl("https://cdn.example.com/photo-1200x800.jpg")).toBe(false);

    const ranked = normalizeSearchSources(
      [
        { title: "Monet pinboard", url: "https://www.pinterest.com/pin/12345", score: 0.90 },
        { title: "Claude Monet Water Lilies", url: "https://www.moma.org/collection/works/79802", score: 0.78 },
      ],
      { entityTokens: ["monet"] },
    );
    expect(ranked[0].domain).toBe("moma.org");
    expect(ranked[0].sourceType).toBe("docs");
  });

  it("structurally prunes oversized outline and intent JSON without ever producing malformed half-JSON", () => {
    const hugeOutline = {
      id: "root",
      title: "Massive Mind Map",
      children: Array.from({ length: 30 }, (_, i) => ({
        id: `b-${i}`,
        title: `Branch ${i} — Detailed Architecture Workstream`,
        note: "Long engineering note with constraints and trade-offs. ".repeat(12),
        children: Array.from({ length: 8 }, (_, j) => ({
          id: `b-${i}-${j}`,
          title: `Subtopic ${i}.${j}`,
          note: "Subtopic detail. ".repeat(8),
        })),
      })),
    };
    const { json, truncated } = pruneOutlineToCharBudget(hugeOutline, 8_000);
    expect(truncated).toBe(true);
    expect(json.length).toBeLessThanOrEqual(8_000);
    const parsed = JSON.parse(json) as { id: string; title: string; truncated: boolean; children?: unknown[] };
    expect(parsed.id).toBe("root");
    expect(parsed.truncated).toBe(true);
    expect(Array.isArray(parsed.children)).toBe(true);

    const hugeApproved = {
      title: "Launch Plan",
      structure: "timeline",
      granularity: "deep_actionable",
      branches: Array.from({ length: 40 }, (_, i) => ({
        id: `br-${i}`,
        title: `Phase ${i} ${"details ".repeat(20)}`,
        subtopics: Array.from({ length: 10 }, (_, j) => `Item ${i}.${j} ${"spec ".repeat(10)}`),
      })),
    };
    const prunedApproved = pruneStructuredJsonToBudget(hugeApproved, 2_000);
    expect(prunedApproved.length).toBeLessThanOrEqual(2_000);
    expect(() => JSON.parse(prunedApproved)).not.toThrow();
  });

  it("gracefully trims >64 KiB AI chat messages in ai-chat.ts while preserving core content and citations instead of dropping to null", async () => {
    const mapId = "11111111-1111-4111-8111-111111111111";
    const subject = "chat-trim-user";
    await platform.env.DB.prepare(
      "INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, ?, 1, '{}')",
    ).bind(mapId, subject, "Trim Test").run();

    const env = { ...platform.env, AUTH_ORIGIN: origin } as unknown as Env;
    const hugeMessage = {
      id: "msg-huge-1",
      role: "assistant",
      content: "Core factual answer with citations preserved. " + "详情补充。".repeat(300),
      status: "done",
      steps: [
        {
          id: "web-search",
          phase: "search",
          title: "Found 20 sources",
          status: "done",
          researchBrief: "B".repeat(2_000),
          sources: Array.from({ length: 20 }, (_, i) => ({
            title: `Authoritative Source ${i} — ${"详细标题".repeat(10)}`,
            url: `https://docs.example.org/section/${i}`,
            domain: "docs.example.org",
            sourceType: "docs",
            description: "详细摘要内容。".repeat(60),
          })),
          images: Array.from({ length: 24 }, (_, i) => ({
            imageUrl: `https://images.example.org/photo-${i}.jpg?token=${"a".repeat(250)}`,
            sourceUrl: `https://docs.example.org/section/${i % 20}`,
            title: `Gallery Photo ${i} ${"描述".repeat(20)}`,
            domain: "images.example.org",
          })),
        },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `branch-t${i}`,
          phase: "execute",
          title: `Built branch ${i} ${"说明".repeat(30)}`,
          detail: "详细节点写入日志".repeat(30),
          status: "done",
        })),
      ],
      requestSourcePassages: Array.from({ length: 24 }, (_, i) => ({
        id: `src-${i}`,
        sourceName: `Report-${i}.pdf`,
        sourceKind: "pdf",
        locator: `p.${i + 1}`,
        quote: "参考段落引用内容。".repeat(80),
      })),
    };

    const rawBytes = utf8ByteLength(JSON.stringify(hugeMessage));
    expect(rawBytes).toBeGreaterThan(64 * 1024);

    const postReq = new Request(`${origin}/api/mindmaps/${mapId}/ai-chat`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "X-Loomind-Owner": subject },
      body: JSON.stringify({ messages: [hugeMessage] }),
    });
    const postRes = await handleAiChat(postReq, env, subject, mapId);
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ saved: 1 });

    const getRes = await handleAiChat(
      new Request(`${origin}/api/mindmaps/${mapId}/ai-chat`, { headers: { "X-Loomind-Owner": subject } }),
      env,
      subject,
      mapId,
    );
    const body = (await getRes.json()) as { messages: Array<{ id: string; content: string; steps?: Array<{ sources?: Array<{ url: string }> }> }> };
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].id).toBe("msg-huge-1");
    expect(body.messages[0].content).toContain("Core factual answer with citations preserved.");
    expect(body.messages[0].steps?.some((st) => st.sources?.some((s) => s.url === "https://docs.example.org/section/0"))).toBe(true);
  });

  it("matches TextEncoder byte length exactly for ASCII, CJK, and emoji surrogate pairs", () => {
    const encoder = new TextEncoder();
    for (const sample of ["", "hello world", "中文测试数据", "🚀🔥🌍 emoji + 中文 + ABC", "\uD800lone\uDFFF"]) {
      expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength);
    }
  });

  it("records zero-PII per-stage timings and cost-driver masks on ai_generation metrics", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const captured = captureMetrics();
    const metrics = new RequestMetrics(new Request("https://loomind.test/api/ai/stream", { method: "POST" }), captured.dataset);
    const gen = metrics.startAi("pro", "pro");
    gen.intent({ intent: "generate_map", intentArchetype: "knowledge_study", routeTier: "A", groundingUsed: "web_search" });
    gen.stage({
      routerMs: 12,
      searchMs: 4,
      imageSearchMs: 3,
      webCacheHit: true,
      mediaCacheHit: true,
      routerModelUsed: false,
      webSearchUsed: true,
      mediaSearchUsed: true,
      imageMatcherLlmUsed: false,
      imageMatcherSkipped: true,
    });
    gen.finish("completed", 1024);

    expect(captured.points).toHaveLength(1);
    const doubles = captured.points[0].doubles!;
    // doubles[0..6] unchanged, doubles[7..11] = [routerMs, searchMs, imageSearchMs, cacheHitMask, costDriverMask]
    expect(doubles.slice(7)).toEqual([12, 4, 3, 3, 22, -1, -1]);
    expect(captured.points[0].blobs?.slice(8)).toEqual(["knowledge_study", "A", "web_search", "generate_map", "stages_v2"]);
  });

  async function runTimedDeepDive() {
    const request = new Request(`${origin}/api/ai/stream`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "deepDive", prompt: "Explain the roadmap", targetTopicId: "root", locale: "en",
        context: { sheetId: "s1", activeTopicId: "root", outline: { id: "root", title: "Roadmap", children: [] } } }),
    });
    const captured = captureMetrics();
    const metrics = new RequestMetrics(request, captured.dataset);
    const response = await handleAi(request, {
      ...platform.env, AUTH_ORIGIN: origin, PRO_WEB_SEARCH_REQUIRED: "true", PRO_LLM_BASE_URL: "https://stages.test/v1", PRO_LLM_API_KEY: "fixture",
    } as Env, "timing-user", "/api/ai/stream", undefined, metrics);
    return { response, captured };
  }

  it("times fast web search independently of a slower parallel knowledge lookup", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(Math, "random").mockReturnValue(0);
    const lookup = vi.spyOn(knowledge, "queryKnowledgeForSubject").mockImplementation(() => new Promise((resolve) => {
      setImmediate(() => { now = 300; resolve([]); });
    }));
    const search = vi.spyOn(webSearch, "searchWithProGateway").mockImplementation(async () => {
      now = 12;
      return { sources: [], images: [], usedWebSearch: true, webCacheHit: true, degraded: false };
    });
    vi.spyOn(provider, "runProOpenAiStream").mockImplementation(async (_env, _req, emit, _signal, onText) => {
      now = 307;
      onText?.("ok", 2);
      now = 320;
      emit("done", { summary: "ok", appliedCount: 0 });
    });
    const { response, captured } = await runTimedDeepDive();
    expect(await response.text()).toContain("event: done");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(captured.records()).toMatchObject([{ outcome: "completed", duration_ms: 320, first_text_ms: 307, app_sample_interval: 10 }]);
    expect(captured.points[0].doubles?.[8]).toBe(12);
    expect(captured.points[0].doubles?.slice(7)).toEqual([-1, 12, -1, 1, 2, 300, 20]);
    expect(captured.points[0].blobs?.slice(11)).toEqual(["deepDive", "stages_v2"]);
  });

  it.each(["timeout", "cancel", "search-error"])("stops waiting for optional knowledge on %s", async (scenario) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    vi.spyOn(knowledge, "queryKnowledgeForSubject").mockImplementation(() => {
      return new Promise(() => {});
    });
    vi.spyOn(webSearch, "searchWithProGateway").mockImplementation(async () => {
      now = 17;
      if (scenario === "search-error") throw new Error("search failed");
      return { sources: [], images: [], usedWebSearch: true, degraded: false };
    });
    const generate = vi.spyOn(provider, "runProOpenAiStream").mockImplementation(async (_env, _req, emit) => {
      now += 5;
      emit("done", { summary: "ok", appliedCount: 0 });
    });
    const { response, captured } = await runTimedDeepDive();
    if (scenario === "cancel") {
      now = 44;
      await response.body!.cancel();
    } else {
      if (scenario === "timeout") {
        await vi.advanceTimersByTimeAsync(349);
        expect(generate).not.toHaveBeenCalled();
        now = 350;
        await vi.advanceTimersByTimeAsync(1);
      }
      const events = (await response.text()).match(/event: (?:done|error)/g);
      expect(events).toEqual([scenario === "timeout" ? "event: done" : "event: error"]);
    }
    expect(generate).toHaveBeenCalledTimes(scenario === "timeout" ? 1 : 0);
    expect(captured.records()).toMatchObject([{
      outcome: scenario === "timeout" ? "completed" : scenario === "cancel" ? "cancelled" : "upstream_error",
      app_sample_interval: scenario === "timeout" ? 10 : 1,
    }]);
    expect(captured.points[0].doubles?.[8]).toBe(17);
    expect(captured.points[0].doubles?.slice(12)).toEqual(scenario === "timeout" ? [350, 5] : [now, -1]);
    const budget = timeouts.mock.calls.findIndex(([, milliseconds]) => milliseconds === 350);
    expect(budget).toBeGreaterThanOrEqual(0);
    expect(cleared).toHaveBeenCalledWith(timeouts.mock.results[budget].value);
    expect(timeouts.mock.calls.filter(([, milliseconds]) => milliseconds === 350)).toHaveLength(1);
    timeouts.mockRestore();
    cleared.mockRestore();
    vi.useRealTimers();
    const charged = await platform.env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'sub:timing-user'").first("request_count");
    expect(charged).toBe(scenario === "timeout" ? 1 : 0);
  });

  it("skips web search end-to-end through handleAi for structural restyle action with uniform access", async () => {
    const fetchedUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
      fetchedUrls.push(String(input));
      const body = JSON.parse(String(init?.body ?? "{}")) as { tool_choice?: string };
      expect(body.tool_choice).toBeUndefined();
      return Response.json({
        output_text: JSON.stringify({
          message: "Applied timeline layout.",
          summary: "Switched to timeline",
          ops: [{ kind: "setStyle", structure: "timeline" }],
        }),
      });
    }));

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      PRO_WEB_SEARCH_REQUIRED: "true",
      PRO_LLM_BASE_URL: "https://restyle.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_MEDIA_SEARCH_MODEL: "grok-4.7",
    } as unknown as Env;

    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "restyle",
          prompt: "Switch to a cleaner layout",
          targetTopicId: "root",
          locale: "en",
          context: { sheetId: "s1", activeTopicId: "root", outline: { id: "root", title: "Roadmap", children: [] } },
        }),
      }),
      env,
      "restyle-user",
      "/api/ai/stream",
    );
    const bodyText = await res.text();
    expect(res.status).toBe(200);
    expect(bodyText).toContain("event: done");
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toBe("https://restyle.test/v1/responses");
  });

  it("keeps static >1,024-token systemPrompt prefix byte-identical across distinct requests, skips search on map-local chat Q&A, and honors AI_FREE_DAILY_LIMIT", async () => {
    const baseSpecA = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "Rust async runtime internals",
      targetTopicId: "root",
      locale: "en",
    }).spec;
    const baseSpecB = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "京都五日赏枫行程",
      targetTopicId: "root",
      locale: "zh",
    }).spec;
    const sysA = provider.buildSystemPrompt({
      tier: "pro",
      intent: "generate_map",
      prompt: "Rust async runtime internals",
      targetTopicId: "root",
      locale: "en",
      intentSpec: {
        ...baseSpecA,
        goalArchetype: "system_breakdown",
        recommendedStructure: "logic",
        granularity: "deep_actionable",
        groundingPolicy: "web_verify",
        constraints: { ...baseSpecA.constraints, language: "English", mustInclude: ["Tokio"], exclude: ["async-std"] },
      },
      searchResults: [{ title: "Tokio", url: "https://tokio.rs", domain: "tokio.rs", sourceType: "official" }],
    });
    const sysB = provider.buildSystemPrompt({
      tier: "pro",
      intent: "generate_map",
      prompt: "京都五日赏枫行程",
      targetTopicId: "root",
      locale: "zh",
      intentSpec: {
        ...baseSpecB,
        goalArchetype: "execution_plan",
        recommendedStructure: "timeline",
        granularity: "executive",
        groundingPolicy: "none",
        constraints: { ...baseSpecB.constraints, language: "Chinese", targetBranchCount: 5 },
      },
      searchResults: [],
    });

    // At least the first 5,000 characters (~1,250+ tokens) of generate_map systemPrompt are byte-identical!
    expect(sysA.slice(0, 5_000)).toBe(sysB.slice(0, 5_000));

    // Co-creator static prefix (~3,600+ chars) is byte-identical across all node actions, and >4,600 chars (>1,150 tokens) across chat turns
    const coChatA = provider.buildSystemPrompt({
      tier: "pro",
      intent: "chat",
      prompt: "Summarize this branch",
      targetTopicId: "b1",
      locale: "en",
      chatMode: "qa",
    });
    const coChatB = provider.buildSystemPrompt({
      tier: "pro",
      intent: "chat",
      prompt: "帮我质疑这个方案的盲点",
      targetTopicId: "b2",
      locale: "zh",
      chatMode: "critique",
      searchResults: [{ title: "Doc", url: "https://example.com", domain: "example.com", sourceType: "docs" }],
    });
    const coExpand = provider.buildSystemPrompt({
      tier: "pro",
      intent: "expand",
      prompt: "Expand subtopics",
      targetTopicId: "b2",
      locale: "zh",
      searchResults: [{ title: "Doc", url: "https://example.com", domain: "example.com", sourceType: "docs" }],
    });
    expect(coChatA.slice(0, 4_600)).toBe(coChatB.slice(0, 4_600));
    expect(coChatA.slice(0, 3_600)).toBe(coExpand.slice(0, 3_600));

    // Map-local referential chat Q&A skips public web search unless factual cue or deep mode
    const localQa = resolveWebSearchDecision(
      {
        tier: "pro",
        intent: "chat",
        prompt: "What are the main risks in this map?",
        targetTopicId: "root",
        locale: "en",
        context: { sheetId: "s1", outline: { id: "root", title: "Launch", children: [] } },
      },
      { webSearchRequired: true, chatRouted: { chatMode: "qa", needsMediaSearch: false } },
    );
    expect(localQa.shouldSearch).toBe(false);

    // Optional AI_FREE_DAILY_LIMIT caps signed-in Free accounts without affecting Pro entitlements
    const freeEnv = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      AI_ALLOW_MOCK: "true",
      AI_PRO_DAILY_LIMIT: "50",
      AI_FREE_DAILY_LIMIT: "3",
    } as unknown as Env;
    const cfgRes = await handleAi(
      new Request(`${origin}/api/ai/config`),
      freeEnv,
      "free-tier-sub",
      "/api/ai/config",
    );
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toMatchObject({
      dailyLimit: 3,
      remainingToday: 3,
    });
  });

  it("awaits pendingMediaSearch before primary chat generation on media_request so GPT receives verified images", async () => {
    vi.spyOn(knowledge, "queryKnowledgeForSubject").mockResolvedValue([]);
    const palaceImg = "https://upload.wikimedia.org/wikipedia/commons/a/a7/Forbidden_City_Beijing_Shenwumen_Gate.jpg";
    const palacePage = "https://en.wikipedia.org/wiki/Forbidden_City";
    let resolvePendingMedia!: (outcome: webSearch.MediaSearchOutcome) => void;
    const pendingMedia = new Promise<webSearch.MediaSearchOutcome>((resolve) => {
      resolvePendingMedia = resolve;
    });
    const cancelSpy = vi.fn();
    vi.spyOn(webSearch, "searchWithProGateway").mockImplementation(async () => {
      setImmediate(() => {
        resolvePendingMedia({
          images: [{ imageUrl: palaceImg, sourceUrl: palacePage, title: "Forbidden City Beijing", domain: "upload.wikimedia.org" }],
          sources: [{ url: palacePage, title: "Forbidden City", domain: "en.wikipedia.org", sourceType: "docs", imageUrl: palaceImg }],
          usedImageSearch: true,
          usedXSearch: false,
          cacheHit: false,
          durationMs: 20,
        });
      });
      return {
        sources: [{ url: palacePage, title: "Forbidden City", domain: "en.wikipedia.org", sourceType: "docs" }],
        images: [],
        usedWebSearch: true,
        degraded: false,
        pendingMediaSearch: pendingMedia,
        cancelPendingMediaSearch: cancelSpy,
      };
    });

    let capturedReq: GroundedAiRequest | undefined;
    vi.spyOn(provider, "runProOpenAiStream").mockImplementation(async (_env, req, emit) => {
      capturedReq = req;
      emit("done", { summary: "已为故宫导图添加配图", appliedCount: 1 });
    });

    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "chat",
          prompt: "添加三张图片",
          targetTopicId: "root",
          locale: "zh",
          context: {
            sheetId: "s1",
            activeTopicId: "root",
            outline: {
              id: "root",
              title: "北京故宫：从紫禁城到博物院",
              children: [{ id: "b1", title: "建筑与中轴线" }],
            },
          },
        }),
      }),
      {
        ...platform.env,
        AUTH_ORIGIN: origin,
        PRO_WEB_SEARCH_REQUIRED: "true",
        PRO_LLM_BASE_URL: "https://media-grace.test/v1",
        PRO_LLM_API_KEY: "fixture",
        PRO_ROUTER_MODEL: undefined,
      } as Env,
      "media-grace-user",
      "/api/ai/stream",
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("event: done");
    expect(capturedReq?.chatMode).toBe("media_request");
    expect(capturedReq?.searchImages).toEqual([
      expect.objectContaining({ imageUrl: palaceImg, title: "Forbidden City Beijing" }),
    ]);
    // Already settled before primary generation -> pendingMediaSearch must NOT be passed again
    expect(capturedReq?.pendingMediaSearch).toBeUndefined();
  });

  it("bounds media_request pre-generation wait to CHAT_MEDIA_REQUEST_GRACE_MS and hands off unresolved pendingMediaSearch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(knowledge, "queryKnowledgeForSubject").mockResolvedValue([]);
    const pendingMedia = new Promise<webSearch.MediaSearchOutcome>(() => { /* Slow media search */ });
    const cancelSpy = vi.fn();
    vi.spyOn(webSearch, "searchWithProGateway").mockResolvedValue({
      sources: [],
      images: [],
      usedWebSearch: true,
      degraded: false,
      pendingMediaSearch: pendingMedia,
      cancelPendingMediaSearch: cancelSpy,
    });

    let capturedReq: GroundedAiRequest | undefined;
    const runSpy = vi.spyOn(provider, "runProOpenAiStream").mockImplementation(async (_env, req, emit) => {
      capturedReq = req;
      emit("done", { summary: "ok", appliedCount: 0 });
    });

    const response = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "chat",
          prompt: "添加三张图片",
          targetTopicId: "root",
          locale: "zh",
          context: {
            sheetId: "s1",
            activeTopicId: "root",
            outline: { id: "root", title: "北京故宫：从紫禁城到博物院", children: [] },
          },
        }),
      }),
      {
        ...platform.env,
        AUTH_ORIGIN: origin,
        PRO_WEB_SEARCH_REQUIRED: "true",
        PRO_LLM_BASE_URL: "https://media-grace-timeout.test/v1",
        PRO_LLM_API_KEY: "fixture",
        PRO_ROUTER_MODEL: undefined,
      } as Env,
      "media-grace-timeout-user",
      "/api/ai/stream",
    );

    const textPromise = response.text();
    await vi.advanceTimersByTimeAsync(CHAT_MEDIA_REQUEST_GRACE_MS - 1);
    expect(runSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await textPromise).toContain("event: done");
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(capturedReq?.pendingMediaSearch).toBe(pendingMedia);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });
});
