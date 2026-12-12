import { compileDeliverableSnapshotToBrief, guardStalePitchSlidesForDelivery, type DeliverableSnapshot, type Locale } from "@loomind/core";
import { resolveActivePitchDeck } from "../pitch/compiler.js";

/** Both formats are compiled once from the same immutable document. */
export function createDecisionBriefDelivery(snapshot: DeliverableSnapshot, locale: Locale, appearance: "dark" | "light") {
  const memo = compileDeliverableSnapshotToBrief(snapshot, "decision-memo", locale);
  const sheet = snapshot.document.sheets.find((candidate) => candidate.id === snapshot.sheetId)!;
  const compiled = resolveActivePitchDeck(snapshot.document, { sheetId: snapshot.sheetId, locale, appearance });
  const deck = guardStalePitchSlidesForDelivery(compiled, sheet);
  // Full Memo notes are export-only. Inserting them into persisted overflowText
  // would exceed its 2400-character contract and risk layout truncation.
  const sourceSnapshot = { fingerprint: snapshot.fingerprint, generatedAt: snapshot.generatedAt, memo };
  return { memo, deck, sourceSnapshot };
}
