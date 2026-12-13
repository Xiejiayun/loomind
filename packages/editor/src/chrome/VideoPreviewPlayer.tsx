import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink, LocateFixed, Maximize2, Minimize2, Play, X } from "lucide-react";
import { buildYouTubeEmbedUrl, buildYouTubeWatchUrl, formatVideoTimestamp } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";

export interface VideoPreviewTarget {
  videoId: string;
  startSeconds: number;
  title?: string;
  topicId?: string;
  /** Incrementing nonce forces reload/re-seek when clicking the same citation again. */
  nonce: number;
}

export interface VideoPreviewPlayerProps {
  target: VideoPreviewTarget | null;
  isDark: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** When the right-side EvidenceDrawer is open, shift left to avoid overlapping its content. */
  avoidRightDrawer?: boolean;
  onJumpToTopic?: (topicId: string) => void;
  onClose: () => void;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

const COMPACT_W = 360;
const COMPACT_H = 203;
const EXPANDED_W = 560;
const EXPANDED_H = 315;
const MIN_PLAYER_DIM = 200;

export const VideoPreviewPlayer: React.FC<VideoPreviewPlayerProps> = ({
  target,
  isDark,
  containerRef,
  avoidRightDrawer = false,
  onJumpToTopic,
  onClose,
  returnFocusRef,
}) => {
  const { t } = useEditorI18n();
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [containerTooSmall, setContainerTooSmall] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  // When a new clip or re-seek arrives, ensure the player is expanded (uncollapsed) so playback starts fresh.
  useEffect(() => {
    if (!target) return;
    setCollapsed(false);
  }, [target]);

  // Verify container can host at least 200x200 playback region per YouTube minimum functionality rules,
  // and track container width so we only shift clear of EvidenceDrawer when horizontal room exists.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof window === "undefined") {
      setContainerTooSmall(false);
      return;
    }
    const measure = () => {
      const rect = el.getBoundingClientRect();
      // Only enforce when layout geometry is non-zero (in jsdom rect is 0x0 unless mocked).
      if (rect.width === 0 && rect.height === 0) {
        setContainerTooSmall(false);
        return;
      }
      setContainerWidth(rect.width);
      setContainerTooSmall(rect.width < MIN_PLAYER_DIM + 24 || rect.height < MIN_PLAYER_DIM + 60);
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [containerRef, target]);

  if (!target) return null;

  const watchUrl = buildYouTubeWatchUrl(target.videoId, target.startSeconds);
  const embedUrl = buildYouTubeEmbedUrl(target.videoId, target.startSeconds);
  const timeBadge = formatVideoTimestamp(target.startSeconds);
  const width = expanded ? EXPANDED_W : COMPACT_W;
  const height = expanded ? EXPANDED_H : COMPACT_H;
  const rightInset = avoidRightDrawer && (containerWidth === 0 || containerWidth >= 780) ? 364 : 16;

  const clampDragOffset = (rawX: number, rawY: number) => {
    const containerEl = containerRef.current;
    const panelEl = sectionRef.current;
    if (!containerEl || !panelEl) return { x: rawX, y: rawY };
    const cRect = containerEl.getBoundingClientRect();
    const pRect = panelEl.getBoundingClientRect();
    if (cRect.width === 0 || cRect.height === 0) return { x: rawX, y: rawY };
    const baseRight = cRect.width - rightInset;
    const baseBottom = cRect.height - 56;
    const minX = 12 - (baseRight - pRect.width);
    const maxX = rightInset - 12;
    const minY = 12 - (baseBottom - pRect.height);
    const maxY = 44;
    return {
      x: Math.min(Math.max(rawX, Math.min(minX, maxX)), Math.max(minX, maxX)),
      y: Math.min(Math.max(rawY, Math.min(minY, maxY)), Math.max(minY, maxY)),
    };
  };

  const handleClose = () => {
    onClose();
    const opener = returnFocusRef?.current;
    if (opener && opener.isConnected) {
      queueMicrotask(() => opener.focus({ preventScroll: true }));
    }
  };

  const handleTitleBarKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    }
  };

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, a")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    setOffset(
      clampDragOffset(
        drag.origX + (e.clientX - drag.startX),
        drag.origY + (e.clientY - drag.startY),
      ),
    );
  };

  const handleDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  return (
    <section
      ref={sectionRef}
      role="dialog"
      aria-label={t.videoPreview.dialogAria}
      data-video-preview-player="true"
      data-avoid-right-drawer={avoidRightDrawer ? "true" : "false"}
      style={{
        right: `${rightInset}px`,
        width: collapsed ? 280 : `min(${width}px, calc(100% - 24px))`,
        transform: `translate(${offset.x}px, ${offset.y}px)`,
      }}
      className={`absolute bottom-14 z-50 overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-xl ${
        isDark
          ? "border-white/[0.14] bg-[#14171f]/95 text-slate-100"
          : "border-slate-900/[0.12] bg-white/95 text-slate-900"
      }`}
    >
      {/* Title bar strictly outside the video area (never overlaid on video controls) */}
      <div
        role="toolbar"
        aria-label={t.videoPreview.controlsAria}
        tabIndex={0}
        onKeyDown={handleTitleBarKeyDown}
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
        className="flex cursor-grab items-center justify-between gap-2 border-b border-[var(--lm-border-subtle)] px-3 py-2 text-xs active:cursor-grabbing"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Play className="h-3.5 w-3.5 shrink-0 text-red-500" />
          <span className="truncate font-semibold">{target.title || "YouTube"}</span>
          <span className="shrink-0 rounded bg-[var(--lm-bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--lm-text-secondary)]">
            {timeBadge}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {target.topicId && onJumpToTopic && (
            <button
              type="button"
              onClick={() => onJumpToTopic(target.topicId!)}
              title={t.videoPreview.jumpToSource}
              aria-label={t.videoPreview.jumpToSource}
              className="inline-grid h-6 w-6 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            >
              <LocateFixed className="h-3.5 w-3.5" />
            </button>
          )}
          <a
            href={watchUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={t.videoPreview.openInYouTube}
            aria-label={t.videoPreview.openInYouTube}
            className="inline-grid h-6 w-6 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          {!collapsed && !containerTooSmall && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title={expanded ? t.videoPreview.compactSize : t.videoPreview.expandSize}
              aria-label={expanded ? t.videoPreview.compactSize : t.videoPreview.expandSize}
              className="inline-grid h-6 w-6 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? t.videoPreview.expandPlayer : t.videoPreview.collapsePlayer}
            aria-label={collapsed ? t.videoPreview.expandPlayer : t.videoPreview.collapsePlayer}
            className="inline-grid h-6 w-6 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            title={t.closeDialog}
            aria-label={t.closeDialog}
            className="inline-grid h-6 w-6 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Collapsing or insufficient viewport unmounts the iframe completely so audio/video stops immediately. */}
      {!collapsed && (
        containerTooSmall ? (
          <div className="p-3 text-xs text-[var(--lm-text-secondary)]">
            <p>{t.videoPreview.viewportTooSmall}</p>
            <a
              href={watchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1 font-medium text-[var(--lm-accent-text)] hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t.videoPreview.openInYouTube}
            </a>
          </div>
        ) : (
          <div style={{ width: "100%", height }} className="bg-black">
            <iframe
              key={`${target.videoId}:${target.startSeconds}:${target.nonce}`}
              src={embedUrl}
              title={target.title || "YouTube video preview"}
              width="100%"
              height="100%"
              className="block h-full w-full border-0"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        )
      )}
    </section>
  );
};
