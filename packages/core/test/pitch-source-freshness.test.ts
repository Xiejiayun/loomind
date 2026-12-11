import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck,
  computeDeckStaleness,
  computePitchTopicHashes,
  computeTopicHash,
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  extractPitchSignals,
  optimizeDeckRhythm,
  PitchDeckV2Schema,
  type MindmapSheet,
  type MindmapSummary,
  type MindmapTopic,
  type PitchDeckV2,
  type PitchSlideV2,
} from "../src/index.js";

function makeSheet(): MindmapSheet {
  return createSheet("sheet", "Delivery", createTopic("root", "Delivery", {
    children: ["a", "b", "c"].map((id) => createTopic(id, `Branch ${id}`, {
      children: [createTopic(`${id}-1`, "Shared title"), createTopic(`${id}-2`, "Shared title")],
    })),
  }));
}

function makeSummary(id: string, parentId: string, startIndex: number, endIndex = startIndex): MindmapSummary {
  return { id, parentId, startIndex, endIndex, brace: "curly", topic: createTopic(`${id}-topic`, `Conclusion ${id}`) };
}

function sourceSlide(topicId: string, hash: string): PitchSlideV2 {
  return {
    slideId: topicId, archetype: "structured-list", variant: "clean-list",
    headline: `Source ${topicId}`, headlineEpistemic: "source", blocks: [],
    speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
    sourceTopicIds: [topicId], sourceHashes: { [topicId]: hash },
  };
}

function deckFor(sheet: MindmapSheet, topicIds = ["root", "a", "b", "c"]): PitchDeckV2 {
  const hashes = computePitchTopicHashes(sheet);
  return {
    version: 2, deckId: "freshness", title: "Delivery", mode: "offline_smart",
    theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-11T00:00:00.000Z",
    slides: topicIds.map((id) => sourceSlide(id, hashes[id])),
  };
}

describe("Pitch source freshness", () => {
  it.each(["insert", "delete", "reorder", "deep edit"])("detects a subtree %s while an unrelated branch stays fresh", (operation) => {
    const sheet = makeSheet();
    const branch = sheet.rootTopic.children[0];
    branch.children[0].children.push(createTopic("deep", "Deep source"));
    const deck = deckFor(sheet);
    const before = JSON.stringify(deck);
    if (operation === "insert") branch.children.push(createTopic("inserted", "New source"));
    if (operation === "delete") branch.children.pop();
    if (operation === "reorder") branch.children.reverse();
    if (operation === "deep edit") branch.children[0].children[0].title = createRichText("Changed deep source");
    expect(computeDeckStaleness(deck, sheet)).toEqual({ root: "updated", a: "updated", b: "fresh", c: "fresh" });
    expect(JSON.stringify(deck)).toBe(before);
  });

  it("keeps appearance, collapse, positioning and timestamp-only changes fresh", () => {
    const sheet = makeSheet();
    sheet.intent = { goal: "Review delivery", updatedAt: "before" };
    sheet.summaries.push(makeSummary("summary", "a", 0));
    const deck = deckFor(sheet);
    const before = computePitchTopicHashes(sheet);
    sheet.title = "Display name";
    sheet.direction = "topDown";
    sheet.spacing = "compact";
    sheet.theme = { canvasColor: "#FF0000FF" };
    sheet.intent.updatedAt = "after";
    sheet.summaries[0].brace = "round";
    Object.assign(sheet.rootTopic.children[0], {
      collapsed: true, direction: "left", shape: "cloud", manualOffset: { dx: 19, dy: 31 }, customWidth: 240,
      style: { fillColor: "#FF0000FF", fontSize: 24 },
    });
    expect(computePitchTopicHashes(sheet)).toEqual(before);
    expect(Object.values(computeDeckStaleness(deck, sheet))).toEqual(["fresh", "fresh", "fresh", "fresh"]);
  });

  it("marks missing and legacy fingerprints unverified, and removed source IDs deleted", () => {
    const sheet = makeSheet();
    const deck = deckFor(sheet);
    deck.slides[0].sourceHashes = {};
    deck.slides[1].sourceHashes.a = "123456abcdef";
    delete deck.slides[2].sourceHashes.b;
    sheet.rootTopic.children.pop();
    expect(computeDeckStaleness(deck, sheet)).toEqual({ root: "updated", a: "updated", b: "updated", c: "deleted" });
    expect(computeTopicHash(sheet.rootTopic.children[0])).toMatch(/^v2:[a-f0-9]{12}$/);
  });

  it("keeps hashes aligned with the 40-reference cap and tracks descendants beyond it", () => {
    const sheet = makeSheet();
    const branch = sheet.rootTopic.children[0];
    branch.children = Array.from({ length: 60 }, (_, index) => createTopic(`wide-${index}`, `Source item ${index}`));
    const deck = compileSmartPitchDeck(createDocument([sheet]), { locale: "en" });
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    expect(Object.values(computeDeckStaleness(deck, sheet)).every((status) => status === "fresh")).toBe(true);
    const branchSlide = deck.slides.find((slide) => slide.sourceTopicIds[0] === "a")!;
    expect(branchSlide.sourceTopicIds).toHaveLength(40);
    for (const slide of deck.slides) {
      expect(slide.sourceTopicIds.length).toBeLessThanOrEqual(40);
      expect(Object.keys(slide.sourceHashes).length).toBeLessThanOrEqual(40);
      expect(slide.sourceTopicIds.every((id) => Boolean(slide.sourceHashes[id]))).toBe(true);
    }
    branch.children[59].note = { format: "markdown", text: "A changed source outside the reference cap" };
    expect(computeDeckStaleness(deck, sheet)[branchSlide.slideId]).toBe("updated");
  });

  it("hashes floating and summary descendants and their aggregate sources", () => {
    const sheet = makeSheet();
    sheet.floatingTopics.push(createTopic("floating", "Floating", { children: [createTopic("floating-child", "Floating detail")] }));
    const summary = makeSummary("summary", "a", 0, 1);
    summary.topic.children.push(createTopic("summary-child", "Summary detail"));
    sheet.summaries.push(summary);
    const doc = createDocument([sheet]);
    const hashes = computePitchTopicHashes(sheet);
    expect(extractPitchSignals(doc).topicHashes).toEqual(hashes);
    for (const id of ["floating", "floating-child", "summary-topic", "summary-child"]) expect(hashes[id]).toMatch(/^v2:/);
    const deck = deckFor(sheet, ["root", "a", "b", "floating", "floating-child", "summary-topic", "summary-child"]);
    summary.topic.children[0].title = createRichText("Changed summary detail");
    const summaryStatus = computeDeckStaleness(deck, sheet);
    expect(summaryStatus).toMatchObject({ root: "updated", a: "updated", b: "fresh", "summary-topic": "updated", "summary-child": "updated", floating: "fresh" });
    sheet.floatingTopics[0].children[0].title = createRichText("Changed floating detail");
    expect(computeDeckStaleness(deck, sheet)).toMatchObject({ floating: "updated", "floating-child": "updated", b: "fresh" });
    sheet.summaries = [];
    expect(computeDeckStaleness(deck, sheet)["summary-child"]).toBe("deleted");
  });

  it("invalidates an owning branch when local summaries are added or removed", () => {
    const sheet = makeSheet();
    const initial = deckFor(sheet);
    sheet.summaries.push(makeSummary("local", "a", 0));
    expect(computeDeckStaleness(initial, sheet)).toEqual({ root: "updated", a: "updated", b: "fresh", c: "fresh" });
    const withSummary = deckFor(sheet);
    sheet.summaries = [];
    expect(computeDeckStaleness(withSummary, sheet)).toEqual({ root: "updated", a: "updated", b: "fresh", c: "fresh" });
  });

  it("tracks root-level partial summaries only in covered branches and follows range moves", () => {
    const sheet = makeSheet();
    const initial = deckFor(sheet);
    sheet.summaries.push(makeSummary("partial", "root", 0));
    expect(computeDeckStaleness(initial, sheet)).toEqual({ root: "updated", a: "updated", b: "fresh", c: "fresh" });
    const withSummary = deckFor(sheet, ["root", "a", "b", "c", "partial-topic"]);
    sheet.summaries[0].startIndex = 1;
    sheet.summaries[0].endIndex = 1;
    expect(computeDeckStaleness(withSummary, sheet)).toEqual({ root: "updated", a: "updated", b: "updated", c: "fresh", "partial-topic": "updated" });
  });

  it("tracks overlapping summary precedence without making unrelated covered siblings stale", () => {
    const sheet = makeSheet();
    sheet.summaries.push(makeSummary("a-only", "root", 0), makeSummary("both", "root", 0, 1));
    const before = deckFor(sheet);
    sheet.summaries.reverse();
    expect(computeDeckStaleness(before, sheet)).toEqual({ root: "updated", a: "updated", b: "fresh", c: "fresh" });
    const reordered = deckFor(sheet);
    sheet.summaries.unshift(makeSummary("c-only", "root", 2));
    expect(computeDeckStaleness(reordered, sheet)).toEqual({ root: "updated", a: "fresh", b: "fresh", c: "updated" });
  });

  it("tracks newly selected whole-map summaries on the cover and source interpretation changes", () => {
    const sheet = makeSheet();
    const deck = compileSmartPitchDeck(createDocument([sheet]), { locale: "en" });
    const cover = deck.slides[0];
    expect(cover.sourceHashes.root).toBe(computePitchTopicHashes(sheet).root);
    sheet.summaries.push(makeSummary("global", "root", 0, 2));
    expect(computeDeckStaleness(deck, sheet)[cover.slideId]).toBe("updated");
    const withSummary = deckFor(sheet);
    sheet.structure = "timeline";
    expect(computeDeckStaleness(withSummary, sheet)).toEqual({ root: "updated", a: "fresh", b: "fresh", c: "fresh" });
    const withStructure = deckFor(sheet);
    sheet.intent = { goal: "Approve a different decision" };
    expect(computeDeckStaleness(withStructure, sheet)).toEqual({ root: "updated", a: "fresh", b: "fresh", c: "fresh" });
  });

  it("keeps authored-plan hashes anchored to the original sheet and catches deep source changes", () => {
    const sheet = makeSheet();
    sheet.summaries.push(makeSummary("original", "a", 0));
    sheet.pitchPlan = { slides: [{ id: "custom", topicId: "a", customTitle: "Approved copy", customNote: "Approved notes" }] };
    const doc = createDocument([sheet]);
    const before = JSON.stringify(doc);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    const hashes = computePitchTopicHashes(sheet);
    expect(deck.slides[0].sourceHashes.root).toBe(hashes.root);
    expect(deck.slides[1].sourceHashes.a).toBe(hashes.a);
    expect(Object.values(computeDeckStaleness(deck, sheet)).every((status) => status === "fresh")).toBe(true);
    expect(JSON.stringify(doc)).toBe(before);
    sheet.rootTopic.children[0].children[1].children.push(createTopic("new-deep", "New source"));
    expect(computeDeckStaleness(deck, sheet)[deck.slides[1].slideId]).toBe("updated");
  });

  it("hashes each node twice across the forest instead of recursively rehashing each subtree", () => {
    const sheet = makeSheet();
    let tail = createTopic("depth-60", "Leaf");
    for (let depth = 59; depth >= 0; depth -= 1) tail = createTopic(`depth-${depth}`, `Level ${depth}`, { children: [tail] });
    sheet.rootTopic.children = [tail, ...Array.from({ length: 500 }, (_, index) => createTopic(`wide-${index}`, `Item ${index}`))];
    sheet.summaries.push(makeSummary("wide-summary", "root", 0, 500));
    let reads = 0;
    let count = 0;
    const observe = (topic: MindmapTopic) => {
      const title = topic.title;
      count += 1;
      Object.defineProperty(topic, "title", { enumerable: true, get: () => { reads += 1; return title; } });
      topic.children.forEach(observe);
    };
    observe(sheet.rootTopic);
    observe(sheet.summaries[0].topic);
    const hashes = computePitchTopicHashes(sheet);
    expect(Object.keys(hashes)).toHaveLength(count);
    expect(reads).toBe(count * 2 + 1); // The root title is also checked for the sheet-title fallback.
  });

  it("can preserve an approved slide count while retaining default divider insertion", () => {
    const sheet = makeSheet();
    const hash = computePitchTopicHashes(sheet).a;
    const slides = Array.from({ length: 8 }, (_, index) => ({ ...sourceSlide("a", hash), slideId: `slide-${index}` }));
    const before = JSON.stringify(slides);
    const preserved = optimizeDeckRhythm(slides, "en", { insertSectionDivider: false });
    expect(preserved.map((slide) => slide.slideId)).toEqual(slides.map((slide) => slide.slideId));
    const withDivider = optimizeDeckRhythm(slides);
    expect(withDivider).toHaveLength(9);
    const divider = withDivider.find((slide) => slide.archetype === "section-divider")!;
    expect(divider.sourceHashes).toEqual({ a: hash });
    expect(JSON.stringify(slides)).toBe(before);
  });

  it("invalidates a global closing page when its relationship decision changes", () => {
    const sheet = makeSheet();
    sheet.relationships.push({ id: "tradeoff", fromId: "a", toId: "b", semanticKind: "contradicts", title: "Prioritize option A" });
    const doc = createDocument([sheet]);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    const closing = deck.slides.find((slide) => slide.slideId === "slide-closing-action")!;
    expect(JSON.stringify(closing)).toContain("Prioritize option A");
    expect(closing.sourceHashes.root).toBe(computePitchTopicHashes(sheet).root);
    expect(computeDeckStaleness(deck, sheet)[closing.slideId]).toBe("fresh");
    sheet.relationships[0].title = "Prioritize option B";
    expect(computeDeckStaleness(deck, sheet)[closing.slideId]).toBe("updated");
    expect(JSON.stringify(compileSmartPitchDeck(doc, { locale: "en" }))).toContain("Prioritize option B");
  });

  it("requires a global fingerprint for content grounded in relationship metadata", () => {
    const sheet = makeSheet();
    sheet.relationships.push({ id: "tradeoff", fromId: "a", toId: "b", title: "Dependency" });
    const deck = deckFor(sheet, ["a"]);
    deck.slides[0].blocks = [{ kind: "callout", id: "dependency", tone: "thesis", label: "Dependency", content: {
      text: "Dependency", epistemic: "source", sourceRefs: [{ topicId: "a", field: "relationship" }],
    } }];
    expect(computeDeckStaleness(deck, sheet).a).toBe("updated");
    deck.slides[0].sourceHashes.root = computePitchTopicHashes(sheet).root;
    expect(computeDeckStaleness(deck, sheet).a).toBe("fresh");
    sheet.relationships[0].title = "Changed dependency";
    expect(computeDeckStaleness(deck, sheet).a).toBe("updated");
  });

  it("tracks the sheet title only when it supplies an otherwise empty cover title", () => {
    const sheet = makeSheet();
    sheet.rootTopic.title = createRichText("  ");
    const doc = createDocument([sheet]);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    expect(deck.slides[0].headline).toBe("Delivery");
    sheet.title = "Updated fallback title";
    expect(computeDeckStaleness(deck, sheet)[deck.slides[0].slideId]).toBe("updated");
    expect(compileSmartPitchDeck(doc, { locale: "en" }).slides[0].headline).toBe("Updated fallback title");
  });

  it("checks content-only references when page-level source IDs are missing", () => {
    const sheet = makeSheet();
    const deck = deckFor(sheet, ["a"]);
    const slide = deck.slides[0];
    slide.sourceTopicIds = [];
    slide.sourceHashes = {};
    slide.blocks = [{ kind: "callout", id: "evidence", tone: "thesis", label: "Evidence", content: {
      text: "Source evidence", epistemic: "source", sourceRefs: [{ topicId: "a", field: "note" }],
    } }];
    expect(computeDeckStaleness(deck, sheet).a).toBe("updated");
    slide.sourceHashes.a = computePitchTopicHashes(sheet).a;
    expect(computeDeckStaleness(deck, sheet).a).toBe("fresh");
    sheet.rootTopic.children[0].note = { format: "markdown", text: "Changed source evidence" };
    expect(computeDeckStaleness(deck, sheet).a).toBe("updated");
    sheet.rootTopic.children.shift();
    expect(computeDeckStaleness(deck, sheet).a).toBe("deleted");
  });

  it("accepts ancestor coverage for content and diagram references but rejects untracked siblings", () => {
    const sheet = makeSheet();
    const deck = deckFor(sheet, ["a"]);
    const slide = deck.slides[0];
    slide.blocks = [
      { kind: "callout", id: "evidence", tone: "thesis", label: "Evidence", content: {
        text: "Source evidence", epistemic: "source", sourceRefs: [{ topicId: "a-1", field: "title" }],
      } },
      { kind: "subtree-diagram", id: "diagram", rootTopicId: "a", maxDepth: 3, highlightTopicIds: ["a-2"] },
    ];
    expect(computeDeckStaleness(deck, sheet).a).toBe("fresh");
    const diagram = slide.blocks[1];
    if (diagram.kind !== "subtree-diagram") throw new Error("Expected diagram");
    diagram.rootTopicId = "b";
    expect(computeDeckStaleness(deck, sheet).a).toBe("updated");
    diagram.rootTopicId = "a";
    diagram.highlightTopicIds = ["missing-highlight"];
    expect(computeDeckStaleness(deck, sheet).a).toBe("deleted");
  });

  it("uses a global root fingerprint to cover more than 40 content references", () => {
    const sheet = makeSheet();
    sheet.rootTopic.children = Array.from({ length: 64 }, (_, index) => createTopic(`source-${index}`, `Evidence ${index}`));
    const deck = deckFor(sheet, ["root"]);
    deck.slides[0].blocks = Array.from({ length: 4 }, (_, index) => ({
      kind: "callout", id: `evidence-${index}`, tone: "thesis", label: "Evidence", content: {
        text: "Source evidence", epistemic: "source",
        sourceRefs: sheet.rootTopic.children.slice(index * 16, (index + 1) * 16).map((topic) => ({ topicId: topic.id })),
      },
    }));
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    expect(computeDeckStaleness(deck, sheet).root).toBe("fresh");
    sheet.rootTopic.children[63].note = { format: "markdown", text: "Source outside the page-level reference budget changed" };
    expect(computeDeckStaleness(deck, sheet).root).toBe("updated");
    sheet.rootTopic.children.pop();
    expect(computeDeckStaleness(deck, sheet).root).toBe("deleted");
  });
});
