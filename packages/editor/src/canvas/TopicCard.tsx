import React, { useEffect, useState } from "react";
import { Check, ExternalLink, FileText, Minus, Pencil, Play, X } from "lucide-react";
import {
  buildTopicShapePath,
  formatProvenanceBadge,
  getIllustrationLabel,
  hex8ToCss,
  isDarkFill,
  isSingleLineTitle,
  isTopicContentCentered,
  mixHexWithAlpha,
  parseYouTubeUrl,
  PROVENANCE_BADGE_MAX_WIDTH,
  richTextToPlainText,
  themeIllustrationSrc,
  type InlineAsset,
  type LayoutNode,
  type MindmapTopic,
  type PeerPresence,
  type RichTextDoc,
} from "@loomind/core";
import { MARKER_BY_ID, STICKER_BY_ID } from "../chrome/markers-catalog.js";
import { PendingInlineEdit } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { buildTopicAriaLabel } from "./a11y.js";
import { pickReadableTextColor, sanitizeSafeHref } from "./contrast.js";
import { EquationView } from "./EquationView.js";
import { resolveInlineAssetImageSrc } from "./image-utils.js";
import { PlainTopicEditor, type PlainTopicEditorMode } from "./PlainTopicEditor.js";
import { computeHoverOverlayGeometry, computeSelectionOverlay } from "./selection-visual.js";
import type { TopicEditorProps } from "./TopicEditor.js";

type TopicEditorComponent = typeof import("./TopicEditor.js").TopicEditor;
let cachedTopicEditor: TopicEditorComponent | null = null;
let loadingTopicEditor: Promise<TopicEditorComponent> | null = null;

export function preloadTopicEditor(): Promise<TopicEditorComponent> {
  if (cachedTopicEditor) return Promise.resolve(cachedTopicEditor);
  loadingTopicEditor ??= import("./TopicEditor.js")
    .then((mod) => {
      cachedTopicEditor = mod.TopicEditor;
      return mod.TopicEditor;
    })
    .catch((err) => {
      loadingTopicEditor = null;
      throw err;
    });
  return loadingTopicEditor;
}

const LazyTopicEditor: React.FC<TopicEditorProps> = (props) => {
  const [Editor, setEditor] = useState<TopicEditorComponent | null>(() => cachedTopicEditor);
  const [mode, setMode] = useState<PlainTopicEditorMode | "ready">(() => cachedTopicEditor ? "ready" : "loading");
  useEffect(() => {
    if (Editor || mode !== "loading") return;
    let active = true;
    void preloadTopicEditor().then(
      component => { if (active) setEditor(() => component); },
      () => { if (active) setMode("failed"); },
    );
    return () => { active = false; };
  }, [Editor, mode]);
  return (
    <>
      {mode !== "ready" && <PlainTopicEditor {...props} mode={mode} onInteract={() => setMode("editing")} />}
      {Editor && (mode === "loading" || mode === "ready") && (
        <Editor {...props} onPrepared={mode === "loading" ? () => setMode("ready") : undefined} />
      )}
    </>
  );
};

function renderRichText(
  doc: RichTextDoc,
  nowrap: boolean,
  effectiveDarkBg: boolean,
  surfaceBackdropHex: string,
): React.ReactNode {
  return doc.content.map((p, pi) => (
    <div key={pi} className={nowrap ? "whitespace-nowrap" : "whitespace-pre-wrap break-words"}>
      {p.content && p.content.length > 0
        ? p.content.map((node, ni) => {
            let el: React.ReactNode = node.text;
            const style: React.CSSProperties = {};
            let explicitColor: string | undefined;
            let highlightHex: string | undefined;
            if (node.marks) {
              for (const m of node.marks) {
                if (m.type === "bold") el = <strong key={`b-${ni}`}>{el}</strong>;
                else if (m.type === "italic") el = <em key={`i-${ni}`}>{el}</em>;
                else if (m.type === "strike") el = <s key={`s-${ni}`}>{el}</s>;
                else if (m.type === "code")
                  el = (
                    <code
                      key={`c-${ni}`}
                      className={`rounded px-1 font-mono text-[0.9em] ${
                        effectiveDarkBg ? "bg-white/15" : "bg-black/10"
                      }`}
                    >
                      {el}
                    </code>
                  );
                else if (m.type === "link") {
                  const safeHref = sanitizeSafeHref(m.attrs?.href);
                  if (safeHref) {
                    el = (
                      <a
                        key={`l-${ni}`}
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline decoration-current/70 underline-offset-2 hover:decoration-current"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {el}
                      </a>
                    );
                  }
                } else if (m.type === "textStyle" && m.attrs?.color) {
                  explicitColor = m.attrs.color;
                  style.color = hex8ToCss(m.attrs.color);
                } else if (m.type === "highlight") {
                  highlightHex = m.attrs?.backgroundColor ?? m.attrs?.color ?? "#FEF08AFF";
                  style.backgroundColor = hex8ToCss(highlightHex);
                  style.borderRadius = "3px";
                  style.paddingInline = "2px";
                }
              }
            }
            if (highlightHex && !explicitColor) {
              style.color = pickReadableTextColor(highlightHex, {
                backdropHex: surfaceBackdropHex,
                dark: "#0F172A",
                light: "#FFFFFF",
              });
            }
            return (
              <span key={ni} style={style}>
                {el}
              </span>
            );
          })
        : "\u00A0"}
    </div>
  ));
}

export interface TopicCardProps {
  topic: MindmapTopic;
  layoutNode: LayoutNode;
  isDarkCanvas?: boolean;
  readOnly: boolean;
  previewWidth?: number;
  selected: boolean;
  remotePeer?: PeerPresence;
  searchHighlight?: "match" | "active";
  editing: boolean;
  initialEditChar?: string;
  lodLow: boolean;
  asset?: InlineAsset;
  onSelect: (topicId: string, e: React.MouseEvent) => void;
  onStartEdit: (topicId: string) => void;
  onCommitEdit: (topicId: string, doc: RichTextDoc) => void;
  onCancelEdit: () => void;
  onToggleCollapse: (topicId: string) => void;
  onToggleTask: (topicId: string) => void;
  onNavigateHref?: (href: NonNullable<MindmapTopic["href"]>) => void;
  onPlayVideo?: (video: { videoId: string; startSeconds: number; title?: string; topicId?: string }, opener?: HTMLElement | null) => void;
  onOpenEvidence?: (topicId: string) => void;
  onOpenNote?: (topicId: string) => void;
  onOpenArtwork?: (topicId: string) => void;
  onUpdateCallout?: (topicId: string, text: string | null) => void;
  onStartDrag: (topicId: string, e: React.PointerEvent) => void;
  onStartResizeWidth: (topicId: string, e: React.PointerEvent) => void;
  onContextMenu: (topicId: string, e: React.MouseEvent) => void;
}

export const TopicCard: React.FC<TopicCardProps> = React.memo(
  ({
    topic,
    layoutNode,
    isDarkCanvas = false,
    readOnly,
    previewWidth,
    selected,
    remotePeer,
    searchHighlight,
    editing,
    initialEditChar,
    lodLow,
    asset,
    onSelect,
    onStartEdit,
    onCommitEdit,
    onCancelEdit,
    onToggleCollapse,
    onToggleTask,
    onNavigateHref,
    onPlayVideo,
    onOpenEvidence,
    onOpenNote,
    onOpenArtwork,
    onUpdateCallout,
    onStartDrag,
    onStartResizeWidth,
    onContextMenu,
  }) => {
    const [editingCallout, setEditingCallout] = useState(false);
    const [calloutDraft, setCalloutDraft] = useState("");
    const { t, locale } = useEditorI18n();
    const isTransparentFill = layoutNode.fillColor.toUpperCase().endsWith("00");
    const darkBg =
      layoutNode.isDarkBg ??
      (!layoutNode.underlineMode && !isTransparentFill && isDarkFill(layoutNode.fillColor));
    const effectiveDarkBg = layoutNode.underlineMode || isTransparentFill ? isDarkCanvas : darkBg;
    const surfaceBackdropHex =
      layoutNode.underlineMode || isTransparentFill
        ? isDarkCanvas
          ? "#101114"
          : "#FFFFFF"
        : layoutNode.fillColor;
    const fillCss = layoutNode.underlineMode || isTransparentFill ? "transparent" : hex8ToCss(layoutNode.fillColor);
    const strokeCss = hex8ToCss(layoutNode.strokeColor);
    const textCss = hex8ToCss(layoutNode.textColor);
    const accentCss = hex8ToCss(layoutNode.accentColor);
    const badgeBgHex = effectiveDarkBg ? "#1E293B" : "#FFFFFF";
    const badgeFgCss = pickReadableTextColor(badgeBgHex, {
      preferred: effectiveDarkBg ? "#F8FAFC" : layoutNode.accentColor,
      dark: "#0F172A",
      light: "#F8FAFC",
      minContrast: 4.5,
    });

    const relContentLeft = layoutNode.contentBox.x - layoutNode.box.x;
    const relContentTop = layoutNode.contentBox.y - layoutNode.box.y;

    const cardW = previewWidth ?? layoutNode.contentBox.width;
    const cardH = layoutNode.contentBox.height;
    const shapePath = buildTopicShapePath(layoutNode.shape, cardW, cardH);
    const isSvgShape = Boolean(shapePath);
    const hasCardSurface = !layoutNode.underlineMode && !isTransparentFill;
    const isCardBox = !isSvgShape && (hasCardSurface || layoutNode.strokeWidth > 0);

    const cardStyle: React.CSSProperties = {
      width: cardW,
      minHeight: cardH,
      backgroundColor: isSvgShape ? "transparent" : fillCss,
      backgroundImage: layoutNode.fillPattern === "hachure" && !isSvgShape && !layoutNode.underlineMode
        ? "repeating-linear-gradient(130deg, transparent 0 8px, rgba(255,255,255,0.38) 8px 9.5px, transparent 9.5px 13px)" : undefined,
      color: textCss,
      borderRadius: layoutNode.underlineMode || isSvgShape ? 0 : layoutNode.cornerRadius,
      borderBottom:
        isSvgShape
          ? "none"
          : layoutNode.underlineMode
            ? layoutNode.underlineDrawnByEdge
              ? "none"
              : `${Math.max(1.2, layoutNode.strokeWidth)}px solid ${strokeCss}`
            : layoutNode.strokeWidth > 0
              ? `${layoutNode.strokeWidth}px solid ${strokeCss}`
              : "none",
      borderTop:
        !isSvgShape && !layoutNode.underlineMode && layoutNode.strokeWidth > 0
          ? `${layoutNode.strokeWidth}px solid ${strokeCss}`
          : "none",
      borderLeft:
        !isSvgShape && !layoutNode.underlineMode && layoutNode.strokeWidth > 0
          ? `${layoutNode.strokeWidth}px solid ${strokeCss}`
          : "none",
      borderRight:
        !isSvgShape && !layoutNode.underlineMode && layoutNode.strokeWidth > 0
          ? `${layoutNode.strokeWidth}px solid ${strokeCss}`
          : "none",
      boxShadow:
        isSvgShape || layoutNode.flatStyle
          ? undefined
          : layoutNode.neonGlow && hasCardSurface
            ? layoutNode.depth === 0
              ? `0 0 28px ${hex8ToCss(mixHexWithAlpha(layoutNode.accentColor, 0.55))}, 0 0 10px ${hex8ToCss(mixHexWithAlpha(layoutNode.accentColor, 0.45))}, inset 0 0 12px ${hex8ToCss(mixHexWithAlpha(layoutNode.accentColor, 0.25))}`
              : `0 0 14px ${hex8ToCss(mixHexWithAlpha(layoutNode.accentColor, 0.38))}, inset 0 0 8px ${hex8ToCss(mixHexWithAlpha(layoutNode.accentColor, 0.16))}`
            : layoutNode.depth === 0 && isCardBox
              ? "0 8px 24px -6px rgba(15,23,42,0.22)"
              : layoutNode.depth === 1 && hasCardSurface
                ? "0 2px 8px -2px rgba(15,23,42,0.08)"
                : undefined,
    };

    const padExtraX =
      layoutNode.shape === "diamond"
        ? 16
        : layoutNode.shape === "hexagon"
          ? 11
          : layoutNode.shape === "cloud"
            ? 10
            : layoutNode.shape === "pill"
              ? 6
              : 0;
    const padExtraY =
      layoutNode.shape === "diamond" ? 8 : layoutNode.shape === "cloud" ? 6 : 0;

    const centerAlign = isTopicContentCentered(layoutNode);
    const ariaLabel = buildTopicAriaLabel(topic, layoutNode, t.a11y);
    const selectionOverlay = computeSelectionOverlay({
      layoutNode,
      selected,
      editing,
      isDarkCanvas,
      searchHighlight,
      remotePeer,
    });
    const hoverGeometry = computeHoverOverlayGeometry(layoutNode);
    const canChangeArt = onOpenArtwork && !readOnly && !editing && !editingCallout;
    const artwork = layoutNode.illustration && (
      <img src={themeIllustrationSrc(layoutNode.illustration, layoutNode.depth === 0)}
        data-theme-illustration={layoutNode.illustration} alt="" draggable={false}
        className={canChangeArt ? "block" : "pointer-events-none mx-auto mb-2 shrink-0"} />
    );

    return (
      <div
        data-topic-id={topic.id}
        role="treeitem"
        tabIndex={selected ? 0 : -1}
        aria-selected={selected}
        aria-level={layoutNode.depth + 1}
        aria-expanded={topic.children.length > 0 ? !topic.collapsed : undefined}
        aria-label={ariaLabel}
        className="group relative box-border select-none outline-none"
        style={{
          width: layoutNode.box.width,
          height: layoutNode.box.height,
          paddingTop: relContentTop,
        }}
        onClick={(e) => onSelect(topic.id, e)}
        onDoubleClick={readOnly ? undefined : (e) => {
          e.stopPropagation();
          onStartEdit(topic.id);
        }}
        onPointerDown={readOnly ? undefined : (e) => {
          if (e.button === 0 && !editing) onStartDrag(topic.id, e);
        }}
        onContextMenu={(e) => onContextMenu(topic.id, e)}
      >
        {/* Callout Bubble above contentBox (double-click to edit, × to remove) */}
        {topic.callout && layoutNode.calloutBox && !lodLow && (() => {
          const coStyle = topic.callout.style;
          const coBgCss = coStyle?.fillColor ? hex8ToCss(coStyle.fillColor) : undefined;
          const coBorderCss = coStyle?.strokeColor ? hex8ToCss(coStyle.strokeColor) : undefined;
          const coTextCss = coStyle?.textColor ? hex8ToCss(coStyle.textColor) : undefined;
          const coStrokeW = coStyle?.strokeWidth;
          return (
            <div
              data-topic-callout="true"
              className="group/co absolute flex items-center justify-center rounded-lg bg-amber-100 px-2.5 py-1 text-center text-xs font-medium leading-[1.42] text-amber-900 shadow-sm ring-1 ring-amber-300"
              style={{
                left: layoutNode.calloutBox.x - layoutNode.box.x,
                top: 0,
                width: layoutNode.calloutBox.width,
                minHeight: layoutNode.calloutBox.height,
                ...(coBgCss ? { backgroundColor: coBgCss } : {}),
                ...(coTextCss ? { color: coTextCss } : {}),
                ...(coBorderCss || coStrokeW !== undefined
                  ? {
                      boxShadow: `0 1px 2px rgba(0,0,0,0.06), 0 0 0 ${coStrokeW ?? 1}px ${coBorderCss ?? "#FCD34D"}`,
                    }
                  : {}),
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={readOnly ? undefined : (e) => {
                e.stopPropagation();
                setCalloutDraft(richTextToPlainText(topic.callout!.title));
                setEditingCallout(true);
              }}
              title={readOnly ? undefined : t.topic.editCalloutTitle}
            >
              {editingCallout && calloutDraft !== richTextToPlainText(topic.callout.title) && <PendingInlineEdit />}
              {editingCallout ? (
                <input
                  value={calloutDraft}
                  autoFocus
                  onChange={(e) => setCalloutDraft(e.target.value)}
                  onBlur={() => {
                    onUpdateCallout?.(topic.id, calloutDraft);
                    setEditingCallout(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onUpdateCallout?.(topic.id, calloutDraft);
                      setEditingCallout(false);
                    } else if (e.key === "Escape") {
                      setEditingCallout(false);
                    }
                  }}
                  className="w-full min-w-[80px] rounded bg-white/90 px-1 text-center text-xs text-amber-950 outline-none"
                />
              ) : (
                <span className="max-w-full whitespace-pre-wrap break-words">
                  {richTextToPlainText(topic.callout.title)}
                </span>
              )}
              {!readOnly && !editingCallout && onUpdateCallout && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateCallout(topic.id, null);
                  }}
                  className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-amber-400 text-amber-950 opacity-0 shadow-xs transition group-hover/co:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-amber-500"
                  title={t.topic.deleteCalloutTitle}
                  aria-label={t.topic.deleteCalloutTitle}
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              )}
              <span
                className="pointer-events-none absolute -bottom-1.5 left-1/2 h-2.5 w-2.5 -translate-x-1/2 rotate-45 border-b border-r border-amber-300 bg-amber-100"
                style={{
                  ...(coBgCss ? { backgroundColor: coBgCss } : {}),
                  ...(coBorderCss ? { borderColor: coBorderCss } : {}),
                }}
              />
            </div>
          );
        })()}

        {/* Remote Collaborator Presence Pill */}
        {remotePeer && !lodLow && (
          <div
            className="pointer-events-none absolute z-30 flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold text-white shadow-sm"
            style={{
              top: relContentTop > 0 ? Math.max(-20, relContentTop - 20) : -20,
              right: Math.max(0, layoutNode.box.width - (relContentLeft + cardW)),
              backgroundColor: hex8ToCss(remotePeer.color),
            }}
          >
            <span className="max-w-[90px] truncate">{remotePeer.name}</span>
          </div>
        )}

        {/* Unbordered wrapper keeps highlight coordinates on the card's outer edge,
            independent of its stroke width and actual content height. */}
        <div className="relative" style={{ width: cardW, marginLeft: relContentLeft }}>
          {/* Dedicated Selection / Search / Collaborator Highlight Ring (immune to card boxShadow & borderRadius) */}
          {selectionOverlay ? (
            <div
              data-selection-ring={selectionOverlay.kind}
              aria-hidden="true"
              className="pointer-events-none absolute z-20 transition-all duration-150"
              style={{
                inset: selectionOverlay.inset,
                borderRadius: selectionOverlay.borderRadius,
                border: selectionOverlay.border,
                boxShadow: selectionOverlay.boxShadow,
                backgroundColor: selectionOverlay.backgroundColor,
              }}
            />
          ) : (
            <div
              data-hover-ring="true"
              aria-hidden="true"
              className="pointer-events-none absolute z-20 opacity-0 transition-opacity duration-120 group-hover:opacity-100"
              style={{
                ...hoverGeometry,
                border: isDarkCanvas
                  ? "1.5px solid rgba(147, 197, 253, 0.55)"
                  : "1.5px solid rgba(59, 130, 246, 0.45)",
              }}
            />
          )}
          {/* Main Topic Card */}
          <div
            data-topic-card="true"
            className="relative box-border flex flex-col justify-center"
            style={{
              ...cardStyle,
              padding: `${layoutNode.paddingY + padExtraY}px ${layoutNode.paddingX + padExtraX}px`,
              alignItems: centerAlign ? "center" : undefined,
            }}
          >
          {/* Crisp SVG vector background for Diamond / Hexagon / Cloud */}
          {isSvgShape && (
            <svg
              className="pointer-events-none absolute inset-0 overflow-visible"
              width={cardW}
              height={cardH}
              viewBox={`0 0 ${cardW} ${cardH}`}
            >
              <path d={shapePath} fill={fillCss} stroke={strokeCss} strokeWidth={Math.max(1.5, layoutNode.strokeWidth)} strokeLinejoin="round" />
            </svg>
          )}

          {/* Top Image */}
          {layoutNode.illustration && canChangeArt ? (
            <button type="button" aria-haspopup="dialog" title={t.format.studio.changeArt}
              aria-label={`${t.format.studio.changeArt} · ${richTextToPlainText(topic.title) || t.a11y.untitledTopic} · ${getIllustrationLabel(layoutNode.illustration, locale)}`}
              className="group/art relative mx-auto mb-2 block shrink-0 cursor-pointer rounded-xl border-0 bg-transparent p-0 hover:bg-blue-500/10 focus-visible:outline-2 focus-visible:outline-blue-500"
              onPointerDown={event => event.stopPropagation()}
              onDoubleClick={event => event.stopPropagation()}
              onKeyDown={event => { if (!event.metaKey && !event.ctrlKey) event.stopPropagation(); }}
              onClick={event => { event.stopPropagation(); onOpenArtwork(topic.id); }}>
              {artwork}
              <span aria-hidden="true" className="pointer-events-none absolute -right-1 bottom-0 rounded-full bg-blue-600 p-1 text-white opacity-0 shadow-sm transition-opacity group-hover/art:opacity-100 group-focus-visible/art:opacity-100">
                <Pencil size={12} />
              </span>
            </button>
          ) : artwork}
          {(() => {
            const topSrc = topic.image?.pos === "top" && !lodLow ? resolveInlineAssetImageSrc(asset) : undefined;
            if (!topSrc || !topic.image) return null;
            return (
              <img
                src={topSrc}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                className="mx-auto mb-2 rounded object-contain"
                style={{ maxWidth: Math.min(topic.image.width, 220), maxHeight: Math.min(topic.image.height, 140) }}
                draggable={false}
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                onLoad={(e) => { e.currentTarget.style.removeProperty("display"); }}
              />
            );
          })()}

          {/* Main Horizontal Row */}
          <div className={`relative z-10 flex w-full max-w-full items-center gap-1.5 ${centerAlign ? "justify-center text-center" : ""}`}>
            {(() => {
              const leftSrc = !lodLow && topic.image?.pos === "left" ? resolveInlineAssetImageSrc(asset) : undefined;
              if (!leftSrc || !topic.image) return null;
              return (
                <img
                  src={leftSrc}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="shrink-0 rounded object-contain"
                  style={{ maxWidth: Math.min(topic.image.width, 160), maxHeight: Math.min(topic.image.height, 120) }}
                  draggable={false}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                  onLoad={(e) => { e.currentTarget.style.removeProperty("display"); }}
                />
              );
            })()}
            {!lodLow && layoutNode.taskSummary && (
              <svg width={16} height={16} viewBox="0 0 20 20" className="shrink-0">
                <circle
                  cx={10}
                  cy={10}
                  r={7.5}
                  fill="none"
                  stroke={effectiveDarkBg ? "rgba(248,250,252,0.28)" : "rgba(15,23,42,0.16)"}
                  strokeWidth={2.5}
                />
                <circle
                  cx={10}
                  cy={10}
                  r={7.5}
                  fill="none"
                  stroke={effectiveDarkBg ? "#34D399" : accentCss}
                  strokeWidth={2.5}
                  strokeDasharray={`${(layoutNode.taskSummary.done / layoutNode.taskSummary.total) * 47.1} 47.1`}
                  transform="rotate(-90 10 10)"
                />
              </svg>
            )}

            {!lodLow && !layoutNode.taskSummary && topic.task && (
              <button
                type="button"
                role="checkbox"
                disabled={readOnly}
                data-task-status={topic.task.status}
                aria-checked={topic.task.status === "done"}
                aria-label={t.topic.toggleTaskTitle}
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                  topic.task.status === "done"
                    ? "border-emerald-500 bg-emerald-500 text-white"
                    : topic.task.status === "in_progress"
                      ? "border-amber-500 bg-amber-100 text-amber-600"
                      : topic.task.status === "blocked"
                        ? "border-red-500 bg-red-100 text-red-600"
                        : effectiveDarkBg
                          ? "border-slate-300 bg-transparent"
                          : "border-slate-400 bg-white"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTask(topic.id);
                }}
                title={t.topic.toggleTaskTitle}
              >
                {topic.task.status === "done" && <Check className="h-3 w-3" strokeWidth={3} />}
                {topic.task.status === "in_progress" && (
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                )}
                {topic.task.status === "blocked" && <X className="h-3 w-3" strokeWidth={2.75} />}
              </button>
            )}

            {!lodLow &&
              topic.markers?.map((m) => {
                const info = MARKER_BY_ID.get(m);
                if (!info) return null;
                return (
                  <span
                    key={m}
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold"
                    style={{ backgroundColor: info.bg, color: info.fg }}
                  >
                    {info.label}
                  </span>
                );
              })}

            {!lodLow && topic.stickerId && STICKER_BY_ID.has(topic.stickerId) && (
              <span className="shrink-0 text-lg leading-none">
                {STICKER_BY_ID.get(topic.stickerId)!.emoji}
              </span>
            )}

            {/* Title or TipTap Editor */}
            <div
              data-topic-title="true"
              className={`min-w-0 ${centerAlign ? "shrink" : "flex-1"} ${topic.task?.status === "done" ? "line-through opacity-65" : ""}`}
              style={{
                fontSize: layoutNode.fontSize,
                fontFamily: layoutNode.fontFamily,
                fontWeight: layoutNode.fontWeight,
                lineHeight: 1.42,
              }}
            >
              {editing ? (
                <LazyTopicEditor
                  initialDoc={topic.title}
                  initialChar={initialEditChar}
                  fontSize={layoutNode.fontSize}
                  fontWeight={layoutNode.fontWeight}
                  textColor={textCss}
                  onCommit={(d) => onCommitEdit(topic.id, d)}
                  onCancel={onCancelEdit}
                />
              ) : (
                renderRichText(topic.title, isSingleLineTitle(topic), effectiveDarkBg, surfaceBackdropHex)
              )}
            </div>

            {!lodLow && topic.href && (() => {
              if (topic.href.kind === "url") {
                const safeUrl = sanitizeSafeHref(topic.href.target);
                if (!safeUrl) return null;
                const yt = onPlayVideo ? parseYouTubeUrl(safeUrl) : null;
                if (yt && onPlayVideo) {
                  const label = topic.href.label ?? (richTextToPlainText(topic.title) || yt.watchUrl);
                  return (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlayVideo(
                          { videoId: yt.videoId, startSeconds: yt.startSeconds, title: label, topicId: topic.id },
                          e.currentTarget,
                        );
                      }}
                      className="shrink-0 opacity-80 hover:opacity-100"
                      title={t.videoPreview.playBtn}
                      aria-label={t.videoPreview.playBtn}
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  );
                }
                return (
                  <a
                    href={safeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    className="shrink-0 opacity-70 hover:opacity-100"
                    title={topic.href.label ?? safeUrl}
                    aria-label={topic.href.label ?? safeUrl}
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                );
              }
              return (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigateHref?.(topic.href!);
                  }}
                  className="shrink-0 opacity-70 hover:opacity-100"
                  title={topic.href.label ?? topic.href.target}
                  aria-label={topic.href.label ?? topic.href.target}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              );
            })()}

            {!lodLow && topic.note && (
              onOpenNote ? (
                <button
                  type="button"
                  data-topic-note-badge="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenNote(topic.id);
                  }}
                  className="shrink-0 rounded p-0.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                  title={topic.note.text || t.topic.editNoteTitle}
                  aria-label={t.topic.editNoteTitle}
                >
                  <FileText className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span className="shrink-0 opacity-70" title={topic.note.text}>
                  <FileText className="h-3.5 w-3.5" />
                </span>
              )
            )}

            {!lodLow && topic.provenance && (() => {
              const badge = formatProvenanceBadge(topic.provenance);
              const dotColor =
                topic.provenance.origin === "source"
                  ? "#10B981"
                  : topic.provenance.origin === "ai"
                    ? "#8B5CF6"
                    : "#0EA5E9";
              const badgeTitle =
                badge.fullText && badge.fullText !== t.evidence.openBadgeTitle
                  ? `${t.evidence.openBadgeTitle} (${badge.fullText})`
                  : t.evidence.openBadgeTitle;
              return (
                <button
                  type="button"
                  data-evidence-badge="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenEvidence?.(topic.id);
                  }}
                  title={badgeTitle}
                  aria-label={t.evidence.openBadgeTitle}
                  className="inline-flex min-w-0 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-semibold transition hover:opacity-100"
                  style={{
                    maxWidth: PROVENANCE_BADGE_MAX_WIDTH,
                    backgroundColor: effectiveDarkBg ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.08)",
                    color: effectiveDarkBg ? "#F8FAFC" : "#0F172A",
                  }}
                >
                  <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: dotColor }} />
                  <span className="min-w-0 truncate">{badge.label}</span>
                  {badge.extraCount > 0 && <span className="shrink-0">+{badge.extraCount}</span>}
                </button>
              );
            })()}

            {(() => {
              const rightSrc = !lodLow && topic.image?.pos === "right" ? resolveInlineAssetImageSrc(asset) : undefined;
              if (!rightSrc || !topic.image) return null;
              return (
                <img
                  src={rightSrc}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="shrink-0 rounded object-contain"
                  style={{ maxWidth: Math.min(topic.image.width, 160), maxHeight: Math.min(topic.image.height, 120) }}
                  draggable={false}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }}
                  onLoad={(e) => { e.currentTarget.style.removeProperty("display"); }}
                />
              );
            })()}
          </div>

          {/* Labels */}
          {!lodLow && topic.labels && topic.labels.length > 0 && (
            <div className={`mt-1 flex flex-wrap gap-1 ${centerAlign ? "justify-center" : ""}`}>
              {topic.labels.map((label) => (
                <span
                  key={label}
                  className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: effectiveDarkBg ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.08)",
                    color: effectiveDarkBg ? "#F8FAFC" : "#1E293B",
                  }}
                >
                  {label}
                </span>
              ))}
            </div>
          )}

          {/* Structured Properties Chips (omitted when represented as aligned treeTable columns) */}
          {!lodLow && !layoutNode.propertiesInTable && topic.properties && topic.properties.length > 0 && (
            <div
              data-topic-properties={topic.id}
              className={`mt-1 flex flex-wrap gap-1 ${centerAlign ? "justify-center" : ""}`}
            >
              {topic.properties.map((prop, idx) => {
                const isNumeric = prop.kind === "number" || prop.kind === "score";
                const isDate = prop.kind === "date";
                const isTag = prop.kind === "tag";
                const chipBg = isNumeric
                  ? effectiveDarkBg
                    ? "rgba(56,189,248,0.18)"
                    : "rgba(14,165,233,0.10)"
                  : isDate
                    ? effectiveDarkBg
                      ? "rgba(251,191,36,0.18)"
                      : "rgba(245,158,11,0.10)"
                    : isTag
                      ? effectiveDarkBg
                        ? "rgba(167,139,250,0.18)"
                        : "rgba(139,92,246,0.10)"
                      : effectiveDarkBg
                        ? "rgba(255,255,255,0.11)"
                        : "rgba(15,23,42,0.055)";
                const chipBorder = isNumeric
                  ? effectiveDarkBg
                    ? "rgba(56,189,248,0.35)"
                    : "rgba(14,165,233,0.28)"
                  : isDate
                    ? effectiveDarkBg
                      ? "rgba(251,191,36,0.35)"
                      : "rgba(245,158,11,0.28)"
                    : isTag
                      ? effectiveDarkBg
                        ? "rgba(167,139,250,0.35)"
                        : "rgba(139,92,246,0.26)"
                      : effectiveDarkBg
                        ? "rgba(255,255,255,0.20)"
                        : "rgba(15,23,42,0.14)";
                const keyColor = effectiveDarkBg ? "rgba(226,232,240,0.78)" : "rgba(71,85,105,0.92)";
                const valColor = effectiveDarkBg ? "#F8FAFC" : "#0F172A";
                return (
                  <span
                    key={`${prop.key}-${idx}`}
                    className="inline-flex max-w-full items-center gap-1 rounded px-1.5 py-[1px] text-[10px] leading-[15px]"
                    style={{
                      backgroundColor: chipBg,
                      border: `1px solid ${chipBorder}`,
                      color: valColor,
                    }}
                  >
                    <span className="shrink-0 font-medium" style={{ color: keyColor }}>
                      {prop.value ? `${prop.key}:` : prop.key}
                    </span>
                    {prop.value && <span className="truncate font-semibold">{prop.value}</span>}
                  </span>
                );
              })}
            </div>
          )}

          {/* Subtitle */}
          {!lodLow && topic.subtitle && (
            <div
              className={`mt-1 max-w-full whitespace-pre-wrap break-words text-[11px] leading-[1.42] ${centerAlign ? "text-center" : ""}`}
              style={{ color: effectiveDarkBg ? "rgba(248,250,252,0.85)" : "rgba(51,65,85,0.92)" }}
            >
              {topic.subtitle}
            </div>
          )}

          {/* KaTeX Equation (lazy loaded) */}
          {!lodLow && topic.equation?.latex && <EquationView latex={topic.equation.latex} />}

          {/* Right-edge Width Resize Handle */}
          {selected && !editing && !readOnly && (
            <div
              className="absolute -right-1 top-1 bottom-1 w-2 cursor-ew-resize rounded hover:bg-blue-400/50"
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartResizeWidth(topic.id, e);
              }}
              title={t.topic.resizeWidthTitle}
            />
          )}

          {/* Collapse / Expand Badge */}
          {topic.children.length > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(topic.id);
              }}
              className={`absolute z-20 flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[10px] font-semibold shadow-sm transition-opacity ${
                layoutNode.side === "bottom"
                  ? "-bottom-3 left-1/2 -translate-x-1/2"
                  : layoutNode.side === "top"
                    ? "-top-3 left-1/2 -translate-x-1/2"
                    : layoutNode.side === "left"
                      ? "-left-3 top-1/2 -translate-y-1/2"
                      : "-right-3 top-1/2 -translate-y-1/2"
              } ${
                topic.collapsed
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
              }`}
              style={{
                backgroundColor: badgeBgHex,
                color: badgeFgCss,
                border: `1.5px solid ${accentCss}`,
              }}
              title={topic.collapsed ? t.topic.expandBranchTitle : t.topic.collapseBranchTitle}
              aria-label={topic.collapsed ? t.topic.expandBranchTitle : t.topic.collapseBranchTitle}
              aria-expanded={!topic.collapsed}
            >
              {topic.collapsed ? (
                <span>+{layoutNode.hiddenCount}</span>
              ) : (
                <Minus className="h-2.5 w-2.5" />
              )}
            </button>
          )}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) => {
    if (
      prev.topic !== next.topic ||
      prev.selected !== next.selected ||
      prev.editing !== next.editing ||
      prev.initialEditChar !== next.initialEditChar ||
      prev.lodLow !== next.lodLow ||
      prev.readOnly !== next.readOnly ||
      prev.isDarkCanvas !== next.isDarkCanvas ||
      prev.previewWidth !== next.previewWidth ||
      prev.searchHighlight !== next.searchHighlight ||
      prev.asset !== next.asset ||
      prev.remotePeer !== next.remotePeer ||
      prev.onSelect !== next.onSelect ||
      prev.onStartEdit !== next.onStartEdit ||
      prev.onCommitEdit !== next.onCommitEdit ||
      prev.onCancelEdit !== next.onCancelEdit ||
      prev.onToggleCollapse !== next.onToggleCollapse ||
      prev.onToggleTask !== next.onToggleTask ||
      prev.onNavigateHref !== next.onNavigateHref ||
      prev.onPlayVideo !== next.onPlayVideo ||
      prev.onOpenEvidence !== next.onOpenEvidence ||
      prev.onOpenNote !== next.onOpenNote ||
      prev.onOpenArtwork !== next.onOpenArtwork ||
      prev.onUpdateCallout !== next.onUpdateCallout ||
      prev.onStartDrag !== next.onStartDrag ||
      prev.onStartResizeWidth !== next.onStartResizeWidth ||
      prev.onContextMenu !== next.onContextMenu
    ) {
      return false;
    }
    const a = prev.layoutNode;
    const b = next.layoutNode;
    if (a === b) return true;
    return (
      a.depth === b.depth &&
      a.side === b.side &&
      a.box.width === b.box.width &&
      a.box.height === b.box.height &&
      a.contentBox.width === b.contentBox.width &&
      a.contentBox.height === b.contentBox.height &&
      a.contentBox.x - a.box.x === b.contentBox.x - b.box.x &&
      a.contentBox.y - a.box.y === b.contentBox.y - b.box.y &&
      a.accentColor === b.accentColor &&
      a.fillColor === b.fillColor &&
      a.strokeColor === b.strokeColor &&
      a.strokeWidth === b.strokeWidth &&
      a.textColor === b.textColor &&
      a.fontSize === b.fontSize &&
      a.fontWeight === b.fontWeight &&
      a.fontFamily === b.fontFamily &&
      a.fillPattern === b.fillPattern &&
      a.flatStyle === b.flatStyle &&
      a.centerContent === b.centerContent &&
      a.illustration === b.illustration &&
      a.paddingX === b.paddingX &&
      a.paddingY === b.paddingY &&
      a.cornerRadius === b.cornerRadius &&
      a.shape === b.shape &&
      a.underlineMode === b.underlineMode &&
      a.underlineDrawnByEdge === b.underlineDrawnByEdge &&
      a.isDarkBg === b.isDarkBg &&
      a.neonGlow === b.neonGlow &&
      a.hiddenCount === b.hiddenCount &&
      a.propertiesInTable === b.propertiesInTable &&
      a.taskSummary?.done === b.taskSummary?.done &&
      a.taskSummary?.total === b.taskSummary?.total &&
      (a.calloutBox === b.calloutBox ||
        (a.calloutBox !== undefined &&
          b.calloutBox !== undefined &&
          a.calloutBox.x - a.box.x === b.calloutBox.x - b.box.x &&
          a.calloutBox.width === b.calloutBox.width &&
          a.calloutBox.height === b.calloutBox.height))
    );
  },
);
TopicCard.displayName = "TopicCard";
