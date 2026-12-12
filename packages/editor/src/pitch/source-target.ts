import { canonicalJson, type MindmapDocument, type PitchDeckV2, type PitchSlideV2 } from "@loomind/core";

/** An immutable source snapshot, local to an open edit; never written to a deck. */
export interface PitchSlideTarget {
  sheetId: string;
  deckId: string;
  slideIndex: number;
  slide: PitchSlideV2;
  persistedDeck: PitchDeckV2 | null;
  document: MindmapDocument;
  owner?: object;
}

export function capturePitchSlideTarget(
  document: MindmapDocument, sheetId: string, deck: PitchDeckV2, slideIndex: number, owner?: object,
): PitchSlideTarget | undefined {
  const sheet = document.sheets.find(value => value.id === sheetId);
  const slide = deck.slides[slideIndex];
  if (!sheet || !Number.isInteger(slideIndex) || slideIndex < 0 || !slide) return undefined;
  return { sheetId, deckId: deck.deckId, slideIndex, slide, persistedDeck: sheet.pitchDeck ?? null, document, owner };
}

export function isPitchSlideTargetCurrent(target: PitchSlideTarget | undefined, document: MindmapDocument): boolean {
  if (!target || document.activeSheetId !== target.document.activeSheetId) return false;
  const sheet = document.sheets.find(value => value.id === target.sheetId);
  if (!sheet) return false;
  if (!target.persistedDeck) return !sheet.pitchDeck && document === target.document;
  // Whole-deck replacements invalidate an open operation even if IDs are reused.
  return sheet.pitchDeck === target.persistedDeck && sheet.pitchDeck.deckId === target.deckId &&
    sheet.pitchDeck.slides[target.slideIndex] === target.slide;
}

/** Reading-only comparison; equivalent snapshots must never authorize a stale edit. */
export function isPitchSlideViewCurrent(
  target: PitchSlideTarget | undefined, document: MindmapDocument, sheetId: string, resolvedDeck: PitchDeckV2,
): boolean {
  if (!target || sheetId !== target.sheetId || document.activeSheetId !== target.document.activeSheetId ||
    !document.sheets.some(sheet => sheet.id === sheetId) || resolvedDeck.deckId !== target.deckId ||
    !Number.isInteger(target.slideIndex) || target.slideIndex < 0) return false;
  // The caller supplies the current raw resolved deck, including an unsaved compiled preview.
  // Keep the ordinal: duplicate IDs cannot identify which page the reader opened.
  const slide = resolvedDeck.slides[target.slideIndex];
  return Boolean(slide && (slide === target.slide || canonicalJson(slide) === canonicalJson(target.slide)));
}

/** Retain only unambiguous source identities when a caller replaces a deck. */
export function getPitchSourceSlideIndices(previous: PitchDeckV2 | undefined, next: PitchDeckV2): (number | null)[] {
  if (!previous || previous.deckId !== next.deckId) return next.slides.map(() => null);
  const used = new Set<number>();
  const result = next.slides.map((slide): number | null => {
    const matches = previous.slides.flatMap((source, index) => source === slide ? [index] : []);
    if (matches.length !== 1 || next.slides.filter(value => value === slide).length !== 1) return null;
    used.add(matches[0]);
    return matches[0];
  });
  // Reserve exact references first. A new clone must not steal an existing page.
  return result.map((match, index) => {
    if (match !== null) return match;
    const id = next.slides[index].slideId;
    const matches = previous.slides.flatMap((source, sourceIndex) => source.slideId === id ? [sourceIndex] : []);
    if (matches.length !== 1 || used.has(matches[0]) || next.slides.filter(slide => slide.slideId === id).length !== 1) return null;
    used.add(matches[0]);
    return matches[0];
  });
}
