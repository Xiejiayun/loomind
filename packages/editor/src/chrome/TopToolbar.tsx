import React from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Download,
  FileCheck2,
  GitBranch,
  History,
  ListTree,
  Maximize2,
  MoreHorizontal,
  Palette,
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
  onOpenThemeStudio?: () => void;
  onOpenImport?: () => void;
  onOpenExport?: () => void;
  onOpenDecisionBrief?: () => void;
  onOpenProposalRecovery?: () => void;
  proposalRecoveryCount?: number;
}

export const TopToolbar: React.FC<TopToolbarProps> = React.memo(({
  isDark,
  accountControl,
  leftPanel = "none",
  readOnly = false,
  onToggleAi,
  onToggleOutlineSidebar,
  onToggleFormat,
  onOpenThemeStudio,
  onOpenImport,
  onOpenExport,
  onOpenDecisionBrief,
  onOpenProposalRecovery,
  proposalRecoveryCount = 0,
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
  const proposalRecoveryLabel = `${t.proposalRecovery.title} (${proposalRecoveryCount})`;

  const focusCls =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lm-accent-border)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--lm-bg-app)]";

  if (zenMode) {
    return (
      <button
        type="button"
        onClick={() => setZenMode(false)}
        className={`absolute right-4 top-3 z-50 rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)]/95 px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] shadow-md backdrop-blur hover:bg-[var(--lm-bg-elevated)] ${focusCls}`}
      >
        {t.toolbar.exitZen}
      </button>
    );
  }

  const hoverCls =
    "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]";

  const ghostBtnCls =
    "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]";

  const activePillCls =
    "bg-[var(--lm-iris-soft)] text-[var(--lm-text-primary)] ring-1 ring-[var(--lm-iris-border)]";

  const menuItemCls =
    "flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:min-h-11";

  const dividerCls = "hidden h-4 w-px shrink-0 bg-[var(--lm-border-subtle)] md:@[880px]/toolbar:block";
  const hasLeftPanelToggles = Boolean(onToggleAi || (onToggleOutlineSidebar && viewMode === "canvas"));

  return (
    <header
      className="@container/toolbar relative z-20 w-full shrink-0 border-b border-[var(--lm-border-subtle)] bg-[var(--lm-bg-glass)] text-xs text-[var(--lm-text-primary)] backdrop-blur-xl transition-colors"
    >
      <div
        className="grid h-auto w-full grid-cols-[auto_1fr_auto] items-center gap-0 px-1.5 max-[380px]:px-1 max-[330px]:px-0
          max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11 max-md:[&_button]:justify-center max-md:[&_button>svg]:size-4
          md:@[880px]/toolbar:flex md:@[880px]/toolbar:h-[51px] md:@[880px]/toolbar:justify-between md:@[880px]/toolbar:gap-2 md:@[880px]/toolbar:px-3
          md:@[1280px]/toolbar:gap-3 md:@[1280px]/toolbar:px-4"
      >
        {/* Left: Host Context + Panel Toggles */}
        <div className="contents md:@[880px]/toolbar:flex md:@[880px]/toolbar:min-w-0 md:@[880px]/toolbar:flex-1 md:@[880px]/toolbar:items-center md:@[880px]/toolbar:gap-1.5 md:@[1280px]/toolbar:gap-2">
          {accountControl && (
            <div className="lm-toolbar-host col-span-full flex min-w-0 items-center border-b border-[var(--lm-border-subtle)] md:@[880px]/toolbar:shrink md:@[880px]/toolbar:border-b-0">
              {accountControl}
            </div>
          )}
          {accountControl && hasLeftPanelToggles && <div className={dividerCls} aria-hidden="true" />}
          <div className="flex shrink-0 items-center gap-0 md:@[880px]/toolbar:gap-1 md:@[1280px]/toolbar:gap-1.5">
            {onToggleAi && (
              <button
                type="button"
                onClick={onToggleAi}
                aria-label={t.aiChat.title}
                aria-pressed={leftPanel === "ai"}
                title={t.toolbar.toggleAiTitle}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition @[1280px]/toolbar:px-2.5 ${focusCls} ${
                  leftPanel === "ai" ? activePillCls : ghostBtnCls
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 opacity-85" />
                <span className="hidden @[560px]/toolbar:inline">{t.aiChat.title}</span>
              </button>
            )}
            {onToggleOutlineSidebar && viewMode === "canvas" && (
              <button
                type="button"
                onClick={onToggleOutlineSidebar}
                aria-label={t.toolbar.outlineSidebar}
                aria-pressed={leftPanel === "outline"}
                title={t.toolbar.toggleOutlineTitle}
                className={`${readOnly ? "flex" : "hidden sm:flex"} shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition @[1280px]/toolbar:px-2.5 ${focusCls} ${
                  leftPanel === "outline" ? activePillCls : ghostBtnCls
                }`}
              >
                <ListTree className="h-3.5 w-3.5 shrink-0 opacity-85" />
                <span className="hidden @[1480px]/toolbar:inline">{t.toolbar.outlineSidebar}</span>
              </button>
            )}
          </div>
        </div>

        {/* Center: Back-to-Map (when in fullscreen outline) + Undo/Redo */}
        <div className="flex shrink-0 items-center justify-center gap-0 md:@[880px]/toolbar:justify-start md:@[880px]/toolbar:gap-1 md:@[1280px]/toolbar:gap-1.5">
          {viewMode === "outline" && (
            <button
              type="button"
              onClick={() => setViewMode("canvas")}
              aria-label={t.outliner.backToMap}
              className={`flex items-center gap-1.5 rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] transition hover:border-[var(--lm-border-strong)] hover:bg-[var(--lm-bg-hover)] ${focusCls}`}
            >
              <GitBranch className="h-3.5 w-3.5" /> <span className="hidden @[560px]/toolbar:inline">{t.outliner.backToMap}</span>
            </button>
          )}

          {!readOnly && (
            <>
              {viewMode === "outline" && (
                <div className="mx-1 h-4 w-px bg-[var(--lm-border-subtle)] max-sm:hidden" />
              )}
              <button
                type="button"
                disabled={!canUndo}
                onClick={undo}
                aria-label={t.toolbar.undo}
                className={`rounded-lg p-2 disabled:opacity-30 ${hoverCls} ${focusCls}`}
                title={t.toolbar.undo}
              >
                <Undo2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={redo}
                aria-label={t.toolbar.redo}
                className={`rounded-lg p-2 disabled:opacity-30 ${hoverCls} ${focusCls}`}
                title={t.toolbar.redo}
              >
                <Redo2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        {/* Right: Present / File / Inspector + Compact Overflow Menu */}
        <div className="flex shrink-0 items-center justify-end gap-0 md:@[880px]/toolbar:gap-1 md:@[1280px]/toolbar:gap-1.5">
          <button
            type="button"
            onClick={() => setPitchMode(true)}
            className={`hidden items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium @[1000px]/toolbar:inline-flex @[1280px]/toolbar:px-2.5 ${hoverCls} ${focusCls}`}
            title={t.toolbar.pitchTitle}
          >
            <Play className="h-3.5 w-3.5 shrink-0" /> {t.toolbar.pitch}
          </button>

          <button
            type="button"
            onClick={() => setZenMode(true)}
            aria-label={t.toolbar.zenTitle}
            className={`hidden rounded-lg p-2 @[1000px]/toolbar:inline-flex ${hoverCls} ${focusCls}`}
            title={t.toolbar.zenTitle}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>

          {(onOpenImport || onOpenExport) && (
            <div className="mx-0.5 hidden h-4 w-px shrink-0 bg-[var(--lm-border-subtle)] @[1000px]/toolbar:block @[1280px]/toolbar:mx-1" aria-hidden="true" />
          )}

          {onOpenImport && (
            <button
              type="button"
              onClick={onOpenImport}
              aria-label={t.toolbar.import}
              title={t.toolbar.import}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition @[1180px]/toolbar:px-2.5 ${ghostBtnCls} ${focusCls}`}
            >
              <Upload className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[1180px]/toolbar:inline">{t.toolbar.import}</span>
            </button>
          )}

          {onOpenDecisionBrief && <button type="button" onClick={onOpenDecisionBrief} aria-label={t.decisionBrief.title} title={t.decisionBrief.title}
            className={`hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium min-[368px]:flex ${activePillCls} ${focusCls}`}>
            <FileCheck2 className="h-3.5 w-3.5 shrink-0"/><span className="hidden @[1660px]/toolbar:inline">{t.decisionBrief.title}</span>
          </button>}
          {onOpenExport && (
            <button
              type="button"
              onClick={onOpenExport}
              aria-label={t.toolbar.export}
              title={t.toolbar.export}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition @[1180px]/toolbar:px-2.5 ${ghostBtnCls} ${focusCls}`}
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden @[1180px]/toolbar:inline">{t.toolbar.export}</span>
            </button>
          )}

          {onOpenProposalRecovery && <button type="button" onClick={onOpenProposalRecovery}
            aria-label={proposalRecoveryLabel} title={proposalRecoveryLabel}
            className={`hidden shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium @[1000px]/toolbar:inline-flex ${ghostBtnCls} ${focusCls}`}>
            <History className="h-3.5 w-3.5 shrink-0"/><span>{proposalRecoveryCount}</span>
          </button>}

          {!readOnly && viewMode === "canvas" && (
            <>
              <div className={dividerCls} aria-hidden="true" />
              {onOpenThemeStudio && (
                <button type="button" onClick={onOpenThemeStudio} title={t.format.studio.title}
                  aria-label={t.format.studio.title} aria-haspopup="dialog"
                  className={`hidden shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition @[1000px]/toolbar:inline-flex ${ghostBtnCls} ${focusCls}`}>
                  <Palette className="size-3.5 shrink-0" />
                  <span className="hidden @[1380px]/toolbar:inline">{t.format.studio.title}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => (onToggleFormat ? onToggleFormat() : setFormatPanelOpen(!formatPanelOpen))}
                aria-label={t.toolbar.format}
                aria-pressed={formatPanelOpen}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition @[1180px]/toolbar:px-2.5 ${focusCls} ${
                  formatPanelOpen ? activePillCls : ghostBtnCls
                }`}
                title={t.toolbar.formatTitle}
              >
                <PanelRight className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden @[1180px]/toolbar:inline">{t.toolbar.format}</span>
              </button>
            </>
          )}

          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                aria-label={t.toolbar.more}
                title={t.toolbar.more}
                className={`inline-flex items-center justify-center rounded-lg p-2 transition @[1000px]/toolbar:hidden ${hoverCls} ${focusCls}`}
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="bottom"
                align="end"
                sideOffset={6}
                collisionPadding={8}
                data-editor-theme={isDark ? "dark" : "light"}
                className="lm-editor-theme z-50 max-h-[var(--radix-popover-content-available-height)] w-48 overflow-y-auto overscroll-contain rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-1.5 text-xs text-[var(--lm-text-primary)] shadow-2xl backdrop-blur-2xl"
              >
                <div className="px-2.5 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wider text-[var(--lm-text-muted)]">
                  {t.toolbar.viewSection}
                </div>
                {!readOnly && viewMode === "canvas" && onOpenThemeStudio && (
                  <Popover.Close asChild>
                    <button type="button" onClick={onOpenThemeStudio} aria-haspopup="dialog" className={menuItemCls}>
                      <Palette className="size-3.5 shrink-0" /><span>{t.format.studio.title}</span>
                    </button>
                  </Popover.Close>
                )}
                {onOpenProposalRecovery && <Popover.Close asChild>
                  <button type="button" onClick={onOpenProposalRecovery} aria-label={proposalRecoveryLabel} className={menuItemCls}>
                    <History className="h-3.5 w-3.5 shrink-0"/><span>{proposalRecoveryLabel}</span>
                  </button>
                </Popover.Close>}
                {onOpenDecisionBrief && <Popover.Close asChild>
                  <button type="button" onClick={onOpenDecisionBrief} className={`min-[368px]:hidden ${menuItemCls}`}>
                    <FileCheck2 className="h-3.5 w-3.5 shrink-0" /><span>{t.decisionBrief.title}</span>
                  </button>
                </Popover.Close>}
                {!readOnly && onToggleOutlineSidebar && viewMode === "canvas" && (
                  <Popover.Close asChild>
                    <button
                      type="button"
                      onClick={onToggleOutlineSidebar}
                      className={`sm:hidden ${menuItemCls} ${leftPanel === "outline" ? activePillCls : ""}`}
                    >
                      <ListTree className="h-3.5 w-3.5 shrink-0" />
                      <span>{t.toolbar.outlineSidebar}</span>
                    </button>
                  </Popover.Close>
                )}
                <Popover.Close asChild>
                  <button
                    type="button"
                    onClick={() => setPitchMode(true)}
                    className={menuItemCls}
                  >
                    <Play className="h-3.5 w-3.5 shrink-0" />
                    <span>{t.toolbar.pitch}</span>
                  </button>
                </Popover.Close>
                <Popover.Close asChild>
                  <button
                    type="button"
                    onClick={() => setZenMode(true)}
                    className={menuItemCls}
                  >
                    <Maximize2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{t.toolbar.zenTitle}</span>
                  </button>
                </Popover.Close>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
    </header>
  );
});
TopToolbar.displayName = "TopToolbar";
