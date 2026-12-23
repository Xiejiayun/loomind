import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  GripVertical,
  HelpCircle,
  ListChecks,
  Maximize2,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  createRichText,
  findTopicLocation,
  generateId,
  applyThemePatch,
  getThemePalette,
  richTextToPlainText,
  updateRichTextPlainText,
  type MindmapTopic,
} from "@loomind/core";
import { PendingInlineEdit, useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { isImeComposingEvent } from "../chrome/input-guards.js";

export interface OutlinerViewProps {
  isDark?: boolean;
  variant?: "full" | "sidebar";
  readOnly?: boolean;
  filterInputRef?: React.Ref<HTMLInputElement>;
  onSelectTopic?: (topicId: string) => void;
  onExpandFullscreen?: () => void;
  onClose?: () => void;
}

export interface FlatOutlineRow {
  topic: MindmapTopic;
  depth: number;
  parentId: string | null;
  branchColor: string | null;
  hiddenDescendantCount: number;
  isFloatingRoot?: boolean;
  isSummaryRoot?: boolean;
}

function countDescendants(topic: MindmapTopic): number {
  let count = 0;
  for (const child of topic.children) {
    count += 1 + countDescendants(child);
  }
  return count;
}

export interface OutlineExtraRoots {
  floatingTopics?: readonly MindmapTopic[];
  summaries?: ReadonlyArray<{ parentId: string; topic: MindmapTopic }>;
}

export function collectVisibleIds(
  root: MindmapTopic,
  query: string,
  tasksOnly: boolean,
  extra?: OutlineExtraRoots,
): Set<string> | null {
  const q = query.trim().toLowerCase();
  if (!q && !tasksOnly) return null;

  const visible = new Set<string>();
  const walk = (topic: MindmapTopic): boolean => {
    const title = richTextToPlainText(topic.title).toLowerCase();
    const note = (topic.note?.text ?? "").toLowerCase();
    const labels = (topic.labels ?? []).join(" ").toLowerCase();
    const textOk = !q || title.includes(q) || note.includes(q) || labels.includes(q);
    const taskOk = !tasksOnly || Boolean(topic.task);
    const selfMatch = textOk && taskOk;

    let childMatch = false;
    for (const c of topic.children) {
      if (walk(c)) childMatch = true;
    }

    if (selfMatch || childMatch) {
      visible.add(topic.id);
      return true;
    }
    return false;
  };

  walk(root);
  visible.add(root.id);
  for (const flt of extra?.floatingTopics ?? []) {
    walk(flt);
  }
  for (const sum of extra?.summaries ?? []) {
    walk(sum.topic);
  }
  return visible;
}

export function flattenTree(
  root: MindmapTopic,
  branchColors: string[],
  visibleIds: Set<string> | null,
  extra?: OutlineExtraRoots,
): FlatOutlineRow[] {
  const rows: FlatOutlineRow[] = [];
  const summariesByParent = new Map<string, MindmapTopic[]>();
  const renderedSummaryIds = new Set<string>();
  for (const sum of extra?.summaries ?? []) {
    const list = summariesByParent.get(sum.parentId);
    if (list) list.push(sum.topic);
    else summariesByParent.set(sum.parentId, [sum.topic]);
  }

  const walk = (
    t: MindmapTopic,
    depth: number,
    parentId: string | null,
    branchColor: string | null,
    flags?: { isFloatingRoot?: boolean; isSummaryRoot?: boolean },
  ) => {
    if (visibleIds && !visibleIds.has(t.id)) return;
    const forceExpand = Boolean(visibleIds);
    const collapsed = !forceExpand && Boolean(t.collapsed);
    rows.push({
      topic: t,
      depth,
      parentId,
      branchColor,
      hiddenDescendantCount: collapsed ? countDescendants(t) : 0,
      ...(flags?.isFloatingRoot ? { isFloatingRoot: true } : {}),
      ...(flags?.isSummaryRoot ? { isSummaryRoot: true } : {}),
    });
    if (!collapsed) {
      for (let i = 0; i < t.children.length; i++) {
        const c = t.children[i];
        const nextColor =
          depth === 0
            ? branchColors[i % Math.max(1, branchColors.length)] ?? null
            : branchColor;
        walk(c, depth + 1, t.id, nextColor);
      }
      const attachedSummaries = summariesByParent.get(t.id);
      if (attachedSummaries) {
        for (let i = 0; i < attachedSummaries.length; i++) {
          const sumTopic = attachedSummaries[i];
          renderedSummaryIds.add(sumTopic.id);
          walk(sumTopic, depth + 1, t.id, branchColor, { isSummaryRoot: true });
        }
      }
    }
  };
  walk(root, 0, null, null);

  const floating = extra?.floatingTopics ?? [];
  for (let i = 0; i < floating.length; i++) {
    const flt = floating[i];
    const color = branchColors[(root.children.length + i) % Math.max(1, branchColors.length)] ?? null;
    walk(flt, 1, null, color, { isFloatingRoot: true });
  }

  for (const sum of extra?.summaries ?? []) {
    if (!renderedSummaryIds.has(sum.topic.id)) {
      walk(sum.topic, 1, null, null, { isSummaryRoot: true });
    }
  }

  return rows;
}

function collectCollapsibleTopics(
  root: MindmapTopic,
  extra?: OutlineExtraRoots,
): { topics: Array<{ id: string; collapsed: boolean }>; anyExpanded: boolean } {
  const topics: Array<{ id: string; collapsed: boolean }> = [];
  let anyExpanded = false;
  const walk = (t: MindmapTopic, depth: number) => {
    if (depth > 0 && t.children.length > 0) {
      const collapsed = Boolean(t.collapsed);
      topics.push({ id: t.id, collapsed });
      if (!collapsed) anyExpanded = true;
    }
    for (const c of t.children) walk(c, depth + 1);
  };
  walk(root, 0);
  for (const flt of extra?.floatingTopics ?? []) {
    walk(flt, 1);
  }
  for (const sum of extra?.summaries ?? []) {
    walk(sum.topic, 1);
  }
  return { topics, anyExpanded };
}

export function buildExpandCollapseAllBatch(
  sheetId: string,
  root: MindmapTopic,
  extra?: OutlineExtraRoots,
): Extract<import("@loomind/core").MindmapCommand, { type: "batch" }> | null {
  const { topics, anyExpanded } = collectCollapsibleTopics(root, extra);
  const targetCollapsed = anyExpanded;
  const toUpdate = topics.filter((item) => item.collapsed !== targetCollapsed);
  if (toUpdate.length === 0) return null;
  return {
    type: "batch",
    commands: toUpdate.map((item) => ({
      type: "topic/toggleCollapse" as const,
      sheetId,
      topicId: item.id,
      collapsed: targetCollapsed,
    })),
  };
}

const EXPANDED_NOTE_EXTRA_HEIGHT = 68;

export function computeOutlineVirtualWindow(
  rows: readonly FlatOutlineRow[],
  scrollTop: number,
  viewportHeight: number,
  baseRowHeight: number,
  overscanRows: number,
  openNoteIds: Readonly<Record<string, boolean>>,
  measuredHeights?: ReadonlyMap<string, number>,
): { startIdx: number; endIdx: number; topSpacerPx: number; bottomSpacerPx: number; offsets: number[]; totalHeight: number } {
  const n = rows.length;
  const offsets = new Array<number>(n + 1);
  offsets[0] = 0;
  for (let i = 0; i < n; i++) {
    const id = rows[i].topic.id;
    const measured = measuredHeights?.get(id);
    const estimated =
      measured && measured > 0
        ? measured
        : baseRowHeight + (openNoteIds[id] ? EXPANDED_NOTE_EXTRA_HEIGHT : 0);
    offsets[i + 1] = offsets[i] + estimated;
  }
  const totalHeight = offsets[n];
  if (n === 0) {
    return { startIdx: 0, endIdx: 0, topSpacerPx: 0, bottomSpacerPx: 0, offsets, totalHeight: 0 };
  }

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= scrollTop) lo = mid + 1;
    else hi = mid;
  }
  const startIdx = Math.max(0, lo - overscanRows);

  const bottomTarget = scrollTop + Math.max(baseRowHeight, viewportHeight);
  let endLo = lo;
  let endHi = n;
  while (endLo < endHi) {
    const mid = (endLo + endHi) >> 1;
    if (offsets[mid] < bottomTarget) endLo = mid + 1;
    else endHi = mid;
  }
  const endIdx = Math.min(n, endLo + overscanRows);

  return {
    startIdx,
    endIdx,
    topSpacerPx: offsets[startIdx],
    bottomSpacerPx: Math.max(0, totalHeight - offsets[endIdx]),
    offsets,
    totalHeight,
  };
}

export const OutlinerView: React.FC<OutlinerViewProps> = ({
  isDark = false,
  variant = "full",
  readOnly = false,
  filterInputRef,
  onSelectTopic,
  onExpandFullscreen,
  onClose,
}) => {
  const doc = useMindmapStore((s) => s.doc);
  const selectedTopicIds = useMindmapStore((s) => s.selectedTopicIds);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const { t } = useEditorI18n();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [tasksOnly, setTasksOnly] = useState(false);
  const [openNoteIds, setOpenNoteIds] = useState<Record<string, boolean>>({});
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());
  const [measuredVersion, setMeasuredVersion] = useState(0);

  const handleMeasureRowHeight = useCallback((topicId: string, height: number | null) => {
    const map = measuredHeightsRef.current;
    if (height === null || height <= 0) {
      if (map.delete(topicId)) {
        setMeasuredVersion((v) => v + 1);
      }
      return;
    }
    const rounded = Math.round(height);
    const prev = map.get(topicId);
    if (prev === undefined || Math.abs(prev - rounded) >= 2) {
      map.set(topicId, rounded);
      setMeasuredVersion((v) => v + 1);
    }
  }, []);

  const sheet = useMemo(
    () => doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0],
    [doc],
  );
  const branchColors = useMemo(() => {
    const theme = applyThemePatch(doc.theme, sheet.theme);
    const { branches } = getThemePalette(theme, isDark ? "dark" : "light");
    return theme.rainbowBranches ? branches : branches.slice(0, 1);
  }, [doc.theme, sheet.theme, isDark]);
  const extraRoots = useMemo<OutlineExtraRoots>(
    () => ({
      floatingTopics: sheet.floatingTopics,
      summaries: sheet.summaries,
    }),
    [sheet.floatingTopics, sheet.summaries],
  );
  const visibleIds = useMemo(
    () => collectVisibleIds(sheet.rootTopic, searchQuery, tasksOnly, extraRoots),
    [sheet.rootTopic, searchQuery, tasksOnly, extraRoots],
  );
  const rows = useMemo(
    () => flattenTree(sheet.rootTopic, branchColors, visibleIds, extraRoots),
    [sheet.rootTopic, branchColors, visibleIds, extraRoots],
  );
  const { topics: collapsibleTopics, anyExpanded } = useMemo(
    () => collectCollapsibleTopics(sheet.rootTopic, extraRoots),
    [sheet.rootTopic, extraRoots],
  );
  const deletedSet = useMemo(() => new Set(doc.deletedIds), [doc.deletedIds]);
  const selectedSet = useMemo(() => new Set(selectedTopicIds), [selectedTopicIds]);
  const rowIds = useMemo(() => rows.map((r) => r.topic.id), [rows]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const isSidebar = variant === "sidebar";
  const indentStep = isSidebar ? 16 : 24;

  // Scroll virtualization for large maps (>120 rows) so 3,000-node outlines stay 60fps
  const VIRTUAL_THRESHOLD = 120;
  const ESTIMATED_ROW_HEIGHT = isSidebar ? 30 : 38;
  const OVERSCAN_ROWS = 18;
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollWindow, setScrollWindow] = useState<{ top: number; height: number }>({ top: 0, height: 720 });
  const virtualized = rows.length > VIRTUAL_THRESHOLD;

  useEffect(() => {
    if (!virtualized) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const sync = () => {
      const nextTop = el.scrollTop;
      const nextHeight = el.clientHeight || 720;
      setScrollWindow((prev) =>
        Math.abs(prev.top - nextTop) < ESTIMATED_ROW_HEIGHT && prev.height === nextHeight
          ? prev
          : { top: nextTop, height: nextHeight },
      );
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(sync);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener("scroll", sync);
      ro?.disconnect();
    };
  }, [virtualized, ESTIMATED_ROW_HEIGHT]);

  const virtualMetrics = useMemo(() => {
    void measuredVersion;
    if (!virtualized) {
      return {
        visibleRows: rows,
        topSpacerPx: 0,
        bottomSpacerPx: 0,
        offsets: null as number[] | null,
      };
    }
    const win = computeOutlineVirtualWindow(
      rows,
      scrollWindow.top,
      scrollWindow.height,
      ESTIMATED_ROW_HEIGHT,
      OVERSCAN_ROWS,
      openNoteIds,
      measuredHeightsRef.current,
    );
    return {
      visibleRows: rows.slice(win.startIdx, win.endIdx),
      topSpacerPx: win.topSpacerPx,
      bottomSpacerPx: win.bottomSpacerPx,
      offsets: win.offsets,
    };
  }, [virtualized, rows, scrollWindow.top, scrollWindow.height, ESTIMATED_ROW_HEIGHT, openNoteIds, measuredVersion]);
  const { visibleRows, topSpacerPx, bottomSpacerPx } = virtualMetrics;

  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const offsetsRef = useRef(virtualMetrics.offsets);
  offsetsRef.current = virtualMetrics.offsets;

  const handleNavigateFocusRow = useCallback(
    (currentTopicId: string, delta: -1 | 1) => {
      const curRows = rowsRef.current;
      const idx = curRows.findIndex((r) => r.topic.id === currentTopicId);
      if (idx < 0) return;
      const nextIdx = Math.max(0, Math.min(curRows.length - 1, idx + delta));
      if (nextIdx === idx) return;
      const targetId = curRows[nextIdx].topic.id;
      selectTopics([targetId]);
      actionStateRef.current.onSelectTopic?.(targetId);

      const container = scrollContainerRef.current;
      const offsets = offsetsRef.current;
      if (container && offsets && nextIdx < offsets.length - 1) {
        const rowTop = offsets[nextIdx];
        const rowBottom = offsets[nextIdx + 1];
        const viewTop = container.scrollTop;
        const viewHeight = container.clientHeight || 720;
        if (rowTop < viewTop) {
          container.scrollTop = rowTop;
          setScrollWindow((prev) => ({ ...prev, top: rowTop }));
        } else if (rowBottom > viewTop + viewHeight) {
          const nextScroll = Math.max(0, rowBottom - viewHeight);
          container.scrollTop = nextScroll;
          setScrollWindow((prev) => ({ ...prev, top: nextScroll }));
        }
      }

      const focusTarget = () => {
        const root = scrollContainerRef.current ?? document;
        const escaped = typeof CSS !== "undefined" && "escape" in CSS && typeof CSS.escape === "function"
          ? CSS.escape(targetId)
          : targetId.replace(/["\\]/g, "\\$&");
        const el = root.querySelector<HTMLElement>(`[data-outline-topic-id="${escaped}"]`);
        if (el) {
          el.focus({ preventScroll: Boolean(offsets) });
          if (!offsets && typeof el.scrollIntoView === "function") {
            el.scrollIntoView({ block: "nearest" });
          }
          return true;
        }
        return false;
      };

      if (!focusTarget() && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          focusTarget();
        });
      }
    },
    [selectTopics],
  );

  const actionStateRef = useRef({
    sheet,
    sheetId: sheet.id,
    rootTopicId: sheet.rootTopic.id,
    readOnly,
    draftText,
    deletedSet,
    onSelectTopic,
    defaultSubtopic: t.outliner.defaultSubtopic,
    defaultNewTopic: t.outliner.defaultNewTopic,
  });
  actionStateRef.current = {
    sheet,
    sheetId: sheet.id,
    rootTopicId: sheet.rootTopic.id,
    readOnly,
    draftText,
    deletedSet,
    onSelectTopic,
    defaultSubtopic: t.outliner.defaultSubtopic,
    defaultNewTopic: t.outliner.defaultNewTopic,
  };

  const handleSelectRow = useCallback(
    (topicId: string) => {
      selectTopics([topicId]);
      actionStateRef.current.onSelectTopic?.(topicId);
    },
    [selectTopics],
  );

  const handleStartEditRow = useCallback((topicId: string, currentTitle: string) => {
    if (actionStateRef.current.readOnly) return;
    setEditingId(topicId);
    setDraftText(currentTitle);
  }, []);

  const handleCommitEditRow = useCallback(
    (topicId: string, originalTitle: string) => {
      const s = actionStateRef.current;
      if (s.readOnly) {
        setEditingId(null);
        return;
      }
      if (s.draftText !== originalTitle) {
        const existingTopic = findTopicLocation(s.sheet, topicId)?.topic;
        dispatch({
          type: "topic/setTitle",
          sheetId: s.sheetId,
          topicId,
          title: existingTopic
            ? updateRichTextPlainText(existingTopic.title, s.draftText)
            : createRichText(s.draftText),
        });
      }
      setEditingId(null);
    },
    [dispatch],
  );

  const handleCancelEditRow = useCallback(() => {
    setEditingId(null);
  }, []);

  const handleToggleCollapseRow = useCallback(
    (topicId: string) => {
      dispatch({ type: "topic/toggleCollapse", sheetId: actionStateRef.current.sheetId, topicId });
    },
    [dispatch],
  );

  const handleToggleTaskRow = useCallback(
    (topicId: string) => {
      const s = actionStateRef.current;
      if (s.readOnly) return;
      dispatch({ type: "topic/toggleTask", sheetId: s.sheetId, topicId });
    },
    [dispatch],
  );

  const handleToggleNoteRow = useCallback((topicId: string) => {
    setOpenNoteIds((prev) => ({ ...prev, [topicId]: !prev[topicId] }));
  }, []);

  const handleSaveNoteRow = useCallback(
    (topicId: string, text: string) => {
      const s = actionStateRef.current;
      if (s.readOnly) return;
      dispatch({ type: "topic/setNote", sheetId: s.sheetId, topicId, text });
    },
    [dispatch],
  );

  const handleAddChildRow = useCallback(
    (topicId: string) => {
      const s = actionStateRef.current;
      if (s.readOnly) return;
      const newId = generateId("t", s.deletedSet);
      dispatch({ type: "topic/addChild", sheetId: s.sheetId, parentId: topicId, newId });
      selectTopics([newId]);
      s.onSelectTopic?.(newId);
      setEditingId(newId);
      setDraftText(s.defaultSubtopic);
    },
    [dispatch, selectTopics],
  );

  const handleKeyActionRow = useCallback(
    (topicId: string, isRoot: boolean, action: "indent" | "outdent" | "up" | "down" | "sibling" | "delete") => {
      const s = actionStateRef.current;
      if (s.readOnly) return;
      if (action === "indent") {
        dispatch({ type: "topic/indent", sheetId: s.sheetId, topicId });
      } else if (action === "outdent") {
        dispatch({ type: "topic/outdent", sheetId: s.sheetId, topicId });
      } else if (action === "up") {
        dispatch({ type: "topic/reorder", sheetId: s.sheetId, topicId, delta: -1 });
      } else if (action === "down") {
        dispatch({ type: "topic/reorder", sheetId: s.sheetId, topicId, delta: 1 });
      } else if (action === "delete") {
        if (topicId === s.rootTopicId) return;
        const curRows = rowsRef.current;
        const idx = curRows.findIndex((r) => r.topic.id === topicId);
        const fallbackRow = idx > 0 ? curRows[idx - 1] : curRows[idx + 1];
        const fallbackId = fallbackRow?.topic.id ?? s.rootTopicId;
        setEditingId(null);
        dispatch({ type: "topic/delete", sheetId: s.sheetId, topicIds: [topicId] });
        selectTopics([fallbackId]);
        s.onSelectTopic?.(fallbackId);
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            const root = scrollContainerRef.current ?? document;
            const escaped =
              typeof CSS !== "undefined" && "escape" in CSS && typeof CSS.escape === "function"
                ? CSS.escape(fallbackId)
                : fallbackId.replace(/["\\]/g, "\\$&");
            root.querySelector<HTMLElement>(`[data-outline-topic-id="${escaped}"]`)?.focus();
          });
        }
      } else if (action === "sibling") {
        const newId = generateId("t", s.deletedSet);
        if (isRoot) {
          dispatch({ type: "topic/addChild", sheetId: s.sheetId, parentId: topicId, newId });
        } else {
          dispatch({
            type: "topic/addSibling",
            sheetId: s.sheetId,
            targetId: topicId,
            position: "after",
            newId,
          });
        }
        selectTopics([newId]);
        s.onSelectTopic?.(newId);
        setEditingId(newId);
        setDraftText(s.defaultNewTopic);
      }
    },
    [dispatch, selectTopics],
  );

  const handleToggleExpandAll = () => {
    const batch = buildExpandCollapseAllBatch(sheet.id, sheet.rootTopic, extraRoots);
    if (batch) dispatch(batch);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (readOnly) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const activeId = String(active.id);
    const overId = String(over.id);
    if (activeId === sheet.rootTopic.id) return;
    const activeLoc = findTopicLocation(sheet, activeId);
    if (!activeLoc || activeLoc.isSummaryRoot) return;
    const overLoc = findTopicLocation(sheet, overId);
    if (!overLoc) return;

    if (overLoc.parent) {
      dispatch({
        type: "topic/reparent",
        sheetId: sheet.id,
        topicId: activeId,
        newParentId: overLoc.parent.id,
        index: overLoc.index,
      });
    } else {
      dispatch({
        type: "topic/reparent",
        sheetId: sheet.id,
        topicId: activeId,
        newParentId: overId,
        index: 0,
      });
    }
  };

  const borderCls = "border-[var(--lm-border-subtle)]";
  const subtleTextCls = "text-[var(--lm-text-secondary)]";
  const mutedTextCls = "text-[var(--lm-text-muted)]";

  const toolbar = (
    <div
      className={`flex flex-wrap items-center gap-1.5 ${
        isSidebar
          ? `shrink-0 border-b px-2.5 py-2 ${borderCls}`
          : `mb-5 justify-between border-b pb-3 ${borderCls}`
      }`}
    >
      {!isSidebar && (
        <div className="flex items-center gap-2">
          <span className={`text-xs font-semibold ${isDark ? "text-[#f4f5f8]" : "text-slate-800"}`}>
            {t.outliner.fullTitle}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
              isDark ? "bg-white/[0.07] text-[#9ca3b0]" : "bg-slate-100 text-slate-600"
            }`}
          >
            {t.outliner.totalTopics(rows.length)}
          </span>
        </div>
      )}

      <div className={`flex items-center gap-1 ${isSidebar ? "w-full" : "flex-wrap"}`}>
        {/* Filter input */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[6px] border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] px-2 py-1 text-[11.5px] text-[var(--lm-text-primary)] focus-within:border-[var(--lm-accent-border)]">
          <Search className={`h-3 w-3 shrink-0 ${mutedTextCls}`} />
          <input
            ref={filterInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.outliner.searchPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none placeholder:text-[var(--lm-text-muted)] max-md:text-[16px]"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label={t.outliner.clearSearchAria}
              onClick={() => setSearchQuery("")}
              className={`rounded p-0.5 ${subtleTextCls} hover:opacity-100`}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Tasks only filter */}
        <button
          type="button"
          onClick={() => setTasksOnly((v) => !v)}
          title={t.outliner.tasksOnly}
          aria-pressed={tasksOnly}
          className={`inline-grid h-6 w-6 shrink-0 place-items-center rounded-[5px] border transition max-md:h-9 max-md:w-9 max-md:rounded-[6px] ${
            tasksOnly
              ? isDark
                ? "border-emerald-400/40 bg-emerald-500/20 text-emerald-300"
                : "border-emerald-500/40 bg-emerald-50 text-emerald-700"
              : "border-[var(--lm-border-subtle)] text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          }`}
        >
          <ListChecks className="h-3.5 w-3.5" />
        </button>

        {/* Expand / Collapse all */}
        {collapsibleTopics.length > 0 && (
          <button
            type="button"
            onClick={handleToggleExpandAll}
            title={anyExpanded ? t.outliner.collapseAll : t.outliner.expandAll}
            className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-[5px] border border-[var(--lm-border-subtle)] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-9 max-md:w-9 max-md:rounded-[6px]"
          >
            {anyExpanded ? (
              <ChevronsDownUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronsUpDown className="h-3.5 w-3.5" />
            )}
          </button>
        )}

        {/* Shortcuts tooltip */}
        <span
          title={t.outliner.shortcutsHint}
          className={`inline-grid h-6 w-6 shrink-0 cursor-help place-items-center rounded-[5px] max-md:hidden ${mutedTextCls} hover:opacity-100`}
        >
          <HelpCircle className="h-3.5 w-3.5" />
        </span>

        {isSidebar && onExpandFullscreen && (
          <button
            type="button"
            onClick={onExpandFullscreen}
            title={t.outliner.openFullscreen}
            className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-[5px] border border-[var(--lm-border-subtle)] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-9 max-md:w-9 max-md:rounded-[6px]"
          >
            <Maximize2 className="h-3 w-3 max-md:h-3.5 max-md:w-3.5" />
          </button>
        )}

        {isSidebar && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t.outliner.closeSidebarAria}
            className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-[5px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-9 max-md:w-9 max-md:rounded-[6px]"
          >
            <X className="h-3.5 w-3.5 max-md:h-4 max-md:w-4" />
          </button>
        )}
      </div>
    </div>
  );

  const listBody = (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
        {rows.length === 0 ? (
          <p className={`py-8 text-center text-xs ${mutedTextCls}`}>{t.outliner.noMatches}</p>
        ) : (
          <div
            role="tree"
            aria-label={isSidebar ? t.outliner.title : t.outliner.fullTitle}
            className={isSidebar ? "space-y-0.5" : "space-y-1"}
            data-outline-virtualized={virtualized ? "true" : "false"}
          >
            {topSpacerPx > 0 && <div style={{ height: topSpacerPx }} aria-hidden="true" />}
            {visibleRows.map((row) => {
              const isRoot = row.topic.id === sheet.rootTopic.id;
              const isNonSiblingRoot = isRoot || Boolean(row.isFloatingRoot) || Boolean(row.isSummaryRoot);
              const isEditing = !readOnly && editingId === row.topic.id;
              const noteOpen = Boolean(openNoteIds[row.topic.id]);
              return (
                <OutlineItem
                  key={row.topic.id}
                  row={row}
                  isRoot={isRoot}
                  isNonSiblingRoot={isNonSiblingRoot}
                  isDark={isDark}
                  isSidebar={isSidebar}
                  indentStep={indentStep}
                  readOnly={readOnly}
                  selected={selectedSet.has(row.topic.id)}
                  editing={isEditing}
                  draftText={isEditing ? draftText : ""}
                  noteOpen={noteOpen}
                  virtualized={virtualized}
                  onMeasureHeight={handleMeasureRowHeight}
                  onDraftChange={setDraftText}
                  onSelect={handleSelectRow}
                  onStartEdit={handleStartEditRow}
                  onCommitEdit={handleCommitEditRow}
                  onCancelEdit={handleCancelEditRow}
                  onToggleCollapse={handleToggleCollapseRow}
                  onToggleTask={handleToggleTaskRow}
                  onToggleNote={handleToggleNoteRow}
                  onSaveNote={handleSaveNoteRow}
                  onAddChild={handleAddChildRow}
                  onKeyAction={handleKeyActionRow}
                  onNavigateFocus={handleNavigateFocusRow}
                  addSubtopicTitle={t.outliner.addSubtopicTitle}
                  toggleNoteTitle={t.outliner.toggleNoteTitle}
                  notePlaceholder={t.outliner.notePlaceholder}
                  expandBranchLabel={t.topic.expandBranchTitle}
                  collapseBranchLabel={t.topic.collapseBranchTitle}
                  toggleTaskLabel={t.topic.toggleTaskTitle}
                />
              );
            })}
            {bottomSpacerPx > 0 && <div style={{ height: bottomSpacerPx }} aria-hidden="true" />}
          </div>
        )}
      </SortableContext>
    </DndContext>
  );

  if (isSidebar) {
    return (
      <div className="editor-outline-sidebar flex min-h-0 flex-1 flex-col overflow-hidden">
        {toolbar}
        <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">{listBody}</div>
        <div
          className={`flex shrink-0 items-center justify-between border-t px-3 py-1.5 text-[10.5px] ${borderCls} ${mutedTextCls}`}
        >
          <span>{t.outliner.totalTopics(rows.length)}</span>
          <span className="hidden truncate md:inline">Tab / ⇧Tab · Alt+↑↓</span>
        </div>
      </div>
    );
  }

  return (
    <div ref={scrollContainerRef} className="editor-outline flex-1 overflow-y-auto bg-[var(--lm-bg-app)] px-4 py-6 text-[var(--lm-text-primary)] sm:px-6 sm:py-8">
      <div className="mx-auto max-w-3xl rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)] px-5 py-6 shadow-xs sm:px-8 sm:py-7">
        {toolbar}
        {listBody}
      </div>
    </div>
  );
};

interface OutlineItemProps {
  row: FlatOutlineRow;
  isRoot: boolean;
  isNonSiblingRoot: boolean;
  isDark: boolean;
  isSidebar: boolean;
  indentStep: number;
  readOnly: boolean;
  selected: boolean;
  editing: boolean;
  draftText: string;
  noteOpen: boolean;
  virtualized: boolean;
  onMeasureHeight: (topicId: string, height: number | null) => void;
  onDraftChange: (v: string) => void;
  onSelect: (topicId: string) => void;
  onStartEdit: (topicId: string, currentTitle: string) => void;
  onCommitEdit: (topicId: string, originalTitle: string) => void;
  onCancelEdit: () => void;
  onToggleCollapse: (topicId: string) => void;
  onToggleTask: (topicId: string) => void;
  onToggleNote: (topicId: string) => void;
  onSaveNote: (topicId: string, text: string) => void;
  onAddChild: (topicId: string) => void;
  onKeyAction: (topicId: string, isRoot: boolean, action: "indent" | "outdent" | "up" | "down" | "sibling" | "delete") => void;
  onNavigateFocus: (topicId: string, delta: -1 | 1) => void;
  addSubtopicTitle: string;
  toggleNoteTitle: string;
  notePlaceholder: string;
  expandBranchLabel: string;
  collapseBranchLabel: string;
  toggleTaskLabel: string;
}

const OutlineItem: React.FC<OutlineItemProps> = React.memo(({
  row,
  isRoot,
  isNonSiblingRoot,
  isDark,
  isSidebar,
  indentStep,
  readOnly,
  selected,
  editing,
  draftText,
  noteOpen,
  virtualized,
  onMeasureHeight,
  onDraftChange,
  onSelect,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onToggleCollapse,
  onToggleTask,
  onToggleNote,
  onSaveNote,
  onAddChild,
  onKeyAction,
  onNavigateFocus,
  addSubtopicTitle,
  toggleNoteTitle,
  notePlaceholder,
  expandBranchLabel,
  collapseBranchLabel,
  toggleTaskLabel,
}) => {
  const topicId = row.topic.id;
  const plainTitle = richTextToPlainText(row.topic.title);
  const dragDisabled = isRoot || Boolean(row.isSummaryRoot) || readOnly;
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: row.topic.id,
    disabled: dragDisabled,
  });
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const setCombinedRef = useCallback(
    (node: HTMLDivElement | null) => {
      wrapperRef.current = node;
      setNodeRef(node);
    },
    [setNodeRef],
  );
  const editSettledRef = useRef(false);
  const editComposingRef = useRef(false);
  const canonicalNote = row.topic.note?.text ?? "";
  const [noteDraft, setNoteDraft] = useState(canonicalNote);
  const noteFocusedRef = useRef(false);

  useEffect(() => {
    if (!virtualized || !noteOpen) {
      onMeasureHeight(topicId, null);
      return;
    }
    const el = wrapperRef.current;
    if (!el) return;
    const report = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) onMeasureHeight(topicId, h);
    };
    report();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [virtualized, noteOpen, topicId, onMeasureHeight]);

  useEffect(() => {
    if (!noteFocusedRef.current) {
      setNoteDraft(canonicalNote);
    }
  }, [canonicalNote, noteOpen]);

  useEffect(() => {
    if (editing) {
      editSettledRef.current = false;
      editComposingRef.current = false;
    }
  }, [editing]);

  const hasNote = Boolean(row.topic.note?.text?.trim());
  const hasChildren = row.topic.children.length > 0;
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div ref={setCombinedRef} style={style}>
      {((editing && draftText !== plainTitle) || (!readOnly && noteOpen && noteDraft !== canonicalNote)) && <PendingInlineEdit />}
      <div
        data-outline-topic-id={topicId}
        role="treeitem"
        aria-level={row.depth + 1}
        aria-selected={selected}
        aria-expanded={hasChildren ? !row.topic.collapsed : undefined}
        style={{ paddingLeft: row.depth * indentStep + (isSidebar ? 4 : 6) }}
        onClick={() => onSelect(topicId)}
        onKeyDown={(e) => {
          if (editing || isImeComposingEvent(e)) return;
          const deletion = e.key === "Delete" || e.key === "Backspace";
          if (deletion) e.preventDefault();
          if (e.target !== e.currentTarget) return;
          if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowUp") {
            e.preventDefault();
            onNavigateFocus(topicId, -1);
            return;
          }
          if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowDown") {
            e.preventDefault();
            onNavigateFocus(topicId, 1);
            return;
          }
          if (readOnly) return;
          if (e.key === "Tab") {
            e.preventDefault();
            onKeyAction(topicId, isNonSiblingRoot, e.shiftKey ? "outdent" : "indent");
          } else if (e.altKey && e.key === "ArrowUp") {
            e.preventDefault();
            onKeyAction(topicId, isNonSiblingRoot, "up");
          } else if (e.altKey && e.key === "ArrowDown") {
            e.preventDefault();
            onKeyAction(topicId, isNonSiblingRoot, "down");
          } else if (e.key === "Enter") {
            e.preventDefault();
            onKeyAction(topicId, isNonSiblingRoot, "sibling");
          } else if (deletion && !isRoot && !row.isSummaryRoot) {
            onKeyAction(topicId, isNonSiblingRoot, "delete");
          }
        }}
        tabIndex={0}
        className={`group relative flex items-center gap-1.5 rounded-[7px] pr-1.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--lm-accent-border)] ${
          isRoot && !isSidebar
            ? `mb-2 border-b pb-3 pt-1 ${isDark ? "border-white/[0.08]" : "border-slate-900/[0.08]"}`
            : isSidebar
              ? "py-1.5 text-[12.5px]"
              : "py-2 text-sm"
        } ${
          selected
            ? isDark
              ? "bg-white/[0.09] ring-1 ring-white/[0.18]"
              : "bg-blue-50/90 ring-1 ring-blue-300/80"
            : isDark
              ? "hover:bg-white/[0.045]"
              : "hover:bg-slate-100/80"
        }`}
      >
        {/* Vertical tree-indent guide lines */}
        {row.depth > 0 &&
          Array.from({ length: row.depth }).map((_, idx) => (
            <span
              key={idx}
              className={`pointer-events-none absolute top-0 bottom-0 w-px ${
                isDark ? "bg-white/[0.075]" : "bg-slate-200/80"
              }`}
              style={{ left: idx * indentStep + (isSidebar ? 11 : 14) }}
            />
          ))}

        {/* Drag handle */}
        {!dragDisabled ? (
          <span
            {...attributes}
            {...listeners}
            className={`cursor-grab opacity-0 transition group-hover:opacity-75 hover:!opacity-100 focus-visible:opacity-100 ${
              isDark ? "text-[#9ca3b0]" : "text-slate-400"
            }`}
          >
            <GripVertical className="h-3 w-3" />
          </span>
        ) : (
          !isSidebar && <span className="w-3" />
        )}

        {/* Collapse / branch dot */}
        {hasChildren ? (
          <button
            type="button"
            aria-label={row.topic.collapsed ? expandBranchLabel : collapseBranchLabel}
            title={row.topic.collapsed ? expandBranchLabel : collapseBranchLabel}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapse(topicId);
            }}
            className={`rounded p-0.5 transition ${
              isDark
                ? "text-[#9ca3b0] hover:bg-white/[0.09] hover:text-white"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
            }`}
          >
            {row.topic.collapsed ? (
              <ChevronRight className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        ) : (
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor:
                  row.depth === 1 && row.branchColor
                    ? row.branchColor
                    : isDark
                      ? "rgba(255,255,255,0.32)"
                      : "rgba(100,116,139,0.55)",
              }}
            />
          </span>
        )}

        {/* Branch color dot on level-1 nodes with children */}
        {row.depth === 1 && row.topic.children.length > 0 && row.branchColor && (
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: row.branchColor }}
            aria-hidden="true"
          />
        )}

        {/* Task checkbox */}
        {row.topic.task && (
          <button
            type="button"
            role="checkbox"
            aria-checked={row.topic.task.status === "done"}
            aria-label={toggleTaskLabel}
            title={toggleTaskLabel}
            disabled={readOnly}
            onClick={(e) => {
              e.stopPropagation();
              onToggleTask(topicId);
            }}
            className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
              row.topic.task.status === "done"
                ? "border-emerald-500 bg-emerald-500 text-white"
                : isDark
                  ? "border-white/25 bg-transparent"
                  : "border-slate-300 bg-white"
            }`}
          >
            {row.topic.task.status === "done" && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
          </button>
        )}

        {/* Title */}
        <div
          className={`min-w-0 flex-1 ${
            isRoot
              ? isSidebar
                ? `font-semibold ${isDark ? "text-white" : "text-slate-900"}`
                : `text-lg font-bold ${isDark ? "text-white" : "text-slate-900"}`
              : row.depth === 1
                ? `font-semibold ${isDark ? "text-[#f4f5f8]" : "text-slate-800"}`
                : isDark
                  ? "text-[#cfd5e2]"
                  : "text-slate-700"
          } ${row.topic.task?.status === "done" ? "line-through opacity-55" : ""}`}
          onDoubleClick={() => onStartEdit(topicId, plainTitle)}
        >
          {editing ? (
            <input
              value={draftText}
              autoFocus
              onChange={(e) => onDraftChange(e.target.value)}
              onCompositionStart={() => {
                editComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                editComposingRef.current = false;
              }}
              onBlur={() => {
                if (editSettledRef.current) return;
                editSettledRef.current = true;
                editComposingRef.current = false;
                onCommitEdit(topicId, plainTitle);
              }}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e, editComposingRef.current)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (editSettledRef.current) return;
                  editSettledRef.current = true;
                  onCommitEdit(topicId, plainTitle);
                } else if (e.key === "Backspace" && draftText === "" && !isRoot && !row.isSummaryRoot && row.topic.children.length === 0) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (editSettledRef.current) return;
                  editSettledRef.current = true;
                  onKeyAction(topicId, isNonSiblingRoot, "delete");
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (editSettledRef.current) return;
                  editSettledRef.current = true;
                  onCancelEdit();
                }
              }}
              className={`w-full rounded border px-1.5 py-0.5 text-[12.5px] outline-none max-md:text-[16px] ${
                isDark
                  ? "border-indigo-400/60 bg-[#0b0c0e] text-white"
                  : "border-blue-400 bg-white text-slate-900"
              }`}
            />
          ) : (
            <span className="block truncate">{plainTitle}</span>
          )}
        </div>

        {/* Labels (full mode or compact pill) */}
        {!isSidebar && row.topic.labels && row.topic.labels.length > 0 && (
          <div className="hidden items-center gap-1 sm:flex">
            {row.topic.labels.slice(0, 2).map((lbl) => (
              <span
                key={lbl}
                className={`rounded px-1.5 py-0.5 text-[10px] ${
                  isDark ? "bg-white/[0.08] text-[#b4bccb]" : "bg-slate-100 text-slate-600"
                }`}
              >
                {lbl}
              </span>
            ))}
          </div>
        )}

        {/* Collapsed hidden descendants badge */}
        {row.hiddenDescendantCount > 0 && (
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
              isDark ? "bg-white/[0.08] text-[#9ca3b0]" : "bg-slate-200/80 text-slate-600"
            }`}
          >
            +{row.hiddenDescendantCount}
          </span>
        )}

        {/* Inline note toggle */}
        {(hasNote || !readOnly) && (
          <button
            type="button"
            aria-label={toggleNoteTitle}
            aria-expanded={noteOpen}
            onClick={(e) => {
              e.stopPropagation();
              onToggleNote(topicId);
            }}
            title={toggleNoteTitle}
            className={`shrink-0 rounded p-1 transition focus-visible:opacity-100 ${
              hasNote || noteOpen
                ? isDark
                  ? "text-indigo-300 opacity-90 hover:bg-white/[0.08]"
                  : "text-indigo-600 opacity-90 hover:bg-slate-200/70"
                : isDark
                  ? "text-[#9ca3b0] opacity-0 hover:bg-white/[0.08] hover:text-white group-hover:opacity-100"
                  : "text-slate-400 opacity-0 hover:bg-slate-200 hover:text-slate-700 group-hover:opacity-100"
            }`}
          >
            <FileText className="h-3 w-3" />
          </button>
        )}

        {/* Quick add child */}
        {!readOnly && (
          <button
            type="button"
            aria-label={addSubtopicTitle}
            onClick={(e) => {
              e.stopPropagation();
              onAddChild(topicId);
            }}
            className={`shrink-0 rounded p-1 opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100 ${
              selected ? "max-md:opacity-100" : ""
            } ${
              isDark
                ? "text-[#9ca3b0] hover:bg-white/[0.08] hover:text-white"
                : "text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            }`}
            title={addSubtopicTitle}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Inline expandable note editor / preview */}
      {noteOpen && (
        <div
          style={{ marginLeft: row.depth * indentStep + (isSidebar ? 22 : 34) }}
          className="mb-1.5 mt-1 pr-2"
        >
          {readOnly ? (
            <div
              className={`rounded-[6px] border px-2.5 py-1.5 text-[11.5px] whitespace-pre-wrap ${
                isDark
                  ? "border-white/[0.08] bg-white/[0.03] text-[#b4bccb]"
                  : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              {row.topic.note?.text || ""}
            </div>
          ) : (
            <textarea
              rows={2}
              value={noteDraft}
              placeholder={notePlaceholder}
              onClick={(e) => e.stopPropagation()}
              onFocus={() => {
                noteFocusedRef.current = true;
              }}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={(e) => {
                noteFocusedRef.current = false;
                if (e.target.value !== canonicalNote) onSaveNote(topicId, e.target.value);
              }}
              className={`block w-full resize-y rounded-[6px] border px-2.5 py-1.5 text-[11.5px] leading-relaxed outline-none max-md:text-[16px] ${
                isDark
                  ? "border-white/[0.1] bg-[#0b0c0e] text-[#d5d9e2] focus:border-white/[0.24]"
                  : "border-slate-200 bg-slate-50 text-slate-700 focus:border-slate-400"
              }`}
            />
          )}
        </div>
      )}
    </div>
  );
});
OutlineItem.displayName = "OutlineItem";
