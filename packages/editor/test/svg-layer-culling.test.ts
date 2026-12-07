import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LayoutEngine } from "@loomind/core";
import { selectVisibleEdges, SvgLayer } from "../src/canvas/SvgLayer.js";

describe("selectVisibleEdges", () => {
  it("culls far off-screen edges while preserving edges inside or spanning the viewport", () => {
    const branches = Array.from({ length: 40 }, (_, i) =>
      createTopic(`b-${i}`, `Branch ${i}`, {
        children: [createTopic(`leaf-${i}`, `Leaf ${i}`)],
      }),
    );
    const doc = createDocument([createSheet("sheet", "Large", createTopic("root", "Root", { children: branches }))]);
    const layout = new LayoutEngine().compute(doc);
    expect(layout.edges.length).toBe(80);

    // Unmeasured viewport falls back to returning all edges
    expect(selectVisibleEdges(layout, { x: 0, y: 0, scale: 1 }, { width: 0, height: 0 })).toBe(layout.edges);

    // Tight zoomed viewport near the top-most branch culls distant bottom branches
    expect(layout.edgeSpatialIndex).toBeDefined();
    const topNode = layout.nodes.get("leaf-0")!;
    const camera = { x: -topNode.box.x * 2 + 100, y: -topNode.box.y * 2 + 100, scale: 2 };
    const visible = selectVisibleEdges(layout, camera, { width: 400, height: 300 });
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(layout.edges.length);
    expect(visible.some((edge) => edge.toId === "leaf-0")).toBe(true);

    // Spatial index query must match linear fallback results identically
    const linearVisible = selectVisibleEdges({ ...layout, edgeSpatialIndex: undefined }, camera, { width: 400, height: 300 });
    expect(new Set(visible.map((e) => e.id))).toEqual(new Set(linearVisible.map((e) => e.id)));
  });

  it("keeps structural edges (treeTable, fishbone spine, brace) visible when root and first child are offscreen", () => {
    const branches = Array.from({ length: 24 }, (_, i) =>
      createTopic(`b-${i}`, `Branch ${i}`, {
        children: [createTopic(`leaf-${i}`, `Long detailed child topic ${i}`)],
      }),
    );

    // 1. TreeTable outer border & gridlines must stay visible when scrolled to the bottom row
    const ttDoc = createDocument([createSheet("s-tt", "Table", createTopic("root", "Root", { children: branches }), { structure: "treeTable" })]);
    const ttLayout = new LayoutEngine().compute(ttDoc);
    const lastLeaf = ttLayout.nodes.get("leaf-23")!;
    const ttVisible = selectVisibleEdges(
      ttLayout,
      { x: -lastLeaf.box.x * 2 + 100, y: -lastLeaf.box.y * 2 + 100, scale: 2 },
      { width: 320, height: 240 },
    );
    expect(ttVisible.some((edge) => edge.id === "tt-outer:root")).toBe(true);
    expect(ttVisible.some((edge) => edge.id === "tt-grid:root")).toBe(true);

    // 2. Fishbone main spine must stay visible near the far tail even when head & first rib are offscreen
    const fbDoc = createDocument([createSheet("s-fb", "Fishbone", createTopic("root", "Root", { children: branches.slice(0, 12) }), { structure: "fishbone" })]);
    const fbLayout = new LayoutEngine().compute(fbDoc);
    const tailRib = fbLayout.nodes.get("b-11")!;
    const fbVisible = selectVisibleEdges(
      fbLayout,
      { x: -tailRib.box.x * 2 + 100, y: -fbLayout.nodes.get("root")!.box.y * 2 + 100, scale: 2 },
      { width: 320, height: 240 },
    );
    expect(fbVisible.some((edge) => edge.id === "spine:root")).toBe(true);

    // 3. Brace spanning many children stays visible near the bottom child
    const brDoc = createDocument([createSheet("s-br", "Brace", createTopic("root", "Root", { children: branches }), { structure: "brace" })]);
    const brLayout = new LayoutEngine().compute(brDoc);
    const bottomBranch = brLayout.nodes.get("b-23")!;
    const brVisible = selectVisibleEdges(
      brLayout,
      { x: -bottomBranch.box.x * 2 + 100, y: -bottomBranch.box.y * 2 + 100, scale: 2 },
      { width: 320, height: 240 },
    );
    expect(brVisible.some((edge) => edge.id === "brace:root")).toBe(true);
  });
});

describe("SvgLayer rendering", () => {
  it("renders edge labels, relationship arrow modes, semanticKind metadata, and perimeter-anchored control lines", () => {
    const a = createTopic("a", "Source", { edgeLabel: "if valid" });
    const b = createTopic("b", "Target");
    const c = createTopic("c", "Review");
    const root = createTopic("root", "Root", { children: [a, b, c] });
    const doc = createDocument([
      createSheet("sheet", "Expressive", root, {
        relationships: [
          {
            id: "rel-end",
            fromId: "a",
            toId: "b",
            title: "feeds",
            semanticKind: "depends",
            arrow: "end",
          },
          {
            id: "rel-both",
            fromId: "b",
            toId: "c",
            semanticKind: "contradicts",
            arrow: "both",
          },
          {
            id: "rel-none",
            fromId: "a",
            toId: "c",
            title: "linked",
            arrow: "none",
          },
        ],
      }),
    ]);
    const layout = new LayoutEngine().compute(doc);
    const relEnd = layout.relationships.find((r) => r.id === "rel-end")!;
    expect(relEnd.startPort).toBeDefined();
    expect(relEnd.endPort).toBeDefined();

    const html = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout,
        isDarkCanvas: true,
        selectedRelationshipId: "rel-end",
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
        onStartDragControl: () => {},
      }),
    );

    // Dark canvas relationship labels must use dark translucent pills, never jarring #FFFFFF rectangles
    const relLabelSlice = html.slice(html.indexOf('data-relationship-label="rel-end"'), html.indexOf('data-relationship-handles="rel-end"'));
    expect(relLabelSlice).not.toContain('fill="#FFFFFF"');
    expect(relLabelSlice).toContain('fill="rgba(15, 23, 42, 0.88)"');

    // Edge label rendered for topic `a`
    expect(html).toContain('data-edge-label="e:root-&gt;a"');
    expect(html).toContain(">if valid</text>");

    // Relationship `rel-end`: semanticKind + title combined, arrow="end" => marker-end only
    expect(html).toContain('data-relationship-id="rel-end"');
    expect(html).toContain('data-relationship-arrow="end"');
    expect(html).toContain('data-semantic-kind="depends"');
    expect(html).toContain(">depends · feeds</text>");

    // Relationship `rel-both`: semanticKind-only badge + arrow="both" => marker-start & marker-end
    const relBothSlice = html.slice(html.indexOf('data-relationship-id="rel-both"'), html.indexOf('data-relationship-id="rel-none"'));
    expect(relBothSlice).toContain('data-relationship-arrow="both"');
    expect(relBothSlice).toContain('data-semantic-kind="contradicts"');
    expect(relBothSlice).toContain('marker-start="url(#');
    expect(relBothSlice).toContain('marker-end="url(#');
    expect(relBothSlice).toContain(">contradicts</text>");

    // Relationship `rel-none`: arrow="none" => no marker-start or marker-end
    const relNoneSlice = html.slice(html.indexOf('data-relationship-id="rel-none"'));
    expect(relNoneSlice).toContain('data-relationship-arrow="none"');
    expect(relNoneSlice).not.toContain("marker-start=");
    expect(relNoneSlice).not.toContain("marker-end=");
    expect(relNoneSlice).toContain(">linked</text>");

    // Selected relationship handle guide lines anchor to startPort / endPort, not node centers
    const handlesSlice = html.slice(html.indexOf('data-relationship-handles="rel-end"'));
    expect(handlesSlice).toContain(`x1="${relEnd.startPort!.x}"`);
    expect(handlesSlice).toContain(`y1="${relEnd.startPort!.y}"`);
    expect(handlesSlice).toContain(`x1="${relEnd.endPort!.x}"`);
    expect(handlesSlice).toContain(`y1="${relEnd.endPort!.y}"`);
  });
});
