import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LayoutEngine } from "@loomind/core";
import { applyRelationshipControlPreview } from "../src/canvas/relationship-preview.js";

describe("applyRelationshipControlPreview", () => {
  it("matches full LayoutEngine routing for dragged c1/c2 handles without mutating the original layout", () => {
    const a = createTopic("a", "Source");
    const b = createTopic("b", "Target");
    const root = createTopic("root", "Root", { children: [a, b] });
    const rel = { id: "rel-1", fromId: "a", toId: "b", title: "depends on" };
    const doc = createDocument([createSheet("sheet", "Map", root, { relationships: [rel] })]);
    const engine = new LayoutEngine();
    const baseLayout = engine.compute(doc);

    expect(applyRelationshipControlPreview(baseLayout, null)).toBe(baseLayout);

    const previewC1 = applyRelationshipControlPreview(baseLayout, {
      relId: "rel-1",
      handle: "c1",
      offset: { dx: 42, dy: -65 },
    });
    expect(previewC1).not.toBe(baseLayout);
    expect(previewC1.nodes).toBe(baseLayout.nodes);
    expect(previewC1.edges).toBe(baseLayout.edges);
    expect(baseLayout.relationships[0].svgPath).not.toBe(previewC1.relationships[0].svgPath);

    // Must match exact routing when committed with the same control1Offset & existing c2
    const relBase = baseLayout.relationships[0];
    const c2Offset = {
      dx: relBase.c2.x - (relBase.p0.x + (relBase.p3.x - relBase.p0.x) * 0.67),
      dy: relBase.c2.y - (relBase.p0.y + (relBase.p3.y - relBase.p0.y) * 0.67),
    };
    const committed = createDocument([
      createSheet("sheet", "Map", root, {
        relationships: [{ ...rel, control1Offset: { dx: 42, dy: -65 }, control2Offset: c2Offset }],
      }),
    ]);
    const committedLayout = engine.compute(committed);
    expect(previewC1.relationships[0].svgPath).toBe(committedLayout.relationships[0].svgPath);
    expect(previewC1.relationships[0].labelPos).toEqual(committedLayout.relationships[0].labelPos);
  });
});
