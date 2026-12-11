import { describe, expect, it } from "vitest";
import { applyMindmapCommand, createDocument, createSheet, createTopic, createMindmapStore, type PitchDeckV2, type PitchSlideV2 } from "../src/index.js";

function fixture() {
  const slide = (headline: string, slideId = "repeated"): PitchSlideV2 => ({
    slideId, headline, headlineEpistemic: "synthesis", archetype: "section-divider", blocks: [],
    speakerNotes: { talkingPoints: [headline], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
  });
  const deck: PitchDeckV2 = { version: 2, deckId: "deck", title: "Addressing", mode: "ai_synthesized", theme: { themeId: "editorial-porcelain" },
    slides: [slide("First"), slide("Second"), slide("Unique", "unique")], generatedAt: "2026-12-12T00:00:00.000Z" };
  const doc = createDocument([createSheet("sheet", "Addressing", createTopic("root", "Addressing"))]);
  doc.sheets[0].pitchDeck = deck;
  return { doc, deck };
}

describe("Pitch edit source addresses", () => {
  it("edits exactly the second repeated slide, preserves its siblings, and undoes once", () => {
    const { doc, deck } = fixture();
    const store = createMindmapStore(doc);
    expect(store.getState().dispatch({ type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "repeated", slideIndex: 1,
      expectedDeck: deck, patch: { headline: "Second edited" } })).toBeUndefined();
    const result = store.getState().doc.sheets[0].pitchDeck!;
    expect(result.slides.map(slide => slide.headline)).toEqual(["First", "Second edited", "Unique"]);
    expect(result.slides[0]).toBe(deck.slides[0]);
    expect(result.slides[2]).toBe(deck.slides[2]);
    expect(result.mode).toBe("hybrid_edited");
    store.getState().undo();
    expect(store.getState().doc.sheets[0].pitchDeck).toEqual(deck);
  });

  it.each([undefined, -1, 0.5, 3, 2, Number.NaN])("rejects an ambiguous or wrong position %s without touching data", slideIndex => {
    const { doc, deck } = fixture();
    const result = applyMindmapCommand(doc, { type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "repeated", slideIndex,
      patch: { headline: "Must not be written" }, expectedDeck: deck });
    expect(result.rejected?.code).toBe("STALE_PITCH_EDIT");
    expect(result.nextDoc).toBe(doc);
    expect(result.patches).toEqual([]);
  });

  it("retains ID-only compatibility for an unambiguous slide", () => {
    const { doc } = fixture();
    const result = applyMindmapCommand(doc, { type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "unique", patch: { hidden: true } });
    expect(result.rejected).toBeUndefined();
    expect(result.nextDoc.sheets[0].pitchDeck!.slides[2].hidden).toBe(true);
    expect(result.nextDoc.sheets[0].pitchDeck!.mode).toBe("ai_synthesized");
  });

  it("rejects an old deck snapshot and does not add its asset", () => {
    const { doc, deck } = fixture();
    const changed = applyMindmapCommand(doc, { type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "unique", patch: { headline: "New content" } }).nextDoc;
    const result = applyMindmapCommand(changed, { type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "repeated", slideIndex: 1,
      expectedDeck: deck, patch: { headline: "Old content" }, asset: { resourceId: "stale", mimeType: "image/png", dataBase64: "AAAA", sha256: "0".repeat(64), width: 1, height: 1 } });
    expect(result.rejected?.code).toBe("STALE_PITCH_EDIT");
    expect(result.nextDoc).toBe(changed);
    expect(result.nextDoc.assets.stale).toBeUndefined();
  });

  it.each([[0, 0, 2], [0, 1], [0, 4, 2], [0, 1.5, 2], [2, 1, 0]])("rejects invalid whole-deck source mapping %j", (...sourceSlideIndices) => {
    const { doc, deck } = fixture();
    const result = applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: deck, expectedDeck: deck, sourceSlideIndices });
    expect(result.rejected?.code).toBe("STALE_PITCH_EDIT");
    expect(result.nextDoc).toBe(doc);
  });

  it("allows explicit repeated-ID reordering and new entries without altering IDs", () => {
    const { doc, deck } = fixture();
    const pitchDeck = { ...deck, slides: [deck.slides[1], deck.slides[0], { ...deck.slides[0], headline: "Third" }] };
    const result = applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck, expectedDeck: deck, sourceSlideIndices: [1, 0, null] });
    expect(result.rejected).toBeUndefined();
    expect(result.nextDoc.sheets[0].pitchDeck!.slides.map(slide => [slide.slideId, slide.headline]))
      .toEqual([["repeated", "Second"], ["repeated", "First"], ["repeated", "Third"]]);
  });
  it("rejects sparse source-position arrays instead of silently assigning new identities", () => {
    const { doc, deck } = fixture();
    const result = applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: deck, sourceSlideIndices: new Array<number>(3) });
    expect(result.rejected?.code).toBe("STALE_PITCH_EDIT");
    expect(result.nextDoc).toBe(doc);
  });
  it("rejects invalid source payloads before reading their slide IDs", () => {
    const { doc, deck } = fixture();
    const pitchDeck = { ...deck, slides: [null] } as unknown as PitchDeckV2;
    const result = applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck, sourceSlideIndices: [0] });
    expect(result.rejected?.code).toBe("INVALID_PITCH_DECK");
    expect(result.nextDoc).toBe(doc);
  });

  it("rejects deleted sheets and a new deck appearing before an offline preview saves", () => {
    const { doc, deck } = fixture();
    expect(applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "missing", pitchDeck: deck }).rejected?.code).toBe("STALE_PITCH_EDIT");
    expect(applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: deck, expectedDeck: null }).rejected?.code).toBe("STALE_PITCH_EDIT");
    expect(applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: null, expectedDeck: structuredClone(deck) }).rejected?.code).toBe("STALE_PITCH_EDIT");
  });
});
