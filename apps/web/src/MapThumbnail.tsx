import { useEffect, useState } from "react";
import { getThemePalette, hex8ToCss, serializeToSvg, type MindmapDocument } from "@mindmap/core";
import { DomTextMeasurer } from "@mindmap/editor/dom-measurer";
import { useI18n } from "./i18n.js";
import type { UiTheme } from "./ui.js";

export function MapThumbnail({ doc, appearance }: { doc?: MindmapDocument | null; appearance: UiTheme }) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<{ src: string; backgroundColor: string; backgroundImage?: string } | null>();
  useEffect(() => {
    if (!doc) { setPreview(undefined); return; }
    try {
      const sheet = doc.sheets.find((item) => item.id === doc.activeSheetId) ?? doc.sheets[0];
      const theme = { ...doc.theme, ...sheet.theme };
      const svg = serializeToSvg(doc, { appearance, measurer: new DomTextMeasurer(), transparentBg: true, padding: 12,
        thumbnailSize: { width: 320, height: 160 } });
      const src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
      setPreview({ src, backgroundColor: hex8ToCss(getThemePalette(theme, appearance).canvasBg), backgroundImage: theme.canvasColor ? "none" : undefined });
      return () => URL.revokeObjectURL(src);
    } catch { setPreview(null); }
  }, [doc, appearance]);

  if (!doc || !preview) {
    const unavailable = doc === null || (doc !== undefined && preview === null);
    return <span className="lm-thumb-status">{unavailable ? t.home.previewUnavailable : t.home.loadingPreview}</span>;
  }
  return <img className="lm-thumb-image" src={preview.src} alt="" draggable={false}
    onError={() => setPreview((current) => current?.src === preview.src ? null : current)}
    style={{ backgroundColor: preview.backgroundColor, backgroundImage: preview.backgroundImage }} />;
}
