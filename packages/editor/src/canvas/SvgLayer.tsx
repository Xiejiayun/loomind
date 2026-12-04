import React, { useId, useMemo, useRef } from "react";
import { hex8ToCss, type CameraState, type LayoutEdge, type MindmapLayoutResult } from "@loomind/core";
import { pickReadableTextColor } from "./contrast.js";

export function selectVisibleEdges(
  layout: MindmapLayoutResult,
  camera?: CameraState,
  viewportSize?: { width: number; height: number },
): LayoutEdge[] {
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
    return layout.edges;
  }
  const safeScale = Math.max(0.15, camera.scale);
  const buffer = 600 / safeScale;
  const viewMinX = -camera.x / safeScale - buffer;
  const viewMinY = -camera.y / safeScale - buffer;
  const viewMaxX = (viewportSize.width - camera.x) / safeScale + buffer;
  const viewMaxY = (viewportSize.height - camera.y) / safeScale + buffer;

  if (layout.edgeSpatialIndex) {
    return layout.edgeSpatialIndex
      .search({ minX: viewMinX, minY: viewMinY, maxX: viewMaxX, maxY: viewMaxY })
      .map((item) => item.edge);
  }

  const visible: LayoutEdge[] = [];
  for (const edge of layout.edges) {
    if (edge.bounds) {
      const b = edge.bounds;
      if (b.x + b.width >= viewMinX && b.x <= viewMaxX && b.y + b.height >= viewMinY && b.y <= viewMaxY) {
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
    const edgeMinX = Math.min(from.x, to.x);
    const edgeMinY = Math.min(from.y, to.y);
    const edgeMaxX = Math.max(from.x + from.width, to.x + to.width);
    const edgeMaxY = Math.max(from.y + from.height, to.y + to.height);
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
  selectedRelationshipId: string | null;
  selectedBoundaryId: string | null;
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
    selectedRelationshipId,
    selectedBoundaryId,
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

    const hasNeon = useMemo(() => {
      for (const node of layout.nodes.values()) {
        if (node.neonGlow) return true;
      }
      return false;
    }, [layout.nodes]);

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
        const buffer = 600 / safeScale;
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

    const relColors = useMemo(
      () => Array.from(new Set(layout.relationships.map((r) => hex8ToCss(r.color)))),
      [layout.relationships],
    );
    const markerIdForColor = (css: string) => `${markerPrefix}-rel-arrow-${relColors.indexOf(css)}`;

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
        </defs>

        {/* Boundaries */}
        <g>
          {layout.boundaries.map((b) => {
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
                      y={b.badgeBox.y + 15}
                      textAnchor="middle"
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
          {visibleEdges.map((edge) =>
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
        </g>

        {/* Summary Braces */}
        <g>
          {layout.summaries.map((s) => (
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
        <g>
          {layout.relationships.map((rel) => {
            const isSel = selectedRelationshipId === rel.id;
            const dashArray =
              rel.dash === "dashed" ? "6 4" : rel.dash === "dotted" ? "2 4" : undefined;
            return (
              <g
                key={rel.id}
                style={{ color: hex8ToCss(rel.color) }}
                className="pointer-events-auto cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectRelationship(rel.id);
                }}
              >
                {/* Invisible wider hit area */}
                <path d={rel.svgPath} fill="none" stroke="transparent" strokeWidth={12} />
                <path
                  d={rel.svgPath}
                  fill="none"
                  stroke={hex8ToCss(rel.color)}
                  strokeWidth={isSel ? rel.strokeWidth + 1 : rel.strokeWidth}
                  strokeDasharray={dashArray}
                  markerEnd={`url(#${markerIdForColor(hex8ToCss(rel.color))})`}
                />
                {rel.labelPos && rel.title && (
                  <g>
                    <rect
                      x={rel.labelPos.x - Math.max(24, rel.title.length * 6 + 8)}
                      y={rel.labelPos.y - 11}
                      width={Math.max(48, rel.title.length * 12 + 16)}
                      height={22}
                      rx={6}
                      fill="#FFFFFF"
                      stroke={hex8ToCss(rel.color)}
                      strokeWidth={1}
                    />
                    <text
                      x={rel.labelPos.x}
                      y={rel.labelPos.y + 4}
                      textAnchor="middle"
                      fontSize={11}
                      fill="#0F172A"
                    >
                      {rel.title}
                    </text>
                  </g>
                )}
                {isSel && onStartDragControl && (
                  <g>
                    <line
                      x1={rel.p0.x}
                      y1={rel.p0.y}
                      x2={rel.c1.x}
                      y2={rel.c1.y}
                      stroke="#3B82F6"
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                    <line
                      x1={rel.p3.x}
                      y1={rel.p3.y}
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
