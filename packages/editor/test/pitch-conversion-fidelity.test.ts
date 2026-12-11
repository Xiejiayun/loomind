import { describe, expect, it } from "vitest";
import { computeSlideLayout, PitchSlideV2Schema, type GroundedText, type PitchSlideV2, type SlideArchetype, type SlideBlock } from "@loomind/core";
import { convertSlideArchetype, getCompatibleArchetypes } from "../src/pitch/compiler.js";

function grounded(text: string, epistemic: GroundedText["epistemic"] = "source", topicId = "root"): GroundedText {
  return { text, epistemic, sourceRefs: [{ topicId, field: "citation", citationId: `citation-${topicId}`, locator: "Source passage" }] };
}

function slideWith(blocks: SlideBlock[], archetype: SlideArchetype = "comparison-matrix"): PitchSlideV2 {
  return {
    slideId: "fidelity-slide",
    archetype,
    headline: "Findings",
    headlineEpistemic: "synthesis",
    blocks,
    speakerNotes: { talkingPoints: ["Keep the source context."], caveatsAndSources: [] },
    sourceTopicIds: ["root"],
    sourceHashes: {},
  };
}

function singleTable(cells: GroundedText[]) {
  return slideWith([{ kind: "table", id: "comparison", tableRole: "comparison", columns: ["Option", "Finding"], rows: [{ cells }] }]);
}

function firstGrounded(slide: PitchSlideV2): GroundedText {
  const block = slide.blocks[0];
  if (block.kind === "cards") return block.items[0].body;
  if (block.kind === "bullets" && block.items[0].detail) return block.items[0].detail;
  if (block.kind === "timeline") return block.items[0].detail;
  if (block.kind === "table") return block.rows[0].cells[0];
  throw new Error("Expected converted grounded content");
}

describe("Pitch layout conversion fidelity", () => {
  it("does not offer or invent a quadrant for an ordinary comparison table", () => {
    const source = singleTable([grounded("Option A"), grounded("Requires testing")]);
    const original = structuredClone(source);
    expect(getCompatibleArchetypes(source.archetype, source)).not.toContain("quadrant-2x2");
    expect(getCompatibleArchetypes(source.archetype)).not.toContain("quadrant-2x2");
    expect(convertSlideArchetype(source, "quadrant-2x2", "en")).toBe(source);
    expect(source).toEqual(original);
  });

  it("preserves original quadrant axes, labels, and noncyclic item positions", () => {
    const quadrant: SlideBlock = {
      kind: "quadrant", id: "existing-analysis", xAxis: ["Uncertain", "Validated"], yAxis: ["Low reversibility", "High reversibility"],
      quadrantLabels: ["Expand", "Experiment", "Pause", "Contain"],
      items: [
        { id: "one", label: "Option A", quadrant: "q4", rationale: grounded("Limited reversibility") },
        { id: "two", label: "Option B", quadrant: "q4", rationale: grounded("Requires containment", "synthesis") },
        { id: "three", label: "Option C", quadrant: "q2", rationale: grounded("Needs a trial", "placeholder") },
      ],
    };
    const source = slideWith([quadrant], "bento-grid");
    const original = structuredClone(source);
    expect(getCompatibleArchetypes(source.archetype, source)).toContain("quadrant-2x2");
    const result = convertSlideArchetype(source, "quadrant-2x2", "en");
    expect(result.blocks).toEqual([quadrant]);
    expect(source).toEqual(original);
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
  });

  it("requires existing quoted speech and preserves its full attribution", () => {
    const source = slideWith([{ kind: "bullets", id: "claims", items: [{ lead: "A synthesized claim" }] }], "structured-list");
    expect(convertSlideArchetype(source, "evidence-quote", "en")).toBe(source);
    const quote: SlideBlock = {
      kind: "quote", id: "verbatim", verbatim: "The pilot requires more evidence.", attribution: "Pilot review",
      citationId: "minutes", locator: "Decision paragraph", implication: grounded("Continue source review", "synthesis"),
    };
    const converted = convertSlideArchetype(slideWith([quote], "structured-list"), "evidence-quote", "en");
    expect(converted.blocks[0]).toEqual(quote);
    expect(PitchSlideV2Schema.safeParse(converted).success).toBe(true);
    const cards = convertSlideArchetype(converted, "bento-grid", "en");
    expect(cards.speakerNotes.caveatsAndSources.join("\n")).toContain("Pilot review · minutes · Decision paragraph");
  });

  it.each([
    ["source", "source", "source"],
    ["source", "synthesis", "synthesis"],
    ["source", "placeholder", "placeholder"],
    ["placeholder", "synthesis", "placeholder"],
  ] as const)("combines %s and %s evidence conservatively as %s", (left, right, expected) => {
    const converted = convertSlideArchetype(singleTable([grounded("Option", left), grounded("Claim", right, "detail")]), "bento-grid", "en");
    expect(firstGrounded(converted).epistemic).toBe(expected);
    expect(firstGrounded(converted).sourceRefs).toHaveLength(2);
  });

  it("retains unresolved evidence, citation locators and warnings through repeated layout changes", () => {
    const warning = "The cost estimate has not been verified against the source.";
    const prompt = "Attach the validated cost breakdown.";
    const pending = { ...grounded("Costs need validation", "placeholder", "costs"), groundingWarning: warning, placeholderPrompt: prompt };
    const source = singleTable([grounded("Option A"), pending, grounded("Interpretation", "synthesis", "review")]);
    const original = structuredClone(source);
    let converted = source;
    for (const target of ["bento-grid", "structured-list", "timeline-roadmap", "comparison-matrix"] as const) {
      converted = convertSlideArchetype(converted, target, "en");
      expect(firstGrounded(converted)).toMatchObject({ epistemic: "placeholder", groundingWarning: warning, placeholderPrompt: prompt });
      expect(firstGrounded(converted).sourceRefs).toEqual(original.blocks[0].kind === "table" ? original.blocks[0].rows[0].cells.flatMap((cell) => cell.sourceRefs) : []);
      expect(converted.speakerNotes.caveatsAndSources.filter((text) => text === warning)).toHaveLength(1);
      expect(PitchSlideV2Schema.safeParse(converted).success).toBe(true);
    }
    expect(source).toEqual(original);
  });

  it("does not promote bare bullet or media text to verified source evidence", () => {
    for (const block of [
      { kind: "bullets", id: "bullets", items: [{ lead: "Unverified summary" }] },
      { kind: "visual-media", id: "equation", mediaKind: "equation", latex: "a + b" },
    ] satisfies SlideBlock[]) {
      const converted = convertSlideArchetype(slideWith([block], "structured-list"), "bento-grid", "en");
      expect(firstGrounded(converted).epistemic).toBe("synthesis");
    }
  });

  it("keeps conversion within schema bounds and discloses notes overflow", () => {
    const cells = Array.from({ length: 8 }, (_, index) => ({
      ...grounded(`${index === 0 ? "" : `Finding ${index}: `}${"Long original material. ".repeat(25)}`.slice(0, 600), "placeholder", `topic-${index}`),
      groundingWarning: `Warning ${index}: ${"Needs confirmation. ".repeat(10)}`.slice(0, 240),
      placeholderPrompt: `Prompt ${index}: ${"Attach original evidence. ".repeat(9)}`.slice(0, 240),
    }));
    const source = singleTable(cells);
    source.slideId = "a".repeat(64);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const result = convertSlideArchetype(source, "bento-grid", "en");
    const parsed = PitchSlideV2Schema.safeParse(result);
    expect(parsed.success, JSON.stringify(parsed)).toBe(true);
    expect(result.speakerNotes.overflowText).toContain("Some detail exceeds the notes limit");
    expect(result.speakerNotes.overflowText!.length).toBeLessThanOrEqual(2400);
    expect(result.speakerNotes.caveatsAndSources).toHaveLength(10);
  });

  it("handles empty table labels and long quadrant badges without creating invalid slides", () => {
    const emptyLabel = convertSlideArchetype(singleTable([grounded(""), grounded("Known detail")]), "bento-grid", "en");
    expect(PitchSlideV2Schema.safeParse(emptyLabel).success).toBe(true);
    const quadrant: SlideBlock = {
      kind: "quadrant", id: "quadrant", xAxis: ["Low", "High"], yAxis: ["Low", "High"],
      quadrantLabels: ["A".repeat(64), "B", "C", "D"],
      items: [
        { id: "one", label: "First", quadrant: "q1", rationale: grounded("Evidence") },
        { id: "two", label: "Second", quadrant: "q1", rationale: grounded("Evidence") },
      ],
    };
    const result = convertSlideArchetype(slideWith([quadrant], "quadrant-2x2"), "timeline-roadmap", "en");
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    expect(result.speakerNotes.overflowText).toContain("A".repeat(64));
  });

  it("keeps unresolved evidence when using it as a quote implication", () => {
    const evidence = {
      ...grounded("The claimed improvement still needs independent validation.", "placeholder", "pending"),
      groundingWarning: "The result has not been verified.",
      placeholderPrompt: "Attach the independent validation report.",
    };
    const quote: SlideBlock = { kind: "quote", id: "source-quote", verbatim: "More evidence is needed.", attribution: "Review minutes" };
    // The supporting block can precede the quote in the original layout.
    const source = slideWith([{ kind: "bullets", id: "support", items: [{ lead: "Pending result", detail: evidence }] }, quote], "structured-list");
    const original = structuredClone(source);
    const converted = convertSlideArchetype(source, "evidence-quote", "en");
    expect(converted.blocks.find((block) => block.kind === "callout")?.content).toEqual(evidence);
    expect(converted.speakerNotes.caveatsAndSources).toContain(evidence.groundingWarning);
    expect(PitchSlideV2Schema.safeParse(converted).success).toBe(true);
    expect(source).toEqual(original);
  });

  it("includes retained thesis and diagram warnings in exported speaker notes", () => {
    const warning = "The retained thesis still requires source verification.";
    const prompt = "Validate this thesis before presenting.";
    const source = slideWith([
      { kind: "callout", id: "thesis", tone: "gap", label: "Working thesis", content: { ...grounded("Provisional conclusion", "placeholder"), groundingWarning: warning, placeholderPrompt: prompt } },
      { kind: "cards", id: "support", items: [{ id: "card", title: "Context", body: grounded("Supporting source") }] },
      { kind: "subtree-diagram", id: "diagram", rootTopicId: "root", maxDepth: 2, caption: { ...grounded("Structure", "placeholder"), groundingWarning: "Confirm the diagram relationships." } },
    ], "bento-grid");
    const original = structuredClone(source);
    const converted = convertSlideArchetype(source, "executive-thesis", "en");
    expect(converted.blocks[0]).toEqual(source.blocks[0]);
    expect(converted.speakerNotes.caveatsAndSources).toEqual(expect.arrayContaining([warning, prompt, "Confirm the diagram relationships."]));
    expect(PitchSlideV2Schema.safeParse(converted).success).toBe(true);
    expect(source).toEqual(original);
  });

  it.each(["", "   "])("uses a valid placeholder metric for an empty badge %j", (badge) => {
    const source = slideWith([{ kind: "cards", id: "cards", items: [{ id: "item", title: "Pending metric", badge, body: grounded("Needs measurement") }] }], "bento-grid");
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const result = convertSlideArchetype(source, "kpi-scorecard", "en");
    expect(result.blocks[0]).toMatchObject({ kind: "cards", items: [{ metric: { value: "TBD" }, body: { epistemic: "placeholder" } }] });
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
  });

  it("preserves every chart's categories, values, units and sample when converting multiple visuals", () => {
    const charts: SlideBlock[] = [11, 23].map((value, index) => ({
      kind: "visual-media", id: `chart-${index}`, mediaKind: "chart", chartType: "bar", categories: ["Pilot", "Full rollout"],
      series: [{ name: index ? "Second" : "First", values: [value, value + 1] }], unit: "ms", sampleNote: "Measured in a controlled pilot.",
      caption: grounded(`Evidence ${index}`),
    }));
    const source = slideWith(charts, "split-insight-visual");
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const result = convertSlideArchetype(source, "bento-grid", "en");
    expect(result.blocks.filter((block) => block.kind === "visual-media")).toEqual(charts);
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    expect(source).toEqual(original);
  });

  it("records complete extra visual data with explicit layout and notes capacity disclosures", () => {
    const charts: SlideBlock[] = Array.from({ length: 4 }, (_, index) => ({
      kind: "visual-media", id: `chart-${index}`, mediaKind: "chart", chartType: "bar", categories: ["Pilot", "Full rollout"],
      series: [{ name: `Series ${index}`, values: [index + 10, index + 20] }], unit: "ms", sampleNote: `Sample ${index}`,
      caption: grounded(`Evidence ${index}`),
    }));
    const source = slideWith(charts, "split-insight-visual");
    const result = convertSlideArchetype(source, "executive-thesis", "en");
    expect(result.blocks).toHaveLength(3);
    expect(result.blocks.filter((block) => block.kind === "visual-media")).toEqual(charts.slice(0, 1));
    expect(result.speakerNotes.overflowText).toContain("layout capacity reached");
    expect(result.speakerNotes.overflowText).toContain(JSON.stringify(charts[1]));
    expect(result.speakerNotes.overflowText).toContain(JSON.stringify(charts[2]));
    expect(result.speakerNotes.overflowText).toContain(JSON.stringify(charts[3]));
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    const delivered = computeSlideLayout(result).normalizedSlide;
    expect(delivered.blocks.filter((block) => block.kind === "visual-media")).toEqual(charts.slice(0, 1));
    for (const chart of charts.slice(1)) {
      expect(delivered.speakerNotes.overflowText).toContain(JSON.stringify(chart));
    }
    expect(PitchSlideV2Schema.safeParse(delivered).success).toBe(true);

    const expandedCharts = structuredClone(charts);
    for (const chart of expandedCharts) {
      if (chart.kind === "visual-media") {
        chart.categories = Array.from({ length: 16 }, (_, index) => `${index} ${"Long category ".repeat(4)}`);
        chart.series = Array.from({ length: 6 }, (_, index) => ({ name: `Series ${index}`, values: Array.from({ length: 16 }, (_, value) => value) }));
      }
    }
    const expanded = convertSlideArchetype(slideWith(expandedCharts, "split-insight-visual"), "executive-thesis", "en");
    expect(expanded.speakerNotes.overflowText).toContain("Some detail exceeds the notes limit");
    expect(PitchSlideV2Schema.safeParse(expanded).success).toBe(true);
  });

  it.each(["structured-list", "timeline-roadmap", "comparison-matrix"] as const)("keeps complete metric context in notes when converting to %s", (target) => {
    const metric = { value: "12", unit: "ms", delta: "-82%", sample: "n=10,000 synthetic requests" };
    const source = slideWith([{ kind: "cards", id: "metrics", items: [{ id: "latency", title: "Latency", body: grounded("Controlled benchmark"), metric }] }], "bento-grid");
    const original = structuredClone(source);
    const result = convertSlideArchetype(source, target, "en");
    const notes = result.speakerNotes.caveatsAndSources.join("\n") + (result.speakerNotes.overflowText ?? "");
    expect(notes).toContain("Latency — 12 ms");
    expect(notes).toContain("Change: -82%");
    expect(notes).toContain("Sample: n=10,000 synthetic requests");
    expect(PitchSlideV2Schema.safeParse(result).success).toBe(true);
    expect(source).toEqual(original);
  });
});
