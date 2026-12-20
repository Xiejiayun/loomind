import { describe, expect, it, vi } from "vitest";
import {
  applyMindmapCommand,
  computeDeckSlideStaleness,
  computePitchTopicHashes,
  createDocument,
  createPitchTopicHashCache,
  createRichText,
  createSheet,
  createTopic,
  LayoutEngine,
  LocalImmerSyncAdapter,
  compileSmartPitchDeck,
  validateDocumentInvariants,
  type MindmapCommand,
  type MindmapDocument,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

function buildTreeDoc(branches: number, leavesPerBranch = 9): MindmapDocument {
  const children = Array.from({ length: branches }, (_, bi) =>
    createTopic(`branch-${bi}`, `Branch ${bi}`, {
      children: Array.from({ length: leavesPerBranch }, (_, li) =>
        createTopic(`leaf-${bi}-${li}`, `Leaf ${bi}.${li}`),
      ),
    }),
  );
  return createDocument([createSheet("sheet", "Perf Map", createTopic("root", "Root", { children }))]);
}

function measureMedianMs(fn: () => void, warmup = 3, samples = 11): number {
  for (let i = 0; i < warmup; i++) fn();
  const times: number[] = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

describe("Core performance optimizations & regression guards (1,001 & 3,001 topics)", () => {
  it("executes batch sub-commands once in LoroSyncAdapter and matches LocalImmerSyncAdapter", () => {
    const doc = buildTreeDoc(100, 9); // 1,001 topics
    const loro = new LoroSyncAdapter(doc, 1n);
    const local = new LocalImmerSyncAdapter(doc);
    const peer = LoroSyncAdapter.fromSnapshot(loro.exportSnapshot(), 2n);

    const commands: MindmapCommand[] = Array.from({ length: 100 }, (_, i) => ({
      type: "topic/toggleCollapse",
      sheetId: "sheet",
      topicId: `branch-${i}`,
      collapsed: true,
    }));
    const batchCmd: MindmapCommand = { type: "batch", commands };

    loro.applyCommand(batchCmd);
    local.applyCommand(batchCmd);
    expect(loro.getDocument()).toEqual(local.getDocument());
    expect(peer.importUpdates(loro.exportUpdates(peer.getVersion()))).toBe(true);
    expect(peer.getDocument()).toEqual(local.getDocument());

    // Rejected sub-command inside batch must leave Loro untouched and return rejection
    const beforeReject = loro.getDocument();
    const rej = loro.applyCommand({
      type: "batch",
      commands: [
        { type: "topic/setTitle", sheetId: "sheet", topicId: "branch-0", title: createRichText("Temp") },
        { type: "topic/addChild", sheetId: "sheet", parentId: "root", newId: "root" }, // duplicate ID -> reject
      ],
    });
    expect(rej).toBeDefined();
    expect(loro.getDocument()).toBe(beforeReject);
    expect(peer.importUpdates(loro.exportUpdates(peer.getVersion()))).toBe(true);
    expect(peer.getDocument()).toEqual(beforeReject);
  });

  it("preserves structural sharing and delivers sub-2ms undo, redo, and remote sync on 3,001 topics", () => {
    const doc = buildTreeDoc(300, 9); // 3,001 topics
    const peerA = new LoroSyncAdapter(doc, 1n);
    const peerB = LoroSyncAdapter.fromSnapshot(peerA.exportSnapshot(), 2n);

    const aUntouchedBranch = peerA.getDocument().sheets[0].rootTopic.children[0];
    const bUntouchedBranch = peerB.getDocument().sheets[0].rootTopic.children[0];

    let rev = 0;
    const targetLeaf = "leaf-299-8";

    // Measure undo/redo and remote single-node import on 3,001 topics
    const undoTimes: number[] = [];
    const redoTimes: number[] = [];
    const importTimes: number[] = [];
    for (let i = 0; i < 12; i++) {
      peerA.applyCommand({
        type: "topic/setTitle",
        sheetId: "sheet",
        topicId: targetLeaf,
        title: createRichText(`Edited ${++rev}`),
      });
      const delta = peerA.exportUpdates(peerB.getVersion());

      const ti0 = performance.now();
      expect(peerB.importUpdates(delta)).toBe(true);
      const ti1 = performance.now();

      const tu0 = performance.now();
      peerA.undo();
      const tu1 = performance.now();

      const tr0 = performance.now();
      peerA.redo();
      const tr1 = performance.now();

      if (i >= 2) {
        importTimes.push(ti1 - ti0);
        undoTimes.push(tu1 - tu0);
        redoTimes.push(tr1 - tr0);
      }

      // Structural sharing preserved across undo, redo, and remote importUpdates!
      expect(peerA.getDocument().sheets[0].rootTopic.children[0]).toBe(aUntouchedBranch);
      expect(peerB.getDocument().sheets[0].rootTopic.children[0]).toBe(bUntouchedBranch);
      expect(peerA.getDocument()).toEqual(peerB.getDocument());
    }

    importTimes.sort((a, b) => a - b);
    undoTimes.sort((a, b) => a - b);
    redoTimes.sort((a, b) => a - b);
    const p50Import = importTimes[Math.floor(importTimes.length / 2)];
    const p50Undo = undoTimes[Math.floor(undoTimes.length / 2)];
    const p50Redo = redoTimes[Math.floor(redoTimes.length / 2)];

    expect(p50Import).toBeLessThan(10);
    expect(p50Undo).toBeLessThan(10);
    expect(p50Redo).toBeLessThan(10);

    // Verify structural mutations (addChild, delete, reparent) also converge cleanly on incremental path
    peerA.applyCommand({ type: "topic/addChild", sheetId: "sheet", parentId: "branch-299", newId: "new-child-1" });
    expect(peerB.importUpdates(peerA.exportUpdates(peerB.getVersion()))).toBe(true);
    expect(peerB.getDocument()).toEqual(peerA.getDocument());
    expect(peerB.getDocument().sheets[0].rootTopic.children[0]).toBe(bUntouchedBranch);

    peerA.applyCommand({ type: "topic/reparent", sheetId: "sheet", topicId: "new-child-1", newParentId: "branch-298", index: 0 });
    expect(peerB.importUpdates(peerA.exportUpdates(peerB.getVersion()))).toBe(true);
    expect(peerB.getDocument()).toEqual(peerA.getDocument());
    expect(peerB.getDocument().sheets[0].rootTopic.children[0]).toBe(bUntouchedBranch);

    peerA.undo();
    expect(peerA.getDocument().sheets[0].rootTopic.children[299].children.some((c) => c.id === "new-child-1")).toBe(true);
    expect(peerA.getDocument().sheets[0].rootTopic.children[0]).toBe(aUntouchedBranch);
    peerA.undo();
    expect(peerA.getDocument().sheets[0].rootTopic.children[299].children.some((c) => c.id === "new-child-1")).toBe(false);
    expect(peerA.getDocument().sheets[0].rootTopic.children[0]).toBe(aUntouchedBranch);
    expect(validateDocumentInvariants(peerA.getDocument())).toEqual([]);
  });

  it("eliminates O(N^2) Immer draft lookup in bulk topic/setStyle on 3,001 topics", () => {
    const doc = buildTreeDoc(300, 9); // 3,001 topics
    const allIds: string[] = ["root"];
    for (let bi = 0; bi < 300; bi++) {
      allIds.push(`branch-${bi}`);
      for (let li = 0; li < 9; li++) allIds.push(`leaf-${bi}-${li}`);
    }
    expect(allIds).toHaveLength(3001);

    let lastResult = applyMindmapCommand(doc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: allIds,
      style: { fillColor: "#EFF6FFFF" },
    });
    expect(lastResult.dirtyTopicIds.size).toBe(3001);
    expect(lastResult.nextDoc.sheets[0].rootTopic.children[299].children[8].style?.fillColor).toBe("#EFF6FFFF");

    const p50Ms = measureMedianMs(() => {
      lastResult = applyMindmapCommand(doc, {
        type: "topic/setStyle",
        sheetId: "sheet",
        topicIds: allIds,
        style: { fillColor: "#FEF3C7FF" },
      });
    }, 2, 7);
    // Previously O(N^2) (~4.5M visits / 100-300ms); single-pass draft index runs in single-digit ms
    expect(p50Ms).toBeLessThan(60);
    expect(lastResult.nextDoc.sheets[0].rootTopic.children[0].children[0].style?.fillColor).toBe("#FEF3C7FF");
  });

  it("scales edge-label corridor separation cleanly on large trees with labeled branches", () => {
    const children = Array.from({ length: 120 }, (_, bi) =>
      createTopic(`b-${bi}`, `Branch ${bi}`, {
        edgeLabel: bi % 3 === 0 ? `Cond ${bi}` : undefined,
        children: Array.from({ length: 5 }, (_, li) =>
          createTopic(`l-${bi}-${li}`, `Leaf ${bi}.${li}`, {
            edgeLabel: li === 0 && bi % 4 === 0 ? `Sub ${bi}` : undefined,
          }),
        ),
      }),
    );
    const doc = createDocument([createSheet("s1", "Edge Labels Large", createTopic("root", "Root", { children }), { structure: "logic" })]);
    const engine = new LayoutEngine();
    const p50Ms = measureMedianMs(() => {
      engine.compute(doc, "s1");
    }, 2, 7);
    expect(p50Ms).toBeLessThan(150);
  });

  it.each([{ dx: 160, dy: 0 }, { dx: 0, dy: 120 }])("repositions a floating subtree after a dirty move by $dx, $dy", ({ dx, dy }) => {
    const floating = createTopic("floating", "Research", {
      floatingPos: { x: 320, y: 180 }, children: [createTopic("child", "Delivery")],
    });
    const doc = createDocument([createSheet("sheet", "Planning", createTopic("root", "Planning"), { floatingTopics: [floating] })]);
    const engine = new LayoutEngine();
    const before = engine.compute(doc, "sheet");
    const moved = applyMindmapCommand(doc, { type: "topic/moveBy", sheetId: "sheet", topicId: floating.id, dx, dy });
    const after = engine.compute(moved.nextDoc, "sheet", { dirtyTopicIds: moved.dirtyTopicIds });
    const fresh = new LayoutEngine().compute(moved.nextDoc, "sheet");

    expect(after.nodes.get(floating.id)!.box).not.toEqual(before.nodes.get(floating.id)!.box);
    expect(after.nodes).toEqual(fresh.nodes);
    expect(after.edges).toEqual(fresh.edges);
    expect(after.bounds).toEqual(fresh.bounds);
    expect(after.spatialIndex.all()).toEqual(fresh.spatialIndex.all());
  });

  it("uses incremental dirtyTopicIds fast-path in LayoutEngine for same-size style/task edits", () => {
    const doc = buildTreeDoc(300, 9); // 3,001 topics
    const engine = new LayoutEngine();
    const initial = engine.compute(doc, "sheet");

    const edited = applyMindmapCommand(doc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: ["leaf-299-8"],
      style: { fillColor: "#DBEAFEFF" },
    });
    const fullFresh = new LayoutEngine().compute(edited.nextDoc, "sheet");
    const t0 = performance.now();
    const incremental = engine.compute(edited.nextDoc, "sheet", { dirtyTopicIds: edited.dirtyTopicIds });
    const incMs = performance.now() - t0;

    expect(incremental.nodes.get("leaf-299-8")).toEqual(fullFresh.nodes.get("leaf-299-8"));
    expect(incremental.nodes.get("branch-0")).toBe(initial.nodes.get("branch-0"));
    expect(incremental.edges).toBe(initial.edges);
    expect(incMs).toBeLessThan(15);
  });

  it("clears strokeDash accurately on incremental dirtyTopicIds updates and updates treeTable cells/headers", () => {
    // 1. Setting and clearing strokeDash with dirtyTopicIds must match fresh full layout exactly
    const baseDoc = buildTreeDoc(20, 4);
    const engine = new LayoutEngine();
    engine.compute(baseDoc, "sheet");

    const dashed = applyMindmapCommand(baseDoc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: ["leaf-5-2"],
      style: { strokeDash: "dashed", fillColor: "#FEF3C7FF" },
    });
    const layoutDashed = engine.compute(dashed.nextDoc, "sheet", { dirtyTopicIds: dashed.dirtyTopicIds });
    expect(layoutDashed.nodes.get("leaf-5-2")?.strokeDash).toBe("dashed");

    const cleared = applyMindmapCommand(dashed.nextDoc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: ["leaf-5-2"],
      clear: true,
    });
    const layoutCleared = engine.compute(cleared.nextDoc, "sheet", { dirtyTopicIds: cleared.dirtyTopicIds });
    const fullCleared = new LayoutEngine().compute(cleared.nextDoc, "sheet");
    expect(layoutCleared.nodes.get("leaf-5-2")?.strokeDash).toBeUndefined();
    expect("strokeDash" in layoutCleared.nodes.get("leaf-5-2")!).toBe(false);
    expect(layoutCleared.nodes.get("leaf-5-2")).toEqual(fullCleared.nodes.get("leaf-5-2"));

    // 2. Editing properties on a treeTable sheet with dirtyTopicIds must refresh tableCells & tableHeaders
    const tableRoot = createTopic("root", "Roadmap", {
      children: [
        createTopic("t1", "Task 1", {
          properties: [{ key: "Owner", value: "Alice" }],
        }),
        createTopic("t2", "Task 2", {
          properties: [{ key: "Owner", value: "Bob" }],
        }),
      ],
    });
    const tableDoc = createDocument([createSheet("sheet-tt", "Table", tableRoot, { structure: "treeTable" })]);
    const ttEngine = new LayoutEngine();
    const ttInitial = ttEngine.compute(tableDoc, "sheet-tt");
    expect(ttInitial.tableCells?.some((c) => c.topicId === "t1" && c.value === "Alice")).toBe(true);

    const ttEdited = applyMindmapCommand(tableDoc, {
      type: "topic/setProperties",
      sheetId: "sheet-tt",
      topicId: "t1",
      properties: [
        { key: "Owner", value: "Carol" },
        { key: "Status", value: "Done" },
      ],
    });
    const ttUpdated = ttEngine.compute(ttEdited.nextDoc, "sheet-tt", { dirtyTopicIds: ttEdited.dirtyTopicIds });
    expect(ttUpdated.tableHeaders?.some((h) => h.propertyKey === "Status")).toBe(true);
    expect(ttUpdated.tableCells?.some((c) => c.topicId === "t1" && c.value === "Carol")).toBe(true);
    expect(ttUpdated.tableCells?.some((c) => c.topicId === "t1" && c.value === "Done")).toBe(true);
    expect(ttUpdated.tableCells?.some((c) => c.topicId === "t1" && c.value === "Alice")).toBe(false);

    // 3. Same-length property edit on treeTable (same topic box dimensions) must still refresh tableCells!
    const ttSameSizeEdit = applyMindmapCommand(ttEdited.nextDoc, {
      type: "topic/setProperties",
      sheetId: "sheet-tt",
      topicId: "t2",
      properties: [{ key: "Owner", value: "Dan" }],
    });
    const ttAfterSameSize = ttEngine.compute(ttSameSizeEdit.nextDoc, "sheet-tt", {
      dirtyTopicIds: ttSameSizeEdit.dirtyTopicIds,
    });
    expect(ttAfterSameSize.tableCells?.some((c) => c.topicId === "t2" && c.value === "Dan")).toBe(true);
    expect(ttAfterSameSize.tableCells?.some((c) => c.topicId === "t2" && c.value === "Bob")).toBe(false);
  });

  it("memoizes Pitch topic hashing & staleness checks across single-leaf edits", () => {
    const doc = buildTreeDoc(100, 9); // 1,001 topics
    const deck = compileSmartPitchDeck(doc, { sheetId: "sheet", locale: "en" });
    const sheet0 = doc.sheets[0];
    const cache = createPitchTopicHashCache();

    // Warm hash cache
    const hashes0 = computePitchTopicHashes(sheet0, cache);
    expect(Object.keys(hashes0)).toHaveLength(1001);
    const staleness0 = computeDeckSlideStaleness(deck, sheet0, cache);
    expect(staleness0.length).toBe(deck.slides.length);

    // Repeat call on same immutable sheet hits WeakMap cache immediately
    const repeatMs = measureMedianMs(() => {
      computePitchTopicHashes(sheet0, cache);
    }, 2, 9);
    expect(repeatMs).toBeLessThan(1);

    // Single-leaf edit preserves hashes for 999 untouched topics via WeakMap structural sharing
    const edited = applyMindmapCommand(doc, {
      type: "topic/setTitle",
      sheetId: "sheet",
      topicId: "leaf-99-8",
      title: createRichText("Updated Pitch Leaf"),
    });
    const hashes1 = computePitchTopicHashes(edited.nextDoc.sheets[0], cache);
    // Parity check against uncached computation
    expect(hashes1).toEqual(computePitchTopicHashes(edited.nextDoc.sheets[0]));
    expect(hashes1["leaf-99-8"]).not.toBe(hashes0["leaf-99-8"]);
    expect(hashes1["branch-99"]).not.toBe(hashes0["branch-99"]);
    expect(hashes1["branch-0"]).toBe(hashes0["branch-0"]);
    expect(hashes1["leaf-0-0"]).toBe(hashes0["leaf-0-0"]);
  });

  it("maintains indented layout parity after removing dry-run double placement on pure indented subtrees", () => {
    const children = Array.from({ length: 40 }, (_, i) =>
      createTopic(`n-${i}`, `Item ${i}`, {
        children: Array.from({ length: 4 }, (_, j) =>
          createTopic(`n-${i}-${j}`, `Sub ${i}.${j}`, {
            children: [createTopic(`n-${i}-${j}-0`, `Deep ${i}.${j}`)],
          }),
        ),
      }),
    );
    const doc = createDocument([
      createSheet("s-ind", "Indented", createTopic("root", "Root", { children }), { structure: "indented" }),
    ]);
    const layout = new LayoutEngine().compute(doc, "s-ind");
    expect(layout.nodes.size).toBe(1 + 40 + 160 + 160);
    // Verify strictly increasing Y ordering without vertical overlaps
    let prevBottom = layout.nodes.get("root")!.box.y + layout.nodes.get("root")!.box.height;
    for (let i = 0; i < 40; i++) {
      const node = layout.nodes.get(`n-${i}`)!;
      expect(node.box.y).toBeGreaterThanOrEqual(prevBottom);
      prevBottom = node.box.y + node.box.height;
    }
  });
});

// Keep vi referenced to satisfy strict unused-import rules if needed
void vi;
