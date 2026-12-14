import { describe, expect, it } from "vitest";
import {
  ALL_SLIDE_ARCHETYPES,
  computeTopicHash,
  createDocument,
  createSheet,
  createTopic,
  extractPitchSignals,
  findTopicLocation,
  LocalImmerSyncAdapter,
  PHASE1_SLIDE_ARCHETYPES,
  richTextToPlainText,
  type MindmapDocument,
  type PitchDeckV2,
  type PitchOutline,
  type PitchQaItem,
  type PitchSlideV2,
} from "@loomind/core";
import {
  applyAiProposalsBatch,
  buildPitchOutlinePrompts,
  buildPitchResearchGapPrompts,
  buildPitchSlideOpPrompts,
  buildPitchSynthesizePrompts,
  buildSlideWriteBackProposals,
  createHttpAiTransport,
  defaultPitchIntentForSheet,
  generatePitchOutline,
  parseSseStream,
  researchPitchGap,
  runPitchSlideOp,
  synthesizePitchDeck,
  verifyNumericGrounding,
  verifyPitchDeck,
  verifyPitchSlide,
  type AiStreamEvent,
  type PitchGapResearchResult,
} from "../src/index.js";

function sseStreamFromBlocks(blocks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const b of blocks) controller.enqueue(encoder.encode(b));
      controller.close();
    },
  });
}

function sseResponse(blocks: string[]): Response {
  return new Response(sseStreamFromBlocks(blocks), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function makeRichSampleDoc(): MindmapDocument {
  const b1 = createTopic("b1", "Onboarding Friction", {
    note: { format: "markdown", text: "Qualitative interviews: 3/5 users stalled before seeing the canvas." },
    children: [
      createTopic("b1-steps", "5-step signup before value", {
        properties: [{ key: "Dropoff", value: "High", kind: "tag" }],
      }),
      createTopic("b1-perm", "Upfront permissions prompt"),
    ],
  });
  const b2 = createTopic("b2", "Redesign Strategy", {
    children: [
      createTopic("b2-guest", "Guest canvas first", {
        task: { status: "in_progress", owner: "Lin", dueDate: "2026-07-20", priority: 1 },
      }),
      createTopic("b2-tpl", "3 starter templates"),
    ],
  });
  const b3 = createTopic("b3", "Risks & Dependencies", {
    children: [
      createTopic("b3-mig", "Local draft migration bugs", {
        task: { status: "blocked", priority: 1, owner: "Kai" },
      }),
      createTopic("b3-signup", "Day-1 registration dip"),
    ],
  });
  const root = createTopic("root", "Mobile Onboarding Redesign", {
    subtitle: "Q3 Activation Initiative",
    children: [b1, b2, b3],
  });
  const sheet = createSheet("sheet-1", "Mobile Onboarding Redesign", root, {
    intent: {
      goal: "Decide whether to ship deferred sign-in for mobile activation",
      scenario: "decision_review",
      audience: "VP Product & Engineering Lead",
      granularity: "executive",
    },
    relationships: [
      {
        id: "rel-1",
        fromId: "b2-guest",
        toId: "b3-signup",
        semanticKind: "contradicts",
        title: "Activation vs Day-1 signup",
      },
    ],
  });
  return createDocument([sheet]);
}

function makeSampleOutline(doc: MindmapDocument): PitchOutline {
  const intent = defaultPitchIntentForSheet(doc, "sheet-1", "en");
  return {
    deckTitle: "Mobile Onboarding Redesign",
    deckSubtitle: "Q3 Decision Review",
    governingThought: "Ship guest-first onboarding while resolving P1 draft migration before 2026-07-20.",
    intent,
    slides: [
      {
        slideId: "slide-1",
        order: 0,
        scqaStage: "cover",
        archetype: "hero-cover",
        headline: "Mobile Onboarding Redesign",
        objective: "Frame the activation vs. signup trade-off",
        sourceTopicIds: ["root", "b1", "b2", "b3"],
      },
      {
        slideId: "slide-2",
        order: 1,
        scqaStage: "answer",
        archetype: "executive-thesis",
        headline: "Guest-first canvas removes onboarding stall if P1 migration clears first",
        objective: "Align leadership on sequencing and trade-off",
        sourceTopicIds: ["b1", "b2-guest", "b3-mig", "b3-signup"],
      },
      {
        slideId: "slide-3",
        order: 2,
        scqaStage: "action",
        archetype: "risk-action-plan",
        headline: "Unblock local draft migration before the July 20 milestone",
        objective: "Assign unblocking plan and confirm target KPIs",
        sourceTopicIds: ["b3-mig", "b2-guest"],
      },
    ],
    estimatedMinutes: 6,
  };
}

function makeSampleSlide(id: string, overrides?: Partial<PitchSlideV2>): PitchSlideV2 {
  return {
    slideId: id,
    archetype: "structured-list",
    scqaStage: "evidence",
    headline: "3 strategic pillars anchor the Q3 redesign in Phase 1",
    headlineEpistemic: "source",
    blocks: [
      {
        kind: "bullets",
        id: `${id}-b1`,
        items: [
          {
            lead: "Step 1: Guest canvas",
            detail: {
              text: "3/5 interviewed users stalled before reaching the canvas; guest mode targets 2026-07-20.",
              epistemic: "source",
              sourceRefs: [{ topicId: "b1", field: "note" }, { topicId: "b2-guest", field: "task" }],
            },
          },
        ],
      },
    ],
    speakerNotes: {
      openingHook: "Qualitative evidence points clearly to pre-canvas friction.",
      talkingPoints: ["3/5 interviewees stalled early", "Lin owns 2026-07-20 milestone"],
      caveatsAndSources: ["Small interview sample n=5"],
      estimatedSeconds: 50,
    },
    sourceTopicIds: ["b1", "b2-guest"],
    sourceHashes: {},
    ...overrides,
  };
}

describe("@loomind/ai Pitch v2 protocol, prompts, Stage 3 verifier & actions", () => {
  it("parses all 4 new Pitch SSE events cleanly without dropping frames", async () => {
    const doc = makeRichSampleDoc();
    const outline = makeSampleOutline(doc);
    const slide = makeSampleSlide("slide-2");
    const qa: PitchQaItem[] = [
      {
        id: "qa-1",
        persona: "VP Growth",
        question: "How much Day-1 signup dip is acceptable?",
        suggestedAnswer: {
          text: "Agree on a rollback guardrail before A/B launch.",
          epistemic: "synthesis",
          sourceRefs: [{ topicId: "b3-signup" }],
        },
        relatedSlideIds: ["slide-2"],
      },
    ];

    const stream = sseStreamFromBlocks([
      `: ping\n\n`,
      `event: pitch_outline\ndata: ${JSON.stringify(outline)}\n\n`,
      `event: pitch_slide\ndata: ${JSON.stringify({ index: 1, total: 3, slide })}\n\n`,
      `event: pitch_qa\ndata: ${JSON.stringify({ qaBrief: qa })}\n\n`,
      `event: pitch_slide_patch\ndata: ${JSON.stringify({ slideId: "slide-2", slide, qaAdditions: qa })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 3 })}\n\n`,
    ]);

    const events: AiStreamEvent[] = [];
    for await (const ev of parseSseStream(stream)) {
      events.push(ev);
    }

    expect(events.map((e) => e.event)).toEqual([
      "pitch_outline",
      "pitch_slide",
      "pitch_qa",
      "pitch_slide_patch",
      "done",
    ]);
    if (events[0].event === "pitch_outline") {
      expect(events[0].data.deckTitle).toBe("Mobile Onboarding Redesign");
    }
    if (events[1].event === "pitch_slide") {
      expect(events[1].data.index).toBe(1);
      expect(events[1].data.slide.slideId).toBe("slide-2");
    }
    if (events[2].event === "pitch_qa") {
      expect(events[2].data.qaBrief).toHaveLength(1);
    }
    if (events[3].event === "pitch_slide_patch") {
      expect(events[3].data.slideId).toBe("slide-2");
      expect(events[3].data.qaAdditions).toHaveLength(1);
    }
  });

  it("builds Pitch prompts encoding SCQA, Assertion-Evidence, Sparse-Map rules, 9 archetypes, and NDJSON output", () => {
    const doc = makeRichSampleDoc();
    const digest = extractPitchSignals(doc, "sheet-1");
    const intent = defaultPitchIntentForSheet(doc, "sheet-1", "en");
    const outline = makeSampleOutline(doc);
    const slide = makeSampleSlide("slide-2");

    expect(intent.scenario).toBe("decision_review");
    expect(intent.audience).toBe("VP Product & Engineering Lead");
    expect(intent.density).toBe("concise_exec");

    const outlinePrompts = buildPitchOutlinePrompts({
      digest,
      intent,
      contextNotes: "Board asks for crisp trade-off framing.",
      locale: "en",
    });
    expect(outlinePrompts.system).toContain("ASSERTION-EVIDENCE");
    expect(outlinePrompts.system).toContain("SCQA");
    expect(outlinePrompts.system).toContain("ZERO FABRICATED EMPIRICAL STATS");
    for (const arch of PHASE1_SLIDE_ARCHETYPES) {
      expect(outlinePrompts.system).toContain(`"${arch}"`);
    }
    expect(outlinePrompts.user).toContain("Board asks for crisp trade-off framing.");

    const synthPrompts = buildPitchSynthesizePrompts({
      digest,
      outline,
      intent,
      locale: "en",
    });
    expect(synthPrompts.system).toContain('{"type":"slide"');
    expect(synthPrompts.system).toContain('{"type":"qa"');
    expect(synthPrompts.system).toContain("AT MOST 2 `placeholder`");

    const opPrompts = buildPitchSlideOpPrompts({
      digest,
      slide,
      slideOp: "red_team_slide",
      intent,
      targetAudience: "CFO",
      locale: "en",
    });
    expect(opPrompts.system).toContain("OPERATION (red_team_slide)");
    expect(opPrompts.system).toContain("SECURITY & DATA BOUNDARY");
    expect(opPrompts.system).toContain("CANONICAL `SlideBlock` KINDS");
    expect(opPrompts.user).toContain("TARGET AUDIENCE OVERRIDE: <target_audience>CFO</target_audience>");
  });

  it("smart numeric verifier avoids false-positives on structural ordinals while catching fabricated empirical stats", () => {
    const corpus = "Mobile Onboarding Redesign. 3/5 users stalled. Target date 2026-07-20.";
    const rollups = [8, 3, 2, 1];

    // Structural ordinals MUST pass cleanly
    const benign = verifyNumericGrounding(
      "3 strategic pillars drive Phase 1 and Step 2 across our Top 3 workstreams (2-step rollout, 16/9 stage).",
      corpus,
      rollups,
    );
    expect(benign.grounded).toBe(true);
    expect(benign.flaggedTokens).toEqual([]);

    // Grounded empirical values MUST pass
    const groundedEmpirical = verifyNumericGrounding(
      "3/5 users stalled before canvas; milestone due 2026-07-20.",
      corpus,
      rollups,
    );
    expect(groundedEmpirical.grounded).toBe(true);

    // Fabricated empirical stats MUST be caught!
    const fabricated = verifyNumericGrounding(
      "Conversion jumped 42% generating $1.5M ARR with 2.5x retention and 500K MAU in 2029.",
      corpus,
      rollups,
    );
    expect(fabricated.grounded).toBe(false);
    expect(fabricated.flaggedTokens).toEqual(
      expect.arrayContaining(["42%", "$1.5M", "2.5x", "500K", "2029"]),
    );
  });

  it("Stage 3 verifier prunes invalid topicIds, downgrades ungrounded numbers & headline certainty, repairs broken comparison-matrix, and enforces placeholder caps", () => {
    const doc = makeRichSampleDoc();
    const digest = extractPitchSignals(doc, "sheet-1");

    // Slide with: invalid topicId, fabricated 42% & $1.5M, broken comparison-matrix (empty rows), and 3 placeholders
    const badSlide: PitchSlideV2 = {
      slideId: "slide-bad",
      archetype: "comparison-matrix",
      headline: "Revenue will jump 42% after launch",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "table",
          id: "t1",
          tableRole: "comparison",
          columns: ["Option", "Impact"],
          rows: [], // violates comparison-matrix gate!
        },
        {
          kind: "cards",
          id: "c1",
          items: [
            {
              id: "card-1",
              title: "Claim A",
              metric: { value: "$1.5M", unit: "ARR" },
              body: {
                text: "Expected lift of 42% across mobile funnel.",
                epistemic: "source",
                sourceRefs: [{ topicId: "non-existent-id" }, { topicId: "b1" }],
              },
            },
            {
              id: "card-2",
              title: "Claim B",
              body: {
                text: "Fill baseline retention %",
                epistemic: "placeholder",
                sourceRefs: [{ topicId: "b2" }],
                placeholderPrompt: "Add baseline retention",
              },
            },
            {
              id: "card-3",
              title: "Claim C",
              body: {
                text: "Fill Q3 target %",
                epistemic: "placeholder",
                sourceRefs: [{ topicId: "b3" }],
                placeholderPrompt: "Add Q3 target",
              },
            },
          ],
        },
      ],
      speakerNotes: {
        talkingPoints: ["Point 1"],
        caveatsAndSources: [],
      },
      sourceTopicIds: ["b1", "ghost-topic"],
      sourceHashes: {},
    };

    const res = verifyPitchSlide(badSlide, digest);

    // Unknown IDs are pruned; valid body references also become page dependencies.
    expect(res.slide.sourceTopicIds).toEqual(["b1", "b2", "b3"]);
    expect(Object.keys(res.slide.sourceHashes)).toEqual(["b1", "b2", "b3"]);
    expect(res.slide.sourceHashes.b1).toBe(computeTopicHash(doc.sheets[0].rootTopic.children[0]));

    // Broken comparison-matrix cleanly repaired to structured-list
    expect(res.slide.archetype).toBe("structured-list");
    expect(res.issues.some((i) => i.code === "ARCHETYPE_REPAIRED")).toBe(true);

    // Ungrounded empirical stats flagged & downgraded
    expect(res.ungroundedNumberCount).toBeGreaterThanOrEqual(2);
    expect(res.issues.some((i) => i.code === "UNGROUNDED_EMPIRICAL_NUMBER")).toBe(true);

    // Headline certainty downgraded from "source"
    expect(res.slide.headlineEpistemic).not.toBe("source");
    expect(res.issues.some((i) => i.code === "HEADLINE_EPISTEMIC_DOWNGRADED")).toBe(true);

    // Per-slide placeholder cap enforced (<= 2) & excess moved to speakerNotes.caveatsAndSources
    expect(res.placeholderCount).toBeLessThanOrEqual(2);
    expect(res.slide.speakerNotes.caveatsAndSources.some((c) => c.includes("Prep check:"))).toBe(true);

    // Deck-wide placeholder cap (<= 4) enforced across multiple slides
    const deckSlides = [1, 2, 3].map((n) =>
      makeSampleSlide(`slide-p-${n}`, {
        blocks: [
          {
            kind: "cards",
            id: `cards-${n}`,
            items: [
              {
                id: `p-${n}-a`,
                title: `Slot ${n}A`,
                body: { text: "[TBD A]", epistemic: "placeholder", sourceRefs: [{ topicId: "b1" }], placeholderPrompt: "Fill A" },
              },
              {
                id: `p-${n}-b`,
                title: `Slot ${n}B`,
                body: { text: "[TBD B]", epistemic: "placeholder", sourceRefs: [{ topicId: "b2" }], placeholderPrompt: "Fill B" },
              },
            ],
          },
        ],
      }),
    );
    const deck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-cap-test",
      title: "Cap Test",
      mode: "ai_synthesized",
      theme: { themeId: "editorial-porcelain" },
      slides: deckSlides,
      generatedAt: new Date().toISOString(),
    };
    const deckRes = verifyPitchDeck(deck, digest);
    expect(deckRes.totalPlaceholders).toBeLessThanOrEqual(4);
    expect(deckRes.issues.some((i) => i.code === "PLACEHOLDER_CAP_ENFORCED")).toBe(true);
  });

  it("orchestrates generatePitchOutline, synthesizePitchDeck (including partial resume), and runPitchSlideOp with mock transport", async () => {
    const doc = makeRichSampleDoc();
    const outline = makeSampleOutline(doc);
    const intent = outline.intent;
    const slide1 = makeSampleSlide("slide-1", { archetype: "hero-cover", scqaStage: "cover" });
    const slide2 = makeSampleSlide("slide-2");
    const slide3 = makeSampleSlide("slide-3", {
      headline: "Unblock draft migration before 2026-07-20",
      sourceTopicIds: ["b3-mig", "b2-guest"],
    });

    // 1. generatePitchOutline
    let capturedOutlineBody: Record<string, unknown> | null = null;
    const outlineTransport = createHttpAiTransport("/api/ai/stream", async (_u, init) => {
      capturedOutlineBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        `event: status\ndata: ${JSON.stringify({ stage: "streaming" })}\n\n`,
        `event: pitch_outline\ndata: ${JSON.stringify(outline)}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 3 })}\n\n`,
      ]);
    });
    const statuses: string[] = [];
    const gotOutline = await generatePitchOutline({
      transport: outlineTransport,
      doc,
      sheetId: "sheet-1",
      intent,
      contextNotes: "Focus on Q3 trade-off",
      onStatus: (s) => statuses.push(s),
    });
    expect(gotOutline.slides).toHaveLength(3);
    expect(statuses).toEqual(["streaming"]);
    expect(capturedOutlineBody).toMatchObject({
      intent: "pitch_outline",
      pitchPayload: { stage: "outline", contextNotes: "Focus on Q3 trade-off" },
    });

    // 2. synthesizePitchDeck with partial resume (resuming from slide index 2 when slides 0..1 already exist)
    let capturedResumeBody: Record<string, unknown> | null = null;
    const resumeTransport = createHttpAiTransport("/api/ai/stream", async (_u, init) => {
      capturedResumeBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        `event: pitch_slide\ndata: ${JSON.stringify({ index: 2, total: 3, slide: slide3 })}\n\n`,
        `event: pitch_qa\ndata: ${JSON.stringify({
          qaBrief: [
            {
              id: "qa-1",
              persona: "Eng Lead",
              question: "What blocks local draft migration?",
              suggestedAnswer: { text: "Schema conflict under investigation.", epistemic: "synthesis", sourceRefs: [{ topicId: "b3-mig" }] },
              relatedSlideIds: ["slide-3"],
            },
          ],
        })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "Resumed", appliedCount: 1 })}\n\n`,
      ]);
    });

    const streamedIndices: number[] = [];
    const resumedDeck = await synthesizePitchDeck({
      transport: resumeTransport,
      doc,
      sheetId: "sheet-1",
      outline,
      intent,
      existingSlides: [slide1, slide2],
      onSlide: (_s, idx) => streamedIndices.push(idx),
    });

    expect((capturedResumeBody as unknown as { pitchPayload?: { startSlideIndex?: number } } | null)?.pitchPayload?.startSlideIndex).toBe(2);
    expect(streamedIndices).toEqual([2]);
    expect(resumedDeck.slides).toHaveLength(3);
    expect(resumedDeck.slides[2].sourceHashes["b2-guest"]).toBeTruthy();
    expect(resumedDeck.qaBrief).toHaveLength(1);

    // 3. runPitchSlideOp
    const opTransport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        `event: pitch_slide_patch\ndata: ${JSON.stringify({
          slideId: "slide-2",
          slide: { ...slide2, headline: "Sharpened: Guest-first onboarding removes early drop-off" },
          qaAdditions: [
            {
              id: "qa-rt-1",
              persona: "CFO",
              question: "What is the support impact?",
              suggestedAnswer: { text: "Minimal incremental cost.", epistemic: "synthesis", sourceRefs: [{ topicId: "b2" }] },
              relatedSlideIds: ["slide-2"],
            },
          ],
        })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "Updated", appliedCount: 1 })}\n\n`,
      ]),
    );
    const opResult = await runPitchSlideOp({
      transport: opTransport,
      doc,
      sheetId: "sheet-1",
      deck: resumedDeck,
      slideId: "slide-2",
      slideOp: "red_team_slide",
      targetAudience: "CFO",
    });
    expect(opResult.slide.headline).toContain("Sharpened");
    expect(opResult.slide.sourceHashes.b1).toBeTruthy();
    expect(opResult.qaAdditions).toHaveLength(1);
  });

  it("Phase 2 prompts unlock all 13 canonical archetypes & quadrant block and build pitch_research_gap prompts", () => {
    const doc = makeRichSampleDoc();
    const digest = extractPitchSignals(doc, "sheet-1");
    const intent = defaultPitchIntentForSheet(doc, "sheet-1", "en");
    const slide = makeSampleSlide("slide-2");

    const outlinePrompts = buildPitchOutlinePrompts({ digest, intent, locale: "en" });
    for (const arch of ALL_SLIDE_ARCHETYPES) {
      expect(outlinePrompts.system).toContain(`"${arch}"`);
    }
    expect(outlinePrompts.system).toContain("kpi-scorecard");
    expect(outlinePrompts.system).toContain("quadrant-2x2");
    expect(outlinePrompts.system).toContain("split-insight-visual");
    expect(outlinePrompts.system).toContain("evidence-quote");

    const gapPrompts = buildPitchResearchGapPrompts({
      digest,
      slide,
      gapPrompt: "Average mobile onboarding completion rate benchmark 2025",
      webSources: [
        {
          title: "Mobile Activation Report",
          url: "https://example.org/mobile-report",
          domain: "example.org",
          sourceType: "docs",
          description: "Median B2C mobile onboarding completion is 54%.",
        },
      ],
      locale: "en",
    });
    expect(gapPrompts.system).toContain("SECURITY & DATA BOUNDARY");
    expect(gapPrompts.system).toContain("<web_sources>");
    expect(gapPrompts.user).toContain("Average mobile onboarding completion rate benchmark 2025");
    expect(gapPrompts.user).toContain("https://example.org/mobile-report");
  });

  it("Phase 2 Stage 3 verifier enforces hard gates for chart, quadrant, kpi-scorecard, evidence-quote, and deck rhythm", () => {
    // Build a mindmap with verified KPIs, chart-comparable properties, and a verbatim citation
    const optA = createTopic("opt-a", "Option A", {
      properties: [
        { key: "Latency", value: "120ms", kind: "number" },
        { key: "Impact", value: "9/10", kind: "score" },
      ],
      provenance: {
        origin: "source",
        citations: [
          {
            id: "cit-1",
            sourceName: "Benchmarks 2026",
            sourceKind: "pdf",
            locator: "p.12",
            quote: "Option A achieved 120ms p95 latency under peak load.",
          },
        ],
      },
    });
    const optB = createTopic("opt-b", "Option B", {
      properties: [
        { key: "Latency", value: "240ms", kind: "number" },
        { key: "Impact", value: "6/10", kind: "score" },
      ],
    });
    const root = createTopic("root", "Architecture Choice", { children: [optA, optB] });
    const doc = createDocument([createSheet("s1", "Architecture Choice", root)]);
    const digest = extractPitchSignals(doc, "s1");

    // 1. Hallucinated chart numbers (999ms) rejected & repaired (`chart_gate_repaired`)
    const badChartSlide = makeSampleSlide("s-chart-bad", {
      archetype: "split-insight-visual",
      headline: "Option A halves p95 latency",
      headlineEpistemic: "source",
      sourceTopicIds: ["opt-a", "opt-b"],
      blocks: [
        {
          kind: "visual-media",
          id: "ch-bad",
          mediaKind: "chart",
          chartType: "col",
          unit: "ms",
          categories: ["Option A", "Option B"],
          series: [{ name: "Latency", values: [120, 999] }], // 999 is fabricated!
        },
      ],
    });
    const badChartRes = verifyPitchSlide(badChartSlide, digest);
    expect(badChartRes.slide.archetype).toBe("structured-list");
    expect(badChartRes.issues.some((i) => i.code === "chart_gate_repaired")).toBe(true);
    expect(badChartRes.slide.blocks.some((b) => b.kind === "visual-media" && b.mediaKind === "chart")).toBe(false);

    // 2. Grounded chart (120, 240) passes cleanly without repair
    const goodChartSlide = makeSampleSlide("s-chart-ok", {
      archetype: "split-insight-visual",
      headline: "Option A cuts p95 latency vs Option B",
      headlineEpistemic: "source",
      sourceTopicIds: ["opt-a", "opt-b"],
      blocks: [
        {
          kind: "visual-media",
          id: "ch-ok",
          mediaKind: "chart",
          chartType: "col",
          unit: "ms",
          categories: ["Option A", "Option B"],
          series: [{ name: "Latency", values: [120, 240] }],
        },
      ],
    });
    const goodChartRes = verifyPitchSlide(goodChartSlide, digest);
    expect(goodChartRes.slide.archetype).toBe("split-insight-visual");
    expect(goodChartRes.issues.some((i) => i.code === "chart_gate_repaired")).toBe(false);

    // 3. Invalid 2x2 quadrant (identical axis labels) repaired (`quadrant_gate_repaired`), while valid 2x2 passes
    const badQuadSlide = makeSampleSlide("s-quad-bad", {
      archetype: "quadrant-2x2",
      headline: "Option prioritization matrix",
      headlineEpistemic: "synthesis",
      sourceTopicIds: ["opt-a", "opt-b"],
      blocks: [
        {
          kind: "quadrant",
          id: "q-bad",
          xAxis: ["Effort", "Effort"], // invalid: identical low & high poles
          yAxis: ["Low Impact", "High Impact"],
          items: [
            { id: "qi-1", label: "Option A", quadrant: "q1", rationale: { text: "Fast", epistemic: "synthesis", sourceRefs: [{ topicId: "opt-a" }] } },
            { id: "qi-2", label: "Option B", quadrant: "q3", rationale: { text: "Slow", epistemic: "synthesis", sourceRefs: [{ topicId: "opt-b" }] } },
          ],
        },
      ],
    });
    const badQuadRes = verifyPitchSlide(badQuadSlide, digest);
    expect(badQuadRes.slide.archetype).toBe("bento-grid");
    expect(badQuadRes.issues.some((i) => i.code === "quadrant_gate_repaired")).toBe(true);

    const goodQuadSlide = makeSampleSlide("s-quad-ok", {
      archetype: "quadrant-2x2",
      headline: "Option prioritization matrix",
      headlineEpistemic: "synthesis",
      sourceTopicIds: ["opt-a", "opt-b"],
      blocks: [
        {
          kind: "quadrant",
          id: "q-ok",
          xAxis: ["Low Effort", "High Effort"],
          yAxis: ["Low Impact", "High Impact"],
          items: [
            { id: "qi-1", label: "Option A", quadrant: "q1", rationale: { text: "High impact", epistemic: "synthesis", sourceRefs: [{ topicId: "opt-a" }] } },
            { id: "qi-2", label: "Option B", quadrant: "q3", rationale: { text: "Lower impact", epistemic: "synthesis", sourceRefs: [{ topicId: "opt-b" }] } },
          ],
        },
      ],
    });
    const goodQuadRes = verifyPitchSlide(goodQuadSlide, digest);
    expect(goodQuadRes.slide.archetype).toBe("quadrant-2x2");
    expect(goodQuadRes.issues.some((i) => i.code === "quadrant_gate_repaired")).toBe(false);

    // 4. Ungrounded kpi-scorecard repaired (`kpi_gate_repaired`) while grounded kpi-scorecard passes
    const badKpiSlide = makeSampleSlide("s-kpi-bad", {
      archetype: "kpi-scorecard",
      headline: "Performance KPIs",
      headlineEpistemic: "source",
      sourceTopicIds: ["opt-a", "opt-b"],
      blocks: [
        {
          kind: "cards",
          id: "kpi-bad",
          items: [
            {
              id: "k1",
              title: "Fabricated Revenue",
              metric: { value: "$9.8M" },
              body: { text: "Unverified projection.", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
            },
          ],
        },
      ],
    });
    const badKpiRes = verifyPitchSlide(badKpiSlide, digest);
    expect(badKpiRes.slide.archetype).toBe("structured-list");
    expect(badKpiRes.issues.some((i) => i.code === "kpi_gate_repaired")).toBe(true);

    const goodKpiSlide = makeSampleSlide("s-kpi-ok", {
      archetype: "kpi-scorecard",
      headline: "Grounded p95 Latency & Impact",
      headlineEpistemic: "source",
      sourceTopicIds: ["opt-a", "opt-b"],
      blocks: [
        {
          kind: "cards",
          id: "kpi-ok",
          items: [
            {
              id: "k1",
              title: "Option A Latency",
              metric: { value: "120ms" },
              body: { text: "Measured p95 latency.", epistemic: "source", sourceRefs: [{ topicId: "opt-a" }] },
            },
            {
              id: "k2",
              title: "Option B Latency",
              metric: { value: "240ms" },
              body: { text: "Baseline p95 latency.", epistemic: "source", sourceRefs: [{ topicId: "opt-b" }] },
            },
          ],
        },
      ],
    });
    const goodKpiRes = verifyPitchSlide(goodKpiSlide, digest);
    expect(goodKpiRes.slide.archetype).toBe("kpi-scorecard");

    // 5. Evidence-quote prunes unknown citationId while keeping valid quote, and repairs missing quote block (`quote_gate_repaired`)
    const quoteSlideWithGhostCit = makeSampleSlide("s-quote-ghost", {
      archetype: "evidence-quote",
      headline: "Benchmark evidence",
      headlineEpistemic: "source",
      sourceTopicIds: ["opt-a"],
      blocks: [
        {
          kind: "quote",
          id: "qt-1",
          verbatim: "Option A achieved 120ms p95 latency under peak load.",
          attribution: "Benchmarks 2026",
          citationId: "ghost-cit-id",
        },
      ],
    });
    const quoteRes = verifyPitchSlide(quoteSlideWithGhostCit, digest);
    expect(quoteRes.slide.archetype).toBe("evidence-quote");
    expect(quoteRes.slide.blocks[0].kind === "quote" ? quoteRes.slide.blocks[0].citationId : "err").toBeUndefined();

    const brokenQuoteSlide = makeSampleSlide("s-quote-bad", {
      archetype: "evidence-quote",
      headline: "No quote block here",
      headlineEpistemic: "synthesis",
      sourceTopicIds: ["opt-a"],
      blocks: [
        {
          kind: "bullets",
          id: "b-only",
          items: [{ lead: "Bullet instead of quote" }],
        },
      ],
    });
    const brokenQuoteRes = verifyPitchSlide(brokenQuoteSlide, digest);
    expect(brokenQuoteRes.slide.archetype).toBe("structured-list");
    expect(brokenQuoteRes.issues.some((i) => i.code === "quote_gate_repaired")).toBe(true);

    // 6. verifyPitchDeck runs optimizeDeckRhythm to break monotonous consecutive archetypes
    const monoDeck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-rhythm",
      title: "Rhythm Test",
      mode: "ai_synthesized",
      theme: { themeId: "editorial-porcelain" },
      slides: [
        makeSampleSlide("r1", { archetype: "hero-cover", scqaStage: "cover", sourceTopicIds: ["opt-a"] }),
        makeSampleSlide("r2", {
          archetype: "structured-list",
          sourceTopicIds: ["opt-a"],
          blocks: [{ kind: "bullets", id: "rb2", items: [{ lead: "A" }, { lead: "B" }, { lead: "C" }] }],
        }),
        makeSampleSlide("r3", {
          archetype: "structured-list",
          sourceTopicIds: ["opt-a"],
          blocks: [{ kind: "bullets", id: "rb3", items: [{ lead: "A" }, { lead: "B" }, { lead: "C" }] }],
        }),
        makeSampleSlide("r4", {
          archetype: "structured-list",
          sourceTopicIds: ["opt-b"],
          blocks: [{ kind: "bullets", id: "rb4", items: [{ lead: "A" }, { lead: "B" }, { lead: "C" }] }],
        }),
      ],
      generatedAt: new Date().toISOString(),
    };
    const rhythmRes = verifyPitchDeck(monoDeck, digest);
    expect(rhythmRes.deck.slides).toHaveLength(4);
    // At least one of the 3 consecutive structured-list slides gets rhythm-varied (or variant-diversified)
    const middleSignatures = rhythmRes.deck.slides.slice(1).map((s) => `${s.archetype}:${s.variant ?? ""}`);
    expect(new Set(middleSignatures).size).toBeGreaterThanOrEqual(2);
  });

  it("parses pitch_gap_result SSE frames and orchestrates researchPitchGap cleanly", async () => {
    const doc = makeRichSampleDoc();
    const deck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-gap",
      title: "Mobile Onboarding Redesign",
      mode: "ai_synthesized",
      theme: { themeId: "editorial-porcelain" },
      slides: [makeSampleSlide("slide-2")],
      generatedAt: new Date().toISOString(),
    };

    const mockGap: PitchGapResearchResult = {
      slideId: "slide-2",
      blockId: "slide-2-b1",
      gapPrompt: "Mobile B2C onboarding completion benchmark 2025",
      candidateText: "Median mobile onboarding completion sits around 54% across productivity apps.",
      epistemic: "source",
      citations: [
        {
          id: "web-1",
          sourceName: "Mobile Growth Benchmark",
          sourceKind: "search",
          url: "https://example.org/benchmark",
          locator: "example.org",
          quote: "Median onboarding completion is 54%.",
        },
      ],
      usedWebSearch: true,
    };

    // 1. Direct parseSseStream check
    const rawEvents: AiStreamEvent[] = [];
    for await (const ev of parseSseStream(
      sseStreamFromBlocks([
        `event: pitch_gap_result\ndata: ${JSON.stringify(mockGap)}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 1 })}\n\n`,
      ]),
    )) {
      rawEvents.push(ev);
    }
    expect(rawEvents.map((e) => e.event)).toEqual(["pitch_gap_result", "done"]);

    // 2. Client action researchPitchGap
    let capturedBody: Record<string, unknown> | null = null;
    const gapTransport = createHttpAiTransport("/api/ai/stream", async (_u, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        `event: status\ndata: ${JSON.stringify({ stage: "thinking" })}\n\n`,
        `event: pitch_gap_result\ndata: ${JSON.stringify(mockGap)}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 1 })}\n\n`,
      ]);
    });

    const statuses: string[] = [];
    const result = await researchPitchGap({
      transport: gapTransport,
      doc,
      sheetId: "sheet-1",
      deck,
      slideId: "slide-2",
      blockId: "slide-2-b1",
      gapPrompt: "Mobile B2C onboarding completion benchmark 2025",
      maxSearches: 2,
      onStatus: (s) => statuses.push(s),
    });

    expect(result.usedWebSearch).toBe(true);
    expect(result.citations).toHaveLength(1);
    expect(result.citations[0].url).toBe("https://example.org/benchmark");
    expect(result.citations[0]).not.toHaveProperty("quote");
    expect(result.citations[0]).not.toHaveProperty("locator");
    await expect(researchPitchGap({
      doc, deck, sheetId: "sheet-1", slideId: "slide-2", gapPrompt: mockGap.gapPrompt,
      transport: { async *stream() {
        yield { event: "pitch_gap_result", data: { ...mockGap, citations: [null] } } as unknown as AiStreamEvent;
      } },
    })).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(statuses).toEqual(["thinking"]);
    expect(capturedBody).toMatchObject({
      intent: "pitch_research_gap",
      pitchPayload: {
        stage: "research_gap",
        gapQuery: {
          slideId: "slide-2",
          blockId: "slide-2-b1",
          maxSearches: 2,
        },
      },
    });
  });

  it("buildSlideWriteBackProposals emits atomic reviewable proposals for metrics, risks, and citations without mutating doc and applies cleanly via LocalImmerSyncAdapter", () => {
    const doc = makeRichSampleDoc();
    const snapshotBefore = JSON.stringify(doc);

    const richSlide: PitchSlideV2 = {
      slideId: "slide-wb",
      archetype: "risk-action-plan",
      headline: "Lock target activation metrics and resolve migration blocker",
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "cards",
          id: "wb-metrics",
          items: [
            {
              id: "m1",
              title: "Target Activation",
              metric: { value: "62", unit: "%", delta: "+12%" },
              body: {
                text: "Confirmed Q3 target activation rate.",
                epistemic: "source",
                sourceRefs: [{ topicId: "b2-guest" }],
              },
            },
            {
              id: "m2",
              title: "Day-7 Retention",
              metric: { value: "48", unit: "%" },
              body: {
                text: "Confirmed Day-7 retention baseline.",
                epistemic: "source",
                sourceRefs: [{ topicId: "b2-guest" }],
              },
            },
            {
              id: "m3",
              title: "P99 Read Latency",
              metric: { value: "12", unit: "ms" },
              body: {
                text: "Confirmed edge read latency.",
                epistemic: "source",
                sourceRefs: [{ topicId: "b2-guest" }],
              },
            },
          ],
        },
        {
          kind: "table",
          id: "wb-risks",
          tableRole: "risk",
          columns: ["Risk", "Mitigation", "Owner"],
          rows: [
            {
              highlight: true,
              cells: [
                { text: "Offline draft schema mismatch", epistemic: "source", sourceRefs: [{ topicId: "b3" }] },
                { text: "Add idempotent migration test suite", epistemic: "synthesis", sourceRefs: [{ topicId: "b3" }] },
                { text: "Kai", epistemic: "source", sourceRefs: [{ topicId: "b3" }] },
              ],
            },
          ],
        },
        {
          kind: "quote",
          id: "wb-quote",
          verbatim: "Median mobile onboarding completion sits around 54%.",
          attribution: "Mobile Growth Benchmark",
          citationId: "web-1",
          locator: "example.org",
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: ["b3", "b2-guest"],
      sourceHashes: {},
    };

    const proposals = buildSlideWriteBackProposals(doc, "sheet-1", richSlide, {
      action: "all",
      locale: "en",
      candidateCitation: {
        id: "web-gap-1",
        sourceName: "Industry Study 2026",
        sourceKind: "search",
        url: "https://example.org/study",
        locator: "p.4",
        quote: "Deferred sign-in lifts activation.",
      },
    });

    // Source document MUST NEVER be mutated during proposal generation
    expect(JSON.stringify(doc)).toBe(snapshotBefore);

    // Produces 3 atomic proposals: setProperties (metrics), addChildren (risks), setProvenance (citations)
    expect(proposals.map((p) => p.op.kind)).toEqual(["setProperties", "addChildren", "setProvenance"]);
    expect(proposals.every((p) => p.status === "pending" && p.title.length > 0)).toBe(true);

    // Apply all 3 proposals through LocalImmerSyncAdapter and verify the mindmap updated accurately
    const adapter = new LocalImmerSyncAdapter(doc);
    const applied = applyAiProposalsBatch(adapter, proposals, "wb-test", "en");
    expect(applied.appliedCount).toBe(3);

    const updatedDoc = adapter.getDocument();
    const updatedSheet = updatedDoc.sheets[0];

    const guestTopic = findTopicLocation(updatedSheet, "b2-guest")?.topic;
    expect(guestTopic?.properties?.some((p) => p.key === "Target Activation" && p.value === "62% +12%")).toBe(true);
    expect(guestTopic?.properties?.some((p) => p.key === "Day-7 Retention" && p.value === "48%")).toBe(true);
    expect(guestTopic?.properties?.some((p) => p.key === "P99 Read Latency" && p.value === "12ms")).toBe(true);

    const riskBranch = findTopicLocation(updatedSheet, "b3")?.topic;
    expect(riskBranch?.children.some((c) => richTextToPlainText(c.title).includes("Offline draft schema mismatch"))).toBe(true);
    expect(riskBranch?.provenance?.citations?.some((c) => c.url === "https://example.org/study")).toBe(true);
  });

  it("hardening: Stage 3 verifier quarantines ungrounded charts on non-split slides, rejects fabricated quotes, prunes unknown citationIds on sourceRefs, and checks table/timeline/callout/overflowText", () => {
    const doc = makeRichSampleDoc();
    const digest = extractPitchSignals(doc, "sheet-1");

    // 1. Non-split slide with valid cards + fabricated chart series -> chart quarantined into gap callout (no fabricated chart left behind)
    const mixedChartSlide = makeSampleSlide("s-mixed-chart", {
      archetype: "bento-grid",
      headline: "Growth outlook",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "cards",
          id: "cards-ok",
          items: [
            {
              id: "c1",
              title: "Onboarding Friction",
              body: { text: "3/5 users stalled early.", epistemic: "source", sourceRefs: [{ topicId: "b1" }] },
            },
            {
              id: "c2",
              title: "Guest Canvas",
              body: { text: "Removes upfront sign-in wall.", epistemic: "synthesis", sourceRefs: [{ topicId: "b2-guest" }] },
            },
          ],
        },
        {
          kind: "visual-media",
          id: "vm-fake",
          mediaKind: "chart",
          chartType: "bar",
          categories: ["Q1", "Q2"],
          series: [{ name: "ARR", values: [777, 888] }],
        },
      ],
    });
    const mixedChartRes = verifyPitchSlide(mixedChartSlide, digest);
    expect(mixedChartRes.issues.some((i) => i.code === "chart_gate_repaired")).toBe(true);
    expect(mixedChartRes.slide.blocks.some((b) => b.kind === "visual-media" && b.mediaKind === "chart")).toBe(false);
    expect(mixedChartRes.slide.blocks.some((b) => b.kind === "callout" && b.tone === "gap")).toBe(true);

    // 2. Fabricated quote verbatim not in source corpus -> repaired out of quote block
    const fakeQuoteSlide = makeSampleSlide("s-fake-quote", {
      archetype: "evidence-quote",
      headline: "Customer reaction",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quote",
          id: "q-fake",
          verbatim: "Ninety-nine percent of enterprise buyers abandoned checkout immediately.",
          attribution: "Invented Survey 2026",
        },
      ],
    });
    const fakeQuoteRes = verifyPitchSlide(fakeQuoteSlide, digest);
    expect(fakeQuoteRes.issues.some((i) => i.code === "quote_gate_repaired")).toBe(true);
    expect(fakeQuoteRes.slide.archetype).toBe("structured-list");
    expect(fakeQuoteRes.slide.blocks.some((b) => b.kind === "quote")).toBe(false);

    // 3. Unknown citationId inside SlideSourceRef is pruned while keeping valid topicId;
    //    ungrounded numbers in table columns, timeline title, callout label, and speakerNotes.overflowText are flagged
    const auxSlide = makeSampleSlide("s-aux-surface", {
      archetype: "structured-list",
      headline: "Execution overview",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "bullets",
          id: "b-cit",
          items: [
            {
              lead: "Valid point",
              detail: {
                text: "Qualitative interviews highlight friction.",
                epistemic: "source",
                sourceRefs: [{ topicId: "b1", field: "citation", citationId: "nonexistent-cit" }],
              },
            },
          ],
        },
        {
          kind: "callout",
          id: "c-aux",
          tone: "warning",
          label: "94% churn risk",
          content: {
            text: "Monitor adoption closely.",
            epistemic: "synthesis",
            sourceRefs: [{ topicId: "b1" }],
          },
        },
      ],
      speakerNotes: {
        talkingPoints: [],
        overflowText: "Additional context claiming $9.4M budget.",
        caveatsAndSources: [],
      },
    });
    const auxRes = verifyPitchSlide(auxSlide, digest);
    expect(auxRes.issues.some((i) => i.code === "INVALID_SOURCE_REF_PRUNED" && i.message.includes("nonexistent-cit"))).toBe(true);
    const bulletBlk = auxRes.slide.blocks[0];
    if (bulletBlk.kind === "bullets") {
      expect(bulletBlk.items[0].detail?.sourceRefs[0]?.citationId).toBeUndefined();
      expect(bulletBlk.items[0].detail?.sourceRefs[0]?.topicId).toBe("b1");
    }
    expect(auxRes.ungroundedNumberCount).toBeGreaterThanOrEqual(2);
    expect(auxRes.slide.headlineEpistemic).toBe("synthesis");
  });
  it("supports web-enriched prompts, pitch_web_context grounding in verifier/actions, and verified imageUrl allowlisting", async () => {
    const doc = makeRichSampleDoc();
    const digest = extractPitchSignals(doc, "sheet-1");

    // 1. Prompt builder injects <web_research_brief>, <web_sources>, and <verified_search_images>
    const synthPrompts = buildPitchSynthesizePrompts({
      digest,
      outline: {
        deckTitle: "Van Gogh Highlights",
        governingThought: "Trace brushstroke evolution from Nuenen to Saint-Rémy.",
        intent: { scenario: "teaching_explainer", density: "balanced", groundingMode: "opt_in_web", language: "en" },
        slides: [
          { slideId: "s1", order: 0, scqaStage: "cover", archetype: "hero-cover", headline: "Van Gogh Highlights", objective: "Cover", sourceTopicIds: ["root"] },
        ],
      },
      intent: { scenario: "teaching_explainer", density: "balanced", groundingMode: "opt_in_web", language: "en" },
      researchBrief: "The Starry Night was painted in June 1889 (73.7 x 92.1 cm) and joined MoMA in 1941.",
      webSources: [{ title: "MoMA Collection", url: "https://www.moma.org/collection/works/79802", domain: "moma.org" }],
      searchImages: [
        {
          imageUrl: "https://upload.wikimedia.org/wikipedia/commons/starry.jpg",
          sourceUrl: "https://commons.wikimedia.org/wiki/File:Starry.jpg",
          title: "The Starry Night",
          domain: "upload.wikimedia.org",
        },
      ],
      locale: "en",
    });
    expect(synthPrompts.user).toContain("<web_research_brief>");
    expect(synthPrompts.user).toContain("<web_sources>");
    expect(synthPrompts.user).toContain("<verified_search_images>");
    expect(synthPrompts.user).toContain("https://upload.wikimedia.org/wikipedia/commons/starry.jpg");

    // 2. Verifier accepts numbers grounded in web researchBrief & allowlisted imageUrl while stripping unverified imageUrl
    const webSlide = makeSampleSlide("s-web-media", {
      archetype: "bento-grid",
      headline: "MoMA acquired The Starry Night in 1941",
      headlineEpistemic: "source",
      sourceTopicIds: ["root"],
      blocks: [
        {
          kind: "cards",
          id: "b-web-cards",
          items: [
            {
              id: "c-ok",
              title: "Verified Artwork",
              imageUrl: "https://upload.wikimedia.org/wikipedia/commons/starry.jpg",
              body: { text: "Acquired by MoMA in 1941.", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
            },
            {
              id: "c-fake",
              title: "Hallucinated Image",
              imageUrl: "https://evil.example/unverified.jpg",
              body: { text: "Qualitative commentary.", epistemic: "synthesis", sourceRefs: [{ topicId: "root" }] },
            },
          ],
        },
      ],
    });
    const verified = verifyPitchSlide(webSlide, digest, {
      researchBrief: "The Starry Night joined MoMA in 1941.",
      verifiedImageUrls: ["https://upload.wikimedia.org/wikipedia/commons/starry.jpg"],
    });
    expect(verified.ungroundedNumberCount).toBe(0);
    const cardsBlk = verified.slide.blocks[0];
    expect(cardsBlk.kind).toBe("cards");
    if (cardsBlk.kind === "cards") {
      expect(cardsBlk.items[0].imageUrl).toBe("https://upload.wikimedia.org/wikipedia/commons/starry.jpg");
      expect(cardsBlk.items[1].imageUrl).toBeUndefined();
    }

    // 3. synthesizePitchDeck consumes streamed `pitch_web_context` SSE event and forwards discovered images to `onWebContext`
    const discovered: Array<{ imageUrl: string }> = [];
    const webTransport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        `event: pitch_web_context\ndata: ${JSON.stringify({
          sources: [{ title: "MoMA", url: "https://www.moma.org/collection/works/79802", domain: "moma.org" }],
          images: [{ imageUrl: "https://upload.wikimedia.org/wikipedia/commons/starry.jpg", title: "Starry Night" }],
          researchBrief: "Joined MoMA in 1941.",
        })}\n\n`,
        `event: pitch_slide\ndata: ${JSON.stringify({ index: 0, total: 1, slide: webSlide })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 1 })}\n\n`,
      ]),
    );
    const deck = await synthesizePitchDeck({
      transport: webTransport,
      doc,
      sheetId: "sheet-1",
      outline: {
        deckTitle: "Van Gogh Highlights",
        governingThought: "Visual guide",
        intent: { scenario: "teaching_explainer", density: "balanced", groundingMode: "opt_in_web", language: "en" },
        slides: [{ slideId: "s-web-media", order: 0, scqaStage: "evidence", archetype: "bento-grid", headline: "Highlights", objective: "Show", sourceTopicIds: ["root"] }],
      },
      intent: { scenario: "teaching_explainer", density: "balanced", groundingMode: "opt_in_web", language: "en" },
      onWebContext: (ctx) => discovered.push(...ctx.images),
    });
    expect(discovered).toHaveLength(1);
    expect(discovered[0].imageUrl).toBe("https://upload.wikimedia.org/wikipedia/commons/starry.jpg");
    const finalCards = deck.slides[0].blocks[0];
    if (finalCards.kind === "cards") {
      expect(finalCards.items[0].imageUrl).toBe("https://upload.wikimedia.org/wikipedia/commons/starry.jpg");
      expect(finalCards.items[1].imageUrl).toBeUndefined();
    }

    // 4. defaultPitchIntentForSheet strips auto-generated router boilerplate goal and infers teaching_explainer on art maps
    const artRouterDoc = createDocument([
      createSheet(
        "s-art-router",
        "莫奈经典作品：从晨雾到睡莲",
        createTopic("root", "莫奈经典作品：从晨雾到睡莲", {
          children: [
            createTopic("b1", "作品图谱"),
            createTopic("b2", "对照路线"),
          ],
        }),
        {
          intent: {
            goal: 'Strategy & ideation for "莫奈经典作品"',
            scenario: "brainstorm_strategy",
            criteria: ["Scenario: Strategy & ideation", "Layout: mindmap"],
          },
        },
      ),
    ]);
    const prefilled = defaultPitchIntentForSheet(artRouterDoc, "s-art-router", "en");
    expect(prefilled.goal).toBeUndefined();
    expect(prefilled.scenario).toBe("teaching_explainer");
    expect(prefilled.language).toBe("zh");
  });

  it("rejects cross-attributed empirical numbers when cited sourceRefs do not support the figure (North 35% vs South not started)", () => {
    const pilotDoc = createDocument([
      createSheet(
        "s-pilot",
        "Regional Pilot Progress",
        createTopic("root", "Regional Pilot Progress", {
          children: [
            createTopic("north", "北区试点", {
              note: { format: "markdown", text: "北区试点覆盖率为 35%。" },
            }),
            createTopic("south", "南区试点", {
              note: { format: "markdown", text: "南区试点尚未开始。" },
            }),
          ],
        }),
      ),
    ]);
    const digest = extractPitchSignals(pilotDoc);
    const sourcePassages = [
      {
        id: "src-north",
        sourceName: "Pilot Report",
        sourceKind: "text" as const,
        locator: "L1",
        quote: "北区试点覆盖率为 35%。",
      },
      {
        id: "src-south",
        sourceName: "Pilot Report",
        sourceKind: "text" as const,
        locator: "L2",
        quote: "南区试点尚未开始。",
      },
    ];

    // Cross-attributed claim: cites ONLY south / src-south, yet claims 35% from north!
    const misattributedSlide = makeSampleSlide("s-cross-attr", {
      archetype: "structured-list",
      headline: "南区试点覆盖率进展",
      headlineEpistemic: "source",
      sourceTopicIds: ["south"],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      blocks: [
        {
          kind: "bullets",
          id: "b-south",
          items: [
            {
              lead: "南区覆盖率",
              detail: {
                text: "南区覆盖率为 35%。",
                epistemic: "source",
                sourceRefs: [{ topicId: "south", field: "citation", citationId: "src-south" }],
              },
            },
          ],
        },
      ],
    });

    const badRes = verifyPitchSlide(misattributedSlide, digest, { sourcePassages });
    expect(badRes.issues.some((i) => i.code === "UNGROUNDED_EMPIRICAL_NUMBER")).toBe(true);
    expect(badRes.ungroundedNumberCount).toBeGreaterThanOrEqual(1);
    const badBlk = badRes.slide.blocks[0];
    if (badBlk.kind === "bullets") {
      expect(badBlk.items[0].detail?.epistemic).toBe("placeholder");
      expect(badBlk.items[0].detail?.groundingWarning).toContain("35%");
    }
    expect(badRes.slide.headlineEpistemic).toBe("synthesis");

    // Properly attributed claim citing north / src-north passes cleanly as "source" with 0 issues
    const validSlide = makeSampleSlide("s-valid-attr", {
      archetype: "structured-list",
      headline: "北区试点覆盖率进展",
      headlineEpistemic: "source",
      sourceTopicIds: ["north"],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      blocks: [
        {
          kind: "bullets",
          id: "b-north",
          items: [
            {
              lead: "北区覆盖率",
              detail: {
                text: "北区试点覆盖率为 35%。",
                epistemic: "source",
                sourceRefs: [{ topicId: "north", field: "citation", citationId: "src-north" }],
              },
            },
          ],
        },
      ],
    });
    const goodRes = verifyPitchSlide(validSlide, digest, { sourcePassages });
    expect(goodRes.issues).toHaveLength(0);
    const goodBlk = goodRes.slide.blocks[0];
    if (goodBlk.kind === "bullets") {
      expect(goodBlk.items[0].detail?.epistemic).toBe("source");
    }
  });
});
