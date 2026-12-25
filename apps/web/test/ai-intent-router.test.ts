import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { handleAi } from "../worker/ai.js";
import {
  buildDeterministicChatRoute,
  buildDeterministicIntentSpec,
  routeChatIntent,
  routeGenerateMapIntent,
  shouldSkipChatRouterModel,
} from "../worker/ai-intent-router.js";
import {
  buildSystemPrompt,
  buildUserPrompt,
  clearProviderCapabilityCache,
  GENERATE_MAP_JSON_SCHEMA,
  runProOpenAiStream,
  type WorkerAiIntent,
  type WorkerAiRequest,
} from "../worker/ai-providers.js";
import { clearSearchCache } from "../worker/ai-search.js";
import { RequestMetrics } from "../worker/metrics.js";
import { captureMetrics } from "./fixtures/metrics.js";

const origin = "https://intent.test";
let platform: PlatformProxy<Env>;

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  const migration = await readFile(new URL("../migrations/0005_ai_usage.sql", import.meta.url), "utf8");
  for (const sql of migration.split(";").map((part) => part.trim()).filter(Boolean)) {
    await platform.env.DB.prepare(sql).run();
  }
});
afterAll(async () => { await platform?.dispose(); });
beforeEach(async () => { clearSearchCache(); await platform.env.DB.prepare("DELETE FROM ai_usage_daily").run(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Worker Wave 2: Stage 1 Intent Router, Tier A/B/C routing, Tavily decoupling, 6 node prompts & schema fallback", () => {
  it("routes ultra-short ambiguous prompts to Tier B clarify and refunds daily quota", async () => {
    const captured = captureMetrics();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const jobs: Promise<unknown>[] = [];
    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_ALLOW_MOCK: "true",
      AI_PRO_DAILY_LIMIT: "5",
    } as unknown as Env;

    const req = new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ tier: "pro", intent: "generate_map", prompt: "增长", locale: "zh" }),
    });
    const res = await handleAi(req, env, "clarify-user", "/api/ai/stream", { waitUntil: (p) => { jobs.push(p); } }, new RequestMetrics(req, captured.dataset));
    const text = await res.text();
    await Promise.all(jobs);

    expect(res.status).toBe(200);
    expect(text).toContain("event: clarify");
    expect(text).toContain('"quotaCharged":false');
    expect(text).toContain('"awaitingInput":"clarify"');
    expect(text).not.toContain("event: map_patch");

    // Verify daily quota was refunded cleanly (0 charged)
    const count = await env.DB.prepare("SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = 'sub:clarify-user'").first<number>("total");
    expect(count).toBe(0);

    // Zero-PII analytics captured routeTier=B without prompt text
    const rawMetrics = JSON.stringify(captured.points);
    expect(rawMetrics).not.toContain("增长");
    expect(captured.points[0].blobs).toEqual(expect.arrayContaining(["brainstorm_strategy", "B"]));
  });

  it("generates directly (Tier A) for clear short topical subjects like '北京历史' instead of blocking on a blank canvas", async () => {
    const routed = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "北京历史",
      targetTopicId: "root",
      locale: "zh",
    });
    expect(routed.routeTier).toBe("A");
    expect(routed.spec.recommendedStructure).toBe("timeline");
    expect(routed.clarifyingQuestions).toBeUndefined();

    const routedTourism = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "苏州古城一日游攻略",
      targetTopicId: "root",
      locale: "zh",
    });
    expect(routedTourism.routeTier).toBe("A");

    // Clarification answers work with both option IDs and human-readable display labels
    const clarifiedById = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "增长",
      targetTopicId: "root",
      locale: "zh",
      clarificationAnswers: { goal: "decision_compare", granularity: "deep_actionable" },
    });
    expect(clarifiedById.routeTier).toBe("A");
    expect(clarifiedById.spec.goalArchetype).toBe("decision_compare");
    expect(clarifiedById.spec.granularity).toBe("deep_actionable");

    const clarifiedByLabel = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "增长",
      targetTopicId: "root",
      locale: "zh",
      clarificationAnswers: { goal: "落地执行计划 / 路线图", granularity: "高管速览（精简 2–3 层）" },
    });
    expect(clarifiedByLabel.routeTier).toBe("A");
    expect(clarifiedByLabel.spec.goalArchetype).toBe("execution_plan");
    expect(clarifiedByLabel.spec.granularity).toBe("executive");
  });

  it("routes long source documents (>1500 chars) to Tier C outline_draft without charging quota, then generates when approvedOutline is provided", async () => {
    const jobs: Promise<unknown>[] = [];
    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_ALLOW_MOCK: "true",
      AI_PRO_DAILY_LIMIT: "5",
    } as unknown as Env;

    const longPassages = Array.from({ length: 6 }, (_, i) => ({
      id: `src-${i + 1}`,
      sourceName: "Architecture PRD.md",
      sourceKind: "text" as const,
      locator: `L${i * 10 + 1}-L${i * 10 + 10}`,
      quote: `Section ${i + 1}: ` + "Detailed engineering requirement and acceptance boundary. ".repeat(6),
    }));

    const res1 = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "generate_map",
          prompt: "根据 PRD 提炼技术方案",
          locale: "zh",
          sourcePassages: longPassages,
        }),
      }),
      env,
      "outline-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const text1 = await res1.text();
    await Promise.all(jobs);

    expect(text1).toContain("event: outline_draft");
    expect(text1).toContain('"awaitingInput":"outline_draft"');
    const afterDraft = await env.DB.prepare("SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = 'sub:outline-user'").first<number>("total");
    expect(afterDraft).toBe(0);

    // Now submit approvedOutline -> Tier A executes and charges 1 quota + emits intent_spec + pivot_suggestions
    const res2 = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "generate_map",
          prompt: "根据 PRD 提炼技术方案",
          locale: "zh",
          sourcePassages: longPassages,
          approvedOutline: {
            title: "技术方案总览",
            structure: "brace",
            granularity: "deep_actionable",
            branches: [
              { id: "b1", title: "数据模型与存储" },
              { id: "b2", title: "稳定性与灰度方案" },
            ],
          },
        }),
      }),
      env,
      "outline-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const text2 = await res2.text();
    await Promise.all(jobs);

    expect(text2).toContain("event: intent_spec");
    expect(text2).toContain("event: map_patch");
    expect(text2).toContain("event: pivot_suggestions");
    expect(text2).toContain("数据模型与存储");
    const afterConfirm = await env.DB.prepare("SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = 'sub:outline-user'").first<number>("total");
    expect(afterConfirm).toBe(1);
  });

  it("routes Stage 1 intent via dedicated PRO_ROUTER_BASE_URL / PRO_ROUTER_API_KEY (Gemini) and grounds with mandatory gateway search", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://gemini.test/v1/chat/completions") {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer gemini-key");
        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe("gemini-4-neon");
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                topic: "Cloudflare D1 vs Turso",
                goalSummary: "Compare D1 and Turso architecture",
                goalArchetype: "decision_compare",
                recommendedStructure: "treeTable",
                granularity: "standard",
                groundingPolicy: "web_verify",
                searchQuery: "Cloudflare D1 vs Turso pricing",
                ambiguityScore: 0.1,
              }),
            },
          }],
        });
      }
      if (url === "https://model.test/v1/responses") {
        const body = JSON.parse(String(init?.body));
        if (body.tool_choice === "required") {
          return Response.json({
            status: "completed",
            output: [
              { type: "web_search_call", status: "completed", action: { type: "search" } },
              {
                type: "message",
                content: [{
                  type: "output_text",
                  text: "Cloudflare D1 official docs",
                  annotations: [{ type: "url_citation", url: "https://developers.cloudflare.com/d1/", title: "Cloudflare D1" }],
                }],
              },
            ],
          });
        }
        return Response.json({
          output_text: JSON.stringify({
            title: "Cloudflare D1 vs Turso",
            root: { title: "Cloudflare D1 vs Turso", children: [{ title: "Pricing" }] },
            summary: "Done",
          }),
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://model.test/v1",
      PRO_LLM_API_KEY: "test-key",
      PRO_WEB_SEARCH_REQUIRED: "true",
      PRO_ROUTER_MODEL: "gemini-4-neon",
      PRO_ROUTER_BASE_URL: "https://gemini.test/v1",
      PRO_ROUTER_API_KEY: "gemini-key",
    } as unknown as Env;

    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "generate_map",
          prompt: "Compare Cloudflare D1 and Turso official pricing and latency limits",
          locale: "en",
        }),
      }),
      env,
      "grounding-user",
      "/api/ai/stream",
    );
    const stream = await res.text();
    expect(stream).toContain("event: done");
    expect(fetchMock.mock.calls.filter(([u]) => String(u) === "https://gemini.test/v1/chat/completions")).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([u]) => String(u) === "https://model.test/v1/responses")).toHaveLength(2);
  });

  it("includes distinct specialized prompt guidance for all 6 NodeAiActionKind actions and 9 goalArchetypes", () => {
    const nodeActions: WorkerAiIntent[] = ["expand", "tasks", "summarize", "cluster", "elaborateNote", "restyle", "critique"];
    const prompts = new Map<string, string>();
    for (const intent of nodeActions) {
      const sys = buildSystemPrompt({
        tier: "pro",
        intent,
        prompt: "",
        targetTopicId: "t1",
        locale: "en",
      });
      prompts.set(intent, sys);
    }
    expect(prompts.get("expand")).toContain("ACTION (expand)");
    expect(prompts.get("tasks")).toContain("ACTION (tasks)");
    expect(prompts.get("summarize")).toContain("ACTION (summarize)");
    expect(prompts.get("cluster")).toContain("ACTION (cluster)");
    expect(prompts.get("elaborateNote")).toContain("ACTION (elaborateNote)");
    expect(prompts.get("restyle")).toContain("ACTION (restyle)");
    expect(prompts.get("restyle")).toContain("Soft Illustration");
    expect(prompts.get("critique")).toContain("RED TEAM AUDIT MODE");
    // Every action prompt is unique
    expect(new Set(prompts.values()).size).toBe(nodeActions.length);
  });

  it("passes structured JSON schema to Responses/Chat and falls back seamlessly on HTTP 400 unsupported schema parameter", async () => {
    let calls = 0;
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      bodies.push(JSON.parse(String(init?.body)));
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "Unsupported parameter: text.format json_schema" } }), { status: 400 });
      }
      return Response.json({
        output_text: JSON.stringify({
          title: "Fallback OK",
          root: { title: "Fallback OK", children: [{ title: "Branch A" }] },
          summary: "Succeeded after fallback",
        }),
      });
    }));

    const env = {
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_API_MODE: "responses",
    } as unknown as Env;

    const events: Array<{ event: string; data: unknown }> = [];
    const routed = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "Design a microservice architecture blueprint",
      targetTopicId: "root",
      locale: "en",
    });

    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "generate_map",
        prompt: "Design a microservice architecture blueprint",
        targetTopicId: "root",
        locale: "en",
        searchResults: [],
        intentSpec: routed.spec,
      },
      (event, data) => events.push({ event, data }),
      new AbortController().signal,
    );

    expect(calls).toBe(2);
    expect(bodies[0].text).toBeDefined();
    expect(bodies[1].text).toBeUndefined();
    expect(events.some((e) => e.event === "done")).toBe(true);
    expect(events.some((e) => e.event === "pivot_suggestions")).toBe(true);
  });

  it("uses optional PRO_ROUTER_MODEL when configured and falls back gracefully on router failure", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                topic: "API Gateway Selection",
                goalSummary: "Compare API gateways for edge workloads",
                goalArchetype: "decision_compare",
                recommendedStructure: "treeTable",
                granularity: "deep_actionable",
                groundingPolicy: "web_verify",
                searchQuery: "Cloudflare vs Kong vs Envoy API gateway benchmark",
                ambiguityScore: 0.12,
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const env = {
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_ROUTER_MODEL: "gpt-4o-mini",
    } as unknown as Env;

    const req: WorkerAiRequest = {
      tier: "pro",
      intent: "generate_map",
      prompt: "帮我选一个边缘 API 网关",
      targetTopicId: "root",
      locale: "zh",
    };

    const routed = await routeGenerateMapIntent(env, req, new AbortController().signal);
    expect(routed.routerUsedModel).toBe(true);
    expect(routed.routeTier).toBe("A");
    expect(routed.spec.goalArchetype).toBe("decision_compare");
    expect(routed.spec.recommendedStructure).toBe("treeTable");
    expect(routed.spec.searchQuery).toContain("Kong");
  });

  it("preserves Chinese query language when switching mindmap layout under English UI locale", () => {
    // 1. Initial Chinese prompt under English UI sets constraints.language = "Chinese"
    const initial = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "北京历史",
      targetTopicId: "root",
      locale: "en",
    });
    expect(initial.routeTier).toBe("A");
    expect(initial.spec.recommendedStructure).toBe("timeline");
    expect(initial.spec.constraints.language).toBe("Chinese");

    // 2. Switching Layout -> mindmap via assumption capsule updates recommendedStructure + assumptions and keeps Chinese language
    const pivoted = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: '围绕「北京历史」，将「Layout」调整为「mindmap」并据此重构导图。',
      targetTopicId: "root",
      locale: "en",
      confirmedIntentSpec: initial.spec,
      steer: { structure: "mindmap", action: "generate_map" },
      skipClarify: true,
    });
    expect(pivoted.spec.recommendedStructure).toBe("mindmap");
    expect(pivoted.spec.constraints.language).toBe("Chinese");
    expect(pivoted.spec.ambiguity.assumptions.find((a) => a.key === "structure")?.value).toBe("mindmap");

    // 3. System prompt explicitly enforces Chinese output language + requested mindmap structure
    const sys = buildSystemPrompt({
      tier: "pro",
      intent: "generate_map",
      prompt: '围绕「北京历史」，将「Layout」调整为「mindmap」并据此重构导图。',
      targetTopicId: "root",
      locale: "en",
      steer: { structure: "mindmap", action: "generate_map" },
      intentSpec: pivoted.spec,
      searchResults: [],
    });
    expect(sys).toContain("OUTPUT LANGUAGE: Write ALL user-facing text");
    expect(sys).toContain("in Chinese");
    expect(sys).toContain('Set recommendedStructure to "mindmap"');

    // 4. Even if an older confirmedIntentSpec lacked constraints.language, preserve language from Chinese topic/outline
    const legacySpec = structuredClone(initial.spec);
    delete legacySpec.constraints.language;
    const legacyPivoted = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: 'Refine "北京历史" using Layout: mindmap.',
      targetTopicId: "root",
      locale: "en",
      confirmedIntentSpec: legacySpec,
      steer: { structure: "mindmap", action: "generate_map" },
      skipClarify: true,
    });
    expect(legacyPivoted.spec.constraints.language).toBe("Chinese");
    expect(legacyPivoted.spec.recommendedStructure).toBe("mindmap");
  });

  it("suggests the inferred layout and keeps specialized intent as fallback when the model returns generic mindmap", async () => {
    const routed = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "北京历史",
      targetTopicId: "root",
      locale: "en",
    });
    expect(routed.spec.goalArchetype).toBe("knowledge_study");
    expect(routed.spec.recommendedStructure).toBe("timeline");

    const sys = buildSystemPrompt({
      tier: "pro",
      intent: "generate_map",
      prompt: "北京历史",
      targetTopicId: "root",
      locale: "en",
      intentSpec: routed.spec,
      searchResults: [],
    });
    expect(sys).toContain('INITIAL LAYOUT SUGGESTION: "timeline"');
    expect(sys).toContain("CONTENT-FIRST LAYOUT SELECTION");
    expect(sys).not.toContain('REQUESTED STRUCTURE: Set recommendedStructure');
    expect(sys).not.toContain("Use `mindmap`");

    // Even if the upstream LLM emits `recommendedStructure: "mindmap"` or omits it, the stream aligns it to `timeline`
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          title: "北京的建都与城市演变",
          recommendedStructure: "mindmap",
          root: { title: "北京的建都与城市演变", children: [{ title: "先秦至辽" }, { title: "金元时期" }] },
          summary: "按时代梳理北京建都与城市演变",
        }),
      }),
    ));

    const env = {
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_API_MODE: "responses",
    } as unknown as Env;

    const events: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "generate_map",
        prompt: "北京历史",
        targetTopicId: "root",
        locale: "en",
        searchResults: [],
        intentSpec: routed.spec,
      },
      (event, data) => events.push({ event, data }),
      new AbortController().signal,
    );

    const patches = events.filter((e) => e.event === "map_patch");
    expect(patches.length).toBeGreaterThanOrEqual(1);
    const finalPatch = patches[patches.length - 1].data as { partial: { recommendedStructure?: string } };
    expect(finalPatch.partial.recommendedStructure).toBe("timeline");

    // Explicit steer to mindmap still overrides intentSpec cleanly
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({
        output_text: JSON.stringify({
          title: "北京历史",
          recommendedStructure: "timeline",
          root: { title: "北京历史", children: [{ title: "历史脉络" }] },
          summary: "重构为思维导图",
        }),
      }),
    ));

    const steerEvents: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "generate_map",
        prompt: "围绕「北京历史」，将「Layout」调整为「mindmap」并据此重构导图。",
        targetTopicId: "root",
        locale: "en",
        searchResults: [],
        steer: { structure: "mindmap", action: "generate_map" },
        intentSpec: { ...routed.spec, recommendedStructure: "mindmap" },
      },
      (event, data) => steerEvents.push({ event, data }),
      new AbortController().signal,
    );

    const steerPatches = steerEvents.filter((e) => e.event === "map_patch");
    const finalSteerPatch = steerPatches[steerPatches.length - 1].data as { partial: { recommendedStructure?: string } };
    expect(finalSteerPatch.partial.recommendedStructure).toBe("mindmap");
  });

  it.each(["treeTable", "timeline", "brace", "logic"] as const)("keeps the model's content-driven %s layout when the initial suggestion is mindmap", async (structure) => {
    const req: WorkerAiRequest = {
      tier: "pro",
      intent: "generate_map",
      prompt: "莫奈作品选读",
      targetTopicId: "root",
      locale: "zh",
    };
    const initial = buildDeterministicIntentSpec(req).spec;
    const intentSpec = { ...initial, recommendedStructure: "mindmap" as const };
    const sys = buildSystemPrompt({ ...req, intentSpec, searchResults: [] });
    expect(sys).toContain('INITIAL LAYOUT SUGGESTION: "mindmap"');
    expect(sys).toContain("comparable items, alternatives, artworks");
    expect(sys).not.toContain("Core Concept -> Mechanism/Rule");

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      output_text: JSON.stringify({
        title: "莫奈作品选读",
        recommendedStructure: structure,
        root: { title: "莫奈作品选读", children: [{ title: "早期作品" }, { title: "晚期作品" }] },
      }),
    })));
    const events: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream({
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_API_MODE: "responses",
    } as unknown as Env, { ...req, intentSpec, searchResults: [] },
    (event, data) => events.push({ event, data }), new AbortController().signal);

    const patches = events.filter((event) => event.event === "map_patch");
    expect(patches.length).toBeGreaterThan(0);
    for (const patch of patches) {
      expect((patch.data as { partial: { recommendedStructure?: string } }).partial.recommendedStructure).toBe(structure);
    }
    expect(events.some((event) => event.event === "pivot_suggestions")).toBe(true);
  });

  it.each(["steer", "outline", "hints", "prompt", "confirmed", "clarification"] as const)("honors %s layout selection in both the generation prompt and emitted patches", async (source) => {
    const req: WorkerAiRequest = {
      tier: "pro",
      intent: "generate_map",
      prompt: "北京历史",
      targetTopicId: "root",
      locale: "zh",
    };
    const confirmed = buildDeterministicIntentSpec(req).spec;
    if (source === "steer") {
      req.steer = { structure: "brace" };
      req.userIntentHints = { structure: "mindmap" };
    } else if (source === "outline") {
      req.approvedOutline = {
        title: "北京历史",
        structure: "brace",
        granularity: "standard",
        branches: [{ id: "b1", title: "都城" }, { id: "b2", title: "文化" }],
      };
      req.userIntentHints = { structure: "mindmap" };
    } else if (source === "hints") {
      req.userIntentHints = { structure: "brace" };
      req.confirmedIntentSpec = confirmed;
    } else if (source === "prompt") {
      req.prompt = "用括号图梳理北京历史";
      req.confirmedIntentSpec = confirmed;
    } else if (source === "confirmed") {
      req.confirmedIntentSpec = { ...confirmed, recommendedStructure: "brace" };
    } else {
      req.confirmedIntentSpec = confirmed;
      req.clarificationAnswers = { structure: "brace" };
    }
    const intentSpec = buildDeterministicIntentSpec(req).spec;
    expect(intentSpec.recommendedStructure).toBe("brace");
    const sys = buildSystemPrompt({ ...req, intentSpec, searchResults: [] });
    expect(sys).toContain('REQUESTED STRUCTURE: Set recommendedStructure to "brace"');

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      output_text: JSON.stringify({
        title: "北京历史",
        recommendedStructure: "timeline",
        root: { title: "北京历史", children: [{ title: "都城" }, { title: "文化" }] },
      }),
    })));
    const events: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream({
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_API_MODE: "responses",
    } as unknown as Env, { ...req, intentSpec, searchResults: [] },
    (event, data) => events.push({ event, data }), new AbortController().signal);
    const patches = events.filter((event) => event.event === "map_patch");
    expect(patches.length).toBeGreaterThan(0);
    for (const patch of patches) {
      expect((patch.data as { partial: { recommendedStructure?: string } }).partial.recommendedStructure).toBe("brace");
    }
  });

  it("preserves a user-selected layout when the optional intent router recommends another", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      choices: [{ message: { content: JSON.stringify({
        topic: "北京历史",
        recommendedStructure: "timeline",
      }) } }],
    })));
    const routed = await routeGenerateMapIntent({
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_ROUTER_MODEL: "router-test",
    } as unknown as Env, {
      tier: "pro",
      intent: "generate_map",
      prompt: "北京历史",
      targetTopicId: "root",
      userIntentHints: { structure: "mindmap" },
    }, new AbortController().signal);
    expect(routed.routerUsedModel).toBe(true);
    expect(routed.spec.recommendedStructure).toBe("mindmap");
  });

  it("routes critique & diverge to PRO_CRITIC_MODEL and runs Multi-Model Council challenger pass when enabled", async () => {
    const calledModels: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      calledModels.push(String(body.model ?? ""));
      if (body.model === "grok-4.7") {
        // First call is Council challenger for generate_map, second is direct diverge action
        const raw = String(init?.body ?? "");
        if (raw.includes("Contrarian Challenger")) {
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    branch: {
                      title: "反方盲点：边际成本倒挂风险",
                      subtitle: "被忽视的隐藏约束",
                      markers: ["flag:orange"],
                      children: [
                        { title: "D1 写入放大与热分区瓶颈", note: "高频写入可能触发单库串行队列。" },
                        { title: "供应商锁定与迁移成本" },
                      ],
                    },
                    boundaryTitle: "反方思辨 · grok-4.7",
                    tensionWithBranchIndex: 0,
                    tensionLabel: "直接挑战",
                  }),
                },
              },
            ],
          });
        }
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  plan: { goal: "Diverge", steps: ["Generate analogies"] },
                  message: "Added contrarian angles",
                  summary: "Diverged 2 nodes",
                  ops: [
                    {
                      kind: "addChildren",
                      targetTopicId: "t1",
                      items: [{ title: "[跨界] 航空黑匣子机制", labels: ["发散"] }],
                    },
                  ],
                }),
              },
            },
          ],
        });
      }
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: "Edge Architecture",
                recommendedStructure: "mindmap",
                root: {
                  title: "Edge Architecture",
                  children: [
                    { title: "Compute & Latency", structure: "treeTable", children: [{ title: "V8 Isolates" }] },
                    { title: "Execution Plan", structure: "timeline", children: [{ title: "Phase 1" }] },
                  ],
                },
                summary: "Generated edge architecture",
              }),
            },
          },
        ],
      });
    }));

    const env = {
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "primary-key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
      PRO_LLM_API_MODE: "chat",
      PRO_CRITIC_MODEL: "grok-4.7",
    } as unknown as Env;

    // 1) Multi-Model Council on generate_map merges challenger branch + cloud boundary + contradicts relationship
    const councilEvents: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "generate_map",
        prompt: "Design an edge compute architecture",
        targetTopicId: "root",
        locale: "zh",
        councilMode: true,
        searchResults: [],
      },
      (event, data) => councilEvents.push({ event, data }),
      new AbortController().signal,
    );
    expect(calledModels).toEqual(["gpt-6.2-sol", "grok-4.7"]);
    const patches = councilEvents.filter((e) => e.event === "map_patch");
    const finalPartial = (patches[patches.length - 1].data as {
      partial: {
        root: { children: Array<{ title: string; structure?: string }> };
        boundaries?: Array<{ targetPath: string; title?: string }>;
        relationships?: Array<{ fromPath: string; toPath: string; semanticKind?: string }>;
      };
    }).partial;
    expect(finalPartial.root.children).toHaveLength(3);
    expect(finalPartial.root.children[0].structure).toBe("treeTable");
    expect(finalPartial.root.children[1].structure).toBe("timeline");
    expect(finalPartial.root.children[2].title).toContain("反方盲点");
    expect(finalPartial.boundaries?.some((b) => b.targetPath === "0-2")).toBe(true);
    expect(finalPartial.relationships?.some((r) => r.fromPath === "0-2" && r.toPath === "0-0" && r.semanticKind === "contradicts")).toBe(true);
    // Ensure emitted user-facing step titles never expose internal model names like grok-4.7
    const stepTitles = councilEvents
      .filter((e) => e.event === "step")
      .map((e) => String((e.data as { title?: unknown }).title ?? ""));
    expect(stepTitles.length).toBeGreaterThan(0);
    for (const title of stepTitles) {
      expect(title).not.toMatch(/grok|gpt|gemini|多模型/i);
    }

    // 2) Diverge action directly routes to PRO_CRITIC_MODEL (`grok-4.7`)
    calledModels.length = 0;
    const divergeEvents: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "diverge",
        prompt: "",
        targetTopicId: "t1",
        locale: "zh",
        searchResults: [],
      },
      (event, data) => divergeEvents.push({ event, data }),
      new AbortController().signal,
    );
    expect(calledModels).toEqual(["grok-4.7"]);
    expect(divergeEvents.some((e) => e.event === "commands")).toBe(true);
  });

  it("honors explicit researchMode deep/off overrides and exposes new capabilities in /api/ai/config", async () => {
    const deepRouted = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "梳理个人周计划",
      targetTopicId: "root",
      locale: "zh",
      researchMode: "deep",
    });
    expect(deepRouted.spec.groundingPolicy).toBe("web_verify");

    const offRouted = buildDeterministicIntentSpec({
      tier: "pro",
      intent: "generate_map",
      prompt: "Compare Cloudflare D1 and Turso official pricing",
      targetTopicId: "root",
      locale: "en",
      researchMode: "off",
    });
    expect(offRouted.spec.groundingPolicy).toBe("none");

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_WEB_SEARCH_REQUIRED: "true",
      PRO_ROUTER_MODEL: "gemini-4-neon",
      PRO_CRITIC_MODEL: "grok-4.7",
    } as unknown as Env;

    const cfgRes = await handleAi(
      new Request(`${origin}/api/ai/config?tier=pro`),
      env,
      "cap-user",
      "/api/ai/config",
    );
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toMatchObject({
      available: true,
      webSearchAvailable: true,
      webSearchRequired: true,
      imageSearchAvailable: true,
      xSearchAvailable: true,
      multiModelCouncilAvailable: true,
      criticModelLabel: "grok-4.7",
      routerModelLabel: "gemini-4-neon",
    });
  });

  it("enforces standard/deep concreteness guidance, forwards researchBrief into user prompt, and exposes rich child properties in GENERATE_MAP_JSON_SCHEMA", () => {
    const standardSys = buildSystemPrompt({
      tier: "pro",
      intent: "generate_map",
      prompt: "北京五日经典路线",
      targetTopicId: "root",
      locale: "zh",
      searchResults: [{ title: "故宫博物院", url: "https://www.dpm.org.cn/Visit.html", domain: "dpm.org.cn", sourceType: "official" }],
      researchBrief: "故宫旺季60元提前7天20:00预约，周一闭馆。",
    });
    expect(standardSys).toContain("GRANULARITY: Standard substantive depth");
    expect(standardSys).toContain("CONCRETENESS & ANTI-VAGUENESS STANDARD");
    expect(standardSys).toContain("Rich nested milestones on timelines & plans");
    expect(standardSys).toContain("轻彩插画");
    expect(standardSys).toContain("illustrated-journal");
    expect(standardSys).toContain("illustrationHint");
    expect(GENERATE_MAP_JSON_SCHEMA.properties.root.properties.illustrationHint).toEqual({ type: "string" });
    expect(standardSys).toContain("apricot-paper");
    expect(GENERATE_MAP_JSON_SCHEMA.properties.recommendedPalette.enum).toContain("apricot-paper");
    expect(GENERATE_MAP_JSON_SCHEMA.properties.recommendedSkeleton.enum).toContain("illustrated-journal");

    const userPrompt = buildUserPrompt(
      {
        tier: "pro",
        intent: "generate_map",
        prompt: "北京五日经典路线",
        targetTopicId: "root",
        locale: "zh",
        searchResults: [{ title: "故宫博物院", url: "https://www.dpm.org.cn/Visit.html", domain: "dpm.org.cn", sourceType: "official" }],
        researchBrief: "故宫旺季60元提前7天20:00预约，周一闭馆。",
      },
      [{ title: "故宫博物院", url: "https://www.dpm.org.cn/Visit.html", domain: "dpm.org.cn", sourceType: "official" }],
    );
    expect(userPrompt).toContain("Web search factual brief");
    expect(userPrompt).toContain("故宫旺季60元提前7天20:00预约");

    // Child node schema explicitly exposes substantive fields down multiple levels
    const depth1Item = GENERATE_MAP_JSON_SCHEMA.properties.root.properties.children.items as {
      properties?: Record<string, { items?: { properties?: Record<string, unknown> } }>;
    };
    expect(depth1Item.properties).toBeDefined();
    expect(Object.keys(depth1Item.properties!)).toEqual(
      expect.arrayContaining(["title", "subtitle", "illustrationHint", "structure", "properties", "note", "callout", "citations", "children"]),
    );
    const depth2Props = depth1Item.properties!.children?.items?.properties;
    expect(depth2Props).toBeDefined();
    expect(depth2Props).not.toHaveProperty("illustrationHint");
    expect(Object.keys(depth2Props!)).toEqual(
      expect.arrayContaining(["title", "subtitle", "properties", "note", "children"]),
    );

    // Task priority uses integer enum [1..4] (matching MindmapTaskSchema) and decorations are explicitly typed
    const taskUnion = depth1Item.properties!.task as unknown as {
      oneOf?: Array<{
        type?: string;
        properties?: { priority?: { type?: string; enum?: number[] }; startDate?: { type?: string } };
        required?: string[];
      }>;
    };
    const taskObjSchema = taskUnion.oneOf?.find((branch) => branch.type === "object");
    expect(taskObjSchema?.properties?.priority).toEqual({ type: "integer", enum: [1, 2, 3, 4] });
    expect(taskObjSchema?.properties?.startDate).toEqual({ type: "string" });
    expect(taskObjSchema?.required).toEqual(["status"]);
    expect(GENERATE_MAP_JSON_SCHEMA.properties.summaries.items.required).toEqual(["parentPath", "title"]);
    expect(GENERATE_MAP_JSON_SCHEMA.properties.boundaries.items.required).toEqual(["targetPath"]);
    expect(GENERATE_MAP_JSON_SCHEMA.properties.relationships.items.required).toEqual(["fromPath", "toPath"]);

    // Non-chat node actions (expand/critique/tasks) receive Canvas context in buildUserPrompt
    const expandPrompt = buildUserPrompt(
      {
        tier: "pro",
        intent: "expand",
        prompt: "Expand risk mitigations",
        targetTopicId: "branch-1",
        locale: "en",
        context: {
          sheetId: "s1",
          activeTopicId: "branch-1",
          outline: { id: "root", title: "Q3 Launch", children: [{ id: "branch-1", title: "Risks" }] },
        },
      },
      [],
    );
    expect(expandPrompt).toContain("Canvas context");
    expect(expandPrompt).toContain("branch-1");

    // Offline prompts without searchResults omit Grounded evidence & SEARCH_POLICY bloat from systemPrompt
    const offlineSys = buildSystemPrompt({
      tier: "pro",
      intent: "generate_map",
      prompt: "Personal weekly gym routine",
      targetTopicId: "root",
      locale: "en",
      searchResults: [],
    });
    expect(offlineSys).toContain("Omit `citations` when no external search results");
    expect(standardSys).toContain("Grounded evidence & provenance");
  });

  it("classifies chat turns deterministically and upgrades via PRO_ROUTER_MODEL with /chat -> /responses fallback", async () => {
    clearProviderCapabilityCache();

    // 1) Pure structural edit anchors searchQuery to the selected map topic and skips wasted media search
    const pureEdit = buildDeterministicChatRoute({
      tier: "pro",
      intent: "chat",
      prompt: "把左右分支平衡一下",
      targetTopicId: "t-arch",
      locale: "zh",
      context: {
        sheetId: "s1",
        activeTopicId: "t-arch",
        outline: {
          id: "root",
          title: "Cloudflare Workers 架构",
          children: [{ id: "t-arch", title: "边缘存储" }],
        },
      },
    });
    expect(pureEdit.chatMode).toBe("map_edit");
    expect(pureEdit.searchQuery).toContain("Cloudflare Workers");
    expect(pureEdit.searchQuery).toContain("边缘存储");
    expect(pureEdit.needsMediaSearch).toBe(false);
    expect(pureEdit.preferCriticSpecialist).toBe(false);

    // 2) Critique & media requests activate specialist routing and media search respectively
    const critique = buildDeterministicChatRoute({
      tier: "pro",
      intent: "chat",
      prompt: "帮我红队质疑一下这个方案有哪些盲点和风险",
      targetTopicId: "root",
      locale: "zh",
    });
    expect(critique.chatMode).toBe("critique");
    expect(critique.preferCriticSpecialist).toBe(true);
    expect(critique.needsMediaSearch).toBe(true);

    const mediaReq = buildDeterministicChatRoute({
      tier: "pro",
      intent: "chat",
      prompt: "给主要节点配几张高清实景图",
      targetTopicId: "root",
      locale: "zh",
    });
    expect(mediaReq.chatMode).toBe("media_request");
    expect(mediaReq.needsMediaSearch).toBe(true);

    // 3) Dedicated PRO_ROUTER_MODEL gracefully falls back from 405 /chat/completions to /responses
    const hitUrls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const url = String(input);
      hitUrls.push(url);
      if (url.endsWith("/chat/completions")) {
        return new Response("Method Not Allowed", { status: 405 });
      }
      return new Response(
        JSON.stringify({
          output_text: JSON.stringify({
            chatMode: "research_qa",
            searchQuery: "Cloudflare D1 read replication latency benchmark 2026",
            searchAngles: ["D1 read replication latency", "D1 vs Turso pricing"],
            needsMediaSearch: false,
            preferCriticSpecialist: false,
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const routed = await routeChatIntent(
      {
        ...platform.env,
        PRO_LLM_BASE_URL: "https://gateway.test/v1",
        PRO_LLM_API_KEY: "key",
        PRO_ROUTER_MODEL: "gemini-4-neon",
      } as unknown as Env,
      {
        tier: "pro",
        intent: "chat",
        prompt: "查一下它最新延迟表现",
        targetTopicId: "t-d1",
        locale: "zh",
        context: {
          sheetId: "s1",
          activeTopicId: "t-d1",
          outline: { id: "root", title: "Cloudflare D1", children: [{ id: "t-d1", title: "Read Replication" }] },
        },
      },
      new AbortController().signal,
    );

    expect(hitUrls).toEqual([
      "https://gateway.test/v1/chat/completions",
      "https://gateway.test/v1/responses",
    ]);
    expect(routed.routerUsedModel).toBe(true);
    expect(routed.chatMode).toBe("research_qa");
    expect(routed.searchQuery).toContain("Cloudflare D1 read replication");
    expect(routed.searchAngles).toHaveLength(2);
    expect(routed.needsMediaSearch).toBe(false);
  });

  it("anchors generic chat media_request prompts onto the map topic, preserves sub-subjects & self-contained queries, and routes contextual image requests through the router model", async () => {
    const palaceOutline = {
      id: "root",
      title: "北京故宫：从紫禁城到博物院",
      children: [
        { id: "n-arch", title: "中轴线建筑群" },
        { id: "n-clock", title: "珍宝馆与钟表馆" },
      ],
    };

    // 1) Bare Chinese media requests anchor cleanly to the root title without action-word noise
    for (const prompt of ["添加三张图片", "添加三张给图片", "给这张导图配几张图", "给主要节点配几张高清实景图"]) {
      const req: WorkerAiRequest = {
        tier: "pro",
        intent: "chat",
        prompt,
        targetTopicId: "root",
        locale: "zh",
        context: { sheetId: "s1", activeTopicId: "root", outline: palaceOutline },
      };
      const route = buildDeterministicChatRoute(req);
      expect(route.chatMode, prompt).toBe("media_request");
      expect(route.needsMediaSearch, prompt).toBe(true);
      expect(route.searchQuery, prompt).toBe("北京故宫：从紫禁城到博物院");
      expect(shouldSkipChatRouterModel(req, route), prompt).toBe(false);
    }

    // 2) Specific requested sub-subjects preserve both the map topic and the sub-subjects
    const subSubjectReq: WorkerAiRequest = {
      tier: "pro",
      intent: "chat",
      prompt: "添加太和殿和钟表馆的图片",
      targetTopicId: "root",
      locale: "zh",
      context: { sheetId: "s1", activeTopicId: "root", outline: palaceOutline },
    };
    const subSubjectRoute = buildDeterministicChatRoute(subSubjectReq);
    expect(subSubjectRoute.chatMode).toBe("media_request");
    expect(subSubjectRoute.searchQuery).toBe("北京故宫：从紫禁城到博物院 太和殿 钟表馆");
    expect(shouldSkipChatRouterModel(subSubjectReq, subSubjectRoute)).toBe(false);

    // Selected child node also anchors to root + target topic when prompt has no subject
    const childFocusReq: WorkerAiRequest = {
      tier: "pro",
      intent: "chat",
      prompt: "添加三张图片",
      targetTopicId: "n-arch",
      locale: "zh",
      context: { sheetId: "s1", activeTopicId: "n-arch", outline: palaceOutline },
    };
    const childFocusRoute = buildDeterministicChatRoute(childFocusReq);
    expect(childFocusRoute.chatMode).toBe("media_request");
    expect(childFocusRoute.searchQuery).toBe("北京故宫：从紫禁城到博物院 中轴线建筑群");

    // 3) English equivalent anchors cleanly onto the English map topic
    const englishReq: WorkerAiRequest = {
      tier: "pro",
      intent: "chat",
      prompt: "add 3 images",
      targetTopicId: "root",
      locale: "en",
      context: {
        sheetId: "s1",
        activeTopicId: "root",
        outline: { id: "root", title: "Forbidden City Beijing", children: [] },
      },
    };
    const englishRoute = buildDeterministicChatRoute(englishReq);
    expect(englishRoute.chatMode).toBe("media_request");
    expect(englishRoute.needsMediaSearch).toBe(true);
    expect(englishRoute.searchQuery).toBe("Forbidden City Beijing");
    expect(shouldSkipChatRouterModel(englishReq, englishRoute)).toBe(false);

    // 4) Self-contained media query keeps its explicit subject cleanly and preserves fast-path skip
    const selfContainedReq: WorkerAiRequest = {
      tier: "pro",
      intent: "chat",
      prompt: "给我找几张梵高星月夜的高清图片",
      targetTopicId: "root",
      locale: "zh",
      context: { sheetId: "s1", activeTopicId: "root", outline: palaceOutline },
    };
    const selfContainedRoute = buildDeterministicChatRoute(selfContainedReq);
    expect(selfContainedRoute.chatMode).toBe("media_request");
    expect(selfContainedRoute.needsMediaSearch).toBe(true);
    expect(selfContainedRoute.searchQuery).toBe("梵高星月夜");
    expect(shouldSkipChatRouterModel(selfContainedReq, selfContainedRoute)).toBe(true);

    // 5) routeChatIntent invokes PRO_ROUTER_MODEL for contextual media_request when configured
    clearProviderCapabilityCache();
    const routerFetch = vi.fn(async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                chatMode: "media_request",
                searchQuery: "北京故宫 太和殿 午门 角楼 实景",
                needsMediaSearch: true,
                preferCriticSpecialist: false,
              }),
            },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", routerFetch);
    const routedMedia = await routeChatIntent(
      {
        ...platform.env,
        PRO_LLM_BASE_URL: "https://gateway.test/v1",
        PRO_LLM_API_KEY: "key",
        PRO_ROUTER_MODEL: "gemini-4-neon",
      } as unknown as Env,
      {
        tier: "pro",
        intent: "chat",
        prompt: "添加三张图片",
        targetTopicId: "root",
        locale: "zh",
        context: { sheetId: "s1", activeTopicId: "root", outline: palaceOutline },
      },
      new AbortController().signal,
    );
    expect(routerFetch).toHaveBeenCalledTimes(1);
    expect(routedMedia.routerUsedModel).toBe(true);
    expect(routedMedia.chatMode).toBe("media_request");
    expect(routedMedia.searchQuery).toBe("北京故宫 太和殿 午门 角楼 实景");
  });

  it("streams incremental chat message_delta frames, strips fabricated citations/images, supports chat Council pass, routes critique chat to PRO_CRITIC_MODEL, and falls back on plain prose Q&A", async () => {
    clearProviderCapabilityCache();
    const calledModels: string[] = [];
    const encoder = new TextEncoder();

    const makeSseResponse = (chunks: string[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) {
              controller.enqueue(
                encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: c })}\n\n`),
              );
            }
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
      );

    let scenario: "council_stream" | "critic_specialist" | "plain_prose" = "council_stream";
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      calledModels.push(String(body.model ?? ""));

      if (scenario === "council_stream") {
        if (body.model === "grok-4.7") {
          // Verify Council Challenger handles /chat/completions -> 405 -> /responses seamlessly
          if (url.endsWith("/chat/completions")) {
            return new Response("Method Not Allowed", { status: 405 });
          }
          return new Response(
            JSON.stringify({
              output_text: JSON.stringify({
                counterpoint: "还需警惕跨区写放大与冷启动 tail latency 风险。",
                extraOps: [
                  {
                    kind: "addChildren",
                    targetTopicId: "t1",
                    items: [
                      {
                        title: "反方盲点：写放大成本",
                        citations: [
                          { id: "c-good", sourceName: "Official", sourceKind: "web", url: "https://docs.example.com/d1" },
                          { id: "c-fake", sourceName: "Fake", sourceKind: "web", url: "https://hallucinated.example/404" },
                        ],
                      },
                    ],
                  },
                ],
              }),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        // Primary model streaming JSON in multiple chunks with nested children + unverified citation/image
        const jsonPayload = JSON.stringify({
          message: "已为你补充核心缓存策略与多级细节，并核对了官方文档来源。",
          ops: [
            {
              kind: "addChildren",
              targetTopicId: "t1",
              items: [
                {
                  title: "分层缓存策略",
                  citations: [
                    { id: "c-1", sourceName: "D1 Docs", sourceKind: "web", url: "https://docs.example.com/d1#cache" },
                    { id: "c-fake", sourceName: "Hallucinated", sourceKind: "web", url: "https://fake.example.com/nope" },
                  ],
                  image: { url: "https://cdn.example.com/unverified.png", alt: "Unverified" },
                  children: [
                    {
                      title: "边缘 KV 二级缓存",
                      image: { url: "https://cdn.example.com/verified.png", alt: "Verified" },
                    },
                  ],
                },
              ],
            },
          ],
        });
        return makeSseResponse([
          jsonPayload.slice(0, 26),
          jsonPayload.slice(26, 56),
          jsonPayload.slice(56),
        ]);
      }

      if (scenario === "critic_specialist") {
        return new Response(
          JSON.stringify({
            output_text: JSON.stringify({
              message: "发现两处核心假设漏洞。",
              ops: [{ kind: "addChildren", targetTopicId: "t1", items: [{ title: "假设盲点 1" }] }],
            }),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // plain_prose Q&A fallback
      return new Response(
        JSON.stringify({
          output_text: "根据当前导图，建议优先将读多写少的公开视图迁移到边缘只读副本，预计可将 P95 延迟从 120ms 降至 25ms 以内。",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const env = {
      ...platform.env,
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
      PRO_CRITIC_MODEL: "grok-4.7",
    } as unknown as Env;

    // 1) Chat + councilMode: progressive message_delta + grounded op sanitization + Critic counterpoint
    const events1: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "chat",
        prompt: "细化缓存策略",
        targetTopicId: "t1",
        locale: "zh",
        councilMode: true,
        searchResults: [{ title: "D1 Docs", url: "https://docs.example.com/d1", domain: "docs.example.com", sourceType: "official" }],
        searchImages: [{ title: "Cache Diagram", imageUrl: "https://cdn.example.com/verified.png", domain: "cdn.example.com" }],
      },
      (event, data) => events1.push({ event, data }),
      new AbortController().signal,
    );

    expect(calledModels).toContain("gpt-6.2-sol");
    expect(calledModels).toContain("grok-4.7");
    const deltas1 = events1
      .filter((e) => e.event === "message_delta")
      .map((e) => String((e.data as { delta?: string }).delta ?? ""));
    expect(deltas1.length).toBeGreaterThanOrEqual(2);
    const fullStreamedMessage = deltas1.join("");
    expect(fullStreamedMessage).toContain("已为你补充核心缓存策略与多级细节，并核对了官方文档来源。");
    expect(fullStreamedMessage).toContain("反方视角与盲点提醒");
    expect(fullStreamedMessage).toContain("写放大");

    const allOps1 = events1
      .filter((e) => e.event === "commands")
      .flatMap((e) =>
        ((e.data as {
          ops?: Array<{
            kind: string;
            items?: Array<{
              title: string;
              citations?: Array<{ url?: string }>;
              image?: { url?: string };
              children?: Array<{ title: string; image?: { url?: string } }>;
            }>;
          }>;
        }).ops ?? []),
      );
    expect(allOps1).toHaveLength(2);
    const primaryItem = allOps1[0].items?.[0];
    expect(primaryItem?.citations?.map((c) => c.url)).toEqual(["https://docs.example.com/d1#cache"]);
    expect(primaryItem?.image).toBeUndefined();
    expect(primaryItem?.children?.[0]?.image?.url).toBe("https://cdn.example.com/verified.png");
    const councilItem = allOps1[1].items?.[0];
    expect(councilItem?.title).toContain("写放大");
    expect(councilItem?.citations?.map((c) => c.url)).toEqual(["https://docs.example.com/d1"]);

    // User-facing step titles must never leak internal model names
    for (const stepEv of events1.filter((e) => e.event === "step")) {
      const title = String((stepEv.data as { title?: unknown }).title ?? "");
      expect(title).not.toMatch(/grok|gpt|gemini|多模型|反方挑战者/i);
    }

    // 2) Critique chat turn with preferCriticSpecialist routes directly to PRO_CRITIC_MODEL
    scenario = "critic_specialist";
    calledModels.length = 0;
    const events2: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "chat",
        chatMode: "critique",
        preferCriticSpecialist: true,
        prompt: "找出这里的假设漏洞",
        targetTopicId: "t1",
        locale: "zh",
        searchResults: [],
      },
      (event, data) => events2.push({ event, data }),
      new AbortController().signal,
    );
    expect(calledModels).toEqual(["grok-4.7"]);
    expect(events2.some((e) => e.event === "commands")).toBe(true);

    // 3) Plain prose Q&A output degrades gracefully instead of failing with INVALID_OUTPUT
    scenario = "plain_prose";
    calledModels.length = 0;
    const events3: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "chat",
        prompt: "哪个方案延迟更低？",
        targetTopicId: "t1",
        locale: "zh",
        searchResults: [],
      },
      (event, data) => events3.push({ event, data }),
      new AbortController().signal,
    );
    const proseMsg = events3
      .filter((e) => e.event === "message_delta")
      .map((e) => String((e.data as { delta?: string }).delta ?? ""))
      .join("");
    expect(proseMsg).toContain("P95 延迟从 120ms 降至 25ms 以内");
    expect(events3.some((e) => e.event === "commands")).toBe(false);
    expect(events3.some((e) => e.event === "done")).toBe(true);
  });

  it("skips unnecessary web and Grok media search on pure chat edits while preserving mandatory web search on factual research_qa turns", async () => {
    clearProviderCapabilityCache();
    clearSearchCache();
    const jobs: Promise<unknown>[] = [];
    const fetchedBodies: Array<{ url: string; model?: string; tools?: Array<{ type?: string }> }> = [];

    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as { model?: string; tools?: Array<{ type?: string }> }) : {};
      fetchedBodies.push({ url, model: body.model, tools: body.tools });

      // Gateway web search (Responses API with web_search tool)
      if (Array.isArray(body.tools) && body.tools.some((t) => t.type === "web_search" || t.type === "web_search_preview")) {
        return new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [{ url: "https://developers.cloudflare.com/workers/", title: "CF Docs" }],
                },
              },
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: "Cloudflare Workers architecture best practices.",
                    annotations: [
                      { type: "url_citation", url: "https://developers.cloudflare.com/workers/", title: "CF Docs" },
                    ],
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      // Main LLM chat edit response
      return new Response(
        JSON.stringify({
          output_text: JSON.stringify({
            message: "已将左右分支重新平衡。",
            ops: [{ kind: "setStyle", structure: "mindmap" }],
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
      PRO_WEB_SEARCH_REQUIRED: "true",
      PRO_MEDIA_SEARCH_MODEL: "grok-4.7",
      AI_PRO_DAILY_LIMIT: "10",
    } as unknown as Env;

    const req = new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        tier: "pro",
        intent: "chat",
        prompt: "把左右分支平衡一下",
        targetTopicId: "root",
        locale: "zh",
        context: {
          sheetId: "s1",
          activeTopicId: "root",
          outline: { id: "root", title: "Cloudflare Workers", children: [{ id: "c1", title: "KV" }] },
        },
      }),
    });

    const res = await handleAi(
      req,
      env,
      "chat-skip-media-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const text = await res.text();
    await Promise.all(jobs);

    expect(res.status).toBe(200);
    expect(text).toContain("event: meta");
    expect(text).toContain('"multiModelCouncilAvailable":false');
    expect(text).toContain("已将左右分支重新平衡");
    // Pure layout edit skips BOTH wasteful public web search AND Grok media search
    expect(fetchedBodies.some((b) => Array.isArray(b.tools) && b.tools.some((t) => t.type === "web_search" || t.type === "web_search_preview"))).toBe(false);
    expect(fetchedBodies.some((b) => b.model === "grok-4.7")).toBe(false);

    // Factual research_qa chat turn STILL runs mandatory primary web search (without wasting Grok image search)
    fetchedBodies.length = 0;
    const researchReq = new Request(`${origin}/api/ai/stream`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        tier: "pro",
        intent: "chat",
        prompt: "查一下 Cloudflare Workers 最新价格和免费额度",
        targetTopicId: "root",
        locale: "zh",
        context: {
          sheetId: "s1",
          activeTopicId: "root",
          outline: { id: "root", title: "Cloudflare Workers", children: [{ id: "c1", title: "KV" }] },
        },
      }),
    });
    const researchRes = await handleAi(
      researchReq,
      env,
      "chat-skip-media-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const researchText = await researchRes.text();
    await Promise.all(jobs);
    expect(researchRes.status).toBe(200);
    expect(researchText).toContain("event: done");
    expect(fetchedBodies.some((b) => Array.isArray(b.tools) && b.tools.some((t) => t.type === "web_search_preview"))).toBe(true);
    expect(fetchedBodies.some((b) => b.model === "grok-4.7")).toBe(false);
  });

  it("streams completed ops progressively before the final op finishes without duplicating commands", async () => {
    const env = {
      PRO_LLM_BASE_URL: "https://gateway.test/v1",
      PRO_LLM_API_KEY: "pro-key",
      PRO_LLM_MODEL: "gpt-6.2-sol",
    } as unknown as Env;

    const firstOp = { kind: "setTitle", targetTopicId: "root", title: "Incremental Root" };
    const secondOp = { kind: "addChildren", targetTopicId: "root", items: [{ title: "Branch A" }] };
    const secondJson = JSON.stringify(secondOp);
    const splitAt = Math.floor(secondJson.length / 2);
    const chunk1 = `{"message":"Working on updates","ops":[${JSON.stringify(firstOp)},${secondJson.slice(0, splitAt)}`;
    const chunk2 = `${secondJson.slice(splitAt)}],"summary":"Updated 2 items"}`;

    vi.stubGlobal("fetch", async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: chunk1 })}\n\n`),
          );
          await new Promise((r) => setTimeout(r, 130));
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: chunk2 })}\n\ndata: [DONE]\n\n`),
          );
          controller.close();
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    });

    const emitted: Array<{ event: string; data: unknown }> = [];
    await runProOpenAiStream(
      env,
      {
        tier: "pro",
        intent: "expand",
        prompt: "Update and expand",
        targetTopicId: "root",
        locale: "en",
        searchResults: [],
      },
      (event, data) => emitted.push({ event, data }),
      new AbortController().signal,
    );

    const commandEvents = emitted.filter((e) => e.event === "commands");
    expect(commandEvents).toHaveLength(2);
    expect((commandEvents[0].data as { ops: unknown[] }).ops).toEqual([firstOp]);
    expect((commandEvents[1].data as { ops: unknown[] }).ops).toEqual([secondOp]);
    const doneEvent = emitted.find((e) => e.event === "done");
    expect(doneEvent?.data).toMatchObject({ appliedCount: 2, summary: "Updated 2 items" });
  });
});
