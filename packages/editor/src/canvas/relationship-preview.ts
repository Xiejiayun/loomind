import type { MindmapLayoutResult, Point } from "@loomind/core";

export interface RelationshipControlPreview {
  relId: string;
  handle: "c1" | "c2";
  offset: { dx: number; dy: number };
}

const r = (n: number) => Math.round(n * 10) / 10;

function evalCubic(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * p3.y,
  };
}

/**
 * Produces a lightweight layout view with only the dragged relationship's control point
 * updated, avoiding store dispatches, CRDT updates, and full layout recomputes during pointermove.
 */
export function applyRelationshipControlPreview(
  layout: MindmapLayoutResult,
  preview: RelationshipControlPreview | null,
): MindmapLayoutResult {
  if (!preview) return layout;
  const idx = layout.relationships.findIndex((rel) => rel.id === preview.relId);
  if (idx === -1) return layout;
  const current = layout.relationships[idx];
  const dx = current.p3.x - current.p0.x;
  const dy = current.p3.y - current.p0.y;
  const c1: Point =
    preview.handle === "c1"
      ? { x: current.p0.x + dx * 0.33 + preview.offset.dx, y: current.p0.y + dy * 0.33 + preview.offset.dy }
      : current.c1;
  const c2: Point =
    preview.handle === "c2"
      ? { x: current.p0.x + dx * 0.67 + preview.offset.dx, y: current.p0.y + dy * 0.67 + preview.offset.dy }
      : current.c2;
  const svgPath = `M ${r(current.p0.x)} ${r(current.p0.y)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(current.p3.x)} ${r(current.p3.y)}`;
  const mid = evalCubic(current.p0, c1, c2, current.p3, 0.5);
  const nextRelationships = layout.relationships.slice();
  nextRelationships[idx] = {
    ...current,
    c1,
    c2,
    svgPath,
    labelPos: current.title ? mid : undefined,
  };
  return { ...layout, relationships: nextRelationships };
}
