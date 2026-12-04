import { useEffect, useState } from "react";
import { getThemePalette, hex8ToCss, serializeToSvg, type MindmapDocument } from "@mindmap/core";
import { DomTextMeasurer } from "@mindmap/editor/dom-measurer";
import { useI18n } from "./i18n.js";
import { thumbnailCache } from "./thumbnail-cache.js";
import type { UiTheme } from "./ui.js";

let sharedThumbnailMeasurer: DomTextMeasurer | null = null;
function getThumbnailMeasurer(): DomTextMeasurer {
  return (sharedThumbnailMeasurer ??= new DomTextMeasurer());
}

export function MapThumbnail({ doc, appearance, cacheKey }: { doc?: MindmapDocument | null; appearance: UiTheme; cacheKey?: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<{ doc: MindmapDocument; appearance: UiTheme; cacheKey?: string;
    preview: { src: string; backgroundColor: string; backgroundImage?: string } | null }>();
  const preview = state?.doc === doc && state?.appearance === appearance && state?.cacheKey === cacheKey ? state?.preview : undefined;
  useEffect(() => {
    if (!doc) { setState(undefined); return; }
    try {
      const { blob, ...colors } = thumbnailCache.getOrCreate(cacheKey, appearance, () => {
        const sheet = doc.sheets.find((item) => item.id === doc.activeSheetId) ?? doc.sheets[0];
        const theme = { ...doc.theme, ...sheet.theme };
        const svg = serializeToSvg(doc, { appearance, measurer: getThumbnailMeasurer(), transparentBg: true, padding: 12,
          thumbnailSize: { width: 320, height: 160 } });
        return { blob: new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
          backgroundColor: hex8ToCss(getThemePalette(theme, appearance).canvasBg), backgroundImage: theme.canvasColor ? "none" : undefined };
      });
      const src = URL.createObjectURL(blob);
      setState({ doc, appearance, cacheKey, preview: { src, ...colors } });
      return () => URL.revokeObjectURL(src);
    } catch { setState({ doc, appearance, cacheKey, preview: null }); }
  }, [doc, appearance, cacheKey]);

  if (!doc || !preview) {
    const unavailable = doc === null || (doc !== undefined && preview === null);
    return <span className="lm-thumb-status">{unavailable ? t.home.previewUnavailable : t.home.loadingPreview}</span>;
  }
  return <img className="lm-thumb-image" src={preview.src} alt="" draggable={false}
    onError={() => setState((current) => current?.preview?.src === preview.src ? { ...current, preview: null } : current)}
    style={{ backgroundColor: preview.backgroundColor, backgroundImage: preview.backgroundImage }} />;
}
