import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createMindmapStore,
  createRichText,
  createSheet,
  createTopic,
  LayoutEngine,
  setLocale,
  SUPPORTED_LOCALES,
  type Locale,
  type MindmapBoundary,
  type MindmapRelationship,
} from "@loomind/core";
import { buildAiProposals } from "@loomind/ai";
import {
  getMultiSelectRecolorSwatches,
  restoreTopicDomFocus,
} from "../src/canvas/craft-helpers.js";
import {
  BoundaryEditPopover,
  RelationshipEditPopover,
} from "../src/canvas/DecorationEditPopover.js";
import { Minimap } from "../src/canvas/Minimap.js";
import {
  advanceSpatialDiffLocateIndex,
  SpatialDiffBar,
} from "../src/canvas/SpatialDiffLayer.js";
import { TopicCard } from "../src/canvas/TopicCard.js";
import { TopicQuickPill } from "../src/canvas/TopicQuickPill.js";
import { resolveRetryExplicitAction } from "../src/chrome/ai-intent-helpers.js";
import { shouldHandleCommandKShortcut } from "../src/chrome/CommandK.js";
import {
  computeContextMenuNextIndex,
  ContextMenu,
} from "../src/chrome/ContextMenu.js";
import { EvidenceDrawer } from "../src/chrome/EvidenceDrawer.js";
import { SheetBar } from "../src/chrome/SheetBar.js";
import { ShortcutsHelp } from "../src/chrome/ShortcutsHelp.js";
import { TopToolbar } from "../src/chrome/TopToolbar.js";
import { MindmapStoreContext } from "../src/context.js";
import {
  ensureEditorLocale,
  getEditorMessages,
  isEditorLocaleLoaded,
} from "../src/i18n.js";
import { shouldHandleEditorScopedShortcut } from "../src/MindmapEditor.js";
import { OutlinerView } from "../src/outline/OutlinerView.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setLocale("zh");
});

describe("Editor UX, Perf & SDK quick wins", () => {
  it("keeps zh/en synchronous and dynamically loads non-default locale bundles with safe sync fallback", async () => {
    expect(isEditorLocaleLoaded("zh")).toBe(true);
    expect(isEditorLocaleLoaded("en")).toBe(true);

    // Non-default locale starts unloaded, safely falls back synchronously, then resolves localized bundle
    const targetLocale: Locale = "ja";
    const wasLoadedInitially = isEditorLocaleLoaded(targetLocale);
    const syncFallback = getEditorMessages(targetLocale);
    expect(syncFallback.toolbar.export).toBeTruthy();
    if (!wasLoadedInitially) {
      expect(syncFallback.toolbar.export).toBe(getEditorMessages("en").toolbar.export);
    }

    const loadedJa = await ensureEditorLocale("ja");
    expect(isEditorLocaleLoaded("ja")).toBe(true);
    expect(loadedJa.toolbar.export).not.toBe(getEditorMessages("en").toolbar.export);
    expect(getEditorMessages("ja")).toBe(loadedJa);

    // Every supported locale loads cleanly with complete pitch overrides and canvas strings
    const allLoaded = await Promise.all(
      SUPPORTED_LOCALES.map(async (loc) => ({
        loc,
        msgs: await ensureEditorLocale(loc),
      })),
    );
    for (const { loc, msgs } of allLoaded) {
      expect(isEditorLocaleLoaded(loc)).toBe(true);
      expect(msgs.toolbar.export, `${loc}.toolbar.export`).toBeTruthy();
      expect(msgs.canvas.semanticKinds.depends, `${loc}.semanticKinds.depends`).toBeTruthy();
      expect(msgs.topic.code, `${loc}.topic.code`).toBeTruthy();
      expect(msgs.topic.clearFormatting, `${loc}.topic.clearFormatting`).toBeTruthy();
      expect(msgs.pitch.exportReadinessTitle, `${loc}.pitch.exportReadinessTitle`).toBeTruthy();
    }
  });

  it("lazy-loads CommandK and pptx-export rather than bundling them statically", () => {
    const editorSrc = readFileSync(
      fileURLToPath(new URL("../src/MindmapEditor.tsx", import.meta.url)),
      "utf8",
    );
    const exportModalSrc = readFileSync(
      fileURLToPath(new URL("../src/chrome/ExportModal.tsx", import.meta.url)),
      "utf8",
    );
    const pitchOverlaySrc = readFileSync(
      fileURLToPath(new URL("../src/pitch/PitchOverlay.tsx", import.meta.url)),
      "utf8",
    );

    expect(editorSrc).toContain('import("./chrome/CommandK.js")');
    expect(editorSrc).not.toMatch(/^\s*import\s+.*from\s+["']\.\/chrome\/CommandK\.js["']/m);

    expect(exportModalSrc).toContain('import("../pitch/pptx-export.js")');
    expect(exportModalSrc).not.toMatch(/^\s*import\s+.*from\s+["']\.\.\/pitch\/pptx-export\.js["']/m);

    expect(pitchOverlaySrc).toContain('import("./pptx-export.js")');
    expect(pitchOverlaySrc).not.toMatch(/^\s*import\s+.*from\s+["']\.\/pptx-export\.js["']/m);
  });

  it("restores DOM focus to a topic card safely and provides theme-aware recolor swatches", () => {
    const focus = vi.fn();
    const querySelector = vi.fn().mockReturnValue({ focus });
    const fakeContainer = { querySelector } as unknown as HTMLElement;

    restoreTopicDomFocus(fakeContainer, "topic-42");
    expect(querySelector).toHaveBeenCalledWith('[data-topic-id="topic-42"]');
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });

    // Handles null/empty safely without throwing
    expect(() => restoreTopicDomFocus(null, "topic-42")).not.toThrow();
    expect(() => restoreTopicDomFocus(fakeContainer, null)).not.toThrow();

    const lightSwatches = getMultiSelectRecolorSwatches(false);
    const darkSwatches = getMultiSelectRecolorSwatches(true);
    expect(lightSwatches.length).toBeGreaterThanOrEqual(5);
    expect(darkSwatches.length).toBe(lightSwatches.length);
    expect(lightSwatches[0].fillColor).not.toBe(darkSwatches[0].fillColor);
  });

  it("preserves non-chat explicit AI actions on retry instead of downgrading to chat", () => {
    expect(resolveRetryExplicitAction("generate_map")).toBe("generate_map");
    expect(resolveRetryExplicitAction("expand")).toBe("expand");
    expect(resolveRetryExplicitAction("tasks")).toBe("tasks");
    expect(resolveRetryExplicitAction("summarize")).toBe("summarize");
    expect(resolveRetryExplicitAction("elaborateNote")).toBe("elaborateNote");
    expect(resolveRetryExplicitAction("cluster")).toBe("cluster");
    expect(resolveRetryExplicitAction("restyle")).toBe("restyle");
    expect(resolveRetryExplicitAction("critique")).toBe("critique");

    expect(resolveRetryExplicitAction("chat")).toBeUndefined();
    expect(resolveRetryExplicitAction(undefined)).toBeUndefined();
    expect(resolveRetryExplicitAction("unknown_action")).toBeUndefined();
  });

  it("cycles SpatialDiffBar Locate across all pending proposals and displays 1/N indicator", () => {
    expect(advanceSpatialDiffLocateIndex(null, 0)).toBe(-1);
    expect(advanceSpatialDiffLocateIndex(null, 3)).toBe(0);
    expect(advanceSpatialDiffLocateIndex(0, 3)).toBe(1);
    expect(advanceSpatialDiffLocateIndex(1, 3)).toBe(2);
    expect(advanceSpatialDiffLocateIndex(2, 3)).toBe(0);

    const a = createTopic("a", "Alpha");
    const b = createTopic("b", "Beta");
    const root = createTopic("root", "Root", { children: [a, b] });
    const doc = createDocument([createSheet("s1", "Sheet", root)]);
    const proposals = buildAiProposals(doc, "s1", [
      { kind: "setTitle", targetTopicId: "a", title: "Alpha v2" },
      { kind: "setTitle", targetTopicId: "b", title: "Beta v2" },
    ]);

    const barHtml = renderToStaticMarkup(
      React.createElement(SpatialDiffBar, {
        proposals,
        isDark: false,
        onFocusTopic: () => {},
        onAcceptAll: () => {},
        onRejectAll: () => {},
      }),
    );
    expect(barHtml).toContain("1/2");
  });

  it("computes ContextMenu keyboard navigation indices and renders role='menuitem'", () => {
    expect(computeContextMenuNextIndex(-1, 4, "ArrowDown")).toBe(0);
    expect(computeContextMenuNextIndex(0, 4, "ArrowDown")).toBe(1);
    expect(computeContextMenuNextIndex(3, 4, "ArrowDown")).toBe(0);
    expect(computeContextMenuNextIndex(-1, 4, "ArrowUp")).toBe(3);
    expect(computeContextMenuNextIndex(0, 4, "ArrowUp")).toBe(3);
    expect(computeContextMenuNextIndex(2, 4, "Home")).toBe(0);
    expect(computeContextMenuNextIndex(1, 4, "End")).toBe(3);
    expect(computeContextMenuNextIndex(0, 0, "ArrowDown")).toBeNull();

    const menuDoc = createDocument([
      createSheet("s1", "Sheet", createTopic("root", "Root", { children: [createTopic("c1", "Child 1")] })),
    ]);
    const menuStore = createMindmapStore(menuDoc);

    const html = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: menuStore,
        children: React.createElement(ContextMenu, {
          menu: { topicId: "c1", x: 100, y: 100 },
          isDark: false,
          onDetach: () => {},
          onClose: () => {},
          onOpenAiForTopic: () => {},
          onRunAiActionForTopic: () => {},
        }),
      }),
    );
    expect(html).toContain('role="menu"');
    expect(html).toContain('role="menuitem"');
  });

  it("scopes editor and CommandK keyboard shortcuts cleanly in multi-instance host pages", () => {
    const insideEl = {} as HTMLElement;
    const outsideEl = {} as HTMLElement;
    const bodyEl = {} as HTMLElement;
    const docEl = {} as HTMLElement;
    const editorRoot = {
      contains: (node: unknown) => node === insideEl,
    } as unknown as HTMLElement;

    // Focused inside this editor -> true even with 2 editors on the page
    vi.stubGlobal("document", {
      activeElement: insideEl,
      body: bodyEl,
      documentElement: docEl,
      querySelectorAll: () => [{}, {}],
    });
    expect(shouldHandleEditorScopedShortcut(editorRoot)).toBe(true);
    expect(shouldHandleCommandKShortcut(editorRoot)).toBe(true);

    // Focused in another widget/editor -> false
    vi.stubGlobal("document", {
      activeElement: outsideEl,
      body: bodyEl,
      documentElement: docEl,
      querySelectorAll: () => [{}],
    });
    expect(shouldHandleEditorScopedShortcut(editorRoot)).toBe(false);
    expect(shouldHandleCommandKShortcut(editorRoot)).toBe(false);

    // Body focus with single editor -> true; with two editors -> false
    vi.stubGlobal("document", {
      activeElement: bodyEl,
      body: bodyEl,
      documentElement: docEl,
      querySelectorAll: () => [{}],
    });
    expect(shouldHandleEditorScopedShortcut(editorRoot)).toBe(true);
    expect(shouldHandleCommandKShortcut(editorRoot)).toBe(true);

    vi.stubGlobal("document", {
      activeElement: bodyEl,
      body: bodyEl,
      documentElement: docEl,
      querySelectorAll: () => [{}, {}],
    });
    expect(shouldHandleEditorScopedShortcut(editorRoot)).toBe(false);
    expect(shouldHandleCommandKShortcut(editorRoot)).toBe(false);
  });

  it("renders accessible labels, absolute embedded overlays, touch-visible actions, and decoration popovers", () => {
    const c1 = createTopic("c1", "Child 1", {
      callout: { id: "cal1", title: createRichText("Callout note") },
      provenance: { origin: "ai", citations: [] },
    });
    const c2 = createTopic("c2", "Child 2");
    const root = createTopic("root", "Root", { children: [c1, c2] });
    const rel: MindmapRelationship = {
      id: "rel1",
      fromId: "c1",
      toId: "c2",
      title: "depends on",
      semanticKind: "depends",
      style: { dash: "dashed" },
    };
    const bnd: MindmapBoundary = {
      id: "bnd1",
      target: { kind: "subtree", topicId: "c1" },
      title: "Core Group",
      shape: "rounded",
    };
    const sheet1 = createSheet("s1", "Sheet 1", root, {
      relationships: [rel],
      boundaries: [bnd],
    });
    const sheet2 = createSheet("s2", "Sheet 2", createTopic("r2", "Root 2"));
    const doc = createDocument([sheet1, sheet2]);
    const layout = new LayoutEngine().compute(doc);
    const store = createMindmapStore(doc);
    const viewportRef = { current: null };

    // Minimap SVG has accessible role + aria-label when open
    // Note: zustand v5's useStore reads getInitialState() during React SSR, so pass a store snapshot with minimapOpen=true
    const openMinimapStore = {
      ...store,
      getState: () => ({ ...store.getState(), minimapOpen: true }),
      getInitialState: () => ({ ...store.getInitialState(), minimapOpen: true }),
    };
    const minimapHtml = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: openMinimapStore,
        children: React.createElement(Minimap, {
          layout,
          appearance: "light",
          viewportRef,
        }),
      }),
    );
    expect(minimapHtml).toContain('role="img"');
    expect(minimapHtml).toContain('aria-label="小地图"');

    // SheetBar icon buttons have aria-labels and remove sheet button is touch-visible
    const sheetBarHtml = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: store,
        children: React.createElement(SheetBar, {
          isDark: false,
          readOnly: false,
          layout,
          viewportRef,
        }),
      }),
    );
    expect(sheetBarHtml).toContain('aria-label="新建画布"');
    expect(sheetBarHtml).toContain('aria-label="缩小 (Ctrl+-)"');
    expect(sheetBarHtml).toContain('aria-label="放大 (Ctrl+=)"');
    expect(sheetBarHtml).toContain('aria-label="适应画布 (Ctrl+0)"');
    expect(sheetBarHtml).toContain("[@media(hover:none)]:opacity-100");

    // TopToolbar icon-only buttons have aria-labels, uses container queries without horizontal scrollbars, and Exit Zen uses absolute positioning
    const toolbarHtml = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: store,
        children: React.createElement(TopToolbar, {
          isDark: false,
          accountControl: React.createElement("div", { className: "host-nav" }, "Host"),
          onToggleAi: () => {},
          onToggleOutlineSidebar: () => {},
        }),
      }),
    );
    expect(toolbarHtml).toContain('aria-label="撤销 (Ctrl+Z)"');
    expect(toolbarHtml).toContain('aria-label="重做 (Ctrl+Shift+Z)"');
    expect(toolbarHtml).toContain('aria-label="禅模式"');
    expect(toolbarHtml).toContain("@container/toolbar");
    expect(toolbarHtml).toContain("md:@[880px]/toolbar:shrink");
    expect(toolbarHtml).not.toContain("overflow-x-auto");

    const zenStore = {
      ...store,
      getState: () => ({ ...store.getState(), zenMode: true }),
      getInitialState: () => ({ ...store.getInitialState(), zenMode: true }),
    };
    const zenToolbarHtml = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: zenStore,
        children: React.createElement(TopToolbar, { isDark: false }),
      }),
    );
    expect(zenToolbarHtml).toContain("absolute right-4 top-3");
    expect(zenToolbarHtml).not.toContain("fixed right-4 top-3");

    // ShortcutsHelp has aria-label
    const shortcutsHtml = renderToStaticMarkup(
      React.createElement(ShortcutsHelp, { isDark: false }),
    );
    expect(shortcutsHtml).toContain('aria-label="快捷键指南"');

    // EvidenceDrawer uses absolute positioning (scoped to MindmapEditor container)
    const evidenceHtml = renderToStaticMarkup(
      React.createElement(EvidenceDrawer, {
        topic: c1,
        isDark: false,
        readOnly: false,
        onClose: () => {},
      }),
    );
    expect(evidenceHtml).toContain("absolute right-3 top-14");
    expect(evidenceHtml).not.toContain("fixed right-3 top-14");

    // TopicCard callout delete button is touch-visible
    const cardHtml = renderToStaticMarkup(
      React.createElement(TopicCard, {
        topic: c1,
        layoutNode: layout.nodes.get("c1")!,
        selected: false,
        editing: false,
        readOnly: false,
        lodLow: false,
        onSelect: () => {},
        onStartEdit: () => {},
        onCommitEdit: () => {},
        onCancelEdit: () => {},
        onToggleCollapse: () => {},
        onToggleTask: () => {},
        onStartDrag: () => {},
        onStartResizeWidth: () => {},
        onContextMenu: () => {},
        onUpdateCallout: () => {},
      }),
    );
    expect(cardHtml).toContain("[@media(hover:none)]:opacity-100");

    // Relationship & Boundary inline edit popovers render title, semanticKind/shape, lineStyle, delete
    const relPopoverHtml = renderToStaticMarkup(
      React.createElement(RelationshipEditPopover, {
        relationship: rel,
        layoutRelationship: layout.relationships[0],
        camera: { x: 0, y: 0, scale: 1 },
        viewportSize: { width: 1000, height: 700 },
        onUpdate: () => {},
        onDelete: () => {},
        onClose: () => {},
      }),
    );
    expect(relPopoverHtml).toContain('data-decoration-popover="relationship"');
    expect(relPopoverHtml).toContain('value="depends on"');
    expect(relPopoverHtml).toContain("依赖");
    expect(relPopoverHtml).toContain("虚线");
    expect(relPopoverHtml).toContain('aria-label="删除联系"');

    const bndPopoverHtml = renderToStaticMarkup(
      React.createElement(BoundaryEditPopover, {
        boundary: bnd,
        layoutBoundary: layout.boundaries[0],
        camera: { x: 0, y: 0, scale: 1 },
        viewportSize: { width: 1000, height: 700 },
        onUpdate: () => {},
        onDelete: () => {},
        onClose: () => {},
      }),
    );
    expect(bndPopoverHtml).toContain('data-decoration-popover="boundary"');
    expect(bndPopoverHtml).toContain('value="Core Group"');
    expect(bndPopoverHtml).toContain("云朵");
    expect(bndPopoverHtml).toContain('aria-label="删除外框"');
  });

  it("keeps .editor-start-hint above CanvasDock and hides quick pill during pan/zoom in styles.css", () => {
    const cssSource = readFileSync(
      fileURLToPath(new URL("../src/styles.css", import.meta.url)),
      "utf8",
    );
    expect(cssSource).toContain("bottom: 64px;");
    expect(cssSource).toContain("bottom: 72px;");
    expect(cssSource).toContain(".is-interacting [data-topic-quick-pill]");

    const packagesDoc = readFileSync(
      fileURLToPath(new URL("../../../docs/PACKAGES.md", import.meta.url)),
      "utf8",
    );
    expect(packagesDoc).toContain(".lm-editor-theme");
    expect(packagesDoc).not.toContain("包含用到的工具类和全局 Preflight 重置");
  });

  it("truncates long provenance badges, honors custom callout styles, renders distinct task states, and anchors TopicQuickPill above callouts", () => {
    const longLocator = "第3-5章：竞争、垄断与持久优势";
    const citedWithCallout = createTopic("c1", "护城河：创造价值，也留住价值", {
      task: { status: "in_progress" },
      callout: {
        id: "co-1",
        title: createRichText("这条批注明显比下方主题卡片宽得多，用来验证卡片居中与样式生效。"),
        style: {
          fillColor: "#DBEAFEFF",
          strokeColor: "#3B82F6FF",
          textColor: "#1E3A8AFF",
        },
      },
      provenance: {
        origin: "source",
        citations: [
          {
            id: "cit-1",
            sourceName: "《从0到1》",
            sourceKind: "text",
            locator: longLocator,
          },
          { id: "cit-2", sourceName: "补充笔记", sourceKind: "text", page: 88 },
        ],
      },
    });
    const blocked = createTopic("c2", "阻塞项", { task: { status: "blocked" } });
    const root = createTopic("root", "Root", { children: [citedWithCallout, blocked] });
    const doc = createDocument([createSheet("s1", "Sheet", root)]);
    const layout = new LayoutEngine().compute(doc);
    const node1 = layout.nodes.get("c1")!;
    const node2 = layout.nodes.get("c2")!;

    const baseHandlers = {
      selected: false,
      editing: false,
      readOnly: false,
      lodLow: false,
      onSelect: () => {},
      onStartEdit: () => {},
      onCommitEdit: () => {},
      onCancelEdit: () => {},
      onToggleCollapse: () => {},
      onToggleTask: () => {},
      onStartDrag: () => {},
      onStartResizeWidth: () => {},
      onContextMenu: () => {},
      onUpdateCallout: () => {},
    };

    const card1Html = renderToStaticMarkup(
      React.createElement(TopicCard, { ...baseHandlers, topic: citedWithCallout, layoutNode: node1 }),
    );
    expect(card1Html).toContain('data-evidence-badge="true"');
    expect(card1Html).toContain("max-width:130px");
    expect(card1Html).toContain("truncate");
    expect(card1Html).toContain("+1");
    expect(card1Html).toContain(longLocator);
    expect(card1Html).toContain('data-task-status="in_progress"');
    expect(card1Html).toContain('data-topic-callout="true"');
    expect(card1Html).toContain("rgb(219, 234, 254)");
    expect(card1Html).toContain("rgb(30, 58, 138)");

    const card2Html = renderToStaticMarkup(
      React.createElement(TopicCard, { ...baseHandlers, topic: blocked, layoutNode: node2 }),
    );
    expect(card2Html).toContain('data-task-status="blocked"');
    expect(card2Html).toContain("border-red-500");

    // Short card with wider callout gets positive margin-left to align card under callout center
    const narrowTopic = createTopic("c3", "短卡", {
      callout: {
        id: "co-3",
        title: createRichText("这条批注明显比下方主题卡片宽得多，用来验证卡片居中对齐。"),
      },
    });
    const narrowDoc = createDocument([createSheet("s2", "Narrow", createTopic("r", "Root", { children: [narrowTopic] }))]);
    const narrowLayout = new LayoutEngine().compute(narrowDoc);
    const narrowNode = narrowLayout.nodes.get("c3")!;
    const expectedOffset = narrowNode.contentBox.x - narrowNode.box.x;
    expect(expectedOffset).toBeGreaterThan(0);
    const narrowHtml = renderToStaticMarkup(
      React.createElement(TopicCard, { ...baseHandlers, topic: narrowTopic, layoutNode: narrowNode }),
    );
    expect(narrowHtml).toContain(`margin-left:${expectedOffset}px`);

    // TopicQuickPill anchors above calloutBox.y rather than contentBox.y
    const pillHtml = renderToStaticMarkup(
      React.createElement(TopicQuickPill, {
        topic: citedWithCallout,
        layoutNode: node1,
        spatialIndex: layout.spatialIndex,
        dockInset: 0,
        camera: { x: 400, y: 300, scale: 1 },
        viewportSize: { width: 1200, height: 800 },
        isDark: false,
        onAddChild: () => {},
        onToggleTask: () => {},
        onOpenNote: () => {},
        onOpenMoreMenu: () => {},
      }),
    );
    const topMatch = pillHtml.match(/top:([-\d.]+)px/);
    expect(topMatch).not.toBeNull();
    const pillTop = Number(topMatch![1]);
    const calloutScreenTop = node1.calloutBox!.y + 300;
    expect(pillTop + 40).toBeLessThanOrEqual(calloutScreenTop);

    // EvidenceDrawer truncates long citation locators cleanly
    const drawerHtml = renderToStaticMarkup(
      React.createElement(EvidenceDrawer, {
        topic: citedWithCallout,
        isDark: false,
        readOnly: false,
        onClose: () => {},
      }),
    );
    expect(drawerHtml).toContain("max-w-[55%]");
    expect(drawerHtml).toContain(`title="${longLocator}"`);
  });

  it("virtualizes large OutlinerView lists (>120 rows) while preserving total topic count", () => {
    const children = Array.from({ length: 200 }, (_, i) => createTopic(`item-${i}`, `Outline Node ${i}`));
    const doc = createDocument([createSheet("s1", "Large", createTopic("root", "Root Topic", { children }))]);
    const store = createMindmapStore(doc);

    const html = renderToStaticMarkup(
      React.createElement(MindmapStoreContext.Provider, {
        value: store,
        children: React.createElement(OutlinerView, { variant: "sidebar", isDark: false }),
      }),
    );

    expect(html).toContain('data-outline-virtualized="true"');
    expect(html).toContain("Outline Node 0");
    // Distant row beyond initial viewport + overscan is not mounted into the DOM
    expect(html).not.toContain("Outline Node 199");
  });
});
