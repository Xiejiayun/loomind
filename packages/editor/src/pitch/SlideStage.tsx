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
  totalSlides: number;
  locale: Locale;
  mode: "studio" | "present";
  showEpistemicBadges?: boolean;
  readOnly?: boolean;
  onPatchSlide?: (patch: Partial<PitchSlideV2>, opts?: { asset?: InlineAsset }) => void;
  onJumpToTopic?: (topicId: string) => void;
  onResearchGap?: (trigger: GapResearchTrigger) => void;
  onOpenImagePicker?: (trigger: ImagePickerTrigger) => void;
}

export const SlideStage: React.FC<SlideStageProps> = ({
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
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const recompute = () => {
      const rect = el.getBoundingClientRect();
      const pad = mode === "present" ? 16 : 32;
      const availW = Math.max(160, rect.width - pad);
      const availH = Math.max(90, rect.height - pad);
      const next = Math.min(availW / PITCH_STAGE_WIDTH_PX, availH / PITCH_STAGE_HEIGHT_PX);
      setScale(Math.max(0.12, Math.min(1.5, next)));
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
      className="flex h-full w-full items-center justify-center overflow-hidden"
    >
      <div
        key={slide.slideId}
        className="mindmap-pitch-slide relative shrink-0 overflow-hidden rounded-xl shadow-2xl ring-1 ring-black/15"
        style={{ width: scaledW, height: scaledH }}
      >
        <div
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
};

export interface SlideThumbnailProps {
  doc: MindmapDocument;
  sheetId?: string;
  slide: PitchSlideV2;
  theme: PresentationThemeSpec;
  slideIndex: number;
  totalSlides: number;
  locale: Locale;
  width?: number;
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
    prevSheet?.rootTopic === nextSheet?.rootTopic &&
    prevSheet?.floatingTopics === nextSheet?.floatingTopics &&
    prevSheet?.structure === nextSheet?.structure &&
    prev.doc.assets === next.doc.assets &&
    prevSheet?.title === nextSheet?.title
  );
}

export const SlideThumbnail: React.FC<SlideThumbnailProps> = React.memo(
  ({ doc, sheetId, slide, theme, slideIndex, totalSlides, locale, width = 188 }) => {
    const scale = width / PITCH_STAGE_WIDTH_PX;
    const height = Math.round(PITCH_STAGE_HEIGHT_PX * scale);

    return (
      <div
        className="pointer-events-none relative overflow-hidden rounded-md ring-1 ring-black/10"
        style={{ width, height }}
      >
        <div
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
            totalSlides={totalSlides}
            locale={locale}
            mode="thumbnail"
          />
        </div>
      </div>
    );
  },
  areSlideThumbnailPropsEqual,
);
SlideThumbnail.displayName = "SlideThumbnail";
