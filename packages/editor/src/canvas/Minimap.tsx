import React, { useEffect, useMemo, useRef, useState } from "react";
import { applyThemePatch, getThemePalette, hex8ToCss, type MindmapLayoutResult } from "@loomind/core";
import { useCanvasViewport, useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";

export interface MinimapViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Maps a pointer coordinate relative to an SVG using `preserveAspectRatio="xMidYMid meet"`
 * back into world coordinates, accounting for centered letterboxing offsets.
 */
export function mapMinimapPointToWorld(
  localX: number,
  localY: number,
  svgWidth: number,
  svgHeight: number,
  viewBox: MinimapViewBox,
): { x: number; y: number } {
  const safeW = Math.max(1, svgWidth);
  const safeH = Math.max(1, svgHeight);
  const scale = Math.min(safeW / viewBox.width, safeH / viewBox.height);
  const offsetX = (safeW - viewBox.width * scale) / 2;
  const offsetY = (safeH - viewBox.height * scale) / 2;
  return {
    x: viewBox.x + (localX - offsetX) / scale,
    y: viewBox.y + (localY - offsetY) / scale,
  };
}

interface MinimapProps {
  appearance?: "dark" | "light";
  layout: MindmapLayoutResult;
  viewportRef?: React.RefObject<HTMLDivElement | null>;
}

export const Minimap: React.FC<MinimapProps> = (props) => {
  const open = useMindmapStore((s) => s.minimapOpen);
  if (!open) return null;
  return <MinimapContent {...props} />;
};

const MinimapContent: React.FC<MinimapProps> = ({ layout, appearance, viewportRef }) => {
  const doc = useMindmapStore((s) => s.doc);
  const camera = useMindmapStore((s) => s.camera);
  const setCamera = useMindmapStore((s) => s.setCamera);
  const { userMovedCameraRef } = useCanvasViewport();
  const { t } = useEditorI18n();
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null);
  const scrubbingPointerIdRef = useRef<number | null>(null);
  const dragRafRef = useRef<number>(0);
  const pendingDragRef = useRef<{ svg: SVGSVGElement; clientX: number; clientY: number } | null>(null);

  useEffect(() => () => {
    if (dragRafRef.current) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = 0;
    }
    pendingDragRef.current = null;
  }, []);

  useEffect(() => {
    const el = viewportRef?.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize((prev) =>
          prev && prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewportRef]);

  const nodeShapes = useMemo(() => {
    // For large maps (>120 topics), batch minimap rectangles by (fill, opacity) into
    // grouped SVG <path> elements so 3,000-node maps mount ~10 SVG nodes instead of 3,000 <rect>s.
    if (layout.nodes.size > 120) {
      const groups = new Map<string, { fill: string; opacity: number; parts: string[] }>();
      for (const n of layout.nodes.values()) {
        const fill = hex8ToCss(n.accentColor);
        const opacity = n.depth === 0 ? 1 : 0.75;
        const key = `${fill}|${opacity}`;
        let group = groups.get(key);
        if (!group) {
          group = { fill, opacity, parts: [] };
          groups.set(key, group);
        }
        const x = Math.round(n.contentBox.x * 10) / 10;
        const y = Math.round(n.contentBox.y * 10) / 10;
        const rw = Math.round(Math.max(8, n.contentBox.width) * 10) / 10;
        const rh = Math.round(Math.max(6, n.contentBox.height) * 10) / 10;
        group.parts.push(`M${x} ${y}h${rw}v${rh}h${-rw}Z`);
      }
      return Array.from(groups.entries()).map(([key, g]) => (
        <path
          key={key}
          data-minimap-batch={key}
          d={g.parts.join("")}
          fill={g.fill}
          opacity={g.opacity}
        />
      ));
    }
    return Array.from(layout.nodes.values()).map((n) => (
      <rect
        key={n.id}
        x={n.contentBox.x}
        y={n.contentBox.y}
        width={Math.max(8, n.contentBox.width)}
        height={Math.max(6, n.contentBox.height)}
        rx={4}
        fill={hex8ToCss(n.accentColor)}
        opacity={n.depth === 0 ? 1 : 0.75}
      />
    ));
  }, [layout.nodes]);

  const sheet = useMemo(
    () => doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0],
    [doc.sheets, doc.activeSheetId],
  );
  const palette = useMemo(
    () => getThemePalette(applyThemePatch(doc.theme, sheet.theme), appearance),
    [doc.theme, sheet.theme, appearance],
  );

  const w = 188;
  const h = 124;
  const pad = 48;
  const viewBox: MinimapViewBox = {
    x: layout.bounds.x - pad,
    y: layout.bounds.y - pad,
    width: Math.max(200, layout.bounds.width + pad * 2),
    height: Math.max(150, layout.bounds.height + pad * 2),
  };
  const scale = Math.min(w / viewBox.width, h / viewBox.height);

  const vw =
    viewportSize?.width ??
    (typeof window !== "undefined" ? window.innerWidth : 1200);
  const vh =
    viewportSize?.height ??
    (typeof window !== "undefined" ? window.innerHeight : 800);

  // Current viewport rectangle in world coordinates
  const vpX = -camera.x / camera.scale;
  const vpY = -camera.y / camera.scale;
  const vpW = vw / camera.scale;
  const vpH = vh / camera.scale;

  const centerCameraAtClientPoint = (svg: SVGSVGElement, clientX: number, clientY: number) => {
    const rect = svg.getBoundingClientRect();
    let world: { x: number; y: number };
    const ctm = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    if (ctm && typeof svg.createSVGPoint === "function") {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const mapped = pt.matrixTransform(ctm.inverse());
      world = { x: mapped.x, y: mapped.y };
    } else {
      world = mapMinimapPointToWorld(
        clientX - rect.left,
        clientY - rect.top,
        rect.width || w,
        rect.height || h,
        viewBox,
      );
    }
    const currentRect = viewportRef?.current?.getBoundingClientRect();
    const clickVw = currentRect && currentRect.width > 0 ? currentRect.width : vw;
    const clickVh = currentRect && currentRect.height > 0 ? currentRect.height : vh;
    userMovedCameraRef.current = true;
    setCamera({
      x: clickVw / 2 - world.x * camera.scale,
      y: clickVh / 2 - world.y * camera.scale,
    });
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    scrubbingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    centerCameraAtClientPoint(e.currentTarget, e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (scrubbingPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    pendingDragRef.current = { svg: e.currentTarget, clientX: e.clientX, clientY: e.clientY };
    if (!dragRafRef.current) {
      dragRafRef.current = requestAnimationFrame(() => {
        dragRafRef.current = 0;
        const pending = pendingDragRef.current;
        pendingDragRef.current = null;
        if (pending && scrubbingPointerIdRef.current !== null) {
          centerCameraAtClientPoint(pending.svg, pending.clientX, pending.clientY);
        }
      });
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<SVGSVGElement>) => {
    if (scrubbingPointerIdRef.current !== e.pointerId) return;
    scrubbingPointerIdRef.current = null;
    if (dragRafRef.current) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = 0;
    }
    if (pendingDragRef.current) {
      const pending = pendingDragRef.current;
      pendingDragRef.current = null;
      centerCameraAtClientPoint(pending.svg, pending.clientX, pending.clientY);
    }
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
  };

  return (
    <div
      className="absolute bottom-3.5 right-3.5 z-30 overflow-hidden rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-2 shadow-[0_18px_48px_rgba(0,0,0,0.34)] backdrop-blur-2xl transition-all max-sm:right-2 max-sm:bottom-14"
      data-palette-dark={palette.isDark ? "true" : "false"}
    >
      <svg
        role="img"
        aria-label={t.sheetBar.minimap}
        width={w}
        height={h}
        viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`}
        preserveAspectRatio="xMidYMid meet"
        className="block cursor-grab touch-none active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        {nodeShapes}
        {/* Live Viewport Indicator */}
        <rect
          x={vpX}
          y={vpY}
          width={vpW}
          height={vpH}
          rx={6}
          fill="rgba(59, 130, 246, 0.08)"
          stroke="#3B82F6"
          strokeWidth={Math.max(2, 1.8 / scale)}
          strokeDasharray={`${Math.max(4, 4 / scale)} ${Math.max(3, 3 / scale)}`}
        />
      </svg>
    </div>
  );
};
