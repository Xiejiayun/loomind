import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck, createDocument, createSheet, createTopic, PitchSlideV2Schema,
  type GroundedText, type PitchSlideV2, type SlideBlock,
} from "@loomind/core";
import {
  appendPitchNote, createPitchSourceDraft, describePitchProposalChanges, describePitchSourceFields,
  describePitchSourceMetadata, isPitchSourceDraftDirty, parsePitchSourceNumber, preparePitchSourceEdit,
  removePitchNote, updatePitchNote, updatePitchSourceField, type PitchSourceDraft,
} from "../src/pitch/source-edit-model.js";
import { readPitchSourceValue } from "../src/pitch/manual-grounding.js";
import { capturePitchSlideTarget } from "../src/pitch/source-target.js";

const grounded = (text: string): GroundedText => ({ text, epistemic: "synthesis", sourceRefs: [], placeholderPrompt: "Keep placeholder metadata" });
const allKinds = (): SlideBlock[] => [
  { kind: "cards", id: "same", items: Array.from({ length: 8 }, (_, index) => ({
    id: "same", title: `Card ${index}`, body: grounded(`Body ${index}`), badge: "", imageAlt: "",
    metric: { value: "010.00", unit: "", delta: "", sample: "" }, imageUrl: "https://example.test/image.png", span: 2,
  })) },
  { kind: "bullets", id: "same", items: Array.from({ length: 10 }, (_, index) => ({ lead: `Lead ${index}`, detail: grounded(`Detail ${index}`), badge: "" })) },
  { kind: "table", id: "same", columns: Array.from({ length: 8 }, (_, index) => `Column ${index}`),
    rows: Array.from({ length: 12 }, (_, index) => ({ cells: Array.from({ length: index % 2 ? 8 : 1 }, (_, cell) => grounded(`Cell ${index}:${cell}`)), highlight: true })) },
  { kind: "timeline", id: "same", items: Array.from({ length: 8 }, (_, index) => ({ step: String(index), timeframe: "", title: `Event ${index}`, detail: grounded(`Event detail ${index}`), owner: "" })) },
  { kind: "callout", id: "same", tone: "thesis", label: "Label", content: grounded("Content") },
  { kind: "quote", id: "same", verbatim: "Original quote", attribution: "Author", locator: "", implication: grounded("Implication"), citationId: "citation" },
  { kind: "quadrant", id: "same", xAxis: ["Low", "High"], yAxis: ["Small", "Large"], quadrantLabels: ["Q1", "Q2", "Q3", "Q4"],
    items: Array.from({ length: 12 }, (_, index) => ({ id: "same", label: `Choice ${index}`, quadrant: "q1", rationale: grounded(`Reason ${index}`), badge: "" })) },
  { kind: "subtree-diagram", id: "same", rootTopicId: "root", maxDepth: 3, highlightTopicIds: [], caption: grounded("Caption") },
  { kind: "visual-media", id: "same", mediaKind: "chart", chartType: "line", caption: grounded("Chart caption"), latex: "x = 1",
    categories: Array.from({ length: 16 }, (_, index) => `Category ${index}`),
    series: Array.from({ length: 6 }, (_, index) => ({ name: `Series ${index}`, values: index === 0 ? [0] : Array.from({ length: 16 }, (_, value) => value) })), unit: "", sampleNote: "" },
];
function fixture(blocks: SlideBlock[] = []) {
  const doc = createDocument([createSheet("sheet", "Fixture", createTopic("root", "Fixture"))]);
  const deck = compileSmartPitchDeck(doc, { locale: "en" });
  const slide: PitchSlideV2 = { slideId: "duplicate", archetype: "structured-list", headline: "Headline", headlineEpistemic: "synthesis", blocks,
    speakerNotes: { openingHook: "", talkingPoints: ["First\nsecond", ""], caveatsAndSources: [""] }, sourceTopicIds: ["root"], sourceHashes: { root: "hash" } };
  deck.slides = [{ ...structuredClone(slide), headline: "Other duplicate" }, slide];
  doc.sheets[0].pitchDeck = deck;
  expect(PitchSlideV2Schema.safeParse(slide).success).toBe(true);
  const draft = createPitchSourceDraft(capturePitchSlideTarget(doc, "sheet", deck, 1)!);
  return { doc, deck, slide, draft };
}
function changed(draft: PitchSourceDraft, key: string, text: string, present = true): PitchSourceDraft {
  expect(draft.values.has(key)).toBe(true);
  return updatePitchSourceField(draft, key, { present, text });
}
function ready(context: ReturnType<typeof fixture>, draft: PitchSourceDraft): PitchSlideV2 {
  const result = preparePitchSourceEdit(draft, context.doc);
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") throw new Error(JSON.stringify(result));
  const after = { ...context.slide, ...result.patch };
  expect(PitchSlideV2Schema.safeParse(after).success).toBe(true);
  return after;
}

describe("raw Pitch content drafts", () => {
  it("edits every omitted tail by raw ordinal across all nine kinds, including the fourth block", () => {
    const tailPaths = [
      ["items", 7, "title"], ["items", 9, "detail", "text"], ["rows", 11, "cells", 7, "text"], ["items", 7, "owner"],
      ["content", "text"], ["implication", "text"], ["items", 11, "rationale", "text"], ["caption", "text"], ["series", 5, "values", 15],
    ];
    allKinds().forEach((block, index) => {
      const context = fixture([allKinds()[4], allKinds()[4], allKinds()[4], block]);
      const snapshot = structuredClone(context.doc);
      const path = ["blocks", 3, ...tailPaths[index]];
      const text = index === 8 ? "1.7976931348623157e308" : "Edited tail";
      const after = ready(context, changed(context.draft, path.join("."), text));
      expect(readPitchSourceValue(after, path)).toBe(index === 8 ? Number.MAX_VALUE : text);
      expect(after.blocks.slice(0, 3)).toEqual(context.slide.blocks.slice(0, 3));
      const expectedBlock = structuredClone(block);
      let expectedParent: unknown = expectedBlock;
      for (const part of tailPaths[index].slice(0, -1)) expectedParent = (expectedParent as Record<string | number, unknown>)[part];
      (expectedParent as Record<string | number, unknown>)[tailPaths[index].at(-1)!] = index === 8 ? Number.MAX_VALUE : text;
      expect(after.blocks[3]).toEqual(expectedBlock);
      expect(after.sourceHashes).toEqual(context.slide.sourceHashes);
      expect(after.sourceTopicIds).toEqual(context.slide.sourceTopicIds);
      expect(after.blocks.map(value => value.id)).toEqual(["same", "same", "same", "same"]);
      expect(context.doc).toEqual(snapshot);
      expect(context.draft.rawSnapshot).toEqual(context.slide);
      expect(context.draft.rawSnapshot).not.toBe(context.slide);
    });
  });

  it("round-trips optional absence, literal empties and ragged source arrays without materializing defaults", () => {
    const context = fixture([allKinds()[2], allKinds()[8], { kind: "visual-media", id: "empty-inactive", mediaKind: "equation", latex: "x", categories: [], series: [] }]);
    expect(preparePitchSourceEdit(context.draft, context.doc)).toEqual({ kind: "unchanged" });
    expect(isPitchSourceDraftDirty(context.draft)).toBe(false);
    const after = ready(context, changed(context.draft, "headline", "Edited headline"));
    expect(after.blocks).toEqual(context.slide.blocks);
    expect(after.speakerNotes).toEqual(context.slide.speakerNotes);
    expect(Object.hasOwn(after, "eyebrow")).toBe(false);
    expect(Object.hasOwn(after, "footerTakeaway")).toBe(false);
    expect(after.speakerNotes.openingHook).toBe("");
    const optional = ready(context, changed(context.draft, "eyebrow", ""));
    expect(Object.hasOwn(optional, "eyebrow")).toBe(true);
    expect(optional.eyebrow).toBe("");
    const removed = ready(context, changed(context.draft, "speakerNotes.openingHook", "", false));
    expect(Object.hasOwn(removed.speakerNotes, "openingHook")).toBe(false);
  });

  it("enables missing GroundedText honestly and preserves an existing empty group", () => {
    const context = fixture([{ kind: "bullets", id: "bullet", items: [{ lead: "Missing" }, { lead: "Empty", detail: grounded("") }] }]);
    const after = ready(context, changed(context.draft, "blocks.0.items.0.detail.text", ""));
    expect(readPitchSourceValue(after, ["blocks", 0, "items", 0, "detail"])).toEqual({ text: "", epistemic: "synthesis", sourceRefs: [] });
    const attempted = changed(context.draft, "blocks.0.items.1.detail.text", "", false);
    expect(preparePitchSourceEdit(attempted, context.doc)).toMatchObject({ kind: "invalid", errors: [{ code: "required" }] });
    expect(attempted.values.get("blocks.0.items.1.detail.text")).toEqual({ present: false, text: "" });
    expect(context.slide.blocks[0]).toEqual({ kind: "bullets", id: "bullet", items: [{ lead: "Missing" }, { lead: "Empty", detail: grounded("") }] });
  });

  it("never invents metric, quadrant labels, chart series or ragged table cells", () => {
    const context = fixture([
      { kind: "cards", id: "c", items: [{ id: "i", title: "Title", body: grounded("Body") }] },
      { kind: "quadrant", id: "q", xAxis: ["Low", "High"], yAxis: ["Low", "High"], items: [
        { id: "same", label: "A", quadrant: "q1", rationale: grounded("A") }, { id: "same", label: "B", quadrant: "q2", rationale: grounded("B") },
      ] },
      { kind: "table", id: "t", columns: ["A", "B"], rows: [{ cells: [grounded("Only existing cell")] }] },
      { kind: "visual-media", id: "v", mediaKind: "image", resourceId: "asset" },
    ]);
    const keys = context.draft.fields.map(field => field.key);
    expect(keys.some(key => /metric|quadrantLabels|series/.test(key))).toBe(false);
    expect(keys).not.toContain("blocks.2.rows.0.cells.1.text");
    expect(updatePitchSourceField(context.draft, "blocks.0.items.0.metric.value", { present: true, text: "10" })).toBe(context.draft);
  });

  it("preserves embedded newlines, empty notes, explicit row removal and local row identity", () => {
    const context = fixture();
    let draft = updatePitchNote(context.draft, "talkingPoints", "talkingPoints:source:0", "  First\n\nLast  ");
    draft = appendPitchNote(draft, "talkingPoints");
    const newKey = draft.notesLists.talkingPoints.at(-1)!.key;
    draft = removePitchNote(draft, "talkingPoints", "talkingPoints:source:1");
    expect(draft.notesLists.talkingPoints[1].key).toBe(newKey);
    draft = updatePitchNote(draft, "talkingPoints", newKey, "");
    draft = removePitchNote(draft, "caveatsAndSources", "caveatsAndSources:source:0");
    const after = ready(context, draft);
    expect(after.speakerNotes).toEqual({ openingHook: "", talkingPoints: ["  First\n\nLast  ", ""], caveatsAndSources: [] });
    expect(JSON.stringify(after)).not.toContain(":source:");
    expect(JSON.stringify(after)).not.toContain(":new:");
    expect(after.groundingWarnings).toBeUndefined();
    expect(context.slide.speakerNotes.talkingPoints).toEqual(["First\nsecond", ""]);
  });

  it.each(["talkingPoints", "caveatsAndSources"] as const)("keeps over-count %s drafts intact", list => {
    const context = fixture();
    let draft = context.draft;
    while (draft.notesLists[list].length < 11) draft = appendPitchNote(draft, list);
    expect(preparePitchSourceEdit(draft, context.doc)).toMatchObject({ kind: "invalid", errors: [{ code: "too-many", limit: 10 }] });
    expect(draft.notesLists[list]).toHaveLength(11);
  });

  it("retains a complete source edit draft when a necessary manual warning cannot fit", () => {
    const context = fixture();
    context.slide.headlineEpistemic = "source";
    context.slide.groundingWarnings = Array.from({ length: 10 }, (_, index) => ({ key: `warning-${index}`, message: `Specific reason ${index}` }));
    const draft = changed(createPitchSourceDraft(capturePitchSlideTarget(context.doc, "sheet", context.deck, 1)!), "headline", "Edited source headline");
    const snapshot = structuredClone(context.doc);
    expect(preparePitchSourceEdit(draft, context.doc)).toMatchObject({ kind: "invalid", errors: [{ code: "warning-capacity" }] });
    expect(draft.values.get("headline")?.text).toBe("Edited source headline");
    expect(context.doc).toEqual(snapshot);
  });

  it("accepts 400-character talking points and 280-character caveats without the old 280-character truncation", () => {
    const context = fixture();
    let draft = updatePitchNote(context.draft, "talkingPoints", "talkingPoints:source:0", "x".repeat(400));
    draft = updatePitchNote(draft, "caveatsAndSources", "caveatsAndSources:source:0", "y".repeat(280));
    expect(ready(context, draft).speakerNotes.talkingPoints[0]).toHaveLength(400);
    draft = updatePitchNote(draft, "talkingPoints", "talkingPoints:source:0", "x".repeat(401));
    draft = updatePitchNote(draft, "caveatsAndSources", "caveatsAndSources:source:0", "y".repeat(281));
    expect(preparePitchSourceEdit(draft, context.doc)).toMatchObject({ kind: "invalid", errors: [{ limit: 400 }, { limit: 280 }] });
    expect(draft.notesLists.talkingPoints[0].text).toHaveLength(401);
  });

  it.each(["reorder", "replacement", "delete", "sheet-switch", "in-place"])("rejects a stale %s without changing or rebasing the draft", operation => {
    const context = fixture([allKinds()[0]]);
    const draft = changed(context.draft, "blocks.0.items.7.title", "Draft tail");
    const oldSnapshot = structuredClone(draft.rawSnapshot);
    if (operation === "in-place") context.slide.headline = "Concurrent mutation";
    else if (operation === "sheet-switch") context.doc.activeSheetId = "other";
    else context.doc.sheets[0].pitchDeck = { ...context.deck, slides: operation === "reorder" ? [...context.deck.slides].reverse() :
      operation === "delete" ? context.deck.slides.slice(0, 1) : structuredClone(context.deck.slides) };
    expect(preparePitchSourceEdit(draft, context.doc)).toEqual({ kind: "stale" });
    expect(draft.rawSnapshot).toEqual(oldSnapshot);
    expect(draft.values.get("blocks.0.items.7.title")?.text).toBe("Draft tail");
  });
});

describe("source numeric parsing", () => {
  it.each(["", " ", " 1", "1 ", "0x10", "1,000", "NaN", "Infinity", "-Infinity", "1e400", "1e-400", "-.1e-999", "1_000", "--1"])("rejects %j", text => {
    expect(parsePitchSourceNumber(text)).toBeUndefined();
  });
  it.each(["1.7976931348623157e308", "5e-324", "0e-999", "-0", "+.25", "1."])("retains finite %s", text => {
    expect(Object.is(parsePitchSourceNumber(text), Number(text))).toBe(true);
  });
  it("treats equivalent numeric tokens as no-op and keeps metric values as exact strings", () => {
    const context = fixture([allKinds()[8], allKinds()[0]]);
    expect(preparePitchSourceEdit(changed(context.draft, "blocks.0.series.1.values.1", "1.00e0"), context.doc)).toEqual({ kind: "unchanged" });
    expect(readPitchSourceValue(ready(context, changed(context.draft, "blocks.1.items.0.metric.value", "001.00")), ["blocks", 1, "items", 0, "metric", "value"])).toBe("001.00");
  });
  it.each(["9", "901", "10.5", "1e-400", ""])("rejects duration %j without changing the draft", text => {
    const context = fixture();
    const draft = changed(context.draft, "speakerNotes.estimatedSeconds", text);
    expect(preparePitchSourceEdit(draft, context.doc).kind).toBe("invalid");
    expect(draft.values.get("speakerNotes.estimatedSeconds")?.text).toBe(text);
  });
  it.each([10, 900])("accepts duration boundary %i", seconds => {
    const context = fixture();
    expect(ready(context, changed(context.draft, "speakerNotes.estimatedSeconds", String(seconds))).speakerNotes.estimatedSeconds).toBe(seconds);
  });
});

const textLimits: [number | null, string, number, number][] = [
  [null, "eyebrow", 80, 0], [null, "headline", 200, 1], [null, "subheadline", 280, 0], [null, "footerTakeaway.text", 600, 0],
  [null, "speakerNotes.openingHook", 400, 0], [null, "speakerNotes.overflowText", 2400, 0], [null, "speakerNotes.transitionToNext", 280, 0],
  [0, "items.0.title", 160, 1], [0, "items.0.body.text", 600, 0], [0, "items.0.badge", 48, 0], [0, "items.0.imageAlt", 160, 0],
  [0, "items.0.metric.value", 48, 1], [0, "items.0.metric.unit", 32, 0], [0, "items.0.metric.delta", 48, 0], [0, "items.0.metric.sample", 120, 0],
  [1, "items.0.lead", 180, 1], [1, "items.0.detail.text", 600, 0], [1, "items.0.badge", 48, 0],
  [2, "columns.0", 80, 1], [2, "rows.0.cells.0.text", 600, 0],
  [3, "items.0.step", 32, 1], [3, "items.0.timeframe", 48, 0], [3, "items.0.title", 140, 1], [3, "items.0.detail.text", 600, 0], [3, "items.0.owner", 80, 0],
  [4, "label", 80, 1], [4, "content.text", 600, 0], [5, "verbatim", 600, 1], [5, "attribution", 160, 1], [5, "locator", 120, 0], [5, "implication.text", 600, 0],
  [6, "xAxis.0", 64, 1], [6, "yAxis.1", 64, 1], [6, "quadrantLabels.3", 64, 1], [6, "items.0.label", 120, 1], [6, "items.0.rationale.text", 600, 0], [6, "items.0.badge", 48, 0],
  [7, "caption.text", 600, 0], [8, "caption.text", 600, 0], [8, "latex", 600, 0], [8, "categories.0", 64, 0], [8, "series.0.name", 80, 1], [8, "unit", 32, 0], [8, "sampleNote", 160, 0],
];
describe("schema-exact text limits", () => {
  it.each(textLimits)("block %s / %s accepts %i UTF-16 units and rejects overflow", (block, path, max, min) => {
    const context = fixture(block === null ? [] : [allKinds()[block]]);
    const key = block === null ? path : `blocks.0.${path}`;
    const boundary = changed(context.draft, key, "x".repeat(max));
    expect(preparePitchSourceEdit(boundary, context.doc).kind).toBe("ready");
    const overflow = changed(context.draft, key, "x".repeat(max + 1));
    expect(preparePitchSourceEdit(overflow, context.doc)).toMatchObject({ kind: "invalid", errors: [{ code: "too-long", limit: max }] });
    expect(overflow.values.get(key)?.text).toHaveLength(max + 1);
    const emptyResult = preparePitchSourceEdit(changed(context.draft, key, ""), context.doc);
    expect(emptyResult.kind === "invalid").toBe(min > 0);
  });
  it("requires nonempty equation latex and counts surrogate pairs as two schema units", () => {
    const context = fixture([{ kind: "visual-media", id: "equation", mediaKind: "equation", latex: "x" }]);
    expect(preparePitchSourceEdit(changed(context.draft, "blocks.0.latex", ""), context.doc)).toMatchObject({ kind: "invalid", errors: [{ code: "required" }] });
    expect(preparePitchSourceEdit(changed(context.draft, "headline", "😀".repeat(100)), context.doc).kind).toBe("ready");
    expect(preparePitchSourceEdit(changed(context.draft, "headline", "😀".repeat(101)), context.doc).kind).toBe("invalid");
  });
});

describe("complete read-only source and AI change descriptions", () => {
  it("exposes all source/evidence metadata and notes rows without projecting or mutating", () => {
    const context = fixture([allKinds()[0], allKinds()[7]]);
    const snapshot = structuredClone(context.slide);
    const fields = describePitchSourceFields(context.slide);
    const metadata = describePitchSourceMetadata(context.slide);
    expect(fields.find(field => field.key === "speakerNotes.talkingPoints.0")?.value.text).toBe("First\nsecond");
    expect(fields.find(field => field.key === "speakerNotes.talkingPoints.1")?.value).toEqual({ present: true, text: "" });
    expect(metadata.find(field => field.key === "sourceHashes")?.value.text).toContain('"root": "hash"');
    expect(metadata.find(field => field.key === "blocks.0.items.7.body.sourceRefs")?.value.text).toBe("[]");
    expect(metadata.find(field => field.key === "blocks.1.highlightTopicIds")?.value.text).toBe("[]");
    expect(metadata.some(field => field.key.includes("speakerNotes"))).toBe(false);
    expect(context.slide).toEqual(snapshot);
  });
  it("describes full raw non-note proposal changes including hidden fourth blocks, evidence and absent structures", () => {
    const context = fixture([allKinds()[4], allKinds()[4], allKinds()[4], allKinds()[0]]);
    const after = structuredClone(context.slide);
    if (after.blocks[3].kind !== "cards") throw new Error("fixture");
    after.blocks[3].items[7].title = "Changed omitted card";
    after.blocks[3].items[7].body.sourceRefs = [{ topicId: "root", field: "note" }];
    after.blocks[3].items[7].body.groundingWarning = "New warning";
    delete after.blocks[3].items[7].metric;
    after.sourceHashes = { root: "different" };
    after.groundingWarnings = [];
    after.eyebrow = "";
    after.speakerNotes = { talkingPoints: ["Changed script"], caveatsAndSources: [] };
    const snapshot = structuredClone(after);
    const changes = describePitchProposalChanges(context.slide, after, { label: key => `Localized ${key}` });
    expect(changes.find(change => change.key === "blocks.3.items.7.title")).toMatchObject({ blockIndex: 3, category: "content", after: { present: true, text: "Changed omitted card" } });
    expect(changes.find(change => change.key === "blocks.3.items.7.body.sourceRefs")).toMatchObject({ category: "source" });
    expect(changes.find(change => change.key === "blocks.3.items.7.body.groundingWarning")).toMatchObject({ category: "verification" });
    expect(changes.find(change => change.key === "blocks.3.items.7.metric.value")?.after.present).toBe(false);
    expect(changes.find(change => change.key === "groundingWarnings")).toMatchObject({ before: { present: false }, after: { present: true, text: "[]" } });
    expect(changes.find(change => change.key === "eyebrow")).toMatchObject({ before: { present: false }, after: { present: true, text: "" } });
    expect(changes.find(change => change.key === "sourceHashes")?.after.text).toContain("different");
    expect(changes.every(change => change.label?.startsWith("Localized "))).toBe(true);
    expect(changes.some(change => change.path[0] === "speakerNotes")).toBe(false);
    expect(after).toEqual(snapshot);
    expect(describePitchProposalChanges(context.slide, context.slide)).toEqual([]);
  });
});
