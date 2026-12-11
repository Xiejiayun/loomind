import { describe, expect, it } from "vitest";
import {
  computeSlideLayout,
  PitchSlideV2Schema,
  type GroundedText,
  type PitchSlideV2,
  type SlideBlock,
} from "../src/index.js";

function grounded(text: string): GroundedText {
  return { text, epistemic: "source", sourceRefs: [] };
}

function pending(text: string): GroundedText {
  return {
    text,
    epistemic: "placeholder",
    sourceRefs: [{ topicId: "study", field: "citation", citationId: "original-study", locator: "Results, page 4" }],
    groundingWarning: "Validate these observations against the original study.",
    placeholderPrompt: "Confirm the sample before presenting.",
  };
}

function slideWith(blocks: SlideBlock[], archetype: PitchSlideV2["archetype"] = "structured-list"): PitchSlideV2 {
  return {
    slideId: "density-fidelity", archetype, headline: "Delivery review", headlineEpistemic: "synthesis", blocks,
    speakerNotes: { talkingPoints: ["Preserve the review context."], caveatsAndSources: [] },
    sourceTopicIds: ["study"], sourceHashes: {},
  };
}

function normalize(source: PitchSlideV2) {
  expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
  const original = structuredClone(source);
  const result = computeSlideLayout(source);
  expect(source).toEqual(original);
  const parsed = PitchSlideV2Schema.safeParse(result.normalizedSlide);
  expect(parsed.success, JSON.stringify(parsed)).toBe(true);
  return result;
}

function threeCallouts(): SlideBlock[] {
  return Array.from({ length: 3 }, (_, index) => ({
    kind: "callout", id: `context-${index}`, tone: "thesis", label: `Context ${index + 1}`, content: grounded("Reviewed context"),
  }));
}

function expectEvidenceContext(notes: string) {
  for (const text of [
    "placeholder", "Validate these observations against the original study.", "Confirm the sample before presenting.",
    "study", "original-study", "Results, page 4",
  ]) expect(notes).toContain(text);
}

describe("Pitch density overflow fidelity", () => {
  it("keeps a fourth chart's category and series mapping, units, sample and evidence in notes", () => {
    const source = slideWith([...threeCallouts(), {
      kind: "visual-media", id: "study-chart", mediaKind: "chart", chartType: "bar",
      categories: ["Before", "After"],
      series: [{ name: "Cohort Alpha", values: [173, 291] }, { name: "Cohort Beta", values: [83, 271] }],
      unit: "ms", sampleNote: "Synthetic requests only", caption: pending("Observed response time"),
    }]);
    const result = normalize(source);
    expect(result.normalizedSlide.blocks.map((block) => block.id)).toEqual(["context-0", "context-1", "context-2"]);
    expect(result.overflowMovedToNotes).toBe(true);
    const notes = result.normalizedSlide.speakerNotes.overflowText!;
    for (const text of ["bar", "Before, After", "Cohort Alpha: 173, 291", "Cohort Beta: 83, 271", "ms", "Synthetic requests only"]) {
      expect(notes).toContain(text);
    }
    expectEvidenceContext(notes);
  });

  it("preserves every metric field and evidence context from cards beyond the visual cap", () => {
    const source = slideWith([{
      kind: "cards", id: "metrics", items: Array.from({ length: 8 }, (_, index) => ({
        id: `metric-${index}`, title: `Metric ${index + 1}`, body: index === 6 ? pending("Estimated latency") : grounded("Reviewed detail"),
        ...(index >= 6 ? { metric: { value: `${index + 6}`, unit: "ms", delta: "-82%", sample: "n=10,000 synthetic requests" } } : {}),
      })),
    }], "bento-grid");
    source.speakerNotes.overflowText = "Existing presenter preparation.";
    const result = normalize(source);
    expect(result.normalizedSlide.blocks[0]).toMatchObject({ kind: "cards" });
    const block = result.normalizedSlide.blocks[0];
    if (block.kind !== "cards") throw new Error("Expected card layout");
    expect(block.items).toHaveLength(6);
    const notes = result.normalizedSlide.speakerNotes.overflowText!;
    for (const text of ["Existing presenter preparation.", "Metric 7", "Metric 8", "12ms", "13ms", "-82%", "n=10,000 synthetic requests"]) {
      expect(notes).toContain(text);
    }
    expectEvidenceContext(notes);
  });

  it("preserves removed table columns and rows with their headings and warning context", () => {
    const columns = ["Option", "Cost", "Owner", "Status", "Timing", "Assumption", "Evidence", "Caveat"];
    const rows = Array.from({ length: 7 }, (_, row) => ({
      cells: columns.map((_, column) => row === 0 && column === 6 ? pending("Evidence still pending") : grounded(`R${row + 1}C${column + 1}`)),
    }));
    const result = normalize(slideWith([{ kind: "table", id: "comparison", columns, rows }], "comparison-matrix"));
    const block = result.normalizedSlide.blocks[0];
    if (block.kind !== "table") throw new Error("Expected table layout");
    expect(block.columns).toEqual(columns.slice(0, 5));
    expect(block.rows).toHaveLength(6);
    expect(block.rows.every((row) => row.cells.length === 5)).toBe(true);
    const notes = result.normalizedSlide.speakerNotes.overflowText!;
    for (const column of columns.slice(5)) expect(notes).toContain(column);
    for (let row = 1; row <= 7; row += 1) {
      for (let column = row === 7 ? 1 : 6; column <= 8; column += 1) {
        expect(notes).toContain(row === 1 && column === 7 ? "Evidence still pending" : `R${row}C${column}`);
      }
    }
    expectEvidenceContext(notes);
  });

  it("keeps a removed timeline milestone's owner, status, date and evidence", () => {
    const result = normalize(slideWith([{
      kind: "timeline", id: "roadmap", items: Array.from({ length: 6 }, (_, index) => ({
        step: `0${index + 1}`, title: `Milestone ${index + 1}`, detail: index === 5 ? pending("Confirm readiness") : grounded("Reviewed stage"),
        ...(index === 5 ? { owner: "Release owner", timeframe: "2027-01-30", status: "blocked" as const } : {}),
      })),
    }], "timeline-roadmap"));
    const block = result.normalizedSlide.blocks[0];
    if (block.kind !== "timeline") throw new Error("Expected timeline layout");
    expect(block.items).toHaveLength(5);
    const notes = result.normalizedSlide.speakerNotes.overflowText!;
    for (const text of ["06", "Milestone 6", "Release owner", "2027-01-30", "blocked", "Confirm readiness"]) expect(notes).toContain(text);
    expectEvidenceContext(notes);
  });

  it("retains a removed quote's attribution, citation locator and unresolved implication", () => {
    const result = normalize(slideWith([...threeCallouts(), {
      kind: "quote", id: "quote", verbatim: "Evidence is required before release.", attribution: "Review committee",
      citationId: "review-minutes", locator: "Decision paragraph", implication: pending("Wait for the independent review"),
    }]));
    const notes = result.normalizedSlide.speakerNotes.overflowText!;
    for (const text of ["Evidence is required before release.", "Review committee", "review-minutes", "Decision paragraph", "Wait for the independent review"]) {
      expect(notes).toContain(text);
    }
    expectEvidenceContext(notes);
  });

  it("keeps the complete original prose and evidence when a visible card is shortened", () => {
    const detail = pending("The observation still needs confirmation from an independent review. ".repeat(7));
    const result = normalize(slideWith([{ kind: "cards", id: "cards", items: [{ id: "card", title: "Observation", body: detail }] }], "bento-grid"));
    const block = result.normalizedSlide.blocks[0];
    if (block.kind !== "cards") throw new Error("Expected card layout");
    expect(block.items[0].body.text.length).toBeLessThan(detail.text.length);
    expect(result.normalizedSlide.speakerNotes.overflowText).toContain(detail.text.trim());
    expectEvidenceContext(result.normalizedSlide.speakerNotes.overflowText!);
  });

  it.each([
    ["Delivery review", "Some detail exceeds the notes limit"],
    ["交付评审", "部分内容超过备注容量"],
  ])("discloses the notes limit for %s while keeping the result within schema bounds", (headline, notice) => {
    const source = slideWith([...threeCallouts(), {
      kind: "callout", id: "detail", label: "Additional evidence", tone: "gap", content: pending("Long original detail. ".repeat(25)),
    }]);
    source.headline = headline;
    source.speakerNotes.overflowText = "Existing preparation. ".repeat(95);
    const result = normalize(source);
    expect(result.normalizedSlide.speakerNotes.overflowText).toContain("Existing preparation.");
    expect(result.normalizedSlide.speakerNotes.overflowText).toContain(notice);
    expect(result.normalizedSlide.speakerNotes.overflowText!.length).toBeLessThanOrEqual(2400);
    expect(result.normalizedSlide.blocks).toHaveLength(3);
  });
});
