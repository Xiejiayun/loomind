import { describe, expect, it } from "vitest";
import {
  createDocument, createSheet, createTopic, exportToXMind, importFromXMind,
  type MindmapDocument, type PitchDeckV2, type PitchSlideV2,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

const slide = (headline: string, slideId = "duplicate"): PitchSlideV2 => ({
  slideId, archetype: "structured-list", headline, headlineEpistemic: "source", blocks: [],
  speakerNotes: { talkingPoints: [`Notes for ${headline}`], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
});
function document(slides = [slide("First"), slide("Second")]): MindmapDocument {
  const pitchDeck: PitchDeckV2 = {
    version: 2, deckId: "deck", title: "Pages", mode: "offline_smart", generatedAt: "2026-12-12T00:00:00.000Z",
    theme: { themeId: "editorial-porcelain" }, slides,
  };
  return createDocument([createSheet("sheet", "Pages", createTopic("root", "Pages"), { pitchDeck })]);
}
const deck = (adapter: LoroSyncAdapter) => adapter.getDocument().sheets[0].pitchDeck!;
const order = (adapter: LoroSyncAdapter): string[] => JSON.parse(String(adapter.getLoroDoc().getMap("sheetMeta").get("sheet:pitchSlideOrder")));
function reload(adapter: LoroSyncAdapter): LoroSyncAdapter {
  const restored = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 900n);
  expect(deck(restored)).toEqual(deck(adapter));
  return restored;
}
function update(adapter: LoroSyncAdapter, index: number, headline: string) {
  expect(adapter.applyCommand({ type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: deck(adapter).slides[index].slideId,
    slideIndex: index, expectedDeck: deck(adapter), patch: { headline } })).toBeUndefined();
}
function reorder(adapter: LoroSyncAdapter, indices: number[]) {
  const previous = deck(adapter);
  expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", expectedDeck: previous,
    sourceSlideIndices: indices, pitchDeck: { ...previous, slides: indices.map((index) => previous.slides[index]) } })).toBeUndefined();
}
function peers() {
  const base = new LoroSyncAdapter(document(), 1n);
  const a = LoroSyncAdapter.fromSnapshot(base.exportSnapshot(), 2n);
  const b = LoroSyncAdapter.fromSnapshot(base.exportSnapshot(), 3n);
  const merge = () => {
    const from = base.getVersion();
    const aChanges = a.exportUpdates(from);
    const bChanges = b.exportUpdates(from);
    expect(a.importUpdates(bChanges)).toBe(true);
    expect(b.importUpdates(aChanges)).toBe(true);
    expect(a.getDocument()).toEqual(b.getDocument());
    expect(a.importUpdates(bChanges)).toBe(true);
    reload(a);
    reload(b);
  };
  return { base, a, b, merge };
}

describe("Loro Pitch page instance identity", () => {
  it("retains complete canonical source citations and excerpt labels through Loro and actual XMind backups", () => {
    const source = slide("Original evidence");
    source.sourceCitations = [{ id: "p1", sourceName: "Pilot", sourceKind: "text", locator: "L1", quote: "Original evidence. ".repeat(42) }];
    source.blocks = [{ kind: "quote", id: "q", citationId: "p1", attribution: "Pilot", verbatim: "Original evidence.", isExcerpt: true }];
    const original = document([source]);
    const restored = reload(new LoroSyncAdapter(original, 1n)).getDocument();
    expect(restored.sheets[0].pitchDeck!.slides[0]).toEqual(source);
    expect(importFromXMind(exportToXMind(restored)).sheets[0].pitchDeck!.slides[0]).toEqual(source);
  });
  it("persists every duplicate page from construction and replaceDocument, including actual backup formats", () => {
    const expected = document();
    const adapter = new LoroSyncAdapter(expected, 1n);
    expect(new Set(order(adapter)).size).toBe(2);
    expect(reload(adapter).getDocument().sheets[0].pitchDeck).toEqual(expected.sheets[0].pitchDeck);
    // The pre-existing reader deduplicates storage keys, never payload slideId.
    const entities = adapter.getLoroDoc().getMap("sheetEntities");
    const readByOldOrder = [...new Set(order(adapter))].map((key) => JSON.parse(String(entities.get(`sheet:pitchSlide:${encodeURIComponent(key)}`))));
    expect(readByOldOrder).toEqual(expected.sheets[0].pitchDeck!.slides);
    expect(importFromXMind(exportToXMind(reload(adapter).getDocument())).sheets[0].pitchDeck).toEqual(expected.sheets[0].pitchDeck);
    const jsonBackup = JSON.parse(JSON.stringify(reload(adapter).getDocument())) as MindmapDocument;
    expect(deck(reload(new LoroSyncAdapter(jsonBackup, 4n)))).toEqual(expected.sheets[0].pitchDeck);
    adapter.replaceDocument(document([slide("Replacement first"), slide("Replacement second")]));
    expect(reload(adapter).getDocument().sheets[0].pitchDeck!.slides.map((page) => page.headline))
      .toEqual(["Replacement first", "Replacement second"]);
  });

  it("edits the second duplicate and retains instance keys through undo, redo and reload", () => {
    const adapter = new LoroSyncAdapter(document(), 1n);
    const originalKeys = order(adapter);
    update(adapter, 1, "Second edited");
    expect(order(adapter)).toEqual(originalKeys);
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["First", "Second edited"]);
    adapter.undo();
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["First", "Second"]);
    adapter.redo();
    expect(order(adapter)).toEqual(originalKeys);
    update(adapter, 0, "First edited");
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["First edited", "Second edited"]);
  });

  it.each(["replaceDocument", "reconcileDraft"] as const)("persists in-place page edits through %s", (method) => {
    const adapter = new LoroSyncAdapter(document(), 1n);
    const keys = order(adapter);
    const draft = adapter.getDocument();
    draft.sheets[0].pitchDeck!.slides[1].headline = "Second edited in place";
    draft.sheets[0].pitchDeck!.slides[1].speakerNotes.talkingPoints.push("Additional notes");
    const expected = structuredClone(draft.sheets[0].pitchDeck!);
    adapter[method](draft);
    expect(order(adapter)).toEqual(keys);
    expect(deck(reload(adapter))).toEqual(expected);
  });

  it.each([false, true])("keeps independent edits when another peer reorders (swap peers=%s)", (swap) => {
    const { a, b, merge } = peers();
    const keys = order(a);
    reorder(swap ? b : a, [1, 0]);
    update(swap ? a : b, 0, "First edited remotely");
    merge();
    expect(deck(a).slides.map((page) => page.headline)).toEqual(["Second", "First edited remotely"]);
    expect(deck(a).slides.map((page) => page.slideId)).toEqual(["duplicate", "duplicate"]);
    expect(order(a)).toEqual([keys[1], keys[0]]);
  });

  it("merges independent edits to two duplicate pages without baseline overwrites", () => {
    const { a, b, merge } = peers();
    update(a, 0, "First independent edit");
    update(b, 1, "Second independent edit");
    merge();
    expect(deck(a).slides.map((page) => page.headline)).toEqual(["First independent edit", "Second independent edit"]);
  });

  it("retains two concurrent new pages with the same raw ID", () => {
    const { a, b, merge } = peers();
    for (const [adapter, headline] of [[a, "Added A"], [b, "Added B"]] as const) {
      const current = deck(adapter);
      expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", expectedDeck: current,
        pitchDeck: { ...current, slides: [...current.slides, slide(headline)] }, sourceSlideIndices: [0, 1, null] })).toBeUndefined();
    }
    merge();
    expect(deck(a).slides.map((page) => page.headline).sort()).toEqual(["Added A", "Added B", "First", "Second"]);
    // Concurrent additions absent from the winning order are appended by the
    // existing reader. A subsequent edit must bind that appended instance too.
    const addedIndex = deck(a).slides.findIndex((page) => page.headline === "Added A");
    update(a, addedIndex, "Added A edited after merge");
    expect(new Set(order(a)).size).toBe(4);
    expect(deck(reload(a)).slides[addedIndex].headline).toBe("Added A edited after merge");
  });

  it("deletes one instance and allocates a different key when a same-ID page is added", () => {
    const adapter = new LoroSyncAdapter(document(), 1n);
    const keys = order(adapter);
    reorder(adapter, [1]);
    const current = deck(adapter);
    expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", expectedDeck: current,
      pitchDeck: { ...current, slides: [...current.slides, slide("New page")] }, sourceSlideIndices: [0, null] })).toBeUndefined();
    expect(order(adapter)[0]).toBe(keys[1]);
    expect(keys).not.toContain(order(adapter)[1]);
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["Second", "New page"]);
  });

  it("matches an unambiguous cloned reorder but treats ambiguous changed duplicates as replacement instances", () => {
    const adapter = new LoroSyncAdapter(document(), 1n);
    const keys = order(adapter);
    const reordered = structuredClone(deck(adapter));
    reordered.slides.reverse();
    expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: reordered })).toBeUndefined();
    expect(order(adapter)).toEqual([keys[1], keys[0]]);
    const replacement = structuredClone(deck(adapter));
    replacement.slides.forEach((page, index) => { page.headline = `Replacement ${index}`; });
    expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: replacement })).toBeUndefined();
    expect(order(adapter).some((key) => keys.includes(key))).toBe(false);
    expect(deck(reload(adapter))).toEqual(replacement);
  });

  it.each([false, true])("reconciles an unchanged cloned reorder without erasing an independent peer edit (reordered fields=%s)", (reorderedFields) => {
    const { a, b, merge } = peers();
    const draft = structuredClone(a.getDocument());
    draft.sheets[0].pitchDeck!.slides.reverse();
    if (reorderedFields) {
      draft.sheets[0].pitchDeck!.slides = draft.sheets[0].pitchDeck!.slides
        .map((page) => Object.fromEntries(Object.entries(page).reverse()) as PitchSlideV2);
    }
    a.reconcileDraft(draft);
    update(b, 1, "Second independent edit");
    merge();
    expect(deck(a).slides.map((page) => page.headline)).toEqual(["Second independent edit", "First"]);
  });

  it("keeps bindings after batch reducers materialize their own page objects", () => {
    const adapter = new LoroSyncAdapter(document(), 1n);
    const keys = order(adapter);
    expect(adapter.applyCommand({ type: "batch", commands: [
      { type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "duplicate", slideIndex: 0, patch: { headline: "Batch first" } },
      { type: "sheet/updatePitchSlide", sheetId: "sheet", slideId: "duplicate", slideIndex: 1, patch: { headline: "Batch second" } },
    ] })).toBeUndefined();
    update(adapter, 1, "After batch");
    expect(order(adapter)).toEqual(keys);
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["Batch first", "After batch"]);
  });

  it("preserves existing raw-key per-slide storage and never collides with internal-looking raw IDs", () => {
    const initial = new LoroSyncAdapter(document([slide("First", "one"), slide("Second", "two")]), 1n);
    const entities = initial.getLoroDoc().getMap("sheetEntities");
    for (const key of [...entities.keys()]) if (key.startsWith("sheet:pitchSlide:")) entities.delete(key);
    for (const page of deck(initial).slides) entities.set(`sheet:pitchSlide:${page.slideId}`, JSON.stringify(page));
    initial.getLoroDoc().getMap("sheetMeta").set("sheet:pitchSlideOrder", JSON.stringify(["one", "two"]));
    initial.getLoroDoc().commit();
    const adapter = LoroSyncAdapter.fromSnapshot(initial.exportSnapshot(), 2n);
    const current = deck(adapter);
    const lookalike = `@pitch:2:${adapter.getVersion().get(2n) ?? 0}:0`;
    expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: {
      ...current, slides: [...current.slides, slide("Duplicate one", "one"), slide("Key-like ID", lookalike)],
    }, sourceSlideIndices: [0, 1, null, null] })).toBeUndefined();
    expect(order(adapter).slice(0, 2)).toEqual(["one", "two"]);
    expect(new Set(order(adapter)).size).toBe(4);
    expect(order(adapter)[2]).not.toBe(lookalike);
    expect(order(adapter)[3]).toBe(lookalike);
    expect(deck(reload(adapter)).slides.map((page) => page.slideId)).toEqual(["one", "two", "one", lookalike]);
  });

  it("keeps new unique pages compatible with the existing raw-key writer", () => {
    const adapter = new LoroSyncAdapter(document([slide("First", "one")]), 1n);
    expect(order(adapter)).toEqual(["one"]);
    const current = deck(adapter);
    expect(adapter.applyCommand({ type: "sheet/setPitchDeck", sheetId: "sheet", pitchDeck: {
      ...current, slides: [...current.slides, slide("New unique page", "two")],
    }, sourceSlideIndices: [0, null] })).toBeUndefined();
    expect(order(adapter)).toEqual(["one", "two"]);
    // This is the existing writer's per-slide update and raw-ID order format.
    const oldClient = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);
    const changed = { ...deck(oldClient).slides[1], headline: "Edited by existing client" };
    oldClient.getLoroDoc().getMap("sheetEntities").set("sheet:pitchSlide:two", JSON.stringify(changed));
    oldClient.getLoroDoc().getMap("sheetMeta").set("sheet:pitchSlideOrder", JSON.stringify(["one", "two"]));
    oldClient.getLoroDoc().commit();
    expect(adapter.importUpdates(oldClient.exportUpdates(adapter.getVersion()))).toBe(true);
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["First", "Edited by existing client"]);
    expect(order(adapter)).toEqual(["one", "two"]);
  });

  it.each(["sheetsMeta", "pitchDeck"] as const)("keeps duplicate pages in the legacy %s format through edits and reload", (format) => {
    const initial = new LoroSyncAdapter(document(), 1n);
    const loro = initial.getLoroDoc();
    if (format === "sheetsMeta") {
      const sheet = initial.getDocument().sheets[0];
      const { rootTopic, ...metadata } = sheet;
      loro.getMap("meta").set("sheetsMeta", JSON.stringify([{ ...metadata, rootTopicId: rootTopic.id }]));
    } else {
      loro.getMap("sheetMeta").delete("sheet:pitchDeckMeta");
      loro.getMap("sheetMeta").delete("sheet:pitchSlideOrder");
      for (const key of [...loro.getMap("sheetEntities").keys()]) {
        if (key.startsWith("sheet:pitchSlide:")) loro.getMap("sheetEntities").delete(key);
      }
      loro.getMap("sheetMeta").set("sheet:pitchDeck", JSON.stringify(deck(initial)));
    }
    loro.commit();
    const adapter = LoroSyncAdapter.fromSnapshot(initial.exportSnapshot(), 2n);
    expect(deck(adapter).slides).toHaveLength(2);
    update(adapter, 1, "Edited legacy second");
    reorder(adapter, [1, 0]);
    expect(deck(reload(adapter)).slides.map((page) => page.headline)).toEqual(["Edited legacy second", "First"]);
    if (format === "pitchDeck") expect(adapter.getLoroDoc().getMap("sheetMeta").get("sheet:pitchDeckMeta")).toBeUndefined();
  });
});
