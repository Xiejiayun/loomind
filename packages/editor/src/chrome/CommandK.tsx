import React, { useEffect, useMemo, useRef, useState } from "react";
import { Command } from "cmdk";
import { GitBranch, ListTree, Maximize, Palette, Play, Search, Sparkles, ZoomIn, ZoomOut } from "lucide-react";
import {
  collectAllTopics,
  createThemeCommand,
  getPaletteLabel,
  getSkeletonInfo,
  PALETTE_LIST,
  richTextToPlainText,
  THEME_PRESETS,
  type MindmapLayoutResult,
  type MindmapStructure,
} from "@loomind/core";
import {
  computeCenterCameraForBox,
  computeFitCameraForBounds,
  resetZoomCentered,
  stepZoomCamera,
} from "../canvas/viewport-camera.js";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";

export interface CommandKProps {
  open: boolean;
  isDark?: boolean;
  readOnly?: boolean;
  onOpenChange: (open: boolean) => void;
  layout: MindmapLayoutResult;
  editorRootRef?: React.RefObject<HTMLDivElement | null>;
  viewportRef?: React.RefObject<HTMLDivElement | null>;
  onOpenFind?: () => void;
  onOpenThemeStudio?: () => void;
  onOpenAi?: (initialPrompt?: string) => void;
}

export function shouldHandleCommandKShortcut(editorRoot: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  const focused = document.activeElement as HTMLElement | null;
  if (focused && focused !== document.body && focused !== document.documentElement) {
    return Boolean(editorRoot?.contains(focused));
  }
  const allEditors = document.querySelectorAll("[data-loomind-editor-root]");
  return allEditors.length <= 1;
}

const MAX_RENDERED_COMMAND_TOPICS = 80;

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

export const CommandK: React.FC<CommandKProps> = (props) => {
  const { open, onOpenChange, editorRootRef } = props;
  const pitchMode = useMindmapStore((s) => s.pitchMode);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || pitchMode) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        if (!open && editorRootRef && !shouldHandleCommandKShortcut(editorRootRef.current)) return;
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === "Escape" && open) {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pitchMode, onOpenChange, editorRootRef]);

  if (!open) return null;
  return <CommandKDialog {...props} />;
};

const CommandKDialog: React.FC<CommandKProps> = ({
  open,
  isDark = false,
  readOnly = false,
  onOpenChange,
  layout,
  viewportRef,
  onOpenFind,
  onOpenThemeStudio,
  onOpenAi,
}) => {
  const doc = useMindmapStore((s) => s.doc);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const setCamera = useMindmapStore((s) => s.setCamera);
  const setViewMode = useMindmapStore((s) => s.setViewMode);
  const setPitchMode = useMindmapStore((s) => s.setPitchMode);
  const camera = useMindmapStore((s) => s.camera);
  const { locale, t } = useEditorI18n();
  const [search, setSearch] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const skipFocusRestoreRef = useRef(false);

  useEffect(() => {
    skipFocusRestoreRef.current = false;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (!skipFocusRestoreRef.current && returnFocusRef.current?.isConnected) {
        returnFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, []);

  const sheet = useMemo(
    () => doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0],
    [doc],
  );
  const indexedTopics = useMemo(
    () =>
      Array.from(collectAllTopics(sheet).values()).map((topic) => {
        const text = richTextToPlainText(topic.title);
        const extra = [topic.subtitle, topic.note?.text, ...(topic.labels ?? [])]
          .filter(Boolean)
          .join(" ");
        const searchValue = extra ? `${text} ${extra}` : text;
        return {
          id: topic.id,
          text,
          firstLabel: topic.labels?.[0],
          searchValue,
          searchLower: searchValue.toLowerCase(),
        };
      }),
    [sheet],
  );
  const visibleTopics = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) {
      return indexedTopics.slice(0, MAX_RENDERED_COMMAND_TOPICS);
    }
    const tokens = query.split(/\s+/).filter(Boolean);
    const matches: typeof indexedTopics = [];
    for (let i = 0; i < indexedTopics.length; i++) {
      const item = indexedTopics[i];
      let matched = true;
      for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
        if (!item.searchLower.includes(tokens[tIdx])) {
          matched = false;
          break;
        }
      }
      if (matched) {
        matches.push(item);
        if (matches.length >= MAX_RENDERED_COMMAND_TOPICS) break;
      }
    }
    return matches;
  }, [indexedTopics, search]);
  void open;

  const jumpToTopic = (topicId: string) => {
    skipFocusRestoreRef.current = true;
    selectTopics([topicId]);
    const node = layout.nodes.get(topicId);
    if (node) {
      const rect = viewportRef?.current?.getBoundingClientRect();
      const vw = rect?.width || window.innerWidth;
      const vh = rect?.height || window.innerHeight;
      setCamera(computeCenterCameraForBox(node.contentBox, camera.scale, vw, vh));
    }
    onOpenChange(false);
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (focused && focused !== document.body && focused !== document.documentElement) return;
      const el = viewportRef?.current?.querySelector<HTMLElement>(`[data-topic-id="${CSS.escape(topicId)}"][aria-selected="true"]`);
      el?.focus({ preventScroll: true });
    });
  };

  const itemCls =
    "flex cursor-pointer items-center gap-2.5 rounded-xl border border-transparent px-3 py-2 text-[var(--lm-text-secondary)] transition aria-selected:border-[var(--lm-iris-border)] aria-selected:bg-[var(--lm-iris-soft)] aria-selected:text-[var(--lm-text-primary)]";

  const headingCls =
    "mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-[var(--lm-text-muted)] uppercase";

  return (
    <div
      className={`fixed inset-0 z-50 flex items-start justify-center pt-[13vh] backdrop-blur-md ${
        isDark ? "bg-black/62" : "bg-slate-950/38"
      }`}
      onClick={() => onOpenChange(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t.cmdk.ariaLabel}
        data-editor-theme={isDark ? "dark" : "light"}
        className="lm-editor-theme w-[560px] max-w-[92vw] overflow-hidden rounded-[20px] border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] text-[var(--lm-text-primary)] shadow-[0_28px_72px_rgba(0,0,0,0.48)] backdrop-blur-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== "Tab" || !dialogRef.current) return;
          const focusable = Array.from(
            dialogRef.current.querySelectorAll<HTMLElement>(
              'input, button:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          );
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }}
      >
        <Command label={t.cmdk.ariaLabel}>
          <div className="flex items-center border-b border-[var(--lm-border-subtle)] px-3.5">
            <Search className="mr-2.5 h-4 w-4 shrink-0 text-[var(--lm-text-muted)]" />
            <Command.Input
              autoFocus
              value={search}
              onValueChange={setSearch}
              placeholder={t.cmdk.placeholder}
              className="h-11 w-full bg-transparent text-[13px] text-[var(--lm-text-primary)] placeholder:text-[var(--lm-text-muted)] outline-none"
            />
            <kbd className="ml-2 rounded border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--lm-text-secondary)]">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-80 overflow-y-auto p-1.5 text-[12px]">
            <Command.Empty className="py-6 text-center text-[var(--lm-text-muted)]">{t.cmdk.empty}</Command.Empty>

            {onOpenAi && search.trim() && (
              <Command.Group heading={t.cmdk.groupAi} className={headingCls}>
                <Command.Item
                  value={`ai ask ${search}`}
                  onSelect={() => {
                    onOpenAi(search.trim());
                    onOpenChange(false);
                  }}
                  className={itemCls}
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  <span className="truncate">{t.cmdk.askAi(search.trim())}</span>
                </Command.Item>
              </Command.Group>
            )}

            <Command.Group heading={t.cmdk.groupTopics} className={headingCls}>
              {visibleTopics.map((item) => (
                <Command.Item
                  key={item.id}
                  value={`${item.searchValue} ${item.id}`}
                  onSelect={() => jumpToTopic(item.id)}
                  className={`${itemCls} justify-between`}
                >
                  <span className="truncate font-medium">{item.text}</span>
                  {item.firstLabel && (
                    <span
                      className={`ml-2 rounded px-1.5 py-0.5 text-[10px] ${
                        isDark ? "bg-white/[0.07] text-[#9ca3b0]" : "bg-slate-100 text-[#525b6b]"
                      }`}
                    >
                      {item.firstLabel}
                    </span>
                  )}
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group heading={t.cmdk.groupActions} className={headingCls}>
              {!readOnly && onOpenThemeStudio && (
                <Command.Item onSelect={() => {
                  onOpenChange(false);
                  onOpenThemeStudio();
                }} className={itemCls}>
                  <Palette className="size-3.5" /> {t.format.studio.title}
                </Command.Item>
              )}
              {onOpenFind && (
                <Command.Item
                  onSelect={() => {
                    onOpenFind();
                    onOpenChange(false);
                  }}
                  className={itemCls}
                >
                  <Search className="h-3.5 w-3.5" /> {t.cmdk.findReplace}
                </Command.Item>
              )}
              {onOpenAi && (
                <Command.Item
                  onSelect={() => {
                    onOpenAi();
                    onOpenChange(false);
                  }}
                  className={itemCls}
                >
                  <Sparkles className="h-3.5 w-3.5 opacity-75" /> {t.cmdk.openAiPanel}
                </Command.Item>
              )}
              <Command.Item
                onSelect={() => {
                  setViewMode("outline");
                  onOpenChange(false);
                }}
                className={itemCls}
              >
                <ListTree className="h-3.5 w-3.5" /> {t.cmdk.switchOutline}
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  setPitchMode(true);
                  onOpenChange(false);
                }}
                className={itemCls}
              >
                <Play className="h-3.5 w-3.5" /> {t.cmdk.enterPitch}
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  const rect = viewportRef?.current?.getBoundingClientRect();
                  const vw = rect?.width || window.innerWidth;
                  const vh = rect?.height || window.innerHeight;
                  setCamera(computeFitCameraForBounds(layout.bounds, vw, vh));
                  onOpenChange(false);
                }}
                className={itemCls}
              >
                <Maximize className="h-3.5 w-3.5" /> {t.cmdk.fitView}
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  const rect = viewportRef?.current?.getBoundingClientRect();
                  const vw = rect?.width || window.innerWidth;
                  const vh = rect?.height || window.innerHeight;
                  setCamera(stepZoomCamera(camera, "in", vw, vh));
                  onOpenChange(false);
                }}
                className={itemCls}
              >
                <ZoomIn className="h-3.5 w-3.5" /> {t.cmdk.zoomIn}
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  const rect = viewportRef?.current?.getBoundingClientRect();
                  const vw = rect?.width || window.innerWidth;
                  const vh = rect?.height || window.innerHeight;
                  setCamera(stepZoomCamera(camera, "out", vw, vh));
                  onOpenChange(false);
                }}
                className={itemCls}
              >
                <ZoomOut className="h-3.5 w-3.5" /> {t.cmdk.zoomOut}
              </Command.Item>
              <Command.Item
                onSelect={() => {
                  const rect = viewportRef?.current?.getBoundingClientRect();
                  const vw = rect?.width || window.innerWidth;
                  const vh = rect?.height || window.innerHeight;
                  setCamera(resetZoomCentered(camera, vw, vh, 1));
                  onOpenChange(false);
                }}
                className={itemCls}
              >
                <Maximize className="h-3.5 w-3.5" /> {t.cmdk.resetZoom}
              </Command.Item>
            </Command.Group>

            {!readOnly && (
              <>
                <Command.Group heading={t.cmdk.groupStructure} className={headingCls}>
                  {STRUCTURE_IDS.map((structureId) => (
                    <Command.Item
                      key={structureId}
                      onSelect={() => {
                        dispatch({ type: "sheet/setLayout", sheetId: sheet.id, structure: structureId });
                        onOpenChange(false);
                      }}
                      className={itemCls}
                    >
                      <GitBranch className="h-3.5 w-3.5" /> {t.cmdk.switchStructure(t.structures[structureId])}
                    </Command.Item>
                  ))}
                </Command.Group>

                <Command.Group heading={t.format.themePresets} className={headingCls}>
                  {THEME_PRESETS.map((preset) => {
                    const info = getSkeletonInfo(preset.skeletonId, locale);
                    return (
                      <Command.Item
                        key={preset.skeletonId}
                        keywords={info.keywords}
                        onSelect={() => {
                          dispatch(createThemeCommand(doc, sheet.id, preset));
                          onOpenChange(false);
                        }}
                        className={itemCls}
                      >
                        <Palette className="h-3.5 w-3.5" />
                        {info.name} · {getPaletteLabel(preset.paletteId, locale)}
                      </Command.Item>
                    );
                  })}
                </Command.Group>

                <Command.Group heading={t.cmdk.groupPalette} className={headingCls}>
                  {PALETTE_LIST.map((p) => (
                    <Command.Item
                      key={p.id}
                      onSelect={() => {
                        dispatch(createThemeCommand(doc, sheet.id, { paletteId: p.id }));
                        onOpenChange(false);
                      }}
                      className={itemCls}
                    >
                      <Palette className="h-3.5 w-3.5" /> {t.cmdk.switchPalette(getPaletteLabel(p.id, locale))}
                    </Command.Item>
                  ))}
                </Command.Group>
              </>
            )}
          </Command.List>
        </Command>
      </div>
    </div>
  );
};
