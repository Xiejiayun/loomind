import { describe, expect, it } from "vitest";
import { applyMindmapCommand, compileSmartPitchDeck, createDocument, createSheet, createTopic, type PitchDeckV2 } from "@loomind/core";
import { capturePitchSlideTarget, getPitchSourceSlideIndices, isPitchSlideTargetCurrent } from "../src/pitch/source-target.js";

function fixture(saved = true) {
  const doc = createDocument([createSheet("sheet", "Source", createTopic("root", "Source"))]);
  const deck = compileSmartPitchDeck(doc, { locale: "en" });
  deck.slides = [deck.slides[0], { ...structuredClone(deck.slides[0]), headline: "Second instance" }];
  if (saved) doc.sheets[0].pitchDeck = deck;
  return { doc, deck };
}

describe("Pitch source target snapshots", () => {
  it("pins the second occurrence and retains theme-only preview identity", () => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", { ...deck, theme: { themeId: "obsidian-atelier" } }, 1)!;
    expect(target.slide).toBe(deck.slides[1]);
    expect(target.slideIndex).toBe(1);
    expect(isPitchSlideTargetCurrent(target, doc)).toBe(true);
  });
  it.each(["reorder", "replace", "edit", "delete", "sheet-switch"])("rejects stale %s without falling back to an equal ID", operation => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1);
    const next = { ...doc, sheets: [...doc.sheets] };
    if (operation === "sheet-switch") next.activeSheetId = "other";
    else {
      const slides = operation === "reorder" ? [...deck.slides].reverse() : operation === "delete" ? deck.slides.slice(0, 1) : deck.slides.map(slide => ({ ...slide }));
      next.sheets[0] = { ...doc.sheets[0], pitchDeck: { ...deck, slides } };
    }
    expect(isPitchSlideTargetCurrent(target, next)).toBe(false);
  });
  it("rejects a compiled preview after any source change or a saved deck appears", () => {
    const { doc, deck } = fixture(false);
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1);
    expect(isPitchSlideTargetCurrent(target, doc)).toBe(true);
    const next = applyMindmapCommand(doc, { type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: deck }).nextDoc;
    expect(isPitchSlideTargetCurrent(target, next)).toBe(false);
    expect(isPitchSlideTargetCurrent(target, { ...doc })).toBe(false);
  });
  it("does not manufacture a target for missing or fractional source positions", () => {
    const { doc, deck } = fixture();
    for (const index of [-1, 1.5, 2, Number.NaN]) expect(capturePitchSlideTarget(doc, "sheet", deck, index)).toBeUndefined();
    expect(capturePitchSlideTarget(doc, "missing", deck, 0)).toBeUndefined();
  });
  it("carries known identities through reorder/delete and does not guess changed duplicates", () => {
    const { deck } = fixture();
    const reordered = { ...deck, slides: [deck.slides[1], deck.slides[0]] };
    expect(getPitchSourceSlideIndices(deck, reordered)).toEqual([1, 0]);
    expect(getPitchSourceSlideIndices(deck, { ...deck, slides: [deck.slides[1]] })).toEqual([1]);
    const changed: PitchDeckV2 = { ...deck, slides: [{ ...deck.slides[1], headline: "Edited" }, deck.slides[0]] };
    expect(getPitchSourceSlideIndices(deck, changed)).toEqual([null, 0]);
    expect(getPitchSourceSlideIndices(deck, { ...reordered, deckId: "replacement" })).toEqual([null, null]);
  });
  it("reserves exact source references before considering a cloned same-ID addition", () => {
    const { deck } = fixture();
    deck.slides = [deck.slides[0]];
    const clone = { ...deck.slides[0], headline: "New instance" };
    expect(getPitchSourceSlideIndices(deck, { ...deck, slides: [clone, deck.slides[0]] })).toEqual([null, 0]);
    expect(getPitchSourceSlideIndices(deck, { ...deck, slides: [clone, { ...clone }] })).toEqual([null, null]);
  });
});
