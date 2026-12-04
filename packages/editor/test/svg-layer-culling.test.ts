import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LayoutEngine } from "@loomind/core";
import { selectVisibleEdges } from "../src/canvas/SvgLayer.js";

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
