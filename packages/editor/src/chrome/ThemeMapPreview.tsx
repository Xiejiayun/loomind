import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize, Minus, Plus } from "lucide-react";
import {
  getSvgViewBox, getThemePalette, LayoutEngine, serializeToSvg,
  type LayoutBox, type MindmapDocument, type MindmapThemeConfig, type TextMeasurer,
} from "@loomind/core";
import { canvasBackground } from "../canvas/canvas-background.js";
import { useEditorI18n } from "../i18n.js";

interface PreviewProps {
  doc: MindmapDocument;
  measurer: TextMeasurer;
  theme: MindmapThemeConfig;
  appearance?: "dark" | "light";
  original: boolean;
  onCompare: (original: boolean) => void;
  editingTopic?: string;
  onSelectTopic?: (id: string) => void;
}

interface PreviewImage {
  src: string;
  viewBox: string;
  topics: { id: string; box: LayoutBox }[];
}

export function ThemeMapPreview({ doc, measurer, theme, appearance, original, onCompare, editingTopic, onSelectTopic }: PreviewProps) {
  const { t } = useEditorI18n();
  const text = t.format.studio;
  const sheet = doc.sheets.find(item => item.id === doc.activeSheetId) ?? doc.sheets[0];
  const palette = getThemePalette(theme, appearance);
  const engine = useMemo(() => new LayoutEngine(measurer), [measurer]);
  const [image, setImage] = useState<PreviewImage | null>();
  const [inlineSvg, setInlineSvg] = useState(false);
  const [zoom, setZoom] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ left: number; top: number } | null>(null);
  const panned = useRef(false);

  useEffect(() => {
    let url: string | undefined;
    const frame = requestAnimationFrame(() => {
      try {
        const preview = { ...doc, sheets: [{ ...sheet, theme }] };
        const layout = engine.compute(preview, sheet.id, { appearance });
        const padding = 30;
        const svg = serializeToSvg(preview, {
          layout, appearance, measurer, padding,
          transparentBg: true, embedImages: true, externalImages: "omit",
        });
        const bounds = getSvgViewBox(layout.bounds, padding);
        const topics = [sheet.rootTopic, ...sheet.rootTopic.children].flatMap(({ id }) => {
          const node = layout.nodes.get(id);
          return node ? [{ id, box: node.box }] : [];
        });
        url = inlineSvg ? `data:image/svg+xml,${encodeURIComponent(svg)}`
          : URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        setImage({ src: url, viewBox: `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`, topics });
      } catch {
        setImage(null);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    };
  }, [doc, sheet, theme, appearance, engine, measurer, inlineSvg]);

  useLayoutEffect(() => {
    const area = viewport.current;
    if (!area) return;
    area.scrollLeft = (area.scrollWidth - area.clientWidth) / 2;
    area.scrollTop = (area.scrollHeight - area.clientHeight) / 2;
  }, [zoom]);

  return (
    <div className="lm-studio-canvas" style={canvasBackground(theme, palette)}>
      <div className="lm-studio-tools">
        <div className="lm-studio-segment" role="group" aria-label={text.preview}>
          <button type="button" aria-pressed={original} onClick={() => onCompare(true)}>{text.original}</button>
          <button type="button" aria-pressed={!original} onClick={() => onCompare(false)}>{text.preview}</button>
        </div>
        <div className="lm-studio-segment">
          <button type="button" disabled={zoom <= 1} title={t.cmdk.zoomOut} aria-label={t.cmdk.zoomOut}
            onClick={() => setZoom(zoom / 1.5)}><Minus size={15} /></button>
          <button type="button" title={t.cmdk.fitView} aria-label={t.cmdk.fitView} onClick={() => setZoom(1)}>
            <Maximize size={14} />
          </button>
          <button type="button" disabled={zoom >= 10} title={t.cmdk.zoomIn} aria-label={t.cmdk.zoomIn}
            onClick={() => setZoom(zoom * 1.5)}><Plus size={15} /></button>
        </div>
      </div>
      <div ref={viewport} className="lm-studio-viewport" tabIndex={zoom > 1 ? 0 : -1}
        data-zoomed={zoom > 1} role="region" aria-label={original ? text.original : text.preview}
        onPointerDown={event => {
          panned.current = false;
          if (zoom <= 1 || event.pointerType === "touch" || event.button !== 0) return;
          if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId);
          drag.current = { left: event.currentTarget.scrollLeft + event.clientX, top: event.currentTarget.scrollTop + event.clientY };
        }}
        onPointerMove={event => {
          if (!drag.current || !(event.target instanceof Element) || !event.target.hasPointerCapture(event.pointerId)) return;
          const left = drag.current.left - event.clientX;
          const top = drag.current.top - event.clientY;
          if (!panned.current && Math.hypot(left - event.currentTarget.scrollLeft, top - event.currentTarget.scrollTop) < 4) return;
          panned.current = true;
          event.currentTarget.scrollLeft = left;
          event.currentTarget.scrollTop = top;
        }}
        onLostPointerCapture={() => { drag.current = null; }}>
        {image && <div className="relative" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
          <img alt={sheet.title} draggable={false} src={image.src} className="size-full object-contain"
            onError={() => image.src.startsWith("blob:") ? setInlineSvg(true) : setImage(null)} />
          {onSelectTopic && <svg className="lm-art-overlay" viewBox={image.viewBox} aria-hidden="true">
            {image.topics.map(({ id, box }) => (
              <rect key={id} data-art-topic={id} data-selected={id === editingTopic} onClick={() => { if (!panned.current) onSelectTopic(id); }}
                x={box.x} y={box.y} width={box.width} height={box.height} rx={14} vectorEffect="non-scaling-stroke" />
            ))}
          </svg>}
        </div>}
        {image === null && <p role="alert" className="m-3 rounded-lg bg-[var(--lm-bg-surface)] p-3">{text.previewError}</p>}
      </div>
    </div>
  );
}
