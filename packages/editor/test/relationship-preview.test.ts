import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LayoutEngine } from "@loomind/core";
import { applyRelationshipControlPreview } from "../src/canvas/relationship-preview.js";

describe("applyRelationshipControlPreview", () => {
  it("matches full LayoutEngine perimeter-port routing for dragged c1/c2 handles without mutating the original layout", () => {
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
    const startPort = relBase.startPort ?? relBase.p0;
    const endPort = relBase.endPort ?? relBase.p3;
    const c2Offset = {
      dx: relBase.c2.x - (startPort.x + (endPort.x - startPort.x) * 0.67),
      dy: relBase.c2.y - (startPort.y + (endPort.y - startPort.y) * 0.67),
    };
    const committed = createDocument([
      createSheet("sheet", "Map", root, {
        relationships: [{ ...rel, control1Offset: { dx: 42, dy: -65 }, control2Offset: c2Offset }],
      }),
    ]);
    const committedLayout = engine.compute(committed);
    expect(previewC1.relationships[0].svgPath).toBe(committedLayout.relationships[0].svgPath);
    expect(previewC1.relationships[0].labelPos).toEqual(committedLayout.relationships[0].labelPos);
    expect(previewC1.relationships[0].startPort).toEqual(committedLayout.relationships[0].startPort);
    expect(previewC1.relationships[0].endPort).toEqual(committedLayout.relationships[0].endPort);
    expect(previewC1.relationships[0].c1).toEqual(committedLayout.relationships[0].c1);
    expect(previewC1.relationships[0].c2).toEqual(committedLayout.relationships[0].c2);

    // Also verify dragging c2 with explicit fromId/toId/otherOffset matches LayoutEngine identically
    const previewC2 = applyRelationshipControlPreview(committedLayout, {
      relId: "rel-1",
      handle: "c2",
      offset: { dx: -38, dy: 54 },
      fromId: "a",
      toId: "b",
      otherOffset: { dx: 42, dy: -65 },
    });
    const committedC2 = createDocument([
      createSheet("sheet", "Map", root, {
        relationships: [
          { ...rel, control1Offset: { dx: 42, dy: -65 }, control2Offset: { dx: -38, dy: 54 } },
        ],
      }),
    ]);
    const committedC2Layout = engine.compute(committedC2);
    expect(previewC2.relationships[0].svgPath).toBe(committedC2Layout.relationships[0].svgPath);
    expect(previewC2.relationships[0].labelPos).toEqual(committedC2Layout.relationships[0].labelPos);
    expect(previewC2.relationships[0].startPort).toEqual(committedC2Layout.relationships[0].startPort);
    expect(previewC2.relationships[0].endPort).toEqual(committedC2Layout.relationships[0].endPort);
  });
});
