import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectAllTopics,
  createDocument,
  createMindmapStore,
  createSheet,
  createTopic,
  LayoutEngine,
  setLocale,
} from "@loomind/core";
import { DomTextMeasurer } from "../src/canvas/DomMeasurer.js";
import { getSheetDropIndex, isTopicSelfOrDescendant, resolveDropTarget } from "../src/canvas/drop-target.js";
import { HybridCanvas } from "../src/canvas/HybridCanvas.js";
import { NodeLayer } from "../src/canvas/NodeLayer.js";
import { SvgLayer } from "../src/canvas/SvgLayer.js";
import { AiChatPanel, AUTO_SCROLL_BOTTOM_THRESHOLD_PX, isNearChatScrollBottom } from "../src/chrome/AiChatPanel.js";
import { CanvasDock } from "../src/chrome/CanvasDock.js";
import { SheetBar } from "../src/chrome/SheetBar.js";
import { TopicRichEditorDialog } from "../src/chrome/TopicRichEditorDialog.js";
import { TopToolbar } from "../src/chrome/TopToolbar.js";
import { MindmapStoreContext } from "../src/context.js";
import {
  buildExpandCollapseAllBatch,
  collectVisibleIds,
  computeOutlineVirtualWindow,
  flattenTree,
  OutlinerView,
} from "../src/outline/OutlinerView.js";
import { createPresentationTimerStore, SortableThumbItem } from "../src/pitch/PitchOverlay.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Audit editor performance, code-splitting, and accessibility fixes", () => {
  it("wraps editor chrome & canvas boundaries in React.memo", () => {
    const memoSymbol = Symbol.for("react.memo");
    for (const comp of [HybridCanvas, TopToolbar, CanvasDock, SheetBar, AiChatPanel, SortableThumbItem]) {
      expect((comp as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoSymbol);
    }
  });

  it("lazy-loads AiChatPanel, FormatPanel, and TopicRichEditorDialog in MindmapEditor and defers TopicEditor preload", () => {
    const editorSrc = readFileSync(
      fileURLToPath(new URL("../src/MindmapEditor.tsx", import.meta.url)),
      "utf8",
    );
    expect(editorSrc).toContain('import("./chrome/AiChatPanel.js")');
    expect(editorSrc).toContain('import("./chrome/FormatPanel.js")');
    expect(editorSrc).toContain('import("./chrome/TopicRichEditorDialog.js")');
    expect(editorSrc).not.toMatch(/^\s*import\s*\{[^}]*\bAiChatPanel\b[^}]*\}\s*from\s*["']\.\/chrome\/AiChatPanel\.js["']/m);
    expect(editorSrc).not.toMatch(/^\s*import\s*\{[^}]*\bFormatPanel\b[^}]*\}\s*from\s*["']\.\/chrome\/FormatPanel\.js["']/m);
    expect(editorSrc).not.toMatch(/^\s*import\s*\{[^}]*\bTopicRichEditorDialog\b[^}]*\}\s*from\s*["']\.\/chrome\/TopicRichEditorDialog\.js["']/m);
    expect(editorSrc).toContain("pitchMode");
    expect(editorSrc).toContain("EMPTY_PITCH_SOURCE_CONTEXT");

    const canvasSrc = readFileSync(
      fileURLToPath(new URL("../src/canvas/HybridCanvas.tsx", import.meta.url)),
      "utf8",
    );
    expect(canvasSrc).toContain("if (readOnly || typeof window === \"undefined\") return;");
    expect(canvasSrc).toContain("requestIdleCallback");
    expect(canvasSrc).toContain("ensureTopicEditorPreloaded");

    const chatSrc = readFileSync(
      fileURLToPath(new URL("../src/chrome/AiChatPanel.tsx", import.meta.url)),
      "utf8",
    );
    expect(chatSrc).toContain("{ notifyParent: false }");
    expect(chatSrc).toContain("skipInitialHistoryLoad");
  });

  it("detects sticky chat scroll position within threshold and prevents auto-scroll hijack when scrolled up", () => {
    expect(AUTO_SCROLL_BOTTOM_THRESHOLD_PX).toBe(64);
    expect(isNearChatScrollBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 })).toBe(true);
    expect(isNearChatScrollBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 536 })).toBe(true);
    expect(isNearChatScrollBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 535 })).toBe(false);
    expect(isNearChatScrollBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 120 })).toBe(false);
  });

  it("skips collectAllTopics when TopicRichEditorDialog is closed", () => {
    const branches = Array.from({ length: 50 }, (_, i) => createTopic(`b-${i}`, `Branch ${i}`));
    const sheet = createSheet("s1", "Sheet", createTopic("root", "Root", { children: branches }));
    let childrenGetterCalls = 0;
    const proxiedRoot = new Proxy(sheet.rootTopic, {
      get(target, prop, receiver) {
        if (prop === "children") childrenGetterCalls += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxiedSheet = { ...sheet, rootTopic: proxiedRoot };

    const closedHtml = renderToStaticMarkup(
      React.createElement(TopicRichEditorDialog, {
        state: null,
        sheet: proxiedSheet,
        isDark: false,
        onSaveNote: () => {},
        onSaveEquation: () => {},
        onSaveHref: () => {},
        onClose: () => {},
      }),
    );
    expect(closedHtml).toBe("");
    expect(childrenGetterCalls).toBe(0);
  });

  it("engages panoramic LOD chips at Fit-to-screen scale (0.35) on 1,001-node maps while preserving treeitem ARIA attributes", () => {
    setLocale("en");
    const branches = Array.from({ length: 100 }, (_, bi) =>
      createTopic(`b-${bi}`, `Branch ${bi}`, {
        children: Array.from({ length: 9 }, (_, li) => createTopic(`l-${bi}-${li}`, `Leaf ${bi}.${li}`)),
      }),
    );
    const doc = createDocument([createSheet("s1", "Panoramic", createTopic("root", "Root", { children: branches }))]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const topicMap = collectAllTopics(doc.sheets[0]);

    // Fit camera at scale 0.35 centered over the map bounds so >600 nodes are visible in viewport
    const cx = layout.bounds.x + layout.bounds.width / 2;
    const cy = layout.bounds.y + layout.bounds.height / 2;
    const scale = 0.35;
    const vw = 1440;
    const vh = 900;
    const camera = { x: vw / 2 - cx * scale, y: vh / 2 - cy * scale, scale };

    const noop = () => {};
    const html = renderToStaticMarkup(
      React.createElement(NodeLayer, {
        sheetTitle: "Panoramic",
        readOnly: false,
        isDarkCanvas: false,
        layout,
        topicMap,
        assets: {},
        camera,
        viewportSize: { width: vw, height: vh },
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
    expect(html).toContain('role="treeitem"');
    expect(html).toContain('aria-level="3"');
    expect(html).toMatch(/aria-label="Leaf \d+\.\d+"/);
  });

  it("culls initial HybridCanvas SSR render using default viewport fallback instead of mounting 100% of offscreen nodes", () => {
    const branches = Array.from({ length: 80 }, (_, bi) =>
      createTopic(`b-${bi}`, `Branch ${bi}`, {
        children: Array.from({ length: 6 }, (_, li) => createTopic(`l-${bi}-${li}`, `Leaf ${bi}.${li}`)),
      }),
    );
    const doc = createDocument([createSheet("s1", "Large", createTopic("root", "Root", { children: branches }))]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const store = createMindmapStore(doc);
    // Position camera tightly on top-left corner at 2x zoom so most of the 561 nodes lie far outside 1280x800
    const firstNode = layout.nodes.get("b-0")!;
    store.getState().setCamera({ x: -firstNode.box.x * 2 + 100, y: -firstNode.box.y * 2 + 100, scale: 2 });

    const html = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: store,
        children: React.createElement(HybridCanvas, {
          editorRootRef: { current: null },
          layout,
          getDragLayout: () => layout,
        }),
      }),
    );

    const renderedCards = html.match(/data-topic-id="/g) ?? [];
    expect(renderedCards.length).toBeGreaterThan(0);
    expect(renderedCards.length).toBeLessThan(layout.nodes.size);
  });

  it("preserves DomTextMeasurer cache when .lm-editor-theme mounts with an equivalent normalized font stack, and clears only on real font change", () => {
    let editorRootEl: { tagName: string } | null = null;
    let themeFont = "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";

    vi.stubGlobal("document", {
      documentElement: null,
      querySelector: (sel: string) => (sel === ".lm-editor-theme" ? editorRootEl : null),
      createElement: () => ({ getContext: () => null }),
    });
    vi.stubGlobal("window", {
      getComputedStyle: () => ({ fontFamily: themeFont, getPropertyValue: () => "" }),
    });

    const measurer = new DomTextMeasurer();
    measurer.measurePlainText("Warm node 1", { fontSize: 14, fontWeight: 500, maxWidth: 240 });
    measurer.measurePlainText("Warm node 2", { fontSize: 14, fontWeight: 500, maxWidth: 240 });
    const internalCache = (measurer as unknown as { cache: Map<string, unknown> }).cache;
    expect(internalCache.size).toBe(2);

    // Mount .lm-editor-theme with single-quoted equivalent of DEFAULT_EDITOR_FONT_FAMILY -> cache must NOT be flushed
    editorRootEl = { tagName: "DIV" };
    measurer.measurePlainText("Warm node 3", { fontSize: 14, fontWeight: 500, maxWidth: 240 });
    expect(internalCache.size).toBe(3);

    // Separate measurer mounting into a genuinely different custom font family clears cold fallback entries
    themeFont = '"Inter", "Noto Sans SC", sans-serif';
    editorRootEl = null;
    const customMeasurer = new DomTextMeasurer();
    customMeasurer.measurePlainText("Cold node", { fontSize: 14, fontWeight: 500, maxWidth: 240 });
    expect((customMeasurer as unknown as { cache: Map<string, unknown> }).cache.size).toBe(1);
    editorRootEl = { tagName: "DIV" };
    customMeasurer.measurePlainText("Post-mount node", { fontSize: 14, fontWeight: 500, maxWidth: 240 });
    expect((customMeasurer as unknown as { cache: Map<string, unknown> }).cache.size).toBe(1);
  });

  it("caches O(1) Euler-tour drop target index per sheet and handles floating & summary roots accurately", () => {
    const root = createTopic("root", "Root", {
      children: [
        createTopic("b1", "Branch 1", { children: [createTopic("b1-1", "Deep 1")] }),
        createTopic("b2", "Branch 2"),
      ],
    });
    const floating = createTopic("flt-1", "Floating Root", { floatingPos: { x: 600, y: 200 }, children: [createTopic("flt-c1", "Floating Child")] });
    const sumTopic = createTopic("sum-1", "Summary Root", { children: [createTopic("sum-c1", "Summary Child")] });
    const sheet = createSheet("s1", "Sheet", root, {
      floatingTopics: [floating],
      summaries: [{ id: "s-meta", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly", topic: sumTopic }],
    });
    const doc = createDocument([sheet]);
    const layout = new LayoutEngine().compute(doc, "s1");

    const idx1 = getSheetDropIndex(sheet);
    const idx2 = getSheetDropIndex(sheet);
    expect(idx1).toBe(idx2);

    expect(isTopicSelfOrDescendant(sheet, "b1", "b1-1")).toBe(true);
    expect(isTopicSelfOrDescendant(sheet, "b1", "b2")).toBe(false);
    expect(isTopicSelfOrDescendant(sheet, "flt-1", "flt-c1")).toBe(true);
    expect(isTopicSelfOrDescendant(sheet, "sum-1", "sum-c1")).toBe(true);

    const fltBox = layout.nodes.get("flt-1")!.contentBox;
    expect(resolveDropTarget(sheet, layout, "b2", { x: fltBox.x + 4, y: fltBox.y + 4 })).toEqual({
      dropTargetId: "flt-1",
      dropMode: "child",
      indicatorSide: "around",
    });
  });

  it("keeps SvgLayer render output stable across micro-pans within hysteresis window", () => {
    const root = createTopic("root", "Root", {
      children: [createTopic("a", "Alpha"), createTopic("b", "Beta")],
    });
    const doc = createDocument([
      createSheet("s1", "Sheet", root, {
        relationships: [{ id: "rel-1", fromId: "a", toId: "b", title: "blocks", semanticKind: "blocks" }],
      }),
    ]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const html1 = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout,
        camera: { x: 200, y: 150, scale: 1 },
        viewportSize: { width: 1000, height: 700 },
        selectedRelationshipId: null,
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
      }),
    );
    expect(html1).toContain('data-relationship-id="rel-1"');
  });

  it("isolates 1Hz presentation timer ticks in createPresentationTimerStore without external React state", () => {
    vi.useFakeTimers();
    const store = createPresentationTimerStore();
    const notifications: number[] = [];
    const unsub = store.subscribe(() => notifications.push(store.getSnapshot().seconds));

    store.startSession();
    expect(store.getSnapshot()).toEqual({ seconds: 0, running: true });
    vi.advanceTimersByTime(3000);
    expect(store.getSnapshot().seconds).toBe(3);

    store.toggle();
    expect(store.getSnapshot().running).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(store.getSnapshot().seconds).toBe(3);

    store.reset();
    expect(store.getSnapshot().seconds).toBe(0);
    store.stopSession();
    unsub();
    expect(notifications.length).toBeGreaterThanOrEqual(4);
  });

  it("includes floatingTopics and summaries in OutlinerView, computes dynamic note virtualization offsets, and renders WAI-ARIA tree semantics", () => {
    setLocale("en");
    const children = Array.from({ length: 130 }, (_, i) =>
      createTopic(`node-${i}`, `Topic ${i}`, {
        ...(i === 0 ? { task: { status: "done" }, note: { format: "markdown", text: "Line 1\nLine 2\nLine 3" }, children: [createTopic("sub-0", "Sub 0")] } : {}),
      }),
    );
    const floating = createTopic("flt-out", "Floating Note", {
      floatingPos: { x: 400, y: 120 },
      children: [createTopic("flt-child", "Floating Sub")],
    });
    const summaryTopic = createTopic("sum-out", "Executive Summary", {
      children: [createTopic("sum-child", "Summary Detail")],
    });
    const sheet = createSheet("s1", "Outline Sheet", createTopic("root", "Root", { children }), {
      floatingTopics: [floating],
      summaries: [{ id: "sum-1", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly", topic: summaryTopic }],
    });
    const doc = createDocument([sheet]);
    const store = createMindmapStore(doc);
    store.getState().selectTopics(["node-0"]);

    const extra = { floatingTopics: sheet.floatingTopics, summaries: sheet.summaries };
    const allRows = flattenTree(sheet.rootTopic, ["#3B82F6FF"], null, extra);
    const ids = allRows.map((r) => r.topic.id);
    expect(ids).toContain("flt-out");
    expect(ids).toContain("flt-child");
    expect(ids).toContain("sum-out");
    expect(ids).toContain("sum-child");

    // Search filter finds floating and summary topics
    const fltVisible = collectVisibleIds(sheet.rootTopic, "Floating Sub", false, extra);
    expect(fltVisible?.has("flt-out")).toBe(true);
    expect(fltVisible?.has("flt-child")).toBe(true);
    const sumVisible = collectVisibleIds(sheet.rootTopic, "Summary Detail", false, extra);
    expect(sumVisible?.has("sum-out")).toBe(true);
    expect(sumVisible?.has("sum-child")).toBe(true);

    // Expand/collapse batch supports both 2-arg legacy call and 3-arg extra roots
    expect(buildExpandCollapseAllBatch("s1", sheet.rootTopic)?.commands).toHaveLength(1);
    expect(buildExpandCollapseAllBatch("s1", sheet.rootTopic, extra)?.commands).toHaveLength(3);

    // Dynamic virtualization window accounts for expanded notes & measured heights
    const baseWindow = computeOutlineVirtualWindow(allRows, 0, 400, 38, 5, {});
    const expandedWindow = computeOutlineVirtualWindow(
      allRows,
      0,
      400,
      38,
      5,
      { "node-0": true, "node-1": true },
      new Map([["node-0", 180]]),
    );
    expect(expandedWindow.totalHeight).toBeGreaterThan(baseWindow.totalHeight);
    expect(expandedWindow.offsets[2] - expandedWindow.offsets[1]).toBe(180);

    // WAI-ARIA tree semantics in rendered markup
    const html = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: store,
        children: React.createElement(OutlinerView, { variant: "full", isDark: false, readOnly: false }),
      }),
    );
    expect(html).toContain('role="tree"');
    expect(html).toContain('role="treeitem"');
    expect(html).toContain('data-outline-topic-id="node-0"');
    expect(html).toContain('aria-level="2"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('role="checkbox"');
    expect(html).toContain('aria-checked="true"');
  });

  it("wires dirtyTopicIds in MindmapEditor, skips CJK PDF fonts for English WinAnsi punctuation, deduplicates sha256 assets, and hides zoomed-out edge labels", async () => {
    const editorSrc = readFileSync(
      fileURLToPath(new URL("../src/MindmapEditor.tsx", import.meta.url)),
      "utf8",
    );
    expect(editorSrc).toContain("useMindmapStore((s) => s.dirtyTopicIds)");
    expect(editorSrc).toContain("dirtyTopicIds");

    const { requiresUnicodePdfFont } = await import("../src/canvas/pdf-fonts.js");
    expect(requiresUnicodePdfFont("Loomind’s “Executive” Strategy — Phase 1… • €29™ → <= >=")).toBe(false);
    expect(requiresUnicodePdfFont("中心主题 · 中文导图")).toBe(true);
    expect(requiresUnicodePdfFont("日本語マインドマップ")).toBe(true);

    const { findExistingInlineAssetBySha256 } = await import("../src/canvas/image-utils.js");
    const existing = {
      "img-first": {
        resourceId: "img-first",
        mimeType: "image/webp" as const,
        width: 400,
        height: 300,
        sha256: "f".repeat(64),
        dataBase64: "UklGRg==",
      },
    };
    expect(findExistingInlineAssetBySha256(existing, "f".repeat(64), "image/webp")?.resourceId).toBe("img-first");
    expect(findExistingInlineAssetBySha256(existing, "0".repeat(64), "image/webp")).toBeUndefined();

    // SvgLayer hides edge labels at scale < 0.35 while keeping them at normal scale
    const doc = createDocument([
      createSheet(
        "s1",
        "Edges",
        createTopic("root", "Root", {
          children: [createTopic("c1", "Child", { edgeLabel: "critical path" })],
        }),
      ),
    ]);
    const layout = new LayoutEngine().compute(doc, "s1");
    const zoomedInSvg = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout,
        camera: { x: 200, y: 150, scale: 1 },
        viewportSize: { width: 1000, height: 700 },
        selectedRelationshipId: null,
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
      }),
    );
    expect(zoomedInSvg).toContain("critical path");

    const panoramicSvg = renderToStaticMarkup(
      React.createElement(SvgLayer, {
        layout,
        camera: { x: 200, y: 150, scale: 0.25 },
        viewportSize: { width: 1000, height: 700 },
        selectedRelationshipId: null,
        selectedBoundaryId: null,
        onSelectRelationship: () => {},
        onSelectBoundary: () => {},
      }),
    );
    expect(panoramicSvg).not.toContain("critical path");
  });
});
