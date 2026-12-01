import { describe, expect, it } from "vitest";
import { computeSheetLayout, createDocument, createSheet, createTopic, exportToXMind, importFromXMind, LocalImmerSyncAdapter, type MindmapSheet } from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

function fixture(branchOrder?: MindmapSheet["branchOrder"]) {
  const children = [1, 2, 3, 4, 5, 6].map(number => createTopic(`b${number}`, `Topic ${number}`, {
    direction: "right", ...(number === 1 && { manualOffset: { dx: -350, dy: 800 } }),
    children: [createTopic(`leaf${number}`, `Note ${number}`, { manualOffset: { dx: 4, dy: 2 } })],
  }));
  return createDocument([createSheet("sheet", "Map", createTopic("root", "Central Topic", { children }), {
    branchOrder,
    summaries: [{ id: "summary", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly", topic: createTopic("sum", "First pair") }],
    boundaries: [{ id: "box", target: { kind: "range", parentId: "root", startIndex: 2, endIndex: 3 }, shape: "rounded" }],
    relationships: [{ id: "link", fromId: "leaf1", toId: "b6" }],
  })]);
}

const arrange = { type: "sheet/arrangeRootBranches", sheetId: "sheet", targetTopicId: "root",
  left: ["b2", "b1", "b5"], right: ["b4", "b3", "b6"] } as const;

describe("arranging first-level branches in visual order", () => {
  it.each([undefined, "clockwise"] as const)("keeps both sides, range membership and undo in sync (%s)", branchOrder => {
    const source = new LoroSyncAdapter(fixture(branchOrder));
    const before = source.getDocument();
    const local = new LocalImmerSyncAdapter(before);
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot());
    for (const adapter of [local, source]) {
      expect(adapter.applyCommand(arrange)).toBeUndefined();
      const after = adapter.getDocument();
      const sheet = after.sheets[0];
      const nodes = computeSheetLayout(after).nodes;
      for (const side of ["left", "right"] as const) {
        const branches = sheet.rootTopic.children.filter(child => nodes.get(child.id)?.side === side);
        expect(branches.sort((first, second) => nodes.get(first.id)!.box.y - nodes.get(second.id)!.box.y).map(child => child.id)).toEqual(arrange[side]);
        for (const child of branches) {
          const { manualOffset: _manualOffset, ...contents } = before.sheets[0].rootTopic.children.find(old => old.id === child.id)!;
          expect(child).toEqual({ ...contents, direction: side });
        }
      }
      const members = (range: { startIndex: number; endIndex: number }) => sheet.rootTopic.children.slice(range.startIndex, range.endIndex + 1).map(child => child.id).sort();
      expect(members(sheet.summaries[0])).toEqual(["b1", "b2"]);
      const target = sheet.boundaries[0].target;
      expect(target.kind === "range" && members(target)).toEqual(["b3", "b4"]);
      expect(sheet.relationships).toEqual(before.sheets[0].relationships);
      expect(adapter.applyCommand(arrange)).toBeUndefined();
      expect(adapter.getDocument()).toBe(after);
      adapter.undo();
      expect(adapter.getDocument()).toEqual(before);
      adapter.redo();
      expect(adapter.getDocument()).toEqual(after);
    }
    expect(source.getDocument()).toEqual(local.getDocument());
    peer.importUpdates(source.exportUpdates(peer.getVersion()));
    expect(peer.getDocument()).toEqual(local.getDocument());
    const reopened = importFromXMind(exportToXMind(source.getDocument())).sheets[0];
    expect(reopened.branchOrder).toBe(branchOrder);
    expect(reopened.rootTopic.children.map(({ id, direction }) => [id, direction])).toEqual(
      local.getDocument().sheets[0].rootTopic.children.map(({ id, direction }) => [id, direction]),
    );
  });

  it("rejects stale, incomplete, duplicate, foreign and range-breaking plans atomically", () => {
    const before = fixture("clockwise");
    const adapter = new LocalImmerSyncAdapter(before);
    for (const change of [
      { targetTopicId: "other-root" }, { left: ["b2", "b1"] }, { left: ["b2", "b1", "b6"] }, { left: ["b2", "b1", "leaf1"] },
    ]) {
      expect(adapter.applyCommand({ ...arrange, ...change })?.code).toBe("BRANCH_SET_MISMATCH");
    }
    for (const change of [{ right: ["b3", "b6", "b4"] }, { left: ["b1", "b5", "b2"] }]) {
      expect(adapter.applyCommand({ ...arrange, ...change })?.code).toBe("BRANCH_RANGE_BROKEN");
    }
    expect(adapter.getDocument()).toBe(before);
    expect(adapter.canUndo()).toBe(false);
    const oneSided = fixture();
    oneSided.sheets[0].direction = "leftRight";
    const other = new LocalImmerSyncAdapter(oneSided);
    expect(other.applyCommand(arrange)?.code).toBe("BRANCH_LAYOUT_UNSUPPORTED");
    expect(other.canUndo()).toBe(false);
    const staleRange = fixture();
    staleRange.sheets[0].summaries[0].endIndex = 99;
    expect(new LocalImmerSyncAdapter(staleRange).applyCommand(arrange)?.code).toBe("BRANCH_RANGE_BROKEN");
  });
});
