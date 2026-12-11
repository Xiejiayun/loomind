import { describe, expect, it } from "vitest";
import {
  ALL_SLIDE_ARCHETYPES,
  applyMindmapCommand,
  compileSmartPitchDeck,
  computeDeckLayout,
  computeDeckStaleness,
  computeSlideLayout,
  computeTopicHash,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  extractComparableChartCandidates,
  extractKpiCandidates,
  extractPitchSignals,
  extractQuadrantCandidates,
  getExportFidelityReport,
  getPitchDeckByteUsage,
  getPresentationTheme,
  guardStalePitchSlidesForDelivery,
  importLoomindBackup,
  inspectPitchExportReadiness,
  isWithinPitchDeckByteBudget,
  MindmapDocumentSchema,
  optimizeDeckRhythm,
  PITCH_DECK_MAX_JSON_BYTES,
  PITCH_MIN_BODY_FONT_PT,
  PITCH_STAGE_HEIGHT_IN,
  PITCH_STAGE_HEIGHT_PX,
  PITCH_STAGE_WIDTH_IN,
  PITCH_STAGE_WIDTH_PX,
  PITCH_THEME_LIST,
  PITCH_THEMES,
  PitchDeckV2Schema,
  PitchOutlineSchema,
  QuadrantSlideBlockSchema,
  relativeLuminance,
  renderSubtreeToSvg,
  safeParseMindmapDocument,
  scoreDeckRhythm,
  serializePitchSignalDigest,
  type MindmapDocument,
  type PitchDeckV2,
  type PitchOutline,
  type PitchSlideV2,
  type QuadrantSlideBlock,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

function buildRichEnterpriseDoc(): MindmapDocument {
  const root = createTopic("root", "Q3 Onboarding Redesign", {
    subtitle: "Eliminating first-screen drop-off via guest canvas",
    children: [
      createTopic("b-timeline", "Rollout Roadmap", {
        structure: "timeline",
        children: [
          createTopic("t-m1", "Phase 1: Guest Canvas", {
            task: { status: "done", owner: "Maya", dueDate: "2026-07-05", progress: 100 },
            children: [createTopic("t-m1a", "Instant local canvas")],
          }),
          createTopic("t-m2", "Phase 2: Deferred Sign-in", {
            task: { status: "in_progress", owner: "Lin", dueDate: "2026-07-20", progress: 60 },
            children: [createTopic("t-m2a", "Save-to-cloud prompt")],
          }),
          createTopic("t-m3", "Phase 3: Telemetry & GA", {
            task: { status: "todo", owner: "Sam", dueDate: "2026-08-01", progress: 0 },
          }),
        ],
      }),
      createTopic("b-compare", "Auth Options Comparison", {
        children: [
          createTopic("opt-guest", "Guest Canvas First", {
            properties: [
              { key: "Activation", value: "High (+24%)", kind: "text" },
              { key: "Day1Signup", value: "Lower (-8%)", kind: "text" },
              { key: "EngEffort", value: "3 weeks", kind: "text" },
            ],
          }),
          createTopic("opt-gate", "Mandatory Sign-in Gate", {
            properties: [
              { key: "Activation", value: "Low (baseline)", kind: "text" },
              { key: "Day1Signup", value: "High (baseline)", kind: "text" },
              { key: "EngEffort", value: "0 weeks", kind: "text" },
            ],
          }),
        ],
      }),
      createTopic("b-risks", "Execution Risks & Blockers", {
        children: [
          createTopic("r-mig", "Local draft migration bugs", {
            task: { status: "blocked", priority: 1, owner: "Lin", dueDate: "2026-07-14" },
            note: {
              format: "markdown",
              text: "### Technical root cause\nOffline **Loro snapshot** merge collides when guest maps contain inline images.",
            },
          }),
          createTopic("r-signup", "Day-1 registration dip", {
            task: { status: "in_progress", priority: 2, owner: "Growth" },
            provenance: {
              origin: "source",
              citations: [
                {
                  id: "cit-1",
                  sourceName: "Mobile Funnel Study.pdf",
                  sourceKind: "pdf",
                  locator: "p.4",
                  quote: "3 of 5 interviewees stalled on the 5-step registration wall.",
                },
              ],
            },
          }),
        ],
      }),
      createTopic("b-arch", "System Architecture", {
        structure: "logic",
        callout: { id: "co-arch", title: createRichText("Zero-latency local-first core") },
        children: [
          createTopic("a-store", "Local Draft Store", {
            children: [
              createTopic("a-idb", "IndexedDB Persistence"),
              createTopic("a-crdt", "Loro CRDT Snapshots"),
            ],
          }),
          createTopic("a-sync", "Cloud Sync Handoff", {
            children: [
              createTopic("a-auth", "Deferred OAuth Token"),
              createTopic("a-merge", "Conflict-free Replay"),
            ],
          }),
        ],
      }),
      createTopic("b-pillars", "Starter Templates", {
        children: [
          createTopic("p1", "Strategy Brief", { subtitle: "SCQA decision starter" }),
          createTopic("p2", "Product Roadmap", { subtitle: "Quarterly milestones" }),
          createTopic("p3", "Research Synthesis", { subtitle: "Citations + clusters" }),
          createTopic("p4", "Incident Postmortem", { subtitle: "Fishbone root cause" }),
        ],
      }),
      createTopic("b-stub", "Metrics"),
    ],
  });

  const sheet = createSheet("s-pitch", "Q3 Onboarding Redesign", root, {
    intent: {
      goal: "Approve guest canvas launch and unblock local draft migration before July 20",
      scenario: "decision_review",
      audience: "VP Product & Engineering Leads",
      tone: "analytical",
      criteria: ["First-map activation", "Zero data loss", "Day-7 signup retention"],
    },
    summaries: [
      {
        id: "sum-exec",
        parentId: "root",
        startIndex: 0,
        endIndex: 2,
        brace: "curly",
        topic: createTopic(
          "sum-topic",
          "Ship Guest Canvas by July 20 after resolving P1 draft migration blocker",
        ),
      },
    ],
    boundaries: [
      {
        id: "bnd-core",
        target: { kind: "subtree", topicId: "b-arch" },
        shape: "rounded",
        title: "Core Platform",
      },
    ],
    relationships: [
      {
        id: "rel-tradeoff",
        fromId: "opt-guest",
        toId: "r-signup",
        title: "trades Day-1 signup for activation",
        semanticKind: "contradicts",
        arrow: "both",
      },
      {
        id: "rel-block",
        fromId: "r-mig",
        toId: "t-m2",
        title: "blocks launch",
        semanticKind: "blocks",
        arrow: "end",
      },
    ],
  });

  const doc = createDocument([sheet]);
  // Attach an image to a descendant node to verify descendant image extraction
  doc.assets["img-desc-1"] = {
    resourceId: "img-desc-1",
    mimeType: "image/png",
    width: 640,
    height: 360,
    sha256: "abc123",
    dataBase64: "iVBORw0KGgo=",
  };
  doc.sheets[0].rootTopic.children[3].children[0].image = {
    resourceId: "img-desc-1",
    width: 320,
    height: 180,
    pos: "top",
  };
  return doc;
}

function buildSparseDoc(): MindmapDocument {
  return createDocument([
    createSheet(
      "s-sparse",
      "Expand into Japan Market",
      createTopic("root", "Expand into Japan Market", {
        children: [
          createTopic("j1", "Localization", {
            children: [createTopic("j1a", "Japanese UI"), createTopic("j1b", "Support Docs")],
          }),
          createTopic("j2", "Pricing", {
            children: [createTopic("j2a", "JPY Billing")],
          }),
          createTopic("j3", "Distribution"),
          createTopic("j4", "Compliance"),
        ],
      }),
    ),
  ]);
}

describe("Pitch v2 Core Engine (@loomind/core)", () => {
  it("validates PitchDeckV2 & PitchOutline via Zod and preserves every field through fast-validate, reducer, and Loro CRDT round-trip", () => {
    const doc = buildRichEnterpriseDoc();
    const deck = compileSmartPitchDeck(doc, { locale: "en", themeId: "editorial-porcelain" });

    // Add optional rich fields (qaBrief, footerTakeaway, visual-media equation, quote) to exercise full schema parity
    const enrichedDeck: PitchDeckV2 = {
      ...deck,
      theme: {
        themeId: "obsidian-atelier",
        brandAccent: "#6366F1",
        showEpistemicBadges: true,
      },
      qaBrief: [
        {
          id: "qa-1",
          persona: "VP Growth",
          question: "What Day-1 signup drop threshold triggers a rollback?",
          suggestedAnswer: {
            text: "Monitor Day-7 conversion alongside Day-1 signup dip; define guardrail before GA.",
            epistemic: "synthesis",
            sourceRefs: [{ topicId: "r-signup", field: "title" }],
          },
          relatedSlideIds: [deck.slides[1].slideId],
          prepGap: "Agree on exact rollback % threshold before A/B rollout.",
        },
      ],
      slides: [
        ...deck.slides,
        {
          slideId: "slide-extra-blocks",
          archetype: "split-insight-visual",
          variant: "media-right",
          scqaStage: "evidence",
          eyebrow: "EVIDENCE",
          headline: "Customer interview excerpt and activation equation",
          headlineEpistemic: "source",
          blocks: [
            {
              kind: "quote",
              id: "blk-quote",
              verbatim: "3 of 5 interviewees stalled on the 5-step registration wall.",
              attribution: "Mobile Funnel Study.pdf",
              citationId: "cit-1",
              locator: "p.4",
              implication: {
                text: "Reducing upfront friction unlocks first-map creation.",
                epistemic: "synthesis",
                sourceRefs: [{ topicId: "r-signup", field: "citation", citationId: "cit-1", locator: "p.4" }],
              },
            },
            {
              kind: "visual-media",
              id: "blk-eq",
              mediaKind: "equation",
              latex: "Activation = \\frac{FirstMap}{Visits}",
              caption: {
                text: "North-star activation formula",
                epistemic: "synthesis",
                sourceRefs: [{ topicId: "root", field: "title" }],
              },
            },
          ],
          speakerNotes: {
            talkingPoints: ["Qualitative signal n=5, directional only."],
            caveatsAndSources: ["Mobile Funnel Study.pdf (p.4)"],
            estimatedSeconds: 45,
          },
          sourceTopicIds: ["r-signup"],
          sourceHashes: { "r-signup": computeTopicHash(doc.sheets[0].rootTopic.children[2].children[1]) },
        },
      ],
    };

    expect(isWithinPitchDeckByteBudget(enrichedDeck)).toBe(true);
    expect(PitchDeckV2Schema.safeParse(enrichedDeck).success).toBe(true);

    // Stage 1 PitchOutline schema check
    const outline: PitchOutline = {
      deckTitle: "Q3 Onboarding Redesign",
      governingThought: "Ship Guest Canvas after clearing P1 migration blocker.",
      intent: {
        scenario: "decision_review",
        audience: "VP Product",
        density: "balanced",
        groundingMode: "map_only",
        targetSlideCount: 6,
        language: "en",
      },
      slides: [
        {
          slideId: "o1",
          order: 0,
          scqaStage: "cover",
          archetype: "hero-cover",
          headline: "Q3 Onboarding Redesign",
          objective: "Frame decision context",
          sourceTopicIds: ["root"],
        },
      ],
      detectedGaps: ["Missing quantitative funnel drop-off %"],
      estimatedMinutes: 8,
    };
    expect(PitchOutlineSchema.safeParse(outline).success).toBe(true);

    // Reducer commands: sheet/setPitchDeck & sheet/updatePitchSlide
    const { nextDoc: withDeck } = applyMindmapCommand(doc, {
      type: "sheet/setPitchDeck",
      sheetId: "s-pitch",
      pitchDeck: enrichedDeck,
    });
    expect(withDeck.sheets[0].pitchDeck).toEqual(enrichedDeck);

    // Both Zod and fast-validate accept and preserve EVERY pitchDeck field identically
    const zodRes = MindmapDocumentSchema.safeParse(withDeck);
    const fastRes = safeParseMindmapDocument(withDeck);
    expect(zodRes.success).toBe(true);
    expect(fastRes.success).toBe(true);
    if (zodRes.success && fastRes.success) {
      expect(fastRes.data.sheets[0].pitchDeck).toEqual(zodRes.data.sheets[0].pitchDeck);
    }

    // Unknown keys inside pitchDeck are stripped identically by Zod and fast-validate
    const withUnknown = structuredClone(withDeck) as unknown as Record<string, unknown>;
    ((withUnknown.sheets as Record<string, unknown>[])[0].pitchDeck as Record<string, unknown>).bogusField = "strip-me";
    const zodUnknown = MindmapDocumentSchema.safeParse(withUnknown);
    const fastUnknown = safeParseMindmapDocument(withUnknown);
    expect(zodUnknown.success).toBe(true);
    expect(fastUnknown.success).toBe(true);
    if (zodUnknown.success && fastUnknown.success) {
      expect(fastUnknown.data.sheets[0].pitchDeck).toEqual(zodUnknown.data.sheets[0].pitchDeck);
    }

    // Inline base64 / raw SVG in pitchDeck is rejected by BOTH Zod and fast-validate
    const withInlineImg = structuredClone(withDeck);
    withInlineImg.sheets[0].pitchDeck!.slides[0].headline = "data:image/png;base64,AAAA";
    expect(MindmapDocumentSchema.safeParse(withInlineImg).success).toBe(false);
    expect(safeParseMindmapDocument(withInlineImg).success).toBe(false);

    // sheet/updatePitchSlide updates a single slide cleanly and marks userEdited = true
    const targetSlideId = withDeck.sheets[0].pitchDeck!.slides[1].slideId;
    const { nextDoc: editedDoc } = applyMindmapCommand(withDeck, {
      type: "sheet/updatePitchSlide",
      sheetId: "s-pitch",
      slideId: targetSlideId,
      patch: { headline: "Updated Executive Decision Headline" },
    });
    const updatedSlide = editedDoc.sheets[0].pitchDeck!.slides.find((s) => s.slideId === targetSlideId)!;
    expect(updatedSlide.headline).toBe("Updated Executive Decision Headline");
    expect(updatedSlide.userEdited).toBe(true);

    // Loro snapshot round-trip preserves pitchDeck losslessly
    const adapter = new LoroSyncAdapter(editedDoc);
    const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument();
    expect(restored.sheets[0].pitchDeck).toEqual(editedDoc.sheets[0].pitchDeck);

    // Clearing pitchDeck removes it from both reducer and Loro
    adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "s-pitch", pitchDeck: null });
    const restoredCleared = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument();
    expect(restoredCleared.sheets[0].pitchDeck).toBeUndefined();
  });

  it("extracts Stage 0 deterministic signals (sparse vs rich, relationships, tasks, comparable properties, descendant images, gaps, staleness)", () => {
    // 1. Sparse mindmap classification & gap detection
    const sparse = buildSparseDoc();
    const sparseDigest = extractPitchSignals(sparse);
    expect(sparseDigest.topology.signalDensity).toBe("sparse");
    expect(sparseDigest.topology.nodeCount).toBe(8);
    expect(sparseDigest.gaps.some((g) => g.kind === "thin_branch")).toBe(true);
    expect(sparseDigest.gaps.some((g) => g.kind === "missing_metrics")).toBe(true);

    // 2. Rich mindmap signal extraction
    const rich = buildRichEnterpriseDoc();
    const richDigest = extractPitchSignals(rich);
    expect(richDigest.topology.signalDensity).toBe("rich");
    expect(richDigest.intent?.audience).toBe("VP Product & Engineering Leads");
    expect(richDigest.summaries).toHaveLength(1);
    expect(richDigest.boundaries).toHaveLength(1);
    expect(richDigest.relationships).toHaveLength(2);
    expect(richDigest.relationships.map((r) => r.semanticKind)).toEqual(
      expect.arrayContaining(["contradicts", "blocks"]),
    );
    expect(richDigest.comparableProperties).toHaveLength(1);
    expect(richDigest.comparableProperties[0].keys).toEqual(["Activation", "Day1Signup", "EngEffort"]);
    expect(richDigest.tasks.total).toBe(5);
    expect(richDigest.tasks.byStatus.done).toBe(1);
    expect(richDigest.tasks.byStatus.in_progress).toBe(2);
    expect(richDigest.tasks.byStatus.todo).toBe(1);
    expect(richDigest.tasks.byStatus.blocked).toBe(1);
    expect(richDigest.tasks.byPriority[1]).toBe(1);
    expect(richDigest.tasks.datedMilestones.length).toBeGreaterThanOrEqual(4);
    expect(richDigest.callouts).toHaveLength(1);
    expect(richDigest.citations).toHaveLength(1);
    // Descendant image captured even though it is depth 2 under b-arch!
    expect(richDigest.images).toHaveLength(1);
    expect(richDigest.images[0].topicId).toBe("a-store");
    expect(richDigest.images[0].depth).toBe(2);
    expect(richDigest.gaps.map((g) => g.kind)).toEqual(
      expect.arrayContaining(["thin_branch", "blocked_work", "unresolved_conflict"]),
    );

    // Compact serializer respects budget
    const serialized = serializePitchSignalDigest(richDigest, 16_000);
    expect(serialized.length).toBeLessThanOrEqual(16_000);
    expect(serialized).toContain("## SUMMARIES");
    expect(serialized).toContain("## RELATIONSHIPS");
    expect(serialized).toContain("## COMPARABLE PROPERTY TABLES");
    expect(serialized).toContain("## TASK ROLLUP");
    const tightlyBounded = serializePitchSignalDigest(richDigest, 600);
    expect(tightlyBounded.length).toBeLessThanOrEqual(600);

    // 3. computeDeckStaleness detects fresh, updated, and deleted topics without mutating deck
    const deck = compileSmartPitchDeck(rich, { locale: "en" });
    const initialStale = computeDeckStaleness(deck, rich.sheets[0]);
    expect(Object.values(initialStale).every((v) => v === "fresh")).toBe(true);

    // Mutate one topic title and delete another topic
    const mutated = structuredClone(rich);
    mutated.sheets[0].rootTopic.children[0].children[0].title = createRichText("Phase 1: Guest Canvas v2");
    mutated.sheets[0].rootTopic.children.pop(); // remove b-stub ("Metrics")
    const afterStale = computeDeckStaleness(deck, mutated.sheets[0]);
    expect(Object.values(afterStale)).toContain("updated");
    expect(Object.values(afterStale)).toContain("deleted");
  });

  it("compiles a structured, visually rhythmic PitchDeckV2 offline without blank stub slides or raw markdown dumps", () => {
    const rich = buildRichEnterpriseDoc();
    const deck = compileSmartPitchDeck(rich, { locale: "en", themeId: "executive-slate" });

    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    expect(deck.slides[0].archetype).toBe("hero-cover");
    expect(deck.slides[1].archetype).toBe("executive-thesis");

    const archetypes = deck.slides.map((s) => s.archetype);
    expect(archetypes).toContain("timeline-roadmap");
    expect(archetypes).toContain("comparison-matrix");
    expect(archetypes).toContain("risk-action-plan");
    expect(archetypes).toContain("subtree-spotlight");
    expect(archetypes).toContain("bento-grid");

    // No raw markdown headers ("###") leaked onto slide bodies (moved cleanly to speakerNotes)
    for (const slide of deck.slides) {
      const blocksJson = JSON.stringify(slide.blocks);
      expect(blocksJson).not.toContain("###");
      expect(blocksJson).not.toContain("**Loro snapshot**");
      // Every content slide has blocks (except hero-cover / section-divider)
      if (slide.archetype !== "hero-cover" && slide.archetype !== "section-divider") {
        expect(slide.blocks.length).toBeGreaterThan(0);
      }
    }

    // Visual rhythm check: no identical consecutive (archetype, variant) pairs
    for (let i = 1; i < deck.slides.length; i++) {
      const prev = deck.slides[i - 1];
      const cur = deck.slides[i];
      const samePair = prev.archetype === cur.archetype && (prev.variant ?? "") === (cur.variant ?? "");
      expect(samePair).toBe(false);
    }

    // Sparse doc merges thin stub branches instead of generating empty slides
    const sparse = buildSparseDoc();
    const sparseDeck = compileSmartPitchDeck(sparse, { locale: "zh" });
    expect(PitchDeckV2Schema.safeParse(sparseDeck).success).toBe(true);
    expect(sparseDeck.slides.length).toBeGreaterThanOrEqual(3);
    for (const slide of sparseDeck.slides) {
      if (slide.archetype !== "hero-cover" && slide.archetype !== "section-divider") {
        expect(slide.blocks.length).toBeGreaterThan(0);
      }
    }
  });

  it("solves canonical 16:9 layout geometry, enforces density caps by moving overflow to speakerNotes without mutating input, and applies curated themes", () => {
    expect(Object.keys(PITCH_THEMES)).toEqual([
      "editorial-porcelain",
      "obsidian-atelier",
      "executive-slate",
      "midnight-tech",
      "minimal-ink",
      "warm-studio",
    ]);
    expect(PITCH_THEME_LIST).toHaveLength(6);
    const customTheme = getPresentationTheme("obsidian-atelier", "dark", "#111111");
    // WCAG contrast guardrail should brighten a too-dark brandAccent on dark obsidian canvas
    expect(customTheme.accentPrimary).not.toBe("#111111FF");

    const overloadedSlide: PitchSlideV2 = {
      slideId: "slide-dense",
      archetype: "bento-grid",
      variant: "bento-3col",
      eyebrow: "OVERLOAD TEST",
      headline:
        "This is an intentionally verbose headline exceeding two lines on a widescreen slide to verify clean truncation and overflow preservation into speaker notes",
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "cards",
          id: "dense-cards",
          items: Array.from({ length: 8 }, (_, idx) => ({
            id: `c-${idx + 1}`,
            title: `Card Pillar ${idx + 1}`,
            body: {
              text: `Detailed analytical explanation for card ${idx + 1} with lots of supporting context that should be trimmed neatly on the visual slide while keeping every single word accessible inside speaker notes for the presenter.`,
              epistemic: "source",
              sourceRefs: [{ topicId: "root", field: "title" }],
            },
          })),
        },
      ],
      speakerNotes: {
        talkingPoints: ["Base talking point"],
        caveatsAndSources: [],
      },
      sourceTopicIds: ["root"],
      sourceHashes: {},
    };

    const snapshotBefore = structuredClone(overloadedSlide);
    const computed = computeSlideLayout(overloadedSlide, customTheme);

    // Original input must NOT be mutated
    expect(overloadedSlide).toEqual(snapshotBefore);

    // Canonical 16:9 geometry invariants
    expect(computed.stageWidthPx).toBe(PITCH_STAGE_WIDTH_PX);
    expect(computed.stageHeightPx).toBe(PITCH_STAGE_HEIGHT_PX);
    expect(computed.stageWidthIn).toBe(PITCH_STAGE_WIDTH_IN);
    expect(computed.stageHeightIn).toBe(PITCH_STAGE_HEIGHT_IN);
    expect(computed.typography.bodyPt).toBeGreaterThanOrEqual(PITCH_MIN_BODY_FONT_PT);

    // Density cap trimmed 8 cards -> 6 cards and preserved overflow in speakerNotes.overflowText
    expect(computed.overflowMovedToNotes).toBe(true);
    expect(computed.densityTier).toBe("compact");
    const cardsBlock = computed.normalizedSlide.blocks[0];
    expect(cardsBlock.kind).toBe("cards");
    if (cardsBlock.kind === "cards") {
      expect(cardsBlock.items).toHaveLength(6);
    }
    expect(computed.normalizedSlide.speakerNotes.overflowText).toContain("Card Pillar 7");
    expect(computed.normalizedSlide.speakerNotes.overflowText).toContain("Card Pillar 8");
    expect(computed.blockRects[0].itemRects).toHaveLength(6);

    // Deck-level layout solver
    const rich = buildRichEnterpriseDoc();
    const deck = compileSmartPitchDeck(rich, { locale: "en" });
    const deckLayout = computeDeckLayout(deck);
    expect(deckLayout.slides).toHaveLength(deck.slides.length);
    for (const s of deckLayout.slides) {
      expect(s.headerRect.wIn).toBeGreaterThan(10);
      expect(s.bodyRect.y).toBeGreaterThanOrEqual(s.headerRect.y + s.headerRect.h);
      expect(s.footerRect.y).toBeGreaterThan(s.bodyRect.y);
    }
  });

  it("renders a focused pruned mindmap subtree into Pitch-themed pure vector SVG and updates PPTX fidelity report", () => {
    const doc = buildRichEnterpriseDoc();
    const svg = renderSubtreeToSvg(doc, "b-arch", {
      maxDepth: 2,
      themeId: "obsidian-atelier",
      highlightTopicIds: ["a-store"],
      transparentBg: true,
    });

    expect(svg).toContain("<svg ");
    expect(svg).not.toContain("<foreignObject");
    expect(svg).toContain("System Architecture");
    expect(svg).toContain("Local Draft Store");
    expect(svg).toContain("IndexedDB Persistence");
    // Unrelated root branches must be excluded from the focused subtree SVG
    expect(svg).not.toContain("Rollout Roadmap");
    expect(svg).not.toContain("Starter Templates");

    // Updated PPTX fidelity report reflects rich native structures/tables/diagrams/notes
    const pptxReport = getExportFidelityReport(doc, "pptx", "en");
    expect(pptxReport.format).toBe("pptx");
    expect(pptxReport.items.some((i) => i.level === "full" && i.note.includes("native tables"))).toBe(true);
    expect(pptxReport.items.some((i) => i.level === "full" && i.note.includes("subtree spotlight"))).toBe(true);
  });

  it("preserves URLs & snake_case identifiers in notes, retains pitchDeck/pitchPlan in legacy Loro snapshots, and protects pitchDeck image assets from GC", () => {
    // 1. Underscore preservation in URLs & snake_case identifiers (while stripping markdown emphasis)
    const noteDoc = createDocument([
      createSheet(
        "s-notes",
        "API Spec",
        createTopic("root", "API Spec", {
          children: [
            createTopic("b1", "Auth Flow", {
              note: {
                format: "markdown",
                text: "See https://example.com/meeting_notes for **user_id** and _access_token_ handling (__critical__).",
              },
              children: [
                createTopic("c1", "Token Refresh", {
                  note: {
                    format: "markdown",
                    text: "Check `session_id` at https://docs.loomind.dev/api_v2/auth_flow.",
                  },
                }),
              ],
            }),
          ],
        }),
      ),
    ]);

    const digest = extractPitchSignals(noteDoc);
    expect(digest.branches[0].noteExcerpt).toContain("https://example.com/meeting_notes");
    expect(digest.branches[0].noteExcerpt).toContain("user_id");
    expect(digest.branches[0].noteExcerpt).toContain("access_token");
    expect(digest.branches[0].noteExcerpt).toContain("critical");
    expect(digest.branches[0].noteExcerpt).not.toContain("**");
    expect(digest.branches[0].noteExcerpt).not.toContain("__");

    const smartDeck = compileSmartPitchDeck(noteDoc, { locale: "en" });
    const allNotes = smartDeck.slides.flatMap((s) => s.speakerNotes.talkingPoints).join("\n");
    expect(allNotes).toContain("https://example.com/meeting_notes");
    expect(allNotes).toContain("user_id");
    expect(allNotes).toContain("session_id");
    expect(allNotes).toContain("https://docs.loomind.dev/api_v2/auth_flow");

    // 2. Legacy Loro sheetsMeta round-trip preserves both pitchPlan and pitchDeck
    const legacyAdapter = new LoroSyncAdapter(noteDoc);
    const loroDoc = legacyAdapter.getLoroDoc();
    // Force legacy sheetsMeta mode (pre-V2 snapshot structure)
    loroDoc.getMap("meta").set(
      "sheetsMeta",
      JSON.stringify([
        {
          id: "s-notes",
          title: "API Spec",
          structure: "mindmap",
          direction: "bilateral",
          spacing: "balanced",
          rootTopicId: "root",
          floatingTopics: [],
          boundaries: [],
          summaries: [],
          relationships: [],
        },
      ]),
    );
    loroDoc.commit();
    const legacyFromSnap = LoroSyncAdapter.fromSnapshot(legacyAdapter.exportSnapshot());
    const legacyPlan = { slides: [{ id: "p1", topicId: "b1", customTitle: "Auth" }] };
    legacyFromSnap.applyCommand({ type: "sheet/setPitchPlan", sheetId: "s-notes", pitchPlan: legacyPlan });
    legacyFromSnap.applyCommand({ type: "sheet/setPitchDeck", sheetId: "s-notes", pitchDeck: smartDeck });
    const reloadedLegacy = LoroSyncAdapter.fromSnapshot(legacyFromSnap.exportSnapshot()).getDocument();
    expect(reloadedLegacy.sheets[0].pitchPlan).toEqual(legacyPlan);
    expect(reloadedLegacy.sheets[0].pitchDeck).toEqual(smartDeck);

    // 3. gcUnreferencedAssets protects image assets still referenced by sheet.pitchDeck visual-media blocks
    const imgDoc = createDocument([
      createSheet(
        "s-img",
        "Visual Deck",
        createTopic("root", "Visual Deck", {
          children: [
            createTopic("t-img", "Chart Node", {
              image: { resourceId: "img-keep", width: 400, height: 240, pos: "top" },
            }),
          ],
        }),
      ),
    ]);
    imgDoc.assets["img-keep"] = {
      resourceId: "img-keep",
      mimeType: "image/png",
      width: 400,
      height: 240,
      sha256: "keep123",
      dataBase64: "iVBORw0KGgo=",
    };
    const deckWithImg = compileSmartPitchDeck(imgDoc, { locale: "en" });
    deckWithImg.slides[0].blocks.push({
      kind: "visual-media",
      id: "blk-img",
      mediaKind: "image",
      resourceId: "img-keep",
    });

    const { nextDoc: docWithDeck } = applyMindmapCommand(imgDoc, {
      type: "sheet/setPitchDeck",
      sheetId: "s-img",
      pitchDeck: deckWithImg,
    });
    // Removing the image from the topic must NOT garbage-collect img-keep while pitchDeck references it
    const { nextDoc: afterTopicImgRemoved } = applyMindmapCommand(docWithDeck, {
      type: "topic/setImage",
      sheetId: "s-img",
      topicId: "t-img",
      image: undefined,
    });
    expect(afterTopicImgRemoved.assets["img-keep"]).toBeDefined();

    // Once pitchDeck is cleared and topic no longer references it, deleting a topic triggers GC cleanly
    const { nextDoc: afterDeckCleared } = applyMindmapCommand(afterTopicImgRemoved, {
      type: "sheet/setPitchDeck",
      sheetId: "s-img",
      pitchDeck: null,
    });
    const { nextDoc: afterGc } = applyMindmapCommand(afterDeckCleared, {
      type: "topic/delete",
      sheetId: "s-img",
      topicIds: ["t-img"],
    });
    expect(afterGc.assets["img-keep"]).toBeUndefined();
  });

  it("Phase 2: validates QuadrantSlideBlock across Zod, fast-validate, and Loro, supports 6 WCAG-guarded themes, and reports 128 KiB byte usage", () => {
    expect(PITCH_DECK_MAX_JSON_BYTES).toBe(131_072);

    const contrastRatio = (a: string, b: string) => {
      const l1 = relativeLuminance(a);
      const l2 = relativeLuminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    // Verify all 6 curated themes have strong base contrast AND WCAG-guarded custom brandAccent
    for (const spec of PITCH_THEME_LIST) {
      expect(contrastRatio(spec.textPrimary, spec.bgCanvas)).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(spec.accentPrimary, spec.bgCanvas)).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(spec.textOnAccent, spec.accentPrimary)).toBeGreaterThanOrEqual(4.5);
      // Dramatic Hero/Divider surface contrast checks
      expect(contrastRatio(spec.textOnHero, spec.bgHero)).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(spec.textMutedOnHero, spec.bgHero)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(spec.heroAccent, spec.bgHero)).toBeGreaterThanOrEqual(3.0);

      const hostileAccent = spec.isDark ? "#0A0A0A" : "#FAFAFA";
      const guarded = getPresentationTheme(spec.id, spec.isDark ? "dark" : "light", hostileAccent);
      expect(contrastRatio(guarded.accentPrimary, guarded.bgCanvas)).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(guarded.textOnAccent, guarded.accentPrimary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(guarded.heroAccent, guarded.bgHero)).toBeGreaterThanOrEqual(3.0);
    }

    const quadBlock: QuadrantSlideBlock = {
      kind: "quadrant",
      id: "blk-quad-1",
      xAxis: ["Low Effort", "High Effort"],
      yAxis: ["Low Impact", "High Impact"],
      quadrantLabels: ["Major Bets", "Quick Wins", "Fill-Ins", "Reconsider"],
      items: [
        {
          id: "qi-1",
          label: "Guest Canvas",
          quadrant: "q2",
          badge: "P0",
          rationale: {
            text: "High activation lift with 3 weeks engineering effort.",
            epistemic: "source",
            sourceRefs: [{ topicId: "opt-guest", field: "property" }],
          },
        },
        {
          id: "qi-2",
          label: "Enterprise SSO",
          quadrant: "q1",
          rationale: {
            text: "High strategic value requiring multi-quarter security work.",
            epistemic: "synthesis",
            sourceRefs: [{ topicId: "root", field: "title" }],
          },
        },
      ],
    };
    expect(QuadrantSlideBlockSchema.safeParse(quadBlock).success).toBe(true);

    // Reject <2 items on quadrant block
    expect(
      QuadrantSlideBlockSchema.safeParse({ ...quadBlock, items: [quadBlock.items[0]] }).success,
    ).toBe(false);

    const doc = buildRichEnterpriseDoc();
    const baseDeck = compileSmartPitchDeck(doc, { locale: "en", themeId: "midnight-tech" });
    const quadSlide: PitchSlideV2 = {
      slideId: "slide-quad-test",
      archetype: "quadrant-2x2",
      variant: "labeled-quadrants",
      scqaStage: "evidence",
      eyebrow: "PRIORITIZATION",
      headline: "Focus engineering capacity on high-impact quick wins first",
      headlineEpistemic: "synthesis",
      blocks: [quadBlock],
      speakerNotes: {
        talkingPoints: ["Prioritize Guest Canvas in Q2 before multi-quarter SSO."],
        caveatsAndSources: [],
        estimatedSeconds: 50,
      },
      sourceTopicIds: ["opt-guest"],
      sourceHashes: {},
    };

    const deckWithQuad: PitchDeckV2 = {
      ...baseDeck,
      theme: { themeId: "warm-studio", brandAccent: "#2F6F5E", showEpistemicBadges: true },
      slides: [...baseDeck.slides, quadSlide],
    };

    const usage = getPitchDeckByteUsage(deckWithQuad);
    expect(usage.maxBytes).toBe(131_072);
    expect(usage.bytes).toBeGreaterThan(0);
    expect(usage.nearLimit).toBe(false);
    expect(usage.exceeds).toBe(false);

    const { nextDoc } = applyMindmapCommand(doc, {
      type: "sheet/setPitchDeck",
      sheetId: "s-pitch",
      pitchDeck: deckWithQuad,
    });
    const zodParsed = MindmapDocumentSchema.safeParse(nextDoc);
    const fastParsed = safeParseMindmapDocument(nextDoc);
    expect(zodParsed.success).toBe(true);
    expect(fastParsed.success).toBe(true);
    if (zodParsed.success && fastParsed.success) {
      expect(fastParsed.data.sheets[0].pitchDeck).toEqual(zodParsed.data.sheets[0].pitchDeck);
    }

    // Loro round-trip preserves QuadrantSlideBlock & Phase-2 themeId losslessly
    const adapter = new LoroSyncAdapter(nextDoc);
    const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument();
    expect(restored.sheets[0].pitchDeck).toEqual(deckWithQuad);
  });

  it("Phase 2: enforces strict chart, KPI, and 2×2 quadrant eligibility gates (4 arbitrary children NEVER trigger quadrant-2x2; mixed units NEVER trigger chart)", () => {
    // 1. Negative gate test: 4 arbitrary children + mixed incompatible property units
    const trapDoc = createDocument([
      createSheet(
        "s-trap",
        "Gate Trap Map",
        createTopic("root", "Gate Trap Map", {
          children: [
            createTopic("b-four-plain", "Four Initiatives", {
              children: [
                createTopic("f1", "Alpha"),
                createTopic("f2", "Beta"),
                createTopic("f3", "Gamma"),
                createTopic("f4", "Delta"),
              ],
            }),
            createTopic("b-matrix-no-axes", "Unlabeled Matrix", {
              structure: "matrix",
              children: [
                createTopic("m1", "Bucket 1"),
                createTopic("m2", "Bucket 2"),
                createTopic("m3", "Bucket 3"),
                createTopic("m4", "Bucket 4"),
              ],
            }),
            createTopic("b-mixed-units", "Incompatible Metrics", {
              children: [
                createTopic("u1", "Latency", {
                  properties: [{ key: "Metric", value: "200ms", kind: "text" }],
                }),
                createTopic("u2", "Conversion", {
                  properties: [{ key: "Metric", value: "45%", kind: "text" }],
                }),
                createTopic("u3", "Cost", {
                  properties: [{ key: "Metric", value: "$1200", kind: "text" }],
                }),
              ],
            }),
          ],
        }),
      ),
    ]);

    const trapSheet = trapDoc.sheets[0];
    expect(extractQuadrantCandidates(trapSheet)).toHaveLength(0);
    expect(extractComparableChartCandidates(trapSheet)).toHaveLength(0);

    const trapDeck = compileSmartPitchDeck(trapDoc, { locale: "en" });
    expect(trapDeck.slides.some((s) => s.archetype === "quadrant-2x2")).toBe(false);
    expect(
      trapDeck.slides.some((s) =>
        s.blocks.some((b) => b.kind === "visual-media" && b.mediaKind === "chart"),
      ),
    ).toBe(false);

    // 2. Positive gate test: rich Phase-2 signals trigger kpi-scorecard, quadrant-2x2, split-insight-visual (chart/image/equation), and evidence-quote
    const p2Doc = createDocument([
      createSheet(
        "s-p2",
        "Platform Performance Review",
        createTopic("root", "Platform Performance Review", {
          children: [
            createTopic("b-kpi", "Q3 Performance KPIs", {
              children: [
                createTopic("k1", "P95 Latency", {
                  properties: [{ key: "Value", value: "38ms (-40%)", kind: "number" }],
                }),
                createTopic("k2", "Activation Rate", {
                  properties: [{ key: "Value", value: "64% (+12%)", kind: "number" }],
                }),
                createTopic("k3", "Uptime SLA", {
                  properties: [{ key: "Value", value: "99.98%", kind: "number" }],
                }),
              ],
            }),
            createTopic("b-quad", "Initiative Prioritization", {
              children: [
                createTopic("q-a", "Guest Canvas", {
                  properties: [
                    { key: "Effort", value: "3", kind: "score" },
                    { key: "Impact", value: "9", kind: "score" },
                  ],
                }),
                createTopic("q-b", "Vector PDF", {
                  properties: [
                    { key: "Effort", value: "8", kind: "score" },
                    { key: "Impact", value: "8.5", kind: "score" },
                  ],
                }),
                createTopic("q-c", "Icon Tweaks", {
                  properties: [
                    { key: "Effort", value: "2", kind: "score" },
                    { key: "Impact", value: "3", kind: "score" },
                  ],
                }),
                createTopic("q-d", "Legacy Export", {
                  properties: [
                    { key: "Effort", value: "9", kind: "score" },
                    { key: "Impact", value: "2", kind: "score" },
                  ],
                }),
              ],
            }),
            createTopic("b-chart", "Regional Throughput", {
              children: [
                createTopic("ch1", "Q1", { properties: [{ key: "Throughput", value: "420 req/s", kind: "number" }] }),
                createTopic("ch2", "Q2", { properties: [{ key: "Throughput", value: "680 req/s", kind: "number" }] }),
                createTopic("ch3", "Q3", { properties: [{ key: "Throughput", value: "950 req/s", kind: "number" }] }),
              ],
            }),
            createTopic("b-eq", "Activation Formula", {
              equation: { latex: "A = \\frac{M_{first}}{V_{total}} \\times 100\\%" },
              children: [createTopic("eq-c1", "Measured within 5 minutes of arrival")],
            }),
            createTopic("b-img", "Architecture Snapshot", {
              image: { resourceId: "img-arch-1", width: 800, height: 450, pos: "top" },
              children: [createTopic("img-c1", "Edge worker cache topology")],
            }),
            createTopic("b-quote", "Customer Evidence", {
              provenance: {
                origin: "source",
                citations: [
                  {
                    id: "cit-q1",
                    sourceName: "Enterprise Interviews Q3.pdf",
                    sourceKind: "pdf",
                    locator: "p.12",
                    quote: "Switching to a zero-login canvas cut our team onboarding from 15 minutes to under 60 seconds.",
                  },
                ],
              },
              children: [createTopic("qt-c1", "Confirmed across 4 enterprise design partners")],
            }),
          ],
        }),
      ),
    ]);
    p2Doc.assets["img-arch-1"] = {
      resourceId: "img-arch-1",
      mimeType: "image/png",
      width: 800,
      height: 450,
      sha256: "arch123",
      dataBase64: "iVBORw0KGgo=",
    };

    const p2Digest = extractPitchSignals(p2Doc);
    expect(extractKpiCandidates(p2Doc.sheets[0]).length).toBeGreaterThanOrEqual(3);
    expect(p2Digest.kpiCandidates.length).toBeGreaterThanOrEqual(3);
    expect(p2Digest.chartCandidates.length).toBeGreaterThanOrEqual(1);
    expect(p2Digest.chartCandidates.some((c) => c.parentId === "b-chart" && c.chartType === "line")).toBe(true);
    expect(p2Digest.quadrantCandidates).toHaveLength(1);
    expect(p2Digest.quadrantCandidates[0].parentId).toBe("b-quad");
    expect(p2Digest.verbatimQuotes).toHaveLength(1);
    expect(p2Digest.equations).toHaveLength(1);

    const serializedP2 = serializePitchSignalDigest(p2Digest, 16_000);
    expect(serializedP2).toContain("## KPI CANDIDATES");
    expect(serializedP2).toContain("## VERIFIED CHART CANDIDATES");
    expect(serializedP2).toContain("## EXPLICIT 2x2 QUADRANT CANDIDATES");
    expect(serializedP2).toContain("## VERBATIM QUOTES");

    const p2Deck = compileSmartPitchDeck(p2Doc, { locale: "en", themeId: "minimal-ink" });
    expect(PitchDeckV2Schema.safeParse(p2Deck).success).toBe(true);
    const p2Archetypes = p2Deck.slides.map((s) => s.archetype);
    expect(p2Archetypes).toContain("kpi-scorecard");
    expect(p2Archetypes).toContain("quadrant-2x2");
    expect(p2Archetypes).toContain("split-insight-visual");
    expect(p2Archetypes).toContain("evidence-quote");

    // Verify chart, equation, and image split-insight-visual slides were all emitted
    const splitVisuals = p2Deck.slides.filter((s) => s.archetype === "split-insight-visual");
    const mediaKinds = splitVisuals.flatMap((s) =>
      s.blocks.filter((b) => b.kind === "visual-media").map((b) => b.mediaKind),
    );
    expect(mediaKinds).toEqual(expect.arrayContaining(["chart", "equation", "image"]));

    // PPTX fidelity reflects Phase-2 native charts & 2×2 quadrants
    const pptxReport = getExportFidelityReport(p2Doc, "pptx", "en");
    expect(pptxReport.items.some((i) => i.note.includes("Excel-backed charts"))).toBe(true);
    expect(pptxReport.items.some((i) => i.note.includes("2×2 quadrants"))).toBe(true);
  });

  it("Phase 2: scores & optimizes deck visual rhythm and computes canonical 16:9 layouts for all 13 archetypes", () => {
    const repeatedSlides: PitchSlideV2[] = Array.from({ length: 8 }, (_, idx) => ({
      slideId: `rep-${idx + 1}`,
      archetype: idx === 0 ? "hero-cover" : "split-insight-visual",
      variant: idx === 0 ? "editorial-left" : "media-right",
      headline: `Slide ${idx + 1} Insight`,
      headlineEpistemic: "synthesis",
      blocks:
        idx === 0
          ? []
          : [
              {
                kind: "bullets",
                id: `b-${idx}`,
                items: [{ lead: `Point ${idx}` }],
              },
              {
                kind: "visual-media",
                id: `m-${idx}`,
                mediaKind: "equation",
                latex: `x_${idx} = y_${idx}`,
              },
            ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    }));

    const beforeScore = scoreDeckRhythm(repeatedSlides);
    expect(beforeScore.consecutiveDuplicates).toBeGreaterThanOrEqual(5);
    expect(beforeScore.score).toBeLessThan(50);

    const optimized = optimizeDeckRhythm(repeatedSlides, "en");
    const afterScore = scoreDeckRhythm(optimized);
    expect(afterScore.consecutiveDuplicates).toBe(0);
    expect(afterScore.breatherCount).toBeGreaterThanOrEqual(1);
    expect(afterScore.score).toBeGreaterThan(beforeScore.score);
    // Input array must not be mutated
    expect(repeatedSlides[2].variant).toBe("media-right");

    // Layout solver verifies canonical 16:9 geometry for all 13 archetypes
    const makeSampleSlide = (archetype: (typeof ALL_SLIDE_ARCHETYPES)[number]): PitchSlideV2 => {
      const base = {
        slideId: `all-${archetype}`,
        archetype,
        headline: `Archetype ${archetype} Headline`,
        headlineEpistemic: "source" as const,
        speakerNotes: { talkingPoints: ["Note"], caveatsAndSources: [] },
        sourceTopicIds: ["root"],
        sourceHashes: {},
      };
      switch (archetype) {
        case "hero-cover":
        case "section-divider":
          return { ...base, blocks: [] };
        case "kpi-scorecard":
          return {
            ...base,
            blocks: [
              {
                kind: "cards",
                id: "kpi-c",
                items: [
                  { id: "k1", title: "Latency", metric: { value: "38ms" }, body: { text: "p95", epistemic: "source", sourceRefs: [] } },
                  { id: "k2", title: "Uptime", metric: { value: "99.9%" }, body: { text: "SLA", epistemic: "source", sourceRefs: [] } },
                  { id: "k3", title: "Activation", metric: { value: "64%" }, body: { text: "D1", epistemic: "source", sourceRefs: [] } },
                ],
              },
              {
                kind: "callout",
                id: "kpi-n",
                tone: "thesis",
                label: "Commentary",
                content: { text: "All metrics beat Q2 baseline.", epistemic: "source", sourceRefs: [] },
              },
            ],
          };
        case "quadrant-2x2":
          return {
            ...base,
            blocks: [
              {
                kind: "quadrant",
                id: "quad-b",
                xAxis: ["Low Effort", "High Effort"],
                yAxis: ["Low Impact", "High Impact"],
                quadrantLabels: ["Bets", "Quick Wins", "Fill-ins", "Avoid"],
                items: [
                  { id: "q1", label: "Item A", quadrant: "q1", rationale: { text: "High/High", epistemic: "source", sourceRefs: [] } },
                  { id: "q2", label: "Item B", quadrant: "q2", rationale: { text: "Low/High", epistemic: "source", sourceRefs: [] } },
                ],
              },
              {
                kind: "callout",
                id: "quad-c",
                tone: "decision",
                label: "Focus",
                content: { text: "Start with Quick Wins.", epistemic: "synthesis", sourceRefs: [] },
              },
            ],
          };
        case "evidence-quote":
          return {
            ...base,
            blocks: [
              {
                kind: "quote",
                id: "eq-b",
                verbatim: "Onboarding dropped from 15 minutes to under 60 seconds.",
                attribution: "Enterprise Study",
                locator: "p.12",
              },
              {
                kind: "callout",
                id: "eq-c",
                tone: "thesis",
                label: "Implication",
                content: { text: "Guest canvas removes primary adoption barrier.", epistemic: "synthesis", sourceRefs: [] },
              },
            ],
          };
        case "split-insight-visual":
          return {
            ...base,
            variant: "media-right",
            blocks: [
              { kind: "bullets", id: "sv-b", items: [{ lead: "Throughput doubled in Q3" }] },
              {
                kind: "visual-media",
                id: "sv-m",
                mediaKind: "chart",
                chartType: "line",
                categories: ["Q1", "Q2", "Q3"],
                series: [{ name: "RPS", values: [420, 680, 950] }],
                unit: "req/s",
              },
            ],
          };
        default:
          return {
            ...base,
            blocks: [{ kind: "bullets", id: `blk-${archetype}`, items: [{ lead: "Core point" }] }],
          };
      }
    };

    expect(ALL_SLIDE_ARCHETYPES).toHaveLength(13);
    for (const arch of ALL_SLIDE_ARCHETYPES) {
      const slide = makeSampleSlide(arch);
      const layout = computeSlideLayout(slide, PITCH_THEMES["warm-studio"]);
      expect(layout.stageWidthPx).toBe(PITCH_STAGE_WIDTH_PX);
      expect(layout.stageHeightPx).toBe(PITCH_STAGE_HEIGHT_PX);
      expect(layout.stageWidthIn).toBe(PITCH_STAGE_WIDTH_IN);
      expect(layout.stageHeightIn).toBe(PITCH_STAGE_HEIGHT_IN);
      expect(layout.typography.bodyPt).toBeGreaterThanOrEqual(PITCH_MIN_BODY_FONT_PT);
      expect(layout.blockRects).toHaveLength(slide.blocks.length);

      if (arch === "kpi-scorecard") {
        // 3 KPI cards laid out in a single horizontal strip (identical y)
        const cardRects = layout.blockRects[0].itemRects!;
        expect(cardRects).toHaveLength(3);
        expect(new Set(cardRects.map((r) => r.y)).size).toBe(1);
      }
      if (arch === "quadrant-2x2") {
        // 4 quadrant plot cells [q1, q2, q3, q4] with q1 right of q2 and q3 below q2
        const qRects = layout.blockRects[0].itemRects!;
        expect(qRects).toHaveLength(4);
        expect(qRects[0].x).toBeGreaterThan(qRects[1].x);
        expect(qRects[2].y).toBeGreaterThan(qRects[1].y);
        expect(qRects[3].x).toBeGreaterThan(qRects[2].x);
      }
      if (arch === "split-insight-visual") {
        // Media sits to the right of bullets when variant === "media-right"
        expect(layout.blockRects[1].rect.x).toBeGreaterThan(layout.blockRects[0].rect.x);
      }
      if (arch === "evidence-quote") {
        // Implication callout sits to the right of pull-quote
        expect(layout.blockRects[1].rect.x).toBeGreaterThan(layout.blockRects[0].rect.x);
      }
    }
  });

  it("hardening: backup scans pitchDeck image assets, optimizeDeckRhythm keeps epistemic invariants, and export readiness + stale delivery guards work", () => {
    const doc = buildRichEnterpriseDoc();
    const deck = compileSmartPitchDeck(doc, { locale: "en", themeId: "editorial-porcelain" });

    // 1. importLoomindBackup rejects missing pitchDeck visual-media image assets
    const brokenDeck: PitchDeckV2 = {
      ...deck,
      slides: [
        ...deck.slides,
        {
          slideId: "slide-missing-img",
          archetype: "split-insight-visual",
          headline: "Missing media test",
          headlineEpistemic: "synthesis",
          blocks: [
            {
              kind: "visual-media",
              id: "vm-missing",
              mediaKind: "image",
              resourceId: "ghost-asset-404",
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: [],
          sourceHashes: {},
        },
      ],
    };
    const docWithBrokenDeck: MindmapDocument = {
      ...doc,
      sheets: [{ ...doc.sheets[0], pitchDeck: brokenDeck }],
    };
    expect(() => importLoomindBackup(JSON.stringify(docWithBrokenDeck))).toThrow("Missing image: ghost-asset-404");

    // When the referenced asset exists, backup imports cleanly
    const validImgDeck: PitchDeckV2 = {
      ...brokenDeck,
      slides: brokenDeck.slides.map((s) =>
        s.slideId === "slide-missing-img"
          ? {
              ...s,
              blocks: [
                {
                  kind: "visual-media",
                  id: "vm-ok",
                  mediaKind: "image",
                  resourceId: "img-desc-1",
                },
              ],
            }
          : s,
      ),
    };
    const docWithValidDeck: MindmapDocument = {
      ...doc,
      sheets: [{ ...doc.sheets[0], pitchDeck: validImgDeck }],
    };
    expect(() => importLoomindBackup(JSON.stringify(docWithValidDeck))).not.toThrow();

    // 2. optimizeDeckRhythm never produces epistemic="source" with empty sourceRefs
    const listNoRefs: PitchSlideV2 = {
      slideId: "list-a",
      archetype: "structured-list",
      variant: "clean-list",
      headline: "Slide A",
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "bullets",
          id: "b-a",
          items: [{ lead: "One" }, { lead: "Two" }, { lead: "Three" }],
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };
    const optimized = optimizeDeckRhythm(
      [listNoRefs, { ...listNoRefs, slideId: "list-b" }],
      "en",
    );
    const convertedCards = optimized[1].blocks[0];
    expect(convertedCards.kind).toBe("cards");
    if (convertedCards.kind === "cards") {
      expect(convertedCards.items.every((it) => it.body.epistemic === "synthesis")).toBe(true);
    }

    // 3. inspectPitchExportReadiness + guardStalePitchSlidesForDelivery
    const mutatedDoc = structuredClone(doc);
    mutatedDoc.sheets[0].rootTopic.children[0].title = createRichText("Renamed Rollout Roadmap");
    const staleDeck: PitchDeckV2 = {
      ...deck,
      slides: [
        {
          slideId: "s-stale",
          archetype: "structured-list",
          headline: "Roadmap confirmed",
          headlineEpistemic: "source",
          blocks: [
            {
              kind: "bullets",
              id: "b-stale",
              items: [
                {
                  lead: "Timeline",
                  detail: {
                    text: "Confirmed date from original branch",
                    epistemic: "source",
                    sourceRefs: [{ topicId: "b-timeline", field: "title" }],
                  },
                },
                {
                  lead: "Pending figure",
                  detail: {
                    text: "[TBD] confirm target conversion",
                    epistemic: "placeholder",
                    sourceRefs: [],
                  },
                },
              ],
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["b-timeline"],
          sourceHashes: { "b-timeline": computeTopicHash(doc.sheets[0].rootTopic.children[0]) },
        },
      ],
    };

    const readiness = inspectPitchExportReadiness(staleDeck, mutatedDoc.sheets[0]);
    expect(readiness.hasWarnings).toBe(true);
    expect(readiness.placeholderCount).toBe(1);
    expect(readiness.placeholderSlideIds).toEqual(["s-stale"]);
    expect(readiness.staleUpdatedSlideIds).toEqual(["s-stale"]);

    const guarded = guardStalePitchSlidesForDelivery(staleDeck, mutatedDoc.sheets[0]);
    expect(guarded.slides[0].headlineEpistemic).toBe("synthesis");
    const guardedBlock = guarded.slides[0].blocks[0];
    if (guardedBlock.kind === "bullets") {
      expect(guardedBlock.items[0].detail?.epistemic).toBe("synthesis");
      expect(guardedBlock.items[1].detail?.epistemic).toBe("placeholder");
    }
    expect(guarded.slides[0].speakerNotes.caveatsAndSources.some((c) => c.includes("re-verify"))).toBe(true);

    // 4. PitchIntentConfigSchema accepts all 10 supported locales
    const outlineWithJa = PitchOutlineSchema.safeParse({
      deckTitle: "日本市場展開計画",
      governingThought: "段階的なローカライズとパートナー連携を推進する。",
      intent: {
        scenario: "executive_briefing",
        density: "balanced",
        groundingMode: "map_only",
        language: "ja",
      },
      slides: [
        {
          slideId: "s1",
          order: 0,
          scqaStage: "cover",
          archetype: "hero-cover",
          headline: "日本市場展開計画",
          objective: "戦略目標の共有",
          sourceTopicIds: ["root"],
        },
      ],
    });
    expect(outlineWithJa.success).toBe(true);
  });

  it("Visual & Curatorial Guide Optimization: compiles Van-Gogh-style illustrated maps with Hero artwork, visual cards, preserved subtitles/callouts, VISUAL ASSETS digest, and zero bogus KPI risk tables", () => {
    const artDoc = createDocument([
      createSheet(
        "s-vangogh",
        "梵高经典作品导览",
        createTopic("root", "梵高经典作品导览", {
          subtitle: "从灯下的农家晚餐，到旋涡满布的夜空",
          image: { resourceId: "img-starry", width: 800, height: 600, pos: "top" },
          callout: {
            id: "c-root",
            title: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [
                    {
                      type: "text",
                      text: "只看三幅：先看《吃土豆的人》的手，再看《向日葵》的黄，最后沿《星月夜》的笔触走一圈。",
                    },
                  ],
                },
              ],
            },
          },
          children: [
            createTopic("b-indoor", "人物与室内", {
              subtitle: "饭桌上的双手，卧室里倾斜的线条",
              image: { resourceId: "img-bedroom", width: 800, height: 600, pos: "top" },
              children: [
                createTopic("w-potato", "《吃土豆的人》", {
                  subtitle: "灯下最值得看的，不是土豆，而是手",
                  properties: [
                    { key: "年代", value: "1885年", kind: "text" },
                    { key: "馆藏", value: "阿姆斯特丹梵高博物馆", kind: "text" },
                  ],
                }),
                createTopic("w-bedroom", "《阿尔勒的卧室》", {
                  subtitle: "床和地板把视线引向后端，平涂的色块又把空间拉回画面",
                  properties: [
                    { key: "年代", value: "1888年初版", kind: "text" },
                    { key: "馆藏", value: "阿姆斯特丹梵高博物馆", kind: "text" },
                  ],
                }),
              ],
            }),
            createTopic("b-flora", "花卉与田野", {
              subtitle: "从瓶中的花心，到铺满画面的麦田",
              image: { resourceId: "img-sunflowers", width: 800, height: 600, pos: "top" },
              children: [
                createTopic("w-sunflowers", "《向日葵》", {
                  subtitle: "伦敦版的15朵花，同在一瓶，却有不同的黄",
                  callout: {
                    id: "c-sun",
                    title: {
                      type: "doc",
                      content: [
                        {
                          type: "paragraph",
                          content: [
                            { type: "text", text: "《向日葵》不是单独一幅画；查馆藏时，要把版本和馆名一起记。" },
                          ],
                        },
                      ],
                    },
                  },
                  properties: [
                    { key: "年代", value: "1888–1889年", kind: "text" },
                    { key: "馆藏", value: "伦敦国家美术馆 (1888年版)", kind: "text" },
                  ],
                }),
                createTopic("w-irises", "《鸢尾花》", {
                  subtitle: "深紫色花丛里，一朵白花先抓住视线",
                  properties: [
                    { key: "年代", value: "1889年", kind: "text" },
                    { key: "馆藏", value: "洛杉矶盖蒂博物馆", kind: "text" },
                  ],
                }),
                createTopic("w-almond", "《盛开的杏花》", {
                  subtitle: "送给新生侄子的画：浅色花枝伸向蓝天",
                  properties: [
                    { key: "年代", value: "1890年", kind: "text" },
                    { key: "馆藏", value: "阿姆斯特丹梵高博物馆", kind: "text" },
                  ],
                }),
                createTopic("w-crows", "《麦田群鸦》", {
                  subtitle: "金黄的麦田与深蓝的天空之间，散着黑色鸦群",
                  properties: [
                    { key: "年代", value: "1890年", kind: "text" },
                    { key: "馆藏", value: "阿姆斯特丹梵高博物馆", kind: "text" },
                  ],
                }),
              ],
            }),
            createTopic("b-night", "夜景与灯光", {
              subtitle: "灯照在街角，倒映在水里，也能在天空中转起来",
              image: { resourceId: "img-starry", width: 800, height: 600, pos: "top" },
              children: [
                createTopic("w-cafe", "《夜晚的咖啡馆露台》", {
                  subtitle: "阿尔勒街角的暖黄煤气灯，衬着深蓝夜空",
                  properties: [
                    { key: "年代", value: "1888年", kind: "text" },
                    { key: "馆藏", value: "荷兰奥特洛·克勒勒-米勒博物馆", kind: "text" },
                  ],
                }),
                createTopic("w-rhone", "《罗纳河上的星夜》", {
                  subtitle: "岸边灯火在河面上拉出一道金色倒影",
                  properties: [
                    { key: "年代", value: "1888年", kind: "text" },
                    { key: "馆藏", value: "巴黎奥赛博物馆", kind: "text" },
                  ],
                }),
                createTopic("w-starry", "《星月夜》", {
                  subtitle: "天空横向卷动，前景柏树像火焰一样向上伸展",
                  properties: [
                    { key: "年代", value: "1889年6月", kind: "text" },
                    { key: "馆藏", value: "纽约现代艺术博物馆 (MoMA)", kind: "text" },
                  ],
                }),
              ],
            }),
          ],
        }),
      ),
    ]);

    for (const [id, sha] of [
      ["img-starry", "aaa111"],
      ["img-bedroom", "bbb222"],
      ["img-sunflowers", "ccc333"],
    ] as const) {
      artDoc.assets[id] = {
        resourceId: id,
        mimeType: "image/png",
        width: 800,
        height: 600,
        sha256: sha,
        dataBase64: "iVBORw0KGgo=",
      };
    }

    // 1. Signal digest includes VISUAL ASSETS with resourceIds and does NOT emit bogus missing_metrics gap
    const digest = extractPitchSignals(artDoc, "s-vangogh");
    expect(digest.gaps.some((g) => g.kind === "missing_metrics")).toBe(false);
    const serialized = serializePitchSignalDigest(digest);
    expect(serialized).toContain("## VISUAL ASSETS");
    expect(serialized).toContain('resourceId="img-starry"');
    expect(serialized).toContain('resourceId="img-sunflowers"');

    // 2. Smart compiler infers teaching_explainer, adds Hero visual, avoids dry corporate tables & bogus risk slide
    const deck = compileSmartPitchDeck(artDoc, { locale: "zh" });
    expect(deck.intent?.scenario).toBe("teaching_explainer");
    expect(deck.slides.some((s) => s.archetype === "risk-action-plan")).toBe(false);
    expect(deck.slides.some((s) => s.archetype === "comparison-matrix")).toBe(false);

    const cover = deck.slides[0];
    expect(cover.archetype).toBe("hero-cover");
    expect(cover.variant).toBe("editorial-split-visual");
    expect(cover.blocks.some((b) => b.kind === "visual-media" && b.mediaKind === "image" && b.resourceId === "img-starry")).toBe(true);

    // Executive thesis slide does NOT prefix root title onto root callout and attaches distinct branch images on pillar cards
    const thesis = deck.slides[1];
    expect(thesis.archetype).toBe("executive-thesis");
    const calloutBlk = thesis.blocks.find((b) => b.kind === "callout");
    if (calloutBlk?.kind === "callout") {
      expect(calloutBlk.content.text).toContain("只看三幅");
      expect(calloutBlk.content.text).not.toContain("梵高经典作品导览:");
    }
    const pillarCards = thesis.blocks.find((b) => b.kind === "cards");
    if (pillarCards?.kind === "cards") {
      const cardResIds = pillarCards.items.map((it) => it.imageResourceId).filter(Boolean);
      expect(cardResIds.length).toBeGreaterThanOrEqual(2);
      expect(new Set(cardResIds).size).toBe(cardResIds.length);
    }

    // Visual branches keep evocative subtitles & child callout instead of discarding them
    const floraSlide = deck.slides.find(
      (s) => s.archetype !== "executive-thesis" && s.sourceTopicIds.includes("b-flora"),
    );
    expect(floraSlide).toBeDefined();
    expect(floraSlide?.footerTakeaway?.text).toContain("《向日葵》不是单独一幅画");

    // 3. Hero cover visual layout positions visual-media on the right without overlapping header
    const layout = computeDeckLayout(deck);
    const coverLayout = layout.slides[0];
    const heroMediaRect = coverLayout.blockRects.find((b) => b.kind === "visual-media")?.rect;
    expect(heroMediaRect).toBeDefined();
    expect(heroMediaRect!.x).toBeGreaterThanOrEqual(coverLayout.headerRect.x + coverLayout.headerRect.w);

    // 4. Schema validates verified external imageUrl on visual-media & cards and rejects data:/svg payloads
    const validExtDeck: PitchDeckV2 = {
      ...deck,
      slides: [
        {
          ...deck.slides[0],
          blocks: [
            {
              kind: "visual-media",
              id: "ext-hero-img",
              mediaKind: "image",
              imageUrl: "https://upload.wikimedia.org/wikipedia/commons/starry-night.jpg",
              imageSourceUrl: "https://commons.wikimedia.org/wiki/File:Starry_Night.jpg",
              imageFit: "cover",
            },
            {
              kind: "cards",
              id: "ext-cards",
              items: [
                {
                  id: "c-1",
                  title: "《星月夜》",
                  badge: "1889 · MoMA",
                  imageUrl: "https://upload.wikimedia.org/wikipedia/commons/starry-night.jpg",
                  imageAlt: "Starry Night",
                  body: { text: "天空横向卷动", epistemic: "source", sourceRefs: [{ topicId: "w-starry" }] },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(PitchDeckV2Schema.safeParse(validExtDeck).success).toBe(true);

    const badBase64CardDeck: PitchDeckV2 = {
      ...validExtDeck,
      slides: [
        {
          ...validExtDeck.slides[0],
          blocks: [
            {
              kind: "cards",
              id: "bad-cards",
              items: [
                {
                  id: "c-bad",
                  title: "Bad",
                  imageUrl: "data:image/png;base64,iVBORw0KGgo=",
                  body: { text: "No inline data URI allowed", epistemic: "synthesis", sourceRefs: [] },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(PitchDeckV2Schema.safeParse(badBase64CardDeck).success).toBe(false);

    // 5. gcUnreferencedAssets retains assets referenced by card.imageResourceId
    const cardAssetDoc = createDocument([
      createSheet("s-card-gc", "Card GC", createTopic("root", "Card GC")),
    ]);
    const cardAsset = {
      resourceId: "img-card-only",
      mimeType: "image/png" as const,
      width: 400,
      height: 300,
      sha256: "cardgc123",
      dataBase64: "iVBORw0KGgo=",
    };
    const cardDeck = compileSmartPitchDeck(cardAssetDoc, { locale: "en" });
    cardDeck.slides[0].blocks = [
      {
        kind: "cards",
        id: "gc-cards",
        items: [
          {
            id: "c1",
            title: "Artwork",
            imageResourceId: "img-card-only",
            body: { text: "Protected asset", epistemic: "source", sourceRefs: [{ topicId: "root" }] },
          },
        ],
      },
    ];
    const { nextDoc: savedCardDoc } = applyMindmapCommand(cardAssetDoc, {
      type: "sheet/setPitchDeck",
      sheetId: "s-card-gc",
      pitchDeck: cardDeck,
      assets: { "img-card-only": cardAsset },
    });
    expect(savedCardDoc.assets["img-card-only"]).toBeDefined();
  });

  it("preserves image asset sourceUrl and alt through Zod + fast-validate, emits VISUAL ASSETS & img=resourceId in signal digest, and counts non-inlined external images in export readiness", () => {
    const doc = buildRichEnterpriseDoc();
    doc.assets["img-ext-1"] = {
      resourceId: "img-ext-1",
      mimeType: "image/jpeg",
      width: 800,
      height: 500,
      sha256: "extsha256",
      dataBase64: "",
      externalUrl: "https://cdn.example.org/photos/architecture.jpg",
      sourceUrl: "https://museum.example.org/collection/architecture",
      alt: "System architecture schematic diagram",
    };
    doc.sheets[0].rootTopic.children[0].image = {
      resourceId: "img-ext-1",
      width: 200,
      height: 120,
      pos: "top",
    };

    // Zod & fast-validate parity for sourceUrl + alt
    const zodParsed = MindmapDocumentSchema.safeParse(doc);
    const fastParsed = safeParseMindmapDocument(doc);
    expect(zodParsed.success).toBe(true);
    expect(fastParsed.success).toBe(true);
    if (zodParsed.success && fastParsed.success) {
      expect(fastParsed.data.assets["img-ext-1"]).toEqual(zodParsed.data.assets["img-ext-1"]);
      expect(fastParsed.data.assets["img-ext-1"].sourceUrl).toBe("https://museum.example.org/collection/architecture");
      expect(fastParsed.data.assets["img-ext-1"].alt).toBe("System architecture schematic diagram");
    }

    // Invalid javascript: sourceUrl is rejected by BOTH Zod and fast-validate
    const badDoc = structuredClone(doc);
    badDoc.assets["img-ext-1"].sourceUrl = "javascript:alert(1)";
    expect(MindmapDocumentSchema.safeParse(badDoc).success).toBe(false);
    expect(safeParseMindmapDocument(badDoc).success).toBe(false);

    // Signal digest exposes image provenance & exact resourceId in serialized outline
    const digest = extractPitchSignals(doc);
    const extSignal = digest.images.find((img) => img.resourceId === "img-ext-1");
    expect(extSignal).toMatchObject({
      resourceId: "img-ext-1",
      sourceUrl: "https://museum.example.org/collection/architecture",
      alt: "System architecture schematic diagram",
      hasExternalUrl: true,
    });
    expect(digest.branches[0].imageResourceId).toBe("img-ext-1");
    const serialized = serializePitchSignalDigest(digest, 16_000);
    expect(serialized).toContain("## VISUAL ASSETS");
    expect(serialized).toContain('resourceId="img-ext-1"');
    expect(serialized).toContain('alt="System architecture schematic diagram"');
    expect(serialized).toContain('src="https://museum.example.org/collection/architecture"');
    expect(serialized).toContain("img=img-ext-1");

    // Export readiness reports external non-inlined images when assets are passed
    const deckWithExtImg: PitchDeckV2 = {
      version: 2,
      deckId: "deck-ext-img",
      title: "Visual Deck",
      mode: "offline_smart",
      theme: { themeId: "editorial-porcelain" },
      generatedAt: new Date().toISOString(),
      slides: [
        {
          slideId: "s-img",
          archetype: "split-insight-visual",
          headline: "Visual Evidence",
          headlineEpistemic: "synthesis",
          blocks: [
            {
              kind: "visual-media",
              id: "vm-ext",
              mediaKind: "image",
              resourceId: "img-ext-1",
            },
          ],
          speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
          sourceTopicIds: ["b-timeline"],
          sourceHashes: { "b-timeline": computeTopicHash(doc.sheets[0].rootTopic.children[0]) },
        },
      ],
    };
    const readiness = inspectPitchExportReadiness(deckWithExtImg, doc.sheets[0], doc.assets);
    expect(readiness.externalImageCount).toBe(1);
    expect(readiness.externalImageSlideIds).toEqual(["s-img"]);
  });

  it("strips auto-generated AI router boilerplate (e.g. 'Strategy & ideation for ...', 'Scenario/Layout/Depth'), uses content language on Chinese maps in English UI, and avoids false KPI cards on museum/art counts", () => {
    // Reproduces the exact Monet mindmap scenario created under English UI with synthetic Stage-1 router metadata
    const monetDoc = createDocument([
      createSheet(
        "s-monet",
        "莫奈经典作品：从晨雾到睡莲",
        createTopic("root", "莫奈经典作品：从晨雾到睡莲", {
          subtitle: "在光影瞬息万变中，捕捉水、雾与时间的颜色",
          children: [
            createTopic("b-works", "作品图谱", {
              subtitle: "从捕捉转瞬即逝的景象，到反复描绘同一对象",
              children: [
                createTopic("w-haystacks", "《麦垛》系列", {
                  subtitle: "同一类麦垛，在雪地、晨光和夕阳下呈现不同色彩",
                  properties: [{ key: "芝加哥艺术博物馆馆藏", value: "6", kind: "number" }],
                }),
                createTopic("w-lilies", "《睡莲》系列", {
                  subtitle: "浮叶留在水面，天空和树影却仿佛沉入水中",
                  properties: [{ key: "橘园巨幅组画", value: "8", kind: "number" }],
                }),
                createTopic("w-sunrise", "《印象·日出》", {
                  subtitle: "勒阿弗尔港的晨雾与橘红日影，为印象派定名",
                  properties: [{ key: "年代", value: "1872年", kind: "text" }],
                }),
              ],
            }),
            createTopic("b-contrast", "对照路线", {
              subtitle: "先对比同一个对象，再理解莫奈的画廊看画视角",
              children: [
                createTopic("c-1", "鲁昂大教堂：不同时间的光影"),
                createTopic("c-2", "吉维尼花园：池塘与日本桥"),
              ],
            }),
            createTopic("b-evidence", "验证与辨识", {
              provenance: {
                origin: "source",
                citations: [
                  {
                    id: "cit-monet-1",
                    sourceName: "莫奈传记与馆藏目录",
                    sourceKind: "text",
                    quote: "《日出·印象》1872年创作，成为印象派名称的直接由来。",
                  },
                ],
              },
              children: [createTopic("ev-1", "奥赛与橘园美术馆对照")],
            }),
          ],
        }),
        {
          intent: {
            goal: 'Strategy & ideation for "莫奈经典作品"',
            scenario: "brainstorm_strategy",
            tone: "creative",
            granularity: "standard",
            criteria: [
              "Scenario: Strategy & ideation",
              "Layout: mindmap",
              "Depth: Standard balanced (3–4 levels)",
            ],
          },
        },
      ),
    ]);

    // 1. Signal digest strips synthetic router goal & criteria and skips museum/art counts as KPIs
    const digest = extractPitchSignals(monetDoc, "s-monet");
    expect(digest.kpiCandidates).toHaveLength(0);
    const serialized = serializePitchSignalDigest(digest);
    expect(serialized).not.toContain("Strategy & ideation");
    expect(serialized).not.toContain("Layout: mindmap");
    expect(serialized).not.toContain("Standard balanced");

    // 2. Smart compiler produces cohesive Chinese slides even when UI locale is "en"
    const deck = compileSmartPitchDeck(monetDoc, { locale: "en" });
    expect(deck.intent?.scenario).toBe("teaching_explainer");
    expect(deck.intent?.language).toBe("zh");
    expect(deck.intent?.goal).toBeUndefined();

    const deckJson = JSON.stringify(deck);
    expect(deckJson).not.toContain("Strategy & ideation");
    expect(deckJson).not.toContain("Layout: mindmap");
    expect(deckJson).not.toContain("Standard balanced");
    expect(deckJson).not.toContain("grounded key metrics");
    expect(deckJson).not.toContain("core structural branches");
    expect(deckJson).not.toContain("Grounded evidence from");
    expect(deckJson).not.toContain("Decision criteria");

    // 3. Does not turn Monet artwork catalog into a corporate KPI scorecard
    expect(deck.slides.some((s) => s.archetype === "kpi-scorecard")).toBe(false);
    // Executive thesis uses real content (root subtitle / curatorial chapters), never synthetic router goal
    const thesis = deck.slides.find((s) => s.archetype === "executive-thesis");
    expect(thesis).toBeDefined();
    expect(thesis?.headline).toContain("光影");
    expect(thesis?.subheadline).toBeUndefined();
  });
});
