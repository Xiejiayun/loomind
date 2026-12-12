import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createDocument,
  createMindmapStore,
  createSheet,
  createTopic,
  LayoutEngine,
} from "@loomind/core";
import { DomTextMeasurer } from "../src/canvas/DomMeasurer.js";
import { HybridCanvas } from "../src/canvas/HybridCanvas.js";
import { NodeLayer } from "../src/canvas/NodeLayer.js";
import { SvgLayer } from "../src/canvas/SvgLayer.js";
import { MindmapStoreContext } from "../src/context.js";
import { buildExpandCollapseAllBatch } from "../src/outline/OutlinerView.js";

describe("Editor canvas & outline performance optimizations", () => {
  it("culls offscreen boundaries, summaries, relationships, and table cells in SvgLayer", () => {
    const branches = Array.from({ length: 30 }, (_, i) =>
      createTopic(`b-${i}`, `Branch ${i}`, {
        properties: [{ key: "Cost", value: `$${i}` }],
        children: [createTopic(`leaf-${i}`, `Leaf ${i}`)],
      }),
    );
    const root = createTopic("root", "Root", { children: branches });
    const doc = createDocument([
      createSheet("s1", "Large", root, {
        structure: "treeTable",
        boundaries: [
          { id: "bnd-top", target: { kind: "subtree", topicId: "b-0" }, shape: "rounded", title: "Top Group" },
          { id: "bnd-bottom", target: { kind: "subtree", topicId: "b-29" }, shape: "rounded", title: "Bottom Group" },
        ],
        summaries: [
          { id: "sum-top", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly", topic: createTopic("sum-t-0", "Top Sum") },
          { id: "sum-bottom", parentId: "root", startIndex: 28, endIndex: 29, brace: "curly", topic: createTopic("sum-t-1", "Bot Sum") },
        ],
        relationships: [
          { id: "rel-top", fromId: "b-0", toId: "b-1", title: "Top Rel" },
          { id: "rel-bottom", fromId: "b-28", toId: "b-29", title: "Bottom Rel" },
        ],
      }),
    ]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const topNode = layout.nodes.get("b-0")!;
    const zoomedTopCam = { x: -topNode.box.x * 2 + 120, y: -topNode.box.y * 2 + 120, scale: 2 };

    const html = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout,
        camera: zoomedTopCam,
        viewportSize: { width: 400, height: 300 },
        selectedRelationshipId: null,
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
      }),
    );

    expect(html).toContain("Top Group");
    expect(html).not.toContain("Bottom Group");
    expect(html).toContain('data-relationship-id="rel-top"');
    expect(html).not.toContain('data-relationship-id="rel-bottom"');
    expect(html).toContain(">$0</text>");
    expect(html).not.toContain(">$29</text>");
  });

  it("switches ultra-zoomed-out large maps (>400 nodes, scale < 0.16) to minimal LOD chips in NodeLayer", () => {
    const branches = Array.from({ length: 50 }, (_, bi) =>
      createTopic(`b-${bi}`, `Branch ${bi}`, {
        children: Array.from({ length: 9 }, (_, li) => createTopic(`l-${bi}-${li}`, `Leaf ${bi}.${li}`)),
      }),
    );
    const doc = createDocument([createSheet("s1", "Overview", createTopic("root", "Root", { children: branches }))]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const topicMap = new Map<string, ReturnType<typeof createTopic>>();
    const walk = (t: ReturnType<typeof createTopic>) => {
      topicMap.set(t.id, t);
      t.children.forEach(walk);
    };
    walk(doc.sheets[0].rootTopic);

    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(NodeLayer, {
        sheetTitle: "Overview",
        readOnly: false,
        isDarkCanvas: false,
        layout,
        topicMap,
        assets: {},
        camera: { x: 600, y: 400, scale: 0.12 },
        viewportSize: { width: 1200, height: 800 },
        selectedIds: new Set<string>(["root"]),
        editingTopicId: null,
        onSelectTopic: noop,
        onStartEdit: noop,
        onCommitEdit: noop,
        onCancelEdit: noop,
        onToggleCollapse: noop,
        onToggleTask: noop,
        onUpdateCallout: noop,
        onStartDrag: noop,
        onStartResizeWidth: noop,
        onContextMenu: noop,
      }),
    );

    expect(html).toContain('data-lod-chip="true"');
  });

  it("applies .is-interacting & .is-streaming classes during aiStreaming.active and accepts collab camera props on HybridCanvas", () => {
    const doc = createDocument([createSheet("s1", "Stream", createTopic("root", "Root"))]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const store = createMindmapStore(doc);

    const html = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: store,
        children: React.createElement(HybridCanvas, {
          editorRootRef: { current: null },
          layout,
          getDragLayout: () => layout,
          aiStreaming: { active: true, mode: "full" },
          onViewportChange: () => {},
          externalCameraTarget: { x: 100, y: 200, scale: 1.25, nonce: 1 },
        }),
      }),
    );

    expect(html).toContain("is-interacting is-streaming");
  });

  it("dispatches expand-all / collapse-all as a single batch command in OutlinerView", () => {
    const children = Array.from({ length: 120 }, (_, i) =>
      createTopic(`branch-${i}`, `Branch ${i}`, {
        children: [createTopic(`leaf-${i}`, `Leaf ${i}`)],
      }),
    );
    const doc = createDocument([createSheet("s1", "Outline", createTopic("root", "Root", { children }))]);
    const store = createMindmapStore(doc);

    const collapseBatch = buildExpandCollapseAllBatch("s1", doc.sheets[0].rootTopic);
    expect(collapseBatch).not.toBeNull();
    expect(collapseBatch!.type).toBe("batch");
    expect(collapseBatch!.commands).toHaveLength(120);

    let notifications = 0;
    const unsub = store.subscribe(() => { notifications += 1; });
    store.getState().dispatch(collapseBatch!);
    unsub();

    // Single store notification + single undo step instead of 120 dispatches!
    expect(notifications).toBe(1);
    expect(store.getState().doc.sheets[0].rootTopic.children.every((c) => c.collapsed === true)).toBe(true);
    store.getState().undo();
    expect(store.getState().doc.sheets[0].rootTopic.children.every((c) => !c.collapsed)).toBe(true);
  });

  it("retains >= 16,384 cached entries in DomTextMeasurer for 10k-node maps", () => {
    const measurer = new DomTextMeasurer("sans-serif");
    for (let i = 0; i < 16_384; i++) {
      measurer.measurePlainText(`Node ${i}`, { fontSize: 13, fontWeight: 500, maxWidth: 280 });
    }
    const cacheSize = (measurer as unknown as { cache: Map<string, unknown> }).cache.size;
    expect(cacheSize).toBe(16_384);
    // Bounded LRU: inserting one more evicts the oldest entry and stays capped at 16,384
    measurer.measurePlainText("Node overflow", { fontSize: 13, fontWeight: 500, maxWidth: 280 });
    expect((measurer as unknown as { cache: Map<string, unknown> }).cache.size).toBe(16_384);
  });
});
