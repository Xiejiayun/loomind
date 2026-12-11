import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  EDGE_LABEL_FONT_SIZE,
  EDGE_LABEL_FONT_WEIGHT,
  EDGE_LABEL_LINE_HEIGHT,
  hex8ToCss,
  LayoutEngine,
  measureEdgeLabel,
  serializeToSvg,
  type LayoutEdge,
  type MindmapLayoutResult,
} from "@loomind/core";
import { DomTextMeasurer } from "../src/canvas/DomMeasurer.js";
import { selectVisibleEdges, SvgLayer } from "../src/canvas/SvgLayer.js";
import { TopicCard } from "../src/canvas/TopicCard.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

  it("never culls an edge whose labelBox intersects the viewport even when bounds/endpoints lie outside", () => {
    const doc = createDocument([
      createSheet("sheet", "Label Cull", createTopic("root", "Root", { children: [createTopic("child", "Child", { edgeLabel: "首日不足半天" })] })),
    ]);
    const baseLayout = new LayoutEngine().compute(doc);
    const labeledEdge = baseLayout.edges.find((e) => e.id === "e:root->child")!;
    expect(labeledEdge.labelBox).toBeDefined();

    // Synthetic layout without edgeSpatialIndex where edge.bounds and endpoints are far off-screen
    // while edge.labelBox sits squarely inside the viewport at (2000, 2000).
    const displacedEdge: LayoutEdge = {
      ...labeledEdge,
      bounds: { x: -5000, y: -5000, width: 100, height: 40 },
      labelPos: { x: 2040, y: 2009 },
      labelBox: { x: 2000, y: 2000, width: 80, height: 18 },
    };
    const linearLayout: MindmapLayoutResult = {
      ...baseLayout,
      edges: [displacedEdge],
      edgeSpatialIndex: undefined,
    };
    const camera = { x: -2000, y: -2000, scale: 1 };
    const viewport = { width: 400, height: 300 };

    const visibleWithBounds = selectVisibleEdges(linearLayout, camera, viewport);
    expect(visibleWithBounds.map((e) => e.id)).toEqual(["e:root->child"]);

    // Also works when edge.bounds is absent and endpoints are far away
    const noBoundsEdge: LayoutEdge = { ...displacedEdge, bounds: undefined };
    const visibleWithoutBounds = selectVisibleEdges(
      { ...linearLayout, edges: [noBoundsEdge] },
      camera,
      viewport,
    );
    expect(visibleWithoutBounds.map((e) => e.id)).toEqual(["e:root->child"]);

    // And works for legacy edges with label + labelPos (without labelBox or bounds)
    const legacyEdge: LayoutEdge = {
      ...displacedEdge,
      bounds: undefined,
      labelBox: undefined,
    };
    const visibleLegacy = selectVisibleEdges(
      { ...linearLayout, edges: [legacyEdge] },
      camera,
      viewport,
    );
    expect(visibleLegacy.map((e) => e.id)).toEqual(["e:root->child"]);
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
  it("renders treeTable column headers & property cells on SvgLayer and inline property chips on non-table TopicCards", () => {
    const tableItem = createTopic("tt-item", "Cloudflare D1", {
      properties: [
        { key: "Latency", value: "<20ms", kind: "number" },
        { key: "Tier", value: "Edge SQLite", kind: "tag" },
      ],
    });
    const tableBranch = createTopic("tt-branch", "Comparison", {
      structure: "treeTable",
      children: [tableItem],
    });
    const mindmapItem = createTopic("mm-item", "Day 1: Forbidden City", {
      properties: [
        { key: "Ticket", value: "60 CNY", kind: "number" },
        { key: "Booking", value: "7d @ 20:00", kind: "date" },
      ],
    });
    const root = createTopic("root", "Hybrid Map", { children: [tableBranch, mindmapItem] });
    const doc = createDocument([createSheet("sheet", "Hybrid", root, { structure: "mindmap" })]);
    const layout = new LayoutEngine().compute(doc);

    expect(layout.tableHeaders?.length).toBeGreaterThan(0);
    expect(layout.tableCells?.length).toBeGreaterThan(0);
    expect(layout.nodes.get("tt-item")?.propertiesInTable).toBe(true);
    expect(layout.nodes.get("mm-item")?.propertiesInTable).toBeUndefined();

    // 1. SvgLayer renders aligned treeTable headers & property cells
    const svgHtml = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout,
        isDarkCanvas: false,
        selectedRelationshipId: null,
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
      }),
    );
    expect(svgHtml).toContain('data-layer="tree-table"');
    expect(svgHtml).toContain(">Latency</text>");
    expect(svgHtml).toContain(">&lt;20ms</text>");
    expect(svgHtml).toContain(">Edge SQLite</text>");

    const noop = () => {};
    // 2. Non-table TopicCard renders structured property chips directly on the canvas card
    const mindmapCardHtml = renderToStaticMarkup(
      React.createElement(TopicCard, {
        topic: mindmapItem,
        layoutNode: layout.nodes.get("mm-item")!,
        readOnly: false,
        selected: false,
        editing: false,
        lodLow: false,
        onSelect: noop,
        onStartEdit: noop,
        onCommitEdit: noop,
        onCancelEdit: noop,
        onToggleCollapse: noop,
        onToggleTask: noop,
        onStartDrag: noop,
        onStartResizeWidth: noop,
        onContextMenu: noop,
      }),
    );
    expect(mindmapCardHtml).toContain('data-topic-properties="mm-item"');
    expect(mindmapCardHtml).toContain("Ticket:");
    expect(mindmapCardHtml).toContain("60 CNY");
    expect(mindmapCardHtml).toContain("7d @ 20:00");

    // 3. TreeTable TopicCard suppresses duplicate inline chips since properties are rendered in aligned columns
    const tableCardHtml = renderToStaticMarkup(
      React.createElement(TopicCard, {
        topic: tableItem,
        layoutNode: layout.nodes.get("tt-item")!,
        readOnly: false,
        selected: false,
        editing: false,
        lodLow: false,
        onSelect: noop,
        onStartEdit: noop,
        onCommitEdit: noop,
        onCancelEdit: noop,
        onToggleCollapse: noop,
        onToggleTask: noop,
        onStartDrag: noop,
        onStartResizeWidth: noop,
        onContextMenu: noop,
      }),
    );
    expect(tableCardHtml).not.toContain('data-topic-properties="tt-item"');

    // 4. SVG export preserves inline property chips on non-table branches even when a hybrid treeTable branch exists
    const exportedSvg = serializeToSvg(doc, { sheetId: "sheet" });
    expect(exportedSvg).toContain("Ticket: 60 CNY");
    expect(exportedSvg).toContain("&lt;20ms");
  });

  it("renders single-line and multi-line edge labels using exact edge.labelBox dimensions in light and dark themes", () => {
    const shortChild = createTopic("short", "长城遇雨雪或大风", { edgeLabel: "天气不佳" });
    const longChild = createTopic("long", "长条件分支节点", {
      edgeLabel: "工作日高峰时段且景区限流时优先切换室内展馆与胡同步行备选路线方案",
    });
    const root = createTopic("root", "行程变动时怎么换", { children: [shortChild, longChild] });
    const doc = createDocument([createSheet("sheet", "Labels", root)]);
    const layout = new LayoutEngine().compute(doc);

    const shortEdge = layout.edges.find((e) => e.id === "e:root->short")!;
    const longEdge = layout.edges.find((e) => e.id === "e:root->long")!;
    expect(shortEdge.labelBox).toBeDefined();
    expect(longEdge.labelBox).toBeDefined();
    expect(longEdge.labelLines && longEdge.labelLines.length).toBeGreaterThan(1);

    for (const themeCase of [
      { isDarkCanvas: false, canvasBgColor: "#FDFBF7FF", expectedFill: hex8ToCss("#FDFBF7FF"), expectedText: "#0F172A" },
      { isDarkCanvas: true, canvasBgColor: "#0F172AFF", expectedFill: hex8ToCss("#0F172AFF"), expectedText: "#F8FAFC" },
    ]) {
      const html = renderToStaticMarkup(
        React.createElement(SvgLayer, {
          layout,
          isDarkCanvas: themeCase.isDarkCanvas,
          canvasBgColor: themeCase.canvasBgColor,
          selectedRelationshipId: null,
          selectedBoundaryId: null,
          onSelectRelationship: () => {},
          onSelectBoundary: () => {},
        }),
      );

      // Single-line pill matches edge.labelBox coordinates & dimensions exactly
      const shortIdx = html.indexOf('data-edge-label="e:root-&gt;short"');
      const shortEnd = html.indexOf("</g>", shortIdx);
      const shortSlice = html.slice(shortIdx, shortEnd);
      expect(shortSlice).toContain(`x="${shortEdge.labelBox!.x}"`);
      expect(shortSlice).toContain(`y="${shortEdge.labelBox!.y}"`);
      expect(shortSlice).toContain(`width="${shortEdge.labelBox!.width}"`);
      expect(shortSlice).toContain(`height="${shortEdge.labelBox!.height}"`);
      expect(shortSlice).toContain(`fill="${themeCase.expectedFill}"`);
      expect(shortSlice).toContain(`fill="${themeCase.expectedText}"`);
      expect(shortSlice).toContain(`font-size="${EDGE_LABEL_FONT_SIZE}"`);
      expect(shortSlice).toContain(`font-weight="${EDGE_LABEL_FONT_WEIGHT}"`);
      expect(shortSlice).toContain('dominant-baseline="central"');
      expect(shortSlice).toContain(">天气不佳</text>");
      expect(shortSlice).not.toContain("<tspan");

      // Multi-line pill renders exact labelBox and one <tspan> per line spaced by EDGE_LABEL_LINE_HEIGHT
      const longIdx = html.indexOf('data-edge-label="e:root-&gt;long"');
      const longEnd = html.indexOf("</g>", longIdx);
      const longSlice = html.slice(longIdx, longEnd);
      expect(longSlice).toContain(`x="${longEdge.labelBox!.x}"`);
      expect(longSlice).toContain(`y="${longEdge.labelBox!.y}"`);
      expect(longSlice).toContain(`width="${longEdge.labelBox!.width}"`);
      expect(longSlice).toContain(`height="${longEdge.labelBox!.height}"`);
      expect(longSlice).toContain(`dy="0"`);
      expect(longSlice).toContain(`dy="${EDGE_LABEL_LINE_HEIGHT}"`);
      for (const line of longEdge.labelLines!) {
        expect(longSlice).toContain(`>${line}</tspan>`);
      }
    }
  });

  it("falls back cleanly when synthetic/legacy LayoutEdge fixtures omit labelBox or labelLines", () => {
    const baseLayout = new LayoutEngine().compute(
      createDocument([createSheet("sheet", "Fallback", createTopic("root", "Root", { children: [createTopic("a", "A")] }))]),
    );
    const legacyEdge: LayoutEdge = {
      ...baseLayout.edges[0],
      label: "legacy fallback",
      labelPos: { x: 200, y: 100 },
      labelBox: undefined,
      labelLines: undefined,
    };
    const html = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout: { ...baseLayout, edges: [legacyEdge], edgeSpatialIndex: undefined },
        isDarkCanvas: false,
        selectedRelationshipId: null,
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
      }),
    );

    expect(html).toContain('data-edge-label="e:root-&gt;a"');
    expect(html).toContain('height="18"');
    expect(html).toContain(">legacy fallback</text>");
  });
});

describe("DomTextMeasurer font synchronization for edge labels", () => {
  it("lazily picks up .lm-editor-theme computed font-family once mounted and measures edge labels accurately", () => {
    const fontsUsed: string[] = [];
    let editorRootEl: { tagName: string } | null = null;
    const mockCtx = {
      _font: "",
      set font(value: string) {
        this._font = value;
        fontsUsed.push(value);
      },
      get font() {
        return this._font;
      },
      measureText: (s: string) => ({ width: s.length * 10 }),
    };

    vi.stubGlobal("document", {
      querySelector: (selector: string) => (selector === ".lm-editor-theme" ? editorRootEl : null),
      createElement: () => ({ getContext: () => mockCtx }),
    });
    vi.stubGlobal("window", {
      getComputedStyle: () => ({ fontFamily: '"Inter", "PingFang SC", sans-serif' }),
    });

    // Constructed during first render before .lm-editor-theme is in the DOM
    const measurer = new DomTextMeasurer();
    const beforeMount = measureEdgeLabel("首日不足半天", measurer);
    expect(fontsUsed[0]).toContain("600 10px");
    expect(beforeMount.width).toBeGreaterThanOrEqual(36);
    expect(beforeMount.height).toBe(18);

    // Once .lm-editor-theme mounts, subsequent measurements sync to its exact computed font-family
    editorRootEl = { tagName: "DIV" };
    const afterMount = measureEdgeLabel("天气不佳", measurer);
    expect(fontsUsed.at(-1)).toBe('600 10px "Inter", "PingFang SC", sans-serif');
    expect(afterMount.lines).toEqual(["天气不佳"]);
  });

  it("accounts for CJK glyph widths when canvas 2D context is unavailable", () => {
    const measurer = new DomTextMeasurer();
    const ascii = measureEdgeLabel("abcd", measurer);
    const cjk = measureEdgeLabel("首日不足", measurer);
    expect(cjk.width).toBeGreaterThan(ascii.width);
  });
});
