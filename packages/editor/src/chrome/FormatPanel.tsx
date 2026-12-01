import React, { useEffect, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { ClipboardCopy, ClipboardPaste, Eraser, Palette, Pencil, X } from "lucide-react";
import {
  collectAllTopics,
  getPaletteLabel,
  getSkeletonInfo,
  hex8ToCss,
  PALETTE_LIST,
  SKELETON_LIST,
  type MindmapStructure,
  type MindmapThemeConfig,
  type MindmapTopic,
  type TopicShape,
} from "@loomind/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { MARKER_CATALOG, STICKER_CATALOG } from "./markers-catalog.js";
import { StructureIcon } from "./structure-icons.js";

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

export const FormatPanel: React.FC<{ isDark: boolean }> = ({ isDark }) => {
  const open = useMindmapStore((s) => s.formatPanelOpen);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const viewMode = useMindmapStore((s) => s.viewMode);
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

  if (!open || zenMode || viewMode === "outline") return null;

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const theme = { ...doc.theme, ...sheet.theme };
  const setTheme = (patch: Partial<MindmapThemeConfig>) => dispatch({ type: "theme/set", sheetId: sheet.theme ? sheet.id : undefined, patch });
  const topicMap = collectAllTopics(sheet);
  const primaryId = selectedTopicIds[0] ?? sheet.rootTopic.id;
  const primaryTopic = topicMap.get(primaryId);
  const primaryDepth = Math.max(0, findTopicDepth(sheet.rootTopic, primaryId));
  const targetIds =
    styleScope === "all"
      ? Array.from(topicMap.keys())
      : styleScope === "level"
        ? collectIdsByDepth(sheet.rootTopic, primaryDepth)
        : selectedTopicIds.length > 0
          ? selectedTopicIds
          : Array.from(topicMap.keys());

  const activeBtnCls = isDark
    ? "border-white/[0.28] bg-white/[0.11] font-semibold text-[#f4f5f8]"
    : "border-slate-900/30 bg-slate-900/[0.07] font-semibold text-[#111318] shadow-2xs";
  const idleBtnCls = isDark
    ? "border-white/[0.08] bg-[#1c1f26] text-[#c7cdd8] hover:border-white/[0.18] hover:bg-[#242832] hover:text-[#f4f5f8]"
    : "border-slate-900/[0.1] bg-white text-[#525b6b] hover:border-slate-900/[0.2] hover:bg-slate-50 hover:text-[#111318]";
  const actionBtnCls = isDark
    ? "border-white/[0.08] bg-[#1c1f26] text-[#d5d9e2] hover:border-white/[0.18] hover:bg-[#242832] hover:text-white"
    : "border-slate-900/[0.1] bg-white text-[#2c3340] hover:border-slate-900/[0.2] hover:bg-slate-50 hover:text-[#111318]";
  const inputCls = isDark
    ? "border-white/[0.1] bg-[#1c1f26] text-[#f4f5f8] placeholder:text-[#646b78] focus:border-white/[0.28]"
    : "border-slate-900/[0.12] bg-white text-[#111318] placeholder:text-[#8c95a4] focus:border-slate-900/35";
  const swatchCls = isDark
    ? "border-white/[0.16] hover:border-white/40"
    : "border-slate-900/[0.14] hover:border-slate-900/35";
  const scopeTrackCls = isDark ? "bg-[#0b0c0e]" : "bg-slate-100";
  const scopeActiveCls = isDark
    ? "bg-[#242832] text-[#f4f5f8] shadow-2xs"
    : "bg-white text-[#111318] shadow-2xs";
  const scopeIdleCls = isDark
    ? "text-[#9ca3b0] hover:text-[#f4f5f8]"
    : "text-[#525b6b] hover:text-[#111318]";
  const switchOnCls = isDark ? "bg-[#ededef]" : "bg-[#14161b]";
  const switchOffCls = isDark ? "bg-white/[0.16]" : "bg-slate-300";
  const switchThumbCls = (checked: boolean) =>
    checked
      ? isDark
        ? "translate-x-4 bg-[#0b0c0e]"
        : "translate-x-4 bg-white"
      : isDark
        ? "translate-x-0 bg-[#d5d9e2]"
        : "translate-x-0 bg-white";

  return (
    <aside
      className={`absolute inset-y-0 right-0 z-40 flex w-[300px] max-w-full shrink-0 flex-col border-l text-xs shadow-xl transition-colors max-md:w-full max-md:border-l-0 md:static md:h-full md:shadow-none ${
        isDark
          ? "border-white/[0.075] bg-[#15171c] text-[#f4f5f8]"
          : "border-slate-900/[0.08] bg-white text-[#111318]"
      }`}
    >
      <Tabs.Root defaultValue="canvas" className="flex h-full flex-col">
        <div
          className={`flex items-center border-b ${
            isDark ? "border-white/[0.075] bg-[#0b0c0e]" : "border-slate-900/[0.08] bg-[#f7f8fa]"
          }`}
        >
          <Tabs.List className="grid flex-1 grid-cols-3 p-1">
            <Tabs.Trigger
              value="style"
              className={`rounded-[5px] py-1.5 text-[11px] font-medium transition max-md:py-2.5 max-md:text-[12px] ${
                isDark
                  ? "text-[#9ca3b0] data-[state=active]:bg-[#1c1f26] data-[state=active]:text-[#f4f5f8]"
                  : "text-[#525b6b] data-[state=active]:bg-white data-[state=active]:text-[#111318] data-[state=active]:shadow-2xs"
              }`}
            >
              {t.format.tabStyle}
            </Tabs.Trigger>
            <Tabs.Trigger
              value="canvas"
              className={`rounded-[5px] py-1.5 text-[11px] font-medium transition max-md:py-2.5 max-md:text-[12px] ${
                isDark
                  ? "text-[#9ca3b0] data-[state=active]:bg-[#1c1f26] data-[state=active]:text-[#f4f5f8]"
                  : "text-[#525b6b] data-[state=active]:bg-white data-[state=active]:text-[#111318] data-[state=active]:shadow-2xs"
              }`}
            >
              {t.format.tabCanvas}
            </Tabs.Trigger>
            <Tabs.Trigger
              value="markers"
              className={`rounded-[5px] py-1.5 text-[11px] font-medium transition max-md:py-2.5 max-md:text-[12px] ${
                isDark
                  ? "text-[#9ca3b0] data-[state=active]:bg-[#1c1f26] data-[state=active]:text-[#f4f5f8]"
                  : "text-[#525b6b] data-[state=active]:bg-white data-[state=active]:text-[#111318] data-[state=active]:shadow-2xs"
              }`}
            >
              {t.format.tabMarkers}
            </Tabs.Trigger>
          </Tabs.List>
          <button
            type="button"
            onClick={() => setFormatPanelOpen(false)}
            aria-label={t.aiChat.closeAria}
            className={`mr-1 inline-grid size-10 shrink-0 place-items-center rounded-[6px] transition md:hidden ${
              isDark
                ? "text-[#9ca3b0] hover:bg-white/[0.07] hover:text-white"
                : "text-[#525b6b] hover:bg-slate-200/70"
            }`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* TAB 1: Node Style */}
        <Tabs.Content value="style" className="flex-1 space-y-4 overflow-y-auto p-3">
          {/* Apply Scope Selector */}
          <Section title={t.format.scopeTitle(targetIds.length)} isDark={isDark}>
            <div className={`grid grid-cols-3 gap-1 rounded-lg p-0.5 text-[11px] ${scopeTrackCls}`}>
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
                  className={`rounded-md py-1 font-medium transition ${
                    styleScope === id ? scopeActiveCls : scopeIdleCls
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Section>

          {/* Format Painter */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                primaryTopic &&
                setStyleClipboard({ shape: primaryTopic.shape, style: primaryTopic.style })
              }
              className={`flex flex-1 items-center justify-center gap-1 rounded border py-1.5 transition ${actionBtnCls}`}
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
              className={`flex flex-1 items-center justify-center gap-1 rounded border py-1.5 transition disabled:opacity-40 ${actionBtnCls}`}
            >
              <ClipboardPaste className="h-3.5 w-3.5" /> {t.format.pasteStyle}
            </button>
            <button
              type="button"
              onClick={() =>
                dispatch({ type: "topic/setStyle", sheetId: sheet.id, topicIds: targetIds, clear: true })
              }
              className={`rounded border p-1.5 transition ${actionBtnCls}`}
              title={t.format.clearStyle}
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Shape Grid */}
          <Section title={t.format.nodeShape} isDark={isDark}>
            <div className="grid grid-cols-4 gap-1.5">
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
                    className={`flex flex-col items-center gap-1 rounded-lg border py-1.5 text-[10px] transition ${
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
            <div className="grid grid-cols-6 gap-1.5">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: "topic/setStyle",
                      sheetId: sheet.id,
                      topicIds: targetIds,
                      style: { fillColor: c },
                    })
                  }
                  className={`h-6 w-full rounded border transition hover:scale-110 ${swatchCls}`}
                  style={{ backgroundColor: hex8ToCss(c) }}
                />
              ))}
            </div>
          </Section>

          {/* Text Color */}
          <Section title={t.format.textColor} isDark={isDark}>
            <div className="grid grid-cols-6 gap-1.5">
              {SWATCHES.slice(0, 6)
                .concat(["#FFFFFFFF", "#64748BFF"])
                .map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      dispatch({
                        type: "topic/setStyle",
                        sheetId: sheet.id,
                        topicIds: targetIds,
                        style: { textColor: c },
                      })
                    }
                    className={`h-6 w-full rounded border transition hover:scale-110 ${swatchCls}`}
                    style={{ backgroundColor: hex8ToCss(c) }}
                  />
                ))}
            </div>
          </Section>

          {/* Font Size */}
          <Section title={t.format.fontSize} isDark={isDark}>
            <div className="flex items-center gap-1.5">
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
                  className={`flex-1 rounded border py-1 transition ${actionBtnCls}`}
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
              className={`w-full rounded border px-2 py-1.5 outline-none transition ${inputCls}`}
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
        <Tabs.Content value="canvas" className="flex-1 space-y-4 overflow-y-auto p-3">
          <Section title={t.format.canvasStructure} isDark={isDark}>
            <div className="grid grid-cols-3 gap-1.5">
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
                    className={`flex flex-col items-center gap-1 rounded-xl border px-1.5 py-2 text-[11px] transition ${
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
            <div className="grid grid-cols-3 gap-1.5">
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
                  className={`rounded border py-1.5 transition ${
                    sheet.spacing === id ? activeBtnCls : idleBtnCls
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </Section>

          <Section title={t.format.skeleton} isDark={isDark}>
            <div className="space-y-1.5">
              {SKELETON_LIST.map((sk) => {
                const info = getSkeletonInfo(sk.id, locale);
                const active = theme.skeletonId === sk.id && !theme.topicStyles;
                return (
                  <button
                    key={sk.id}
                    type="button"
                    onClick={() => setTheme({ skeletonId: sk.id })}
                    className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                      active ? activeBtnCls : idleBtnCls
                    }`}
                  >
                    <div className={`font-semibold ${isDark ? "text-[#f4f5f8]" : "text-[#111318]"}`}>
                      {info.name}
                    </div>
                    <div className={`text-[10px] font-normal ${isDark ? "text-[#9ca3b0]" : "text-[#525b6b]"}`}>
                      {info.description}
                    </div>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title={t.format.palette} isDark={isDark}>
            <div className="grid grid-cols-2 gap-1.5">
              {PALETTE_LIST.map((pal) => {
                const active = theme.paletteId === pal.id && !theme.canvasColor && !theme.branchColors;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    onClick={() => setTheme({ paletteId: pal.id })}
                    className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition ${
                      active ? activeBtnCls : idleBtnCls
                    }`}
                  >
                    <span
                      className={`flex h-5 w-5 shrink-0 overflow-hidden rounded-full border ${
                        isDark ? "border-white/20" : "border-black/15"
                      }`}
                      style={{ backgroundColor: hex8ToCss(pal.canvasBg) }}
                    >
                      <span
                        className="h-full w-1/2"
                        style={{ backgroundColor: hex8ToCss(pal.rootFill) }}
                      />
                      <span
                        className="h-full w-1/2"
                        style={{ backgroundColor: hex8ToCss(pal.branches[0]) }}
                      />
                    </span>
                    <span className="truncate text-[11px] font-medium">{getPaletteLabel(pal.id, locale)}</span>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title={t.format.styleSwitches} isDark={isDark}>
            <div
              className={`space-y-2 rounded-xl border p-2.5 ${
                isDark
                  ? "border-white/[0.08] bg-[#1c1f26]"
                  : "border-slate-900/[0.08] bg-[#f7f8fa]"
              }`}
            >
              <label className="flex cursor-pointer items-center justify-between">
                <span className={`flex items-center gap-2 font-medium ${isDark ? "text-[#e4e6eb]" : "text-[#2c3340]"}`}>
                  <Palette className={`h-3.5 w-3.5 ${isDark ? "text-[#9ca3b0]" : "text-[#525b6b]"}`} /> {t.format.rainbowBranches}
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
                <span className={`flex items-center gap-2 font-medium ${isDark ? "text-[#e4e6eb]" : "text-[#2c3340]"}`}>
                  <Pencil className={`h-3.5 w-3.5 ${isDark ? "text-[#9ca3b0]" : "text-[#525b6b]"}`} /> {t.format.handdrawn}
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
        <Tabs.Content value="markers" className="flex-1 space-y-4 overflow-y-auto p-3">
          <Section title={t.format.vectorMarkers(MARKER_CATALOG.length)} isDark={isDark}>
            <div className="grid grid-cols-7 gap-1.5">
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
                  className="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold shadow-xs transition hover:scale-110"
                  style={{ backgroundColor: m.bg, color: m.fg }}
                  title={`${t.markerGroups[m.group] ?? m.group}: ${m.id}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </Section>

          <Section title={t.format.stickers} isDark={isDark}>
            <div className="grid grid-cols-4 gap-1.5">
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
                  className={`flex h-9 items-center justify-center rounded-lg border text-lg transition hover:scale-105 ${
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
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: primaryId, status: "todo" })
                }
                className={`rounded border py-1.5 transition ${actionBtnCls}`}
              >
                {t.format.taskTodo}
              </button>
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: primaryId, status: "done" })
                }
                className={`rounded border py-1.5 transition ${actionBtnCls}`}
              >
                {t.format.taskDone}
              </button>
              <button
                type="button"
                onClick={() =>
                  dispatch({ type: "topic/toggleTask", sheetId: sheet.id, topicId: primaryId, status: null })
                }
                className={`rounded border py-1.5 transition ${actionBtnCls}`}
              >
                {t.format.taskRemove}
              </button>
            </div>
          </Section>

          <Section title={t.format.equation} isDark={isDark}>
            <input
              type="text"
              placeholder={t.format.equationPlaceholder}
              value={primaryTopic?.equation?.latex ?? ""}
              onChange={(e) =>
                dispatch({
                  type: "topic/setEquation",
                  sheetId: sheet.id,
                  topicId: primaryId,
                  latex: e.target.value,
                })
              }
              className={`w-full rounded border px-2 py-1.5 font-mono text-[11px] outline-none transition ${inputCls}`}
            />
          </Section>

          <Section title={t.format.labels} isDark={isDark}>
            <input
              type="text"
              placeholder={t.format.labelsPlaceholder}
              value={(primaryTopic?.labels ?? []).join(", ")}
              onChange={(e) =>
                dispatch({
                  type: "topic/setLabels",
                  sheetId: sheet.id,
                  topicId: primaryId,
                  labels: e.target.value.split(/[,，]/),
                })
              }
              className={`w-full rounded border px-2 py-1.5 text-[11px] outline-none transition ${inputCls}`}
            />
          </Section>

          <Section title={t.format.note} isDark={isDark}>
            <textarea
              rows={3}
              placeholder={t.format.notePlaceholder}
              value={primaryTopic?.note?.text ?? ""}
              onChange={(e) =>
                dispatch({
                  type: "topic/setNote",
                  sheetId: sheet.id,
                  topicId: primaryId,
                  text: e.target.value,
                })
              }
              className={`w-full rounded border p-2 text-[11px] outline-none transition ${inputCls}`}
            />
          </Section>
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
};

const Section: React.FC<{ title: string; isDark: boolean; children: React.ReactNode }> = ({
  title,
  isDark,
  children,
}) => (
  <div className="space-y-1.5">
    <div className={`text-[11px] font-semibold ${isDark ? "text-[#9ca3b0]" : "text-[#525b6b]"}`}>
      {title}
    </div>
    {children}
  </div>
);
