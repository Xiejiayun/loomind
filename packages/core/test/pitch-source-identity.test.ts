import { describe, expect, it } from "vitest";
import {
  collectPitchSlideGrounding, computeDeckSlideStaleness, computeDeckStaleness, computePitchTopicHashes,
  computeSlideLayout, createRichText, createSheet, createTopic, getPitchGroundedTextEntries,
  getPitchTextSurfaceEntries, guardStalePitchSlidesForDelivery, inspectPitchExportReadiness,
  type GroundedText, type PitchDeckV2, type PitchSlideV2, type SlideBlock,
} from "../src/index.js";

const text = (value: string): GroundedText => ({ text: value, epistemic: "source", sourceRefs: [] });
const pending = (value: string): GroundedText => ({
  text: value, epistemic: "placeholder", sourceRefs: [], groundingWarning: `Verify ${value}`,
});
const slide = (blocks: SlideBlock[], overrides: Partial<PitchSlideV2> = {}): PitchSlideV2 => ({
  slideId: "same", archetype: "structured-list", headline: "Source identity", headlineEpistemic: "source",
  blocks, speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {}, ...overrides,
});
const deck = (slides: PitchSlideV2[]): PitchDeckV2 => ({
  version: 2, deckId: "identity", title: "Identity", mode: "offline_smart",
  theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z", slides,
});

describe("Pitch source positions", () => {
  it.each([
    ["structured-list", undefined], ["hero-cover", undefined], ["split-insight-visual", "media-left"],
    ["kpi-scorecard", undefined], ["evidence-quote", undefined], ["quadrant-2x2", undefined],
    ["executive-thesis", undefined], ["executive-thesis", "decision-brief"], ["risk-action-plan", undefined],
  ] as const)("keeps original block positions in %s / %s", (archetype, variant) => {
    const blocks: SlideBlock[] = [
      { kind: "callout", id: "shared", tone: "thesis", label: "First", content: text("First statement") },
      { kind: "cards", id: "shared", items: [{ id: "shared", title: "Second card", body: text("Second content") }] },
      { kind: "visual-media", id: "shared", mediaKind: "equation", latex: "a+b" },
    ];
    const source = slide(archetype === "risk-action-plan" || variant === "decision-brief" ? blocks.slice(0, 2) : blocks,
      { archetype, ...(variant ? { variant } : {}) });
    const original = structuredClone(source);
    const unique = structuredClone(source);
    unique.blocks.forEach((block, index) => { block.id = `unique-${index}`; });
    const computed = computeSlideLayout(source);
    expect(computed.blockRects.map((block) => block.sourceIndex)).toEqual(source.blocks.map((_, index) => index));
    expect(computed.blockRects.map(({ rect, itemRects, contentLayout }) => ({ rect, itemRects, contentLayout })))
      .toEqual(computeSlideLayout(unique).blockRects.map(({ rect, itemRects, contentLayout }) => ({ rect, itemRects, contentLayout })));
    expect(computed.blockRects[1].contentLayout?.kind).toBe("cards");
    const content = computed.blockRects[1].contentLayout;
    if (content?.kind !== "cards") throw new Error("Expected cards");
    if (archetype === "hero-cover") {
      expect(content.omittedSourceIndices).toContain(0);
      expect(computed.normalizedSlide.speakerNotes.overflowText).toContain("Second content");
    } else {
      expect(content.items[0].title.text).toContain("Second");
    }
    expect(source).toEqual(original);
  });

  it("fits distinct same-ID card blocks from their own raw content", () => {
    const source = slide(["Alpha", "Beta"].map((label) => ({
      kind: "cards", id: "shared", items: [{ id: "shared", title: label, body: text(`${label} body`) }],
    })));
    const computed = computeSlideLayout(source);
    expect(computed.blockRects.map((block) => block.contentLayout?.kind === "cards" ? block.contentLayout.items[0].title.text : ""))
      .toEqual(["Alpha", "Beta"]);
  });

  it("retains the dropped fourth same-ID block and its own warning exactly once", () => {
    const source = slide([
      { kind: "callout", id: "shared", tone: "thesis", label: "Visible", content: text("Visible fact") },
      { kind: "quote", id: "second", verbatim: "Context", attribution: "Author", implication: text("Context") },
      { kind: "quote", id: "third", verbatim: "More context", attribution: "Author", implication: text("More context") },
      { kind: "callout", id: "shared", tone: "gap", label: "Omitted", content: pending("Fourth distinct claim") },
    ]);
    const computed = computeSlideLayout(source);
    expect(computed.blockRects.map((block) => block.sourceIndex)).toEqual([0, 1, 2]);
    expect(computed.normalizedSlide.speakerNotes.overflowText?.match(/Fourth distinct claim/g)).toHaveLength(2);
    expect(computed.normalizedSlide.speakerNotes.overflowText).not.toContain("Visible fact");
    expect(computed.normalizedSlide.groundingWarnings).toEqual([
      expect.objectContaining({ key: "overflow:block:3:callout:content", message: "Verify Fourth distinct claim" }),
    ]);
  });

  it("keeps repeated card and quadrant fields distinct without changing raw IDs", () => {
    const source = slide([
      { kind: "cards", id: "shared", items: ["First", "Second"].map((label) => ({
        id: "shared", title: `${label} title`, body: pending(`${label} card`), metric: { value: "1", sample: `${label} sample` },
      })) },
      { kind: "quadrant", id: "shared", xAxis: ["Low", "High"], yAxis: ["Low", "High"], items: [
        { id: "shared", label: "First quadrant", quadrant: "q1", rationale: pending("First rationale") },
        { id: "shared", label: "Second quadrant", quadrant: "q2", rationale: pending("Second rationale") },
      ] },
    ]);
    const entries = getPitchGroundedTextEntries(source);
    expect(new Set(entries.map((entry) => entry.key)).size).toBe(4);
    expect(collectPitchSlideGrounding(source).warnings.map((warning) => warning.message))
      .toEqual(["Verify First card", "Verify Second card", "Verify First rationale", "Verify Second rationale"]);
    const surfaces = getPitchTextSurfaceEntries(source);
    expect(new Set(surfaces.map((entry) => entry.key)).size).toBe(surfaces.length);
    expect(source.blocks.map((block) => block.id)).toEqual(["shared", "shared"]);
  });

  it("keeps an omitted same-ID card's full overflow without copying the first card", () => {
    const source = slide([{ kind: "cards", id: "cards", items: Array.from({ length: 7 }, (_, index) => ({
      id: "shared", title: `Card ${index}`, body: text(index === 6 ? "Seventh omitted body" : "Short body"),
    })) }]);
    const computed = computeSlideLayout(source);
    const content = computed.blockRects[0].contentLayout;
    if (content?.kind !== "cards") throw new Error("Expected cards");
    expect(content.items.map((item) => item.sourceIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(computed.normalizedSlide.speakerNotes.overflowText).toContain("Seventh omitted body");
    expect(computed.normalizedSlide.speakerNotes.overflowText).not.toContain("Card 0");
  });

  it("retains legacy archived warning keys after positional traversal changes", () => {
    const legacy = { key: "overflow:block:old-id:card:old-card", message: "Archived evidence still needs review" };
    expect(collectPitchSlideGrounding(slide([], { groundingWarnings: [legacy] })).warnings).toEqual([legacy]);
  });
});

describe("Pitch duplicate page freshness", () => {
  it.each([false, true])("downgrades only the stale raw page regardless of duplicate ID order (reverse=%s)", (reverse) => {
    const sheet = createSheet("sheet", "Sources", createTopic("root", "Sources", {
      children: [createTopic("a", "First"), createTopic("b", "Second")],
    }));
    const hashes = computePitchTopicHashes(sheet);
    const stale = slide([], { headline: "Stale", sourceTopicIds: ["a"], sourceHashes: { a: hashes.a } });
    const fresh = slide([], { headline: "Fresh", sourceTopicIds: ["b"], sourceHashes: { b: hashes.b } });
    const source = deck(reverse ? [fresh, stale] : [stale, fresh]);
    sheet.rootTopic.children[0].title = createRichText("Updated first");
    expect(computeDeckSlideStaleness(source, sheet)).toEqual(reverse ? ["fresh", "updated"] : ["updated", "fresh"]);
    expect(computeDeckStaleness(source, sheet)).toEqual({ same: "updated" });
    expect(inspectPitchExportReadiness(source, sheet).staleUpdatedSlideIds).toEqual(["same"]);
    const delivered = guardStalePitchSlidesForDelivery(source, sheet);
    expect(delivered.slides.find((page) => page.headline === "Stale")?.headlineEpistemic).toBe("synthesis");
    expect(delivered.slides.find((page) => page.headline === "Fresh")).toBe(fresh);
    stale.hidden = true;
    expect(inspectPitchExportReadiness(source, sheet).hasWarnings).toBe(false);
  });

  it("keeps the most severe summary for arbitrary raw IDs while preserving ordinal statuses", () => {
    const sheet = createSheet("sheet", "Sources", createTopic("root", "Sources"));
    const source = deck([
      slide([], { slideId: "__proto__", sourceTopicIds: ["gone"] }),
      slide([], { slideId: "__proto__", sourceTopicIds: ["root"] }),
      slide([], { slideId: "__proto__" }),
    ]);
    expect(computeDeckSlideStaleness(source, sheet)).toEqual(["deleted", "updated", "fresh"]);
    const summary = computeDeckStaleness(source, sheet);
    expect(Object.hasOwn(summary, "__proto__")).toBe(true);
    expect(summary["__proto__"]).toBe("deleted");
  });
});
