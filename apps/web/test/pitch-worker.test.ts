import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import {
  createDocument,
  createSheet,
  createTopic,
  extractPitchSignals,
  serializePitchSignalDigest,
  type MindmapDocument,
  type PitchDeckV2,
  type PitchOutline,
} from "@mindmap/core";
import { handleAi } from "../worker/ai.js";
import {
  buildDegradedPitchGapResult,
  consumePitchTokenStream,
  LinearJsonSlideScanner,
  normalizeRawPitchSlide,
} from "../worker/ai-pitch.js";
import { localizeWorkerError } from "../worker/error-i18n.js";
import { publicDocument } from "../worker/public-links.js";

const origin = "https://pitch-worker.test";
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

afterAll(async () => {
  await platform?.dispose();
});

beforeEach(async () => {
  await platform.env.DB.prepare("DELETE FROM ai_usage_daily").run();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeDocWithPrivatePitchData(): MindmapDocument {
  const b1 = createTopic("b1", "Market Entry", {
    note: { format: "markdown", text: "CONFIDENTIAL topic note about margin floors" },
    children: [
      createTopic("b1-1", "Localization"),
      createTopic("b1-2", "Compliance"),
    ],
  });
  const b2 = createTopic("b2", "Distribution", {
    children: [
      createTopic("b2-1", "Direct Sales"),
      createTopic("b2-2", "SI Partners"),
    ],
  });
  const root = createTopic("root", "Japan Market Expansion", {
    children: [b1, b2],
  });

  const deck: PitchDeckV2 = {
    version: 2,
    deckId: "deck-secret-1",
    title: "Japan Market Expansion",
    mode: "ai_synthesized",
    theme: { themeId: "editorial-porcelain" },
    slides: [
      {
        slideId: "s1",
        archetype: "executive-thesis",
        headline: "Sequence Compliance & Localization before scaling local SI Partners",
        headlineEpistemic: "synthesis",
        blocks: [
          {
            kind: "callout",
            id: "gap-callout",
            tone: "gap",
            label: "Internal Prep Gap",
            content: {
              text: "SECRET internal gap note: missing pricing benchmarks",
              epistemic: "placeholder",
              sourceRefs: [{ topicId: "b1" }],
              placeholderPrompt: "SECRET placeholder prompt",
              groundingWarning: "SECRET grounding warning",
            },
          },
          {
            kind: "cards",
            id: "cards-1",
            items: [
              {
                id: "c1",
                title: "Localization",
                body: {
                  text: "Adapt product UX and billing for Japan.",
                  epistemic: "source",
                  sourceRefs: [{ topicId: "b1-1" }],
                  placeholderPrompt: "INTERNAL_CARD_PROMPT",
                  groundingWarning: "INTERNAL_CARD_WARNING",
                },
              },
            ],
          },
        ],
        footerTakeaway: {
          text: "Align partner channel margin prior to Q4.",
          epistemic: "synthesis",
          sourceRefs: [{ topicId: "b2" }],
          placeholderPrompt: "INTERNAL_FOOTER_PROMPT",
          groundingWarning: "INTERNAL_FOOTER_WARNING",
        },
        speakerNotes: {
          openingHook: "SECRET_SPEAKER_HOOK do not share with external client",
          talkingPoints: ["SECRET_TALKING_POINT_1"],
          overflowText: "SECRET_OVERFLOW_TEXT",
          transitionToNext: "SECRET_TRANSITION",
          caveatsAndSources: ["SECRET_CAVEAT"],
          estimatedSeconds: 70,
        },
        sourceTopicIds: ["root", "b1", "b2"],
        sourceHashes: { root: "abc123" },
      },
    ],
    qaBrief: [
      {
        id: "qa-secret",
        persona: "Board Member",
        question: "SECRET_QA_QUESTION about burn rate?",
        suggestedAnswer: {
          text: "SECRET_QA_ANSWER",
          epistemic: "synthesis",
          sourceRefs: [{ topicId: "root" }],
        },
        relatedSlideIds: ["s1"],
        prepGap: "SECRET_PREP_GAP",
      },
    ],
    generatedAt: "2026-12-07T00:00:00.000Z",
  };

  const sheet = createSheet("sheet-1", "Japan Market Expansion", root, {
    pitchPlan: {
      slides: [
        {
          id: "plan-1",
          topicId: "b1",
          customTitle: "Public Custom Title",
          customNote: "SECRET_PITCH_PLAN_CUSTOM_NOTE",
        },
      ],
    },
    pitchDeck: deck,
  });

  return createDocument([sheet]);
}

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const block of raw.replace(/\r\n/g, "\n").split("\n\n")) {
    let eventName = "";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (eventName && dataLines.length > 0) {
      events.push({ event: eventName, data: JSON.parse(dataLines.join("\n")) });
    }
  }
  return events;
}

describe("Pitch v2 Worker security, streaming & quota fairness", () => {
  it("publicDocument(doc, true) strips BOTH pitchPlan.customNote and pitchDeck private fields without mutating input", () => {
    const original = makeDocWithPrivatePitchData();
    original.sheets[0].pitchDeck!.slides[0].sourceCitations = [{ id: "private-source", sourceName: "Private report", sourceKind: "text", quote: "SECRET_CANONICAL_ORIGINAL beyond the on-slide excerpt", locator: "L1" }];
    const originalSnapshot = JSON.stringify(original);

    const redacted = publicDocument(original, true);
    const redactedJson = JSON.stringify(redacted);

    // Input must never be mutated
    expect(JSON.stringify(original)).toBe(originalSnapshot);

    // Topic notes stripped
    expect(redactedJson).not.toContain("CONFIDENTIAL topic note");
    // Legacy pitchPlan.slides[].customNote stripped (critical live leak fix!)
    expect(redacted.sheets[0].pitchPlan?.slides[0].customNote).toBeUndefined();
    expect(redacted.sheets[0].pitchPlan?.slides[0].customTitle).toBe("Public Custom Title");
    expect(redactedJson).not.toContain("SECRET_PITCH_PLAN_CUSTOM_NOTE");

    // PitchDeckV2 private fields stripped: speakerNotes, qaBrief, placeholderPrompt, groundingWarning, gap callouts
    expect(redacted.sheets[0].pitchDeck?.qaBrief).toBeUndefined();
    expect(redacted.sheets[0].pitchDeck?.slides[0].speakerNotes).toEqual({
      talkingPoints: [],
      caveatsAndSources: [],
    });
    expect(redacted.sheets[0].pitchDeck?.slides[0].blocks.some((b) => b.kind === "callout" && b.tone === "gap")).toBe(false);
    expect(redactedJson).not.toContain("SECRET_SPEAKER_HOOK");
    expect(redactedJson).not.toContain("SECRET_TALKING_POINT_1");
    expect(redactedJson).not.toContain("SECRET_OVERFLOW_TEXT");
    expect(redactedJson).not.toContain("SECRET_CANONICAL_ORIGINAL");
    expect(redacted.sheets[0].pitchDeck?.slides[0]).not.toHaveProperty("sourceCitations");
    expect(redactedJson).not.toContain("SECRET_QA_QUESTION");
    expect(redactedJson).not.toContain("INTERNAL_CARD_PROMPT");
    expect(redactedJson).not.toContain("INTERNAL_CARD_WARNING");
    expect(redactedJson).not.toContain("INTERNAL_FOOTER_PROMPT");
    expect(redactedJson).not.toContain("INTERNAL_FOOTER_WARNING");

    // Public presentation content remains intact
    expect(redacted.sheets[0].pitchDeck?.slides[0].headline).toContain("Compliance & Localization");
    expect(redacted.sheets[0].pitchDeck?.slides[0].blocks).toHaveLength(1);

    // When hideNotes === false, notes and pitch deck fields are preserved (cloned)
    const fullPublic = publicDocument(original, false);
    expect(fullPublic.sheets[0].pitchPlan?.slides[0].customNote).toBe("SECRET_PITCH_PLAN_CUSTOM_NOTE");
    expect(fullPublic.sheets[0].pitchDeck?.qaBrief).toHaveLength(1);
    expect(fullPublic.sheets[0].pitchDeck?.slides[0].speakerNotes.openingHook).toContain("SECRET_SPEAKER_HOOK");
    expect(fullPublic.sheets[0].pitchDeck?.slides[0].sourceCitations).toEqual(original.sheets[0].pitchDeck!.slides[0].sourceCitations);
  });

  it("streams pitch_outline (0 daily credit) and pitch_synthesize (per-slide SSE, 1 credit) in mock mode without Tavily", async () => {
    const doc = makeDocWithPrivatePitchData();
    const digest = extractPitchSignals(doc, "sheet-1");
    const signalDigest = serializePitchSignalDigest(digest, 16_000);
    const jobs: Promise<unknown>[] = [];

    const fetchSpy = vi.fn(() => {
      throw new Error("Tavily or external network MUST NOT be called for pitch mock stream");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_ALLOW_MOCK: "true",
      AI_PRO_DAILY_LIMIT: "5",
      // Deliberately NO TAVILY_API_KEY
    } as unknown as Env;

    const intent = {
      scenario: "executive_briefing" as const,
      audience: "Executive Committee",
      density: "balanced" as const,
      groundingMode: "map_only" as const,
      language: "en" as const,
    };

    // 1. pitch_outline -> 200 OK, emits pitch_outline, charges 0 daily Pro credits!
    const outlineRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_outline",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "outline", intent, signalDigest },
        }),
      }),
      env,
      "pitch-user-1",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(outlineRes.status).toBe(200);
    const outlineRaw = await outlineRes.text();
    await Promise.all(jobs);

    const outlineEvents = parseSseEvents(outlineRaw);
    const outlineEvent = outlineEvents.find((e) => e.event === "pitch_outline");
    expect(outlineEvent).toBeTruthy();
    const outline = outlineEvent!.data as PitchOutline;
    expect(outline.slides.length).toBeGreaterThanOrEqual(4);
    expect(outline.slides[0].archetype).toBe("hero-cover");

    // Verify 0 daily Pro credits were consumed for sub:pitch-user-1
    const afterOutlineUsage = await env.DB.prepare(
      "SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = 'sub:pitch-user-1'",
    ).first<number>("total");
    expect(afterOutlineUsage).toBe(0);

    // 2. pitch_synthesize -> emits one pitch_slide per slide + pitch_qa + done, charges 1 daily credit
    const synthRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline },
        }),
      }),
      env,
      "pitch-user-1",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(synthRes.status).toBe(200);
    const synthRaw = await synthRes.text();
    await Promise.all(jobs);

    const synthEvents = parseSseEvents(synthRaw);
    const slideEvents = synthEvents.filter((e) => e.event === "pitch_slide");
    expect(slideEvents).toHaveLength(outline.slides.length);
    expect(synthEvents.some((e) => e.event === "pitch_qa")).toBe(true);
    expect(synthEvents.some((e) => e.event === "done")).toBe(true);

    const afterSynthUsage = await env.DB.prepare(
      "SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = 'sub:pitch-user-1'",
    ).first<number>("total");
    expect(afterSynthUsage).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. pitch_slide_op in mock mode covers deepen_insight & refresh_from_mindmap cleanly
    const baseSlide = (slideEvents[1].data as { slide: PitchDeckV2["slides"][number] }).slide;
    for (const op of ["deepen_insight", "refresh_from_mindmap"] as const) {
      const opRes = await handleAi(
        new Request(`${origin}/api/ai/stream`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({
            tier: "pro",
            intent: "pitch_slide_op",
            prompt: "",
            locale: "en",
            pitchPayload: {
              stage: "slide_op",
              intent,
              signalDigest,
              slide: baseSlide,
              slideOp: op,
            },
          }),
        }),
        env,
        "pitch-user-1",
        "/api/ai/stream",
        { waitUntil: (p) => { jobs.push(p); } },
      );
      expect(opRes.status).toBe(200);
      const opEvents = parseSseEvents(await opRes.text());
      await Promise.all(jobs);
      const patch = opEvents.find((e) => e.event === "pitch_slide_patch")?.data as
        | { slideId: string; slide: PitchDeckV2["slides"][number] }
        | undefined;
      expect(patch?.slideId).toBe(baseSlide.slideId);
      if (op === "deepen_insight") {
        expect(patch?.slide.footerTakeaway?.text).toContain("Key implication");
      } else {
        expect(patch?.slide.speakerNotes.caveatsAndSources.some((c) => c.includes("Refreshed from latest"))).toBe(true);
      }
    }
  });

  it("real Pro LLM pitch_synthesize bypasses Tavily even without TAVILY_API_KEY and streams NDJSON slides linearly", async () => {
    const doc = makeDocWithPrivatePitchData();
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "sheet-1"), 16_000);
    const intent = {
      scenario: "executive_briefing" as const,
      density: "concise_exec" as const,
      groundingMode: "map_only" as const,
      language: "en" as const,
    };
    const outline: PitchOutline = {
      deckTitle: "Japan Market Expansion",
      governingThought: "Sequence Compliance before Distribution.",
      intent,
      slides: [
        {
          slideId: "slide-1",
          order: 0,
          scqaStage: "cover",
          archetype: "hero-cover",
          headline: "Japan Market Expansion",
          objective: "Set context",
          sourceTopicIds: ["root"],
        },
        {
          slideId: "slide-2",
          order: 1,
          scqaStage: "answer",
          archetype: "structured-list",
          headline: "Prioritize localization and compliance before partner scale",
          objective: "Clarify sequencing",
          sourceTopicIds: ["b1", "b2"],
        },
      ],
    };

    const ndjsonLines = [
      JSON.stringify({
        type: "slide",
        index: 0,
        slide: {
          slideId: "slide-1",
          archetype: "hero-cover",
          headline: "Japan Market Expansion",
          headlineEpistemic: "source",
          blocks: [],
          speakerNotes: { talkingPoints: ["Welcome"], caveatsAndSources: [] },
          sourceTopicIds: ["root"],
          sourceHashes: {},
        },
      }),
      JSON.stringify({
        type: "slide",
        index: 1,
        slide: {
          slideId: "slide-2",
          archetype: "structured-list",
          headline: "Prioritize localization and compliance before partner scale",
          headlineEpistemic: "synthesis",
          blocks: [
            {
              kind: "bullets",
              id: "b-list",
              items: [{ lead: "Localization first", detail: { text: "Adapt UX before channel expansion.", epistemic: "synthesis", sourceRefs: [{ topicId: "b1-1" }] } }],
            },
          ],
          speakerNotes: { talkingPoints: ["Sequence cleanly"], caveatsAndSources: [] },
          sourceTopicIds: ["b1", "b2"],
          sourceHashes: {},
        },
      }),
      JSON.stringify({
        type: "qa",
        qaBrief: [
          {
            id: "qa-1",
            persona: "CEO",
            question: "Why not launch Direct Sales immediately?",
            suggestedAnswer: { text: "Compliance gates enterprise procurement.", epistemic: "synthesis", sourceRefs: [{ topicId: "b1-2" }] },
            relatedSlideIds: ["slide-2"],
          },
        ],
      }),
    ];

    const calledUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      const sseFrames = ndjsonLines.map(
        (line) => `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: `${line}\n` })}\n\n`,
      );
      return new Response(sseFrames.join(""), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }));

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://pro-llm.test/v1",
      PRO_LLM_API_KEY: "test-key",
      // No TAVILY_API_KEY configured!
    } as unknown as Env;

    const jobs: Promise<unknown>[] = [];
    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline },
        }),
      }),
      env,
      "pro-pitch-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());
    await Promise.all(jobs);

    expect(calledUrls.some((u) => u.includes("tavily"))).toBe(false);
    expect(calledUrls.some((u) => u.includes("pro-llm.test"))).toBe(true);
    expect(events.filter((e) => e.event === "pitch_slide")).toHaveLength(2);
    expect(events.some((e) => e.event === "pitch_qa")).toBe(true);
    expect(events.some((e) => e.event === "done")).toBe(true);
  });

  it("enforces 128 KiB body limit and validates pitchPayload stage matching", async () => {
    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_ALLOW_MOCK: "true",
    } as unknown as Env;

    // 1. Oversized body (> 128 KiB) rejected with 413
    const huge = "x".repeat(130 * 1024);
    await expect(
      handleAi(
        new Request(`${origin}/api/ai/stream`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ tier: "pro", intent: "pitch_outline", prompt: "", pitchPayload: { stage: "outline", signalDigest: huge } }),
        }),
        env,
        "limit-user",
        "/api/ai/stream",
      ),
    ).rejects.toMatchObject({ status: 413 });

    // 2. Mismatched stage rejected with 400
    await expect(
      handleAi(
        new Request(`${origin}/api/ai/stream`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({
            tier: "pro",
            intent: "pitch_outline",
            prompt: "",
            pitchPayload: {
              stage: "synthesize",
              intent: { scenario: "executive_briefing", density: "balanced", groundingMode: "map_only" },
              signalDigest: "# DIGEST",
            },
          }),
        }),
        env,
        "limit-user",
        "/api/ai/stream",
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("LinearJsonSlideScanner handles both NDJSON and wrapped { slides: [...] } incrementally", () => {
    const ndjsonScanner = new LinearJsonSlideScanner();
    const out1 = [
      ...ndjsonScanner.push('{"type":"slide","index":0,"slide":{"headline":"A {with}'),
      ...ndjsonScanner.push(' braces"}}\n{"type":"slide","index":1,"slide":{"headline":"B"}}\n'),
    ];
    expect(out1).toHaveLength(2);
    expect(out1[0].kind).toBe("ndjson");
    expect(JSON.parse(out1[0].json).slide.headline).toBe("A {with} braces");
    expect(JSON.parse(out1[1].json).index).toBe(1);

    const wrapScanner = new LinearJsonSlideScanner();
    const out2 = [
      ...wrapScanner.push('{"slides":[{"slideId":"s1","headline":"First"},'),
      ...wrapScanner.push('{"slideId":"s2","headline":"Second"}],"qaBrief":[{"id":"qa-1"}]}'),
    ];
    const wrapperSlides = out2.filter((x) => x.kind === "wrapper_slide");
    const trailingQa = out2.filter((x) => x.kind === "ndjson");
    expect(wrapperSlides).toHaveLength(2);
    expect(JSON.parse(wrapperSlides[0].json).slideId).toBe("s1");
    expect(JSON.parse(wrapperSlides[1].json).slideId).toBe("s2");
    expect(trailingQa).toHaveLength(1);
    expect(JSON.parse(trailingQa[0].json).qaBrief).toHaveLength(1);
  });

  it("publicDocument strips hidden slides and their private visual-media assets, and redacts deck.intent when hideNotes is true", () => {
    const doc = makeDocWithPrivatePitchData();
    doc.assets["visible-img"] = { resourceId: "visible-img", mimeType: "image/png", width: 1, height: 1, sha256: "vis", dataBase64: "AA==" };
    doc.assets["hidden-img"] = { resourceId: "hidden-img", mimeType: "image/png", width: 1, height: 1, sha256: "hid", dataBase64: "BB==" };
    doc.sheets[0].pitchDeck!.intent = {
      scenario: "executive_briefing",
      audience: "CONFIDENTIAL_BOARD_AUDIENCE",
      goal: "CONFIDENTIAL_INTERNAL_GOAL",
      density: "balanced",
      groundingMode: "map_only",
    };
    doc.sheets[0].pitchDeck!.slides[0].blocks.push({
      kind: "visual-media",
      id: "vis-media-1",
      mediaKind: "image",
      resourceId: "visible-img",
    });
    doc.sheets[0].pitchDeck!.slides.push({
      slideId: "s-hidden",
      archetype: "structured-list",
      headline: "INTERNAL_HIDDEN_SLIDE_SECRET",
      headlineEpistemic: "synthesis",
      hidden: true,
      blocks: [
        { kind: "visual-media", id: "hid-media", mediaKind: "image", resourceId: "hidden-img" },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: ["root"],
      sourceHashes: {},
    });
    doc.sheets[0].pitchDeck!.qaBrief![0].relatedSlideIds = ["s1", "s-hidden"];
    doc.sheets[0].pitchPlan!.slides.push({ id: "plan-hidden", topicId: "b2", customTitle: "HIDDEN_PLAN_SLIDE", hidden: true });

    // Even when hideNotes === false, hidden slides and their private assets must NEVER be leaked publicly!
    const publicAll = publicDocument(doc, false);
    expect(publicAll.sheets[0].pitchDeck?.slides.map((s) => s.slideId)).toEqual(["s1"]);
    expect(publicAll.sheets[0].pitchPlan?.slides.map((s) => s.id)).toEqual(["plan-1"]);
    expect(publicAll.sheets[0].pitchDeck?.qaBrief?.[0].relatedSlideIds).toEqual(["s1"]);
    expect(Object.keys(publicAll.assets)).toEqual(["visible-img"]);
    expect(JSON.stringify(publicAll)).not.toContain("INTERNAL_HIDDEN_SLIDE_SECRET");
    expect(JSON.stringify(publicAll)).not.toContain("HIDDEN_PLAN_SLIDE");
    expect(publicAll.sheets[0].pitchDeck?.intent?.goal).toBe("CONFIDENTIAL_INTERNAL_GOAL");

    // When hideNotes === true, internal deck.intent.goal & audience are also redacted
    const publicRedacted = publicDocument(doc, true);
    expect(publicRedacted.sheets[0].pitchDeck?.intent?.goal).toBeUndefined();
    expect(publicRedacted.sheets[0].pitchDeck?.intent?.audience).toBeUndefined();
    expect(publicRedacted.sheets[0].pitchDeck?.intent?.scenario).toBe("executive_briefing");

    // If ALL slides in a pitchDeck are hidden, omit pitchDeck altogether (valid PitchDeckV2 requires >= 1 slide)
    doc.sheets[0].pitchDeck!.slides[0].hidden = true;
    const allHidden = publicDocument(doc, false);
    expect(allHidden.sheets[0].pitchDeck).toBeUndefined();
    expect(Object.keys(allHidden.assets)).toEqual([]);
  });

  it("enforces pitch_outline per-minute rate limit, daily cap, exhausted Pro quota block, and fails closed on D1 error", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-07T12:00:10.000Z"));
    try {
      const doc = makeDocWithPrivatePitchData();
      const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "sheet-1"), 16_000);
      const intent = {
        scenario: "executive_briefing" as const,
        density: "balanced" as const,
        groundingMode: "map_only" as const,
        language: "en" as const,
      };
      const makeOutlineReq = () =>
        new Request(`${origin}/api/ai/stream`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({
            tier: "pro",
            intent: "pitch_outline",
            prompt: "",
            locale: "en",
            pitchPayload: { stage: "outline", intent, signalDigest },
          }),
        });
      const env = {
        ...platform.env,
        AUTH_ORIGIN: origin,
        SESSION_SECRET: "test-secret",
        AI_ALLOW_MOCK: "true",
        AI_PRO_DAILY_LIMIT: "2",
      } as unknown as Env;

      // 1. 6 calls within 1 minute succeed, 7th returns 429 RATE_LIMITED with Retry-After
      const jobs: Promise<unknown>[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await handleAi(makeOutlineReq(), env, "outline-rl-user", "/api/ai/stream", { waitUntil: (p) => { jobs.push(p); } });
        expect(res.status).toBe(200);
        await res.text();
      }
      await Promise.all(jobs);
      const seventh = await handleAi(makeOutlineReq(), env, "outline-rl-user", "/api/ai/stream");
      expect(seventh.status).toBe(429);
      expect(seventh.headers.get("Retry-After")).toBeTruthy();

      // 2. Daily cap (30/day) blocks even in a fresh minute
      const today = "2026-12-07";
      await env.DB.prepare(
        "INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('pitch_outline_daily:daily-cap-user', ?, 'pro', 30)",
      ).bind(today).run();
      const dailyBlocked = await handleAi(makeOutlineReq(), env, "daily-cap-user", "/api/ai/stream");
      expect(dailyBlocked.status).toBe(429);
      expect(await dailyBlocked.json()).toMatchObject({ code: "RATE_LIMITED" });

      // 3. Exhausted daily Pro quota blocks pitch_outline even though it costs 0 credits
      await env.DB.prepare(
        "INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('sub:exhausted-user', ?, 'pro', 2)",
      ).bind(today).run();
      const exhaustedRes = await handleAi(makeOutlineReq(), env, "exhausted-user", "/api/ai/stream");
      expect(exhaustedRes.status).toBe(429);

      // 4. D1 failure fails CLOSED with 503 instead of allowing free unlimited upstream calls
      const failingDb = {
        prepare() {
          return {
            bind() {
              return {
                first: async () => { throw new Error("D1 unavailable"); },
              };
            },
          };
        },
        batch: async () => { throw new Error("D1 unavailable"); },
      } as unknown as D1Database;
      const dbErrRes = await handleAi(makeOutlineReq(), { ...env, DB: failingDb } as Env, "dberr-user", "/api/ai/stream");
      expect(dbErrRes.status).toBe(503);
    } finally {
      vi.useRealTimers();
    }
  });

  it("normalizeRawPitchSlide and pitch_synthesize handle bad archetypes/blocks, missing headlines, invalid slides without shifting slots, out-of-range explicitIdx, and bad echoed outline intent", async () => {
    // 1. Missing headline is rejected instead of substituting fallbackId
    expect(normalizeRawPitchSlide({ headline: "   ", blocks: [] }, "slide-1")).toBeNull();

    // 2. Invalid archetype/scqaStage/footer/one-bad-block degrade gracefully while preserving valid blocks
    const repaired = normalizeRawPitchSlide(
      {
        headline: "Resilient Slide",
        archetype: "hallucinated-archetype",
        scqaStage: "bogus-stage",
        footerTakeaway: { invalid: true },
        blocks: [
          { kind: "unknown-block", id: "bad-1" },
          { kind: "callout", id: "good-1", tone: "thesis", label: "Thesis", content: { text: "Keep this block", epistemic: "synthesis", sourceRefs: [] } },
        ],
      },
      "slide-2",
      "bento-grid",
    );
    expect(repaired).not.toBeNull();
    expect(repaired!.archetype).toBe("bento-grid");
    expect(repaired!.scqaStage).toBeUndefined();
    expect(repaired!.footerTakeaway).toBeUndefined();
    expect(repaired!.blocks).toHaveLength(1);
    expect(repaired!.blocks[0].id).toBe("good-1");

    // 3. Real Pro LLM pitch_outline ignores malformed echoed `intent` and pitch_synthesize does not shift slots on invalid slides
    const doc = makeDocWithPrivatePitchData();
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "sheet-1"), 16_000);
    const intent = {
      scenario: "executive_briefing" as const,
      density: "balanced" as const,
      groundingMode: "map_only" as const,
      language: "en" as const,
    };

    const outlineModelJson = {
      deckTitle: "Japan Expansion",
      governingThought: "Sequence Compliance first.",
      intent: { scenario: "HALLUCINATED_SCENARIO" }, // must be overridden by validated payload.intent
      slides: [
        { slideId: "slide-1", order: 0, scqaStage: "cover", archetype: "hero-cover", headline: "Cover", objective: "Intro", sourceTopicIds: ["root"] },
        { slideId: "slide-2", order: 1, scqaStage: "answer", archetype: "executive-thesis", headline: "Thesis", objective: "Answer", sourceTopicIds: ["b1"] },
        { slideId: "slide-3", order: 2, scqaStage: "action", archetype: "risk-action-plan", headline: "Action", objective: "Act", sourceTopicIds: ["b2"] },
      ],
    };

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://pro-llm.test/v1",
      PRO_LLM_API_KEY: "test-key",
    } as unknown as Env;

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ output_text: JSON.stringify(outlineModelJson) })));
    const jobs: Promise<unknown>[] = [];
    const outlineRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ tier: "pro", intent: "pitch_outline", prompt: "", locale: "en", pitchPayload: { stage: "outline", intent, signalDigest } }),
      }),
      env,
      "pro-outline-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const outlineEvents = parseSseEvents(await outlineRes.text());
    await Promise.all(jobs);
    const emittedOutline = outlineEvents.find((e) => e.event === "pitch_outline")?.data as PitchOutline;
    expect(emittedOutline).toBeTruthy();
    expect(emittedOutline.intent).toEqual(intent);

    // 4. pitch_synthesize wrapped slides: slide 0 invalid (missing headline), slide 1 valid -> MUST emit at index 1 (NOT 0!)
    //    and out-of-range explicit index 99 in NDJSON is ignored.
    const wrappedJson = JSON.stringify({
      slides: [
        { headline: "   ", blocks: [] }, // invalid -> slot 0 consumed & skipped
        { headline: "Valid Second Slide", blocks: [], speakerNotes: { talkingPoints: [], caveatsAndSources: [] } }, // must map to index 1 ("slide-2")
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: wrappedJson })}\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    ));
    const synthRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline: emittedOutline },
        }),
      }),
      env,
      "pro-slot-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const synthEvents = parseSseEvents(await synthRes.text());
    await Promise.all(jobs);
    const slides = synthEvents.filter((e) => e.event === "pitch_slide").map((e) => e.data as { index: number; slide: PitchDeckV2["slides"][number] });
    expect(slides).toHaveLength(1);
    expect(slides[0].index).toBe(1);
    expect(slides[0].slide.slideId).toBe("slide-2");

    // 5. NDJSON with out-of-range explicit index (99) is dropped, while valid index 2 with startSlideIndex=2 succeeds
    const ndjsonPayload = [
      JSON.stringify({ type: "slide", index: 99, slide: { headline: "Out of range", blocks: [] } }),
      JSON.stringify({ type: "slide", index: 2, slide: { headline: "Action Slide", blocks: [] } }),
    ].join("\n") + "\n";
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: ndjsonPayload })}\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    ));
    const resumeRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline: emittedOutline, startSlideIndex: 2 },
        }),
      }),
      env,
      "pro-slot-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    const resumeEvents = parseSseEvents(await resumeRes.text());
    await Promise.all(jobs);
    const resumedSlides = resumeEvents.filter((e) => e.event === "pitch_slide").map((e) => e.data as { index: number; slide: PitchDeckV2["slides"][number] });
    expect(resumedSlides).toHaveLength(1);
    expect(resumedSlides[0].index).toBe(2);
    expect(resumedSlides[0].slide.slideId).toBe("slide-3");
  });

  it("does NOT refund Pro quota when client aborts AFTER substantive pitch_slide output was delivered", async () => {
    const doc = makeDocWithPrivatePitchData();
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "sheet-1"), 16_000);
    const intent = {
      scenario: "executive_briefing" as const,
      density: "balanced" as const,
      groundingMode: "map_only" as const,
      language: "en" as const,
    };
    const outline: PitchOutline = {
      deckTitle: "Abort Test",
      governingThought: "Test billing integrity.",
      intent,
      slides: [
        { slideId: "slide-1", order: 0, scqaStage: "cover", archetype: "hero-cover", headline: "Slide 1", objective: "Intro", sourceTopicIds: ["root"] },
        { slideId: "slide-2", order: 1, scqaStage: "action", archetype: "structured-list", headline: "Slide 2", objective: "Act", sourceTopicIds: ["b1"] },
      ],
    };

    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const upstreamStream = new ReadableStream<Uint8Array>({
      start(c) { streamController = c; },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(upstreamStream, { status: 200, headers: { "Content-Type": "text/event-stream" } })));

    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://pro-llm.test/v1",
      PRO_LLM_API_KEY: "test-key",
    } as unknown as Env;

    const jobs: Promise<unknown>[] = [];
    const clientAbort = new AbortController();
    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        signal: clientAbort.signal,
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline },
        }),
      }),
      env,
      "abort-after-slide-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const slide1Frame = JSON.stringify({
      type: "slide",
      index: 0,
      slide: { slideId: "slide-1", archetype: "hero-cover", headline: "Delivered Slide 1", blocks: [], speakerNotes: { talkingPoints: [], caveatsAndSources: [] } },
    });
    streamController.enqueue(
      encoder.encode(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: `${slide1Frame}\n` })}\n\n`),
    );

    let received = "";
    while (!received.includes("event: pitch_slide")) {
      const { done, value } = await reader.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    expect(received).toContain("Delivered Slide 1");

    // Client disconnects right after receiving slide 1 (before done) — quota MUST remain charged!
    clientAbort.abort();
    await reader.cancel();
    await Promise.all(jobs);

    const used = await env.DB.prepare(
      "SELECT COALESCE(SUM(request_count), 0) AS total FROM ai_usage_daily WHERE bucket_key = 'sub:abort-after-slide-user'",
    ).first<number>("total");
    expect(used).toBe(1);
  });

  it("Phase 2: publicDocument(doc, true) redacts private rationale fields on quadrant blocks without mutating input", () => {
    const doc = makeDocWithPrivatePitchData();
    doc.sheets[0].pitchDeck!.slides.push({
      slideId: "s-quad",
      archetype: "quadrant-2x2",
      headline: "Strategic Positioning Matrix",
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "quadrant",
          id: "q-block-1",
          xAxis: ["Low Effort", "High Effort"],
          yAxis: ["Low Impact", "High Impact"],
          quadrantLabels: ["Quick Wins", "Big Bets", "Fill-Ins", "Reconsider"],
          items: [
            {
              id: "qi-1",
              label: "Japan Localization",
              quadrant: "q1",
              rationale: {
                text: "Highest leverage unblock for enterprise sales.",
                epistemic: "placeholder",
                sourceRefs: [{ topicId: "b1-1" }],
                placeholderPrompt: "SECRET_QUADRANT_PLACEHOLDER",
                groundingWarning: "SECRET_QUADRANT_WARNING",
              },
            },
          ],
        },
      ],
      speakerNotes: {
        openingHook: "SECRET_QUAD_HOOK",
        talkingPoints: ["SECRET_QUAD_POINT"],
        caveatsAndSources: ["SECRET_QUAD_CAVEAT"],
      },
      sourceTopicIds: ["b1-1"],
      sourceHashes: {},
    });

    const before = JSON.stringify(doc);
    const redacted = publicDocument(doc, true);
    const redactedJson = JSON.stringify(redacted);

    expect(JSON.stringify(doc)).toBe(before);
    expect(redactedJson).not.toContain("SECRET_QUADRANT_PLACEHOLDER");
    expect(redactedJson).not.toContain("SECRET_QUADRANT_WARNING");
    expect(redactedJson).not.toContain("SECRET_QUAD_HOOK");
    expect(redactedJson).toContain("Japan Localization");
    expect(redactedJson).toContain("Highest leverage unblock for enterprise sales.");

    const unredacted = publicDocument(doc, false);
    const quadBlock = unredacted.sheets[0].pitchDeck?.slides[1].blocks[0];
    expect(quadBlock?.kind === "quadrant" ? quadBlock.items[0].rationale.placeholderPrompt : "").toBe(
      "SECRET_QUADRANT_PLACEHOLDER",
    );
  });

  it("Phase 2: pitch_research_gap works in mock mode, degrades gracefully without web search enabled (never 503), runs mandatory gateway search with PRO_WEB_SEARCH_REQUIRED=true, strips hallucinated URLs, and enforces 6/day limit", async () => {
    const doc = makeDocWithPrivatePitchData();
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "sheet-1"), 16_000);
    const intent = {
      scenario: "executive_briefing" as const,
      density: "balanced" as const,
      groundingMode: "map_only" as const,
      language: "en" as const,
    };

    const makeGapRequest = (maxSearches: 1 | 2 = 2) =>
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_research_gap",
          prompt: "",
          locale: "en",
          pitchPayload: {
            stage: "research_gap",
            intent,
            signalDigest,
            gapQuery: {
              slideId: "s1",
              blockId: "gap-callout",
              gapPrompt: "Japan SaaS enterprise localization benchmarks 2025",
              maxSearches,
            },
          },
        }),
      });

    // 1. Mock mode returns a deterministic pitch_gap_result with mock citation and zero network calls
    const jobs: Promise<unknown>[] = [];
    const mockEnv = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_ALLOW_MOCK: "true",
      AI_PRO_DAILY_LIMIT: "20",
    } as unknown as Env;
    const mockRes = await handleAi(makeGapRequest(1), mockEnv, "gap-mock-user", "/api/ai/stream", {
      waitUntil: (p) => { jobs.push(p); },
    });
    expect(mockRes.status).toBe(200);
    const mockEvents = parseSseEvents(await mockRes.text());
    await Promise.all(jobs);
    const mockGapEvent = mockEvents.find((e) => e.event === "pitch_gap_result")?.data as {
      usedWebSearch: boolean;
      citations: Array<{ url?: string }>;
    };
    expect(mockGapEvent?.usedWebSearch).toBe(true);
    expect(mockGapEvent?.citations[0]?.url).toMatch(/^https:\/\//);

    // 2. Real Pro mode WITHOUT TAVILY_API_KEY degrades gracefully (200 SSE pitch_gap_result, usedWebSearch: false, degradedReason: "unconfigured", NEVER 503!)
    const proNoTavilyEnv = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://pro-llm.test/v1",
      PRO_LLM_API_KEY: "test-key",
      AI_PRO_DAILY_LIMIT: "20",
    } as unknown as Env;
    const degradedRes = await handleAi(makeGapRequest(2), proNoTavilyEnv, "gap-degraded-user", "/api/ai/stream", {
      waitUntil: (p) => { jobs.push(p); },
    });
    expect(degradedRes.status).toBe(200);
    const degradedEvents = parseSseEvents(await degradedRes.text());
    await Promise.all(jobs);
    const degradedGap = degradedEvents.find((e) => e.event === "pitch_gap_result")?.data as {
      usedWebSearch: boolean;
      degradedReason?: string;
      epistemic: string;
      citations: unknown[];
    };
    expect(degradedGap).toMatchObject({
      usedWebSearch: false,
      degradedReason: "unconfigured",
      epistemic: "synthesis",
      citations: [],
    });

    // 3. Real Pro mode WITH PRO_WEB_SEARCH_REQUIRED=true: runs gateway search, strips hallucinated URLs, and enforces 6/day per-user limit
    let gatewaySearchCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.tool_choice === "required") {
          gatewaySearchCalls += 1;
          return Response.json({
            status: "completed",
            output: [
              { type: "web_search_call", status: "completed", action: { type: "search" } },
              {
                type: "message",
                content: [{
                  type: "output_text",
                  text: "Japanese enterprise SaaS adoption grew 24% YoY with localization cited by 71% of buyers.",
                  annotations: [{
                    type: "url_citation",
                    url: "https://official-saas.example.org/japan-2025",
                    title: "Japan SaaS Market Report 2025",
                  }],
                }],
              },
            ],
          });
        }
        // Upstream LLM returns 1 real citation URL + 1 hallucinated URL (which Worker MUST strip!)
        const llmPayload = {
          candidateText: "71% of Japanese enterprise SaaS buyers cite localization as a prerequisite.",
          epistemic: "source",
          citations: [
            {
              id: "web-1",
              sourceName: "Japan SaaS Market Report 2025",
              sourceKind: "search",
              url: "https://official-saas.example.org/japan-2025",
              quote: "localization cited by 71% of buyers",
            },
            {
              id: "web-hallucinated",
              sourceName: "Fake URL",
              sourceKind: "search",
              url: "https://invented-source.example.net/fake",
              quote: "invented",
            },
          ],
        };
        return Response.json({ output_text: JSON.stringify(llmPayload) });
      }),
    );

    const proSearchEnv = {
      ...proNoTavilyEnv,
      PRO_WEB_SEARCH_REQUIRED: "true",
    } as unknown as Env;

    const liveRes = await handleAi(makeGapRequest(2), proSearchEnv, "gap-quota-user", "/api/ai/stream", {
      waitUntil: (p) => { jobs.push(p); },
    });
    expect(liveRes.status).toBe(200);
    const liveEvents = parseSseEvents(await liveRes.text());
    await Promise.all(jobs);

    expect(gatewaySearchCalls).toBe(1);
    const liveGap = liveEvents.find((e) => e.event === "pitch_gap_result")?.data as {
      usedWebSearch: boolean;
      epistemic: string;
      citations: Array<{ url?: string }>;
    };
    expect(liveGap.usedWebSearch).toBe(true);
    expect(liveGap.epistemic).toBe("source");
    expect(liveGap.citations).toHaveLength(1);
    expect(liveGap.citations[0].url).toBe("https://official-saas.example.org/japan-2025");
    expect(liveGap.citations[0]).not.toHaveProperty("quote");
    expect(liveGap.citations[0]).not.toHaveProperty("locator");

    // Exhaust remaining 5 calls (total 6/day), then 7th MUST return 429 RATE_LIMITED with Retry-After
    for (let i = 0; i < 5; i++) {
      const r = await handleAi(makeGapRequest(1), proSearchEnv, "gap-quota-user", "/api/ai/stream", {
        waitUntil: (p) => { jobs.push(p); },
      });
      expect(r.status).toBe(200);
      await r.text();
    }
    await Promise.all(jobs);

    const seventh = await handleAi(makeGapRequest(1), proSearchEnv, "gap-quota-user", "/api/ai/stream");
    expect(seventh.status).toBe(429);
    expect(seventh.headers.get("Retry-After")).toBeTruthy();
    expect(await seventh.json()).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("Phase 2: mock pitch_outline and pitch_synthesize emit kpi-scorecard, split-insight-visual, quadrant-2x2, and evidence-quote slides when Stage 0 signals qualify", async () => {
    const optA = createTopic("opt-a", "Edge Worker", {
      properties: [
        { key: "Latency", value: "35ms", kind: "number" },
        { key: "Impact", value: "9/10", kind: "score" },
        { key: "Effort", value: "3/10", kind: "score" },
      ],
      provenance: {
        origin: "source",
        citations: [
          {
            id: "cit-edge",
            sourceName: "Cloudflare Perf Study",
            sourceKind: "web",
            locator: "2026-Q1",
            quote: "Edge Workers cut p95 latency to 35ms across APAC.",
          },
        ],
      },
    });
    const optB = createTopic("opt-b", "Regional VM", {
      properties: [
        { key: "Latency", value: "180ms", kind: "number" },
        { key: "Impact", value: "5/10", kind: "score" },
        { key: "Effort", value: "8/10", kind: "score" },
      ],
    });
    const root = createTopic("root", "Compute Platform Choice", {
      children: [optA, optB],
    });
    const doc = createDocument([createSheet("s-p2", "Compute Platform Choice", root)]);
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "s-p2"), 16_000);
    const intent = {
      scenario: "decision_review" as const,
      density: "balanced" as const,
      groundingMode: "map_only" as const,
      language: "en" as const,
    };
    const env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_ALLOW_MOCK: "true",
      AI_PRO_DAILY_LIMIT: "20",
    } as unknown as Env;

    const jobs: Promise<unknown>[] = [];
    const outlineRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_outline",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "outline", intent, signalDigest },
        }),
      }),
      env,
      "p2-mock-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(outlineRes.status).toBe(200);
    const outline = parseSseEvents(await outlineRes.text()).find((e) => e.event === "pitch_outline")!.data as PitchOutline;
    await Promise.all(jobs);

    const archetypes = outline.slides.map((s) => s.archetype);
    expect(archetypes).toContain("kpi-scorecard");
    expect(archetypes).toContain("split-insight-visual");
    expect(archetypes).toContain("quadrant-2x2");
    expect(archetypes).toContain("evidence-quote");

    const synthRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline },
        }),
      }),
      env,
      "p2-mock-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(synthRes.status).toBe(200);
    const slides = parseSseEvents(await synthRes.text())
      .filter((e) => e.event === "pitch_slide")
      .map((e) => (e.data as { slide: PitchDeckV2["slides"][number] }).slide);
    await Promise.all(jobs);

    expect(slides.some((s) => s.archetype === "kpi-scorecard" && s.blocks[0]?.kind === "cards")).toBe(true);
    expect(slides.some((s) => s.archetype === "split-insight-visual" && s.blocks.some((b) => b.kind === "visual-media" && b.mediaKind === "chart"))).toBe(true);
    expect(slides.some((s) => s.archetype === "quadrant-2x2" && s.blocks[0]?.kind === "quadrant")).toBe(true);
    expect(slides.some((s) => s.archetype === "evidence-quote" && s.blocks[0]?.kind === "quote")).toBe(true);
  });

  it("hardening: LinearJsonSlideScanner bounds oversized objects, single-slide fallback works, Pitch error strings localize to English, and per-user Tavily quota applies to pitch_research_gap", async () => {
    // 1. LinearJsonSlideScanner drops oversized object instead of buffering unboundedly and recovers on next valid object
    const boundedScanner = new LinearJsonSlideScanner({ maxObjectChars: 64, maxTotalChars: 1024 });
    const hugeObj = `{"headline":"${"x".repeat(120)}"}\n{"headline":"Valid small slide","blocks":[]}`;
    const frames = boundedScanner.push(hugeObj);
    expect(frames).toHaveLength(1);
    expect(JSON.parse(frames[0].json)).toMatchObject({ headline: "Valid small slide" });

    // 2. Single-slide JSON fallback in consumePitchTokenStream (when stream emits a single raw slide inside code fences)
    const root = createTopic("root", "Single Slide Test", {
      children: [createTopic("b1", "Branch 1")],
    });
    const doc = createDocument([createSheet("s-single", "Single Slide Test", root)]);
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "s-single"), 8_000);
    const singleOutline: PitchOutline = {
      deckTitle: "Single Slide Test",
      governingThought: "Verify single slide fallback.",
      intent: { scenario: "executive_briefing", density: "concise_exec", groundingMode: "map_only", language: "ja" },
      slides: [
        {
          slideId: "slide-1",
          order: 0,
          scqaStage: "answer",
          archetype: "structured-list",
          headline: "Fallback headline",
          objective: "Test fallback",
          sourceTopicIds: ["root"],
        },
      ],
    };
    async function* singleSlideTokens(): AsyncIterable<string> {
      // Emit malformed brace noise before a single slide wrapped in fences to exercise fallback
      yield "```json\n";
      yield JSON.stringify({
        type: "slide",
        index: 0,
        slide: {
          slideId: "slide-1",
          archetype: "structured-list",
          headline: "Recovered single slide",
          headlineEpistemic: "synthesis",
          blocks: [],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["root"],
          sourceHashes: {},
        },
      });
      yield "\n```";
    }
    const emitted: Array<{ event: string; data: unknown }> = [];
    const lifetime = { signal: new AbortController().signal, onText: () => {} };
    await consumePitchTokenStream(
      singleSlideTokens(),
      {
        tier: "pro",
        intent: "pitch_synthesize",
        prompt: "",
        locale: "en",
        targetTopicId: "root",
        pitchPayload: {
          stage: "synthesize",
          intent: singleOutline.intent,
          signalDigest,
          outline: singleOutline,
        },
      },
      (event, data) => emitted.push({ event, data }),
      lifetime,
    );
    expect(emitted.some((e) => e.event === "pitch_slide")).toBe(true);
    expect(emitted.find((e) => e.event === "done")?.data).toMatchObject({
      summary: expect.stringContaining("Synthesized 1"),
    });

    // 3. Non-Chinese locales (e.g. ja) get English degraded fallback instead of Chinese
    const degradedJa = buildDegradedPitchGapResult(
      {
        tier: "pro",
        intent: "pitch_research_gap",
        prompt: "",
        targetTopicId: "root",
        pitchPayload: {
          stage: "research_gap",
          intent: { scenario: "decision_review", density: "balanced", groundingMode: "opt_in_web", language: "ja" },
          signalDigest,
          gapQuery: { slideId: "slide-1", gapPrompt: "Benchmark 2026" },
        },
      },
      "quota_reached",
    );
    expect(degradedJa.caveat).toContain("Web search quota");

    // 4. Pitch error messages localize cleanly to English via error-i18n.ts
    expect(localizeWorkerError("无效的演示生成请求参数（pitchPayload）。", "en")).toContain("pitchPayload");
    expect(localizeWorkerError("演示生成意图与 stage 参数不匹配。", "en")).toContain("stage");
    expect(localizeWorkerError("今日演示故事板生成次数已达上限，明天自动重置。", "en")).toContain("storyboard");
    expect(localizeWorkerError("演示故事板生成过于频繁，请稍后再试。", "en")).toContain("storyboard");
    expect(localizeWorkerError("今日演示证据缺口联网核验次数已达上限（6 次/日），明天自动重置。", "en")).toContain("6/day");

    // 5. pitch_research_gap gracefully degrades when PRO_WEB_SEARCH_REQUIRED is not enabled
    const noSearchEnv = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      AI_PRO_DAILY_LIMIT: "20",
      PRO_LLM_API_KEY: "test-pro-key",
      PRO_LLM_BASE_URL: "https://llm.test/v1",
      PRO_WEB_SEARCH_REQUIRED: "false",
    } as unknown as Env;

    const subject = "gap-unconfigured-test";
    const fetchMock = vi.fn(async () => new Response("should not call upstream", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const jobs: Promise<unknown>[] = [];
    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_research_gap",
          prompt: "",
          locale: "en",
          pitchPayload: {
            stage: "research_gap",
            intent: { scenario: "decision_review", density: "balanced", groundingMode: "opt_in_web", language: "en" },
            signalDigest,
            gapQuery: { slideId: "slide-1", gapPrompt: "Market size 2026", maxSearches: 1 },
          },
        }),
      }),
      noSearchEnv,
      subject,
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());
    await Promise.all(jobs);
    const gapEv = events.find((e) => e.event === "pitch_gap_result")?.data as { degradedReason?: string; usedWebSearch?: boolean };
    expect(gapEv?.usedWebSearch).toBe(false);
    expect(gapEv?.degradedReason).toBe("unconfigured");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enriches pitch_synthesize with verified web search + image search when opt_in_web is enabled, strips hallucinated imageUrls, and emits pitch_web_context", async () => {
    const doc = makeDocWithPrivatePitchData();
    const signalDigest = serializePitchSignalDigest(extractPitchSignals(doc, "sheet-1"), 16_000);
    const intent = {
      scenario: "teaching_explainer" as const,
      density: "balanced" as const,
      groundingMode: "opt_in_web" as const,
      language: "en" as const,
    };
    const outline: PitchOutline = {
      deckTitle: "Japan Expansion Visual Tour",
      governingThought: "Ground every visual slide with verified imagery.",
      intent,
      slides: [
        { slideId: "slide-1", order: 0, scqaStage: "cover", archetype: "hero-cover", headline: "Japan Expansion", objective: "Cover", sourceTopicIds: ["root"] },
        { slideId: "slide-2", order: 1, scqaStage: "evidence", archetype: "bento-grid", headline: "Key Pillars", objective: "Cards", sourceTopicIds: ["b1"] },
      ],
    };

    const verifiedImg1 = "https://upload.wikimedia.org/wikipedia/commons/tokyo-tower.jpg";
    const verifiedImg2 = "https://upload.wikimedia.org/wikipedia/commons/kyoto-shrine.jpg";
    const verifiedPage = "https://en.wikipedia.org/wiki/Tokyo";
    const hallucinatedImg = "https://evil.example/fabricated.jpg";

    const ndjsonSlides = [
      JSON.stringify({
        type: "slide",
        index: 0,
        slide: {
          slideId: "slide-1",
          archetype: "hero-cover",
          headline: "Japan Expansion Visual Tour",
          headlineEpistemic: "source",
          blocks: [
            {
              kind: "cards",
              id: "c-meta",
              items: [{ id: "m1", title: "2 Pillars", body: { text: "Scope", epistemic: "source", sourceRefs: [{ topicId: "root" }] } }],
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["root"],
          sourceHashes: {},
        },
      }),
      JSON.stringify({
        type: "slide",
        index: 1,
        slide: {
          slideId: "slide-2",
          archetype: "bento-grid",
          headline: "Key Pillars",
          headlineEpistemic: "source",
          blocks: [
            {
              kind: "cards",
              id: "c-pillars",
              items: [
                {
                  id: "p1",
                  title: "Kyoto Shrine",
                  imageUrl: verifiedImg2,
                  body: { text: "Verified image kept", epistemic: "source", sourceRefs: [{ topicId: "b1" }] },
                },
                {
                  id: "p2",
                  title: "Hallucinated Card",
                  imageUrl: hallucinatedImg,
                  body: { text: "Unverified URL stripped", epistemic: "synthesis", sourceRefs: [{ topicId: "b1" }] },
                },
              ],
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["b1"],
          sourceHashes: {},
        },
      }),
    ].join("\n") + "\n";

    let capturedSynthesisInput = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: unknown[]; input?: string };
        // Search call via web_search_preview
        if (Array.isArray(body.tools) && body.tools.length > 0) {
          return Response.json({
            status: "completed",
            output: [
              {
                type: "web_search_call",
                status: "completed",
                action: {
                  type: "search",
                  sources: [
                    {
                      url: verifiedPage,
                      title: "Tokyo Overview",
                      snippet: "Tokyo has 23 special wards.",
                      images: [
                        { image_url: verifiedImg1, source_url: verifiedPage, title: "Tokyo Tower Japan Expansion" },
                        { image_url: verifiedImg2, source_url: verifiedPage, title: "Kyoto Shrine" },
                      ],
                    },
                  ],
                },
              },
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: "Tokyo serves as Japan's commercial hub with 23 special wards.",
                    annotations: [{ type: "url_citation", url: verifiedPage, title: "Tokyo Overview" }],
                  },
                ],
              },
            ],
          });
        }
        // Main synthesis LLM call
        capturedSynthesisInput = String(body.input ?? "");
        return new Response(
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: ndjsonSlides })}\n\n`,
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );

    const searchEnv = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "test-secret",
      PRO_LLM_BASE_URL: "https://pro-llm.test/v1",
      PRO_LLM_API_KEY: "test-key",
      PRO_LLM_MODEL: "gpt-test",
      PRO_WEB_SEARCH_REQUIRED: "true",
    } as unknown as Env;

    const jobs: Promise<unknown>[] = [];
    const res = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          tier: "pro",
          intent: "pitch_synthesize",
          prompt: "",
          locale: "en",
          pitchPayload: { stage: "synthesize", intent, signalDigest, outline },
        }),
      }),
      searchEnv,
      "pitch-web-media-user",
      "/api/ai/stream",
      { waitUntil: (p) => { jobs.push(p); } },
    );
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());
    await Promise.all(jobs);

    // Synthesis prompt received verified images and research brief
    expect(capturedSynthesisInput).toContain("<verified_search_images>");
    expect(capturedSynthesisInput).toContain(verifiedImg1);
    expect(capturedSynthesisInput).toContain("<web_research_brief>");

    // Worker emitted pitch_web_context with sources + verified images
    const webCtxEv = events.find((e) => e.event === "pitch_web_context")?.data as {
      sources: Array<{ url: string }>;
      images: Array<{ imageUrl: string }>;
      researchBrief?: string;
    };
    expect(webCtxEv).toBeDefined();
    expect(webCtxEv.sources.some((s) => s.url === verifiedPage)).toBe(true);
    expect(webCtxEv.images.map((i) => i.imageUrl)).toEqual([verifiedImg1, verifiedImg2]);

    const emittedSlides = events
      .filter((e) => e.event === "pitch_slide")
      .map((e) => (e.data as { slide: PitchDeckV2["slides"][number] }).slide);
    expect(emittedSlides).toHaveLength(2);

    // Hero cover automatically received an unused verified image via fallback when LLM omitted visual-media
    const heroMedia = emittedSlides[0].blocks.find((b) => b.kind === "visual-media");
    expect(heroMedia).toBeDefined();
    if (heroMedia?.kind === "visual-media") {
      expect(heroMedia.imageUrl).toBe(verifiedImg1);
    }

    // Bento cards kept verified imageUrl and stripped hallucinated imageUrl
    const cardsBlk = emittedSlides[1].blocks[0];
    expect(cardsBlk.kind).toBe("cards");
    if (cardsBlk.kind === "cards") {
      expect(cardsBlk.items[0].imageUrl).toBe(verifiedImg2);
      expect(cardsBlk.items[1].imageUrl).toBeUndefined();
    }
  });
});
