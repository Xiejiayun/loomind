import { describe, expect, it, vi } from "vitest";
import { createDocument, createRichText, createSheet, createTopic, LayoutEngine, type MindmapDocument } from "@loomind/core";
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
});
