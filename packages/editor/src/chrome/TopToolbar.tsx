import React from "react";
import {
  Download,
  GitBranch,
  ListTree,
  Maximize2,
  PanelRight,
  Play,
  Redo2,
  Sparkles,
  Undo2,
  Upload,
} from "lucide-react";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";

interface TopToolbarProps {
  isDark: boolean;
  accountControl?: React.ReactNode;
  leftPanel?: "none" | "ai" | "outline";
  readOnly?: boolean;
  onToggleAi?: () => void;
  onToggleOutlineSidebar?: () => void;
  onToggleFormat?: () => void;
  onOpenImport?: () => void;
  onOpenExport?: () => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  isDark,
  accountControl,
  leftPanel = "none",
  readOnly = false,
  onToggleAi,
  onToggleOutlineSidebar,
  onToggleFormat,
  onOpenImport,
  onOpenExport,
}) => {
  const viewMode = useMindmapStore((s) => s.viewMode);
  const setViewMode = useMindmapStore((s) => s.setViewMode);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const setZenMode = useMindmapStore((s) => s.setZenMode);
  const setPitchMode = useMindmapStore((s) => s.setPitchMode);
  const formatPanelOpen = useMindmapStore((s) => s.formatPanelOpen);
  const setFormatPanelOpen = useMindmapStore((s) => s.setFormatPanelOpen);
  const canUndo = useMindmapStore((s) => s.canUndo);
  const canRedo = useMindmapStore((s) => s.canRedo);
  const undo = useMindmapStore((s) => s.undo);
  const redo = useMindmapStore((s) => s.redo);
  const { t } = useEditorI18n();

  const focusCls =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lm-accent-border)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--lm-bg-app)]";

  if (zenMode) {
    return (
      <button
        type="button"
        onClick={() => setZenMode(false)}
        className={`fixed right-4 top-3 z-50 rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)]/95 px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] shadow-md backdrop-blur hover:bg-[var(--lm-bg-elevated)] ${focusCls}`}
      >
        {t.toolbar.exitZen}
      </button>
    );
  }

  const hoverCls =
    "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]";

  const borderBtnCls =
    "border-[var(--lm-border-subtle)] bg-transparent text-[var(--lm-text-primary)] hover:border-[var(--lm-border-strong)] hover:bg-[var(--lm-bg-hover)]";

  return (
    <header
      className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--lm-border-subtle)] bg-[var(--lm-bg-app)] px-3 text-xs text-[var(--lm-text-primary)] transition-colors
        max-md:grid max-md:h-auto max-md:grid-cols-[auto_1fr_auto] max-md:gap-0 max-md:px-2 max-[380px]:px-1
        max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_button]:justify-center max-md:[&_button>svg]:size-4"
    >
      {/* Left: Account / Navigation + Left AI Chat / Outline Sidebar Toggles */}
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto max-md:contents">
        {accountControl && (
          <div className="col-span-full flex min-w-0 md:contents max-md:border-b max-md:border-[var(--lm-border-subtle)]">
            {accountControl}
          </div>
        )}
        <div className="flex items-center gap-0.5 max-[380px]:gap-0 md:contents">
          {onToggleAi && (
            <button
              type="button"
              onClick={onToggleAi}
              aria-label={t.aiChat.title}
              aria-pressed={leftPanel === "ai"}
              title={t.toolbar.toggleAiTitle}
              className={`flex shrink-0 items-center gap-1.5 rounded-[6px] border px-2 py-1 text-[11.5px] font-medium transition max-md:border-transparent ${focusCls} ${
                leftPanel === "ai"
                  ? "border-[var(--lm-border-strong)] bg-[var(--lm-accent-soft)] text-[var(--lm-text-primary)]"
                  : borderBtnCls
              }`}
            >
              <Sparkles className="h-3 w-3 opacity-80" />
              <span className="max-[380px]:hidden">{t.aiChat.title}</span>
            </button>
          )}
          {onToggleOutlineSidebar && viewMode === "canvas" && (
            <button
              type="button"
              onClick={onToggleOutlineSidebar}
              aria-label={t.toolbar.outlineSidebar}
              aria-pressed={leftPanel === "outline"}
              title={t.toolbar.toggleOutlineTitle}
              className={`flex shrink-0 items-center gap-1.5 rounded-[6px] border px-2 py-1 text-[11.5px] font-medium transition max-md:border-transparent ${focusCls} ${
                leftPanel === "outline"
                  ? "border-[var(--lm-border-strong)] bg-[var(--lm-accent-soft)] text-[var(--lm-text-primary)]"
                  : borderBtnCls
              }`}
            >
              <ListTree className="h-3 w-3 opacity-80" />
              <span className="hidden sm:inline">{t.toolbar.outlineSidebar}</span>
            </button>
          )}
        </div>
      </div>

      {/* Center: Back-to-Map (when in fullscreen outline) + Undo/Redo */}
      <div className="flex items-center gap-1.5 max-md:justify-center max-md:gap-0">
        {viewMode === "outline" && (
          <button
            type="button"
            onClick={() => setViewMode("canvas")}
            aria-label={t.outliner.backToMap}
            className={`flex items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-[11.5px] font-medium transition ${borderBtnCls} ${focusCls}`}
          >
            <GitBranch className="h-3 w-3" /> <span className="hidden sm:inline">{t.outliner.backToMap}</span>
          </button>
        )}

        {!readOnly && (
          <>
            {viewMode === "outline" && (
              <div className="h-3.5 w-px bg-[var(--lm-border-subtle)]" />
            )}
            <button
              type="button"
              disabled={!canUndo}
              onClick={undo}
              className={`rounded-[5px] p-1.5 disabled:opacity-30 ${hoverCls} ${focusCls}`}
              title={t.toolbar.undo}
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={redo}
              className={`rounded-[5px] p-1.5 disabled:opacity-30 ${hoverCls} ${focusCls}`}
              title={t.toolbar.redo}
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>

      <div className="flex items-center gap-1 max-[380px]:gap-0">
        <button
          type="button"
          onClick={() => setPitchMode(true)}
          className={`hidden items-center gap-1 rounded-[5px] px-2 py-1 text-[11.5px] font-medium md:inline-flex ${hoverCls} ${focusCls}`}
          title={t.toolbar.pitchTitle}
        >
          <Play className="h-3 w-3" /> {t.toolbar.pitch}
        </button>

        <button
          type="button"
          onClick={() => setZenMode(true)}
          className={`hidden rounded-[5px] p-1.5 sm:inline-flex ${hoverCls} ${focusCls}`}
          title={t.toolbar.zenTitle}
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>

        {onOpenImport && (
          <button
            type="button"
            onClick={onOpenImport}
            aria-label={t.toolbar.import}
            title={t.toolbar.import}
            className={`flex items-center gap-1 rounded-[5px] border px-2 py-1 text-[11.5px] font-medium max-md:border-transparent ${borderBtnCls} ${focusCls}`}
          >
            <Upload className="h-3 w-3" />
            <span className="hidden sm:inline">{t.toolbar.import}</span>
          </button>
        )}

        {onOpenExport && (
          <button
            type="button"
            onClick={onOpenExport}
            aria-label={t.toolbar.export}
            title={t.toolbar.export}
            className={`flex items-center gap-1 rounded-[5px] border px-2 py-1 text-[11.5px] font-medium max-md:border-transparent ${borderBtnCls} ${focusCls}`}
          >
            <Download className="h-3 w-3" />
            <span className="hidden sm:inline">{t.toolbar.export}</span>
          </button>
        )}

        {!readOnly && viewMode === "canvas" && (
          <button
            type="button"
            onClick={() => (onToggleFormat ? onToggleFormat() : setFormatPanelOpen(!formatPanelOpen))}
            aria-label={t.toolbar.format}
            aria-pressed={formatPanelOpen}
            className={`flex items-center gap-1 rounded-[5px] px-2 py-1 text-[11.5px] font-medium transition ${focusCls} ${
              formatPanelOpen
                ? "bg-[var(--lm-accent-soft)] text-[var(--lm-text-primary)]"
                : hoverCls
            }`}
            title={t.toolbar.formatTitle}
          >
            <PanelRight className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t.toolbar.format}</span>
          </button>
        )}
      </div>
    </header>
  );
};
