import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDocument, createMindmapStore, createSheet, createTopic, LayoutEngine } from "@loomind/core";
import { MindmapStoreContext } from "../src/context.js";
import { mapMinimapPointToWorld, Minimap } from "../src/canvas/Minimap.js";

describe("Minimap coordinate mapping", () => {
  it("maps SVG center to viewBox center on wide maps with vertical letterboxing", () => {
    // Wide map: 2000x200 inside 188x124 SVG -> scale = 0.094, letterboxed vertically
    const viewBox = { x: -1000, y: -100, width: 2000, height: 200 };
    const center = mapMinimapPointToWorld(94, 62, 188, 124, viewBox);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.y).toBeCloseTo(0, 5);

    const topEdgeOfMap = mapMinimapPointToWorld(94, 62 - (200 * (188 / 2000)) / 2, 188, 124, viewBox);
    expect(topEdgeOfMap.y).toBeCloseTo(-100, 5);
  });

  it("maps SVG center to viewBox center on tall maps with horizontal letterboxing", () => {
    // Tall map: 240x1800 inside 188x124 SVG -> letterboxed horizontally
    const viewBox = { x: -120, y: -900, width: 240, height: 1800 };
    const center = mapMinimapPointToWorld(94, 62, 188, 124, viewBox);
    expect(center.x).toBeCloseTo(0, 5);
    expect(center.y).toBeCloseTo(0, 5);

    const leftEdgeOfMap = mapMinimapPointToWorld(94 - (240 * (124 / 1800)) / 2, 62, 188, 124, viewBox);
    expect(leftEdgeOfMap.x).toBeCloseTo(-120, 5);
  });

  it("batches large-map (>120 topics) minimap nodes into grouped SVG <path> elements instead of 1 <rect> per topic", () => {
    const children = Array.from({ length: 150 }, (_, i) => createTopic(`n-${i}`, `Topic ${i}`));
    const doc = createDocument([createSheet("s1", "Big", createTopic("root", "Root", { children }))]);
    const layout = new LayoutEngine().compute(doc);
    const store = createMindmapStore(doc);
    const openMinimapStore = {
      ...store,
      getState: () => ({ ...store.getState(), minimapOpen: true }),
      getInitialState: () => ({ ...store.getInitialState(), minimapOpen: true }),
    };

    const html = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: openMinimapStore,
        children: React.createElement(Minimap, { layout }),
      }),
    );

    const batchPaths = html.match(/data-minimap-batch=/g) ?? [];
    const rects = html.match(/<rect\b/g) ?? [];
    expect(batchPaths.length).toBeGreaterThan(0);
    expect(batchPaths.length).toBeLessThan(20);
    // Only the live viewport indicator remains a <rect>
    expect(rects).toHaveLength(1);
  });
});
