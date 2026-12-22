import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { applyThemePatch, getSkeleton, getThemePalette, getThemePaper, hex8ToCss, serializeToSvg, type MindmapDocument } from "@mindmap/core";
import { DomTextMeasurer } from "@mindmap/editor/dom-measurer";
import { useI18n } from "./i18n.js";
import { useIllustrationLibrary } from "./illustration-source.js";
import {
  thumbnailCache,
  type ThumbnailExternalImage,
  type ThumbnailViewBox,
} from "./thumbnail-cache.js";
import type { UiTheme } from "./ui.js";

let sharedThumbnailMeasurer: DomTextMeasurer | null = null;
function getThumbnailMeasurer(): DomTextMeasurer {
  return (sharedThumbnailMeasurer ??= new DomTextMeasurer());
}

const THUMBNAIL_PADDING_PX = 8;

interface OverlayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function computeScaleDownRect(
  containerWidth: number,
  containerHeight: number,
  viewBox: ThumbnailViewBox,
): OverlayRect | null {
  const innerW = containerWidth - THUMBNAIL_PADDING_PX * 2;
  const innerH = containerHeight - THUMBNAIL_PADDING_PX * 2;
  if (innerW <= 0 || innerH <= 0 || viewBox.width <= 0 || viewBox.height <= 0) return null;
  const scale = Math.min(1, innerW / viewBox.width, innerH / viewBox.height);
  const width = viewBox.width * scale;
  const height = viewBox.height * scale;
  return {
    left: THUMBNAIL_PADDING_PX + (innerW - width) / 2,
    top: THUMBNAIL_PADDING_PX + (innerH - height) / 2,
    width,
    height,
  };
}

interface ThumbnailPreview {
  src: string;
  backgroundColor: string;
  backgroundImage?: string;
  viewBox?: ThumbnailViewBox;
  externalImages?: ThumbnailExternalImage[];
}

export function MapThumbnail({ doc, appearance, cacheKey }: { doc?: MindmapDocument | null; appearance: UiTheme; cacheKey?: string }) {
  const { t } = useI18n();
  const imgRef = useRef<HTMLImageElement>(null);
  const [overlayRect, setOverlayRect] = useState<OverlayRect | null>(null);
  const [state, setState] = useState<{
    doc: MindmapDocument;
    appearance: UiTheme;
    cacheKey?: string;
    preview: ThumbnailPreview | null;
  }>();
  const preview = state?.doc === doc && state?.appearance === appearance && state?.cacheKey === cacheKey ? state?.preview : undefined;
  const hasExternalImages = Boolean(preview?.externalImages?.length && preview.viewBox);
  const theme = useMemo(() => {
    if (!doc) return;
    const sheet = doc.sheets.find((item) => item.id === doc.activeSheetId) ?? doc.sheets[0];
    return applyThemePatch(doc.theme, sheet.theme);
  }, [doc]);
  const artwork = useIllustrationLibrary(Boolean(theme && getSkeleton(theme.skeletonId).illustrations && theme.showIllustrations !== false));

  useEffect(() => {
    if (!doc || !theme) { setState(undefined); return; }
    if (artwork) {
      setState(artwork.failed ? { doc, appearance, cacheKey, preview: null } : undefined);
      return;
    }
    try {
      const { blob, ...rest } = thumbnailCache.getOrCreate(cacheKey, appearance, () => {
        const externalImages: ThumbnailExternalImage[] = [];
        let viewBox: ThumbnailViewBox | undefined;
        const svg = serializeToSvg(doc, {
          appearance,
          measurer: getThumbnailMeasurer(),
          transparentBg: true,
          padding: 12,
          thumbnailSize: { width: 320, height: 160 },
          externalImages: "omit",
          onExternalImage: (placement) => {
            viewBox = placement.viewBox;
            externalImages.push({
              topicId: placement.topicId,
              resourceId: placement.resourceId,
              src: placement.src,
              x: placement.x,
              y: placement.y,
              width: placement.width,
              height: placement.height,
            });
          },
        });
        const palette = getThemePalette(theme, appearance);
        const paper = getThemePaper(theme);
        return {
          blob: new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
          backgroundColor: hex8ToCss(palette.canvasBg),
          backgroundImage: paper ? `url("${paper.src}")` : theme.canvasColor || palette.showGrid === false ? "none" : undefined,
          ...(externalImages.length > 0 && viewBox ? { viewBox, externalImages } : {}),
        };
      });
      const src = URL.createObjectURL(blob);
      setState({ doc, appearance, cacheKey, preview: { src, ...rest } });
      return () => URL.revokeObjectURL(src);
    } catch { setState({ doc, appearance, cacheKey, preview: null }); }
  }, [doc, theme, appearance, cacheKey, artwork]);

  useLayoutEffect(() => {
    const viewBox = preview?.viewBox;
    const img = imgRef.current;
    if (!hasExternalImages || !viewBox || !img) {
      setOverlayRect(null);
      return;
    }
    const update = () => {
      setOverlayRect(computeScaleDownRect(img.clientWidth, img.clientHeight, viewBox));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(img);
    return () => observer.disconnect();
  }, [hasExternalImages, preview?.viewBox]);

  if (!doc || !preview) {
    const unavailable = doc === null || (doc !== undefined && preview === null);
    return <span className="lm-thumb-status">{unavailable ? t.home.previewUnavailable : t.home.loadingPreview}</span>;
  }

  return (
    <>
      <img
        ref={imgRef}
        className="lm-thumb-image"
        src={preview.src}
        alt=""
        draggable={false}
        onError={() => setState((current) => current?.preview?.src === preview.src ? { ...current, preview: null } : current)}
        style={{ backgroundColor: preview.backgroundColor, backgroundImage: preview.backgroundImage,
          backgroundSize: preview.backgroundImage ? "auto" : undefined }}
      />
      {hasExternalImages && overlayRect && preview.viewBox && preview.externalImages && (
        <div className="lm-thumb-overlay-layer" aria-hidden="true">
          <div
            className="lm-thumb-overlay-stage"
            style={{
              left: overlayRect.left,
              top: overlayRect.top,
              width: overlayRect.width,
              height: overlayRect.height,
            }}
          >
            {preview.externalImages.map((item) => (
              <img
                key={`${item.topicId}:${item.resourceId}`}
                className="lm-thumb-node-image"
                src={item.src}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                draggable={false}
                style={{
                  left: `${((item.x - preview.viewBox!.x) / preview.viewBox!.width) * 100}%`,
                  top: `${((item.y - preview.viewBox!.y) / preview.viewBox!.height) * 100}%`,
                  width: `${(item.width / preview.viewBox!.width) * 100}%`,
                  height: `${(item.height / preview.viewBox!.height) * 100}%`,
                }}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).style.display = "none";
                }}
              />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
