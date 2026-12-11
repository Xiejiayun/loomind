import { describe, expect, it } from "vitest";
import {
  collectPitchSlideGrounding, computeDeckStaleness, computeSlideLayout, createDocument, createSheet, createTopic,
  extractPitchSignals, getPitchGroundingClaimKey, inspectPitchExportReadiness, PitchSlideV2Schema,
  type GroundedText, type PitchChartCandidate, type PitchDeckV2, type PitchSlideV2, type SlideBlock,
  type VisualMediaSlideBlock,
} from "@loomind/core";
import { verifyPitchDeck, verifyPitchSlide } from "../src/index.js";

function fixture(extraEvidence = 0) {
  const doc = createDocument([createSheet("sensors", "Sensor measurements", createTopic("root", "Sensor measurements", {
    children: [
      createTopic("measurements", "Sensor comparison", { children: [
        createTopic("sensor-a", "Sensor A", { properties: [{ key: "Latency", value: "120ms", kind: "number" }] }),
        createTopic("sensor-b", "Sensor B", { properties: [{ key: "Latency", value: "240ms", kind: "number" }] }),
      ] }),
      createTopic("context", "Reviewed qualitative context"),
      ...Array.from({ length: extraEvidence }, (_, index) => createTopic(`evidence-${index}`, "Supporting evidence")),
    ],
  }))]);
  const digest = extractPitchSignals(doc, "sensors");
  const candidate = digest.chartCandidates.find(item => item.parentId === "measurements");
  if (!candidate) throw new Error("Expected structured sensor chart source");
  return { doc, digest, candidate, sheet: doc.sheets[0] };
}

function chart(candidate: PitchChartCandidate, overrides: Partial<VisualMediaSlideBlock> = {}): VisualMediaSlideBlock {
  return { kind: "visual-media", id: "chart", mediaKind: "chart", chartType: "col", unit: candidate.unit,
    categories: [...candidate.categories], series: candidate.series.map(item => ({ name: item.name, values: [...item.values] })), ...overrides };
}
function swapped(candidate: PitchChartCandidate, overrides: Partial<VisualMediaSlideBlock> = {}) {
  return chart(candidate, { series: [{ name: "Latency", values: [240, 120] }], ...overrides });
}
function slide(blocks: SlideBlock[], overrides: Partial<PitchSlideV2> = {}): PitchSlideV2 {
  return { slideId: "sensor-slide", archetype: "split-insight-visual", headline: "Sensor latency comparison", headlineEpistemic: "source", blocks,
    speakerNotes: { openingHook: "Original opening.", talkingPoints: ["Original talking point."], caveatsAndSources: ["Original caveat."] },
    sourceTopicIds: [], sourceHashes: {}, ...overrides };
}
const deck = (slides: PitchSlideV2[]): PitchDeckV2 => ({ version: 2, deckId: "sensor-deck", title: "Sensor review", mode: "ai_synthesized",
  theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z", slides });
const charts = (source: PitchSlideV2) => source.blocks.filter(block => block.kind === "visual-media" && block.mediaKind === "chart");
const gaps = (source: PitchSlideV2) => source.blocks.filter((block): block is Extract<SlideBlock, { kind: "callout" }> => block.kind === "callout" && block.tone === "gap");
const qualitative = (text: string): GroundedText => ({ text, epistemic: "synthesis", sourceRefs: [] });

describe("chart source association through the public verifier", () => {
  it("keeps a supported reordered chart and all original source text unchanged", () => {
    const { candidate, digest } = fixture();
    const source = slide([chart(candidate, { categories: ["Sensor B", "Sensor A"], series: [{ name: "Latency", values: [240, 120] }],
      caption: { text: "Measured sensor latency.", epistemic: "source", sourceRefs: candidate.sourceRefs } })]);
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest);
    expect(result.issues.some(issue => issue.code === "chart_gate_repaired")).toBe(false);
    expect(result.slide.blocks).toEqual(source.blocks);
    expect(result.slide.speakerNotes).toEqual(source.speakerNotes);
    expect(result.slide.headlineEpistemic).toBe("source");
    expect(result.ungroundedNumberCount).toBe(0);
    expect(collectPitchSlideGrounding(result.slide).count).toBe(0);
    expect(source).toEqual(original);
  });

  it.each(["swapped-values", "wrong-unit", "unrelated-rollup", "invented-categories"])("quarantines %s without calling known numbers ungrounded", failure => {
    const { candidate, digest } = fixture();
    const invalid = failure === "swapped-values" ? swapped(candidate)
      : failure === "wrong-unit" ? chart(candidate, { unit: "%" })
        : failure === "unrelated-rollup" ? chart(candidate, { series: [{ name: "Latency", values: [120, digest.topology.nodeCount] }] })
          : chart(candidate, { categories: ["Invented A", "Invented B"] });
    const source = slide([invalid]);
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const result = verifyPitchSlide(source, digest);
    expect(charts(result.slide)).toHaveLength(0);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(gaps(result.slide)[0].content).toMatchObject({ epistemic: "placeholder", sourceRefs: [] });
    expect(gaps(result.slide)[0].content.text).toContain("association");
    expect(gaps(result.slide)[0].content.groundingWarning).toContain("association");
    expect(result.slide.archetype).toBe("structured-list");
    expect(result.slide.headlineEpistemic).toBe("synthesis");
    expect(result.ungroundedNumberCount).toBe(0);
    expect(result.placeholderCount).toBe(1);
    expect(result.issues.filter(issue => issue.code === "chart_gate_repaired")).toHaveLength(1);
    expect(collectPitchSlideGrounding(result.slide).count).toBe(1);
    expect(inspectPitchExportReadiness(deck([result.slide])).placeholderCount).toBe(1);
    expect(result.slide.speakerNotes).toEqual(source.speakerNotes);
    expect(PitchSlideV2Schema.safeParse(result.slide).success).toBe(true);
    expect(source).toEqual(original);
  });

  it.each(["contextNotes", "sourcePassages", "researchBrief"] as const)("keeps %s evidence usable for text and KPIs without treating prose as chart tuples", entry => {
    const doc = createDocument([createSheet("sensors", "Sensor measurements", createTopic("root", "Sensor measurements", {
      children: [createTopic("sensor-a", "Sensor A"), createTopic("sensor-b", "Sensor B")],
    }))]);
    const digest = extractPitchSignals(doc, "sensors");
    expect(digest.chartCandidates).toEqual([]);
    const evidence = "Sensor A has latency 120ms. Sensor B has latency 240ms.";
    const options = entry === "contextNotes" ? { contextNotes: evidence }
      : entry === "researchBrief" ? { researchBrief: evidence }
        : { sourcePassages: [{ id: "sensor-report", sourceName: "Sensor report", sourceKind: "text" as const, locator: "L1-L2", quote: evidence }] };
    const sourceRefs: GroundedText["sourceRefs"] = entry === "sourcePassages"
      ? [{ topicId: "root", field: "citation", citationId: "sensor-report", locator: "L1-L2" }]
      : entry === "researchBrief" ? [{ topicId: "root" }] : [];
    const supportedText = (text: string): GroundedText => ({ text, sourceRefs, epistemic: sourceRefs.length ? "source" : "synthesis" });
    const supportedBlocks: SlideBlock[] = [
      { kind: "callout", id: "reported-latency", tone: "thesis", label: "Reported latency", content: supportedText(evidence) },
      { kind: "cards", id: "reported-metrics", items: [
        { id: "sensor-a-metric", title: "Sensor A", body: supportedText("Sensor A has latency 120ms."), metric: { value: "120", unit: "ms" } },
        { id: "sensor-b-metric", title: "Sensor B", body: supportedText("Sensor B has latency 240ms."), metric: { value: "240", unit: "ms" } },
      ] },
    ];
    const source = slide([...supportedBlocks, {
      kind: "visual-media", id: "prose-chart", mediaKind: "chart", chartType: "col", unit: "ms",
      categories: ["Sensor A", "Sensor B"], series: [{ name: "Latency", values: [120, 240] }],
    }]);
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest, options);
    expect(result.slide.blocks.slice(0, 2)).toEqual(supportedBlocks);
    expect(charts(result.slide)).toHaveLength(0);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(gaps(result.slide)[0].content).toMatchObject({ epistemic: "placeholder", sourceRefs: [] });
    expect(gaps(result.slide)[0].content.groundingWarning).toContain("association");
    expect(result.issues.filter(issue => issue.code === "chart_gate_repaired")).toHaveLength(1);
    expect(result.issues.some(issue => issue.code === "UNGROUNDED_EMPIRICAL_NUMBER")).toBe(false);
    expect(result.ungroundedNumberCount).toBe(0);
    expect(result.placeholderCount).toBe(1);
    expect(inspectPitchExportReadiness(deck([result.slide])).placeholderCount).toBe(1);
    expect(PitchSlideV2Schema.safeParse(result.slide).success).toBe(true);
    expect(source).toEqual(original);
  });

  it.each(["structured-list", "bento-grid"] as const)("keeps no-caption quarantine explicit on a non-split %s slide", archetype => {
    const { candidate, digest } = fixture();
    const result = verifyPitchSlide(slide([swapped(candidate)], { archetype }), digest);
    expect(charts(result.slide)).toHaveLength(0);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(gaps(result.slide)[0].content.groundingWarning).toContain("association");
    expect(computeSlideLayout(result.slide).footerWarningRect).toBeDefined();
  });

  it("preserves every valid neighbor when a failing chart changes the archetype", () => {
    const { candidate, digest } = fixture();
    const neighbors: SlideBlock[] = [
      { kind: "cards", id: "observations", items: Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}`, title: "Reviewed observation",
        body: qualitative("The complete original context remains available. ".repeat(8)) })) },
      { kind: "table", id: "comparison", columns: ["Criterion", "Observation"], rows: Array.from({ length: 8 }, () => ({ cells: [qualitative("Original criterion"), qualitative("Original detail")] })) },
      chart(candidate, { id: "supported-chart" }),
    ];
    const source = slide([...neighbors, swapped(candidate)]);
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest);
    expect(result.slide.archetype).toBe("structured-list");
    expect(result.slide.blocks).toHaveLength(4);
    expect(result.slide.blocks.slice(0, 3)).toEqual(neighbors);
    expect(charts(result.slide)).toEqual([neighbors[2]]);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(source).toEqual(original);
  });

  it.each(["missing-topic", "missing-citation"])("does not let pruning %s launder an unsupported raw attribution", failure => {
    const { candidate, digest } = fixture();
    const refs = failure === "missing-topic" ? [{ topicId: "missing-topic", field: "property" as const }]
      : candidate.sourceRefs.map(ref => ({ ...ref, citationId: "missing-citation" }));
    const source = slide([chart(candidate, { caption: { text: "Sensor measurements.", epistemic: "source", sourceRefs: refs } })]);
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest);
    expect(charts(result.slide)).toHaveLength(0);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(result.issues.some(issue => issue.code === "INVALID_SOURCE_REF_PRUNED")).toBe(true);
    expect(result.issues.some(issue => issue.code === "chart_gate_repaired")).toBe(true);
    expect(result.ungroundedNumberCount).toBe(0);
    expect(source).toEqual(original);
  });

  it.each([false, true])("preserves a distinct complete caption warning and its original claim identity (invalid ref: %s)", invalidRef => {
    const { candidate, digest } = fixture();
    const warning = "Independent reviewer approval remains outstanding. ".repeat(6).slice(0, 240);
    const caption: GroundedText = { text: "Latency samples require independent review.", epistemic: "source", groundingWarning: warning,
      sourceRefs: invalidRef ? [{ topicId: "missing-caption-source", field: "property" }] : candidate.sourceRefs };
    const originalClaimKey = getPitchGroundingClaimKey(caption, "CHART");
    const source = slide([swapped(candidate, { caption })]);
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest);
    expect(result.slide.groundingWarnings).toContainEqual(expect.objectContaining({ message: warning, claimKey: originalClaimKey }));
    expect(gaps(result.slide)[0].content.text).toBe(caption.text);
    expect(gaps(result.slide)[0].content.groundingWarning).not.toBe(warning);
    if (!invalidRef) expect(collectPitchSlideGrounding(result.slide).count).toBe(2);
    const again = verifyPitchSlide(result.slide, digest);
    expect(again.slide).toEqual(result.slide);
    expect(collectPitchSlideGrounding(again.slide).warnings).toEqual(collectPitchSlideGrounding(result.slide).warnings);
    expect(source).toEqual(original);
  });

  it("retains an omitted quarantine through zero placeholder budgets, full notes and repeated verification", () => {
    const { candidate, digest } = fixture();
    const source = slide([
      ...Array.from({ length: 3 }, (_, index): SlideBlock => ({ kind: "callout", id: `context-${index}`, tone: "thesis", label: "Source context", content: qualitative("Reviewed qualitative context.") })),
      swapped(candidate),
    ], { speakerNotes: { talkingPoints: ["Authored note."], overflowText: "Authored context. ".repeat(160).slice(0, 2400),
      caveatsAndSources: Array.from({ length: 10 }, () => "Existing source caveat.") } });
    const result = verifyPitchSlide(source, digest, { maxPlaceholdersPerSlide: 0 });
    expect(result.slide.blocks).toHaveLength(4);
    expect(result.slide.speakerNotes).toEqual(source.speakerNotes);
    expect(result.placeholderCount).toBe(1);
    const again = verifyPitchSlide(result.slide, digest, { maxPlaceholdersPerSlide: 0 });
    expect(again.slide).toEqual(result.slide);
    const layout = computeSlideLayout(again.slide);
    expect(layout.normalizedSlide.blocks).toHaveLength(3);
    expect(layout.footerWarningRect).toBeDefined();
    expect(layout.normalizedSlide.groundingWarnings?.some(warning => warning.message.includes("association"))).toBe(true);
    expect(collectPitchSlideGrounding(layout.normalizedSlide).count).toBe(1);
    const verifiedDeck = verifyPitchDeck(deck([source]), digest, { maxPlaceholdersPerSlide: 0, maxPlaceholdersPerDeck: 0 });
    expect(verifiedDeck.totalPlaceholders).toBe(1);
    expect(inspectPitchExportReadiness(verifiedDeck.deck).placeholderCount).toBe(1);
    expect(PitchSlideV2Schema.safeParse(verifiedDeck.deck.slides[0]).success).toBe(true);
  });

  it.each(["structural", "unknown-number"])("keeps %s failures distinct from supported numeric associations", failure => {
    const { candidate, digest } = fixture();
    const source = slide([chart(candidate, { series: [{ name: "Latency", values: failure === "structural" ? [120] : [120, 999] }] })]);
    const result = verifyPitchSlide(source, digest);
    expect(charts(result.slide)).toHaveLength(0);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(result.slide.headlineEpistemic).toBe("synthesis");
    expect(result.ungroundedNumberCount).toBe(failure === "structural" ? 0 : 1);
  });

  it.each([0, 1])("matches repeated block IDs by original ordinal when chart %i fails", badIndex => {
    const { candidate, digest } = fixture();
    const input = [chart(candidate, { id: "same" }), chart(candidate, { id: "same" })];
    input[badIndex] = swapped(candidate, { id: "same" });
    const collision: SlideBlock = { kind: "callout", id: `same-gap-${badIndex + 1}`, tone: "thesis", label: "Existing context", content: qualitative("Original context.") };
    const source = slide([...input, collision]);
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest);
    expect(charts(result.slide)).toEqual([input[1 - badIndex]]);
    expect(result.slide.blocks[1 - badIndex]).toEqual(input[1 - badIndex]);
    expect(result.slide.blocks[2]).toEqual(collision);
    expect(gaps(result.slide)).toHaveLength(1);
    expect(new Set(result.slide.blocks.map(block => block.id)).size).toBe(3);
    expect(source).toEqual(original);
  });

  it("counts repeated-ID quarantines separately with unique replacement identities", () => {
    const { candidate, digest } = fixture();
    const result = verifyPitchSlide(slide([swapped(candidate, { id: "same" }), chart(candidate, { id: "same", unit: "%" })]), digest);
    expect(gaps(result.slide)).toHaveLength(2);
    expect(new Set(result.slide.blocks.map(block => block.id)).size).toBe(2);
    expect(collectPitchSlideGrounding(result.slide).count).toBe(2);
    expect(result.placeholderCount).toBe(2);
    expect(result.ungroundedNumberCount).toBe(0);
  });

  it("unions matched chart dependencies with original source anchors and detects changed/deleted evidence", () => {
    const { candidate, digest, sheet } = fixture();
    const source = slide([chart(candidate)], { sourceTopicIds: ["context", "sensor-a"] });
    const original = structuredClone(source);
    const result = verifyPitchSlide(source, digest).slide;
    expect(new Set(result.sourceTopicIds)).toEqual(new Set(["context", "measurements", "sensor-a", "sensor-b"]));
    expect(result.sourceHashes).toEqual(Object.fromEntries(result.sourceTopicIds.map(id => [id, digest.topicHashes[id]])));
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("fresh");
    const sensors = sheet.rootTopic.children.find(topic => topic.id === "measurements")!;
    sensors.children[0].properties![0].value = "121ms";
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("updated");
    sensors.children = sensors.children.filter(topic => topic.id !== "sensor-b");
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("deleted");
    expect(source).toEqual(original);
  });

  it("covers chart dependencies beyond the 40-anchor budget without pruning original claim references", () => {
    const { candidate, digest, sheet } = fixture(45);
    const context: SlideBlock = { kind: "cards", id: "support", items: Array.from({ length: 3 }, (_, index) => ({
      id: `context-${index}`, title: "Supporting evidence", body: { text: "Reviewed evidence.", epistemic: "source" as const,
        sourceRefs: Array.from({ length: 15 }, (__, offset) => ({ topicId: `evidence-${index * 15 + offset}`, field: "title" as const })) },
    })) };
    const source = slide([context, chart(candidate)]);
    const result = verifyPitchSlide(source, digest).slide;
    expect(result.sourceTopicIds).toHaveLength(40);
    expect(result.sourceTopicIds[0]).toBe("root");
    expect(result.blocks).toEqual(source.blocks);
    expect(Object.keys(result.sourceHashes)).toEqual(result.sourceTopicIds);
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("fresh");
    const sensors = sheet.rootTopic.children.find(topic => topic.id === "measurements")!;
    sensors.children[0].properties![0].value = "121ms";
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("updated");
    sheet.rootTopic.children = sheet.rootTopic.children.filter(topic => topic.id !== "evidence-44");
    expect(computeDeckStaleness(deck([result]), sheet)[result.slideId]).toBe("deleted");
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
  });
});
