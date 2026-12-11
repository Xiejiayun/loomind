import { inflateRawSync } from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  collectPitchSlideGrounding, computeSlideLayout, createDocument, createSheet, createTopic, getPresentationTheme, guardStalePitchSlidesForDelivery,
  PITCH_THEME_LIST, PitchSlideV2Schema, type PitchDeckV2, type PitchSlideV2,
} from "@loomind/core";
import { applyGapResearchResultToGrounded, SlideRenderer } from "../src/pitch/SlideRenderer.js";
import { convertSlideArchetype } from "../src/pitch/compiler.js";
import { exportPitchV2ToPptx } from "../src/pitch/pptx-export.js";

const doc = createDocument([createSheet("sheet", "Research", createTopic("root", "Research"))]);
const slide = (overrides: Partial<PitchSlideV2> = {}): PitchSlideV2 => ({
  slideId: "verification", archetype: "structured-list", headline: "Research context", headlineEpistemic: "synthesis",
  blocks: [{ kind: "bullets", id: "context", items: [{ lead: "Source context" }] }],
  speakerNotes: { talkingPoints: [], caveatsAndSources: Array.from({ length: 10 }, (_, index) => `Existing caveat ${index}`) },
  sourceTopicIds: [], sourceHashes: {}, ...overrides,
});

/** Read the generated OOXML archive using Node's built-in deflate support. */
function readPptxXml(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Missing ZIP directory");
  let offset = view.getUint32(end + 16, true);
  const result: Record<string, string> = {};
  for (let index = 0; index < view.getUint16(end + 10, true); index++) {
    const method = view.getUint16(offset + 10, true);
    const size = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
    if (!name.endsWith(".xml")) continue;
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const compressed = bytes.subarray(start, start + size);
    result[name] = decoder.decode(method === 8 ? inflateRawSync(compressed) : compressed);
  }
  return result;
}

function render(source: PitchSlideV2, themeId: Parameters<typeof getPresentationTheme>[0] = "executive-slate", mode: "studio" | "present" = "present") {
  return renderToStaticMarkup(React.createElement(SlideRenderer, {
    doc, slide: source, theme: getPresentationTheme(themeId), slideIndex: 0, totalSlides: 1,
    locale: "en", mode, readOnly: true, showEpistemicBadges: false,
  }));
}

describe("visible Pitch verification delivery", () => {
  it("shows a warning with badges disabled in Studio and Present across themes", () => {
    const source = slide({ groundingWarnings: [{ key: "surface:headline", message: "Verify headline figure(s): 999%" }] });
    for (const theme of PITCH_THEME_LIST) {
      for (const mode of ["studio", "present"] as const) {
        const html = render(source, theme.id, mode);
        expect(html).toContain('data-pitch-verification-warning="true"');
        expect(html).toContain("Needs verification");
        expect(html).toContain("Verify headline figure(s): 999%");
      }
    }
  });

  it("clears the visible warning after verified gap research without leaving persistent block flags", () => {
    const pending = { text: "Unknown result", epistemic: "placeholder" as const, sourceRefs: [{ topicId: "root" }], groundingWarning: "Independent evidence is required." };
    const source = slide({ blocks: [{ kind: "callout", id: "result", tone: "gap", label: "Result", content: pending }] });
    expect(render(source)).toContain("Needs verification");
    const resolved = applyGapResearchResultToGrounded(pending, {
      slideId: source.slideId, gapPrompt: "Verify the result", usedWebSearch: false,
      candidateText: "The result was independently reviewed.", epistemic: "source",
      citations: [{ id: "review", sourceName: "Review report", sourceKind: "text" }],
    }, "root");
    const normalized = computeSlideLayout(source).normalizedSlide;
    normalized.blocks = [{ kind: "callout", id: "result", tone: "thesis", label: "Result", content: resolved }];
    expect(collectPitchSlideGrounding(normalized).hasWarnings).toBe(false);
    expect(render(normalized)).not.toContain('data-pitch-verification-warning="true"');
  });

  it.each(["source", "synthesis", "question"] as const)("keeps ordinary %s slides free of warning labels", (headlineEpistemic) => {
    expect(render(slide({ headlineEpistemic }))).not.toContain('data-pitch-verification-warning="true"');
  });

  it.each(["02", "Opportunity", "", "  "])("never converts the badge %j into a fabricated metric", (badge) => {
    const source = slide({ archetype: "bento-grid", blocks: [{ kind: "cards", id: "cards", items: [{ id: "item", title: "Pending result", badge, body: { text: "Needs measurement", epistemic: "source", sourceRefs: [] } }] }] });
    const converted = convertSlideArchetype(source, "kpi-scorecard", "en");
    expect(converted.blocks[0]).toMatchObject({ kind: "cards", items: [{ badge, metric: { value: "TBD" }, body: { epistemic: "placeholder" } }] });
    expect(render(converted)).toContain("Needs verification");
    expect(PitchSlideV2Schema.safeParse(converted).success).toBe(true);
  });

  it("preserves a warning moved into notes by a layout conversion without archiving resolved live warnings", () => {
    const source = slide({ archetype: "bento-grid", blocks: [{ kind: "cards", id: "cards", items: Array.from({ length: 6 }, (_, index) => ({
      id: `item-${index}`, title: `Result ${index}`, body: { text: "Context", epistemic: "synthesis" as const, sourceRefs: [],
        ...(index === 0 ? { groundingWarning: "Visible evidence needs review." } : index === 5 ? { groundingWarning: "Overflow evidence needs review." } : {}),
      },
    })) }] });
    const converted = convertSlideArchetype(source, "structured-list", "en");
    expect(converted.groundingWarnings?.map((warning) => warning.message)).toEqual(["Overflow evidence needs review."]);
    expect(collectPitchSlideGrounding(computeSlideLayout(converted).normalizedSlide).count).toBe(2);
  });

  it.each(["distinct", "identical"])("keeps claims with %s body text and identical warnings separate through conversion and research", (bodyStyle) => {
    const warning = "Independent validation is required.";
    const source = slide({ archetype: "bento-grid", blocks: [{ kind: "cards", id: "cards", items: Array.from({ length: 6 }, (_, index) => ({
      id: `item-${index}`, title: `Result ${index}`, body: { text: bodyStyle === "distinct" ? `Distinct claim ${index}` : "Pending evidence", epistemic: "synthesis" as const, sourceRefs: [{ topicId: "root" }],
        ...(index === 0 || index === 5 ? { groundingWarning: warning } : {}),
      },
    })) }] });
    const converted = convertSlideArchetype(source, "structured-list", "en");
    expect(converted.groundingWarnings).toHaveLength(1);
    expect(collectPitchSlideGrounding(converted).count).toBe(2);
    const block = converted.blocks[0];
    if (block.kind !== "bullets") throw new Error("Expected bullets");
    block.items[0].detail = applyGapResearchResultToGrounded(block.items[0].detail!, {
      slideId: source.slideId, gapPrompt: "Verify first claim", usedWebSearch: false,
      candidateText: "The first claim has supporting evidence.", epistemic: "source",
      citations: [{ id: "review", sourceName: "Review report", sourceKind: "text" }],
    }, "root");
    expect(collectPitchSlideGrounding(converted).count).toBe(1);
    expect(render(converted)).toContain("Needs verification");
    expect(PitchSlideV2Schema.safeParse(converted).success).toBe(true);
  });

  it("exports visible warning text and full reasons independently of the ten-caveat limit", async () => {
    const reason = "Verify headline figure(s): 999%";
    const pendingReason = "The sixth result lacks independent validation.";
    const source = slide({
      groundingWarnings: [{ key: "surface:headline", message: reason }],
      sourceTopicIds: ["root"], sourceHashes: { root: "older-version" },
      footerTakeaway: { text: "Keep the original conclusion visible.", epistemic: "synthesis", sourceRefs: [] },
      blocks: [{ kind: "bullets", id: "points", items: Array.from({ length: 6 }, (_, index) => ({
        lead: `Point ${index}`, detail: { text: "Context", epistemic: index === 5 ? "placeholder" as const : "source" as const, sourceRefs: [], ...(index === 5 ? { groundingWarning: pendingReason } : {}) },
      })) }],
    });
    source.speakerNotes.overflowText = "X".repeat(2400);
    const deck: PitchDeckV2 = { version: 2, deckId: "warnings", title: "Research", mode: "ai_synthesized", theme: { themeId: "executive-slate", showEpistemicBadges: false }, slides: [source], generatedAt: "2026-12-11T00:00:00.000Z" };
    const original = structuredClone(deck);
    const delivery = guardStalePitchSlidesForDelivery(deck, doc.sheets[0]);
    expect(render(delivery.slides[0])).toContain("Source topic updated since slide generation");
    const bytes = await exportPitchV2ToPptx(doc, deck, "warnings.pptx", { locale: "en", outputMode: "uint8array" });
    const xml = readPptxXml(bytes as Uint8Array);
    expect(xml["ppt/slides/slide1.xml"]).toContain("Needs verification");
    expect(xml["ppt/slides/slide1.xml"]).toContain("Keep the original conclusion visible.");
    expect(xml["ppt/notesSlides/notesSlide1.xml"]).toContain(reason);
    expect(xml["ppt/notesSlides/notesSlide1.xml"]).toContain(pendingReason);
    expect(xml["ppt/notesSlides/notesSlide1.xml"]).toContain("Source topic updated since slide generation");
    expect(deck).toEqual(original);
  });
});
