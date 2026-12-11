import { describe, expect, it } from "vitest";
import {
  computeSlideLayout, createDocument, createSheet, createTopic, extractPitchSignals,
  getPitchDeckJsonByteLength, PITCH_DECK_MAX_JSON_BYTES, PitchDeckV2Schema,
  PitchSlideV2Schema, type GroundedText, type PitchDeckV2, type PitchOutline, type PitchSlideV2,
} from "@loomind/core";
import {
  defaultPitchIntentForSheet, prepareGeneratedPitchDeck, runPitchSlideOp, synthesizePitchDeck, verifyPitchSlide,
  type AiStreamEvent, type AiTransport,
} from "../src/index.js";

const detail = "Reviewed qualitative evidence remains editable in its original form. 原始资料需要完整保留，排版只改变展示摘要。".repeat(4);
const lead = "Original observation with context retained for a careful discussion of the complete source material";
const doc = createDocument([createSheet("review", "Source review", createTopic("root", "Source review", {
  note: { format: "markdown", text: detail },
}))]);
const grounded = (text = detail): GroundedText => ({ text, epistemic: "source", sourceRefs: [{ topicId: "root", field: "note" }] });

function denseSlide(kind: "bullets" | "table" | "cards", id: string = kind): PitchSlideV2 {
  const block = kind === "bullets"
    ? { kind, id: "body", items: Array.from({ length: 10 }, () => ({ lead, detail: grounded() })) }
    : kind === "table"
      ? { kind, id: "body", columns: Array.from({ length: 6 }, () => "Original comparison criterion"),
          rows: Array.from({ length: 8 }, () => ({ cells: Array.from({ length: 6 }, () => grounded()) })) }
      : { kind, id: "body", items: Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}`, title: lead, body: grounded() })) };
  return {
    slideId: id,
    archetype: kind === "bullets" ? "structured-list" : kind === "table" ? "comparison-matrix" : "bento-grid",
    headline: lead, headlineEpistemic: "source", blocks: [block],
    speakerNotes: {
      openingHook: "An authored introduction.", talkingPoints: ["An authored talking point."],
      overflowText: "An authored note that must not be replaced by layout detail.",
      caveatsAndSources: ["The original source remains authoritative."],
    },
    sourceTopicIds: ["root"], sourceHashes: {},
  };
}

const pages = () => (["bullets", "table", "cards"] as const).map(kind => denseSlide(kind));
const intent = defaultPitchIntentForSheet(doc, undefined, "en");
const outline = (slides: PitchSlideV2[]): PitchOutline => ({
  deckTitle: "Source review", governingThought: "Keep the original source available.", intent,
  slides: slides.map((slide, order) => ({
    slideId: slide.slideId, order, scqaStage: "evidence", archetype: slide.archetype,
    headline: slide.headline, objective: "Review the source", sourceTopicIds: ["root"],
  })),
});
const deck = (slides: PitchSlideV2[]): PitchDeckV2 => ({
  version: 2, deckId: "source-review", title: "Source review", mode: "ai_synthesized", intent,
  theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z", slides,
});
const stream = (events: AiStreamEvent[]): AiTransport => ({ async *stream() { yield* events; } });
const slideEvents = (slides: PitchSlideV2[]): AiStreamEvent[] => slides.map((slide, index) => ({
  event: "pitch_slide", data: { slide, index, total: slides.length },
}));

const capacityPages = () => Array.from({ length: 24 }, (_, index): PitchSlideV2 => ({
  ...denseSlide("cards", `source-${index}`),
  // Alternating archetypes prevent the separate rhythm policy from rewriting this fixture.
  archetype: index % 2 === 0 ? "bento-grid" : "structured-list", headline: "Original source observations",
  speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
  blocks: [{ kind: "cards", id: "body", items: Array.from({ length: 8 }, (_, itemIndex) => ({
    id: `source-item-${itemIndex}`, title: "Original observation", body: grounded("Reviewed qualitative evidence. ".repeat(16)),
  })) }],
}));

describe("editable AI source and derived delivery layout", () => {
  it.each(["bullets", "table", "cards"] as const)("keeps every original %s field and authored note through repeated verification", kind => {
    const source = denseSlide(kind);
    const before = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const digest = extractPitchSignals(doc);
    const verified = verifyPitchSlide(source, digest).slide;
    const reverified = verifyPitchSlide(verified, digest).slide;
    expect(verified.blocks).toEqual(source.blocks);
    expect(verified.headline).toBe(source.headline);
    expect(verified.speakerNotes).toEqual(source.speakerNotes);
    expect(reverified).toEqual(verified);
    expect(verified.sourceHashes.root).toBe(digest.topicHashes.root);
    const layout = computeSlideLayout(verified);
    expect(layout.overflowMovedToNotes).toBe(true);
    expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(source.speakerNotes.overflowText);
    expect(PitchSlideV2Schema.safeParse(verified).success).toBe(true);
    expect(source).toEqual(before);
  });

  it("streams, saves and resumes complete source text without serializing computed notes", async () => {
    const source = pages();
    const before = structuredClone(doc);
    const previews: PitchSlideV2[] = [];
    const result = await synthesizePitchDeck({
      doc, intent, outline: outline(source), locale: "en", transport: stream(slideEvents(source)),
      onSlide: slide => previews.push(slide),
    });
    expect(previews.map(slide => slide.blocks)).toEqual(source.map(slide => slide.blocks));
    expect(result.slides.map(slide => slide.blocks)).toEqual(source.map(slide => slide.blocks));
    expect(result.slides.map(slide => slide.speakerNotes)).toEqual(source.map(slide => slide.speakerNotes));
    const resumed = await synthesizePitchDeck({
      doc, intent, outline: outline(source), locale: "en", existingSlides: result.slides.slice(0, 2),
      transport: stream(slideEvents(source).slice(2)),
    });
    expect(resumed.slides.map(slide => slide.blocks)).toEqual(source.map(slide => slide.blocks));
    expect(resumed.slides.map(slide => slide.speakerNotes)).toEqual(source.map(slide => slide.speakerNotes));
    expect(PitchDeckV2Schema.safeParse(result).success).toBe(true);
    expect(doc).toEqual(before);
  });

  it.each(["bullets", "table", "cards"] as const)("keeps the complete %s result from a slide operation", async kind => {
    const source = denseSlide(kind);
    const originalDeck = deck([source]);
    const before = structuredClone(originalDeck);
    const result = await runPitchSlideOp({
      doc, deck: originalDeck, slideId: source.slideId, slideOp: "expand_speaker_script", locale: "en",
      transport: stream([{ event: "pitch_slide_patch", data: { slideId: source.slideId, slide: source } }]),
    });
    expect(result.slide.blocks).toEqual(source.blocks);
    expect(result.slide.speakerNotes).toEqual(source.speakerNotes);
    expect(originalDeck).toEqual(before);
  });

  it("preserves source counts and text in a dense deck close to the byte limit", async () => {
    const source = capacityPages();
    const result = await synthesizePitchDeck({ doc, intent, outline: outline(source), locale: "en", transport: stream(slideEvents(source)) });
    const bytes = getPitchDeckJsonByteLength(result);
    expect(bytes).toBeGreaterThan(PITCH_DECK_MAX_JSON_BYTES - 8192);
    expect(bytes).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
    expect(result.slides.map(slide => slide.blocks)).toEqual(source.map(slide => slide.blocks));
    expect(result.slides[0].footerTakeaway).toBeUndefined();
    expect(PitchDeckV2Schema.safeParse(result).success).toBe(true);
  });

  it("includes the save timestamp when preparing an exact-limit stopped draft", () => {
    const source = deck(capacityPages());
    source.slides[0].footerTakeaway = {
      ...grounded("An original caveat requiring source review. ".repeat(10).slice(0, 400)),
      epistemic: "placeholder", groundingWarning: "Keep the original uncertainty visible.",
    };
    for (const slide of source.slides) {
      slide.speakerNotes.overflowText = "";
      const remaining = PITCH_DECK_MAX_JSON_BYTES - getPitchDeckJsonByteLength(source);
      if (remaining < 0) throw new Error("Fixture has no room for an overflow field");
      slide.speakerNotes.overflowText = "Original authored note. ".repeat(110).slice(0, Math.min(2400, remaining));
      if (getPitchDeckJsonByteLength(source) === PITCH_DECK_MAX_JSON_BYTES) break;
    }
    expect(getPitchDeckJsonByteLength(source)).toBe(PITCH_DECK_MAX_JSON_BYTES);
    expect(PitchDeckV2Schema.safeParse(source).success).toBe(true);
    const before = structuredClone(source);
    const result = prepareGeneratedPitchDeck(source, "en");
    expect(result.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(getPitchDeckJsonByteLength(result)).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
    expect(result.slides.map(slide => slide.slideId)).toEqual(source.slides.map(slide => slide.slideId));
    expect(result.slides[0].footerTakeaway?.text).toContain("128 KiB limit reached");
    expect(result.slides[0].footerTakeaway?.text.startsWith("128 KiB limit reached")).toBe(true);
    expect(result.slides[0].footerTakeaway?.epistemic).toBe("placeholder");
    expect(result.slides[0].footerTakeaway?.groundingWarning).toBe(source.slides[0].footerTakeaway.groundingWarning);
    expect(source).toEqual(before);
  });

  it("rejects an irreducible generated draft without dropping pages or source references", () => {
    const source = deck(capacityPages());
    for (const slide of source.slides) {
      const block = slide.blocks[0];
      if (block.kind !== "cards") throw new Error("Expected card fixture");
      for (const item of block.items) {
        item.body.text = "Evidence";
        item.body.sourceRefs = Array.from({ length: 16 }, (_, index) => ({ topicId: `${index}-` + "q".repeat(70), field: "note" }));
      }
    }
    const before = structuredClone(source);
    expect(() => prepareGeneratedPitchDeck(source, "en")).toThrow(expect.objectContaining({ code: "INVALID_OUTPUT" }));
    expect(source).toEqual(before);
  });
});
