import React, { useEffect, useRef, useState } from "react";
import {
  PITCH_STAGE_HEIGHT_PX,
  PITCH_STAGE_WIDTH_PX,
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type PitchSlideV2,
  type PresentationThemeSpec,
} from "@loomind/core";
import { SlideRenderer, type GapResearchTrigger, type ImagePickerTrigger } from "./SlideRenderer.js";

// ============================================================================
// SlideStage: Responsive 16:9 Canonical Scaled Stage (1600×900 -> container fit)
// + SlideThumbnail mini 16:9 live preview for the left thumbnail rail.
// ============================================================================

export interface SlideStageProps {
  doc: MindmapDocument;
  sheetId?: string;
  slide: PitchSlideV2;
  theme: PresentationThemeSpec;
  slideIndex: number;
  sourceSlideIndex?: number;
  totalSlides: number;
  locale: Locale;
  mode: "studio" | "present";
  showEpistemicBadges?: boolean;
  readOnly?: boolean;
  /** Return false when persistence rejects an edit to keep its inline draft open. */
  onPatchSlide?: (patch: Partial<PitchSlideV2>, opts?: { asset?: InlineAsset; manualContent?: boolean }) => boolean | void;
  onJumpToTopic?: (topicId: string) => void;
  onResearchGap?: (trigger: GapResearchTrigger) => void;
  onOpenImagePicker?: (trigger: ImagePickerTrigger) => void;
}

// Presenter timer updates leave these props unchanged; shallow memoization keeps
// those updates outside the canonical renderer without hiding content changes.
export const SlideStage: React.FC<SlideStageProps> = React.memo(({
  doc,
  sheetId,
  slide,
  theme,
  slideIndex,
  sourceSlideIndex,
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
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const recompute = () => {
      const rect = el.getBoundingClientRect();
      const pad = mode === "present" ? 16 : 32;
      const availW = Math.max(0, rect.width - pad);
      const availH = Math.max(0, rect.height - pad);
      const next = Math.min(availW / PITCH_STAGE_WIDTH_PX, availH / PITCH_STAGE_HEIGHT_PX);
      // Compact presenter panels can leave less than 108px of height. A minimum
      // stage size would exceed that space and clip the slide instead of fitting.
      setScale(Math.min(1.5, next));
    };

    recompute();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(recompute);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", recompute);
    return () => window.removeEventListener("resize", recompute);
  }, [mode]);

  const scaledW = Math.round(PITCH_STAGE_WIDTH_PX * scale);
  const scaledH = Math.round(PITCH_STAGE_HEIGHT_PX * scale);

  return (
    <div
      ref={containerRef}
      className="flex h-full w-full min-w-0 items-center justify-center overflow-clip"
    >
      <div
        key={sourceSlideIndex ?? slideIndex}
        className="mindmap-pitch-slide relative shrink-0 overflow-clip rounded-xl shadow-2xl ring-1 ring-black/15"
        style={{ width: scaledW, height: scaledH }}
      >
        <div
          className="absolute left-0 top-0"
          style={{
            width: PITCH_STAGE_WIDTH_PX,
            height: PITCH_STAGE_HEIGHT_PX,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          <SlideRenderer
            doc={doc}
            sheetId={sheetId}
            slide={slide}
            theme={theme}
            slideIndex={slideIndex}
            sourceSlideIndex={sourceSlideIndex}
            totalSlides={totalSlides}
            locale={locale}
            mode={mode}
            showEpistemicBadges={showEpistemicBadges}
            readOnly={readOnly}
            onPatchSlide={onPatchSlide}
            onJumpToTopic={onJumpToTopic}
            onResearchGap={onResearchGap}
            onOpenImagePicker={onOpenImagePicker}
          />
        </div>
      </div>
    </div>
  );
});
SlideStage.displayName = "SlideStage";

export interface SlideThumbnailProps {
  doc: MindmapDocument;
  sheetId?: string;
  slide: PitchSlideV2;
  theme: PresentationThemeSpec;
  slideIndex: number;
  totalSlides: number;
  locale: Locale;
  /** Optional explicit thumbnail width in px; when omitted, responsively fills container width at 16:9. */
  width?: number;
  /** Render selected/next previews immediately; other previews load once visible. */
  eager?: boolean;
}

function slideUsesDocContent(slide: PitchSlideV2): boolean {
  return slide.blocks.some(
    (b) =>
      b.kind === "subtree-diagram" ||
      (b.kind === "visual-media" && b.mediaKind === "image") ||
      (b.kind === "cards" && b.items.some((it) => Boolean(it.imageResourceId))),
  );
}

function areSlideThumbnailPropsEqual(
  prev: SlideThumbnailProps,
  next: SlideThumbnailProps,
): boolean {
  if (
    prev.slide !== next.slide ||
    prev.theme !== next.theme ||
    prev.slideIndex !== next.slideIndex ||
    prev.totalSlides !== next.totalSlides ||
    prev.locale !== next.locale ||
    prev.width !== next.width ||
    prev.eager !== next.eager ||
    prev.sheetId !== next.sheetId
  ) {
    return false;
  }
  if (prev.doc === next.doc) return true;
  const prevSheet = prev.doc.sheets.find((s) => s.id === (prev.sheetId ?? prev.doc.activeSheetId)) ?? prev.doc.sheets[0];
  const nextSheet = next.doc.sheets.find((s) => s.id === (next.sheetId ?? next.doc.activeSheetId)) ?? next.doc.sheets[0];
  if (!slideUsesDocContent(next.slide)) {
    return prevSheet?.title === nextSheet?.title;
  }
  return (
    prevSheet?.id === nextSheet?.id &&
    prevSheet?.rootTopic === nextSheet?.rootTopic &&
    prevSheet?.floatingTopics === nextSheet?.floatingTopics &&
    prevSheet?.summaries === nextSheet?.summaries &&
    prevSheet?.relationships === nextSheet?.relationships &&
    prevSheet?.structure === nextSheet?.structure &&
    prev.doc.assets === next.doc.assets &&
    prevSheet?.title === nextSheet?.title
  );
}

export const SlideThumbnail: React.FC<SlideThumbnailProps> = React.memo(
  ({ doc, sheetId, slide, theme, slideIndex, totalSlides, locale, width, eager = false }) => {
    const frameRef = useRef<HTMLDivElement>(null);
    const [measuredWidth, setMeasuredWidth] = useState<number>(width ?? 188);
    const [hasBeenVisible, setHasBeenVisible] = useState(eager);

    useEffect(() => {
      if (hasBeenVisible) return;
      if (eager || typeof IntersectionObserver === "undefined") {
        setHasBeenVisible(true);
        return;
      }
      const el = frameRef.current;
      if (!el) return;
      // Keep every fixed-size shell mounted so navigation and drag targets never
      // change as previews load. Once visible, retain content for smooth scrolling.
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setHasBeenVisible(true);
        }
      }, { rootMargin: "160px 0px" });
      observer.observe(el);
      return () => observer.disconnect();
    }, [eager, hasBeenVisible]);

    useEffect(() => {
      if (width !== undefined) {
        setMeasuredWidth(width);
        return;
      }
      const el = frameRef.current;
      if (!el) return;

      const recompute = () => {
        const w = el.getBoundingClientRect().width;
        if (w > 0) {
          setMeasuredWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
        }
      };

      recompute();
      if (typeof ResizeObserver !== "undefined") {
        const ro = new ResizeObserver(recompute);
        ro.observe(el);
        return () => ro.disconnect();
      }
      window.addEventListener("resize", recompute);
      return () => window.removeEventListener("resize", recompute);
    }, [width]);

    const effectiveWidth = Math.max(48, width ?? measuredWidth);
    const scale = effectiveWidth / PITCH_STAGE_WIDTH_PX;
    const explicitHeight = width !== undefined ? Math.round(PITCH_STAGE_HEIGHT_PX * scale) : undefined;

    return (
      <div
        ref={frameRef}
        aria-hidden="true"
        inert
        className="pointer-events-none relative w-full max-w-full overflow-hidden rounded-md ring-1 ring-black/10"
        style={
          width !== undefined
            ? { width, height: explicitHeight }
            : { aspectRatio: `${PITCH_STAGE_WIDTH_PX} / ${PITCH_STAGE_HEIGHT_PX}` }
        }
      >
        <div
          className="absolute left-0 top-0"
          style={{
            width: PITCH_STAGE_WIDTH_PX,
            height: PITCH_STAGE_HEIGHT_PX,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {(eager || hasBeenVisible) && <SlideRenderer
            doc={doc}
            sheetId={sheetId}
            slide={slide}
            theme={theme}
            slideIndex={slideIndex}
            totalSlides={totalSlides}
            locale={locale}
            mode="thumbnail"
          />}
        </div>
      </div>
    );
  },
  areSlideThumbnailPropsEqual,
);
SlideThumbnail.displayName = "SlideThumbnail";
