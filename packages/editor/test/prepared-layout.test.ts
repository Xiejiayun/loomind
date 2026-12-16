import { describe, expect, it, vi } from "vitest";
import { applyMindmapCommand, createDocument, createRichText, createSheet, createTopic, getSkeleton, getStructurePlugin, getThemePalette, LayoutEngine, registerStructurePlugin, type MindmapDocument } from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import { createLayoutPreparer } from "../src/canvas/prepared-layout.js";

function fixture(count = 2) {
  return createDocument([createSheet("sheet", "Sheet", createTopic("root", "Root", {
    note: { format: "markdown", text: "Original note" }, href: { kind: "url", target: "https://example.com" },
    children: Array.from({ length: count }, (_, i) => createTopic(`leaf-${i}`, `Leaf ${i}`)),
  }))]);
}

describe("editor prepared geometry", () => {
  it.each([1000, 3000])("reuses geometry after metadata edits in a %i-child map", (count) => {
    const engine = new LayoutEngine(), spy = vi.spyOn(engine, "prepare");
    const prepare = createLayoutPreparer(engine), doc = fixture(count);
    const before = prepare(doc);
    const next = structuredClone(doc);
    next.sheets[0].title = "Renamed sheet";
    next.sheets[0].rootTopic.note!.text = "Updated complete note";
    next.sheets[0].rootTopic.href!.target = "https://example.org";
    next.sheets.push(createSheet("other", "Other", createTopic("other-root", "Other")));
    expect(prepare(next)).toBe(before);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(next.sheets[0].rootTopic.note!.text).toBe("Updated complete note");
    const cached = before(), fresh = new LayoutEngine().compute(next);
    expect(cached.nodes).toEqual(fresh.nodes);
    expect(cached.edges).toEqual(fresh.edges);
    expect(cached.bounds).toEqual(fresh.bounds);
  });

  const changes: Array<[string, (doc: MindmapDocument) => void]> = [
    ["title", (d) => { d.sheets[0].rootTopic.title = createRichText("Longer title"); }],
    ["note badge removal", (d) => { delete d.sheets[0].rootTopic.note; }],
    ["first note badge", (d) => { d.sheets[0].rootTopic.children[0].note = { format: "markdown", text: "First" }; }],
    ["href badge removal", (d) => { delete d.sheets[0].rootTopic.href; }],
    ["first href badge", (d) => { d.sheets[0].rootTopic.children[0].href = { kind: "url", target: "https://example.com" }; }],
    ["task", (d) => { d.sheets[0].rootTopic.children[0].task = { status: "done" }; }],
    ["style", (d) => { d.sheets[0].rootTopic.style = { fontSize: 32 }; }],
    ["edgeLabel add", (d) => { d.sheets[0].rootTopic.children[0].edgeLabel = "天气不佳"; }],
    ["offset", (d) => { d.sheets[0].rootTopic.children[0].manualOffset = { dx: 70, dy: 20 }; }],
    ["children", (d) => { d.sheets[0].rootTopic.children.reverse(); }],
    ["collapsed", (d) => { d.sheets[0].rootTopic.collapsed = true; }],
    ["structure", (d) => { d.sheets[0].structure = "org"; }],
    ["theme", (d) => { d.theme.paletteId = "aurora"; }],
    ["sheet theme", (d) => { d.sheets[0].theme = { skeletonId: "classic-cards" }; }],
    ["boundary", (d) => { d.sheets[0].boundaries.push({ id: "b", target: { kind: "subtree", topicId: "root" }, shape: "rounded" }); }],
    ["relationship", (d) => { d.sheets[0].relationships.push({ id: "rel", fromId: "leaf-0", toId: "leaf-1" }); }],
    ["future topic field", (d) => { Object.assign(d.sheets[0].rootTopic, { futureGeometry: 1 }); }],
    ["future document field", (d) => { Object.assign(d, { futureGeometry: 1 }); }],
  ];
  it.each(changes)("invalidates geometry for %s", (_name, change) => {
    const prepare = createLayoutPreparer(new LayoutEngine()), doc = fixture();
    const before = prepare(doc), next = structuredClone(doc);
    change(next);
    expect(prepare(next)).not.toBe(before);
  });

  it("invalidates prepared geometry when edgeLabel is added, edited, or removed", () => {
    const prepare = createLayoutPreparer(new LayoutEngine());
    const doc0 = fixture();
    const p0 = prepare(doc0);

    const doc1 = structuredClone(doc0);
    doc1.sheets[0].rootTopic.children[0].edgeLabel = "天气不佳";
    const p1 = prepare(doc1);
    expect(p1).not.toBe(p0);
    expect(p1().edges.find((e) => e.toId === "leaf-0")?.labelBox).toBeDefined();

    const doc2 = structuredClone(doc1);
    doc2.sheets[0].rootTopic.children[0].edgeLabel = "首日不足半天";
    const p2 = prepare(doc2);
    expect(p2).not.toBe(p1);
    expect(p2().edges.find((e) => e.toId === "leaf-0")?.labelBox!.width).toBeGreaterThan(
      p1().edges.find((e) => e.toId === "leaf-0")?.labelBox!.width ?? 0,
    );

    const doc3 = structuredClone(doc2);
    delete doc3.sheets[0].rootTopic.children[0].edgeLabel;
    const p3 = prepare(doc3);
    expect(p3).not.toBe(p2);
    expect(p3().edges.find((e) => e.toId === "leaf-0")?.labelBox).toBeUndefined();
  });

  it("invalidates sheet, drill root and appearance, preserving drag placement", () => {
    const prepare = createLayoutPreparer(new LayoutEngine()), doc = fixture();
    const first = prepare(doc), dark = prepare(doc, { appearance: "dark" });
    expect(dark).not.toBe(first);
    expect(prepare(doc, { drillRootId: "leaf-0", appearance: "dark" })).not.toBe(dark);
    const next = structuredClone(doc);
    next.sheets.push(createSheet("other", "Other", createTopic("other-root", "Other")));
    next.activeSheetId = "other";
    expect(prepare(next)).not.toBe(first);
    const metadata = structuredClone(doc);
    metadata.sheets[0].rootTopic.note!.text = "Changed during drag";
    const cached = prepare(doc);
    expect(prepare(metadata)).toBe(cached);
    const moved = cached({ topicId: "leaf-0", dx: 50, dy: 80 });
    expect(moved.nodes.get("leaf-0")!.box.x).toBe(cached().nodes.get("leaf-0")!.box.x + 50);
    expect(moved.nodes.get("leaf-0")!.box.y).toBe(cached().nodes.get("leaf-0")!.box.y + 80);
  });

  it("handles real Loro note edits, undo, remote updates and title edits", () => {
    const adapter = new LoroSyncAdapter(fixture()), prepare = createLayoutPreparer(new LayoutEngine());
    const first = prepare(adapter.getDocument());
    adapter.applyCommand({ type: "topic/setNote", sheetId: "sheet", topicId: "root", text: "Local" });
    expect(prepare(adapter.getDocument())).toBe(first);
    adapter.undo();
    expect(prepare(adapter.getDocument())).toBe(first);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot());
    peer.applyCommand({ type: "topic/setNote", sheetId: "sheet", topicId: "root", text: "Remote" });
    adapter.importUpdates(peer.exportUpdates(adapter.getVersion()));
    expect(prepare(adapter.getDocument())).toBe(first);
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "root", title: createRichText("New title") });
    expect(prepare(adapter.getDocument())).not.toBe(first);
  });

  it("keeps metadata available to registered custom structures and invalidates when restored", () => {
    const original = getStructurePlugin("logic"), doc = fixture();
    doc.sheets[0].structure = "logic";
    const prepare = createLayoutPreparer(new LayoutEngine()), builtIn = prepare(doc);
    registerStructurePlugin({
      structure: "logic",
      layoutChildren(parent, node, ctx) {
        const spacingScale = ctx.sheet.title.length + (parent.note?.text.length ?? 0) + (parent.href?.target.length ?? 0);
        return original.layoutChildren(parent, node, { ...ctx, spacingScale });
      },
    });
    try {
      let current = doc, previous = builtIn;
      for (const update of [
        (d: MindmapDocument) => { d.sheets[0].rootTopic.note!.text += "More note content"; },
        (d: MindmapDocument) => { d.sheets[0].rootTopic.href!.target += "/new-target"; },
        (d: MindmapDocument) => { d.sheets[0].title += "Renamed sheet"; },
      ]) {
        const next = structuredClone(current);
        update(next);
        const placed = prepare(next);
        expect(placed).not.toBe(previous);
        expect(placed().nodes).toEqual(new LayoutEngine().compute(next).nodes);
        current = next;
        previous = placed;
      }
      registerStructurePlugin(original);
      const restored = prepare(current);
      expect(restored).not.toBe(previous);
      expect(restored().nodes).toEqual(new LayoutEngine().compute(current).nodes);
      expect(prepare(structuredClone(current))).toBe(restored);
    } finally {
      registerStructurePlugin(original);
    }
  });

  it("detects direct replacement of an exposed structure's layout function", () => {
    const plugin = getStructurePlugin("logic"), layoutChildren = plugin.layoutChildren, doc = fixture();
    doc.sheets[0].structure = "logic";
    const prepare = createLayoutPreparer(new LayoutEngine()), before = prepare(doc);
    plugin.layoutChildren = (parent, node, ctx) => layoutChildren(parent, node, { ...ctx, spacingScale: 3 });
    try {
      const changed = prepare(structuredClone(doc));
      expect(changed).not.toBe(before);
      expect(changed().nodes).toEqual(new LayoutEngine().compute(doc).nodes);
    } finally {
      plugin.layoutChildren = layoutChildren;
    }
  });

  it.each(["palette", "skeleton"] as const)("invalidates when the resolved %s changes under the same ID", (kind) => {
    const doc = fixture(), prepare = createLayoutPreparer(new LayoutEngine()), before = prepare(doc);
    const palette = getThemePalette(doc.theme), skeleton = getSkeleton(doc.theme.skeletonId);
    const rootFill = palette.rootFill, paddingX = skeleton.depth0.paddingX;
    try {
      if (kind === "palette") palette.rootFill = "#123456FF";
      else skeleton.depth0.paddingX += 20;
      const next = structuredClone(doc);
      next.sheets[0].title += "Renamed sheet";
      const changed = prepare(next);
      expect(changed).not.toBe(before);
      expect(changed().nodes).toEqual(new LayoutEngine().compute(next).nodes);
    } finally {
      palette.rootFill = rootFill;
      skeleton.depth0.paddingX = paddingX;
    }
  });

  it("forwards non-empty dirtyTopicIds sets through createLayoutPreparer to hit LayoutEngine's O(depth) incremental fast path", () => {
    const doc = fixture(1200);
    const engine = new LayoutEngine();
    const prepare = createLayoutPreparer(engine);

    const p0 = prepare(doc, { appearance: "light", dirtyTopicIds: new Set() });
    const l0 = p0();

    // Non-geometry visual style edit on a single leaf with structural sharing
    const res1 = applyMindmapCommand(doc, {
      type: "topic/setStyle",
      sheetId: "sheet",
      topicIds: ["leaf-500"],
      style: { fillColor: "#DBEAFEFF" },
    });
    expect(res1.dirtyTopicIds.has("leaf-500")).toBe(true);

    const p1 = prepare(res1.nextDoc, { appearance: "light", dirtyTopicIds: res1.dirtyTopicIds });
    expect(p1).not.toBe(p0);
    const l1 = p1();
    // Incremental fast path reuses the exact edges array reference while updating leaf-500's fillColor!
    expect(l1.edges).toBe(l0.edges);
    expect(l1.nodes.get("leaf-500")?.fillColor).toBe("#DBEAFEFF");

    // Metadata-only edit (note text change when badge already exists) still reuses p1 if dirtyTopicIds is empty (e.g. remote replace)
    const noteClone = structuredClone(res1.nextDoc);
    noteClone.sheets[0].rootTopic.note!.text = "Updated note text only";
    expect(prepare(noteClone, { appearance: "light", dirtyTopicIds: new Set() })).toBe(p1);
  });
});
