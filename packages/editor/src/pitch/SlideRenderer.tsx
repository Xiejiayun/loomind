import React, { useEffect, useMemo, useRef, useState } from "react";
import { revealCount } from "./presentation-route.js";
import {
  computeSlideLayout,
  fitPitchFooterText,
  generateId,
  getPalette,
  getPresentationTheme,
  getSkeleton,
  hasCustomStructurePlugins,
  hex8ToCss,
  isChineseLocale,
  PITCH_STAGE_HEIGHT_PX,
  PITCH_STAGE_WIDTH_PX,
  reconcilePitchGroundingWarnings,
  renderSubtreeToSvg,
  type ComputedBlockRect,
  type ComputedPitchTextBox,
  type GroundedText,
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type MindmapStructure,
  type MindmapTaskStatus,
  type PitchSlideV2,
  type PitchRect,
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
import { denseSlotName, denseWarningInk, pitchCitationNumbers } from "./dense-content.js";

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
  applyToSlide: (result: PitchGapResearchResult) => boolean;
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
  } | null) => boolean;
}

export const InspectClaimContext = React.createContext<((trigger: HTMLButtonElement, claim?: GroundedText) => void) | null>(null);
export const TeachingContext = React.createContext<number | undefined>(undefined);

export interface SlideRendererProps {
  doc: MindmapDocument;
  sheetId?: string;
  slide: PitchSlideV2;
  theme: PresentationThemeSpec;
  slideIndex: number;
  /** Original deck ordinal when presentation pages exclude hidden slides. */
  sourceSlideIndex?: number;
  totalSlides: number;
  locale: Locale;
  mode: "studio" | "present" | "thumbnail";
  showEpistemicBadges?: boolean;
  readOnly?: boolean;
  /** Return false when persistence rejects an edit to keep its inline draft open. */
  onPatchSlide?: (patch: Partial<PitchSlideV2>, opts?: { asset?: InlineAsset; manualContent?: boolean }) => boolean | void;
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
  placeholder?: string;
  className?: string;
  style?: React.CSSProperties;
  /** A full-text editor may extend beyond its display excerpt without moving the slide. */
  editStyle?: React.CSSProperties;
  ariaLabel?: string;
  onCommit: (next: string) => boolean | void;
}

const InlineEditable: React.FC<InlineEditableProps> = ({
  value,
  rawValue,
  editable,
  multiline = false,
  placeholder,
  className,
  style,
  editStyle,
  ariaLabel,
  onCommit,
}) => {
  const editSource = rawValue ?? value;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editSource);
  const composingRef = useRef(false);
  const cancelledRef = useRef(false);
  const committedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const editSessionRef = useRef({ source: editSource, commit: onCommit });
  const beginEditing = () => {
    // Keep this draft bound to the callback/snapshot that opened it. A later
    // render must not silently retarget an outstanding edit to a new source.
    editSessionRef.current = { source: editSource, commit: onCommit };
    setDraft(editSource);
    setEditing(true);
  };

  useEffect(() => {
    if (!editing) {
      setDraft(editSource);
    }
  }, [editSource, editing]);

  useEffect(() => {
    if (editing) {
      cancelledRef.current = false;
      committedRef.current = false;
      composingRef.current = false;
      inputRef.current?.focus({ preventScroll: true });
      inputRef.current?.select();
    }
  }, [editing]);

  if (!editable && !editing) {
    return (
      <span className={className} style={style}>
        {value || placeholder || ""}
      </span>
    );
  }

  const commit = () => {
    if (!editable) return;
    if (composingRef.current) return;
    if (committedRef.current) return;
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    committedRef.current = true;
    const session = editSessionRef.current;
    if (draft !== session.source && session.commit(draft) === false) {
      // Rejection leaves the draft editable. Reset the guard so a corrected
      // value can be submitted again after either Enter or a failed blur.
      committedRef.current = false;
      queueMicrotask(() => inputRef.current?.focus({ preventScroll: true }));
      return;
    }
    setEditing(false);
  };

  if (editing) {
    const commonProps = {
      value: draft,
      readOnly: !editable,
      "data-pitch-inline-editor": true,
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
          committedRef.current = true;
          setDraft(editSource);
          setEditing(false);
        } else if (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          commit();
        }
      },
      className: `${className ?? ""} w-full rounded-md border border-indigo-400/70 bg-black/5 px-1.5 py-0.5 outline-none`,
      style: { ...style, color: style?.color ?? "inherit", font: "inherit", ...editStyle },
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
        beginEditing();
      }}
      onKeyDown={(e) => {
        if (isImeComposingEvent(e)) return;
        if (e.key === "Enter" || e.key === "F2") {
          e.preventDefault();
          e.stopPropagation();
          beginEditing();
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
  compact?: boolean;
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
  compact = false,
}) => {
  const inspect = React.useContext(InspectClaimContext);
  if (mode === "thumbnail") return null;

  const firstRef = grounded.sourceRefs[0];
  const footNum = firstRef ? citationIndexMap.get(firstRef.topicId) : undefined;

  if (mode === "present") {
    if (!footNum) return null;
    return (
      <sup
        style={{
          color: hex8ToCss(theme.textMuted),
          fontSize: compact ? pt(11) : 13,
          marginLeft: 4,
          fontFamily: theme.fontMono,
        }}
      >
        {inspect ? <button type="button" data-pitch-citation="" aria-haspopup="dialog" aria-label={getEditorMessages(locale).pitch.deepDive + " " + footNum}
          className="cursor-pointer underline underline-offset-2" onClick={event => inspect(event.currentTarget, grounded)}>[{footNum}]</button> : <>[{footNum}]</>}
      </sup>
    );
  }

  if (!showBadges && grounded.epistemic !== "placeholder") {
    if (!footNum) return null;
    return (
      <sup
        style={{
          color: hex8ToCss(theme.textMuted),
          fontSize: compact ? pt(11) : 13,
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
    <span className={compact ? "flex h-full min-w-0 items-center gap-1" : "ml-2 inline-flex items-center gap-1 align-middle"}>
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
          padding: compact ? "0 4px" : "1px 8px",
          fontSize: compact ? pt(11) : 13,
          fontWeight: 600,
          lineHeight: compact ? "24px" : 1.4,
          ...(compact ? { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } : {}),
          cursor: firstRef?.topicId && onJumpToTopic ? "pointer" : "default",
        }}
      >
        {meta.label}
        {footNum ? ` · ${footNum}` : ""}
      </button>
      {grounded.epistemic === "placeholder" && onResearch && (
        <button
          type="button"
          aria-label={pm.researchGapInline}
          title={pm.researchGapInline}
          onClick={(e) => {
            e.stopPropagation();
            onResearch();
          }}
          style={{
            color: hex8ToCss(theme.accentPrimary),
            backgroundColor: hex8ToCss(theme.bgAccentTint),
            border: `1px solid ${hex8ToCss(theme.accentPrimary)}`,
            borderRadius: 999,
            padding: compact ? "0 4px" : "1px 9px",
            fontSize: compact ? pt(11) : 12,
            fontWeight: 700,
            lineHeight: compact ? "24px" : 1.4,
            ...(compact ? { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } : {}),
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

const SUBTREE_SVG_CACHE = new Map<string, string>();
const MAX_SUBTREE_SVG_CACHE = 96;
const SUBTREE_INPUT_IDS = new WeakMap<object, number>();
let nextSubtreeInputId = 1;

function subtreeInputId(value: object): number {
  let id = SUBTREE_INPUT_IDS.get(value);
  if (id === undefined) {
    id = nextSubtreeInputId++;
    SUBTREE_INPUT_IDS.set(value, id);
  }
  return id;
}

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
  if (!sheet) return "";
  // Immer/Loro editor snapshots replace changed source objects. Use their weak
  // identities instead of a partial content hash: the core renderer expands
  // folded descendants, resolves summary topics, and reads styles/assets/edges.
  // Ignore deck-only changes; the bounded cache never retains source documents.
  const cacheKey = JSON.stringify([
    sheet.id, sheet.title, sheet.structure,
    subtreeInputId(sheet.rootTopic),
    subtreeInputId(sheet.floatingTopics),
    subtreeInputId(sheet.summaries),
    subtreeInputId(sheet.relationships),
    subtreeInputId(doc.assets),
    rootTopicId,
    maxDepth,
    structureOverride,
    highlightTopicIds ?? [],
    theme,
    // These public definitions can change in place without changing their IDs.
    getSkeleton("classic-cards"),
    getPalette(theme.isDark ? "obsidian-gold" : "minimal-ink"),
  ]);

  const cacheable = !hasCustomStructurePlugins();
  const hit = cacheable ? SUBTREE_SVG_CACHE.get(cacheKey) : undefined;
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

  if (cacheable) {
    if (SUBTREE_SVG_CACHE.size >= MAX_SUBTREE_SVG_CACHE) {
      const oldest = SUBTREE_SVG_CACHE.keys().next().value;
      if (oldest !== undefined) SUBTREE_SVG_CACHE.delete(oldest);
    }
    SUBTREE_SVG_CACHE.set(cacheKey, dataUrl);
  }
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

const DenseCardImage: React.FC<{ src?: string; alt: string; label: string; style: React.CSSProperties }> = ({ src, alt, label, style }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <div data-pitch-image-slot="true" style={{ ...style, overflow: "hidden", display: "grid", placeItems: "center" }}>
      {src && !failed ? <img src={src} alt={alt} draggable={false} onError={() => setFailed(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        : <span role="img" aria-label={`${label}: ${alt}`} style={{ fontSize: pt(11), padding: 8, textAlign: "center" }}>{label}</span>}
    </div>
  );
};

export const SlideRenderer: React.FC<SlideRendererProps> = ({
  doc,
  sheetId,
  slide,
  theme,
  slideIndex,
  sourceSlideIndex = slideIndex,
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
  const revealed = React.useContext(TeachingContext);
  const visible = (blockIndex: number, itemIndex = 0) => revealed === undefined || revealed > revealCount(slide, blockIndex) + itemIndex;
  const inspect = React.useContext(InspectClaimContext);
  const typo = computed.typography;
  const footerText = computed.footerTakeaway ?? fitPitchFooterText(
    doc.sheets.find(value => value.id === (sheetId ?? doc.activeSheetId))?.title ?? "", computed,
  );

  // Build deterministic citation footnote numbering for this slide's referenced topicIds
  const citationIndexMap = useMemo(() => pitchCitationNumbers(s), [s]);

  const updateBlock = (
    sourceIndex: number,
    updater: (block: SlideBlock) => SlideBlock,
    opts?: { asset?: InlineAsset; manualContent?: boolean },
  ) => {
    if (!onPatchSlide || !slide.blocks[sourceIndex]) return false;
    return onPatchSlide(
      {
        blocks: slide.blocks.map((b, index) => (index === sourceIndex ? updater(b) : b)),
        userEdited: true,
      },
      opts,
    ) !== false;
  };

  const updateManualBlock = (sourceIndex: number, updater: (block: SlideBlock) => SlideBlock) =>
    updateBlock(sourceIndex, updater, { manualContent: true });

  const applyGapResultToBlock = (
    sourceIndex: number,
    result: PitchGapResearchResult,
    updater: (block: SlideBlock) => SlideBlock,
  ) => {
    if (!onPatchSlide || !slide.blocks[sourceIndex]) return false;
    const blocks = slide.blocks.map((b, index) => (index === sourceIndex ? updater(b) : b));
    return onPatchSlide({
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
    }) !== false;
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

  const place = (r: PitchRect, parent?: PitchRect): React.CSSProperties => ({
    position: "absolute", left: r.x - (parent?.x ?? 0), top: r.y - (parent?.y ?? 0), width: r.w, height: r.h,
  });

  const denseText = (
    slot: ComputedPitchTextBox, name: string, rawValue: string, label: string,
    onCommit: (next: string) => boolean | void, options: { parent?: PitchRect; color?: string; multiline?: boolean; wrapSpaces?: boolean; claim?: GroundedText | true } = {},
  ) => {
    const editWidth = Math.max(280, Math.min(640, slot.rect.w));
    const editHeight = options.multiline ? 150 : Math.max(48, Math.ceil(pt(Math.max(15, slot.fontPt)) * 1.45 + 12));
    if (mode === "present" && inspect && options.claim) {
      const claim = options.claim === true ? undefined : options.claim;
      return <button type="button" key={name} data-pitch-slot={name} data-pitch-inspect="" aria-haspopup="dialog"
        data-pitch-excerpted={slot.excerpted || undefined} title={pm.deepDive} onClick={event => inspect(event.currentTarget, claim)}
        className="cursor-pointer overflow-hidden text-left hover:underline focus-visible:-outline-offset-2" style={{
          ...place(slot.rect, options.parent), fontSize: pt(slot.fontPt), fontWeight: slot.fontWeight,
          lineHeight: `${slot.lineHeightPx}px`, color: options.color ?? hex8ToCss(theme.textPrimary),
          whiteSpace: options.wrapSpaces ? "pre-wrap" : "pre", overflowWrap: options.wrapSpaces ? "break-word" : "normal",
        }}>{options.wrapSpaces ? slot.text : slot.lines.join("\n")}</button>;
    }
    return <div key={name} data-pitch-slot={name} data-pitch-excerpted={slot.excerpted || undefined} style={{
      ...place(slot.rect, options.parent), fontSize: pt(slot.fontPt), fontWeight: slot.fontWeight,
      lineHeight: `${slot.lineHeightPx}px`, color: options.color ?? hex8ToCss(theme.textPrimary),
    }}>
      <InlineEditable value={options.wrapSpaces ? slot.text : slot.lines.join("\n")} rawValue={rawValue} editable={editable}
        multiline={options.multiline} ariaLabel={label} onCommit={onCommit}
        style={{ display: "block", height: "100%", whiteSpace: options.wrapSpaces ? "pre-wrap" : "pre", overflowWrap: options.wrapSpaces ? "break-word" : "normal", overflow: "hidden" }}
        editStyle={{ position: "absolute", zIndex: 70, left: Math.min(0, PITCH_STAGE_WIDTH_PX - slot.rect.x - editWidth - 12),
          top: Math.min(0, PITCH_STAGE_HEIGHT_PX - slot.rect.y - editHeight - 12), width: editWidth, height: editHeight,
          overflow: "auto", resize: "none", backgroundColor: hex8ToCss(theme.bgSurface), color: hex8ToCss(theme.textPrimary),
          boxShadow: "0 12px 36px rgba(0,0,0,0.28)", lineHeight: "1.45", fontSize: pt(Math.max(15, slot.fontPt)),
        }} />
    </div>;
  };

  const denseLabel = (slot: ComputedPitchTextBox, name: string, color: string, parent?: PitchRect) =>
    <div key={name} data-pitch-slot={name} data-pitch-excerpted={slot.excerpted || undefined} style={{ ...place(slot.rect, parent),
      fontSize: pt(slot.fontPt), fontWeight: slot.fontWeight, lineHeight: `${slot.lineHeightPx}px`, color,
      whiteSpace: "pre", overflowWrap: "normal", overflow: "hidden",
    }}>{slot.lines.join("\n")}</div>;

  const denseEvidence = (grounded: GroundedText, r: PitchRect | undefined, parent: PitchRect | undefined, sourceIndex: number,
    apply: (result: PitchGapResearchResult, block: SlideBlock) => SlideBlock, name?: string) => r && <div data-pitch-evidence="true" data-pitch-slot={name} style={place(r, parent)}>
    <EpistemicFootprint grounded={grounded} theme={theme} locale={locale} compact showBadges={showEpistemicBadges}
      citationIndexMap={citationIndexMap} mode={mode} onJumpToTopic={onJumpToTopic}
      onResearch={editable && onResearchGap ? () => onResearchGap({ blockId: slide.blocks[sourceIndex].id,
        gapPrompt: grounded.placeholderPrompt || grounded.text, targetTopicId: grounded.sourceRefs[0]?.topicId,
        applyToSlide: result => applyGapResultToBlock(sourceIndex, result, b => apply(result, b)),
      }) : undefined} />
  </div>;

  const renderDenseBlock = (block: SlideBlock, layoutInfo: ComputedBlockRect): React.ReactNode => {
    const content = layoutInfo.contentLayout;
    const source = slide.blocks[layoutInfo.sourceIndex];
    if (!content || !source) throw new Error("Pitch dense layout is missing its source block");
    const { rect } = layoutInfo;
    const cue = layoutInfo.excerptCueRect && <div data-pitch-excerpt-cue="true" style={{ ...place(layoutInfo.excerptCueRect),
      fontSize: pt(11), lineHeight: "26px", color: hex8ToCss(theme.textMuted), overflow: "hidden", whiteSpace: "nowrap",
    }}>{computed.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue}</div>;
    const controlStyle: React.CSSProperties = { ...blockControlBtnStyle, fontSize: pt(11), lineHeight: "24px", padding: "0 5px" };
    const addButton = (label: string, add: () => void) => <button type="button" className="lm-pitch-stage-add" data-pitch-control="add"
      onClick={event => { event.stopPropagation(); add(); }} style={{ ...controlStyle, position: "absolute", right: PITCH_STAGE_WIDTH_PX - rect.x - rect.w, top: rect.y - 30 }}>+ {label}</button>;

    if (content.kind === "bullets" && source.kind === "bullets") {
      return <React.Fragment key={layoutInfo.sourceIndex}>
        {content.items.map(item => {
          const raw = source.items[item.sourceIndex];
          if (!visible(layoutInfo.sourceIndex, item.sourceIndex)) return null;
          if (!raw) throw new Error("Pitch bullet layout points to a missing source item");
          const patch = (fn: (value: NonNullable<typeof raw>) => NonNullable<typeof raw>) => updateManualBlock(layoutInfo.sourceIndex, b => b.kind === "bullets"
            ? { ...b, items: b.items.map((value, index) => index === item.sourceIndex ? fn(value) : value) } : b);
          const accent = hex8ToCss(theme.seriesColors[item.sourceIndex % theme.seriesColors.length]);
          const surface = theme.bgSurface;
          const status = raw.status ? getTaskStatusStyle(raw.status, theme, locale) : null;
          return <div key={item.sourceIndex} data-pitch-source-index={item.sourceIndex} data-pitch-block-id={block.id}
            className="lm-pitch-card group" style={{ ...place(item.rect), backgroundColor: hex8ToCss(surface),
              boxShadow: `inset 0 0 0 1px ${hex8ToCss(theme.borderHairline)}`, borderRadius: theme.radiusCard }}>
            {item.markerRect && <span aria-hidden="true" style={{ ...place(item.markerRect, item.rect), fontSize: pt(16), lineHeight: "32px", fontWeight: 700, color: accent }}>{s.archetype === "structured-list" || s.variant === "numbered-list" ? `${item.sourceIndex + 1}.` : "•"}</span>}
            {denseText(item.lead, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "lead"), raw.lead, isZh ? "编辑要点标题" : "Edit bullet lead", next => patch(value => ({ ...value, lead: next })), { parent: item.rect, claim: raw.detail ?? true })}
            {item.badge && denseLabel(item.badge, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "badge"), accent, item.rect)}
            {status && item.statusRect && <span style={{ ...place(item.statusRect, item.rect), color: status.color, fontSize: pt(11), lineHeight: "26px", whiteSpace: "nowrap" }}>{status.label}</span>}
            {item.detail && raw.detail && denseText(item.detail, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "detail"), raw.detail.text, isZh ? "编辑要点详情" : "Edit bullet detail", next => patch(value => value.detail ? { ...value, detail: { ...value.detail, text: next } } : value), {
              parent: item.rect, claim: raw.detail, multiline: true, color: raw.detail.epistemic === "placeholder" ? denseWarningInk(theme, surface) : hex8ToCss(theme.textSecondary),
            })}
            {raw.detail && denseEvidence(raw.detail, item.evidenceRect, item.rect, layoutInfo.sourceIndex, (result, b) => b.kind === "bullets" ? { ...b, items: b.items.map((value, index) => index === item.sourceIndex && value.detail ? { ...value, detail: applyGapResearchResultToGrounded(value.detail, result, slide.sourceTopicIds[0], isZh) } : value) } : b)}
            {editable && item.controlsRect && source.items.length > 1 && <div data-pitch-control="delete" style={{ ...place(item.controlsRect, item.rect), textAlign: "right" }}><button type="button" aria-label={isZh ? "删除要点" : "Delete bullet"} style={controlStyle}
              onClick={event => { event.stopPropagation(); updateBlock(layoutInfo.sourceIndex, b => b.kind === "bullets" ? { ...b, items: b.items.filter((_, index) => index !== item.sourceIndex) } : b); }}>×</button></div>}
          </div>;
        })}
        {editable && source.items.length < 6 && addButton(pm.addBullet, () => updateBlock(layoutInfo.sourceIndex, b => b.kind === "bullets" && b.items.length < 6 ? { ...b, items: [...b.items, { lead: `${pm.newPointLead} ${b.items.length + 1}`, detail: { text: pm.newPointDetail, epistemic: "synthesis", sourceRefs: [] } }] } : b))}
        {cue}
      </React.Fragment>;
    }

    if (content.kind === "table" && source.kind === "table") {
      return <React.Fragment key={layoutInfo.sourceIndex}>
        <table data-pitch-block-id={block.id} style={{ ...place(rect), height: content.headerRect.h + content.rows.reduce((sum, row) => sum + row.rect.h, 0), borderSpacing: 0, tableLayout: "fixed", borderCollapse: "separate" }}>
          <colgroup>{content.columns.map(column => <col key={column.sourceIndex} style={{ width: column.rect.w }} />)}</colgroup>
          <thead><tr style={{ height: content.headerRect.h }}>{content.columns.map(column => {
            const cellRect = { ...column.rect, y: content.headerRect.y, h: content.headerRect.h };
            return <th key={column.sourceIndex} scope="col" style={{ position: "relative", padding: 0, textAlign: "left", backgroundColor: hex8ToCss(theme.bgSurfaceAlt), borderBottom: `2px solid ${hex8ToCss(theme.accentPrimary)}` }}>
              {denseLabel(column.header, denseSlotName(layoutInfo.sourceIndex, "header", String(column.sourceIndex)), hex8ToCss(column.sourceIndex === 0 ? theme.accentPrimary : theme.textSecondary), cellRect)}
            </th>;
          })}</tr></thead>
          <tbody>{content.rows.map(row => {
            const rawRow = source.rows[row.sourceIndex];
            if (!visible(layoutInfo.sourceIndex, row.sourceIndex)) return null;
            if (!rawRow) throw new Error("Pitch table layout points to a missing source row");
            const surface = rawRow.highlight ? theme.bgAccentTint : row.sourceIndex % 2 ? theme.bgSurfaceAlt : theme.bgSurface;
            return <tr key={row.sourceIndex} className="lm-pitch-card group" data-pitch-source-index={row.sourceIndex} style={{ height: row.rect.h }}>
              {row.cells.map((cell, visibleIndex) => {
                // Legal ragged rows retain a blank column slot without inventing an editable claim.
                const raw = rawRow.cells[cell.sourceColumnIndex];
                return <td key={cell.sourceColumnIndex} style={{ position: "relative", padding: 0, backgroundColor: hex8ToCss(surface), borderBottom: `1px solid ${hex8ToCss(theme.borderHairline)}` }}>
                  {raw ? denseText(cell.text, denseSlotName(layoutInfo.sourceIndex, row.sourceIndex, `cell-${cell.sourceColumnIndex}`), raw.text, isZh ? "编辑单元格" : "Edit table cell", next => updateManualBlock(layoutInfo.sourceIndex, b => b.kind === "table" ? { ...b, rows: b.rows.map((value, index) => index === row.sourceIndex ? { ...value, cells: value.cells.map((entry, colIndex) => colIndex === cell.sourceColumnIndex ? { ...entry, text: next } : entry) } : value) } : b), {
                    parent: cell.cellRect, claim: raw, multiline: true, color: raw.epistemic === "placeholder" ? denseWarningInk(theme, surface) : hex8ToCss(cell.sourceColumnIndex === 0 ? theme.textPrimary : theme.textSecondary),
                  }) : denseLabel(cell.text, denseSlotName(layoutInfo.sourceIndex, row.sourceIndex, `cell-${cell.sourceColumnIndex}`), hex8ToCss(theme.textSecondary), cell.cellRect)}
                  {raw && denseEvidence(raw, cell.evidenceRect, cell.cellRect, layoutInfo.sourceIndex, (result, b) => b.kind === "table" ? { ...b, rows: b.rows.map((value, index) => index === row.sourceIndex ? { ...value, cells: value.cells.map((entry, colIndex) => colIndex === cell.sourceColumnIndex ? applyGapResearchResultToGrounded(entry, result, slide.sourceTopicIds[0], isZh) : entry) } : value) } : b)}
                  {editable && row.controlsRect && visibleIndex === row.cells.length - 1 && source.rows.length > 1 && <div data-pitch-control="delete" style={place(row.controlsRect, cell.cellRect)}><button type="button" aria-label={isZh ? "删除行" : "Delete row"} style={controlStyle} onClick={event => { event.stopPropagation(); updateBlock(layoutInfo.sourceIndex, b => b.kind === "table" ? { ...b, rows: b.rows.filter((_, index) => index !== row.sourceIndex) } : b); }}>×</button></div>}
                </td>;
              })}
            </tr>;
          })}</tbody>
        </table>
        {editable && source.rows.length < 8 && addButton(pm.addRow, () => updateBlock(layoutInfo.sourceIndex, b => b.kind === "table" && b.rows.length < 8 ? { ...b, rows: [...b.rows, { cells: b.columns.map((_, index) => ({ text: index === 0 ? `${isZh ? "新行" : "Row"} ${b.rows.length + 1}` : "—", epistemic: "synthesis", sourceRefs: [] })) }] } : b))}
        {cue}
      </React.Fragment>;
    }

    if (content.kind === "cards" && source.kind === "cards") {
      const isCover = s.archetype === "hero-cover";
      const isKpi = s.archetype === "kpi-scorecard";
      const cardCap = isKpi ? 4 : 6;
      return <React.Fragment key={layoutInfo.sourceIndex}>
        {content.items.map(item => {
          const raw = source.items[item.sourceIndex];
          if (!visible(layoutInfo.sourceIndex, item.sourceIndex)) return null;
          if (!raw) throw new Error("Pitch card layout points to a missing source card");
          const sourceIndex = item.sourceIndex;
          const move = (offset: -1 | 1) => updateBlock(layoutInfo.sourceIndex, b => {
            if (b.kind !== "cards") return b;
            const from = item.sourceIndex;
            const to = from + offset;
            if (from < 0 || to < 0 || to >= b.items.length) return b;
            const items = [...b.items];
            [items[from], items[to]] = [items[to], items[from]];
            return { ...b, items };
          });
          const patch = (fn: (value: NonNullable<typeof raw>) => NonNullable<typeof raw>) => updateManualBlock(layoutInfo.sourceIndex, b => b.kind === "cards" ? { ...b, items: b.items.map((value, index) => index === item.sourceIndex ? fn(value) : value) } : b);
          const feature = !isCover && !isKpi && item.sourceIndex === 0 && (s.variant === "bento-1+2" || s.variant === "bento-1+3" || raw.span === 2);
          const surface = feature ? theme.bgAccentTint : theme.bgSurface;
          const accent = hex8ToCss(isCover ? theme.heroAccent : theme.seriesColors[item.sourceIndex % theme.seriesColors.length]);
          const primary = hex8ToCss(isCover ? theme.textOnHero : theme.textPrimary);
          return <div key={item.sourceIndex} data-pitch-source-index={item.sourceIndex} data-pitch-card-id={item.cardId} data-pitch-block-id={block.id} className="lm-pitch-card group" style={{ ...place(item.rect),
            backgroundColor: isCover ? "rgba(255,255,255,0.065)" : hex8ToCss(surface),
            borderRadius: theme.radiusCard, boxShadow: `${cardShadow === "none" ? "" : `${cardShadow}, `}inset 0 0 0 1px ${isCover ? "rgba(255,255,255,0.18)" : feature ? accent : hex8ToCss(theme.borderHairline)}`,
          }}>
            <div aria-hidden="true" style={{ position: "absolute", inset: "0 0 auto", height: 3, backgroundColor: accent, pointerEvents: "none" }} />
            {item.imageRect && <DenseCardImage src={getAssetImageSrc(doc, raw.imageResourceId, raw.imageUrl)} alt={raw.imageAlt ?? raw.title} label={pm.imageUnavailable}
              style={{ ...place(item.imageRect, item.rect), backgroundColor: hex8ToCss(theme.bgSurfaceAlt), color: hex8ToCss(theme.textMuted), borderRadius: `${theme.radiusCard}px ${theme.radiusCard}px 0 0` }} />}
            {item.iconRect && raw.icon && <span aria-hidden="true" style={{ ...place(item.iconRect, item.rect), fontSize: pt(18), color: accent, overflow: "hidden" }}>{raw.icon}</span>}
            {item.badge && denseLabel(item.badge, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "badge"), accent, item.rect)}
            {denseText(item.title, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "title"), raw.title, isZh ? "编辑卡片标题" : "Edit card title", next => patch(value => ({ ...value, title: next })), { parent: item.rect, claim: raw.body, color: primary })}
            {item.body && denseText(item.body, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "body"), raw.body.text, isZh ? "编辑卡片正文" : "Edit card body", next => patch(value => ({ ...value, body: { ...value.body, text: next } })), { parent: item.rect, claim: raw.body, multiline: true, color: raw.body.epistemic === "placeholder" ? denseWarningInk(theme, surface) : hex8ToCss(theme.textSecondary) })}
            {item.metric && raw.metric && <>
              {denseText(item.metric.value, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "metric-value"), raw.metric.value, isZh ? "编辑指标数值" : "Edit metric value", next => patch(value => value.metric ? { ...value, metric: { ...value.metric, value: next } } : value), { parent: item.rect, claim: raw.body, color: accent })}
              {item.metric.unit && denseLabel(item.metric.unit, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "metric-unit"), hex8ToCss(theme.textSecondary), item.rect)}
              {item.metric.delta && denseLabel(item.metric.delta, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "metric-delta"), hex8ToCss(raw.metric.delta?.trim().startsWith("-") ? theme.semanticDanger : theme.semanticOk), item.rect)}
              {item.metric.sample && denseLabel(item.metric.sample, denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "metric-sample"), hex8ToCss(theme.textMuted), item.rect)}
            </>}
            {denseEvidence(raw.body, item.evidenceRect, item.rect, layoutInfo.sourceIndex, (result, b) => b.kind === "cards" ? { ...b, items: b.items.map((value, index) => index === item.sourceIndex ? { ...value, body: applyGapResearchResultToGrounded(value.body, result, slide.sourceTopicIds[0], isZh) } : value) } : b)}
            {editable && item.controlsRect && <div data-pitch-control="card" style={{ ...place(item.controlsRect, item.rect), display: "flex", justifyContent: "flex-end", gap: 4 }}>
              {!isCover && !isKpi && onOpenImagePicker && <button type="button" aria-label={pm.pickImageBtn} title={pm.pickImageBtn} style={controlStyle} onClick={event => {
                event.stopPropagation(); onOpenImagePicker({ blockId: block.id, cardId: item.cardId, currentResourceId: raw.imageResourceId, currentImageUrl: raw.imageUrl,
                  applySelection: selection => updateBlock(layoutInfo.sourceIndex, b => b.kind === "cards" ? { ...b, items: b.items.map((value, index) => {
                    if (index !== item.sourceIndex) return value;
                    const { imageResourceId: _resource, imageUrl: _url, imageSourceUrl: _source, imageAlt: _alt, ...rest } = value;
                    return selection ? { ...rest, ...(selection.imageResourceId ? { imageResourceId: selection.imageResourceId } : {}), ...(selection.imageUrl ? { imageUrl: selection.imageUrl } : {}), ...(selection.imageSourceUrl ? { imageSourceUrl: selection.imageSourceUrl } : {}), ...(selection.imageAlt ? { imageAlt: selection.imageAlt } : {}) } : rest;
                  }) } : b, selection?.asset ? { asset: selection.asset } : undefined),
                });
              }}>▧</button>}
              {sourceIndex > 0 && <button type="button" aria-label={isZh ? "左移卡片" : "Move card left"} style={controlStyle} onClick={event => { event.stopPropagation(); move(-1); }}>←</button>}
              {sourceIndex < source.items.length - 1 && <button type="button" aria-label={isZh ? "右移卡片" : "Move card right"} style={controlStyle} onClick={event => { event.stopPropagation(); move(1); }}>→</button>}
              {source.items.length > 1 && <button type="button" aria-label={isZh ? "删除卡片" : "Delete card"} style={controlStyle} onClick={event => { event.stopPropagation(); updateBlock(layoutInfo.sourceIndex, b => b.kind === "cards" ? { ...b, items: b.items.filter((_, index) => index !== item.sourceIndex) } : b); }}>×</button>}
            </div>}
          </div>;
        })}
        {editable && !isCover && source.items.length < cardCap && addButton(pm.addCard, () => updateBlock(layoutInfo.sourceIndex, b => b.kind === "cards" && b.items.length < cardCap ? { ...b, items: [...b.items, { id: generateId("card"), title: `${pm.newPointLead} ${b.items.length + 1}`, badge: String(b.items.length + 1).padStart(2, "0"), ...(isKpi ? { metric: { value: "TBD" } } : {}), body: { text: pm.newPointDetail, epistemic: "synthesis", sourceRefs: [] } }] } : b))}
        {cue}
      </React.Fragment>;
    }
    throw new Error("Pitch dense layout does not match its source block kind");
  };

  const renderBlock = (block: SlideBlock, layoutInfo: ComputedBlockRect) => {
    if (layoutInfo.contentLayout) return renderDenseBlock(block, layoutInfo);
    const { rect, itemRects } = layoutInfo;

    switch (block.kind) {
      case "cards":
      case "bullets":
      case "table":
        throw new Error("Pitch dense block has no computed content layout");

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
            key={layoutInfo.sourceIndex}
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
                  const rawBlk = slide.blocks[layoutInfo.sourceIndex];
                  return rawBlk?.kind === "callout" ? rawBlk.content.text : undefined;
                })()}
                editable={editable}
                multiline
                ariaLabel={isZh ? "编辑核心观点" : "Edit callout text"}
                onCommit={(next) =>
                  updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                            return applyGapResultToBlock(layoutInfo.sourceIndex, result, (b) =>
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

      case "timeline": {
        const rects = itemRects ?? [];
        const lineY = rect.y + 24;
        return (
          <React.Fragment key={layoutInfo.sourceIndex}>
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
              const rawTimeline = slide.blocks[layoutInfo.sourceIndex];
              const rawTimelineItem = rawTimeline?.kind === "timeline" ? rawTimeline.items[idx] : undefined;
              const r = rects[idx] ?? rect;
              const nodeColor = hex8ToCss(theme.seriesColors[idx % theme.seriesColors.length]);
              const statusMeta = item.status ? getTaskStatusStyle(item.status, theme, locale) : null;
              return (
                <React.Fragment key={`${layoutInfo.sourceIndex}-${idx}`}>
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
                      editable={editable}
                      ariaLabel={isZh ? "编辑阶段编号" : "Edit step"}
                      onCommit={(next) =>
                        updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                            editable={editable}
                            ariaLabel={isZh ? "编辑时间节点" : "Edit timeframe"}
                            onCommit={(next) =>
                              updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                            updateBlock(layoutInfo.sourceIndex, (b) =>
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
                        editable={editable}
                        ariaLabel={isZh ? "编辑里程碑标题" : "Edit milestone title"}
                        onCommit={(next) =>
                          updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                        editable={editable}
                        multiline
                        ariaLabel={isZh ? "编辑里程碑详情" : "Edit milestone detail"}
                        onCommit={(next) =>
                          updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                  updateBlock(layoutInfo.sourceIndex, (b) =>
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
            key={layoutInfo.sourceIndex}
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
                        updateBlock(layoutInfo.sourceIndex, (b) =>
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
                    updateBlock(layoutInfo.sourceIndex, (b) =>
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
        const rawQuoteBlock = slide.blocks[layoutInfo.sourceIndex];
        const rawQuote = rawQuoteBlock?.kind === "quote" ? rawQuoteBlock : undefined;
        const ql = layoutInfo.quoteLayout;
        if (ql) {
          return (
            <div
              key={layoutInfo.sourceIndex}
              data-pitch-slot={denseSlotName(layoutInfo.sourceIndex, "quote", "card")}
              style={{
                ...place(rect),
                fontSize: pt(ql.verbatim.fontPt),
                backgroundColor: hex8ToCss(theme.bgSurface),
                border: `1.5px solid ${hex8ToCss(theme.borderHairline)}`,
                borderLeft: `7px solid ${hex8ToCss(theme.accentPrimary)}`,
                borderRadius: theme.radiusCard,
                boxShadow: cardShadow,
                overflow: "hidden",
              }}
            >
              <div
                aria-hidden="true"
                style={{
                  ...place(ql.markRect, rect),
                  fontFamily: theme.fontDisplay,
                  fontSize: pt(32),
                  lineHeight: 0.9,
                  color: hex8ToCss(theme.accentPrimary),
                  opacity: 0.35,
                }}
              >
                “
              </div>
              <div style={{ fontFamily: theme.fontDisplay, fontStyle: "italic" }}>
                {denseText(
                  ql.verbatim,
                  denseSlotName(layoutInfo.sourceIndex, "quote", "verbatim"),
                  rawQuote?.verbatim ?? block.verbatim,
                  isZh ? "编辑引文内容" : "Edit verbatim quote",
                  (next) =>
                    updateManualBlock(layoutInfo.sourceIndex, (b) =>
                      b.kind === "quote" ? { ...b, verbatim: next.replace(/^[“"]|[”"]$/g, "") } : b,
                    ),
                  {
                    parent: rect,
                    color: hex8ToCss(theme.textPrimary),
                    multiline: true,
                    claim: rawQuote?.implication ?? true,
                    wrapSpaces: true,
                  },
                )}
              </div>
              <div
                data-pitch-slot={denseSlotName(layoutInfo.sourceIndex, "quote", "attribution")}
                style={{
                  ...place(ql.attribution.rect, rect),
                  fontSize: pt(ql.attribution.fontPt),
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                  overflow: "hidden",
                }}
              >
                <span style={{ fontWeight: 700, lineHeight: `${ql.attribution.lineHeightPx}px`, color: hex8ToCss(theme.accentPrimary) }}>
                  —{" "}
                  <InlineEditable
                    value={block.attribution}
                    rawValue={rawQuote?.attribution}
                    editable={editable}
                    ariaLabel={isZh ? "编辑引文出处" : "Edit quote attribution"}
                    onCommit={(next) =>
                      updateManualBlock(layoutInfo.sourceIndex, (b) => (b.kind === "quote" ? { ...b, attribution: next } : b))
                    }
                  />
                </span>
                {block.locator && (
                  <span
                    style={{
                      fontSize: pt(11),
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
                {block.isExcerpt && (
                  <span style={{ fontSize: pt(11), color: hex8ToCss(theme.textSecondary) }}>
                    {pm.sourceExcerpt}
                  </span>
                )}
              </div>
              {ql.implication && block.implication && (
                denseLabel(ql.implication, denseSlotName(layoutInfo.sourceIndex, "quote", "implication"), hex8ToCss(theme.textSecondary), rect)
              )}
              {block.implication && ql.evidenceRect && denseEvidence(
                block.implication,
                ql.evidenceRect,
                rect,
                layoutInfo.sourceIndex,
                (result, current) =>
                  current.kind === "quote" && current.implication
                    ? { ...current, implication: applyGapResearchResultToGrounded(current.implication, result, slide.sourceTopicIds[0], isZh) }
                    : current,
                denseSlotName(layoutInfo.sourceIndex, "quote", "evidence"),
              )}
              {layoutInfo.excerptCueRect && (
                <div
                  data-pitch-excerpt-cue="true"
                  style={{
                    ...place(layoutInfo.excerptCueRect, rect),
                    fontSize: pt(11),
                    lineHeight: "26px",
                    color: hex8ToCss(theme.textMuted),
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                  }}
                >
                  {computed.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue}
                </div>
              )}
            </div>
          );
        }
        return (
          <div
            key={layoutInfo.sourceIndex}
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
                editable={editable}
                multiline
                ariaLabel={isZh ? "编辑引文内容" : "Edit verbatim quote"}
                onCommit={(next) =>
                  updateManualBlock(layoutInfo.sourceIndex, (b) => (b.kind === "quote" ? { ...b, verbatim: next } : b))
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
                  editable={editable}
                  ariaLabel={isZh ? "编辑引文出处" : "Edit quote attribution"}
                  onCommit={(next) =>
                    updateManualBlock(layoutInfo.sourceIndex, (b) => (b.kind === "quote" ? { ...b, attribution: next } : b))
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
              {block.isExcerpt && <span style={{ fontSize: pt(12), color: hex8ToCss(theme.textSecondary) }}>
                {pm.sourceExcerpt}
              </span>}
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
              key={layoutInfo.sourceIndex}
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
                        updateBlock(layoutInfo.sourceIndex, (b) =>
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
                                  return onPatchSlide({
                                    variant: "editorial-left",
                                    blocks: slide.blocks.filter((_, index) => index !== layoutInfo.sourceIndex),
                                    userEdited: true,
                                  }) !== false;
                                }
                                return false;
                              }
                              return updateBlock(
                                layoutInfo.sourceIndex,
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

        const mediaLayout = layoutInfo.mediaLayout;
        if (!mediaLayout) throw new Error("Pitch media layout is missing its shared geometry");
        return (
          <div
            key={layoutInfo.sourceIndex}
            data-pitch-media-card={layoutInfo.sourceIndex}
            data-pitch-slot={denseSlotName(layoutInfo.sourceIndex, "media", "card")}
            style={{
              ...place(rect),
              backgroundColor: hex8ToCss(theme.bgSurface),
              boxShadow: `inset 0 0 0 1.5px ${hex8ToCss(theme.borderHairline)}${cardShadow === "none" ? "" : `, ${cardShadow}`}`,
              borderRadius: theme.radiusCard,
              overflow: "hidden",
            }}
          >
            <div data-pitch-media-slot={layoutInfo.sourceIndex} className="flex min-h-0 items-center justify-center"
              style={place(mediaLayout.mediaRect, rect)}>
              {block.mediaKind === "equation" && block.latex ? (
                // EquationView's map-node top margin would offset this centered Pitch slot.
                <div className="[&>div]:mt-0" style={{ transform: "scale(1.8)", color: hex8ToCss(theme.textPrimary) }}>
                  <EquationView latex={block.latex} />
                </div>
              ) : block.mediaKind === "chart" ? (
                <PitchChart
                  chartType={block.chartType}
                  categories={block.categories}
                  series={block.series}
                  unit={block.unit}
                  sampleNote={block.sampleNote}
                  theme={theme}
                  locale={locale}
                  title={block.caption?.text || slide.headline}
                />
              ) : (
                <div style={{ fontSize: pt(15), color: hex8ToCss(theme.textMuted) }}>
                  {block.caption?.text || pm.visualMediaPlaceholder}
                </div>
              )}
              {mode === "present" && inspect && block.mediaKind === "chart" && <button type="button" data-pitch-inspect="chart"
                aria-label={pm.chart.data} aria-haspopup="dialog" title={pm.deepDive} onClick={event => inspect(event.currentTarget, block.caption)}
                className="absolute inset-0 cursor-pointer rounded-md hover:ring-2 hover:ring-inset focus-visible:-outline-offset-2" />}
            </div>
            {mediaLayout.caption && denseLabel(mediaLayout.caption,
              denseSlotName(layoutInfo.sourceIndex, "media", "caption"), hex8ToCss(theme.textMuted), rect)}
            {mediaLayout.sampleNote && denseLabel(mediaLayout.sampleNote,
              denseSlotName(layoutInfo.sourceIndex, "media", "sample-note"), hex8ToCss(theme.textMuted), rect)}
            {block.caption && denseEvidence(block.caption, mediaLayout.evidenceRect, rect, layoutInfo.sourceIndex,
              (result, current) => current.kind === "visual-media" && current.caption
                ? { ...current, caption: applyGapResearchResultToGrounded(current.caption, result, slide.sourceTopicIds[0], isZh) }
                : current, denseSlotName(layoutInfo.sourceIndex, "media", "caption-evidence"))}
            {layoutInfo.excerptCueRect && <div data-pitch-excerpt-cue="true" style={{ ...place(layoutInfo.excerptCueRect, rect),
              fontSize: pt(11), lineHeight: "26px", color: hex8ToCss(theme.textMuted), overflow: "hidden", whiteSpace: "nowrap",
            }}>{computed.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue}</div>}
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
        const rawQuadrantBlock = slide.blocks[layoutInfo.sourceIndex];
        const rawQuadrant = rawQuadrantBlock?.kind === "quadrant" ? rawQuadrantBlock : undefined;
        const rawItems = rawQuadrant?.items;
        const yAxisX = rect.x;
        const plotTop = cells[1].y;
        const plotBottom = cells[2].y + cells[2].h;
        const plotLeft = cells[1].x;
        const plotRight = cells[0].x + cells[0].w;

        return (
          <React.Fragment key={layoutInfo.sourceIndex}>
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
                  editable={editable}
                  ariaLabel={isZh ? "编辑纵轴高值标签" : "Edit Y-axis high label"}
                  onCommit={(next) =>
                    updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                  editable={editable}
                  ariaLabel={isZh ? "编辑纵轴低值标签" : "Edit Y-axis low label"}
                  onCommit={(next) =>
                    updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
                  editable={editable}
                  ariaLabel={isZh ? "编辑横轴低值标签" : "Edit X-axis low label"}
                  onCommit={(next) =>
                    updateManualBlock(layoutInfo.sourceIndex, (b) =>
                      b.kind === "quadrant" ? { ...b, xAxis: [next, b.xAxis[1]] } : b,
                    )
                  }
                />
              </span>
              <span>
                <InlineEditable
                  value={block.xAxis[1]}
                  rawValue={rawQuadrant?.xAxis[1]}
                  editable={editable}
                  ariaLabel={isZh ? "编辑横轴高值标签" : "Edit X-axis high label"}
                  onCommit={(next) =>
                    updateManualBlock(layoutInfo.sourceIndex, (b) =>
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
              const qItems = block.items.map((item, sourceIndex) => ({ item, sourceIndex })).filter(({ item }) => item.quadrant === pos);
              const isPrimaryQ = pos === "q1";
              return (
                <div
                  key={`${layoutInfo.sourceIndex}-${pos}`}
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
                            updateBlock(layoutInfo.sourceIndex, (b) =>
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
                    {qItems.map(({ item, sourceIndex }) => {
                      const rawItem = rawItems?.[sourceIndex];
                      return (
                        <div
                          key={sourceIndex}
                          data-pitch-source-index={sourceIndex}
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
                                editable={editable}
                                ariaLabel={isZh ? "编辑象限项标题" : "Edit quadrant item label"}
                                onCommit={(next) =>
                                  updateManualBlock(layoutInfo.sourceIndex, (b) =>
                                    b.kind === "quadrant"
                                      ? {
                                          ...b,
                                          items: b.items.map((it, index) => (index === sourceIndex ? { ...it, label: next } : it)),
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
                                      updateManualBlock(layoutInfo.sourceIndex, (b) =>
                                        b.kind === "quadrant"
                                          ? {
                                              ...b,
                                              items: b.items.map((it, index) =>
                                                index === sourceIndex ? { ...it, quadrant: nextPos } : it,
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
                                        updateBlock(layoutInfo.sourceIndex, (b) =>
                                          b.kind === "quadrant" && b.items.length > 2
                                            ? { ...b, items: b.items.filter((_, index) => index !== sourceIndex) }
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
                                editable={editable}
                                multiline
                                ariaLabel={isZh ? "编辑象限项说明" : "Edit quadrant rationale"}
                                onCommit={(next) =>
                                  updateManualBlock(layoutInfo.sourceIndex, (b) =>
                                    b.kind === "quadrant"
                                      ? {
                                          ...b,
                                          items: b.items.map((it, index) =>
                                            index === sourceIndex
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
      data-pitch-source-slide-index={sourceSlideIndex}
      data-pitch-archetype={s.archetype}
      style={{
        position: "relative",
        width: PITCH_STAGE_WIDTH_PX,
        height: PITCH_STAGE_HEIGHT_PX,
        backgroundColor: hex8ToCss(isHero || isDivider ? theme.bgHero : theme.bgCanvas),
        color: hex8ToCss(isHero || isDivider ? theme.textOnHero : theme.textPrimary),
        fontFamily: theme.fontBody,
        // A transformed stage must clip without becoming a programmatic scroll
        // container when the browser focuses a control in canonical coordinates.
        overflow: "clip",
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
      <header style={{ ...place(computed.headerRect), zIndex: 1 }}>
        {!isHero && !isDivider && theme.headerRuleStyle === "hairline-bottom" && <div aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 1.5, backgroundColor: hex8ToCss(theme.borderHairline) }} />}
        {!isHero && !isDivider && theme.headerRuleStyle === "left-bar" && <div aria-hidden="true" style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 6, backgroundColor: hex8ToCss(theme.accentPrimary) }} />}
        {computed.headerLayout.eyebrow && denseLabel(computed.headerLayout.eyebrow, denseSlotName(s.slideId, "header", "eyebrow"), hex8ToCss(isHero || isDivider ? theme.heroAccent : theme.accentPrimary), computed.headerRect)}
        <h1 style={{ margin: 0, fontFamily: theme.fontDisplay }}>
          {denseText(computed.headerLayout.headline, denseSlotName(s.slideId, "header", "headline"), slide.headline,
            isZh ? "编辑幻灯片主标题" : "Edit slide headline", next => onPatchSlide?.({ headline: next, userEdited: true }, { manualContent: true }),
            { parent: computed.headerRect, claim: true, color: hex8ToCss(isHero || isDivider ? theme.textOnHero : theme.textPrimary) })}
        </h1>
        {computed.headerLayout.subheadline && denseText(computed.headerLayout.subheadline, denseSlotName(s.slideId, "header", "subheadline"), slide.subheadline ?? "",
          isZh ? "编辑副标题" : "Edit slide subtitle", next => onPatchSlide?.({ subheadline: next, userEdited: true }, { manualContent: true }),
          { parent: computed.headerRect, color: hex8ToCss(isHero || isDivider ? theme.textMutedOnHero : theme.textSecondary) })}
      </header>
      {/* Content Blocks */}
      {computed.blockRects.map((info) => {
        if (!visible(info.sourceIndex)) return null;
        const block = s.blocks[info.sourceIndex];
        if (!block || block.kind !== info.kind || block.id !== info.blockId) throw new Error("Pitch layout points to a missing source block");
        return <div key={info.sourceIndex} data-pitch-source-block-index={info.sourceIndex} data-pitch-block-id={block.id} style={{ display: "contents" }}>
          {renderBlock(block, info)}
        </div>;
      })}

      {/* Footer text, evidence, warning, and counter occupy separate shared slots. */}
      <footer hidden={revealed !== undefined && revealed < revealCount(slide)} style={{ ...place(computed.footerRect), zIndex: 1 }}>
        <div aria-hidden="true" style={{ position: "absolute", inset: "0 0 auto", height: 1, backgroundColor: hex8ToCss(isHero || isDivider ? "#FFFFFF29" : theme.borderHairline) }} />
        {s.footerTakeaway ? denseText(footerText, denseSlotName(s.slideId, "footer", "takeaway"), slide.footerTakeaway?.text ?? s.footerTakeaway.text,
          isZh ? "编辑页脚结论" : "Edit footer takeaway", next => onPatchSlide?.({ footerTakeaway: { ...(slide.footerTakeaway ?? s.footerTakeaway!), text: next }, userEdited: true }, { manualContent: true }),
          { parent: computed.footerRect, claim: slide.footerTakeaway ?? true, color: hex8ToCss(isHero || isDivider ? theme.textOnHero : theme.textSecondary) })
          : denseLabel(footerText, denseSlotName(s.slideId, "footer", "takeaway"), hex8ToCss(isHero || isDivider ? theme.textMutedOnHero : theme.textMuted), computed.footerRect)}
        {s.footerTakeaway && computed.footerEvidenceRect && <div data-pitch-evidence="true" style={place(computed.footerEvidenceRect, computed.footerRect)}>
          <EpistemicFootprint grounded={s.footerTakeaway} theme={theme} locale={locale} compact showBadges={showEpistemicBadges}
            citationIndexMap={citationIndexMap} mode={mode} onJumpToTopic={onJumpToTopic} />
        </div>}
        {computed.footerWarningRect && (
          <span data-pitch-verification-warning="true" role="note"
            title={computed.grounding.warnings.map(warning => warning.message).join("\n")}
            aria-label={`${pm.needsVerification}: ${computed.grounding.warnings.map(warning => warning.message).join("; ")}`}
            style={{ ...place(computed.footerWarningRect, computed.footerRect), display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8,
              borderRadius: 6, border: "1px solid #D97706", color: "#78350F", backgroundColor: "#FEF3C7", fontSize: pt(11), fontWeight: 700, whiteSpace: "nowrap" }}>
            <span aria-hidden="true">!</span>{pm.needsVerification}
          </span>
        )}
        <span aria-hidden="true" style={{ position: "absolute", left: computed.footerCounterRect.x - computed.footerRect.x,
          top: computed.footerCounterRect.y - computed.footerRect.y + (computed.footerCounterRect.h - 3) / 2,
          width: 56, height: 3, borderRadius: 999, overflow: "hidden", backgroundColor: hex8ToCss(isHero || isDivider ? "#FFFFFF2E" : theme.borderHairline) }}>
          <span style={{ display: "block", height: "100%", width: `${Math.round(((slideIndex + 1) / Math.max(1, totalSlides)) * 100)}%`,
            backgroundColor: hex8ToCss(isHero || isDivider ? theme.heroAccent : theme.accentPrimary) }} />
        </span>
        <div data-pitch-slot={denseSlotName(s.slideId, "footer", "counter")} style={{ ...place(computed.footerCounterTextRect, computed.footerRect),
          fontFamily: theme.fontMono, fontSize: pt(typo.captionPt), fontWeight: 700, lineHeight: `${computed.footerCounterTextRect.h}px`,
          paddingRight: 8, textAlign: "right", whiteSpace: "nowrap", color: hex8ToCss(isHero || isDivider ? theme.textMutedOnHero : theme.textMuted) }}>
          {String(slideIndex + 1).padStart(2, "0")} / {String(Math.max(1, totalSlides)).padStart(2, "0")}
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
