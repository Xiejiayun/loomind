import { describe, expect, it } from "vitest";
import {
  applyMindmapCommand, createDocument, createRichText, createSheet, createTopic, importLoomindBackup,
  LocalImmerSyncAdapter, MindmapDocumentSchema, safeParseMindmapDocument, SheetSourceTaskSchema,
  type MindmapCommand, type SheetSourceTask,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

const marker: SheetSourceTask = { version: 1, taskId: "task-1", selectionHash: "a".repeat(64), mode: "sources_only" };
const fixture = () => createDocument([createSheet("sheet", "Research", createTopic("root", "No citations yet"))]);
const command = (sourceTask: SheetSourceTask | null): MindmapCommand => ({ type: "sheet/setSourceTask", sheetId: "sheet", sourceTask });

describe("persistent source task restore marker", () => {
  it("round-trips an uncited task through full/fast validation and backup without source text or credentials", () => {
    const doc = fixture();
    doc.sheets[0].sourceTask = marker;
    expect(safeParseMindmapDocument(doc)).toEqual({ success: true, data: MindmapDocumentSchema.parse(doc) });
    const reopened = importLoomindBackup(JSON.stringify(doc));
    expect(reopened.sheets[0].sourceTask).toEqual(marker);
    expect(Object.keys(reopened.sheets[0].sourceTask!)).toEqual(["version", "taskId", "selectionHash", "mode"]);
    expect(reopened.sheets[0].rootTopic.provenance).toBeUndefined();
    expect(safeParseMindmapDocument(fixture()).success).toBe(true);
  });

  it("sets and explicitly clears the marker with undo, while generated root replacement preserves it", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    expect(adapter.applyCommand(command(marker))).toBeUndefined();
    adapter.applyCommand({ type: "doc/replaceSheetRoot", sheetId: "sheet", rootTopic: createTopic("root", "Generated map without citations", { children: [createTopic("branch", "A tentative idea")] }) });
    adapter.applyCommand({ type: "sheet/setIntent", sheetId: "sheet", intent: { goal: "Evaluate the material" } });
    expect(adapter.getDocument().sheets[0].sourceTask).toEqual(marker);
    adapter.applyCommand(command(null));
    expect(adapter.getDocument().sheets[0].sourceTask).toBeUndefined();
    adapter.undo();
    expect(adapter.getDocument().sheets[0].sourceTask).toEqual(marker);
  });

  it.each(["modern", "legacy"] as const)("persists marker commands, removal and undo in real %s Loro snapshots and deltas", (format) => {
    const initial = new LoroSyncAdapter(fixture(), 1n);
    if (format === "legacy") {
      const { rootTopic, ...metadata } = initial.getDocument().sheets[0];
      initial.getLoroDoc().getMap("meta").set("sheetsMeta", JSON.stringify([{ ...metadata, rootTopicId: rootTopic.id }]));
      initial.getLoroDoc().commit();
    }
    const source = LoroSyncAdapter.fromSnapshot(initial.exportSnapshot(), 2n);
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot(), 3n);
    const sync = () => {
      peer.importUpdates(source.exportUpdates(peer.getVersion()));
      expect(peer.getDocument().sheets[0].sourceTask).toEqual(source.getDocument().sheets[0].sourceTask);
      expect(LoroSyncAdapter.fromSnapshot(source.exportSnapshot()).getDocument().sheets[0].sourceTask).toEqual(source.getDocument().sheets[0].sourceTask);
    };
    source.applyCommand(command(marker)); sync();
    expect(peer.getDocument().sheets[0].sourceTask).toEqual(marker);
    source.undo(); sync();
    expect(peer.getDocument().sheets[0].sourceTask).toBeUndefined();
    source.redo(); sync();
    source.applyCommand({ type: "doc/replaceSheetRoot", sheetId: "sheet", rootTopic: createTopic("root", "New generated result") }); sync();
    expect(peer.getDocument().sheets[0].sourceTask).toEqual(marker);
    source.applyCommand(command(null)); sync();
    expect(peer.getDocument().sheets[0].sourceTask).toBeUndefined();
    source.undo(); sync();
    expect(peer.getDocument().sheets[0].sourceTask).toEqual(marker);
  });

  it("merges a source task update with a peer's ordinary title edit", () => {
    const first = new LoroSyncAdapter(fixture(), 11n);
    const second = LoroSyncAdapter.fromSnapshot(first.exportSnapshot(), 12n);
    first.applyCommand(command(marker));
    second.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "root", title: createRichText("A concurrent edit") });
    first.importUpdates(second.exportUpdates(first.getVersion()));
    second.importUpdates(first.exportUpdates(second.getVersion()));
    expect(first.getDocument()).toEqual(second.getDocument());
    expect(first.getDocument().sheets[0].sourceTask).toEqual(marker);
    expect(first.getDocument().sheets[0].rootTopic.title).toEqual(createRichText("A concurrent edit"));
  });

  it.each([
    { ...marker, taskId: "x".repeat(65) }, { ...marker, taskId: "has space" },
    { ...marker, selectionHash: "short" }, { ...marker, version: 2 }, { ...marker, mode: "web" },
    { ...marker, continuationToken: "private-token" }, { ...marker, mapId: "private-map" }, { ...marker, quote: "private original text" },
  ])("rejects malformed or sensitive extra marker fields at both readers and the command boundary", (malformed) => {
    const doc = fixture();
    doc.sheets[0].sourceTask = malformed as SheetSourceTask;
    expect(SheetSourceTaskSchema.safeParse(malformed).success).toBe(false);
    expect(MindmapDocumentSchema.safeParse(doc).success).toBe(false);
    expect(safeParseMindmapDocument(doc).success).toBe(false);
    const clean = fixture();
    const result = applyMindmapCommand(clean, command(malformed as SheetSourceTask));
    expect(result.rejected?.code).toBe("INVALID_COMMAND");
    expect(result.nextDoc).toBe(clean);
  });

  it("rejects missing destination sheets and malformed remote encodings instead of clearing the marker", () => {
    expect(applyMindmapCommand(fixture(), { ...command(marker), sheetId: "missing" } as MindmapCommand).rejected?.code).toBe("INVALID_COMMAND");
    const source = new LoroSyncAdapter(fixture());
    source.getLoroDoc().getMap("sheetMeta").set("sheet:sourceTask", 7);
    source.getLoroDoc().commit();
    expect(() => LoroSyncAdapter.fromSnapshot(source.exportSnapshot())).toThrow(/restore marker/);
  });
});
