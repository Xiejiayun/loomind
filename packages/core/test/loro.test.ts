import { describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  getTemplate,
  LocalImmerSyncAdapter,
  richTextToPlainText,
  validateDocumentInvariants,
  type MindmapCommand,
} from "../src/index.js";
import { LoroSyncAdapter } from "../src/store/loro-adapter.js";

describe("LoroSyncAdapter (M4 CRDT collaborative sync)", () => {
  it.each(["detach", "floating parent", "attached parent"])("keeps one copy of a repositioned branch after moving to %s", (target) => {
    const leaf = createTopic("leaf", "Leaf");
    const branch = createTopic("branch", "Branch", { children: [leaf], manualOffset: { dx: -60, dy: 90 } });
    const parent = createTopic("parent", "Parent", { collapsed: true });
    const root = createTopic("root", "Root", { children: [branch, parent] });
    const sheet = createSheet("sheet", "Map", root, {
      floatingTopics: [createTopic("float", "Float", { floatingPos: { x: 100, y: 200 } })],
      relationships: [{ id: "link", fromId: leaf.id, toId: parent.id }],
    });
    const source = new LoroSyncAdapter(createDocument([sheet]));
    const expected = new LocalImmerSyncAdapter(source.getDocument());
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot());
    const sync = () => {
      expect(validateDocumentInvariants(source.getDocument())).toEqual([]);
      expect(source.getDocument()).toEqual(expected.getDocument());
      expect(peer.importUpdates(source.exportUpdates(peer.getVersion()))).toBe(true);
      expect(peer.getDocument()).toEqual(expected.getDocument());
    };
    const apply = (command: MindmapCommand) => {
      source.applyCommand(command);
      expected.applyCommand(command);
      sync();
    };
    const ids = { sheetId: sheet.id, topicId: branch.id };
    apply(target === "detach" ? { ...ids, type: "topic/detachToFloating", pos: { x: 270, y: 410 } }
      : { ...ids, type: "topic/reparent", newParentId: target === "floating parent" ? "float" : parent.id });
    source.undo(); expected.undo(); sync();
    source.redo(); expected.redo(); sync();
    apply({ ...ids, type: "topic/moveBy", dx: 30, dy: -10 });
    if (target === "detach") {
      expect(source.getDocument().sheets[0].floatingTopics.find((topic) => topic.id === branch.id)?.floatingPos).toEqual({ x: 300, y: 400 });
    }
    apply({ ...ids, type: "topic/reparent", newParentId: root.id, index: 0 });
    const restored = source.getDocument().sheets[0];
    expect(restored.rootTopic.children[0]).toMatchObject({ id: branch.id, children: [leaf] });
    expect(restored.rootTopic.children[0].manualOffset).toBeUndefined();
    expect(restored.relationships).toEqual(sheet.relationships);
    apply({ ...ids, type: "topic/moveBy", dx: 50, dy: -70 });
    expect(source.getDocument().sheets[0].rootTopic.children[0]).toMatchObject({ id: branch.id, manualOffset: { dx: 50, dy: -70 } });
    expect(LoroSyncAdapter.fromSnapshot(source.exportSnapshot()).getDocument()).toEqual(expected.getDocument());
  });

  it("replaces a generated tree without resurrecting removed topics in the canvas, peer or history", () => {
    const source = new LoroSyncAdapter(getTemplate("blank-organic").create());
    const before = source.getDocument();
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot());
    const expected = new LocalImmerSyncAdapter(before);
    const [first, second] = before.sheets[0].rootTopic.children;
    const command = { type: "doc/replaceSheetRoot", sheetId: before.activeSheetId,
      rootTopic: createTopic(before.sheets[0].rootTopic.id, "New map", { children: [second, createTopic("new-parent", "New parent", { children: [first.children[0]] })] }),
    } as const;
    expected.applyCommand(command);
    source.applyCommand(command);
    expect(source.getDocument()).toEqual(expected.getDocument());
    expect(validateDocumentInvariants(source.getDocument())).toEqual([]);
    peer.importUpdates(source.exportUpdates(peer.getVersion()));
    expect(peer.getDocument()).toEqual(source.getDocument());
    source.undo();
    expect(source.getDocument()).toEqual(before);
    source.redo();
    expect(source.getDocument()).toEqual(expected.getDocument());
  });

  it("commits a tree title to peers and history without replacing untouched branches", () => {
    const adapter = new LoroSyncAdapter(getTemplate("blank-organic").create(), 1n);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);
    const before = adapter.getDocument();
    const [target, sibling] = before.sheets[0].rootTopic.children;
    const title = createRichText("Updated\nleaf");
    const changed = vi.fn();
    adapter.subscribe(changed);

    adapter.applyCommand({ type: "topic/setTitle", sheetId: before.activeSheetId, topicId: target.id, title });
    const after = adapter.getDocument();
    const children = after.sheets[0].rootTopic.children;
    expect(children[0]).toEqual({ ...target, title });
    expect(children[1]).toBe(sibling);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(after, new Set([target.id]));

    peer.importUpdates(adapter.exportUpdates(peer.getVersion()));
    expect(peer.getDocument()).toEqual(after);
    adapter.undo();
    expect(adapter.getDocument()).toEqual(before);
    adapter.redo();
    expect(adapter.getDocument()).toEqual(after);
  });

  it("round-trips floating and summary titles stored outside the Loro tree", () => {
    const root = createTopic("root", "Root", {
      children: [createTopic("first", "First"), createTopic("last", "Last")],
    });
    const sheet = createSheet("sheet", "Map", root, {
      floatingTopics: [createTopic("floating", "Floating", { floatingPos: { x: 10, y: 20 } })],
      summaries: [{
        id: "span", parentId: root.id, startIndex: 0, endIndex: 1,
        brace: "curly", topic: createTopic("summary", "Summary"),
      }],
    });
    const adapter = new LoroSyncAdapter(createDocument([sheet]), 1n);
    const expected = new LocalImmerSyncAdapter(adapter.getDocument());
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);

    for (const topicId of ["floating", "summary", root.id]) {
      const command = {
        type: "topic/setTitle", sheetId: sheet.id, topicId, title: createRichText(`New ${topicId}`),
      } as const;
      expected.applyCommand(command);
      adapter.applyCommand(command);
      peer.importUpdates(adapter.exportUpdates(peer.getVersion()));
      expect(peer.getDocument()).toEqual(expected.getDocument());
      expect(adapter.getDocument()).toEqual(expected.getDocument());
    }
  });

  it("restores a reordered JSON draft without replacing retained topics or erasing an independent peer edit", () => {
    const source = new LoroSyncAdapter(getTemplate("blank-organic").create());
    const restored = LoroSyncAdapter.fromSnapshot(source.exportSnapshot());
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot());
    const draft = structuredClone(restored.getDocument());
    const root = draft.sheets[0].rootTopic;
    const [first, second, third] = root.children;
    first.children = first.children.slice(1);
    second.children.push(createTopic("extra", "Offline addition"));
    root.children = [third, first, second];
    restored.reconcileDraft(draft);
    expect(restored.getDocument()).toEqual(draft);
    peer.applyCommand({ type: "topic/setTitle", sheetId: draft.activeSheetId, topicId: first.id, title: createRichText("Remote rename") });
    expect(restored.importUpdates(peer.exportUpdates(source.getVersion()))).toBe(true);
    peer.importUpdates(restored.exportUpdates(peer.getVersion()));
    expect(peer.getDocument()).toEqual(restored.getDocument());
    const children = peer.getDocument().sheets[0].rootTopic.children;
    expect(children.map((child) => child.id)).toEqual([third.id, first.id, second.id]);
    expect(children[1].title).toEqual(createRichText("Remote rename"));
    expect(children[2].children.at(-1)?.id).toBe("extra");
    expect(validateDocumentInvariants(peer.getDocument())).toEqual([]);
  });

  it("distinguishes a missing dependency from a duplicate and notifies only for applied changes", () => {
    const source = new LoroSyncAdapter(getTemplate("blank-organic").create());
    const peer = LoroSyncAdapter.fromSnapshot(source.exportSnapshot());
    const changes = vi.fn();
    peer.subscribe(changes);
    source.applyCommand({ type: "topic/addChild", sheetId: "sheet-1", parentId: "root", newId: "parent" });
    const first = source.exportUpdates(peer.getVersion());
    const middle = source.getVersion();
    source.applyCommand({ type: "topic/addChild", sheetId: "sheet-1", parentId: "parent", newId: "child" });
    const second = source.exportUpdates(middle);
    expect(peer.importUpdates(second)).toBe(false);
    expect(changes).not.toHaveBeenCalled();
    expect(peer.importUpdates(first)).toBe(true);
    expect(peer.importUpdates(second)).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(peer.getDocument()).toEqual(source.getDocument());
  });

  it("does not add undo history for missing topics or identical serialized titles", () => {
    const adapter = new LoroSyncAdapter(getTemplate("blank-organic").create(), 1n);
    const { activeSheetId: sheetId, sheets } = adapter.getDocument();
    const root = sheets[0].rootTopic;
    for (const topicId of ["missing", root.id]) {
      adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId, title: structuredClone(root.title) });
    }
    expect(adapter.canUndo()).toBe(false);
  });

  it("synchronizes concurrent tree edits & reparents across two peers without cycles", () => {
    const initial = getTemplate("blank-organic").create();
    const peerA = new LoroSyncAdapter(initial, 1n);
    const peerB = LoroSyncAdapter.fromSnapshot(peerA.exportSnapshot(), 2n);

    const sheetId = initial.activeSheetId;

    // Concurrent edits: Peer A adds child under b1 and reparents b3 under b2
    peerA.applyCommand({
      type: "topic/addChild",
      sheetId,
      parentId: "b1",
      newId: "peer-a-node",
      title: createRichText("来自 Peer A"),
    });
    peerA.applyCommand({
      type: "topic/reparent",
      sheetId,
      topicId: "b3",
      newParentId: "b2",
    });

    // Concurrent edits: Peer B edits b2 title and reparents b2 under b3 (opposite move!)
    peerB.applyCommand({
      type: "topic/setTitle",
      sheetId,
      topicId: "b2",
      title: createRichText("目标拆解（Peer B 编辑）"),
    });
    peerB.applyCommand({
      type: "topic/reparent",
      sheetId,
      topicId: "b2",
      newParentId: "b3",
    });

    // Exchange CRDT updates in both directions
    const updateA = peerA.exportUpdates();
    const updateB = peerB.exportUpdates();
    peerA.importUpdates(updateB);
    peerB.importUpdates(updateA);

    const docA = peerA.getDocument();
    const docB = peerB.getDocument();

    // Both peers converge to an identical, cycle-free tree with all invariants valid
    expect(validateDocumentInvariants(docA)).toEqual([]);
    expect(validateDocumentInvariants(docB)).toEqual([]);
    expect(JSON.stringify(docA.sheets[0].rootTopic)).toBe(JSON.stringify(docB.sheets[0].rootTopic));
    expect(richTextToPlainText(docA.sheets[0].rootTopic.children[0].children.at(-1)!.title)).toBe("来自 Peer A");
  });

  it("supports local Undo/Redo and peer presence awareness", () => {
    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial, 10n);
    const sheetId = initial.activeSheetId;

    adapter.applyCommand({
      type: "topic/addChild",
      sheetId,
      parentId: "b1",
      newId: "u1",
      title: createRichText("临时节点"),
    });
    expect(adapter.canUndo()).toBe(true);
    adapter.undo();
    expect(
      adapter.getDocument().sheets[0].rootTopic.children[0].children.some((c) => c.id === "u1"),
    ).toBe(false);
    adapter.redo();
    expect(
      adapter.getDocument().sheets[0].rootTopic.children[0].children.some((c) => c.id === "u1"),
    ).toBe(true);

    adapter.setPeerPresence({
      peerId: "user-2",
      name: "Alice",
      color: "#3B82F6FF",
      selectedTopicIds: ["b1"],
      cursor: { x: 120, y: 80 },
      updatedAt: Date.now(),
    });
    expect(adapter.getPeerPresences()).toHaveLength(1);
    expect(adapter.getPeerPresences()[0].name).toBe("Alice");
  });

  it("preserves structural sharing and avoids reparsing untouched branches and assets across non-rename commands", () => {
    const initial = getTemplate("blank-organic").create();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle r="4"/></svg>');
    initial.assets["img-1"] = {
      resourceId: "img-1",
      width: 10,
      height: 10,
      mimeType: "image/svg+xml",
      sha256: "0".repeat(64),
      dataBase64: svg.toString("base64"),
    };
    initial.sheets[0].rootTopic.children[1].image = { resourceId: "img-1", width: 10, height: 10, pos: "top" };

    const adapter = new LoroSyncAdapter(initial, 1n);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);
    const expected = new LocalImmerSyncAdapter(adapter.getDocument());
    const sheetId = initial.activeSheetId;
    const before = adapter.getDocument();
    const untouchedSibling = before.sheets[0].rootTopic.children[1];
    const untouchedAsset = before.assets["img-1"];

    const commands: MindmapCommand[] = [
      { type: "topic/setNote", sheetId, topicId: "b1", text: "Detailed research note" },
      { type: "topic/toggleCollapse", sheetId, topicId: "b1" },
      { type: "topic/toggleTask", sheetId, topicId: "b1", status: "todo" },
      { type: "topic/setStyle", sheetId, topicIds: ["b1"], style: { fillColor: "#EFF6FFFF" } },
      { type: "topic/addChild", sheetId, parentId: "b1", newId: "child-inc", title: createRichText("Incremental child") },
      { type: "topic/addParent", sheetId, targetId: "child-inc", newId: "wrap-parent", title: createRichText("Wrapper") },
      { type: "topic/delete", sheetId, topicIds: ["wrap-parent"] },
    ];

    for (const cmd of commands) {
      adapter.applyCommand(cmd);
      expected.applyCommand(cmd);
      const after = adapter.getDocument();
      // Structural sharing preserved for untouched sibling and image asset reference!
      expect(after.sheets[0].rootTopic.children[1]).toBe(untouchedSibling);
      expect(after.assets["img-1"]).toBe(untouchedAsset);
      expect(after).toEqual(expected.getDocument());
      expect(peer.importUpdates(adapter.exportUpdates(peer.getVersion()))).toBe(true);
      expect(peer.getDocument()).toEqual(expected.getDocument());
      expect(LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument()).toEqual(expected.getDocument());
    }

    // Undo / redo still keep full parity and asset cache identity
    adapter.undo();
    expected.undo();
    expect(adapter.getDocument()).toEqual(expected.getDocument());
    expect(adapter.getDocument().assets["img-1"]).toBe(untouchedAsset);
    adapter.redo();
    expected.redo();
    expect(adapter.getDocument()).toEqual(expected.getDocument());

    // Sheet add and remove stay in sync with LoroTree
    const extraSheet = createSheet("sheet-extra", "Extra", createTopic("extra-root", "Extra Root"));
    adapter.applyCommand({ type: "sheet/add", sheet: extraSheet });
    expected.applyCommand({ type: "sheet/add", sheet: extraSheet });
    expect(adapter.getDocument()).toEqual(expected.getDocument());
    adapter.applyCommand({ type: "sheet/remove", sheetId: "sheet-extra" });
    expected.applyCommand({ type: "sheet/remove", sheetId: "sheet-extra" });
    expect(adapter.getDocument()).toEqual(expected.getDocument());
    expect(LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot()).getDocument()).toEqual(expected.getDocument());
  });

  it("merges concurrent field edits on the same topic without clobbering sibling fields", () => {
    const initial = getTemplate("blank-organic").create();
    const peerA = new LoroSyncAdapter(initial, 1n);
    const peerB = LoroSyncAdapter.fromSnapshot(peerA.exportSnapshot(), 2n);
    const sheetId = initial.activeSheetId;

    peerA.applyCommand({ type: "topic/setTitle", sheetId, topicId: "b1", title: createRichText("Renamed by A") });
    peerA.applyCommand({ type: "topic/setLabels", sheetId, topicId: "b1", labels: ["priority"] });

    peerB.applyCommand({ type: "topic/setNote", sheetId, topicId: "b1", text: "Note from B" });
    peerB.applyCommand({ type: "topic/setStyle", sheetId, topicIds: ["b1"], style: { fillColor: "#FEF3C7FF" } });

    const deltaA = peerA.exportUpdates();
    const deltaB = peerB.exportUpdates();
    peerA.importUpdates(deltaB);
    peerB.importUpdates(deltaA);

    expect(peerA.getDocument()).toEqual(peerB.getDocument());
    const merged = peerA.getDocument().sheets[0].rootTopic.children.find((c) => c.id === "b1")!;
    expect(richTextToPlainText(merged.title)).toBe("Renamed by A");
    expect(merged.labels).toEqual(["priority"]);
    expect(merged.note?.text).toBe("Note from B");
    expect(merged.style?.fillColor).toBe("#FEF3C7FF");
  });

  it("merges concurrent sheet entity additions and sheet property edits without data loss", () => {
    const initial = getTemplate("blank-organic").create();
    const peerA = new LoroSyncAdapter(initial, 1n);
    const peerB = LoroSyncAdapter.fromSnapshot(peerA.exportSnapshot(), 2n);
    const sheetId = initial.activeSheetId;

    peerA.applyCommand({
      type: "boundary/upsert",
      sheetId,
      boundary: { id: "bd-a", target: { kind: "subtree", topicId: "b1" }, shape: "rounded", title: "Group A", style: { fillColor: "#EFF6FFFF" } },
    });
    peerA.applyCommand({ type: "sheet/setLayout", sheetId, structure: "logic" });
    peerA.applyCommand({
      type: "sheet/add",
      sheet: createSheet("sheet-a", "Sheet A", createTopic("root-a", "Root A")),
    });

    peerB.applyCommand({
      type: "boundary/upsert",
      sheetId,
      boundary: { id: "bd-b", target: { kind: "subtree", topicId: "b2" }, shape: "rounded", title: "Group B", style: { fillColor: "#ECFDF5FF" } },
    });
    peerB.applyCommand({
      type: "relationship/upsert",
      sheetId,
      relationship: { id: "rel-b", fromId: "b1", toId: "b2" },
    });
    peerB.applyCommand({ type: "sheet/setLayout", sheetId, direction: "leftRight" });
    peerB.applyCommand({
      type: "sheet/add",
      sheet: createSheet("sheet-b", "Sheet B", createTopic("root-b", "Root B")),
    });

    const deltaA = peerA.exportUpdates();
    const deltaB = peerB.exportUpdates();
    peerA.importUpdates(deltaB);
    peerB.importUpdates(deltaA);

    expect(peerA.getDocument()).toEqual(peerB.getDocument());
    const doc = peerA.getDocument();
    expect(validateDocumentInvariants(doc)).toEqual([]);
    expect(doc.sheets.map((s) => s.id).sort()).toEqual([sheetId, "sheet-a", "sheet-b"].sort());
    const main = doc.sheets.find((s) => s.id === sheetId)!;
    expect(main.structure).toBe("logic");
    expect(main.direction).toBe("leftRight");
    expect(main.boundaries.map((b) => b.id).sort()).toEqual(["bd-a", "bd-b"]);
    expect(main.relationships.map((r) => r.id)).toEqual(["rel-b"]);
  });

  it("coalesces consecutive undo steps with matching coalesceKey within the merge window", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const initial = getTemplate("blank-organic").create();
      const adapter = new LoroSyncAdapter(initial, 1n);
      const sheetId = initial.activeSheetId;

      adapter.applyCommand({ type: "topic/setNote", sheetId, topicId: "b1", text: "H" }, { coalesceKey: "note:b1" });
      vi.advanceTimersByTime(100);
      adapter.applyCommand({ type: "topic/setNote", sheetId, topicId: "b1", text: "He" }, { coalesceKey: "note:b1" });
      vi.advanceTimersByTime(100);
      adapter.applyCommand({ type: "topic/setNote", sheetId, topicId: "b1", text: "Hello" }, { coalesceKey: "note:b1" });

      // Outside merge window -> separate undo step
      vi.advanceTimersByTime(700);
      adapter.applyCommand({ type: "topic/setNote", sheetId, topicId: "b1", text: "Hello world" }, { coalesceKey: "note:b1" });

      // Different coalesceKey within window -> separate undo step
      vi.advanceTimersByTime(50);
      adapter.applyCommand({ type: "topic/setNote", sheetId, topicId: "b2", text: "Other" }, { coalesceKey: "note:b2" });

      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic.children.find((c) => c.id === "b2")?.note).toBeUndefined();
      expect(adapter.getDocument().sheets[0].rootTopic.children.find((c) => c.id === "b1")?.note?.text).toBe("Hello world");

      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic.children.find((c) => c.id === "b1")?.note?.text).toBe("Hello");

      // Single undo reverts the entire coalesced burst ("H" -> "He" -> "Hello")
      adapter.undo();
      expect(adapter.getDocument().sheets[0].rootTopic.children.find((c) => c.id === "b1")?.note).toBeUndefined();
      expect(adapter.canUndo()).toBe(false);

      adapter.redo();
      expect(adapter.getDocument().sheets[0].rootTopic.children.find((c) => c.id === "b1")?.note?.text).toBe("Hello");
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles topic/reparent with out-of-range indices and same-parent reorders identically to LocalImmerSyncAdapter", () => {
    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial, 1n);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);
    const expected = new LocalImmerSyncAdapter(adapter.getDocument());
    const sheetId = initial.activeSheetId;
    const rootId = initial.sheets[0].rootTopic.id;

    const cmds: MindmapCommand[] = [
      { type: "topic/reparent", sheetId, topicId: "b1", newParentId: rootId, index: 999 },
      { type: "topic/reparent", sheetId, topicId: "b1", newParentId: rootId, index: -5 },
      { type: "topic/reparent", sheetId, topicId: "b3", newParentId: "b2", index: 50 },
    ];
    for (const cmd of cmds) {
      adapter.applyCommand(cmd);
      expected.applyCommand(cmd);
      expect(adapter.getDocument()).toEqual(expected.getDocument());
      expect(peer.importUpdates(adapter.exportUpdates(peer.getVersion()))).toBe(true);
      expect(peer.getDocument()).toEqual(expected.getDocument());
    }
  });

  it("remains backward-compatible with legacy sheetsMeta/payload snapshots and guards missing roots", () => {
    const legacy = new LoroSyncAdapter(undefined, 1n);
    const doc = legacy.getLoroDoc();
    const meta = doc.getMap("meta");
    const tree = doc.getTree("topics");
    const rootNode = tree.createNode();
    rootNode.data.set("topicId", "r1");
    rootNode.data.set("sheetId", "s1");
    rootNode.data.set("payload", JSON.stringify({ id: "r1", title: createRichText("Legacy Root") }));
    meta.set("activeSheetId", "s1");
    meta.set("theme", JSON.stringify(getTemplate("blank-organic").create().theme));
    meta.set(
      "sheetsMeta",
      JSON.stringify([
        {
          id: "s1",
          title: "Legacy Sheet",
          structure: "mindmap",
          direction: "both",
          spacing: "normal",
          rootTopicId: "r1",
          floatingTopics: [],
          boundaries: [],
          summaries: [],
          relationships: [],
        },
      ]),
    );
    doc.commit();

    const loaded = LoroSyncAdapter.fromSnapshot(legacy.exportSnapshot(), 2n);
    expect(richTextToPlainText(loaded.getDocument().sheets[0].rootTopic.title)).toBe("Legacy Root");
    loaded.applyCommand({ type: "topic/setTitle", sheetId: "s1", topicId: "r1", title: createRichText("Updated Legacy") });
    expect(richTextToPlainText(loaded.getDocument().sheets[0].rootTopic.title)).toBe("Updated Legacy");
    expect(typeof loaded.getLoroDoc().getMap("meta").get("sheetsMeta")).toBe("string");

    // Partial snapshot with sheetMeta but no root tree node must not crash on empty cachedDoc.sheets
    const partial = new LoroSyncAdapter(undefined, 3n);
    const pDoc = partial.getLoroDoc();
    pDoc.getMap("meta").set("activeSheetId", "s-missing");
    pDoc.getMap("meta").set("sheetOrder", JSON.stringify(["s-missing"]));
    pDoc.getMap("sheetMeta").set("s-missing:id", "s-missing");
    pDoc.getMap("sheetMeta").set("s-missing:title", "Orphan Sheet");
    pDoc.getMap("sheetMeta").set("s-missing:rootTopicId", "missing-root");
    pDoc.commit();
    const recovered = LoroSyncAdapter.fromSnapshot(partial.exportSnapshot(), 4n);
    expect(recovered.getDocument().sheets[0].rootTopic.id).toBe("missing-root");
  });
});
