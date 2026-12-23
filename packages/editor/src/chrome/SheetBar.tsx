import React, { useRef, useState } from "react";
import { Map, Maximize, Minus, Plus, X } from "lucide-react";
import { createRichText, createSheet, generateId, type MindmapLayoutResult } from "@loomind/core";
import { computeFitCameraForBounds, resetZoomCentered, stepZoomCamera } from "../canvas/viewport-camera.js";
import { PendingInlineEdit, useMindmapStore, useMindmapStoreApi } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { isImeComposingEvent } from "./input-guards.js";

interface SheetBarProps {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  isDark: boolean;
  readOnly: boolean;
  layout: MindmapLayoutResult;
}

export const SheetBar: React.FC<SheetBarProps> = React.memo(({ layout, isDark, viewportRef, readOnly }) => {
  const storeApi = useMindmapStoreApi();
  const doc = useMindmapStore((s) => s.doc);
  const viewMode = useMindmapStore((s) => s.viewMode);
  const zoomPercent = useMindmapStore((s) => Math.round(s.camera.scale * 100));
  const setCamera = useMindmapStore((s) => s.setCamera);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const minimapOpen = useMindmapStore((s) => s.minimapOpen);
  const setMinimapOpen = useMindmapStore((s) => s.setMinimapOpen);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const { t } = useEditorI18n();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const renameComposingRef = useRef(false);
  const renameSettledRef = useRef(false);
  const activeTabRef = useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const tab = activeTabRef.current;
    const strip = tab?.parentElement;
    if (!tab || !strip) return;
    const reveal = () => {
      const bounds = strip.getBoundingClientRect();
      const selected = tab.getBoundingClientRect();
      if (selected.left < bounds.left || selected.width > bounds.width) {
        strip.scrollLeft += Math.floor(selected.left - bounds.left);
      } else if (selected.right > bounds.right) {
        strip.scrollLeft += Math.ceil(selected.right - bounds.right);
      }
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [doc.activeSheetId, doc.sheets.length, zenMode]);

  if (zenMode) return null;

  const commitRename = (sheetId: string, originalTitle: string) => {
    if (renameSettledRef.current) return;
    renameSettledRef.current = true;
    renameComposingRef.current = false;
    const nextTitle = renameText.trim() || originalTitle;
    if (nextTitle !== originalTitle) {
      dispatch({ type: "sheet/rename", sheetId, title: nextTitle });
    }
    setRenamingId(null);
  };

  const cancelRename = () => {
    if (renameSettledRef.current) return;
    renameSettledRef.current = true;
    renameComposingRef.current = false;
    setRenamingId(null);
  };

  const handleAddSheet = () => {
    const id = generateId("sheet", new Set(doc.deletedIds));
    const idx = doc.sheets.length + 1;
    const sheet = createSheet(id, t.sheetBar.newSheetName(idx));
    sheet.rootTopic.children.forEach((child, index) => {
      child.title = createRichText(`${t.dock.subtopic} ${index + 1}`);
    });
    dispatch({ type: "sheet/add", sheet });
  };

  const getViewportDims = () => {
    const rect = viewportRef.current?.getBoundingClientRect();
    return {
      vw: rect?.width || window.innerWidth,
      vh: rect?.height || window.innerHeight,
    };
  };

  const handleFitView = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const { width: vw, height: vh } = viewport.getBoundingClientRect();
    setCamera(computeFitCameraForBounds(layout.bounds, vw, vh));
  };

  const handleStepZoom = (dir: "in" | "out") => {
    const { vw, vh } = getViewportDims();
    setCamera(stepZoomCamera(storeApi.getState().camera, dir, vw, vh));
  };

  const handleResetZoom = () => {
    const { vw, vh } = getViewportDims();
    setCamera(resetZoomCentered(storeApi.getState().camera, vw, vh, 1));
  };

  return (
    <footer
      className="flex h-11 shrink-0 items-center justify-between border-t border-[var(--lm-border-subtle)] bg-[var(--lm-bg-glass)] px-4 text-xs text-[var(--lm-text-secondary)] backdrop-blur-xl transition-colors
        max-md:h-auto max-md:px-1.5 max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-10"
    >
      {/* Multi-sheet tabs */}
      <div role="tablist" aria-label={t.sheetBar.tabsAria} className="flex min-w-0 items-center gap-2 overflow-x-auto">
        {doc.sheets.map((s, idx) => {
          const active = s.id === doc.activeSheetId;
          return (
            <div
              key={s.id}
              ref={active ? activeTabRef : undefined}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              onClick={() => dispatch({ type: "sheet/switch", sheetId: s.id })}
              onDoubleClick={readOnly ? undefined : () => {
                renameSettledRef.current = false;
                renameComposingRef.current = false;
                setRenamingId(s.id);
                setRenameText(s.title);
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || isImeComposingEvent(e) || renamingId === s.id) return;
                if (e.key === "Backspace" || e.key === "Delete") {
                  e.preventDefault();
                } else if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  dispatch({ type: "sheet/switch", sheetId: s.id });
                } else if (e.key === "F2" && !readOnly) {
                  e.preventDefault();
                  renameSettledRef.current = false;
                  renameComposingRef.current = false;
                  setRenamingId(s.id);
                  setRenameText(s.title);
                } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  const nextIdx = (idx + (e.key === "ArrowRight" ? 1 : -1) + doc.sheets.length) % doc.sheets.length;
                  const nextSheet = doc.sheets[nextIdx];
                  dispatch({ type: "sheet/switch", sheetId: nextSheet.id });
                  const tabs = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]');
                  tabs?.[nextIdx]?.focus();
                }
              }}
              className={`group flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lm-iris-border)] max-md:min-h-11 max-md:shrink-0 ${
                active
                  ? "bg-[var(--lm-iris-soft)] font-medium text-[var(--lm-text-primary)] ring-1 ring-[var(--lm-iris-border)]"
                  : "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
              }`}
            >
              {renamingId === s.id && (renameText.trim() || s.title) !== s.title && <PendingInlineEdit />}
              {renamingId === s.id ? (
                <input
                  value={renameText}
                  autoFocus
                  onChange={(e) => setRenameText(e.target.value)}
                  onCompositionStart={() => {
                    renameComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    renameComposingRef.current = false;
                  }}
                  onBlur={() => commitRename(s.id, s.title)}
                  onKeyDown={(e) => {
                    if (isImeComposingEvent(e, renameComposingRef.current)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      commitRename(s.id, s.title);
                      e.currentTarget.parentElement?.focus();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelRename();
                      e.currentTarget.parentElement?.focus();
                    }
                  }}
                  className="w-20 rounded border border-[var(--lm-accent-border)] bg-transparent px-1 text-[11px] outline-none"
                />
              ) : (
                <span className="max-sm:max-w-[110px] max-sm:truncate">{s.title}</span>
              )}
              {!readOnly && doc.sheets.length > 1 && (
                <button
                  type="button"
                  aria-label={t.sheetBar.removeSheetAria(s.title)}
                  title={t.sheetBar.removeSheetAria(s.title)}
                  onClick={(e) => {
                    e.stopPropagation();
                    const tabList = e.currentTarget.closest('[role="tablist"]');
                    dispatch({ type: "sheet/remove", sheetId: s.id });
                    if (e.detail === 0) {
                      requestAnimationFrame(() => {
                        if (document.activeElement === document.body) {
                          tabList?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
                        }
                      });
                    }
                  }}
                  className="opacity-0 hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}

        {!readOnly && <button
          type="button"
          onClick={handleAddSheet}
          className={`rounded-md p-1.5 transition ${isDark ? "hover:bg-white/[0.07] hover:text-white" : "hover:bg-slate-900/[0.06]"}`}
          title={t.sheetBar.addSheetTitle}
          aria-label={t.sheetBar.addSheetTitle}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>}
      </div>

      {/* Right: Zoom & Minimap (Canvas mode only) */}
      {viewMode === "canvas" ? (
        <div className="flex items-center gap-1.5 max-sm:shrink-0 max-sm:gap-0">
          <button
            type="button"
            onClick={() => handleStepZoom("out")}
            className={`rounded-md p-1.5 transition ${isDark ? "hover:bg-white/[0.07] hover:text-white" : "hover:bg-slate-900/[0.06]"}`}
            title={t.sheetBar.zoomOut}
            aria-label={t.sheetBar.zoomOut}
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleResetZoom}
            className="w-11 text-center font-mono text-[11.5px] hover:underline"
            title={t.sheetBar.resetZoom}
            aria-label={`${t.sheetBar.resetZoom} (${zoomPercent}%)`}
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            onClick={() => handleStepZoom("in")}
            className={`rounded-md p-1.5 transition ${isDark ? "hover:bg-white/[0.07] hover:text-white" : "hover:bg-slate-900/[0.06]"}`}
            title={t.sheetBar.zoomIn}
            aria-label={t.sheetBar.zoomIn}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitView}
            className={`rounded-md p-1.5 transition ${isDark ? "hover:bg-white/[0.07] hover:text-white" : "hover:bg-slate-900/[0.06]"}`}
            title={t.sheetBar.fitView}
            aria-label={t.sheetBar.fitView}
          >
            <Maximize className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setMinimapOpen(!minimapOpen)}
            aria-pressed={minimapOpen}
            className={`rounded-md p-1.5 transition max-[360px]:hidden ${
              minimapOpen
                ? isDark
                  ? "bg-white/[0.12] text-white"
                  : "bg-slate-900/[0.1] text-[#111318]"
                : isDark
                  ? "hover:bg-white/[0.07] hover:text-white"
                  : "hover:bg-slate-900/[0.06]"
            }`}
            title={t.sheetBar.minimap}
            aria-label={t.sheetBar.minimap}
          >
            <Map className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="text-[11px] opacity-60">{t.sheetBar.outlineMode}</div>
      )}
    </footer>
  );
});
SheetBar.displayName = "SheetBar";
