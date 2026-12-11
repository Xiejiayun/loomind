import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck,
  computeDeckLayout,
  computeDeckStaleness,
  computePitchTopicHashes,
  computeTopicHash,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  getPitchDeckJsonByteLength,
  optimizeDeckRhythm,
  PITCH_DECK_MAX_JSON_BYTES,
  PITCH_DECK_MAX_SLIDES,
  PitchDeckV2Schema,
  PitchSlideV2Schema,
  type MindmapDocument,
  type MindmapTopic,
  type PitchDeckV2,
  type PitchSlideV2,
} from "../src/index.js";

function makeDocument(children: MindmapTopic[], root: Partial<MindmapTopic> = {}): MindmapDocument {
  return createDocument([createSheet("sheet", "Presentation", createTopic("root", "Presentation", { ...root, children }))]);
}

function expectValid(deck: PitchDeckV2) {
  expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
  expect(deck.slides.length).toBeLessThanOrEqual(PITCH_DECK_MAX_SLIDES);
  expect(getPitchDeckJsonByteLength(deck)).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
  expect(new Set(deck.slides.map((slide) => slide.slideId)).size).toBe(deck.slides.length);
}

describe("offline Pitch content fidelity", () => {
  it("paginates milestones and actions in source order without dropping later items", () => {
    const doc = makeDocument([
      createTopic("roadmap", "Rollout Roadmap", {
        structure: "timeline",
        children: Array.from({ length: 7 }, (_, index) => createTopic(`milestone-${index}`, `Milestone ${index + 1}`)),
      }),
      createTopic("actions", "Required Actions", {
        children: Array.from({ length: 8 }, (_, index) => createTopic(`action-${index}`, `Action ${index + 1}`, {
          task: { status: "todo", owner: `Owner ${index + 1}` },
        })),
      }),
    ]);
    const before = JSON.stringify(doc);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    const timelines = deck.slides.flatMap((slide) => slide.blocks.filter((block) => block.kind === "timeline"));
    expect(timelines.map((block) => block.items.length)).toEqual([5, 2]);
    expect(timelines.flatMap((block) => block.items.map((item) => item.title)))
      .toEqual(Array.from({ length: 7 }, (_, index) => `Milestone ${index + 1}`));
    expect(timelines.flatMap((block) => block.items.map((item) => item.step)))
      .toEqual(["01", "02", "03", "04", "05", "06", "07"]);
    const actionTables = deck.slides.filter((slide) => slide.sourceTopicIds.includes("actions"))
      .flatMap((slide) => slide.blocks.filter((block) => block.kind === "table"));
    expect(actionTables.map((block) => block.rows.length)).toEqual([6, 2]);
    expect(actionTables.flatMap((block) => block.rows.map((row) => row.cells[0].text)))
      .toEqual(Array.from({ length: 8 }, (_, index) => `Action ${index + 1}`));
    expect(JSON.stringify(doc)).toBe(before);
    expectValid(deck);
  });

  it("visibly identifies representative table and KPI output as a selected summary", () => {
    const doc = makeDocument([
      createTopic("comparison", "Supplier comparison", {
        children: Array.from({ length: 9 }, (_, index) => createTopic(`option-${index}`, `Supplier ${index + 1}`, {
          properties: [{ key: "Approach", value: `Method ${index}`, kind: "text" }, { key: "Owner", value: `Team ${index}`, kind: "text" }],
        })),
      }),
      createTopic("metrics", "KPI metrics", {
        children: Array.from({ length: 8 }, (_, index) => createTopic(`metric-${index}`, `Metric ${index + 1}`, {
          properties: [{ key: "Rate", value: `${index + 20}%`, kind: "number" }],
        })),
      }),
    ]);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    expect(deck.slides.some((slide) => slide.archetype === "comparison-matrix")).toBe(true);
    const scorecard = deck.slides.find((slide) => slide.archetype === "kpi-scorecard");
    expect(scorecard?.blocks.find((block) => block.kind === "cards")?.items).toHaveLength(4);
    expect(deck.slides[0].footerTakeaway?.text).toBe("Selected summary; see the mind map for full content.");
    expect(deck.slides[0].footerTakeaway?.epistemic).toBe("synthesis");
    expect(computeDeckLayout(deck).slides[0].normalizedSlide.footerTakeaway).toEqual(deck.slides[0].footerTakeaway);
    expectValid(deck);
  });

  it("discloses the 30-slide limit and retains the closing action", () => {
    const doc = makeDocument(Array.from({ length: 45 }, (_, index) => createTopic(`branch-${index}`, `Workstream ${index}`, {
      children: [createTopic(`detail-${index}`, `Specific deliverable ${index}`)],
    })), { task: { status: "blocked", owner: "Release owner" } });
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    expect(deck.slides).toHaveLength(30);
    expect(deck.slides.at(-1)?.slideId).toBe("slide-closing-action");
    expect(deck.slides[0].footerTakeaway?.text).toContain("30-slide limit reached");
    expect(deck.slides[0].footerTakeaway?.text).toContain("some content is omitted");
    expectValid(deck);
  });

  it("keeps a visible 128 KiB notice when large Chinese content needs compaction", () => {
    const doc = makeDocument(Array.from({ length: 28 }, (_, branchIndex) => createTopic(`branch-${branchIndex}`, `主题篇章${branchIndex}`, {
      children: Array.from({ length: 6 }, (_, index) => createTopic(`item-${branchIndex}-${index}`, `事项${index}${"完整标题".repeat(32)}`, {
        note: { format: "markdown", text: `证据${branchIndex}-${index}${"来源中的细节与解释。".repeat(100)}` },
      })),
    })));
    const before = JSON.stringify(doc);
    const deck = compileSmartPitchDeck(doc, { locale: "zh" });
    expect(deck.slides[0].footerTakeaway?.text).toContain("128 KiB");
    expect(deck.slides[0].footerTakeaway?.text).toContain("部分内容未纳入");
    expect(JSON.stringify(doc)).toBe(before);
    expectValid(deck);
  });

  it("honors authored order, repeated sources, title/note overrides and hidden source boundaries", () => {
    const a = createTopic("a", "Original A", { note: { format: "markdown", text: "Original A note" }, children: [createTopic("a-child", "A detail")] });
    const b = createTopic("b", "Original B", { note: { format: "markdown", text: "Old B note" }, children: [createTopic("b-child", "B detail")] });
    const secret = createTopic("secret", "PRIVATE TITLE", {
      note: { format: "markdown", text: "PRIVATE NOTE" },
      task: { status: "blocked", owner: "PRIVATE OWNER" },
      provenance: { origin: "source", citations: [{ id: "private-citation", sourceName: "PRIVATE SOURCE", sourceKind: "text", quote: "PRIVATE QUOTE" }] },
    });
    const doc = makeDocument([a, b, secret]);
    const sheet = doc.sheets[0];
    sheet.summaries = [{ id: "summary", parentId: "root", startIndex: 2, endIndex: 2, brace: "curly", topic: createTopic("summary-topic", "PRIVATE SUMMARY") }];
    sheet.relationships = [{ id: "relationship", fromId: "secret", toId: "a", semanticKind: "contradicts", title: "PRIVATE RELATIONSHIP" }];
    sheet.pitchPlan = { slides: [
      { id: "plan-b", topicId: "b", customTitle: "Approved B", customNote: "Presenter B note" },
      { id: "plan-a", topicId: "a", customTitle: "Approved A" },
      { id: "plan-secret", topicId: "secret", hidden: true },
      { id: "plan-b-again", topicId: "b", customTitle: "B revisited", customNote: "" },
    ] };
    const before = JSON.stringify(doc);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    expect(deck.slides.slice(1).map((slide) => slide.headline)).toEqual(["Approved B", "Approved A", "B revisited"]);
    expect(deck.slides[1].speakerNotes.talkingPoints[0]).toBe("Presenter B note");
    expect(deck.slides[2].speakerNotes.talkingPoints[0]).toBe("Original A note");
    expect(JSON.stringify(deck.slides[3])).not.toContain("Old B note");
    expect(JSON.stringify(deck)).not.toContain("PRIVATE");
    expect(deck.slides[1].sourceHashes.b).toBe(computeTopicHash(b));
    expect(deck.slides[0].sourceHashes.root).toBe(computePitchTopicHashes(sheet).root);
    expect(Object.values(computeDeckStaleness(deck, sheet)).every((status) => status === "fresh")).toBe(true);
    expect(JSON.stringify(doc)).toBe(before);
    expectValid(deck);
  });

  it.each(["hidden", "missing"])("keeps a safe empty page for a %s authored plan", (kind) => {
    const doc = makeDocument([createTopic("private", "PRIVATE BRANCH")], {
      note: { format: "markdown", text: "PRIVATE ROOT NOTE" },
      callout: { id: "private-callout", title: createRichText("PRIVATE ROOT CALLOUT") },
    });
    doc.sheets[0].pitchPlan = { slides: [{ id: "plan", topicId: kind === "hidden" ? "private" : "missing", hidden: kind === "hidden" }] };
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0].headline).toBe("No visible sections");
    expect(JSON.stringify(deck)).not.toContain("PRIVATE");
    expectValid(deck);
  });

  it("respects the legacy deep-children switch and safely supports a root-topic entry", () => {
    const doc = makeDocument([createTopic("branch", "Architecture", { children: [
      createTopic("child", "Storage", { children: [createTopic("grandchild", "Blocks", {
        children: [createTopic("deep", "Deep detail sentinel")],
      })] }),
    ] })]);
    doc.sheets[0].pitchPlan = { slides: [{ id: "plan", topicId: "branch" }] };
    const shallow = compileSmartPitchDeck(doc, { locale: "en" });
    expect(JSON.stringify(shallow)).toContain("Blocks");
    expect(JSON.stringify(shallow)).not.toContain("Deep detail sentinel");
    doc.sheets[0].pitchPlan.slides[0].includeDeepChildren = true;
    const deep = compileSmartPitchDeck(doc, { locale: "en" });
    expect(JSON.stringify(deep)).toContain("Deep detail sentinel");
    doc.sheets[0].pitchPlan.slides.unshift({ id: "root-plan", topicId: "root", customTitle: "Whole map" });
    expectValid(compileSmartPitchDeck(doc, { locale: "en" }));
    expectValid(shallow);
    expectValid(deep);
  });

  it("uses the default smart source when an authored plan is empty", () => {
    const doc = makeDocument([createTopic("a", "Original visible section")]);
    doc.sheets[0].pitchPlan = { slides: [] };
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    expect(JSON.stringify(deck)).toContain("Original visible section");
    expectValid(deck);
  });

  it.each([
    ["zh", "莫奈作品选读", "从代表作品和系列对照理解莫奈如何表现光线与时间。", "同一系列不等于完全相同的构图；比较前应核对作品年代、尺寸与构图差异。"],
    ["en", "Project overview", "This presentation explains the full delivery programme and its supporting evidence; the source context remains important when evaluating the proposed next steps.", "A single supplier estimate does not establish a programme-wide budget; other work remains."],
  ] as const)("keeps a local caveat out of the global %s thesis and avoids half-sentence headlines", (locale, title, note, caveat) => {
    const doc = makeDocument([
      createTopic("local", "Local comparison", { callout: { id: "local-callout", title: createRichText(caveat) }, children: [createTopic("detail", "Detail")] }),
      createTopic("other", "Other context"),
    ], { title: createRichText(title), subtitle: "1840–1926", note: { format: "markdown", text: note } });
    doc.sheets[0].summaries = [{ id: "partial-summary", parentId: "root", startIndex: 0, endIndex: 0, brace: "curly", topic: createTopic("partial-topic", "A local conclusion only") }];
    const deck = compileSmartPitchDeck(doc, { locale });
    const thesis = deck.slides.find((slide) => slide.archetype === "executive-thesis")!;
    const content = thesis.blocks.find((block) => block.kind === "callout")!.content;
    expect(content.text).toBe(note);
    expect(content.sourceRefs).toEqual([{ topicId: "root", field: "note" }]);
    expect(deck.governingThought).toBe(note);
    expect(thesis.headline).not.toContain("Local comparison");
    expect(thesis.headline).not.toMatch(/[；;…]$/);
    expectValid(deck);
  });

  it("prioritizes explicit goals and whole-map summaries while retaining root callouts and subtitle fallbacks", () => {
    const doc = makeDocument([createTopic("a", "First"), createTopic("b", "Second")], {
      callout: { id: "root-callout", title: createRichText("Root-wide direction") },
      note: { format: "markdown", text: "Root purpose" },
      subtitle: "Root subtitle",
    });
    const sheet = doc.sheets[0];
    sheet.summaries = [
      { id: "partial", parentId: "root", startIndex: 0, endIndex: 0, brace: "curly", topic: createTopic("partial-topic", "LOCAL SUMMARY") },
      { id: "global", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly", topic: createTopic("global-topic", "Whole-map summary") },
    ];
    const governing = () => compileSmartPitchDeck(doc, { locale: "en" }).governingThought;
    expect(governing()).toBe("Whole-map summary");
    sheet.intent = { goal: "Approve the agreed next step" };
    expect(governing()).toBe("Approve the agreed next step");
    delete sheet.intent;
    sheet.summaries = sheet.summaries.slice(0, 1);
    expect(governing()).toBe("Root-wide direction");
    delete sheet.rootTopic.callout;
    expect(governing()).toBe("Root purpose");
    sheet.rootTopic.note = { format: "markdown", text: "  " };
    expect(governing()).toBe("Root subtitle");
    delete sheet.rootTopic.subtitle;
    expect(governing()).not.toContain("LOCAL SUMMARY");
  });

  it("uses only whole-map summaries as a cover subtitle fallback", () => {
    const doc = makeDocument([createTopic("a", "First section"), createTopic("b", "Second section")]);
    doc.sheets[0].summaries = [
      { id: "local", parentId: "root", startIndex: 0, endIndex: 0, brace: "curly", topic: createTopic("local-summary", "Conclusion for the first section only") },
    ];
    const partial = compileSmartPitchDeck(doc, { locale: "en" });
    expect(partial.slides[0].subheadline).toBe("Structured across First section, Second section");
    expect(partial.governingThought).not.toContain("Conclusion for the first section only");
    doc.sheets[0].summaries.push({
      id: "global", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly",
      topic: createTopic("global-summary", "A summary covering both sections"),
    });
    const global = compileSmartPitchDeck(doc, { locale: "en" });
    expect(global.slides[0].subheadline).toBe("A summary covering both sections");
    expect(global.governingThought).toBe("A summary covering both sections");
    expectValid(partial);
    expectValid(global);
  });

  it("retains accompanying evidence when changing a list to cards, with schema-safe IDs", () => {
    const slide: PitchSlideV2 = {
      slideId: "s".repeat(64),
      archetype: "structured-list",
      variant: "clean-list",
      headline: "Evidence and recommendations",
      headlineEpistemic: "source",
      blocks: [
        { kind: "quote", id: "quote", verbatim: "The source evidence remains relevant.", attribution: "Research" },
        { kind: "bullets", id: "bullets", items: [{ lead: "First" }, { lead: "Second" }, { lead: "Third" }] },
        {
          kind: "visual-media", id: "chart", mediaKind: "chart", chartType: "bar",
          categories: ["Observed"], series: [{ name: "Count", values: [12] }],
        },
        {
          kind: "callout", id: "callout", tone: "warning", label: "Caveat",
          content: { text: "Source conditions still apply.", epistemic: "source", sourceRefs: [{ topicId: "root", field: "note" }] },
        },
      ],
      speakerNotes: { talkingPoints: ["Discuss the evidence."], caveatsAndSources: ["Research"] },
      sourceTopicIds: ["root"],
      sourceHashes: { root: "original-hash" },
    };
    const slides = [{ ...slide, slideId: "previous" }, slide];
    const before = JSON.stringify(slides);
    expect(slides.every((item) => PitchSlideV2Schema.safeParse(item).success)).toBe(true);
    const optimized = optimizeDeckRhythm(slides);
    const converted = optimized[1];
    expect(converted.archetype).toBe("bento-grid");
    expect(converted.blocks.map((block) => block.kind)).toEqual(["quote", "cards", "visual-media", "callout"]);
    for (const index of [0, 2, 3]) expect(converted.blocks[index]).toEqual(slide.blocks[index]);
    expect(converted.speakerNotes).toEqual(slide.speakerNotes);
    expect(converted.sourceHashes).toEqual(slide.sourceHashes);
    expect(JSON.stringify(slides)).toBe(before);
    expect(optimized.every((item) => PitchSlideV2Schema.safeParse(item).success)).toBe(true);
  });

  it.each(["long lead", "task status"])("keeps a list when cards cannot preserve its %s", (kind) => {
    const slide: PitchSlideV2 = {
      slideId: "current",
      archetype: "structured-list",
      variant: "clean-list",
      headline: "Complete source content",
      headlineEpistemic: "synthesis",
      blocks: [{
        kind: "bullets", id: "bullets", items: [
          kind === "long lead" ? { lead: "A".repeat(180) } : { lead: "Task", status: "blocked" },
          { lead: "Second" }, { lead: "Third" },
        ],
      }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };
    const slides = [{ ...slide, slideId: "previous" }, slide];
    const before = JSON.stringify(slides);
    expect(PitchSlideV2Schema.safeParse(slide).success).toBe(true);
    const optimized = optimizeDeckRhythm(slides);
    expect(optimized[1].archetype).toBe("structured-list");
    expect(optimized[1].variant).toBe("numbered-list");
    expect(optimized[1].blocks).toEqual(slide.blocks);
    expect(JSON.stringify(slides)).toBe(before);
    expect(optimized.every((item) => PitchSlideV2Schema.safeParse(item).success)).toBe(true);
  });
});
