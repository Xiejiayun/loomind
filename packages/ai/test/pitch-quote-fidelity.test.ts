import { describe, expect, it } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  extractPitchSignals,
  PitchSlideV2Schema,
  type PitchSlideV2,
} from "@loomind/core";
import { verifyPitchSlide, type AiSourcePassageInput } from "../src/index.js";

const sourcePassages: AiSourcePassageInput[] = [
  { id: "source-a", sourceName: "Pilot findings", sourceKind: "text", locator: "Opening", quote: "The product does not reduce costs. The team supports continued research." },
  { id: "source-b", sourceName: "Operations findings", sourceKind: "text", locator: "Conclusion", quote: "The platform increases reliability. The team does not support immediate release." },
];

function quoteSlide(verbatim: string, citationId?: string): PitchSlideV2 {
  return {
    slideId: "quote-slide",
    archetype: "evidence-quote",
    headline: "Source evidence",
    headlineEpistemic: "synthesis",
    blocks: [{ kind: "quote", id: "quote-block", verbatim, attribution: "Source author", ...(citationId ? { citationId } : {}) }],
    speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
    sourceTopicIds: ["root"],
    sourceHashes: {},
  };
}

function digestFor(note = "Independent findings") {
  return extractPitchSignals(createDocument([
    createSheet("sheet", "Research", createTopic("root", "Research", { note: { format: "markdown", text: note } })),
  ]));
}

function expectRejected(verbatim: string, citationId?: string, passages = sourcePassages) {
  const result = verifyPitchSlide(quoteSlide(verbatim, citationId), digestFor(), { sourcePassages: passages });
  expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(true);
  expect(result.slide.blocks.some((block) => block.kind === "quote")).toBe(false);
  const serialized = JSON.stringify(result.slide);
  expect(serialized).toContain('"epistemic":"placeholder"');
  expect(serialized).toContain("Verbatim quote could not be matched");
}

describe("Pitch verbatim quote fidelity", () => {
  it.each([
    ["deleted negation", "The product does reduce costs."],
    ["substituted subject", "The platform does not reduce costs."],
    ["reordered words", "The team continued supports research."],
    ["ellipses stitching", "The product ... reduce costs."],
    ["cross-passage stitching", "continued research. The platform increases reliability."],
  ])("rejects %s instead of accepting overlapping vocabulary", (_name, text) => {
    expectRejected(text);
  });

  it("scopes an explicitly cited quote to that source", () => {
    expectRejected("The platform increases reliability.", "source-a");
    const result = verifyPitchSlide(quoteSlide("The platform increases reliability.", "source-b"), digestFor(), { sourcePassages });
    expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(false);
    expect(result.slide.blocks[0]).toMatchObject({ kind: "quote", citationId: "source-b" });
  });

  it("does not construct a quote by joining citation metadata to the source excerpt", () => {
    expectRejected("Pilot findings Opening The product does not reduce costs.", "source-a");
  });

  it.each([
    ["The reviewer wrote: “We don’t ship\n  without evidence.”", '"We don\'t ship without evidence."'],
    ["The reviewer wrote: ‘We don’t ship\n  without evidence.’", "We don't ship without evidence."],
  ])("preserves contiguous original wording with typographic quotes and whitespace normalized", (note, verbatim) => {
    const result = verifyPitchSlide(quoteSlide(verbatim), digestFor(note));
    expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(false);
    expect(result.slide.blocks[0]).toMatchObject({ kind: "quote", verbatim });
  });

  it("does not erase apostrophes or accept partial words", () => {
    expectRejected("cant", undefined, [{ ...sourcePassages[0], quote: "We can't ship." }]);
    expectRejected("profitable", undefined, [{ ...sourcePassages[0], quote: "The pilot remains unprofitable." }]);
  });

  it("keeps exact Chinese excerpts and rejects removing a Chinese negation", () => {
    const passages: AiSourcePassageInput[] = [{ ...sourcePassages[0], quote: "试点尚未降低成本，但团队支持继续研究。" }];
    const result = verifyPitchSlide(quoteSlide("试点尚未降低成本，但团队支持继续研究。", "source-a"), digestFor(), { sourcePassages: passages });
    expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(false);
    expectRejected("试点降低成本，但团队支持继续研究。", "source-a", passages);
  });

  it("keeps exact quotes from stored citations and only prunes an unknown citation identifier", () => {
    const verbatim = "The pilot needs independent review before release.";
    const digest = extractPitchSignals(createDocument([
      createSheet("sheet", "Research", createTopic("root", "Research", {
        provenance: { origin: "source", citations: [{ id: "stored-citation", sourceName: "Minutes", sourceKind: "text", quote: verbatim }] },
      })),
    ]));
    const result = verifyPitchSlide(quoteSlide(verbatim, "unknown-citation"), digest);
    expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(false);
    expect(result.issues.some((issue) => issue.code === "INVALID_SOURCE_REF_PRUNED")).toBe(true);
    expect(result.slide.blocks[0]).toMatchObject({ kind: "quote", verbatim });
    expect(result.slide.blocks[0]).not.toHaveProperty("citationId");
  });

  it.each(["evidence-quote", "structured-list"] as const)("keeps rejected quotes schema-valid with maximum-length IDs in %s", (archetype) => {
    const source = quoteSlide("The product does reduce costs.");
    source.slideId = "s".repeat(64);
    source.blocks[0].id = "q".repeat(64);
    source.archetype = archetype;
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const result = verifyPitchSlide(source, digestFor(), { sourcePassages });
    expect(result.issues.some((issue) => issue.code === "quote_gate_repaired")).toBe(true);
    expect(result.slide.blocks.every((block) => block.id.length <= 64)).toBe(true);
    const parsed = PitchSlideV2Schema.safeParse(result.slide);
    expect(parsed.success, JSON.stringify(parsed)).toBe(true);
    expect(source).toEqual(original);
  });
});
