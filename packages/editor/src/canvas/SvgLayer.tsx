import React, { useId, useMemo, useRef } from "react";
import {
  buildBezierSvgPath,
  EDGE_LABEL_FONT_SIZE,
  EDGE_LABEL_FONT_WEIGHT,
  EDGE_LABEL_LINE_HEIGHT,
  EDGE_LABEL_MULTI_LINE_PAD_Y,
  EDGE_LABEL_SINGLE_LINE_HEIGHT,
  hex8ToCss,
  type CameraState,
  type LayoutBox,
  type LayoutEdge,
  type MindmapLayoutResult,
  type RelationshipSemanticKind,
} from "@loomind/core";
import { pickReadableTextColor } from "./contrast.js";

const SEMANTIC_KIND_ACCENT: Record<RelationshipSemanticKind, string> = {
  depends: "#2563EBFF",
  blocks: "#DC2626FF",
  supports: "#059669FF",
  contradicts: "#D97706FF",
  relates: "#64748BFF",
};

const SEMANTIC_KIND_LABEL: Record<RelationshipSemanticKind, string> = {
  depends: "depends",
  blocks: "blocks",
  supports: "supports",
  contradicts: "contradicts",
  relates: "relates",
};

function estimatePillWidth(text: string, minWidth: number, charPx: number, padPx: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    units += text.charCodeAt(i) > 0xff ? 1.55 : 1;
  }
  return Math.max(minWidth, Math.ceil(units * charPx + padPx));
}

function boxIntersectsRect(
  box: LayoutBox,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  return box.x + box.width >= minX && box.x <= maxX && box.y + box.height >= minY && box.y <= maxY;
}

function computeViewportWorldRect(
  camera?: CameraState,
  viewportSize?: { width: number; height: number },
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (
    !camera ||
    !viewportSize ||
    !Number.isFinite(camera.x) ||
    !Number.isFinite(camera.y) ||
    !Number.isFinite(camera.scale) ||
    camera.scale <= 0 ||
    viewportSize.width <= 0 ||
    viewportSize.height <= 0
  ) {
    return null;
  }
  const safeScale = Math.max(0.15, camera.scale);
  const buffer = Math.min(2400, 600 / safeScale);
  return {
    minX: -camera.x / safeScale - buffer,
    minY: -camera.y / safeScale - buffer,
    maxX: (viewportSize.width - camera.x) / safeScale + buffer,
    maxY: (viewportSize.height - camera.y) / safeScale + buffer,
  };
}

export function selectVisibleEdges(
  layout: MindmapLayoutResult,
  camera?: CameraState,
  viewportSize?: { width: number; height: number },
): LayoutEdge[] {
  const rect = computeViewportWorldRect(camera, viewportSize);
  if (!rect) {
    return layout.edges;
  }
  const { minX: viewMinX, minY: viewMinY, maxX: viewMaxX, maxY: viewMaxY } = rect;

  if (layout.edgeSpatialIndex) {
    return layout.edgeSpatialIndex
      .search({ minX: viewMinX, minY: viewMinY, maxX: viewMaxX, maxY: viewMaxY })
      .map((item) => item.edge);
  }

  const visible: LayoutEdge[] = [];
  for (const edge of layout.edges) {
    if (edge.labelBox && boxIntersectsRect(edge.labelBox, viewMinX, viewMinY, viewMaxX, viewMaxY)) {
      visible.push(edge);
      continue;
    }
    if (edge.bounds) {
      if (boxIntersectsRect(edge.bounds, viewMinX, viewMinY, viewMaxX, viewMaxY)) {
        visible.push(edge);
      }
      continue;
    }
    const from = layout.nodes.get(edge.fromId)?.box;
    const to = layout.nodes.get(edge.toId)?.box;
    if (!from || !to) {
      visible.push(edge);
      continue;
    }
    let edgeMinX = Math.min(from.x, to.x);
    let edgeMinY = Math.min(from.y, to.y);
    let edgeMaxX = Math.max(from.x + from.width, to.x + to.width);
    let edgeMaxY = Math.max(from.y + from.height, to.y + to.height);
    if (!edge.labelBox && edge.label && edge.labelPos) {
      const halfW = estimatePillWidth(edge.label, 36, 7.5, 14) / 2;
      const halfH = EDGE_LABEL_SINGLE_LINE_HEIGHT / 2;
      edgeMinX = Math.min(edgeMinX, edge.labelPos.x - halfW);
      edgeMinY = Math.min(edgeMinY, edge.labelPos.y - halfH);
      edgeMaxX = Math.max(edgeMaxX, edge.labelPos.x + halfW);
      edgeMaxY = Math.max(edgeMaxY, edge.labelPos.y + halfH);
    }
    if (edgeMaxX >= viewMinX && edgeMinX <= viewMaxX && edgeMaxY >= viewMinY && edgeMinY <= viewMaxY) {
      visible.push(edge);
    }
  }
  return visible;
}

interface SvgLayerProps {
  layout: MindmapLayoutResult;
  camera?: CameraState;
  viewportSize?: { width: number; height: number };
  isDarkCanvas?: boolean;
  canvasBgColor?: string;
  selectedRelationshipId: string | null;
  selectedBoundaryId: string | null;
  draggedSubtreeIds?: ReadonlySet<string>;
  dragGhostOffset?: { dx: number; dy: number } | null;
  onSelectRelationship: (id: string) => void;
  onSelectBoundary: (id: string) => void;
  onStartDragControl?: (
    relId: string,
    handle: "c1" | "c2",
    e: React.PointerEvent<SVGCircleElement>,
  ) => void;
}

export const SvgLayer: React.FC<SvgLayerProps> = React.memo(
  ({
    layout,
    camera,
    viewportSize,
    isDarkCanvas = false,
    canvasBgColor,
    selectedRelationshipId,
    selectedBoundaryId,
    draggedSubtreeIds,
    dragGhostOffset,
    onSelectRelationship,
    onSelectBoundary,
    onStartDragControl,
  }) => {
    const rawId = useId();
    const markerPrefix = rawId.replace(/[^A-Za-z0-9_-]/g, "");
    const pad = 400;
    const minX = layout.bounds.x - pad;
    const minY = layout.bounds.y - pad;
    const width = Math.max(800, layout.bounds.width + pad * 2);
    const height = Math.max(600, layout.bounds.height + pad * 2);

    const hasNeon = useMemo(() => Boolean(layout.nodes.values().next().value?.neonGlow), [layout.nodes]);

    const edgeCullRef = useRef<{
      layout: MindmapLayoutResult;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      edges: LayoutEdge[];
    } | null>(null);

    const visibleEdges = useMemo(() => {
      if (
        camera &&
        viewportSize &&
        Number.isFinite(camera.x) &&
        Number.isFinite(camera.y) &&
        Number.isFinite(camera.scale) &&
        camera.scale > 0 &&
        viewportSize.width > 0 &&
        viewportSize.height > 0
      ) {
        const safeScale = Math.max(0.15, camera.scale);
        const vMinX = -camera.x / safeScale;
        const vMinY = -camera.y / safeScale;
        const vMaxX = (viewportSize.width - camera.x) / safeScale;
        const vMaxY = (viewportSize.height - camera.y) / safeScale;
        const margin = 180 / safeScale;
        const prev = edgeCullRef.current;
        if (
          prev &&
          prev.layout === layout &&
          vMinX - margin >= prev.minX &&
          vMinY - margin >= prev.minY &&
          vMaxX + margin <= prev.maxX &&
          vMaxY + margin <= prev.maxY
        ) {
          return prev.edges;
        }
        const buffer = Math.min(2400, 600 / safeScale);
        const edges = selectVisibleEdges(layout, camera, viewportSize);
        edgeCullRef.current = {
          layout,
          minX: vMinX - buffer,
          minY: vMinY - buffer,
          maxX: vMaxX + buffer,
          maxY: vMaxY + buffer,
          edges,
        };
        return edges;
      }
      edgeCullRef.current = null;
      return selectVisibleEdges(layout, camera, viewportSize);
    }, [layout, camera, viewportSize]);

    const cullRectCacheRef = useRef<{
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    } | null>(null);

    const cullRect = useMemo(() => {
      if (
        camera &&
        viewportSize &&
        Number.isFinite(camera.x) &&
        Number.isFinite(camera.y) &&
        Number.isFinite(camera.scale) &&
        camera.scale > 0 &&
        viewportSize.width > 0 &&
        viewportSize.height > 0
      ) {
        const safeScale = Math.max(0.15, camera.scale);
        const vMinX = -camera.x / safeScale;
        const vMinY = -camera.y / safeScale;
        const vMaxX = (viewportSize.width - camera.x) / safeScale;
        const vMaxY = (viewportSize.height - camera.y) / safeScale;
        const margin = 180 / safeScale;
        const prev = cullRectCacheRef.current;
        if (
          prev &&
          vMinX - margin >= prev.minX &&
          vMinY - margin >= prev.minY &&
          vMaxX + margin <= prev.maxX &&
          vMaxY + margin <= prev.maxY
        ) {
          return prev;
        }
        const buffer = Math.min(2400, 600 / safeScale);
        const next = {
          minX: vMinX - buffer,
          minY: vMinY - buffer,
          maxX: vMaxX + buffer,
          maxY: vMaxY + buffer,
        };
        cullRectCacheRef.current = next;
        return next;
      }
      cullRectCacheRef.current = null;
      return computeViewportWorldRect(camera, viewportSize);
    }, [camera, viewportSize]);

    const visibleBoundaries = useMemo(() => {
      if (!cullRect || layout.boundaries.length === 0) return layout.boundaries;
      const { minX: vMinX, minY: vMinY, maxX: vMaxX, maxY: vMaxY } = cullRect;
      return layout.boundaries.filter((b) => {
        if (b.id === selectedBoundaryId) return true;
        if (b.bounds) return boxIntersectsRect(b.bounds, vMinX, vMinY, vMaxX, vMaxY);
        if (b.badgeBox && boxIntersectsRect(b.badgeBox, vMinX, vMinY, vMaxX, vMaxY)) return true;
        return !b.bounds;
      });
    }, [layout.boundaries, cullRect, selectedBoundaryId]);

    const visibleSummaries = useMemo(() => {
      if (!cullRect || layout.summaries.length === 0) return layout.summaries;
      const { minX: vMinX, minY: vMinY, maxX: vMaxX, maxY: vMaxY } = cullRect;
      return layout.summaries.filter((s) => !s.bounds || boxIntersectsRect(s.bounds, vMinX, vMinY, vMaxX, vMaxY));
    }, [layout.summaries, cullRect]);

    const visibleRelationships = useMemo(() => {
      if (!cullRect || layout.relationships.length === 0) return layout.relationships;
      const { minX: vMinX, minY: vMinY, maxX: vMaxX, maxY: vMaxY } = cullRect;
      return layout.relationships.filter((rel) => {
        if (rel.id === selectedRelationshipId) return true;
        if (rel.bounds) return boxIntersectsRect(rel.bounds, vMinX, vMinY, vMaxX, vMaxY);
        const rMinX = Math.min(rel.p0.x, rel.c1.x, rel.c2.x, rel.p3.x);
        const rMinY = Math.min(rel.p0.y, rel.c1.y, rel.c2.y, rel.p3.y);
        const rMaxX = Math.max(rel.p0.x, rel.c1.x, rel.c2.x, rel.p3.x);
        const rMaxY = Math.max(rel.p0.y, rel.c1.y, rel.c2.y, rel.p3.y);
        return rMaxX >= vMinX && rMinX <= vMaxX && rMaxY >= vMinY && rMinY <= vMaxY;
      });
    }, [layout.relationships, cullRect, selectedRelationshipId]);

    const visibleTableHeaders = useMemo(() => {
      if (!cullRect || !layout.tableHeaders?.length) return layout.tableHeaders;
      const { minX: vMinX, minY: vMinY, maxX: vMaxX, maxY: vMaxY } = cullRect;
      return layout.tableHeaders.filter((h) => boxIntersectsRect(h.box, vMinX, vMinY, vMaxX, vMaxY));
    }, [layout.tableHeaders, cullRect]);

    const visibleTableCells = useMemo(() => {
      if (!cullRect || !layout.tableCells?.length) return layout.tableCells;
      const { minX: vMinX, minY: vMinY, maxX: vMaxX, maxY: vMaxY } = cullRect;
      return layout.tableCells.filter((c) => c.value && boxIntersectsRect(c.box, vMinX, vMinY, vMaxX, vMaxY));
    }, [layout.tableCells, cullRect]);

    const { staticEdges, ghostEdges, stretchedEdge } = useMemo(() => {
      if (!dragGhostOffset || !draggedSubtreeIds || draggedSubtreeIds.size === 0) {
        return {
          staticEdges: visibleEdges,
          ghostEdges: null as LayoutEdge[] | null,
          stretchedEdge: null as LayoutEdge | null,
        };
      }
      const stat: LayoutEdge[] = [];
      const ghost: LayoutEdge[] = [];
      let incoming: LayoutEdge | null = null;
      for (let i = 0; i < visibleEdges.length; i++) {
        const edge = visibleEdges[i];
        const fromIn = draggedSubtreeIds.has(edge.fromId);
        const toIn = draggedSubtreeIds.has(edge.toId);
        if (fromIn && toIn) {
          ghost.push(edge);
        } else if (!toIn) {
          stat.push(edge);
        } else if (!incoming) {
          // Stretch the parent -> dragged-root connector live using O(1) endpoint math
          // (zero LayoutEngine.place() calls during pointermove).
          const fromNode = layout.nodes.get(edge.fromId);
          const toNode = layout.nodes.get(edge.toId);
          if (fromNode && toNode) {
            const pBox = fromNode.contentBox;
            const cBox = {
              x: toNode.contentBox.x + dragGhostOffset.dx,
              y: toNode.contentBox.y + dragGhostOffset.dy,
              width: toNode.contentBox.width,
              height: toNode.contentBox.height,
            };
            const pCx = pBox.x + pBox.width / 2;
            const pCy = pBox.y + pBox.height / 2;
            const cCx = cBox.x + cBox.width / 2;
            const cCy = cBox.y + cBox.height / 2;
            const horizontal = Math.abs(cCx - pCx) >= Math.abs(cCy - pCy) * 0.65;
            const x0 = horizontal ? (cCx >= pCx ? pBox.x + pBox.width : pBox.x) : pCx;
            const y0 = horizontal ? pCy : cCy >= pCy ? pBox.y + pBox.height : pBox.y;
            const x3 = horizontal ? (cCx >= pCx ? cBox.x : cBox.x + cBox.width) : cCx;
            const y3 = horizontal ? cCy : cCy >= pCy ? cBox.y : cBox.y + cBox.height;
            incoming = {
              ...edge,
              fillPath: undefined,
              svgPath: buildBezierSvgPath(x0, y0, x3, y3, horizontal),
            };
          }
        }
      }
      return { staticEdges: stat, ghostEdges: ghost, stretchedEdge: incoming };
    }, [visibleEdges, dragGhostOffset, draggedSubtreeIds, layout.nodes]);

    const edgeLabelBgHex = canvasBgColor ?? (isDarkCanvas ? "#0F172AFF" : "#FFFFFFFF");
    const edgeLabelBgCss = hex8ToCss(edgeLabelBgHex);
    const edgeLabelTextCss = pickReadableTextColor(edgeLabelBgHex, { dark: "#0F172A", light: "#F8FAFC" });
    const relLabelBgCss = isDarkCanvas ? "rgba(15, 23, 42, 0.88)" : "rgba(255, 255, 255, 0.92)";
    const relLabelTextCss = isDarkCanvas ? "#E2E8F0" : "#0F172A";
    const tableHeaderTextCss = pickReadableTextColor(edgeLabelBgHex, { dark: "#0F172A", light: "#F8FAFC" });
    const tableCellTextCss = pickReadableTextColor(edgeLabelBgHex, { dark: "#1E293B", light: "#E2E8F0" });
    const hasTableOverlay = Boolean(visibleTableHeaders?.length || visibleTableCells?.length);

    const { relColors, relColorIndex } = useMemo(() => {
      const colors: string[] = [];
      const index = new Map<string, number>();
      for (let i = 0; i < visibleRelationships.length; i++) {
        const css = hex8ToCss(visibleRelationships[i].color);
        if (!index.has(css)) {
          index.set(css, colors.length);
          colors.push(css);
        }
      }
      return { relColors: colors, relColorIndex: index };
    }, [visibleRelationships]);
    const markerIdForColor = (css: string) => `${markerPrefix}-rel-arrow-${relColorIndex.get(css) ?? 0}`;

  const labeledVisibleEdges = useMemo(() => {
    // At panoramic zoom-out scales (< 0.35, matching NodeLayer LOD chip threshold),
    // edge labels shrink below ~3.5px and become unreadable visual clutter + extra SVG DOM nodes.
    if (camera && Number.isFinite(camera.scale) && camera.scale > 0 && camera.scale < 0.35) {
      return [];
    }
    const result: LayoutEdge[] = [];
    for (let i = 0; i < staticEdges.length; i++) {
      const edge = staticEdges[i];
      if (edge.label && (edge.labelBox || edge.labelPos)) {
        result.push(edge);
      }
    }
    return result;
  }, [staticEdges, camera]);

    const blockedRelLabelIds = useMemo(() => {
      const blocked = new Set<string>();
      if (!layout.spatialIndex || visibleRelationships.length === 0) return blocked;
      for (let i = 0; i < visibleRelationships.length; i++) {
        const rel = visibleRelationships[i];
        const badgeText = rel.semanticKind ? SEMANTIC_KIND_LABEL[rel.semanticKind] : undefined;
        const labelText =
          rel.title && badgeText
            ? `${badgeText} · ${rel.title}`
            : rel.title ?? badgeText;
        if (!labelText) continue;
        const startAnchor = rel.startPort ?? rel.p0;
        const endAnchor = rel.endPort ?? rel.p3;
        const labelPos = rel.labelPos ?? (badgeText
          ? {
              x: 0.125 * startAnchor.x + 0.375 * rel.c1.x + 0.375 * rel.c2.x + 0.125 * endAnchor.x,
              y: 0.125 * startAnchor.y + 0.375 * rel.c1.y + 0.375 * rel.c2.y + 0.125 * endAnchor.y,
            }
          : undefined);
        if (!labelPos) continue;
        const halfW = estimatePillWidth(labelText, 44, 6.6, 16) / 2;
        const hits = layout.spatialIndex.search({
          minX: labelPos.x - halfW,
          minY: labelPos.y - 10,
          maxX: labelPos.x + halfW,
          maxY: labelPos.y + 10,
        });
        if (hits.length > 0) blocked.add(rel.id);
      }
      return blocked;
    }, [visibleRelationships, layout.spatialIndex]);

    return (
      <svg
        className="pointer-events-none absolute overflow-visible"
        style={{
          left: minX,
          top: minY,
          width,
          height,
        }}
        viewBox={`${minX} ${minY} ${width} ${height}`}
      >
        <defs>
          {relColors.map((css, idx) => (
            <marker
              key={css}
              id={`${markerPrefix}-rel-arrow-${idx}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={css} />
            </marker>
          ))}
          {visibleTableHeaders?.map((h, idx) => (
            <clipPath key={h.id} id={`${markerPrefix}-tth-${idx}`}>
              <rect
                x={h.box.x + 8}
                y={h.box.y}
                width={Math.max(12, h.box.width - 16)}
                height={h.box.height}
              />
            </clipPath>
          ))}
          {visibleTableCells?.map((c, idx) => (
            <clipPath key={c.id} id={`${markerPrefix}-ttc-${idx}`}>
              <rect
                x={c.box.x + 8}
                y={c.box.y}
                width={Math.max(12, c.box.width - 16)}
                height={c.box.height}
              />
            </clipPath>
          ))}
        </defs>

        {/* Boundaries */}
        <g>
          {visibleBoundaries.map((b) => {
            const isSel = selectedBoundaryId === b.id;
            return (
              <g
                key={b.id}
                className="pointer-events-auto cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectBoundary(b.id);
                }}
              >
                <path
                  d={b.svgPath}
                  fill={hex8ToCss(b.fillColor)}
                  stroke={hex8ToCss(b.strokeColor)}
                  strokeWidth={isSel ? 2.5 : 1.6}
                  strokeDasharray="6 4"
                />
                {b.badgeBox && b.title && (
                  <g>
                    <rect
                      x={b.badgeBox.x}
                      y={b.badgeBox.y}
                      width={b.badgeBox.width}
                      height={b.badgeBox.height}
                      rx={6}
                      fill={hex8ToCss(b.badgeColor)}
                    />
                    <text
                      x={b.badgeBox.x + b.badgeBox.width / 2}
                      y={b.badgeBox.y + b.badgeBox.height / 2}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={11}
                      fontWeight={600}
                      fill={pickReadableTextColor(b.badgeColor, { dark: "#0F172A", light: "#FFFFFF" })}
                    >
                      {b.title}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {/* Tree Edges */}
        <g
          data-layer="tree-edges"
          style={
            hasNeon && visibleEdges.length <= 120
              ? { filter: "drop-shadow(0 0 5px rgba(34, 211, 238, 0.55))" }
              : undefined
          }
        >
          {staticEdges.map((edge) =>
            edge.fillPath ? (
              <path key={edge.id} d={edge.fillPath} fill={hex8ToCss(edge.color)} />
            ) : (
              <path
                key={edge.id}
                d={edge.svgPath}
                fill="none"
                stroke={hex8ToCss(edge.color)}
                strokeWidth={edge.strokeWidth}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ),
          )}
          {stretchedEdge && (
            <path
              key={stretchedEdge.id}
              d={stretchedEdge.svgPath}
              fill="none"
              stroke={hex8ToCss(stretchedEdge.color)}
              strokeWidth={stretchedEdge.strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {ghostEdges && ghostEdges.length > 0 && dragGhostOffset && (
            ghostEdges.map((edge) =>
              edge.fillPath ? (
                <path
                  key={edge.id}
                  d={edge.fillPath}
                  fill={hex8ToCss(edge.color)}
                  transform={`translate(${dragGhostOffset.dx} ${dragGhostOffset.dy})`}
                  opacity={0.78}
                />
              ) : (
                <path
                  key={edge.id}
                  d={edge.svgPath}
                  fill="none"
                  stroke={hex8ToCss(edge.color)}
                  strokeWidth={edge.strokeWidth}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  transform={`translate(${dragGhostOffset.dx} ${dragGhostOffset.dy})`}
                  opacity={0.78}
                />
              ),
            )
          )}
          {labeledVisibleEdges.map((edge) => {
            const labelLines = edge.labelLines && edge.labelLines.length > 0 ? edge.labelLines : [edge.label!];
            const box: LayoutBox = edge.labelBox ?? (() => {
              const pillW = Math.max(...labelLines.map((line) => estimatePillWidth(line, 36, 7.5, 14)));
              const pillH =
                labelLines.length <= 1
                  ? EDGE_LABEL_SINGLE_LINE_HEIGHT
                  : labelLines.length * EDGE_LABEL_LINE_HEIGHT + EDGE_LABEL_MULTI_LINE_PAD_Y;
              return {
                x: edge.labelPos!.x - pillW / 2,
                y: edge.labelPos!.y - pillH / 2,
                width: pillW,
                height: pillH,
              };
            })();
            const cx = box.x + box.width / 2;
            const cy = box.y + box.height / 2;
            const colorCss = hex8ToCss(edge.color);
            const firstBaselineY =
              labelLines.length <= 1
                ? cy
                : cy - ((labelLines.length - 1) * EDGE_LABEL_LINE_HEIGHT) / 2;
            return (
              <g key={`label:${edge.id}`} data-edge-label={edge.id}>
                <rect
                  x={box.x}
                  y={box.y}
                  width={box.width}
                  height={box.height}
                  rx={5}
                  fill={edgeLabelBgCss}
                  stroke={colorCss}
                  strokeWidth={1}
                />
                {labelLines.length <= 1 ? (
                  <text
                    x={cx}
                    y={cy}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={EDGE_LABEL_FONT_SIZE}
                    fontWeight={EDGE_LABEL_FONT_WEIGHT}
                    fill={edgeLabelTextCss}
                  >
                    {labelLines[0]}
                  </text>
                ) : (
                  <text
                    x={cx}
                    y={firstBaselineY}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={EDGE_LABEL_FONT_SIZE}
                    fontWeight={EDGE_LABEL_FONT_WEIGHT}
                    fill={edgeLabelTextCss}
                  >
                    {labelLines.map((line, idx) => (
                      <tspan
                        key={idx}
                        x={cx}
                        dy={idx === 0 ? 0 : EDGE_LABEL_LINE_HEIGHT}
                      >
                        {line}
                      </tspan>
                    ))}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* Tree-Table Column Headers & Aligned Property Cells */}
        {hasTableOverlay && (
          <g data-layer="tree-table">
            {visibleTableHeaders?.map((h, idx) => (
              <g key={h.id} data-table-header={h.id} clipPath={`url(#${markerPrefix}-tth-${idx})`}>
                <title>{h.label}</title>
                <text
                  x={h.box.x + 12}
                  y={h.box.y + h.box.height / 2 + 4}
                  fontSize={11}
                  fontWeight={600}
                  fill={tableHeaderTextCss}
                  fillOpacity={h.kind === "property" ? 0.94 : 0.78}
                >
                  {h.label}
                </text>
              </g>
            ))}
            {visibleTableCells?.map((c, idx) =>
              c.value ? (
                <g key={c.id} data-table-cell={c.id} clipPath={`url(#${markerPrefix}-ttc-${idx})`}>
                  <title>{`${c.propertyKey}: ${c.value}`}</title>
                  <text
                    x={c.box.x + 12}
                    y={c.box.y + c.box.height / 2 + 4}
                    fontSize={11}
                    fontWeight={500}
                    fill={tableCellTextCss}
                    fillOpacity={0.9}
                  >
                    {c.value}
                  </text>
                </g>
              ) : null,
            )}
          </g>
        )}

        {/* Summary Braces */}
        <g>
          {visibleSummaries.map((s) => (
            <path
              key={s.id}
              d={s.bracePath}
              fill="none"
              stroke={hex8ToCss(s.color)}
              strokeWidth={2}
              strokeLinecap="round"
            />
          ))}
        </g>

        {/* Relationships */}
        <g data-layer="relationships">
          {visibleRelationships.map((rel) => {
            const isSel = selectedRelationshipId === rel.id;
            const dashArray =
              rel.dash === "dashed" ? "6 4" : rel.dash === "dotted" ? "2 4" : undefined;
            const colorCss = hex8ToCss(rel.color);
            const arrowMode = rel.arrow ?? "end";
            const markerUrl = `url(#${markerIdForColor(colorCss)})`;
            const markerStart = arrowMode === "both" ? markerUrl : undefined;
            const markerEnd = arrowMode === "end" || arrowMode === "both" ? markerUrl : undefined;
            const startAnchor = rel.startPort ?? rel.p0;
            const endAnchor = rel.endPort ?? rel.p3;
            const semanticAccent = rel.semanticKind ? SEMANTIC_KIND_ACCENT[rel.semanticKind] : undefined;
            const badgeText = rel.semanticKind ? SEMANTIC_KIND_LABEL[rel.semanticKind] : undefined;
            const labelText =
              rel.title && badgeText
                ? `${badgeText} · ${rel.title}`
                : rel.title ?? badgeText;
            const labelPos = rel.labelPos ?? (badgeText
              ? {
                  x: 0.125 * startAnchor.x + 0.375 * rel.c1.x + 0.375 * rel.c2.x + 0.125 * endAnchor.x,
                  y: 0.125 * startAnchor.y + 0.375 * rel.c1.y + 0.375 * rel.c2.y + 0.125 * endAnchor.y,
                }
              : undefined);
            const pillStroke = semanticAccent ? hex8ToCss(semanticAccent) : colorCss;
            const pillWidth = labelText ? estimatePillWidth(labelText, 44, 6.6, 16) : 0;
            // Avoid cluttering the canvas when a relationship label sits directly over another topic card:
            // keep it always visible when selected or when there are no overlapping topics.
            const labelBlockedByNode = !isSel && blockedRelLabelIds.has(rel.id);
            return (
              <g
                key={rel.id}
                data-relationship-id={rel.id}
                data-relationship-arrow={arrowMode}
                data-semantic-kind={rel.semanticKind}
                style={{ color: colorCss }}
                className="pointer-events-auto cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRelationship(rel.id);
                }}
              >
                {labelText && <title>{labelText}</title>}
                {/* Invisible wider hit area */}
                <path d={rel.svgPath} fill="none" stroke="transparent" strokeWidth={12} />
                <path
                  d={rel.svgPath}
                  fill="none"
                  stroke={colorCss}
                  strokeOpacity={isSel ? 1 : 0.72}
                  strokeWidth={isSel ? rel.strokeWidth + 1 : Math.min(rel.strokeWidth, 1.6)}
                  strokeDasharray={dashArray}
                  markerStart={markerStart}
                  markerEnd={markerEnd}
                />
                {labelPos && labelText && !labelBlockedByNode && (
                  <g data-relationship-label={rel.id}>
                    <rect
                      x={labelPos.x - pillWidth / 2}
                      y={labelPos.y - 10}
                      width={pillWidth}
                      height={20}
                      rx={6}
                      fill={relLabelBgCss}
                      stroke={pillStroke}
                      strokeOpacity={isSel ? 0.95 : 0.55}
                      strokeWidth={isSel ? 1.4 : 1}
                    />
                    <text
                      x={labelPos.x}
                      y={labelPos.y + 3.5}
                      textAnchor="middle"
                      fontSize={10.5}
                      fontWeight={semanticAccent ? 600 : 500}
                      fill={relLabelTextCss}
                    >
                      {labelText}
                    </text>
                  </g>
                )}
                {isSel && onStartDragControl && (
                  <g data-relationship-handles={rel.id}>
                    <line
                      x1={startAnchor.x}
                      y1={startAnchor.y}
                      x2={rel.c1.x}
                      y2={rel.c1.y}
                      stroke="#3B82F6"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <line
                      x1={endAnchor.x}
                      y1={endAnchor.y}
                      x2={rel.c2.x}
                      y2={rel.c2.y}
                      stroke="#3B82F6"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <circle
                      cx={rel.c1.x}
                      cy={rel.c1.y}
                      r={5}
                      fill="#FFFFFF"
                      stroke="#3B82F6"
                      strokeWidth={2}
                      className="cursor-grab"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onStartDragControl?.(rel.id, "c1", e);
                      }}
                    />
                    <circle
                      cx={rel.c2.x}
                      cy={rel.c2.y}
                      r={5}
                      fill="#FFFFFF"
                      stroke="#3B82F6"
                      strokeWidth={2}
                      className="cursor-grab"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onStartDragControl?.(rel.id, "c2", e);
                      }}
                    />
                  </g>
                )}
              </g>
            );
          })}
        </g>
      </svg>
    );
  },
);
SvgLayer.displayName = "SvgLayer";
