import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  computeSlideLayout,
  generateId,
  getPresentationTheme,
  hex8ToCss,
  isChineseLocale,
  PITCH_STAGE_HEIGHT_PX,
  PITCH_STAGE_WIDTH_PX,
  reconcilePitchGroundingWarnings,
  renderSubtreeToSvg,
  type ComputedBlockRect,
  type GroundedText,
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type MindmapStructure,
  type MindmapTaskStatus,
  type MindmapTopic,
  type PitchSlideV2,
  type PresentationThemeSpec,
  type QuadrantPosition,
  type SlideBlock,
} from "@loomind/core";
import type { PitchGapResearchResult } from "@loomind/ai";
import { EquationView } from "../canvas/EquationView.js";
import { resolveInlineAssetImageSrc } from "../canvas/image-utils.js";
import { isImeComposingEvent } from "../chrome/input-guards.js";
import { getEditorMessages } from "../i18n.js";
import { PitchChart } from "./PitchChart.js";

// ============================================================================
// SlideRenderer: Canonical 1600×900 16:9 Stage Renderer for Pitch v2
// Supports all 13 archetypes (9 Phase-1 + 4 Phase-2) + 9 canonical blocks,
// controlled semantic block editing, epistemic badges + opt-in gap research,
// and ultra-clean Presentation Mode.
// ============================================================================

export interface GapResearchTrigger {
  blockId: string;
  gapPrompt: string;
  targetTopicId?: string;
  applyToSlide: (result: PitchGapResearchResult) => void;
}

/**
 * Applies a Gap Research result onto a `GroundedText` claim without ever
 * fabricating `"source"` status when the backend returned unverified synthesis
 * or zero citations.
 */
export function applyGapResearchResultToGrounded(
  current: GroundedText,
  result: PitchGapResearchResult,
  fallbackTopicId?: string,
  isZh = false,
): GroundedText {
  const verified = result.epistemic === "source" && result.citations.length > 0;
  const nextRefs = [...current.sourceRefs];
  if (verified) {
    const topicId = current.sourceRefs[0]?.topicId ?? fallbackTopicId;
    if (topicId) {
      for (const cit of result.citations) {
        if (nextRefs.length >= 16) break;
        const already = nextRefs.some((r) => r.citationId === cit.id && r.topicId === topicId);
        if (!already) {
          nextRefs.push({
            topicId,
            field: "citation",
            citationId: cit.id,
            ...(cit.locator ? { locator: cit.locator.slice(0, 120) } : {}),
          });
        }
      }
    }
  }
  const warningText = verified
    ? undefined
    : (
        result.caveat?.trim() ||
        result.degradedReason?.trim() ||
        (isZh ? "补证未附带可核验来源，已保留为综合推理" : "Unverified gap result — kept as synthesis")
      ).slice(0, 240);

  return {
    ...current,
    text: result.candidateText.slice(0, 600),
    epistemic: verified ? "source" : "synthesis",
    sourceRefs: nextRefs,
    placeholderPrompt: undefined,
    groundingWarning: warningText,
  };
}

/**
 * Merges citations or unverified caveat notices from a Gap Research result into
 * a slide's `speakerNotes.caveatsAndSources` list.
 */
export function mergeGapResearchSpeakerCaveats(
  existing: readonly string[],
  result: PitchGapResearchResult,
  isZh = false,
): string[] {
  const next = [...existing];
  const pushUnique = (entry: string) => {
    const clean = entry.trim().slice(0, 280);
    if (!clean || next.includes(clean) || next.length >= 10) return;
    next.push(clean);
  };
  const verified = result.epistemic === "source" && result.citations.length > 0;
  if (verified) {
    for (const cit of result.citations.slice(0, 3)) {
      const label = cit.url ? `${cit.sourceName} (${cit.url})` : cit.sourceName;
      pushUnique(`Source: ${label}`);
    }
  } else {
    const note =
      result.caveat?.trim() ||
      result.degradedReason?.trim() ||
      (isZh ? "补证结果未通过来源核验（综合推理）" : "Gap fill applied without verified citation (synthesis)");
    pushUnique(note);
  }
  return next;
}

export interface ImagePickerTrigger {
  blockId: string;
  cardId?: string;
  currentResourceId?: string;
  currentImageUrl?: string;
  applySelection: (selection: {
    imageResourceId?: string;
    imageUrl?: string;
    imageSourceUrl?: string;
    imageAlt?: string;
    asset?: InlineAsset;
  } | null) => void;
}

export interface SlideRendererProps {
  doc: MindmapDocument;
  sheetId?: string;
  slide: PitchSlideV2;
  theme: PresentationThemeSpec;
  slideIndex: number;
  totalSlides: number;
  locale: Locale;
  mode: "studio" | "present" | "thumbnail";
  showEpistemicBadges?: boolean;
  readOnly?: boolean;
  onPatchSlide?: (patch: Partial<PitchSlideV2>, opts?: { asset?: InlineAsset }) => void;
  onJumpToTopic?: (topicId: string) => void;
  onResearchGap?: (trigger: GapResearchTrigger) => void;
  onOpenImagePicker?: (trigger: ImagePickerTrigger) => void;
}

const PT_TO_PX = 120 / 72; // 1.6667 px per pt on 1600x900 virtual stage (120 px/in)

function pt(fontPt: number): number {
  return Math.round(fontPt * PT_TO_PX * 10) / 10;
}

function getEpistemicBadgeMeta(
  kind: GroundedText["epistemic"],
  theme: PresentationThemeSpec,
  locale: Locale,
): { label: string; color: string; bg: string } {
  const pm = getEditorMessages(locale).pitch;
  if (kind === "source") {
    return {
      label: pm.badgeSource,
      color: hex8ToCss(theme.semanticOk),
      bg: theme.isDark ? "rgba(52,211,153,0.14)" : "rgba(5,150,105,0.10)",
    };
  }
  if (kind === "placeholder") {
    return {
      label: pm.badgeVerify,
      color: hex8ToCss(theme.semanticWarn),
      bg: theme.isDark ? "rgba(251,191,36,0.16)" : "rgba(217,119,6,0.12)",
    };
  }
  return {
    label: pm.badgeSynthesis,
    color: hex8ToCss(theme.accentPrimary),
    bg: hex8ToCss(theme.bgAccentTint),
  };
}

function getTaskStatusStyle(
  status: MindmapTaskStatus,
  theme: PresentationThemeSpec,
  locale: Locale,
): { label: string; color: string; bg: string } {
  const pm = getEditorMessages(locale).pitch;
  switch (status) {
    case "done":
      return {
        label: pm.taskDone,
        color: hex8ToCss(theme.semanticOk),
        bg: theme.isDark ? "rgba(52,211,153,0.16)" : "rgba(5,150,105,0.12)",
      };
    case "blocked":
      return {
        label: pm.taskBlocked,
        color: hex8ToCss(theme.semanticDanger),
        bg: theme.isDark ? "rgba(248,113,113,0.16)" : "rgba(220,38,38,0.12)",
      };
    case "in_progress":
      return {
        label: pm.taskInProgress,
        color: hex8ToCss(theme.accentPrimary),
        bg: hex8ToCss(theme.bgAccentTint),
      };
    default:
      return {
        label: pm.taskTodo,
        color: hex8ToCss(theme.textMuted),
        bg: hex8ToCss(theme.bgSurfaceAlt),
      };
  }
}

interface InlineEditableProps {
  /** Displayed text (may be density-normalized with ellipsis). */
  value: string;
  /** Raw untruncated source text used when entering edit mode so edits never destroy truncated characters. */
  rawValue?: string;
  editable: boolean;
  multiline?: boolean;
  maxLength?: number;
  placeholder?: string;
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
  onCommit: (next: string) => void;
}

const InlineEditable: React.FC<InlineEditableProps> = ({
  value,
  rawValue,
  editable,
  multiline = false,
  maxLength,
  placeholder,
  className,
  style,
  ariaLabel,
  onCommit,
}) => {
  const editSource = rawValue ?? value;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editSource);
  const composingRef = useRef(false);
  const cancelledRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!editing) {
      setDraft(editSource);
    }
  }, [editSource, editing]);

  useEffect(() => {
    if (editing) {
      cancelledRef.current = false;
      composingRef.current = false;
      setDraft(editSource);
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing, editSource]);

  if (!editable) {
    return (
      <span className={className} style={style}>
        {value || placeholder || ""}
      </span>
    );
  }

  const commit = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed !== editSource) {
      onCommit(trimmed || editSource);
    }
  };

  if (editing) {
    const commonProps = {
      value: draft,
      maxLength,
      "aria-label": ariaLabel,
      onCompositionStart: () => {
        composingRef.current = true;
      },
      onCompositionEnd: () => {
        composingRef.current = false;
      },
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
      onBlur: commit,
      onKeyDown: (e: React.KeyboardEvent) => {
        e.stopPropagation();
        if (isImeComposingEvent(e, composingRef.current)) return;
        if (e.key === "Escape") {
          cancelledRef.current = true;
          setDraft(editSource);
          setEditing(false);
        } else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          commit();
        }
      },
      className: `${className ?? ""} w-full rounded-md border border-indigo-400/70 bg-black/5 px-1.5 py-0.5 outline-none`,
      style: { ...style, color: style?.color ?? "inherit", font: "inherit" },
    };

    return multiline ? (
      <textarea
        ref={inputRef as React.RefObject<HTMLTextAreaElement>}
        rows={3}
        {...commonProps}
      />
    ) : (
      <input
        ref={inputRef as React.RefObject<HTMLInputElement>}
        type="text"
        {...commonProps}
      />
    );
  }

  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        setEditing(true);
      }}
      onKeyDown={(e) => {
        if (isImeComposingEvent(e)) return;
        if (e.key === "Enter" || e.key === "F2") {
          e.preventDefault();
          e.stopPropagation();
          setEditing(true);
        }
      }}
      title={ariaLabel}
      className={`${className ?? ""} cursor-text rounded transition-shadow hover:ring-2 hover:ring-indigo-400/40`}
      style={style}
    >
      {value || placeholder || ""}
    </span>
  );
};

interface EpistemicPillProps {
  grounded: GroundedText;
  theme: PresentationThemeSpec;
  locale: Locale;
  showBadges: boolean;
  citationIndexMap: Map<string, number>;
  mode: "studio" | "present" | "thumbnail";
  onJumpToTopic?: (topicId: string) => void;
  onResearch?: () => void;
}

const EpistemicFootprint: React.FC<EpistemicPillProps> = ({
  grounded,
  theme,
  locale,
  showBadges,
  citationIndexMap,
  mode,
  onJumpToTopic,
  onResearch,
}) => {
  if (mode === "thumbnail") return null;

  const firstRef = grounded.sourceRefs[0];
  const footNum = firstRef ? citationIndexMap.get(firstRef.topicId) : undefined;

  if (mode === "present") {
    if (!footNum) return null;
    return (
      <sup
        style={{
          color: hex8ToCss(theme.textMuted),
          fontSize: 13,
          marginLeft: 4,
          fontFamily: theme.fontMono,
        }}
      >
        [{footNum}]
      </sup>
    );
  }

  if (!showBadges && grounded.epistemic !== "placeholder") {
    if (!footNum) return null;
    return (
      <sup
        style={{
          color: hex8ToCss(theme.textMuted),
          fontSize: 13,
          marginLeft: 4,
          fontFamily: theme.fontMono,
        }}
      >
        [{footNum}]
      </sup>
    );
  }

  const pm = getEditorMessages(locale).pitch;
  const meta = getEpistemicBadgeMeta(grounded.epistemic, theme, locale);
  return (
    <span className="ml-2 inline-flex items-center gap-1 align-middle">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (firstRef?.topicId && onJumpToTopic) onJumpToTopic(firstRef.topicId);
        }}
        title={grounded.placeholderPrompt || grounded.groundingWarning || meta.label}
        style={{
          color: meta.color,
          backgroundColor: meta.bg,
          border: `1px solid ${meta.color}`,
          borderRadius: 999,
          padding: "1px 8px",
          fontSize: 13,
          fontWeight: 600,
          lineHeight: 1.4,
          cursor: firstRef?.topicId && onJumpToTopic ? "pointer" : "default",
        }}
      >
        {meta.label}
        {footNum ? ` · ${footNum}` : ""}
      </button>
      {grounded.epistemic === "placeholder" && onResearch && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onResearch();
          }}
          style={{
            color: hex8ToCss(theme.accentPrimary),
            backgroundColor: hex8ToCss(theme.bgAccentTint),
            border: `1px solid ${hex8ToCss(theme.accentPrimary)}`,
            borderRadius: 999,
            padding: "1px 9px",
            fontSize: 12,
            fontWeight: 700,
            lineHeight: 1.4,
            cursor: "pointer",
          }}
        >
          {pm.researchGapInline}
        </button>
      )}
    </span>
  );
};

function getAssetImageSrc(
  doc: MindmapDocument,
  resourceId?: string,
  imageUrl?: string,
): string | undefined {
  if (resourceId) {
    const resolved = resolveInlineAssetImageSrc(doc.assets[resourceId]);
    if (resolved) return resolved;
  }
  if (imageUrl && /^(?:https?:\/\/|\/api\/mindmaps\/)/i.test(imageUrl.trim())) {
    return imageUrl.trim();
  }
  return undefined;
}

function getSourceDomainLabel(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return undefined;
  }
}

function findTopicInTree(root: MindmapTopic, targetId: string): MindmapTopic | undefined {
  if (root.id === targetId) return root;
  for (const child of root.children) {
    const found = findTopicInTree(child, targetId);
    if (found) return found;
  }
  return undefined;
}

function hashSubtreeContent(topic: MindmapTopic | undefined, depth: number): string {
  if (!topic) return "";
  const parts: string[] = [
    topic.id,
    JSON.stringify(topic.title),
    topic.subtitle ?? "",
    topic.task?.status ?? "",
    topic.collapsed ? "1" : "0",
    topic.callout ? JSON.stringify(topic.callout.title) : "",
    topic.labels?.join(",") ?? "",
    topic.markers?.join(",") ?? "",
  ];
  if (depth > 0 && !topic.collapsed) {
    for (const child of topic.children) {
      parts.push(hashSubtreeContent(child, depth - 1));
    }
  }
  return parts.join("|");
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const SUBTREE_SVG_CACHE = new Map<string, string>();
const MAX_SUBTREE_SVG_CACHE = 96;

function svgToDataUrl(svgMarkup: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
}

function getCachedSubtreeSvgDataUrl(
  doc: MindmapDocument,
  sheetId: string | undefined,
  rootTopicId: string,
  maxDepth: 1 | 2 | 3,
  structureOverride: import("@loomind/core").MindmapStructure | undefined,
  highlightTopicIds: string[] | undefined,
  theme: PresentationThemeSpec,
): string {
  const sheet = doc.sheets.find((sh) => sh.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  let rootTopic: MindmapTopic | undefined;
  if (sheet) {
    rootTopic = findTopicInTree(sheet.rootTopic, rootTopicId);
    if (!rootTopic) {
      for (const ft of sheet.floatingTopics) {
        rootTopic = findTopicInTree(ft, rootTopicId);
        if (rootTopic) break;
      }
    }
    if (!rootTopic) rootTopic = sheet.rootTopic;
  }
  const contentHash = fnv1aHex(hashSubtreeContent(rootTopic, maxDepth));
  const cacheKey = [
    sheet?.id ?? "",
    rootTopicId,
    maxDepth,
    structureOverride ?? sheet?.structure ?? "",
    (highlightTopicIds ?? []).join(","),
    theme.id,
    theme.accentPrimary,
    theme.bgCanvas,
    contentHash,
  ].join("::");

  const hit = SUBTREE_SVG_CACHE.get(cacheKey);
  if (hit !== undefined) return hit;

  let dataUrl = "";
  try {
    const svgMarkup = renderSubtreeToSvg(doc, rootTopicId, {
      sheetId,
      theme,
      maxDepth,
      structureOverride,
      highlightTopicIds,
      transparentBg: true,
      padding: 18,
      externalImages: "omit",
    });
    if (svgMarkup) {
      dataUrl = svgToDataUrl(svgMarkup);
    }
  } catch {
    dataUrl = "";
  }

  if (SUBTREE_SVG_CACHE.size >= MAX_SUBTREE_SVG_CACHE) {
    const oldest = SUBTREE_SVG_CACHE.keys().next().value;
    if (oldest !== undefined) SUBTREE_SVG_CACHE.delete(oldest);
  }
  SUBTREE_SVG_CACHE.set(cacheKey, dataUrl);
  return dataUrl;
}

const SubtreeDiagramView: React.FC<{
  doc: MindmapDocument;
  sheetId?: string;
  rootTopicId: string;
  maxDepth: 1 | 2 | 3;
  structureOverride?: SlideBlock extends never ? never : import("@loomind/core").MindmapStructure;
  highlightTopicIds?: string[];
  theme: PresentationThemeSpec;
  alt?: string;
}> = React.memo(({ doc, sheetId, rootTopicId, maxDepth, structureOverride, highlightTopicIds, theme, alt }) => {
  const svgDataUrl = useMemo(
    () =>
      getCachedSubtreeSvgDataUrl(
        doc,
        sheetId,
        rootTopicId,
        maxDepth,
        structureOverride,
        highlightTopicIds,
        theme,
      ),
    [doc, sheetId, rootTopicId, maxDepth, structureOverride, highlightTopicIds, theme],
  );

  if (!svgDataUrl) {
    return (
      <div
        className="flex h-full w-full items-center justify-center rounded-xl border border-dashed text-lg"
        style={{
          borderColor: hex8ToCss(theme.borderStrong),
          color: hex8ToCss(theme.textMuted),
        }}
      >
        Subtree diagram
      </div>
    );
  }

  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden">
      <img
        src={svgDataUrl}
        alt={alt ?? "Mindmap subtree diagram"}
        draggable={false}
        className="max-h-full max-w-full object-contain"
      />
    </div>
  );
});
SubtreeDiagramView.displayName = "SubtreeDiagramView";

export const SimpleChartSvg: React.FC<{
  chartType: "bar" | "col" | "line" | "doughnut";
  categories: string[];
  series: Array<{ name: string; values: number[] }>;
  unit?: string;
  sampleNote?: string;
  theme: PresentationThemeSpec;
}> = (props) => <PitchChart {...props} />;

export const SlideRenderer: React.FC<SlideRendererProps> = ({
  doc,
  sheetId,
  slide,
  theme,
  slideIndex,
  totalSlides,
  locale,
  mode,
  showEpistemicBadges = false,
  readOnly = false,
  onPatchSlide,
  onJumpToTopic,
  onResearchGap,
  onOpenImagePicker,
}) => {
  const isZh = isChineseLocale(locale);
  const pm = getEditorMessages(locale).pitch;
  const editable = mode === "studio" && !readOnly && Boolean(onPatchSlide);

  const computed = useMemo(() => computeSlideLayout(slide, theme), [slide, theme]);
  const s = computed.normalizedSlide;
  const typo = computed.typography;

  // Build deterministic citation footnote numbering for this slide's referenced topicIds
  const citationIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    let n = 1;
    const register = (refs: GroundedText["sourceRefs"]) => {
      for (const r of refs) {
        if (!map.has(r.topicId)) map.set(r.topicId, n++);
      }
    };
    for (const b of s.blocks) {
      if (b.kind === "cards") b.items.forEach((i) => register(i.body.sourceRefs));
      else if (b.kind === "bullets") b.items.forEach((i) => i.detail && register(i.detail.sourceRefs));
      else if (b.kind === "timeline") b.items.forEach((i) => register(i.detail.sourceRefs));
      else if (b.kind === "table") b.rows.forEach((r) => r.cells.forEach((c) => register(c.sourceRefs)));
      else if (b.kind === "callout") register(b.content.sourceRefs);
      else if (b.kind === "quote" && b.implication) register(b.implication.sourceRefs);
      else if (b.kind === "subtree-diagram" && b.caption) register(b.caption.sourceRefs);
      else if (b.kind === "visual-media" && b.caption) register(b.caption.sourceRefs);
      else if (b.kind === "quadrant") b.items.forEach((i) => register(i.rationale.sourceRefs));
    }
    if (s.footerTakeaway) register(s.footerTakeaway.sourceRefs);
    return map;
  }, [s]);

  const rawBlockById = useMemo(() => {
    const map = new Map<string, SlideBlock>();
    for (const blk of slide.blocks) {
      map.set(blk.id, blk);
    }
    return map;
  }, [slide.blocks]);

  const updateBlock = (
    blockId: string,
    updater: (block: SlideBlock) => SlideBlock,
    opts?: { asset?: InlineAsset },
  ) => {
    if (!onPatchSlide) return;
    onPatchSlide(
      {
        blocks: slide.blocks.map((b) => (b.id === blockId ? updater(b) : b)),
        userEdited: true,
      },
      opts,
    );
  };

  const applyGapResultToBlock = (
    blockId: string,
    result: PitchGapResearchResult,
    updater: (block: SlideBlock) => SlideBlock,
  ) => {
    if (!onPatchSlide) return;
    const blocks = slide.blocks.map((b) => (b.id === blockId ? updater(b) : b));
    onPatchSlide({
      blocks,
      groundingWarnings: reconcilePitchGroundingWarnings(slide, { ...slide, blocks }),
      speakerNotes: {
        ...slide.speakerNotes,
        caveatsAndSources: mergeGapResearchSpeakerCaveats(
          slide.speakerNotes.caveatsAndSources,
          result,
          isZh,
        ),
      },
      userEdited: true,
    });
  };

  const isHero = s.archetype === "hero-cover";
  const isDivider = s.archetype === "section-divider";
  const isDarkStage = isHero || isDivider || theme.isDark;

  const cardShadow =
    theme.shadowLevel === "elevated"
      ? "0 18px 40px rgba(0,0,0,0.34), inset 0 1px 0 rgba(255,255,255,0.06)"
      : theme.shadowLevel === "subtle"
        ? "0 10px 28px rgba(15,23,42,0.055), 0 1px 2px rgba(15,23,42,0.04)"
        : "none";

  const blockControlBtnStyle: React.CSSProperties = {
    fontSize: 13,
    fontWeight: 700,
    padding: "3px 10px",
    borderRadius: 999,
    border: `1px solid ${hex8ToCss(theme.borderStrong)}`,
    backgroundColor: hex8ToCss(theme.bgSurface),
    color: hex8ToCss(theme.textPrimary),
    cursor: "pointer",
    lineHeight: 1.3,
    boxShadow: theme.isDark ? "0 4px 12px rgba(0,0,0,0.4)" : "0 2px 8px rgba(15,23,42,0.08)",
  };

  const renderSlideBackdrop = () => {
    const accentCss = hex8ToCss(isHero || isDivider ? theme.heroAccent : theme.accentPrimary);
    const accent2Css = hex8ToCss(theme.accentSecondary);
    const subtleGrid = isDarkStage ? "rgba(255,255,255,0.045)" : "rgba(15,23,42,0.04)";

    if (isHero || isDivider) {
      return (
        <>
          {/* Dramatic ambient stage lighting */}
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              background:
                theme.backdropStyle === "tech-grid"
                  ? `radial-gradient(circle at 84% 18%, ${accentCss}28 0%, transparent 48%), radial-gradient(circle at 12% 88%, ${accent2Css}1E 0%, transparent 46%)`
                  : theme.backdropStyle === "warm-arch"
                    ? `radial-gradient(ellipse at 86% 24%, ${accentCss}2C 0%, transparent 56%), radial-gradient(circle at 14% 90%, ${accent2Css}18 0%, transparent 48%)`
                    : `radial-gradient(circle at 82% 20%, ${accentCss}30 0%, transparent 52%), radial-gradient(circle at 16% 86%, ${accent2Css}20 0%, transparent 46%)`,
              pointerEvents: "none",
            }}
          />
          {/* Theme-specific architectural motif */}
          {theme.backdropStyle === "tech-grid" && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                backgroundImage: `linear-gradient(${subtleGrid} 1px, transparent 1px), linear-gradient(90deg, ${subtleGrid} 1px, transparent 1px)`,
                backgroundSize: "48px 48px",
                maskImage: "radial-gradient(circle at 75% 35%, black 15%, transparent 78%)",
                WebkitMaskImage: "radial-gradient(circle at 75% 35%, black 15%, transparent 78%)",
                pointerEvents: "none",
              }}
            />
          )}
          {(theme.backdropStyle === "editorial-orb" || theme.backdropStyle === "atelier-mesh") && (
            <svg
              aria-hidden="true"
              viewBox="0 0 600 600"
              style={{
                position: "absolute",
                right: -90,
                top: -80,
                width: 620,
                height: 620,
                opacity: 0.22,
                pointerEvents: "none",
              }}
            >
              <circle cx="320" cy="280" r="240" fill="none" stroke={accentCss} strokeWidth="1.2" />
              <circle cx="320" cy="280" r="175" fill="none" stroke={accentCss} strokeWidth="0.9" strokeDasharray="6 8" />
              <circle cx="320" cy="280" r="110" fill="none" stroke={accent2Css} strokeWidth="1" />
            </svg>
          )}
          {theme.backdropStyle === "boardroom-band" && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 0,
                top: 0,
                bottom: 0,
                width: 340,
                background: `linear-gradient(160deg, ${accentCss}20 0%, transparent 65%)`,
                borderLeft: `1px solid ${accentCss}28`,
                pointerEvents: "none",
              }}
            />
          )}
          {theme.backdropStyle === "swiss-rule" && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 84,
                top: 90,
                bottom: 96,
                width: 220,
                borderLeft: "1px solid rgba(255,255,255,0.14)",
                borderRight: "1px solid rgba(255,255,255,0.08)",
                pointerEvents: "none",
              }}
            />
          )}
          {theme.backdropStyle === "warm-arch" && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 76,
                top: 96,
                width: 340,
                height: 460,
                borderRadius: "180px 180px 18px 18px",
                border: `1.5px solid ${accentCss}32`,
                background: `linear-gradient(180deg, ${accentCss}14 0%, transparent 100%)`,
                pointerEvents: "none",
              }}
            />
          )}
          {/* Oversized typographic section watermark on Section Divider */}
          {isDivider && (
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 72,
                bottom: 58,
                fontFamily: theme.fontDisplay,
                fontSize: 280,
                fontWeight: 800,
                lineHeight: 0.85,
                letterSpacing: "-0.05em",
                color: accentCss,
                opacity: 0.14,
                pointerEvents: "none",
                userSelect: "none",
              }}
            >
              {s.eyebrow && /^\d{1,2}$/.test(s.eyebrow.trim())
                ? s.eyebrow.trim().padStart(2, "0")
                : String(slideIndex + 1).padStart(2, "0")}
            </div>
          )}
        </>
      );
    }

    // Subtle editorial atmosphere on content slides
    return (
      <>
        {theme.backdropStyle === "tech-grid" && (
          <div
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              backgroundImage: `radial-gradient(${subtleGrid} 1px, transparent 1px)`,
              backgroundSize: "28px 28px",
              opacity: 0.7,
              pointerEvents: "none",
            }}
          />
        )}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            right: -140,
            top: -160,
            width: 480,
            height: 480,
            borderRadius: "50%",
            background: `radial-gradient(circle, ${hex8ToCss(theme.bgAccentTint)} 0%, transparent 70%)`,
            opacity: theme.isDark ? 0.5 : 0.65,
            pointerEvents: "none",
          }}
        />
      </>
    );
  };

  const renderBlock = (block: SlideBlock, layoutInfo: ComputedBlockRect) => {
    const { rect, itemRects } = layoutInfo;

    switch (block.kind) {
      case "cards": {
        const rects = itemRects ?? [];
        const isCoverMeta = s.archetype === "hero-cover";
        const isKpiHero = s.archetype === "kpi-scorecard";
        const isExecPillars = s.archetype === "executive-thesis";
        const rawCards = rawBlockById.get(block.id);
        const rawCardItems = rawCards?.kind === "cards" ? rawCards.items : undefined;
        const cardCap = isKpiHero ? 4 : 6;
        return (
          <React.Fragment key={block.id}>
            {block.items.map((item, idx) => {
              const rawItem = rawCardItems?.find((it) => it.id === item.id) ?? rawCardItems?.[idx];
              const r = rects[idx] ?? rect;
              const seriesAccent = hex8ToCss(
                isCoverMeta
                  ? idx === 0
                    ? theme.heroAccent
                    : theme.seriesColors[idx % theme.seriesColors.length]
                  : theme.seriesColors[idx % theme.seriesColors.length],
              );
              const isFeatureCard =
                !isCoverMeta &&
                !isKpiHero &&
                idx === 0 &&
                (s.variant === "bento-1+2" || s.variant === "bento-1+3" || item.span === 2);

              if (isCoverMeta) {
                return (
                  <div
                    key={item.id}
                    className="lm-pitch-card"
                    style={{
                      position: "absolute",
                      left: r.x,
                      top: r.y,
                      width: r.w,
                      height: r.h,
                      backgroundColor: "rgba(255,255,255,0.065)",
                      border: "1px solid rgba(255,255,255,0.14)",
                      borderTop: `2.5px solid ${hex8ToCss(theme.heroAccent)}`,
                      borderRadius: Math.max(8, theme.radiusCard),
                      padding: "16px 20px",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      overflow: "hidden",
                      backdropFilter: "blur(10px)",
                    }}
                  >
                    {item.badge && (
                      <span
                        style={{
                          fontSize: pt(10.5),
                          fontFamily: theme.fontMono,
                          fontWeight: 700,
                          letterSpacing: "0.1em",
                          textTransform: "uppercase",
                          color: hex8ToCss(theme.heroAccent),
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                    <div
                      style={{
                        fontSize: pt(16),
                        fontWeight: 700,
                        lineHeight: 1.32,
                        color: hex8ToCss(theme.textOnHero),
                      }}
                    >
                      <InlineEditable
                        value={item.title}
                        rawValue={rawItem?.title}
                        maxLength={120}
                        editable={editable}
                        ariaLabel={isZh ? "编辑封面元数据" : "Edit cover metadata"}
                        onCommit={(next) =>
                          updateBlock(block.id, (b) =>
                            b.kind === "cards"
                              ? {
                                  ...b,
                                  items: b.items.map((it) => (it.id === item.id ? { ...it, title: next } : it)),
                                }
                              : b,
                          )
                        }
                      />
                    </div>
                  </div>
                );
              }

              const cardImgSrc = getAssetImageSrc(doc, item.imageResourceId, item.imageUrl);
              const hasCardVisual = Boolean(cardImgSrc && !isKpiHero);
              const cardVisualH = hasCardVisual ? Math.max(92, Math.min(220, Math.round(r.h * (r.h >= 340 ? 0.5 : 0.44)))) : 0;

              return (
                <div
                  key={item.id}
                  className="lm-pitch-card group"
                  style={{
                    position: "absolute",
                    left: r.x,
                    top: r.y,
                    width: r.w,
                    height: r.h,
                    backgroundColor: isFeatureCard
                      ? hex8ToCss(theme.bgAccentTint)
                      : hex8ToCss(theme.bgSurface),
                    border: `1.5px solid ${
                      isFeatureCard ? seriesAccent : hex8ToCss(theme.borderHairline)
                    }`,
                    borderRadius: theme.radiusCard,
                    boxShadow: cardShadow,
                    padding: hasCardVisual
                      ? 0
                      : isKpiHero
                        ? "26px 28px"
                        : isFeatureCard
                          ? "28px 30px"
                          : "22px 26px",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    overflow: "hidden",
                  }}
                >
                  {/* Top subtle series rule */}
                  {!hasCardVisual && (
                    <div
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        right: 0,
                        height: isKpiHero || isFeatureCard ? 5 : 3.5,
                        backgroundColor: seriesAccent,
                      }}
                    />
                  )}
                  {/* Optional Full-Bleed Visual Card Artwork Banner */}
                  {hasCardVisual && cardImgSrc && (
                    <div
                      style={{
                        position: "relative",
                        width: "100%",
                        height: cardVisualH,
                        flexShrink: 0,
                        overflow: "hidden",
                        backgroundColor: hex8ToCss(theme.bgSurfaceAlt),
                        borderBottom: `1px solid ${hex8ToCss(theme.borderHairline)}`,
                      }}
                    >
                      <img
                        src={cardImgSrc}
                        alt={item.imageAlt ?? item.title}
                        draggable={false}
                        style={{
                          width: "100%",
                          height: "100%",
                          objectFit: "cover",
                          display: "block",
                        }}
                      />
                      <div
                        aria-hidden="true"
                        style={{
                          position: "absolute",
                          inset: 0,
                          background: "linear-gradient(180deg, rgba(0,0,0,0) 45%, rgba(0,0,0,0.48) 100%)",
                          pointerEvents: "none",
                        }}
                      />
                      {item.badge && (
                        <span
                          style={{
                            position: "absolute",
                            left: 14,
                            bottom: 10,
                            fontSize: pt(Math.max(10, typo.captionPt - 1)),
                            fontFamily: theme.fontMono,
                            fontWeight: 700,
                            letterSpacing: "0.03em",
                            color: "#FFFFFF",
                            backgroundColor: "rgba(15,23,42,0.72)",
                            border: "1px solid rgba(255,255,255,0.22)",
                            padding: "2px 10px",
                            borderRadius: 999,
                            backdropFilter: "blur(6px)",
                            maxWidth: "calc(100% - 28px)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                      {editable && onOpenImagePicker && (
                        <button
                          type="button"
                          className="lm-pitch-hover-ctrl"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenImagePicker({
                              blockId: block.id,
                              cardId: item.id,
                              currentResourceId: item.imageResourceId,
                              currentImageUrl: item.imageUrl,
                              applySelection: (sel) =>
                                updateBlock(
                                  block.id,
                                  (b) =>
                                    b.kind === "cards"
                                      ? {
                                          ...b,
                                          items: b.items.map((it) => {
                                            if (it.id !== item.id) return it;
                                            const {
                                              imageResourceId: _r,
                                              imageUrl: _u,
                                              imageSourceUrl: _s,
                                              imageAlt: _a,
                                              ...rest
                                            } = it;
                                            if (!sel) return rest;
                                            return {
                                              ...rest,
                                              ...(sel.imageResourceId ? { imageResourceId: sel.imageResourceId } : {}),
                                              ...(sel.imageUrl ? { imageUrl: sel.imageUrl } : {}),
                                              ...(sel.imageSourceUrl ? { imageSourceUrl: sel.imageSourceUrl } : {}),
                                              ...(sel.imageAlt ? { imageAlt: sel.imageAlt } : {}),
                                            };
                                          }),
                                        }
                                      : b,
                                  sel?.asset ? { asset: sel.asset } : undefined,
                                ),
                            });
                          }}
                          style={{
                            ...blockControlBtnStyle,
                            position: "absolute",
                            top: 10,
                            right: 10,
                            fontSize: 12,
                            padding: "2px 10px",
                          }}
                        >
                          {pm.replaceImageBtn}
                        </button>
                      )}
                    </div>
                  )}
                  {/* Subtle decorative ordinal watermark for executive pillars & feature card */}
                  {(isExecPillars || isFeatureCard) && !hasCardVisual && (
                    <span
                      aria-hidden="true"
                      style={{
                        position: "absolute",
                        right: 18,
                        bottom: 4,
                        fontFamily: theme.fontDisplay,
                        fontSize: isFeatureCard ? 96 : 68,
                        fontWeight: 800,
                        lineHeight: 0.9,
                        color: seriesAccent,
                        opacity: theme.isDark ? 0.1 : 0.08,
                        pointerEvents: "none",
                        userSelect: "none",
                      }}
                    >
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                  )}
                  <div
                    style={{
                      position: "relative",
                      zIndex: 1,
                      padding: hasCardVisual ? "14px 20px 16px" : 0,
                      flex: hasCardVisual ? 1 : undefined,
                      minHeight: 0,
                      display: "flex",
                      flexDirection: "column",
                    }}
                  >
                    <div className={`${hasCardVisual ? "mb-1" : "mb-2.5"} flex items-center justify-between gap-2`}>
                      {!hasCardVisual && item.badge && (
                        <span
                          style={{
                            fontSize: pt(Math.max(10.5, typo.captionPt - 0.5)),
                            fontFamily: theme.fontMono,
                            fontWeight: 700,
                            letterSpacing: "0.04em",
                            color: seriesAccent,
                            backgroundColor: isFeatureCard
                              ? hex8ToCss(theme.bgSurface)
                              : hex8ToCss(theme.bgAccentTint),
                            padding: "2px 10px",
                            borderRadius: 999,
                            maxWidth: "85%",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                      {!isKpiHero && item.metric && (
                        <div className="ml-auto flex items-baseline gap-1.5" style={{ fontVariantNumeric: "tabular-nums" }}>
                          <span
                            style={{
                              fontSize: pt(isFeatureCard ? 28 : 23),
                              fontWeight: 800,
                              color: seriesAccent,
                              fontFamily: theme.fontMono,
                              letterSpacing: "-0.02em",
                            }}
                          >
                            <InlineEditable
                              value={item.metric.value}
                              rawValue={rawItem?.metric?.value}
                              maxLength={48}
                              editable={editable}
                              ariaLabel={isZh ? "编辑指标数值" : "Edit metric value"}
                              onCommit={(next) =>
                                updateBlock(block.id, (b) =>
                                  b.kind === "cards"
                                    ? {
                                        ...b,
                                        items: b.items.map((it) =>
                                          it.id === item.id && it.metric
                                            ? { ...it, metric: { ...it.metric, value: next } }
                                            : it,
                                        ),
                                      }
                                    : b,
                                )
                              }
                            />
                          </span>
                          {item.metric.unit && (
                            <span style={{ fontSize: pt(12), color: hex8ToCss(theme.textMuted) }}>
                              {item.metric.unit}
                            </span>
                          )}
                          {item.metric.delta && (
                            <span
                              style={{
                                fontSize: pt(11),
                                fontWeight: 700,
                                color: item.metric.delta.trim().startsWith("-")
                                  ? hex8ToCss(theme.semanticDanger)
                                  : hex8ToCss(theme.semanticOk),
                              }}
                            >
                              {item.metric.delta}
                            </span>
                          )}
                        </div>
                      )}
                      {editable && (
                        <div className="lm-pitch-hover-ctrl ml-auto flex items-center gap-1">
                          {!hasCardVisual && !isKpiHero && onOpenImagePicker && (
                            <button
                              type="button"
                              aria-label={pm.pickImageBtn}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenImagePicker({
                                  blockId: block.id,
                                  cardId: item.id,
                                  currentResourceId: item.imageResourceId,
                                  currentImageUrl: item.imageUrl,
                                  applySelection: (sel) =>
                                    updateBlock(block.id, (b) =>
                                      b.kind === "cards"
                                        ? {
                                            ...b,
                                            items: b.items.map((it) => {
                                              if (it.id !== item.id) return it;
                                              const {
                                                imageResourceId: _r,
                                                imageUrl: _u,
                                                imageSourceUrl: _s,
                                                imageAlt: _a,
                                                ...rest
                                              } = it;
                                              if (!sel) return rest;
                                              return {
                                                ...rest,
                                                ...(sel.imageResourceId ? { imageResourceId: sel.imageResourceId } : {}),
                                                ...(sel.imageUrl ? { imageUrl: sel.imageUrl } : {}),
                                                ...(sel.imageSourceUrl ? { imageSourceUrl: sel.imageSourceUrl } : {}),
                                                ...(sel.imageAlt ? { imageAlt: sel.imageAlt } : {}),
                                              };
                                            }),
                                          }
                                        : b,
                                      sel?.asset ? { asset: sel.asset } : undefined,
                                    ),
                                });
                              }}
                              style={{ ...blockControlBtnStyle, padding: "1px 8px", fontSize: 11.5 }}
                            >
                              {pm.pickImageBtn}
                            </button>
                          )}
                          {idx > 0 && (
                            <button
                              type="button"
                              aria-label={isZh ? "左移卡片" : "Move card left"}
                              onClick={(e) => {
                                e.stopPropagation();
                                updateBlock(block.id, (b) => {
                                  if (b.kind !== "cards") return b;
                                  const next = [...b.items];
                                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                  return { ...b, items: next };
                                });
                              }}
                              style={{ ...blockControlBtnStyle, padding: "1px 6px", fontSize: 12 }}
                            >
                              ←
                            </button>
                          )}
                          {idx < (rawCardItems?.length ?? block.items.length) - 1 && (
                            <button
                              type="button"
                              aria-label={isZh ? "右移卡片" : "Move card right"}
                              onClick={(e) => {
                                e.stopPropagation();
                                updateBlock(block.id, (b) => {
                                  if (b.kind !== "cards") return b;
                                  const next = [...b.items];
                                  [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                  return { ...b, items: next };
                                });
                              }}
                              style={{ ...blockControlBtnStyle, padding: "1px 6px", fontSize: 12 }}
                            >
                              →
                            </button>
                          )}
                          {(rawCardItems?.length ?? block.items.length) > 1 && (
                            <button
                              type="button"
                              aria-label={isZh ? "删除卡片" : "Delete card"}
                              onClick={(e) => {
                                e.stopPropagation();
                                updateBlock(block.id, (b) =>
                                  b.kind === "cards" && b.items.length > 1
                                    ? { ...b, items: b.items.filter((it) => it.id !== item.id) }
                                    : b,
                                );
                              }}
                              style={{ ...blockControlBtnStyle, padding: "1px 6px", fontSize: 12 }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* KPI Hero Numeral Strip */}
                    {isKpiHero && item.metric && (
                      <div className="my-2.5 flex flex-wrap items-baseline gap-2" style={{ fontVariantNumeric: "tabular-nums" }}>
                        <span
                          style={{
                            fontSize: pt(block.items.length >= 4 ? 36 : 44),
                            fontWeight: 800,
                            lineHeight: 1.02,
                            letterSpacing: "-0.03em",
                            color: seriesAccent,
                            fontFamily: theme.fontMono,
                          }}
                        >
                          <InlineEditable
                            value={item.metric.value}
                            rawValue={rawItem?.metric?.value}
                            maxLength={48}
                            editable={editable}
                            ariaLabel={isZh ? "编辑 KPI 数值" : "Edit KPI value"}
                            onCommit={(next) =>
                              updateBlock(block.id, (b) =>
                                b.kind === "cards"
                                  ? {
                                      ...b,
                                      items: b.items.map((it) =>
                                        it.id === item.id && it.metric
                                          ? { ...it, metric: { ...it.metric, value: next } }
                                          : it,
                                      ),
                                    }
                                  : b,
                              )
                            }
                          />
                        </span>
                        {item.metric.unit && (
                          <span style={{ fontSize: pt(16), fontWeight: 700, color: hex8ToCss(theme.textSecondary) }}>
                            {item.metric.unit}
                          </span>
                        )}
                        {item.metric.delta && (
                          <span
                            style={{
                              fontSize: pt(12),
                              fontWeight: 700,
                              color: hex8ToCss(theme.semanticOk),
                              backgroundColor: theme.isDark ? "rgba(52,211,153,0.14)" : "rgba(5,150,105,0.10)",
                              padding: "2px 10px",
                              borderRadius: 999,
                            }}
                          >
                            {item.metric.delta}
                          </span>
                        )}
                      </div>
                    )}

                    <div
                      style={{
                        fontSize: pt(isFeatureCard ? typo.cardTitlePt + 3 : typo.cardTitlePt),
                        fontWeight: 700,
                        lineHeight: 1.28,
                        color: hex8ToCss(theme.textPrimary),
                        marginBottom: 8,
                      }}
                    >
                      <InlineEditable
                        value={item.title}
                        rawValue={rawItem?.title}
                        maxLength={120}
                        editable={editable}
                        ariaLabel={isZh ? "编辑卡片标题" : "Edit card title"}
                        onCommit={(next) =>
                          updateBlock(block.id, (b) =>
                            b.kind === "cards"
                              ? {
                                  ...b,
                                  items: b.items.map((it) => (it.id === item.id ? { ...it, title: next } : it)),
                                }
                              : b,
                          )
                        }
                      />
                    </div>
                    <div
                      style={{
                        fontSize: pt(isFeatureCard ? typo.bodyPt + 1 : typo.bodyPt),
                        lineHeight: 1.5,
                        color: hex8ToCss(theme.textSecondary),
                      }}
                    >
                      <InlineEditable
                        value={item.body.text}
                        rawValue={rawItem?.body.text}
                        maxLength={600}
                        editable={editable}
                        multiline
                        ariaLabel={isZh ? "编辑卡片正文" : "Edit card body"}
                        onCommit={(next) =>
                          updateBlock(block.id, (b) =>
                            b.kind === "cards"
                              ? {
                                  ...b,
                                  items: b.items.map((it) =>
                                    it.id === item.id ? { ...it, body: { ...it.body, text: next } } : it,
                                  ),
                                }
                              : b,
                          )
                        }
                      />
                      <EpistemicFootprint
                        grounded={item.body}
                        theme={theme}
                        locale={locale}
                        showBadges={showEpistemicBadges}
                        citationIndexMap={citationIndexMap}
                        mode={mode}
                        onJumpToTopic={onJumpToTopic}
                        onResearch={
                          editable && onResearchGap
                            ? () =>
                                onResearchGap({
                                  blockId: block.id,
                                  gapPrompt: item.body.placeholderPrompt || `${item.title}: ${item.body.text}`,
                                  targetTopicId: item.body.sourceRefs[0]?.topicId,
                                  applyToSlide: (result) =>
                                    applyGapResultToBlock(block.id, result, (b) =>
                                      b.kind === "cards"
                                        ? {
                                            ...b,
                                            items: b.items.map((it) =>
                                              it.id === item.id
                                                ? {
                                                    ...it,
                                                    body: applyGapResearchResultToGrounded(
                                                      it.body,
                                                      result,
                                                      slide.sourceTopicIds[0],
                                                      isZh,
                                                    ),
                                                  }
                                                : it,
                                            ),
                                          }
                                        : b,
                                    ),
                                })
                            : undefined
                        }
                      />
                    </div>
                  </div>
                  {isKpiHero &&
                    item.metric?.sample &&
                    item.metric.sample.trim() !== item.body.text.trim() && (
                    <div
                      style={{
                        position: "relative",
                        zIndex: 1,
                        marginTop: 10,
                        paddingTop: 8,
                        borderTop: `1px solid ${hex8ToCss(theme.borderHairline)}`,
                        fontSize: pt(11),
                        color: hex8ToCss(theme.textMuted),
                        fontFamily: theme.fontMono,
                      }}
                    >
                      {item.metric.sample}
                    </div>
                  )}
                </div>
              );
            })}
            {editable && !isCoverMeta && (rawCardItems?.length ?? block.items.length) < cardCap && (
              <button
                type="button"
                className="lm-pitch-stage-add"
                onClick={(e) => {
                  e.stopPropagation();
                  updateBlock(block.id, (b) =>
                    b.kind === "cards" && b.items.length < cardCap
                      ? {
                          ...b,
                          items: [
                            ...b.items,
                            {
                              id: generateId("card"),
                              title: isZh ? `新增要点 ${b.items.length + 1}` : `Card ${b.items.length + 1}`,
                              badge: `0${b.items.length + 1}`,
                              ...(isKpiHero ? { metric: { value: "TBD" } } : {}),
                              body: {
                                text: isZh ? "点击编辑说明" : "Click to edit details",
                                epistemic: "synthesis",
                                sourceRefs: [],
                              },
                            },
                          ],
                        }
                      : b,
                  );
                }}
                style={{
                  ...blockControlBtnStyle,
                  position: "absolute",
                  left: rect.x + rect.w - 118,
                  top: rect.y - 34,
                }}
              >
                + {pm.addCard}
              </button>
            )}
          </React.Fragment>
        );
      }

      case "callout": {
        const toneColor =
          block.tone === "warning"
            ? hex8ToCss(theme.semanticDanger)
            : block.tone === "gap"
              ? hex8ToCss(theme.semanticWarn)
              : block.tone === "decision"
                ? hex8ToCss(theme.accentSecondary)
                : hex8ToCss(theme.accentPrimary);

        return (
          <div
            key={block.id}
            style={{
              position: "absolute",
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              backgroundColor: hex8ToCss(theme.bgAccentTint),
              border: `1.5px solid ${toneColor}`,
              borderLeftWidth: 7,
              borderRadius: theme.radiusCard,
              padding: "20px 28px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                fontSize: pt(typo.captionPt),
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.08em",
                color: toneColor,
                marginBottom: 6,
              }}
            >
              {block.label}
            </div>
            <div
              style={{
                fontSize: pt(Math.max(typo.bodyPt + 2, 18)),
                fontWeight: 600,
                lineHeight: 1.4,
                color: hex8ToCss(theme.textPrimary),
              }}
            >
              <InlineEditable
                value={block.content.text}
                rawValue={(() => {
                  const rawBlk = rawBlockById.get(block.id);
                  return rawBlk?.kind === "callout" ? rawBlk.content.text : undefined;
                })()}
                maxLength={600}
                editable={editable}
                multiline
                ariaLabel={isZh ? "编辑核心观点" : "Edit callout text"}
                onCommit={(next) =>
                  updateBlock(block.id, (b) =>
                    b.kind === "callout" ? { ...b, content: { ...b.content, text: next } } : b,
                  )
                }
              />
              <EpistemicFootprint
                grounded={block.content}
                theme={theme}
                locale={locale}
                showBadges={showEpistemicBadges}
                citationIndexMap={citationIndexMap}
                mode={mode}
                onJumpToTopic={onJumpToTopic}
                onResearch={
                  editable && onResearchGap && (block.tone === "gap" || block.content.epistemic === "placeholder")
                    ? () =>
                        onResearchGap({
                          blockId: block.id,
                          gapPrompt: block.content.placeholderPrompt || `${block.label}: ${block.content.text}`,
                          targetTopicId: block.content.sourceRefs[0]?.topicId,
                          applyToSlide: (result) => {
                            const verified = result.epistemic === "source" && result.citations.length > 0;
                            applyGapResultToBlock(block.id, result, (b) =>
                              b.kind === "callout"
                                ? {
                                    ...b,
                                    tone: verified && b.tone === "gap" ? "thesis" : b.tone,
                                    content: applyGapResearchResultToGrounded(
                                      b.content,
                                      result,
                                      slide.sourceTopicIds[0],
                                      isZh,
                                    ),
                                  }
                                : b,
                            );
                          },
                        })
                    : undefined
                }
              />
            </div>
          </div>
        );
      }

      case "bullets": {
        const isNumbered = s.variant === "numbered-list" || s.archetype === "structured-list";
        const isEditorialRail = s.archetype === "structured-list" && s.blocks.length === 1;
        return (
          <div
            key={block.id}
            style={{
              position: "absolute",
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: isEditorialRail ? 0 : 16,
              overflow: "hidden",
              ...(isEditorialRail
                ? {
                    backgroundColor: hex8ToCss(theme.bgSurface),
                    border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
                    borderRadius: theme.radiusCard,
                    boxShadow: cardShadow,
                    padding: "10px 32px",
                  }
                : {}),
            }}
          >
            {block.items.map((item, idx) => {
              const rawBullets = rawBlockById.get(block.id);
              const rawBullet = rawBullets?.kind === "bullets" ? rawBullets.items[idx] : undefined;
              const statusMeta = item.status ? getTaskStatusStyle(item.status, theme, locale) : null;
              const dotColor = hex8ToCss(theme.seriesColors[idx % theme.seriesColors.length]);
              return (
                <div
                  key={`${block.id}-${idx}`}
                  className="lm-pitch-card group"
                  style={
                    isEditorialRail
                      ? {
                          padding: "18px 4px",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 20,
                          borderTop:
                            idx > 0 ? `1px solid ${hex8ToCss(theme.borderHairline)}` : undefined,
                        }
                      : {
                          backgroundColor: hex8ToCss(theme.bgSurface),
                          border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
                          borderLeft: `4px solid ${dotColor}`,
                          borderRadius: theme.radiusCard,
                          padding: "15px 20px",
                          display: "flex",
                          alignItems: "flex-start",
                          gap: 14,
                          boxShadow: cardShadow,
                        }
                  }
                >
                  {isNumbered ? (
                    <span
                      style={{
                        minWidth: isEditorialRail ? 40 : 32,
                        height: isEditorialRail ? 40 : 32,
                        borderRadius: isEditorialRail ? 10 : 999,
                        backgroundColor: isEditorialRail
                          ? hex8ToCss(theme.bgAccentTint)
                          : dotColor,
                        color: isEditorialRail ? dotColor : hex8ToCss(theme.textOnAccent),
                        border: isEditorialRail ? `1.5px solid ${dotColor}55` : undefined,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: pt(12),
                        fontWeight: 800,
                        fontFamily: theme.fontMono,
                        flexShrink: 0,
                        marginTop: 2,
                      }}
                    >
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                  ) : (
                    <span
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 999,
                        backgroundColor: dotColor,
                        marginTop: 11,
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        style={{
                          fontSize: pt(typo.cardTitlePt),
                          fontWeight: 700,
                          color: hex8ToCss(theme.textPrimary),
                          lineHeight: 1.3,
                        }}
                      >
                        <InlineEditable
                          value={item.lead}
                          rawValue={rawBullet?.lead}
                          maxLength={160}
                          editable={editable}
                          ariaLabel={isZh ? "编辑要点标题" : "Edit bullet lead"}
                          onCommit={(next) =>
                            updateBlock(block.id, (b) =>
                              b.kind === "bullets"
                                ? {
                                    ...b,
                                    items: b.items.map((it, i) => (i === idx ? { ...it, lead: next } : it)),
                                  }
                                : b,
                            )
                          }
                        />
                      </span>
                      {statusMeta && (
                        <span
                          style={{
                            fontSize: pt(11),
                            fontWeight: 700,
                            color: statusMeta.color,
                            backgroundColor: statusMeta.bg,
                            borderRadius: 999,
                            padding: "2px 10px",
                          }}
                        >
                          {statusMeta.label}
                        </span>
                      )}
                      {item.badge && (
                        <span
                          style={{
                            fontSize: pt(11),
                            fontWeight: 600,
                            color: hex8ToCss(theme.accentPrimary),
                            backgroundColor: hex8ToCss(theme.bgAccentTint),
                            borderRadius: 999,
                            padding: "2px 10px",
                          }}
                        >
                          {item.badge}
                        </span>
                      )}
                      {editable && block.items.length > 1 && (
                        <button
                          type="button"
                          className="lm-pitch-hover-ctrl"
                          aria-label={isZh ? "删除要点" : "Delete bullet"}
                          onClick={(e) => {
                            e.stopPropagation();
                            updateBlock(block.id, (b) =>
                              b.kind === "bullets" && b.items.length > 1
                                ? { ...b, items: b.items.filter((_, i) => i !== idx) }
                                : b,
                            );
                          }}
                          style={{ ...blockControlBtnStyle, marginLeft: "auto", padding: "1px 7px", fontSize: 12 }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                    {item.detail && (
                      <div
                        style={{
                          marginTop: 5,
                          fontSize: pt(typo.bodyPt),
                          lineHeight: 1.48,
                          color: hex8ToCss(theme.textSecondary),
                        }}
                      >
                        <InlineEditable
                          value={item.detail.text}
                          rawValue={rawBullet?.detail?.text}
                          maxLength={600}
                          editable={editable}
                          multiline
                          ariaLabel={isZh ? "编辑要点详情" : "Edit bullet detail"}
                          onCommit={(next) =>
                            updateBlock(block.id, (b) =>
                              b.kind === "bullets"
                                ? {
                                    ...b,
                                    items: b.items.map((it, i) =>
                                      i === idx && it.detail ? { ...it, detail: { ...it.detail, text: next } } : it,
                                    ),
                                  }
                                : b,
                            )
                          }
                        />
                        <EpistemicFootprint
                          grounded={item.detail}
                          theme={theme}
                          locale={locale}
                          showBadges={showEpistemicBadges}
                          citationIndexMap={citationIndexMap}
                          mode={mode}
                          onJumpToTopic={onJumpToTopic}
                          onResearch={
                            editable && onResearchGap
                              ? () =>
                                  onResearchGap({
                                    blockId: block.id,
                                    gapPrompt: item.detail?.placeholderPrompt || `${item.lead}: ${item.detail?.text ?? ""}`,
                                    targetTopicId: item.detail?.sourceRefs[0]?.topicId,
                                    applyToSlide: (result) =>
                                      applyGapResultToBlock(block.id, result, (b) =>
                                        b.kind === "bullets"
                                          ? {
                                              ...b,
                                              items: b.items.map((it, i) =>
                                                i === idx && it.detail
                                                  ? {
                                                      ...it,
                                                      detail: applyGapResearchResultToGrounded(
                                                        it.detail,
                                                        result,
                                                        slide.sourceTopicIds[0],
                                                        isZh,
                                                      ),
                                                    }
                                                  : it,
                                              ),
                                            }
                                          : b,
                                      ),
                                  })
                              : undefined
                          }
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {editable && block.items.length < 6 && (
              <button
                type="button"
                className="lm-pitch-stage-add"
                onClick={(e) => {
                  e.stopPropagation();
                  updateBlock(block.id, (b) =>
                    b.kind === "bullets" && b.items.length < 6
                      ? {
                          ...b,
                          items: [
                            ...b.items,
                            {
                              lead: isZh ? `新增要点 ${b.items.length + 1}` : `Key Point ${b.items.length + 1}`,
                              detail: {
                                text: isZh ? "点击编辑说明" : "Click to add details",
                                epistemic: "synthesis",
                                sourceRefs: [],
                              },
                            },
                          ],
                        }
                      : b,
                  );
                }}
                style={{ ...blockControlBtnStyle, alignSelf: "flex-end", marginTop: isEditorialRail ? 8 : 0 }}
              >
                + {pm.addBullet}
              </button>
            )}
          </div>
        );
      }

      case "table": {
        const isFirstColWide = block.columns.length >= 3;
        return (
          <div
            key={block.id}
            style={{
              position: "absolute",
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              backgroundColor: hex8ToCss(theme.bgSurface),
              border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
              borderRadius: theme.radiusCard,
              overflow: "hidden",
              boxShadow: cardShadow,
              display: "flex",
              flexDirection: "column",
            }}
          >
            <table
              style={{
                width: "100%",
                height: "100%",
                borderCollapse: "collapse",
                tableLayout: "fixed",
              }}
            >
              <colgroup>
                {block.columns.map((_, ci) => (
                  <col
                    key={ci}
                    style={{
                      width: isFirstColWide
                        ? ci === 0
                          ? "26%"
                          : `${74 / (block.columns.length - 1)}%`
                        : `${100 / block.columns.length}%`,
                    }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr
                  style={{
                    backgroundColor: hex8ToCss(theme.bgSurfaceAlt),
                    borderBottom: `2px solid ${hex8ToCss(theme.accentPrimary)}`,
                  }}
                >
                  {block.columns.map((col, ci) => (
                    <th
                      key={ci}
                      style={{
                        textAlign: "left",
                        padding: "16px 22px",
                        fontSize: pt(Math.max(12, typo.captionPt + 1)),
                        fontFamily: theme.fontMono,
                        letterSpacing: "0.05em",
                        textTransform: "uppercase",
                        fontWeight: 800,
                        color: ci === 0 ? hex8ToCss(theme.accentPrimary) : hex8ToCss(theme.textSecondary),
                      }}
                    >
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, ri) => (
                  <tr
                    key={ri}
                    className="lm-pitch-card group"
                    style={{
                      backgroundColor: row.highlight
                        ? hex8ToCss(theme.bgAccentTint)
                        : ri % 2 === 1
                          ? hex8ToCss(theme.bgSurfaceAlt)
                          : hex8ToCss(theme.bgSurface),
                      borderTop: `1px solid ${hex8ToCss(theme.borderHairline)}`,
                    }}
                  >
                    {row.cells.map((cell, ci) => (
                      <td
                        key={ci}
                        style={{
                          padding: "14px 22px",
                          verticalAlign: "middle",
                          fontSize: pt(Math.max(15, typo.bodyPt - 0.5)),
                          lineHeight: 1.44,
                          fontWeight: ci === 0 ? 700 : 400,
                          borderLeft:
                            ci === 0 && row.highlight
                              ? `4px solid ${hex8ToCss(theme.accentPrimary)}`
                              : undefined,
                          color:
                            cell.epistemic === "placeholder"
                              ? hex8ToCss(theme.semanticWarn)
                              : ci === 0
                                ? hex8ToCss(theme.textPrimary)
                                : hex8ToCss(theme.textSecondary),
                        }}
                      >
                        <InlineEditable
                          value={cell.text}
                          rawValue={(() => {
                            const rawTable = rawBlockById.get(block.id);
                            return rawTable?.kind === "table" ? rawTable.rows[ri]?.cells[ci]?.text : undefined;
                          })()}
                          maxLength={600}
                          editable={editable}
                          ariaLabel={isZh ? "编辑单元格" : "Edit table cell"}
                          onCommit={(next) =>
                            updateBlock(block.id, (b) =>
                              b.kind === "table"
                                ? {
                                    ...b,
                                    rows: b.rows.map((r, rIdx) =>
                                      rIdx === ri
                                        ? {
                                            ...r,
                                            cells: r.cells.map((c, cIdx) => (cIdx === ci ? { ...c, text: next } : c)),
                                          }
                                        : r,
                                    ),
                                  }
                                : b,
                            )
                          }
                        />
                        <EpistemicFootprint
                          grounded={cell}
                          theme={theme}
                          locale={locale}
                          showBadges={showEpistemicBadges}
                          citationIndexMap={citationIndexMap}
                          mode={mode}
                          onJumpToTopic={onJumpToTopic}
                          onResearch={
                            editable && onResearchGap
                              ? () =>
                                  onResearchGap({
                                    blockId: block.id,
                                    gapPrompt: cell.placeholderPrompt || `${row.cells[0]?.text ?? ""} (${block.columns[ci] ?? ""}): ${cell.text}`,
                                    targetTopicId: cell.sourceRefs[0]?.topicId,
                                    applyToSlide: (result) =>
                                      applyGapResultToBlock(block.id, result, (b) =>
                                        b.kind === "table"
                                          ? {
                                              ...b,
                                              rows: b.rows.map((r, rIdx) =>
                                                rIdx === ri
                                                  ? {
                                                      ...r,
                                                      cells: r.cells.map((c, cIdx) =>
                                                        cIdx === ci
                                                          ? applyGapResearchResultToGrounded(
                                                              c,
                                                              result,
                                                              slide.sourceTopicIds[0],
                                                              isZh,
                                                            )
                                                          : c,
                                                      ),
                                                    }
                                                  : r,
                                              ),
                                            }
                                          : b,
                                      ),
                                  })
                              : undefined
                          }
                        />
                        {editable && ci === row.cells.length - 1 && block.rows.length > 1 && (
                          <button
                            type="button"
                            className="lm-pitch-hover-ctrl"
                            aria-label={isZh ? "删除行" : "Delete row"}
                            onClick={(e) => {
                              e.stopPropagation();
                              updateBlock(block.id, (b) =>
                                b.kind === "table" && b.rows.length > 1
                                  ? { ...b, rows: b.rows.filter((_, rIdx) => rIdx !== ri) }
                                  : b,
                              );
                            }}
                            style={{ ...blockControlBtnStyle, float: "right", padding: "0 6px", fontSize: 12 }}
                          >
                            ×
                          </button>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {editable && block.rows.length < 8 && (
              <div
                className="lm-pitch-stage-add"
                style={{
                  position: "absolute",
                  right: 12,
                  bottom: 10,
                }}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    updateBlock(block.id, (b) =>
                      b.kind === "table" && b.rows.length < 8
                        ? {
                            ...b,
                            rows: [
                              ...b.rows,
                              {
                                cells: b.columns.map((_, colIdx) => ({
                                  text: colIdx === 0 ? (isZh ? `新行 ${b.rows.length + 1}` : `Row ${b.rows.length + 1}`) : "—",
                                  epistemic: "synthesis" as const,
                                  sourceRefs: [],
                                })),
                              },
                            ],
                          }
                        : b,
                    );
                  }}
                  style={blockControlBtnStyle}
                >
                  + {pm.addRow}
                </button>
              </div>
            )}
          </div>
        );
      }

      case "timeline": {
        const rects = itemRects ?? [];
        const lineY = rect.y + 24;
        return (
          <React.Fragment key={block.id}>
            {/* Horizontal vector connector track */}
            {rects.length > 1 && (
              <div
                style={{
                  position: "absolute",
                  left: rects[0].x + rects[0].w / 2,
                  top: lineY,
                  width: rects[rects.length - 1].x + rects[rects.length - 1].w / 2 - (rects[0].x + rects[0].w / 2),
                  height: 4,
                  backgroundColor: hex8ToCss(theme.borderStrong),
                  borderRadius: 999,
                }}
              />
            )}
            {block.items.map((item, idx) => {
              const rawTimeline = rawBlockById.get(block.id);
              const rawTimelineItem = rawTimeline?.kind === "timeline" ? rawTimeline.items[idx] : undefined;
              const r = rects[idx] ?? rect;
              const nodeColor = hex8ToCss(theme.seriesColors[idx % theme.seriesColors.length]);
              const statusMeta = item.status ? getTaskStatusStyle(item.status, theme, locale) : null;
              return (
                <React.Fragment key={`${block.id}-${idx}`}>
                  {/* Milestone Circle */}
                  <div
                    style={{
                      position: "absolute",
                      left: r.x + r.w / 2 - 22,
                      top: lineY - 20,
                      width: 44,
                      height: 44,
                      borderRadius: 999,
                      backgroundColor: nodeColor,
                      color: hex8ToCss(theme.textOnAccent),
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: pt(12),
                      fontWeight: 800,
                      fontFamily: theme.fontMono,
                      boxShadow: cardShadow,
                    }}
                  >
                    <InlineEditable
                      value={item.step}
                      rawValue={rawTimelineItem?.step}
                      maxLength={16}
                      editable={editable}
                      ariaLabel={isZh ? "编辑阶段编号" : "Edit step"}
                      onCommit={(next) =>
                        updateBlock(block.id, (b) =>
                          b.kind === "timeline"
                            ? {
                                ...b,
                                items: b.items.map((it, i) => (i === idx ? { ...it, step: next } : it)),
                              }
                            : b,
                        )
                      }
                    />
                  </div>
                  {/* Milestone Card */}
                  <div
                    className="lm-pitch-card group"
                    style={{
                      position: "absolute",
                      left: r.x,
                      top: r.y,
                      width: r.w,
                      height: r.h,
                      backgroundColor: hex8ToCss(theme.bgSurface),
                      border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
                      borderTop: `4px solid ${nodeColor}`,
                      borderRadius: theme.radiusCard,
                      padding: "20px 20px",
                      boxShadow: cardShadow,
                      display: "flex",
                      flexDirection: "column",
                      gap: 10,
                      overflow: "hidden",
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(item.timeframe || editable) && (
                        <span
                          className={!item.timeframe ? "lm-pitch-hover-ctrl" : undefined}
                          style={{
                            fontSize: pt(11),
                            fontFamily: theme.fontMono,
                            fontWeight: 700,
                            color: nodeColor,
                            backgroundColor: hex8ToCss(theme.bgAccentTint),
                            padding: "2px 8px",
                            borderRadius: 999,
                          }}
                        >
                          <InlineEditable
                            value={item.timeframe ?? ""}
                            rawValue={rawTimelineItem?.timeframe}
                            placeholder={isZh ? "时间节点" : "Timeframe"}
                            maxLength={48}
                            editable={editable}
                            ariaLabel={isZh ? "编辑时间节点" : "Edit timeframe"}
                            onCommit={(next) =>
                              updateBlock(block.id, (b) =>
                                b.kind === "timeline"
                                  ? {
                                      ...b,
                                      items: b.items.map((it, i) => (i === idx ? { ...it, timeframe: next } : it)),
                                    }
                                  : b,
                              )
                            }
                          />
                        </span>
                      )}
                      {statusMeta && (
                        <span
                          style={{
                            fontSize: pt(11),
                            fontWeight: 700,
                            color: statusMeta.color,
                            backgroundColor: statusMeta.bg,
                            padding: "2px 8px",
                            borderRadius: 999,
                          }}
                        >
                          {statusMeta.label}
                        </span>
                      )}
                      {editable && block.items.length > 1 && (
                        <button
                          type="button"
                          className="lm-pitch-hover-ctrl"
                          aria-label={isZh ? "删除里程碑" : "Delete milestone"}
                          onClick={(e) => {
                            e.stopPropagation();
                            updateBlock(block.id, (b) =>
                              b.kind === "timeline" && b.items.length > 1
                                ? { ...b, items: b.items.filter((_, i) => i !== idx) }
                                : b,
                            );
                          }}
                          style={{ ...blockControlBtnStyle, marginLeft: "auto", padding: "0 6px", fontSize: 12 }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: pt(typo.cardTitlePt),
                        fontWeight: 700,
                        lineHeight: 1.3,
                        color: hex8ToCss(theme.textPrimary),
                      }}
                    >
                      <InlineEditable
                        value={item.title}
                        rawValue={rawTimelineItem?.title}
                        maxLength={120}
                        editable={editable}
                        ariaLabel={isZh ? "编辑里程碑标题" : "Edit milestone title"}
                        onCommit={(next) =>
                          updateBlock(block.id, (b) =>
                            b.kind === "timeline"
                              ? {
                                  ...b,
                                  items: b.items.map((it, i) => (i === idx ? { ...it, title: next } : it)),
                                }
                              : b,
                          )
                        }
                      />
                    </div>
                    <div
                      style={{
                        fontSize: pt(typo.bodyPt),
                        lineHeight: 1.46,
                        color: hex8ToCss(theme.textSecondary),
                        flex: 1,
                      }}
                    >
                      <InlineEditable
                        value={item.detail.text}
                        rawValue={rawTimelineItem?.detail.text}
                        maxLength={600}
                        editable={editable}
                        multiline
                        ariaLabel={isZh ? "编辑里程碑详情" : "Edit milestone detail"}
                        onCommit={(next) =>
                          updateBlock(block.id, (b) =>
                            b.kind === "timeline"
                              ? {
                                  ...b,
                                  items: b.items.map((it, i) =>
                                    i === idx ? { ...it, detail: { ...it.detail, text: next } } : it,
                                  ),
                                }
                              : b,
                          )
                        }
                      />
                      <EpistemicFootprint
                        grounded={item.detail}
                        theme={theme}
                        locale={locale}
                        showBadges={showEpistemicBadges}
                        citationIndexMap={citationIndexMap}
                        mode={mode}
                        onJumpToTopic={onJumpToTopic}
                      />
                    </div>
                    {item.owner && (
                      <div style={{ fontSize: pt(12), color: hex8ToCss(theme.textMuted), fontWeight: 600 }}>
                        @{item.owner}
                      </div>
                    )}
                  </div>
                </React.Fragment>
              );
            })}
            {editable && block.items.length < 6 && (
              <button
                type="button"
                className="lm-pitch-stage-add"
                onClick={(e) => {
                  e.stopPropagation();
                  updateBlock(block.id, (b) =>
                    b.kind === "timeline" && b.items.length < 6
                      ? {
                          ...b,
                          items: [
                            ...b.items,
                            {
                              step: `0${b.items.length + 1}`,
                              timeframe: `Phase ${b.items.length + 1}`,
                              title: isZh ? `新增里程碑 ${b.items.length + 1}` : `Milestone ${b.items.length + 1}`,
                              detail: {
                                text: isZh ? "点击编辑交付详情" : "Click to edit milestone detail",
                                epistemic: "synthesis",
                                sourceRefs: [],
                              },
                            },
                          ],
                        }
                      : b,
                  );
                }}
                style={{
                  ...blockControlBtnStyle,
                  position: "absolute",
                  left: rect.x + rect.w - 132,
                  top: rect.y - 34,
                }}
              >
                + {pm.addMilestone}
              </button>
            )}
          </React.Fragment>
        );
      }

      case "subtree-diagram": {
        const diagramStructures: readonly MindmapStructure[] = ["mindmap", "logic", "org", "fishbone", "timeline"];
        return (
          <div
            key={block.id}
            style={{
              position: "absolute",
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              backgroundColor: hex8ToCss(theme.bgSurface),
              border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
              borderRadius: theme.radiusCard,
              padding: "18px 20px",
              display: "flex",
              flexDirection: "column",
              boxShadow: cardShadow,
              overflow: "hidden",
            }}
          >
            {editable && (
              <div className="lm-pitch-stage-add mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <span style={{ fontSize: 12, fontWeight: 700, color: hex8ToCss(theme.textMuted) }}>
                    {pm.depthLabel}:
                  </span>
                  {([1, 2, 3] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateBlock(block.id, (b) =>
                          b.kind === "subtree-diagram" ? { ...b, maxDepth: d } : b,
                        );
                      }}
                      style={{
                        ...blockControlBtnStyle,
                        padding: "1px 8px",
                        fontSize: 12,
                        backgroundColor:
                          block.maxDepth === d ? hex8ToCss(theme.accentPrimary) : hex8ToCss(theme.bgSurfaceAlt),
                        color:
                          block.maxDepth === d ? hex8ToCss(theme.textOnAccent) : hex8ToCss(theme.textPrimary),
                      }}
                    >
                      L{d}
                    </button>
                  ))}
                </div>
                <select
                  aria-label={isZh ? "切换子树结构" : "Switch subtree structure"}
                  value={block.structureOverride ?? ""}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const val = e.target.value as MindmapStructure | "";
                    updateBlock(block.id, (b) =>
                      b.kind === "subtree-diagram"
                        ? { ...b, structureOverride: val || undefined }
                        : b,
                    );
                  }}
                  style={{
                    ...blockControlBtnStyle,
                    padding: "2px 8px",
                    fontSize: 12,
                  }}
                >
                  <option value="">{pm.autoStructure}</option>
                  {diagramStructures.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="min-h-0 flex-1">
              <SubtreeDiagramView
                doc={doc}
                sheetId={sheetId}
                rootTopicId={block.rootTopicId}
                maxDepth={block.maxDepth}
                structureOverride={block.structureOverride}
                highlightTopicIds={block.highlightTopicIds}
                theme={theme}
                alt={block.caption?.text}
              />
            </div>
            {block.caption && (
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 8,
                  borderTop: `1px solid ${hex8ToCss(theme.borderHairline)}`,
                  fontSize: pt(typo.captionPt),
                  color: hex8ToCss(theme.textMuted),
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <span>{block.caption.text}</span>
                {mode === "studio" && onJumpToTopic && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToTopic(block.rootTopicId);
                    }}
                    style={{
                      color: hex8ToCss(theme.accentPrimary),
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {pm.focusSubtree}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      }

      case "quote": {
        const rawQuoteBlock = rawBlockById.get(block.id);
        const rawQuote = rawQuoteBlock?.kind === "quote" ? rawQuoteBlock : undefined;
        return (
          <div
            key={block.id}
            style={{
              position: "absolute",
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              backgroundColor: hex8ToCss(theme.bgSurface),
              border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
              borderLeft: `7px solid ${hex8ToCss(theme.accentPrimary)}`,
              borderRadius: theme.radiusCard,
              padding: "32px 40px",
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 18,
              boxShadow: cardShadow,
              overflow: "hidden",
            }}
          >
            <div
              aria-hidden="true"
              style={{
                fontFamily: theme.fontDisplay,
                fontSize: 72,
                lineHeight: 0.65,
                color: hex8ToCss(theme.accentPrimary),
                opacity: 0.35,
              }}
            >
              “
            </div>
            <div
              style={{
                fontSize: pt(24),
                fontFamily: theme.fontDisplay,
                fontStyle: "italic",
                lineHeight: 1.42,
                color: hex8ToCss(theme.textPrimary),
              }}
            >
              “
              <InlineEditable
                value={block.verbatim}
                rawValue={rawQuote?.verbatim}
                maxLength={600}
                editable={editable}
                multiline
                ariaLabel={isZh ? "编辑引文内容" : "Edit verbatim quote"}
                onCommit={(next) =>
                  updateBlock(block.id, (b) => (b.kind === "quote" ? { ...b, verbatim: next } : b))
                }
              />
              ”
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span style={{ fontSize: pt(15), fontWeight: 700, color: hex8ToCss(theme.accentPrimary) }}>
                —{" "}
                <InlineEditable
                  value={block.attribution}
                  rawValue={rawQuote?.attribution}
                  maxLength={160}
                  editable={editable}
                  ariaLabel={isZh ? "编辑引文出处" : "Edit quote attribution"}
                  onCommit={(next) =>
                    updateBlock(block.id, (b) => (b.kind === "quote" ? { ...b, attribution: next } : b))
                  }
                />
              </span>
              {block.locator && (
                <span
                  style={{
                    fontSize: pt(12),
                    fontFamily: theme.fontMono,
                    fontWeight: 700,
                    color: hex8ToCss(theme.accentPrimary),
                    backgroundColor: hex8ToCss(theme.bgAccentTint),
                    padding: "2px 10px",
                    borderRadius: 999,
                  }}
                >
                  {block.locator}
                </span>
              )}
            </div>
            {block.implication && s.archetype !== "evidence-quote" && (
              <div
                style={{
                  marginTop: 6,
                  paddingTop: 14,
                  borderTop: `1px solid ${hex8ToCss(theme.borderHairline)}`,
                  fontSize: pt(typo.bodyPt),
                  color: hex8ToCss(theme.textSecondary),
                }}
              >
                {block.implication.text}
                <EpistemicFootprint
                  grounded={block.implication}
                  theme={theme}
                  locale={locale}
                  showBadges={showEpistemicBadges}
                  citationIndexMap={citationIndexMap}
                  mode={mode}
                  onJumpToTopic={onJumpToTopic}
                />
              </div>
            )}
          </div>
        );
      }

      case "visual-media": {
        const imgSrc =
          block.mediaKind === "image"
            ? getAssetImageSrc(doc, block.resourceId, block.imageUrl)
            : undefined;
        const isHeroVisual = isHero && block.mediaKind === "image";
        const imageFit = block.imageFit ?? (isHeroVisual ? "cover" : "contain");
        const sourceDomain = getSourceDomainLabel(block.imageSourceUrl ?? block.imageUrl);

        if (block.mediaKind === "image") {
          return (
            <div
              key={block.id}
              className="lm-pitch-card group"
              style={{
                position: "absolute",
                left: rect.x,
                top: rect.y,
                width: rect.w,
                height: rect.h,
                backgroundColor: isHeroVisual ? "rgba(255,255,255,0.06)" : hex8ToCss(theme.bgSurface),
                border: isHeroVisual
                  ? `1.5px solid rgba(255,255,255,0.20)`
                  : `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
                borderRadius: Math.max(12, theme.radiusCard + 2),
                padding: isHeroVisual ? 10 : imageFit === "cover" ? 0 : 16,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                boxShadow: isHeroVisual
                  ? `0 28px 64px rgba(0,0,0,0.48), 0 0 0 1px ${hex8ToCss(theme.heroAccent)}33`
                  : cardShadow,
                overflow: "hidden",
                zIndex: 1,
              }}
            >
              <div
                style={{
                  position: "relative",
                  width: "100%",
                  flex: 1,
                  minHeight: 0,
                  borderRadius: isHeroVisual ? Math.max(8, theme.radiusCard - 2) : imageFit === "cover" ? 0 : 10,
                  overflow: "hidden",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: isHeroVisual ? "rgba(0,0,0,0.35)" : hex8ToCss(theme.bgSurfaceAlt),
                }}
              >
                {imgSrc ? (
                  <>
                    {/* Soft blurred gallery matte behind contained artwork so mismatched ratios never show harsh bars */}
                    {imageFit === "contain" && (
                      <img
                        src={imgSrc}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        style={{
                          position: "absolute",
                          inset: -16,
                          width: "calc(100% + 32px)",
                          height: "calc(100% + 32px)",
                          objectFit: "cover",
                          filter: "blur(24px) saturate(1.15)",
                          opacity: theme.isDark || isHeroVisual ? 0.32 : 0.22,
                          pointerEvents: "none",
                        }}
                      />
                    )}
                    <img
                      src={imgSrc}
                      alt={block.caption?.text ?? ""}
                      draggable={false}
                      style={{
                        position: "relative",
                        zIndex: 1,
                        width: imageFit === "cover" ? "100%" : "auto",
                        height: imageFit === "cover" ? "100%" : "auto",
                        maxWidth: "100%",
                        maxHeight: "100%",
                        objectFit: imageFit,
                        borderRadius: imageFit === "contain" ? 8 : 0,
                        boxShadow: imageFit === "contain" ? "0 12px 32px rgba(0,0,0,0.22)" : undefined,
                      }}
                    />
                  </>
                ) : (
                  <div style={{ fontSize: pt(15), color: hex8ToCss(isHeroVisual ? theme.textMutedOnHero : theme.textMuted) }}>
                    {block.caption?.text || pm.visualMediaPlaceholder}
                  </div>
                )}

                {/* Subtle Studio hover controls: Toggle Fit + Replace Image */}
                {editable && (
                  <div
                    className="lm-pitch-hover-ctrl"
                    style={{
                      position: "absolute",
                      top: 12,
                      right: 12,
                      zIndex: 3,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateBlock(block.id, (b) =>
                          b.kind === "visual-media"
                            ? { ...b, imageFit: (b.imageFit ?? (isHeroVisual ? "cover" : "contain")) === "cover" ? "contain" : "cover" }
                            : b,
                        );
                      }}
                      style={{ ...blockControlBtnStyle, fontSize: 12, padding: "3px 10px" }}
                    >
                      {imageFit === "cover" ? pm.imageFitContain : pm.imageFitCover}
                    </button>
                    {onOpenImagePicker && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenImagePicker({
                            blockId: block.id,
                            currentResourceId: block.resourceId,
                            currentImageUrl: block.imageUrl,
                            applySelection: (sel) => {
                              if (!sel) {
                                // Remove visual-media block cleanly on hero-cover
                                if (isHeroVisual && onPatchSlide) {
                                  onPatchSlide({
                                    variant: "editorial-left",
                                    blocks: slide.blocks.filter((b) => b.id !== block.id),
                                    userEdited: true,
                                  });
                                }
                                return;
                              }
                              updateBlock(
                                block.id,
                                (b) => {
                                  if (b.kind !== "visual-media") return b;
                                  const { resourceId: _r, imageUrl: _u, imageSourceUrl: _s, ...rest } = b;
                                  return {
                                    ...rest,
                                    ...(sel.imageResourceId ? { resourceId: sel.imageResourceId } : {}),
                                    ...(sel.imageUrl ? { imageUrl: sel.imageUrl } : {}),
                                    ...(sel.imageSourceUrl ? { imageSourceUrl: sel.imageSourceUrl } : {}),
                                  };
                                },
                                sel.asset ? { asset: sel.asset } : undefined,
                              );
                            },
                          });
                        }}
                        style={{ ...blockControlBtnStyle, fontSize: 12, padding: "3px 10px" }}
                      >
                        {pm.replaceImageBtn}
                      </button>
                    )}
                  </div>
                )}

                {/* Gallery caption & domain overlay for Hero Cover or Full-bleed image */}
                {(block.caption || sourceDomain) && (isHeroVisual || imageFit === "cover") && (
                  <div
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: 0,
                      zIndex: 2,
                      padding: "22px 18px 12px",
                      background: "linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.68) 100%)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      color: "#FFFFFF",
                      fontSize: pt(Math.max(10.5, typo.captionPt - 0.5)),
                    }}
                  >
                    <span className="min-w-0 truncate" style={{ fontWeight: 600 }}>
                      {block.caption?.text ?? ""}
                    </span>
                    {sourceDomain && (
                      <span
                        style={{
                          flexShrink: 0,
                          fontFamily: theme.fontMono,
                          fontSize: pt(9.5),
                          opacity: 0.85,
                          backgroundColor: "rgba(255,255,255,0.16)",
                          padding: "1px 8px",
                          borderRadius: 999,
                        }}
                      >
                        {sourceDomain}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {!isHeroVisual && imageFit === "contain" && (block.caption || sourceDomain) && (
                <div
                  style={{
                    width: "100%",
                    marginTop: 10,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    fontSize: pt(typo.captionPt),
                    color: hex8ToCss(theme.textMuted),
                  }}
                >
                  <span className="min-w-0 truncate">
                    {block.caption?.text ?? ""}
                    {block.sampleNote ? ` · ${block.sampleNote}` : ""}
                  </span>
                  {sourceDomain && (
                    <span style={{ flexShrink: 0, fontFamily: theme.fontMono, opacity: 0.8 }}>
                      {sourceDomain}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        }

        return (
          <div
            key={block.id}
            style={{
              position: "absolute",
              left: rect.x,
              top: rect.y,
              width: rect.w,
              height: rect.h,
              backgroundColor: hex8ToCss(theme.bgSurface),
              border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
              borderRadius: theme.radiusCard,
              padding: "20px 24px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: cardShadow,
              overflow: "hidden",
            }}
          >
            <div className="flex min-h-0 w-full flex-1 items-center justify-center">
              {block.mediaKind === "equation" && block.latex ? (
                <div style={{ transform: "scale(1.8)" }}>
                  <EquationView latex={block.latex} />
                </div>
              ) : block.mediaKind === "chart" && block.chartType && block.categories && block.series ? (
                <PitchChart
                  chartType={block.chartType}
                  categories={block.categories}
                  series={block.series}
                  unit={block.unit}
                  sampleNote={block.sampleNote}
                  theme={theme}
                />
              ) : (
                <div style={{ fontSize: pt(15), color: hex8ToCss(theme.textMuted) }}>
                  {block.caption?.text || pm.visualMediaPlaceholder}
                </div>
              )}
            </div>
            {block.caption && (
              <div style={{ marginTop: 10, fontSize: pt(typo.captionPt), color: hex8ToCss(theme.textMuted) }}>
                {block.caption.text}
                {block.sampleNote && block.mediaKind !== "chart" ? ` · ${block.sampleNote}` : ""}
              </div>
            )}
          </div>
        );
      }

      case "quadrant": {
        const defaultCellRects = (() => {
          const yAxisGutter = 58;
          const xAxisGutter = 44;
          const gap = 16;
          const plotX = rect.x + yAxisGutter;
          const plotY = rect.y;
          const plotW = Math.max(200, rect.w - yAxisGutter);
          const plotH = Math.max(160, rect.h - xAxisGutter);
          const cellW = (plotW - gap) / 2;
          const cellH = (plotH - gap) / 2;
          return [
            { x: plotX + cellW + gap, y: plotY, w: cellW, h: cellH }, // q1 top-right
            { x: plotX, y: plotY, w: cellW, h: cellH }, // q2 top-left
            { x: plotX, y: plotY + cellH + gap, w: cellW, h: cellH }, // q3 bottom-left
            { x: plotX + cellW + gap, y: plotY + cellH + gap, w: cellW, h: cellH }, // q4 bottom-right
          ];
        })();
        const cells = itemRects && itemRects.length === 4 ? itemRects : defaultCellRects;
        const quadrantOrder = ["q1", "q2", "q3", "q4"] as const;
        const defaultQuadLabels: [string, string, string, string] = pm.quadrantDefaultLabels;
        const quadLabels = block.quadrantLabels ?? defaultQuadLabels;
        const rawQuadrantBlock = rawBlockById.get(block.id);
        const rawQuadrant = rawQuadrantBlock?.kind === "quadrant" ? rawQuadrantBlock : undefined;
        const rawItems = rawQuadrant?.items;
        const yAxisX = rect.x;
        const plotTop = cells[1].y;
        const plotBottom = cells[2].y + cells[2].h;
        const plotLeft = cells[1].x;
        const plotRight = cells[0].x + cells[0].w;

        return (
          <React.Fragment key={block.id}>
            {/* Y-axis vertical rail (high at top, low at bottom) */}
            <div
              style={{
                position: "absolute",
                left: yAxisX,
                top: plotTop,
                width: Math.max(44, plotLeft - yAxisX - 8),
                height: plotBottom - plotTop,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                alignItems: "center",
                fontSize: pt(typo.captionPt),
                fontFamily: theme.fontMono,
                fontWeight: 700,
                color: hex8ToCss(theme.textMuted),
              }}
            >
              <span style={{ writingMode: "vertical-rl", transform: "rotate(180deg)", textAlign: "center" }}>
                ↑{" "}
                <InlineEditable
                  value={block.yAxis[1]}
                  rawValue={rawQuadrant?.yAxis[1]}
                  maxLength={64}
                  editable={editable}
                  ariaLabel={isZh ? "编辑纵轴高值标签" : "Edit Y-axis high label"}
                  onCommit={(next) =>
                    updateBlock(block.id, (b) =>
                      b.kind === "quadrant" ? { ...b, yAxis: [b.yAxis[0], next] } : b,
                    )
                  }
                />
              </span>
              <span style={{ writingMode: "vertical-rl", transform: "rotate(180deg)", textAlign: "center", opacity: 0.72 }}>
                ↓{" "}
                <InlineEditable
                  value={block.yAxis[0]}
                  rawValue={rawQuadrant?.yAxis[0]}
                  maxLength={64}
                  editable={editable}
                  ariaLabel={isZh ? "编辑纵轴低值标签" : "Edit Y-axis low label"}
                  onCommit={(next) =>
                    updateBlock(block.id, (b) =>
                      b.kind === "quadrant" ? { ...b, yAxis: [next, b.yAxis[1]] } : b,
                    )
                  }
                />
              </span>
            </div>

            {/* X-axis bottom rail (low at left, high at right) */}
            <div
              style={{
                position: "absolute",
                left: plotLeft,
                top: plotBottom + 10,
                width: plotRight - plotLeft,
                height: Math.max(28, rect.y + rect.h - plotBottom - 10),
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                fontSize: pt(typo.captionPt),
                fontFamily: theme.fontMono,
                fontWeight: 700,
                color: hex8ToCss(theme.textMuted),
              }}
            >
              <span style={{ opacity: 0.72 }}>
                ←{" "}
                <InlineEditable
                  value={block.xAxis[0]}
                  rawValue={rawQuadrant?.xAxis[0]}
                  maxLength={64}
                  editable={editable}
                  ariaLabel={isZh ? "编辑横轴低值标签" : "Edit X-axis low label"}
                  onCommit={(next) =>
                    updateBlock(block.id, (b) =>
                      b.kind === "quadrant" ? { ...b, xAxis: [next, b.xAxis[1]] } : b,
                    )
                  }
                />
              </span>
              <span>
                <InlineEditable
                  value={block.xAxis[1]}
                  rawValue={rawQuadrant?.xAxis[1]}
                  maxLength={64}
                  editable={editable}
                  ariaLabel={isZh ? "编辑横轴高值标签" : "Edit X-axis high label"}
                  onCommit={(next) =>
                    updateBlock(block.id, (b) =>
                      b.kind === "quadrant" ? { ...b, xAxis: [b.xAxis[0], next] } : b,
                    )
                  }
                />{" "}
                →
              </span>
            </div>

            {/* 4 Quadrant Cells: q1=top-right, q2=top-left, q3=bottom-left, q4=bottom-right */}
            {quadrantOrder.map((pos, qIdx) => {
              const r = cells[qIdx];
              const qColor = hex8ToCss(theme.seriesColors[qIdx % theme.seriesColors.length]);
              const qItems = block.items.filter((it) => it.quadrant === pos);
              const isPrimaryQ = pos === "q1";
              return (
                <div
                  key={`${block.id}-${pos}`}
                  className="lm-pitch-card group"
                  data-quadrant-cell={pos}
                  style={{
                    position: "absolute",
                    left: r.x,
                    top: r.y,
                    width: r.w,
                    height: r.h,
                    backgroundColor: isPrimaryQ ? hex8ToCss(theme.bgAccentTint) : hex8ToCss(theme.bgSurface),
                    border: `1.5px solid ${isPrimaryQ ? qColor : hex8ToCss(theme.borderHairline)}`,
                    borderTop: `4px solid ${qColor}`,
                    borderRadius: theme.radiusCard,
                    padding: "14px 18px",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    overflow: "hidden",
                    boxShadow: cardShadow,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      style={{
                        fontSize: pt(typo.captionPt),
                        fontFamily: theme.fontMono,
                        fontWeight: 800,
                        letterSpacing: "0.06em",
                        textTransform: "uppercase",
                        color: qColor,
                      }}
                    >
                      {quadLabels[qIdx]}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span
                        style={{
                          fontSize: pt(11),
                          fontFamily: theme.fontMono,
                          color: hex8ToCss(theme.textMuted),
                        }}
                      >
                        {pos.toUpperCase()}
                      </span>
                      {editable && block.items.length < 12 && (
                        <button
                          type="button"
                          className="lm-pitch-hover-ctrl"
                          aria-label={isZh ? `新增 ${pos.toUpperCase()} 象限项` : `Add item to ${pos.toUpperCase()}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            updateBlock(block.id, (b) =>
                              b.kind === "quadrant" && b.items.length < 12
                                ? {
                                    ...b,
                                    items: [
                                      ...b.items,
                                      {
                                        id: generateId("qi"),
                                        label: isZh ? "新增定位项" : "New Item",
                                        quadrant: pos,
                                        rationale: {
                                          text: isZh ? "点击补充判断依据" : "Click to edit rationale",
                                          epistemic: "synthesis",
                                          sourceRefs: [],
                                        },
                                      },
                                    ],
                                  }
                                : b,
                            );
                          }}
                          style={{ ...blockControlBtnStyle, padding: "0 6px", fontSize: 12 }}
                        >
                          +
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
                    {qItems.map((item) => {
                      const rawItem = rawItems?.find((it) => it.id === item.id);
                      return (
                        <div
                          key={item.id}
                          style={{
                            borderRadius: Math.max(6, Math.round(theme.radiusCard * 0.65)),
                            backgroundColor: hex8ToCss(theme.bgSurfaceAlt),
                            border: `1px solid ${hex8ToCss(theme.borderHairline)}`,
                            padding: "8px 12px",
                          }}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              style={{
                                fontSize: pt(Math.max(15, typo.bodyPt)),
                                fontWeight: 700,
                                color: hex8ToCss(theme.textPrimary),
                              }}
                            >
                              <InlineEditable
                                value={item.label}
                                rawValue={rawItem?.label}
                                maxLength={120}
                                editable={editable}
                                ariaLabel={isZh ? "编辑象限项标题" : "Edit quadrant item label"}
                                onCommit={(next) =>
                                  updateBlock(block.id, (b) =>
                                    b.kind === "quadrant"
                                      ? {
                                          ...b,
                                          items: b.items.map((it) => (it.id === item.id ? { ...it, label: next } : it)),
                                        }
                                      : b,
                                  )
                                }
                              />
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {editable ? (
                                <div className="lm-pitch-hover-ctrl flex items-center gap-1">
                                  <select
                                    aria-label={isZh ? "切换象限" : "Switch quadrant"}
                                    value={item.quadrant}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => {
                                      const nextPos = e.target.value as QuadrantPosition;
                                      updateBlock(block.id, (b) =>
                                        b.kind === "quadrant"
                                          ? {
                                              ...b,
                                              items: b.items.map((it) =>
                                                it.id === item.id ? { ...it, quadrant: nextPos } : it,
                                              ),
                                            }
                                          : b,
                                      );
                                    }}
                                    style={{
                                      fontSize: 11,
                                      fontFamily: theme.fontMono,
                                      fontWeight: 700,
                                      color: qColor,
                                      backgroundColor: hex8ToCss(theme.bgSurface),
                                      border: `1px solid ${hex8ToCss(theme.borderStrong)}`,
                                      borderRadius: 6,
                                      padding: "0 4px",
                                    }}
                                  >
                                    {quadrantOrder.map((qp) => (
                                      <option key={qp} value={qp}>
                                        {qp.toUpperCase()}
                                      </option>
                                    ))}
                                  </select>
                                  {block.items.length > 2 && (
                                    <button
                                      type="button"
                                      aria-label={isZh ? "删除象限项" : "Delete quadrant item"}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        updateBlock(block.id, (b) =>
                                          b.kind === "quadrant" && b.items.length > 2
                                            ? { ...b, items: b.items.filter((it) => it.id !== item.id) }
                                            : b,
                                        );
                                      }}
                                      style={{ ...blockControlBtnStyle, padding: "0 5px", fontSize: 11 }}
                                    >
                                      ×
                                    </button>
                                  )}
                                </div>
                              ) : item.badge ? (
                                <span
                                  style={{
                                    fontSize: pt(11),
                                    fontFamily: theme.fontMono,
                                    fontWeight: 700,
                                    color: qColor,
                                    backgroundColor: hex8ToCss(theme.bgAccentTint),
                                    padding: "1px 8px",
                                    borderRadius: 999,
                                  }}
                                >
                                  {item.badge}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          {item.rationale.text && (
                            <div
                              style={{
                                marginTop: 3,
                                fontSize: pt(Math.max(13, typo.bodyPt - 2)),
                                lineHeight: 1.35,
                                color: hex8ToCss(theme.textSecondary),
                              }}
                            >
                              <InlineEditable
                                value={item.rationale.text}
                                rawValue={rawItem?.rationale.text}
                                maxLength={600}
                                editable={editable}
                                multiline
                                ariaLabel={isZh ? "编辑象限项说明" : "Edit quadrant rationale"}
                                onCommit={(next) =>
                                  updateBlock(block.id, (b) =>
                                    b.kind === "quadrant"
                                      ? {
                                          ...b,
                                          items: b.items.map((it) =>
                                            it.id === item.id
                                              ? { ...it, rationale: { ...it.rationale, text: next } }
                                              : it,
                                          ),
                                        }
                                      : b,
                                  )
                                }
                              />
                              <EpistemicFootprint
                                grounded={item.rationale}
                                theme={theme}
                                locale={locale}
                                showBadges={showEpistemicBadges}
                                citationIndexMap={citationIndexMap}
                                mode={mode}
                                onJumpToTopic={onJumpToTopic}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </React.Fragment>
        );
      }
    }
  };

  return (
    <div
      className="lm-pitch-stage"
      data-pitch-slide-id={s.slideId}
      data-pitch-archetype={s.archetype}
      style={{
        position: "relative",
        width: PITCH_STAGE_WIDTH_PX,
        height: PITCH_STAGE_HEIGHT_PX,
        backgroundColor: hex8ToCss(isHero || isDivider ? theme.bgHero : theme.bgCanvas),
        color: hex8ToCss(isHero || isDivider ? theme.textOnHero : theme.textPrimary),
        fontFamily: theme.fontBody,
        overflow: "hidden",
        userSelect: mode === "studio" ? "text" : "none",
      }}
    >
      {/* Top subtle accent rule */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: isHero || isDivider ? 6 : 4,
          background: `linear-gradient(90deg, ${hex8ToCss(isHero || isDivider ? theme.heroAccent : theme.accentPrimary)}, ${hex8ToCss(theme.accentSecondary)})`,
          zIndex: 2,
        }}
      />

      {/* Curated per-theme architectural backdrop */}
      {renderSlideBackdrop()}

      {/* Header Region */}
      <header
        style={{
          position: "absolute",
          left: computed.headerRect.x,
          top: computed.headerRect.y,
          width: computed.headerRect.w,
          height: computed.headerRect.h,
          display: "flex",
          flexDirection: "column",
          justifyContent: isHero || isDivider ? "center" : "flex-start",
          borderBottom:
            !isHero && !isDivider && theme.headerRuleStyle === "hairline-bottom"
              ? `1.5px solid ${hex8ToCss(theme.borderHairline)}`
              : undefined,
          borderLeft:
            !isHero && !isDivider && theme.headerRuleStyle === "left-bar"
              ? `6px solid ${hex8ToCss(theme.accentPrimary)}`
              : undefined,
          paddingLeft: !isHero && !isDivider && theme.headerRuleStyle === "left-bar" ? 20 : 0,
          paddingBottom: !isHero && !isDivider && theme.headerRuleStyle === "hairline-bottom" ? 10 : 0,
          zIndex: 1,
        }}
      >
        {s.eyebrow && (
          <div style={{ marginBottom: isHero || isDivider ? 22 : 8 }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontSize: pt(isDivider ? 16 : isHero ? 12.5 : typo.captionPt),
                fontFamily: theme.fontMono,
                fontWeight: 700,
                letterSpacing: "0.12em",
                textTransform: "uppercase",
                color: hex8ToCss(isHero || isDivider ? theme.heroAccent : theme.accentPrimary),
                backgroundColor:
                  isHero || isDivider
                    ? "rgba(255,255,255,0.08)"
                    : theme.headerRuleStyle === "eyebrow-pill"
                      ? hex8ToCss(theme.bgAccentTint)
                      : "transparent",
                border:
                  isHero || isDivider
                    ? `1px solid ${hex8ToCss(theme.heroAccent)}44`
                    : undefined,
                padding:
                  theme.headerRuleStyle === "eyebrow-pill" || isHero || isDivider
                    ? "5px 15px"
                    : 0,
                borderRadius: 999,
              }}
            >
              {(isHero || isDivider) && (
                <span
                  aria-hidden="true"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 999,
                    backgroundColor: hex8ToCss(theme.heroAccent),
                  }}
                />
              )}
              {s.eyebrow}
            </span>
          </div>
        )}

        <h1
          style={{
            margin: 0,
            fontFamily: theme.fontDisplay,
            fontSize: pt(isHero ? 54 : isDivider ? 48 : typo.headlinePt),
            fontWeight: 800,
            lineHeight: isHero || isDivider ? 1.1 : 1.18,
            letterSpacing: isHero || isDivider ? "-0.03em" : "-0.02em",
            color: hex8ToCss(isHero || isDivider ? theme.textOnHero : theme.textPrimary),
          }}
        >
          <InlineEditable
            value={s.headline}
            rawValue={slide.headline}
            maxLength={200}
            editable={editable}
            ariaLabel={isZh ? "编辑幻灯片主标题" : "Edit slide headline"}
            onCommit={(next) => onPatchSlide?.({ headline: next, userEdited: true })}
          />
        </h1>

        {(isHero || isDivider) && (
          <div
            aria-hidden="true"
            style={{
              width: 96,
              height: 4,
              borderRadius: 999,
              marginTop: 22,
              background: `linear-gradient(90deg, ${hex8ToCss(theme.heroAccent)}, ${hex8ToCss(theme.accentSecondary)})`,
            }}
          />
        )}

        {s.subheadline && (
          <p
            style={{
              margin: isHero || isDivider ? "20px 0 0 0" : "10px 0 0 0",
              fontSize: pt(isHero || isDivider ? 21 : typo.subheadlinePt),
              lineHeight: 1.46,
              color: hex8ToCss(isHero || isDivider ? theme.textMutedOnHero : theme.textSecondary),
              maxWidth: isHero || isDivider ? 1040 : undefined,
            }}
          >
            <InlineEditable
              value={s.subheadline}
              rawValue={slide.subheadline}
              maxLength={280}
              editable={editable}
              ariaLabel={isZh ? "编辑副标题" : "Edit slide subtitle"}
              onCommit={(next) => onPatchSlide?.({ subheadline: next, userEdited: true })}
            />
          </p>
        )}
      </header>

      {/* Content Blocks */}
      {s.blocks.map((block) => {
        const info = computed.blockRects.find((br) => br.blockId === block.id);
        if (!info) return null;
        return renderBlock(block, info);
      })}

      {/* Footer Takeaway & Slide Number */}
      <footer
        style={{
          position: "absolute",
          left: computed.footerRect.x,
          top: computed.footerRect.y,
          width: computed.footerRect.w,
          height: computed.footerRect.h,
          borderTop: `1px solid ${
            isHero || isDivider ? "rgba(255,255,255,0.16)" : hex8ToCss(theme.borderHairline)
          }`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
          fontSize: pt(typo.captionPt),
          color: hex8ToCss(isHero || isDivider ? theme.textMutedOnHero : theme.textMuted),
          zIndex: 1,
        }}
      >
        <div className="min-w-0 truncate" style={{ width: computed.footerTextRect.w, flexShrink: 1 }}>
          {s.footerTakeaway ? (
            <span
              style={{
                color: hex8ToCss(isHero || isDivider ? theme.textOnHero : theme.textSecondary),
                fontWeight: 600,
              }}
            >
              <InlineEditable
                value={s.footerTakeaway.text}
                rawValue={slide.footerTakeaway?.text}
                maxLength={600}
                editable={editable}
                ariaLabel={isZh ? "编辑页脚结论" : "Edit footer takeaway"}
                onCommit={(next) =>
                  onPatchSlide?.({
                    footerTakeaway: { ...(slide.footerTakeaway ?? s.footerTakeaway!), text: next },
                    userEdited: true,
                  })
                }
              />
              <EpistemicFootprint
                grounded={s.footerTakeaway}
                theme={theme}
                locale={locale}
                showBadges={showEpistemicBadges}
                citationIndexMap={citationIndexMap}
                mode={mode}
                onJumpToTopic={onJumpToTopic}
              />
            </span>
          ) : (
            <span>{doc.sheets.find((sh) => sh.id === (sheetId ?? doc.activeSheetId))?.title ?? ""}</span>
          )}
        </div>
        {computed.footerWarningRect && (
          <span
            data-pitch-verification-warning="true"
            role="note"
            title={computed.grounding.warnings.map((warning) => warning.message).join("\n")}
            aria-label={`${isZh ? "需核实" : "Needs verification"}: ${computed.grounding.warnings.map((warning) => warning.message).join("; ")}`}
            style={{
              width: computed.footerWarningRect.w,
              height: computed.footerWarningRect.h,
              flexShrink: 0,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              borderRadius: 6,
              border: "1px solid #D97706",
              color: "#78350F",
              backgroundColor: "#FEF3C7",
              fontSize: pt(11),
              fontWeight: 700,
              whiteSpace: "nowrap",
            }}
          >
            <span aria-hidden="true">!</span>
            {isZh ? "需核实" : "Needs verification"}
          </span>
        )}
        <div
          style={{
            fontFamily: theme.fontMono,
            fontWeight: 700,
            width: computed.footerCounterRect.w,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 10,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 56,
              height: 3,
              borderRadius: 999,
              backgroundColor:
                isHero || isDivider ? "rgba(255,255,255,0.18)" : hex8ToCss(theme.borderHairline),
              overflow: "hidden",
              display: "inline-block",
            }}
          >
            <span
              style={{
                display: "block",
                height: "100%",
                width: `${Math.round(((slideIndex + 1) / Math.max(1, totalSlides)) * 100)}%`,
                backgroundColor: hex8ToCss(isHero || isDivider ? theme.heroAccent : theme.accentPrimary),
                borderRadius: 999,
              }}
            />
          </span>
          <span>
            {String(slideIndex + 1).padStart(2, "0")} / {String(totalSlides).padStart(2, "0")}
          </span>
        </div>
      </footer>
    </div>
  );
};

/**
 * Convenience helper to compute a PresentationThemeSpec from deck config + appearance.
 */
export function resolveDeckTheme(
  themeId?: PitchSlideV2 extends never ? never : import("@loomind/core").PresentationThemeId,
  appearance?: "light" | "dark",
  brandAccent?: string,
): PresentationThemeSpec {
  return getPresentationTheme(themeId, appearance, brandAccent);
}
