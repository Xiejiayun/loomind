import { describe, expect, it } from "vitest";
import {
  collectPitchSlideGrounding, computeDeckStaleness, computeSlideLayout, createDocument, createSheet, createTopic, extractPitchSignals, getPitchGroundedTextEntries, inspectPitchExportReadiness,
  PitchSlideV2Schema, type PitchDeckV2, type PitchSlideV2,
} from "@loomind/core";
import { verifyPitchDeck, verifyPitchSlide } from "../src/index.js";

const doc = createDocument([createSheet("sheet", "Research", createTopic("root", "Research context"))]);
const digest = extractPitchSignals(doc);
const slide = (overrides: Partial<PitchSlideV2> = {}): PitchSlideV2 => ({
  slideId: "verification", archetype: "structured-list", headline: "Research context", headlineEpistemic: "source",
  blocks: [{ kind: "bullets", id: "context", items: [{ lead: "Known context" }] }],
  speakerNotes: { talkingPoints: [], caveatsAndSources: Array.from({ length: 10 }, (_, index) => `Existing caveat ${index}`) },
  sourceTopicIds: [], sourceHashes: {}, ...overrides,
});

describe("verified Pitch source dependency tracking", () => {
  const sourceDocument = () => createDocument([createSheet("sheet", "Research", createTopic("root", "Research context", {
    children: Array.from({ length: 45 }, (_, index) => createTopic(`source-${index}`, "Supporting evidence")),
  }))]);

  it("tracks body, footer and diagram references when page source IDs are missing", () => {
    const sourceDoc = sourceDocument();
    const sourceDigest = extractPitchSignals(sourceDoc);
    const source = slide({ archetype: "subtree-spotlight", blocks: [
      { kind: "callout", id: "claim", tone: "thesis", label: "Evidence", content: { text: "Supporting evidence", epistemic: "source", sourceRefs: [{ topicId: "source-0" }] } },
      { kind: "subtree-diagram", id: "diagram", rootTopicId: "source-1", maxDepth: 1, highlightTopicIds: ["source-2"] },
    ], footerTakeaway: { text: "Supporting conclusion", epistemic: "source", sourceRefs: [{ topicId: "source-3" }, { topicId: "source-0" }] } });
    const before = structuredClone(source);
    const result = verifyPitchSlide(source, sourceDigest).slide;
    expect(new Set(result.sourceTopicIds)).toEqual(new Set(["source-0", "source-1", "source-2", "source-3"]));
    expect(result.sourceHashes).toEqual(Object.fromEntries(result.sourceTopicIds.map((id) => [id, sourceDigest.topicHashes[id]])));
    expect(computeDeckStaleness(deck([result]), sourceDoc.sheets[0])[result.slideId]).toBe("fresh");
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    expect(source).toEqual(before);
  });

  it("anchors more than 40 source dependencies without widening or pruning claim references", () => {
    const sourceDoc = sourceDocument();
    const source = slide({ archetype: "bento-grid", blocks: [{ kind: "cards", id: "evidence", items: Array.from({ length: 3 }, (_, index) => ({
      id: `claim-${index}`, title: "Evidence", body: { text: "Supporting evidence", epistemic: "source" as const,
        sourceRefs: Array.from({ length: 15 }, (__, offset) => ({ topicId: `source-${index * 15 + offset}`, field: "title" as const })),
      },
    })) }] });
    const before = structuredClone(source);
    const result = verifyPitchSlide(source, extractPitchSignals(sourceDoc)).slide;
    expect(result.sourceTopicIds).toHaveLength(40);
    expect(result.sourceTopicIds[0]).toBe("root");
    expect(Object.keys(result.sourceHashes)).toEqual(result.sourceTopicIds);
    expect(getPitchGroundedTextEntries(result).map(({ grounded }) => grounded.sourceRefs)).toEqual(getPitchGroundedTextEntries(source).map(({ grounded }) => grounded.sourceRefs));
    expect(computeDeckStaleness(deck([result]), sourceDoc.sheets[0])[result.slideId]).toBe("fresh");
    sourceDoc.sheets[0].rootTopic.children[44].note = { format: "markdown", text: "Changed supporting evidence" };
    expect(computeDeckStaleness(deck([result]), sourceDoc.sheets[0])[result.slideId]).toBe("updated");
    sourceDoc.sheets[0].rootTopic.children.pop();
    expect(computeDeckStaleness(deck([result]), sourceDoc.sheets[0])[result.slideId]).toBe("deleted");
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    expect(source).toEqual(before);
  });

  it("adds the global dependency for a claim that uses relationship metadata", () => {
    const sourceDoc = sourceDocument();
    const sheet = sourceDoc.sheets[0];
    sheet.relationships.push({ id: "link", fromId: "source-0", toId: "source-1", title: "Dependency" });
    const source = slide({ blocks: [{ kind: "callout", id: "relationship", tone: "thesis", label: "Dependency", content: {
      text: "Dependency", epistemic: "source", sourceRefs: [{ topicId: "source-0", field: "relationship" }],
    } }] });
    const result = verifyPitchSlide(source, extractPitchSignals(sourceDoc)).slide;
    expect(result.sourceTopicIds).toEqual(["source-0", "root"]);
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("fresh");
    sheet.relationships[0].title = "Reversed dependency";
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("updated");
  });

  it("keeps invalid body, page, quote and diagram references visible after pruning", () => {
    const source = slide({ sourceTopicIds: ["missing-page"], blocks: [
      { kind: "callout", id: "claim", tone: "thesis", label: "Evidence", content: {
        text: "Supporting evidence", epistemic: "source", sourceRefs: [{ topicId: "missing-body" }, { topicId: "root", citationId: "missing-citation" }],
      } },
      { kind: "subtree-diagram", id: "diagram", rootTopicId: "root", maxDepth: 1, highlightTopicIds: ["missing-highlight"] },
      { kind: "quote", id: "quote", verbatim: "Research context", attribution: "Research", citationId: "missing-quote" },
    ] });
    const result = verifyPitchSlide(source, digest).slide;
    const grounded = getPitchGroundedTextEntries(result).find(({ key }) => key === "block:0:callout:content")!.grounded;
    expect(grounded.epistemic).toBe("placeholder");
    expect(grounded.sourceRefs).toEqual([{ topicId: "root" }]);
    expect(grounded.groundingWarning).toContain("missing-body");
    expect(grounded.groundingWarning).toContain("missing-citation");
    const warnings = collectPitchSlideGrounding(result).warnings.map((warning) => warning.message).join(" ");
    expect(warnings).toContain("missing-page");
    expect(warnings).toContain("missing-highlight");
    expect(warnings).toContain("missing-quote");
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
  });

  it("does not let a global dependency make an unrelated quotation support the cited source", () => {
    const sourceDoc = sourceDocument();
    const source = slide({ archetype: "evidence-quote", blocks: [
      { kind: "quote", id: "quote", verbatim: "A different finding from the second report.", attribution: "First report", citationId: "citation-a" },
      { kind: "cards", id: "evidence", items: Array.from({ length: 3 }, (_, index) => ({
        id: `claim-${index}`, title: "Evidence", body: { text: "Supporting evidence", epistemic: "source" as const,
          sourceRefs: Array.from({ length: 15 }, (__, offset) => ({ topicId: `source-${index * 15 + offset}` })),
        },
      })) },
    ] });
    const result = verifyPitchSlide(source, extractPitchSignals(sourceDoc), { sourcePassages: [
      { id: "citation-a", sourceName: "First report", sourceKind: "text", quote: "The first report describes the original result." },
      { id: "citation-b", sourceName: "Second report", sourceKind: "text", quote: "A different finding from the second report." },
    ] });
    expect(result.slide.sourceTopicIds[0]).toBe("root");
    expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(true);
    expect(result.slide.blocks.some((block) => block.kind === "quote")).toBe(false);
  });
});
const deck = (slides: PitchSlideV2[]): PitchDeckV2 => ({
  version: 2, deckId: "deck", title: "Research", mode: "ai_synthesized", theme: { themeId: "executive-slate", showEpistemicBadges: false }, slides,
  generatedAt: "2026-12-11T00:00:00.000Z",
});

describe("persistent verification warnings", () => {
  it("retains a headline failure with full notes and exposes only visible slides to readiness", () => {
    const source = slide({ headline: "Revenue increased 999%." });
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest).slide;
    expect(result.groundingWarnings).toEqual([{ key: "surface:headline", message: "Verify headline figure(s): 999%" }]);
    expect(result.speakerNotes.caveatsAndSources).toHaveLength(10);
    const readiness = inspectPitchExportReadiness(deck([result, { ...result, slideId: "hidden", hidden: true }]));
    expect(readiness.hasWarnings).toBe(true);
    expect(readiness.placeholderCount).toBe(1);
    expect(readiness.placeholderSlideIds).toEqual([result.slideId]);
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    expect(source).toEqual(original);
  });

  it("clears corrected surface failures on revalidation without guessing from epistemic tags", () => {
    const flagged = verifyPitchSlide(slide({ headline: "Revenue increased 999%." }), digest).slide;
    const corrected = verifyPitchSlide({ ...flagged, headline: "What remains to be validated?" }, digest).slide;
    expect(corrected.groundingWarnings).toBeUndefined();
    expect(collectPitchSlideGrounding(corrected).hasWarnings).toBe(false);
  });

  it("keeps the original long headline and flags its excerpt even when notes are full", () => {
    const source = slide({ headline: `${"Detailed delivery context ".repeat(5)}has achieved 999%.` });
    source.speakerNotes.overflowText = "Known background. ".repeat(140).slice(0, 2400);
    const original = structuredClone(source);
    const flagged = verifyPitchSlide(source, digest).slide;
    expect(flagged.headline).toBe(source.headline);
    expect(flagged.speakerNotes.overflowText).toBe(source.speakerNotes.overflowText);
    expect(flagged.groundingWarnings).toContainEqual({ key: "surface:headline", message: "Verify headline figure(s): 999%" });
    const reverified = verifyPitchSlide(flagged, digest).slide;
    expect(reverified.headline).toBe(source.headline);
    expect(reverified.groundingWarnings).toContainEqual({ key: "surface:headline", message: "Verify headline figure(s): 999%" });
    expect(collectPitchSlideGrounding(reverified).hasWarnings).toBe(true);
    const beforeLayout = structuredClone(reverified);
    const display = computeSlideLayout(reverified);
    // Header delivery is fitted once into its shared box; the compatibility
    // slide retains the original header and its warning identity.
    expect(display.normalizedSlide.headline).toBe(source.headline);
    expect(display.headerLayout.headline.excerpted).toBe(true);
    expect(display.headerLayout.headline.text).not.toContain("999%");
    expect(display.headerLayout.headline.lines.join("\n")).not.toContain("999%");
    expect(source.headline.startsWith(display.headerLayout.headline.text.slice(0, -1))).toBe(true);
    expect(display.normalizedSlide.groundingWarnings).toContainEqual({ key: "surface:headline", message: "Verify headline figure(s): 999%" });
    expect(display.grounding.hasWarnings).toBe(true);
    expect(display.grounding.warnings).toContainEqual({ key: "surface:headline", message: "Verify headline figure(s): 999%" });
    expect(display.footerWarningRect).toBeDefined();
    expect(display.notesTruncated).toBe(true);
    expect(display.normalizedSlide.speakerNotes.overflowText!.length).toBeLessThanOrEqual(2400);
    expect(display.normalizedSlide.speakerNotes.overflowText).toContain("Some detail exceeds the notes limit");
    expect(reverified).toEqual(beforeLayout);
    expect(source).toEqual(original);
    expect(PitchSlideV2Schema.safeParse(reverified).success).toBe(true);
  });

  it("captures auxiliary titles separately and clears them after a correction", () => {
    const source = slide({ blocks: [{ kind: "cards", id: "results", items: [{ id: "reach", title: "Reach grew 777%", body: { text: "Context", epistemic: "synthesis", sourceRefs: [] } }] }] });
    const result = verifyPitchSlide(source, digest).slide;
    expect(result.groundingWarnings?.some((warning) => warning.key === "surface:0:card:0:title")).toBe(true);
    expect(collectPitchSlideGrounding(result).hasWarnings).toBe(true);
    const block = result.blocks[0];
    if (block.kind !== "cards") throw new Error("Expected card");
    block.items[0].title = "Reach needs study";
    expect(collectPitchSlideGrounding(verifyPitchSlide(result, digest).slide).hasWarnings).toBe(false);
  });

  it("keeps excess placeholder requirements visible after the placeholder count cap", () => {
    const result = verifyPitchSlide(slide({ blocks: [{ kind: "bullets", id: "pending", items: Array.from({ length: 4 }, (_, index) => ({
      lead: `Pending ${index}`, detail: { text: "Requires source confirmation", epistemic: "placeholder" as const, sourceRefs: [], placeholderPrompt: `Verify item ${index}` },
    })) }] }), digest);
    expect(result.placeholderCount).toBe(2);
    expect(collectPitchSlideGrounding(result.slide).count).toBe(4);
  });

  it("preserves an approved eight-slide count while adjusting visual rhythm", () => {
    const source = deck(Array.from({ length: 8 }, (_, index) => slide({ slideId: `slide-${index}` })));
    expect(verifyPitchDeck(source, digest).deck.slides.map((entry) => entry.slideId)).toEqual(source.slides.map((entry) => entry.slideId));
  });
});
