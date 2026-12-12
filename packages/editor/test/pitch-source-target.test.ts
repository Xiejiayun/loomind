import { describe, expect, it } from "vitest";
import { applyMindmapCommand, compileSmartPitchDeck, createDocument, createSheet, createTopic, type PitchDeckV2, type PitchSlideV2 } from "@loomind/core";
import { capturePitchSlideTarget, getPitchSourceSlideIndices, isPitchSlideTargetCurrent, isPitchSlideViewCurrent } from "../src/pitch/source-target.js";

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

describe("Pitch read-only snapshot notices", () => {
  it("accepts equivalent deserialized content without relaxing the editing target guard", () => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1)!;
    const next = structuredClone(doc);
    const nextDeck = next.sheets[0].pitchDeck!;
    // JSON object key order is not a content change; array order still is.
    nextDeck.slides[1] = Object.fromEntries(Object.entries(nextDeck.slides[1]).reverse()) as PitchSlideV2;
    expect(isPitchSlideViewCurrent(target, doc, "sheet", deck)).toBe(true);
    expect(isPitchSlideViewCurrent(target, next, "sheet", nextDeck)).toBe(true);
    expect(isPitchSlideTargetCurrent(target, next)).toBe(false);
    expect(target.slide).toBe(deck.slides[1]);
  });

  it("does not report another slide, deck metadata or source-only refresh as a changed raw page", () => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1)!;
    const next = structuredClone(doc);
    const nextDeck = next.sheets[0].pitchDeck!;
    nextDeck.slides[0].headline = "Only the other same-ID page changed";
    nextDeck.theme.themeId = "midnight-tech";
    nextDeck.updatedAt = "2026-12-12T00:00:00.000Z";
    next.sheets[0].rootTopic = createTopic("root", "Refreshed source; checked separately for source staleness");
    expect(isPitchSlideViewCurrent(target, next, "sheet", nextDeck)).toBe(true);
    expect(isPitchSlideTargetCurrent(target, next)).toBe(false);
  });

  it("compares unsaved compiled pages after an equivalent document refresh", () => {
    const { doc } = fixture(false);
    const deck = compileSmartPitchDeck(doc, { locale: "en" });
    const target = capturePitchSlideTarget(doc, "sheet", deck, 0)!;
    const next = structuredClone(doc);
    const nextDeck = compileSmartPitchDeck(next, { locale: "en" });
    expect(target.persistedDeck).toBeNull();
    expect(next.sheets[0].pitchDeck).toBeUndefined();
    expect(isPitchSlideViewCurrent(target, next, "sheet", nextDeck)).toBe(true);
    expect(isPitchSlideTargetCurrent(target, next)).toBe(false);
    nextDeck.slides[0] = { ...nextDeck.slides[0], headline: "Changed compiled page" };
    expect(isPitchSlideViewCurrent(target, next, "sheet", nextDeck)).toBe(false);
  });

  it.each<[string, (slide: PitchSlideV2) => void]>([
    ["headline", slide => { slide.headline = "Changed title"; }],
    ["speaker notes", slide => { slide.speakerNotes.overflowText = "Changed complete note outside the fitted stage"; }],
    ["raw block", slide => { slide.blocks.push({ kind: "callout", id: "added", tone: "decision", label: "Added block", content: { text: "New raw content", epistemic: "synthesis", sourceRefs: [] } }); }],
    ["source metadata", slide => { slide.sourceHashes = { ...slide.sourceHashes, root: "changed-hash" }; }],
    ["hidden state", slide => { slide.hidden = !slide.hidden; }],
  ])("reports changes to %s even when the slide ID and ordinal stay the same", (_label, change) => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1)!;
    const before = structuredClone(target.slide);
    const next = structuredClone(doc);
    const nextDeck = next.sheets[0].pitchDeck!;
    change(nextDeck.slides[1]);
    expect(nextDeck.slides[1].slideId).toBe(target.slide.slideId);
    expect(isPitchSlideViewCurrent(target, next, "sheet", nextDeck)).toBe(false);
    expect(target.slide).toEqual(before);
  });

  it.each(["reorder", "delete"])("does not relocate a %s target by its repeated slide ID", operation => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1)!;
    const next = structuredClone(doc);
    const nextDeck = next.sheets[0].pitchDeck!;
    expect(nextDeck.slides[0].slideId).toBe(nextDeck.slides[1].slideId);
    nextDeck.slides = operation === "reorder" ? nextDeck.slides.toReversed() : nextDeck.slides.slice(0, 1);
    expect(isPitchSlideViewCurrent(target, next, "sheet", nextDeck)).toBe(false);
  });

  it("requires the captured sheet, active context, deck identity and valid raw ordinal", () => {
    const { doc, deck } = fixture();
    const target = capturePitchSlideTarget(doc, "sheet", deck, 1)!;
    expect(isPitchSlideViewCurrent(undefined, doc, "sheet", deck)).toBe(false);
    expect(isPitchSlideViewCurrent(target, doc, "different-sheet", deck)).toBe(false);
    expect(isPitchSlideViewCurrent(target, { ...doc, sheets: [] }, "sheet", deck)).toBe(false);
    expect(isPitchSlideViewCurrent(target, { ...doc, activeSheetId: "different-sheet" }, "sheet", deck)).toBe(false);
    expect(isPitchSlideViewCurrent(target, doc, "sheet", { ...deck, deckId: "replaced-deck" })).toBe(false);
    for (const slideIndex of [-1, 0.5, Number.NaN, 2]) {
      expect(isPitchSlideViewCurrent({ ...target, slideIndex }, doc, "sheet", deck)).toBe(false);
    }
  });
});
