import React, { useEffect, useMemo, useRef, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { ArrowUpRight, Check, ClipboardCopy, ClipboardPaste, Eraser, Image as ImageIcon, Palette, Pencil, X } from "lucide-react";
import {
  applyThemePatch,
  collectAllTopics,
  createThemeCommand,
  getPaletteLabel,
  getSkeleton,
  getSkeletonInfo,
  getPalette,
  hex8ToCss,
  PALETTE_LIST,
  SKELETON_LIST,
  THEME_PRESETS,
  type MindmapStructure,
  type MindmapThemeConfig,
  type MindmapTopic,
  type TopicShape,
} from "@loomind/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { formatLabelsInput, isImeComposingEvent, labelsEqual, parseLabelsInput } from "./input-guards.js";
import { MARKER_CATALOG, STICKER_CATALOG } from "./markers-catalog.js";
import { StructureIcon } from "./structure-icons.js";
import { ThemePreview } from "./ThemePreview.js";
import { themeCards } from "./theme-studio.js";

function collectIdsByDepth(root: MindmapTopic, targetDepth: number): string[] {
  const out: string[] = [];
  const walk = (t: MindmapTopic, d: number) => {
    if (d === targetDepth) out.push(t.id);
    for (const c of t.children) walk(c, d + 1);
  };
  walk(root, 0);
  return out;
}

function findTopicDepth(root: MindmapTopic, id: string, d = 0): number {
  if (root.id === id) return d;
  for (const c of root.children) {
    const found = findTopicDepth(c, id, d + 1);
    if (found >= 0) return found;
  }
  return -1;
}

const ShapeIcon: React.FC<{ shape: TopicShape }> = ({ shape }) => {
  switch (shape) {
    case "auto":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <rect x="2" y="2" width="28" height="14" rx="4" stroke="currentColor" strokeWidth="1.4" strokeDasharray="3 2" />
        </svg>
      );
    case "rounded":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <rect x="2" y="2" width="28" height="14" rx="3" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "capsule":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <rect x="2" y="2" width="28" height="14" rx="6" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      );
    case "pill":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <rect x="2" y="2" width="28" height="14" rx="7" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "underline":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <line x1="3" y1="14" x2="29" y2="14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case "diamond":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <polygon points="16,1.5 30,9 16,16.5 2,9" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      );
    case "hexagon":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <polygon points="7,2 25,2 30,9 25,16 7,16 2,9" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      );
    case "cloud":
      return (
        <svg viewBox="0 0 32 18" className="h-4 w-7" fill="none">
          <path d="M9 15 H23 A4.5 4.5 0 0 0 23.5 6.2 A6 6 0 0 0 12 4.5 A4.5 4.5 0 0 0 9 15 Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      );
  }
};

const STRUCTURE_IDS: MindmapStructure[] = [
  "mindmap",
  "logic",
  "org",
  "brace",
  "indented",
  "timeline",
  "fishbone",
  "treeTable",
  "matrix",
];

const SHAPE_IDS: TopicShape[] = [
  "auto",
  "rounded",
  "pill",
  "capsule",
  "underline",
  "diamond",
  "hexagon",
  "cloud",
];

const SWATCHES = [
  "#0F172AFF",
  "#EF4444FF",
  "#F97316FF",
  "#F59E0BFF",
  "#10B981FF",
  "#3B82F6FF",
  "#8B5CF6FF",
  "#EC4899FF",
  "#EFF6FFFF",
  "#FEF3C7FF",
  "#ECFDF5FF",
  "#FFFFFFFF",
];

interface FormatPanelProps {
  isDark: boolean;
  appearance?: "light" | "dark";
  onOpenThemeStudio: () => void;
  onOpenArtwork: (topicId: string) => void;
}

export const FormatPanel: React.FC<FormatPanelProps> = (props) => {
  const open = useMindmapStore((s) => s.formatPanelOpen);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const viewMode = useMindmapStore((s) => s.viewMode);
  if (!open || zenMode || viewMode === "outline") return null;
  return <FormatPanelContent {...props} />;
};

const FormatPanelContent: React.FC<FormatPanelProps> = ({ isDark, appearance, onOpenThemeStudio, onOpenArtwork }) => {
  const doc = useMindmapStore((s) => s.doc);
  const selectedTopicIds = useMindmapStore((s) => s.selectedTopicIds);
  const styleClipboard = useMindmapStore((s) => s.styleClipboard);
  const setStyleClipboard = useMindmapStore((s) => s.setStyleClipboard);
  const setFormatPanelOpen = useMindmapStore((s) => s.setFormatPanelOpen);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const { locale, t } = useEditorI18n();

  const [manualScope, setManualScope] = useState<"selected" | "level" | "all" | null>(null);
  const selKey = selectedTopicIds.join(",");
  useEffect(() => {
    setManualScope(null);
  }, [selKey]);

  const styleScope: "selected" | "level" | "all" =
    manualScope ?? (selectedTopicIds.length > 0 ? "selected" : "all");

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const theme = applyThemePatch(doc.theme, sheet.theme);
  const setTheme = (patch: Partial<MindmapThemeConfig>) => dispatch(createThemeCommand(doc, sheet.id, patch));
  const topicMap = useMemo(() => collectAllTopics(sheet), [sheet]);
  const primaryId = selectedTopicIds[0] ?? sheet.rootTopic.id;
  const primaryTopic = topicMap.get(primaryId);
  const canonicalLabels = formatLabelsInput(primaryTopic?.labels);
  const canonicalEquation = primaryTopic?.equation?.latex ?? "";
  const canonicalNote = primaryTopic?.note?.text ?? "";
  const [labelsDraft, setLabelsDraft] = useState(canonicalLabels);
  const [equationDraft, setEquationDraft] = useState(canonicalEquation);
  const [noteDraft, setNoteDraft] = useState(canonicalNote);
  const labelsFocusedRef = useRef(false);
  const labelsComposingRef = useRef(false);
  const labelsCancelledRef = useRef(false);
  const equationFocusedRef = useRef(false);
  const noteFocusedRef = useRef(false);
  const equationTimerRef = useRef<number | undefined>(undefined);
  const noteTimerRef = useRef<number | undefined>(undefined);
  const pendingEquationRef = useRef<{ sheetId: string; topicId: string; value: string } | null>(null);
  const pendingNoteRef = useRef<{ sheetId: string; topicId: string; value: string } | null>(null);
  const dispatchRef = useRef(dispatch);
  dispatchRef.current = dispatch;

  const flushPendingEquation = () => {
    window.clearTimeout(equationTimerRef.current);
    equationTimerRef.current = undefined;
    const pending = pendingEquationRef.current;
    if (!pending) return;
    pendingEquationRef.current = null;
    dispatchRef.current(
      { type: "topic/setEquation", sheetId: pending.sheetId, topicId: pending.topicId, latex: pending.value },
      { coalesceKey: `equation:${pending.topicId}` },
    );
  };

  const flushPendingNote = () => {
    window.clearTimeout(noteTimerRef.current);
    noteTimerRef.current = undefined;
    const pending = pendingNoteRef.current;
    if (!pending) return;
    pendingNoteRef.current = null;
    dispatchRef.current(
      { type: "topic/setNote", sheetId: pending.sheetId, topicId: pending.topicId, text: pending.value },
      { coalesceKey: `note:${pending.topicId}` },
    );
  };

  useEffect(() => {
    if (!labelsFocusedRef.current) {
      setLabelsDraft(canonicalLabels);
    }
  }, [primaryId, canonicalLabels]);

  useEffect(() => {
    if (!equationFocusedRef.current) {
      setEquationDraft(canonicalEquation);
    }
  }, [primaryId, canonicalEquation]);

  useEffect(() => {
    if (!noteFocusedRef.current) {
      setNoteDraft(canonicalNote);
    }
  }, [primaryId, canonicalNote]);

  useEffect(() => () => {
    flushPendingEquation();
    flushPendingNote();
  }, [primaryId]);

  const commitLabelsDraft = (raw: string) => {
    const parsed = parseLabelsInput(raw);
    if (!labelsEqual(parsed, primaryTopic?.labels)) {
      dispatch({
        type: "topic/setLabels",
        sheetId: sheet.id,
        topicId: primaryId,
        labels: parsed,
      });
    }
    setLabelsDraft(formatLabelsInput(parsed));
  };
  const primaryDepth = Math.max(0, findTopicDepth(sheet.rootTopic, primaryId));
  const targetIds =
    styleScope === "all"
      ? Array.from(topicMap.keys())
      : styleScope === "level"
        ? collectIdsByDepth(sheet.rootTopic, primaryDepth)
        : selectedTopicIds.length > 0
          ? selectedTopicIds
          : Array.from(topicMap.keys());

  const activeBtnCls =
    "border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] font-semibold text-[var(--lm-text-primary)] shadow-sm";
  const idleBtnCls =
    "border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)]/80 text-[var(--lm-text-secondary)] hover:border-[var(--lm-border-strong)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]";
  const actionBtnCls =
    "border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)]/85 text-[var(--lm-text-primary)] hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-bg-hover)]";
  const inputCls =
    "border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)]/90 text-[var(--lm-text-primary)] placeholder:text-[var(--lm-text-muted)] focus:border-[var(--lm-iris-border)] max-md:text-[16px]";
  const swatchCls =
    "border-[var(--lm-border-strong)] hover:border-[var(--lm-iris-border)] hover:scale-110 transition-transform";
  const scopeTrackCls = "bg-[var(--lm-bg-canvas)] border border-[var(--lm-border-subtle)]";
  const scopeActiveCls =
    "bg-[var(--lm-bg-elevated)] text-[var(--lm-text-primary)] ring-1 ring-[var(--lm-iris-border)] shadow-2xs";
  const scopeIdleCls =
    "text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]";
  const switchOnCls = "bg-[var(--lm-button)]";
  const switchOffCls = isDark ? "bg-white/[0.16]" : "bg-slate-300";
  const switchThumbCls = (checked: boolean) =>
    checked
      ? "translate-x-4 bg-[var(--lm-button-text)]"
      : isDark
        ? "translate-x-0 bg-[#d5d9e2]"
        : "translate-x-0 bg-white";

  return (
    <aside
      className="absolute inset-y-0 right-0 z-40 flex w-[328px] max-w-full shrink-0 flex-col border-l border-[var(--lm-border-subtle)] bg-[var(--lm-bg-glass)] text-xs text-[var(--lm-text-primary)] shadow-2xl backdrop-blur-2xl transition-colors max-md:w-full max-md:border-l-0 md:static md:h-full md:shadow-none"
    >
      <Tabs.Root defaultValue="canvas" className="flex h-full flex-col">
        <div className="flex items-center border-b border-[var(--lm-border-subtle)] bg-[var(--lm-bg-app)]/75 px-3.5 py-2.5">
          <Tabs.List className="grid flex-1 grid-cols-3 gap-1 rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)] p-1">
            <Tabs.Trigger
              value="style"
              className="rounded-full py-1.5 text-[11.5px] font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)] data-[state=active]:shadow-2xs max-md:py-2.5 max-md:text-[12px]"
            >
              {t.format.tabStyle}
            </Tabs.Trigger>
            <Tabs.Trigger
              value="canvas"
              className="rounded-full py-1.5 text-[11.5px] font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)] data-[state=active]:shadow-2xs max-md:py-2.5 max-md:text-[12px]"
            >
              {t.format.tabCanvas}
            </Tabs.Trigger>
            <Tabs.Trigger
              value="markers"
              className="rounded-full py-1.5 text-[11.5px] font-medium text-[var(--lm-text-secondary)] transition data-[state=active]:bg-[var(--lm-bg-elevated)] data-[state=active]:text-[var(--lm-text-primary)] data-[state=active]:shadow-2xs max-md:py-2.5 max-md:text-[12px]"
            >
              {t.format.tabMarkers}
            </Tabs.Trigger>
          </Tabs.List>
          <button
            type="button"
            onClick={() => setFormatPanelOpen(false)}
            aria-label={t.format.closeAria}
            className="ml-1 inline-grid size-10 shrink-0 place-items-center rounded-full text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] md:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* TAB 1: Node Style */}
        <Tabs.Content value="style" className="flex-1 space-y-5 overflow-y-auto p-4">
          {/* Apply Scope Selector */}
          <Section title={t.format.scopeTitle(targetIds.length)} isDark={isDark}>
            <div className={`grid grid-cols-3 gap-1 rounded-full p-1 text-[11.5px] ${scopeTrackCls}`}>
              {(
                [
                  ["selected", t.format.scopeSelected],
                  ["level", t.format.scopeLevel],
                  ["all", t.format.scopeAll],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setManualScope(id)}
                  className={`rounded-full py-1.5 font-medium transition ${
                    styleScope === id ? scopeActiveCls : scopeIdleCls
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Section>

          {/* Format Painter */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                primaryTopic &&
                setStyleClipboard({ shape: primaryTopic.shape, style: primaryTopic.style })
              }
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 transition ${actionBtnCls}`}
            >
              <ClipboardCopy className="h-3.5 w-3.5" /> {t.format.copyStyle}
            </button>
            <button
              type="button"
              disabled={!styleClipboard}
              onClick={() =>
                styleClipboard &&
                dispatch({
                  type: "topic/setStyle",
                  sheetId: sheet.id,
                  topicIds: targetIds,
                  shape: styleClipboard.shape,
                  style: styleClipboard.style,
                })
              }
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 transition disabled:opacity-40 ${actionBtnCls}`}
            >
              <ClipboardPaste className="h-3.5 w-3.5" /> {t.format.pasteStyle}
            </button>
            <button
              type="button"
              onClick={() =>
                dispatch({ type: "topic/setStyle", sheetId: sheet.id, topicIds: targetIds, clear: true })
              }
              className={`rounded-lg border p-2 transition ${actionBtnCls}`}
              title={t.format.clearStyle}
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Shape Grid */}
          <Section title={t.format.nodeShape} isDark={isDark}>
            <div className="grid grid-cols-4 gap-2">
              {SHAPE_IDS.map((shapeId) => {
                const active = (primaryTopic?.shape ?? "auto") === shapeId;
                return (
                  <button
                    key={shapeId}
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: "topic/setStyle",
                        sheetId: sheet.id,
                        topicIds: targetIds,
                        shape: shapeId,
                      })
                    }
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-1.5 py-2 text-[10.5px] transition ${
                      active ? activeBtnCls : idleBtnCls
                    }`}
                  >
                    <ShapeIcon shape={shapeId} />
                    <span>{t.shapes[shapeId]}</span>
                  </button>
                );
              })}
            </div>
          </Section>

          {/* Fill Color */}
          <Section title={t.format.fillColor} isDark={isDark}>
            <div className="grid grid-cols-6 gap-2">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`${t.format.fillColor} ${c.slice(0, 7)}`}
                  title={c.slice(0, 7)}
                  onClick={() =>
                    dispatch({
                      type: "topic/setStyle",
                      sheetId: sheet.id,
                      topicIds: targetIds,
                      style: { fillColor: c },
                    })
                  }
                  className={`h-7 w-full rounded-lg border transition hover:scale-110 ${swatchCls}`}
                  style={{ backgroundColor: hex8ToCss(c) }}
                />
              ))}
            </div>
          </Section>

          {/* Text Color */}
          <Section title={t.format.textColor} isDark={isDark}>
            <div className="grid grid-cols-6 gap-2">
              {SWATCHES.slice(0, 6)
                .concat(["#FFFFFFFF", "#64748BFF"])
                .map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`${t.format.textColor} ${c.slice(0, 7)}`}
                    title={c.slice(0, 7)}
                    onClick={() =>
                      dispatch({
                        type: "topic/setStyle",
                        sheetId: sheet.id,
                        topicIds: targetIds,
                        style: { textColor: c },
                      })
                    }
                    className={`h-7 w-full rounded-lg border transition hover:scale-110 ${swatchCls}`}
                    style={{ backgroundColor: hex8ToCss(c) }}
                  />
                ))}
            </div>
          </Section>

          {/* Font Size */}
          <Section title={t.format.fontSize} isDark={isDark}>
            <div className="flex items-center gap-2">
              {[12, 14, 16, 20, 24].map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: "topic/setStyle",
                      sheetId: sheet.id,
                      topicIds: targetIds,
                      style: { fontSize: sz },
                    })
                  }
                  className={`flex-1 rounded-lg border py-1.5 font-medium transition ${actionBtnCls}`}
                >
                  {sz}
                </button>
              ))}
            </div>
          </Section>

          {/* Per-branch Structure Override */}
          <Section title={t.format.branchStructure} isDark={isDark}>
            <select
              value={primaryTopic?.structure ?? ""}
              onChange={(e) =>
                dispatch({
                  type: "topic/setStructure",
                  sheetId: sheet.id,
                  topicId: primaryId,
                  structure: (e.target.value || undefined) as MindmapStructure | undefined,
                })
              }
              className={`w-full rounded-lg border px-2.5 py-2 outline-none transition ${inputCls}`}
            >
              <option value="">{t.format.inheritStructure}</option>
              {STRUCTURE_IDS.map((structureId) => (
                <option key={structureId} value={structureId}>
                  {t.structures[structureId]}
                </option>
              ))}
            </select>
          </Section>
        </Tabs.Content>

        {/* TAB 2: Canvas Structure & Theme */}
        <Tabs.Content value="canvas" className="flex-1 space-y-5 overflow-y-auto p-4">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[var(--lm-text-secondary)]">
              <span>{t.format.themePresets}</span>
              <button type="button" onClick={onOpenThemeStudio} aria-haspopup="dialog" aria-label={t.format.studio.title}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] px-2.5 text-[var(--lm-text-primary)] hover:border-[var(--lm-iris)] max-md:min-h-10">
                {t.format.studio.title}<span className="text-[var(--lm-text-secondary)]">{THEME_PRESETS.length}</span>
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label={t.format.themePresets}>
              {themeCards(theme, 6).map((preset) => {
                const info = getSkeletonInfo(preset.skeletonId, locale);
                const active = preset.skeletonId === theme.skeletonId;
                return (
                  <button
                    key={preset.skeletonId}
                    type="button"
                    title={`${info.name} · ${getPaletteLabel(preset.paletteId, locale)}\n${info.description}`}
                    aria-pressed={active}
                    onClick={() => { if (!active) setTheme(preset); }}
                    className={`min-w-0 rounded-xl border p-1 text-left transition ${active ? activeBtnCls : idleBtnCls}`}
                  >
                    <ThemePreview preset={preset} appearance={appearance} />
                    <span className="mt-1 flex h-5 items-center justify-between gap-1 px-1.5 text-[11.5px]">
                      <span className="truncate">{info.name}</span>
                      {active && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
                    </span>
                  </button>
                );
              })}
            </div>
            {getSkeleton(theme.skeletonId).illustrations && (
              <button
                type="button"
                role="switch"
                aria-checked={theme.showIllustrations !== false}
                onClick={() => setTheme({ showIllustrations: theme.showIllustrations === false })}
                className="flex w-full items-center justify-between gap-2 rounded-lg bg-[var(--lm-bg-elevated)] px-3 py-2.5 text-left"
              >
                <span className="flex items-center gap-2 font-medium">
                  <ImageIcon aria-hidden="true" className="size-3.5 text-[var(--lm-text-secondary)]" />
                  {t.format.showIllustrations}
                </span>
                <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${theme.showIllustrations !== false ? switchOnCls : switchOffCls}`}>
                  <span className={`absolute top-0.5 left-0.5 size-4 rounded-full shadow-xs transition-transform ${switchThumbCls(theme.showIllustrations !== false)}`} />
                </span>
              </button>
            )}
            {getSkeleton(theme.skeletonId).illustrations && theme.showIllustrations !== false && (
              <button type="button" aria-haspopup="dialog" onClick={() => onOpenArtwork(primaryId)}
                className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] px-3 text-left font-medium hover:border-[var(--lm-iris)]">
                {t.format.studio.artwork}<ArrowUpRight aria-hidden="true" className="size-4" />
              </button>
            )}
          </div>

          <Section title={t.format.canvasStructure} isDark={isDark}>
            <div className="grid grid-cols-3 gap-2">
              {STRUCTURE_IDS.map((structureId) => {
                const active = sheet.structure === structureId;
                const iconColors = isDark
                  ? active
                    ? { root: "#f4f5f8", accent: "#d5d9e2", secondary: "#9ca3b0" }
                    : { root: "#cbd5e1", accent: "#94a3b8", secondary: "#64748b" }
                  : active
                    ? { root: "#111318", accent: "#334155", secondary: "#64748b" }
                    : { root: "#475569", accent: "#64748b", secondary: "#94a3b8" };
                return (
                  <button
                    key={structureId}
                    type="button"
                    onClick={() =>
                      dispatch({ type: "sheet/setLayout", sheetId: sheet.id, structure: structureId })
                    }
                    className={`flex flex-col items-center gap-1.5 rounded-xl border px-2 py-2.5 text-[11px] transition ${
                      active ? activeBtnCls : idleBtnCls
                    }`}
                  >
                    <StructureIcon
                      structure={structureId}
                      rootColor={iconColors.root}
                      accentColor={iconColors.accent}
                      secondaryColor={iconColors.secondary}
                      className="h-6 w-10"
                    />
                    <span>{t.structures[structureId]}</span>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title={t.format.spacing} isDark={isDark}>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["compact", t.format.spacingCompact],
                  ["balanced", t.format.spacingBalanced],
                  ["spacious", t.format.spacingSpacious],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() =>
                    dispatch({ type: "sheet/setLayout", sheetId: sheet.id, spacing: id })
                  }
                  className={`rounded-lg border px-2 py-2 font-medium transition ${
                    sheet.spacing === id ? activeBtnCls : idleBtnCls
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Section>

          <Section title={t.format.skeleton} isDark={isDark}>
            <div className="space-y-2">
              {SKELETON_LIST.map((sk) => {
                const info = getSkeletonInfo(sk.id, locale);
                const active = theme.skeletonId === sk.id && !theme.topicStyles;
                return (
                  <button
                    key={sk.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTheme({ skeletonId: sk.id })}
                    className={`w-full rounded-xl border px-3 py-2.5 text-left transition ${
                      active ? activeBtnCls : idleBtnCls
                    }`}
                  >
                    <div className="font-semibold text-[var(--lm-text-primary)]">
                      {info.name}
                    </div>
                    <div className="mt-0.5 text-[10.5px] leading-snug font-normal text-[var(--lm-text-secondary)]">
                      {info.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title={t.format.palette} isDark={isDark}>
            <div className="grid grid-cols-2 gap-2">
              {PALETTE_LIST.map(({ id }) => {
                const pal = getPalette(id, appearance);
                const active = theme.paletteId === pal.id && !theme.canvasColor && !theme.branchColors;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTheme({ paletteId: pal.id })}
                    className={`flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
                      active ? activeBtnCls : idleBtnCls
                    }`}
                  >
                    <span className="flex h-5 w-8 shrink-0 overflow-hidden rounded-md border border-[var(--lm-border-strong)]" aria-hidden="true">
                      {[pal.canvasBg, pal.rootFill, ...pal.branches.slice(0, 3)].map((color, index) => (
                        <span key={index} className="flex-1" style={{ backgroundColor: hex8ToCss(color) }} />
                      ))}
                    </span>
                    <span className="truncate text-[11.5px] font-medium">{getPaletteLabel(pal.id, locale)}</span>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title={t.format.styleSwitches} isDark={isDark}>
            <div className="space-y-3 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] p-3.5">
              <label className="flex cursor-pointer items-center justify-between">
                <span className="flex items-center gap-2 font-medium text-[var(--lm-text-primary)]">
                  <Palette className="h-3.5 w-3.5 text-[var(--lm-text-secondary)]" /> {t.format.rainbowBranches}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={theme.rainbowBranches}
                  onClick={() =>
                    setTheme({ rainbowBranches: !theme.rainbowBranches })
                  }
                  className={`relative h-5 w-9 rounded-full transition-colors ${
                    theme.rainbowBranches ? switchOnCls : switchOffCls
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full shadow-xs transition-transform ${switchThumbCls(theme.rainbowBranches)}`}
                  />
                </button>
              </label>
              <label className="flex cursor-pointer items-center justify-between">
                <span className="flex items-center gap-2 font-medium text-[var(--lm-text-primary)]">
                  <Pencil className="h-3.5 w-3.5 text-[var(--lm-text-secondary)]" /> {t.format.handdrawn}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={theme.handdrawn}
                  onClick={() =>
                    setTheme({ handdrawn: !theme.handdrawn })
                  }
                  className={`relative h-5 w-9 rounded-full transition-colors ${
                    theme.handdrawn ? switchOnCls : switchOffCls
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full shadow-xs transition-transform ${switchThumbCls(theme.handdrawn)}`}
                  />
                </button>
              </label>
            </div>
          </Section>
        </Tabs.Content>

        {/* TAB 3: Markers, Stickers & Rich Content */}
        <Tabs.Content value="markers" className="flex-1 space-y-5 overflow-y-auto p-4">
          <Section title={t.format.vectorMarkers(MARKER_CATALOG.length)} isDark={isDark}>
            <div className="grid grid-cols-7 gap-2">
              {MARKER_CATALOG.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: "topic/toggleMarker",
                      sheetId: sheet.id,
                      topicId: primaryId,
                      marker: m.id,
                    })
                  }
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold shadow-xs transition hover:scale-110"
                  style={{ backgroundColor: m.bg, color: m.fg }}
                  title={`${t.markerGroups[m.group] ?? m.group}: ${m.id}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </Section>

          <Section title={t.format.stickers} isDark={isDark}>
            <div className="grid grid-cols-4 gap-2">
              {STICKER_CATALOG.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: "topic/setSticker",
                      sheetId: sheet.id,
                      topicId: primaryId,
                      stickerId: primaryTopic?.stickerId === st.id ? undefined : st.id,
                    })
                  }
                  className={`flex h-10 items-center justify-center rounded-xl border text-lg transition hover:scale-105 ${
                    primaryTopic?.stickerId === st.id ? activeBtnCls : idleBtnCls
                  }`}
                  title={t.stickers[st.id] ?? st.label}
                >
                  {st.emoji}
                </button>
              ))}
            </div>
          </Section>

          <Section title={t.format.taskStatus} isDark={isDark}>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: primaryId, status: "todo" })
                }
                className={`rounded-lg border px-2 py-2 font-medium transition ${actionBtnCls}`}
              >
                {t.format.taskTodo}
              </button>
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: primaryId, status: "done" })
                }
                className={`rounded-lg border px-2 py-2 font-medium transition ${actionBtnCls}`}
              >
                {t.format.taskDone}
              </button>
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: primaryId, status: null })
                }
                className={`rounded-lg border px-2 py-2 font-medium transition ${actionBtnCls}`}
              >
                {t.format.taskRemove}
              </button>
            </div>
          </Section>

          <Section title={t.format.equation} isDark={isDark}>
            <input
              type="text"
              placeholder={t.format.equationPlaceholder}
              value={equationDraft}
              onFocus={() => {
                equationFocusedRef.current = true;
              }}
              onChange={(e) => {
                const next = e.target.value;
                setEquationDraft(next);
                pendingEquationRef.current = { sheetId: sheet.id, topicId: primaryId, value: next };
                window.clearTimeout(equationTimerRef.current);
                equationTimerRef.current = window.setTimeout(flushPendingEquation, 150);
              }}
              onBlur={(e) => {
                equationFocusedRef.current = false;
                if (pendingEquationRef.current || e.target.value !== canonicalEquation) {
                  pendingEquationRef.current = { sheetId: sheet.id, topicId: primaryId, value: e.target.value };
                  flushPendingEquation();
                }
              }}
              className={`w-full rounded-lg border px-2.5 py-2 font-mono text-[11.5px] outline-none transition ${inputCls}`}
            />
          </Section>

          <Section title={t.format.labels} isDark={isDark}>
            <input
              type="text"
              placeholder={t.format.labelsPlaceholder}
              value={labelsDraft}
              onFocus={() => {
                labelsFocusedRef.current = true;
                labelsCancelledRef.current = false;
              }}
              onCompositionStart={() => {
                labelsComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                labelsComposingRef.current = false;
              }}
              onChange={(e) => setLabelsDraft(e.target.value)}
              onBlur={() => {
                labelsFocusedRef.current = false;
                labelsComposingRef.current = false;
                if (labelsCancelledRef.current) {
                  labelsCancelledRef.current = false;
                  setLabelsDraft(canonicalLabels);
                  return;
                }
                commitLabelsDraft(labelsDraft);
              }}
              onKeyDown={(e) => {
                if (isImeComposingEvent(e, labelsComposingRef.current)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  commitLabelsDraft(labelsDraft);
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  labelsCancelledRef.current = true;
                  setLabelsDraft(canonicalLabels);
                  e.currentTarget.blur();
                }
              }}
              className={`w-full rounded-lg border px-2.5 py-2 text-[11.5px] outline-none transition ${inputCls}`}
            />
          </Section>

          <Section title={t.format.note} isDark={isDark}>
            <textarea
              rows={3}
              placeholder={t.format.notePlaceholder}
              value={noteDraft}
              onFocus={() => {
                noteFocusedRef.current = true;
              }}
              onChange={(e) => {
                const next = e.target.value;
                setNoteDraft(next);
                pendingNoteRef.current = { sheetId: sheet.id, topicId: primaryId, value: next };
                window.clearTimeout(noteTimerRef.current);
                noteTimerRef.current = window.setTimeout(flushPendingNote, 150);
              }}
              onBlur={(e) => {
                noteFocusedRef.current = false;
                if (pendingNoteRef.current || e.target.value !== canonicalNote) {
                  pendingNoteRef.current = { sheetId: sheet.id, topicId: primaryId, value: e.target.value };
                  flushPendingNote();
                }
              }}
              className={`w-full rounded-lg border p-2.5 text-[11.5px] outline-none transition ${inputCls}`}
            />
          </Section>
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
};

const Section: React.FC<{ title: string; isDark?: boolean; children: React.ReactNode }> = ({
  title,
  children,
}) => (
  <div className="space-y-2.5">
    <div className="text-[11px] font-semibold tracking-wide text-[var(--lm-text-secondary)]">
      {title}
    </div>
    {children}
  </div>
);
