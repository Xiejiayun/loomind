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
    const topNode = layout.nodes.get("leaf-0")!;
    const camera = { x: -topNode.box.x * 2 + 100, y: -topNode.box.y * 2 + 100, scale: 2 };
    const visible = selectVisibleEdges(layout, camera, { width: 400, height: 300 });
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(layout.edges.length);
    expect(visible.some((edge) => edge.toId === "leaf-0")).toBe(true);
  });
});
