import type { LayoutBox, MindmapLayoutResult, Point } from "@loomind/core";

export interface RelationshipControlPreview {
  relId: string;
  handle: "c1" | "c2";
  offset: { dx: number; dy: number };
  fromId?: string;
  toId?: string;
  otherOffset?: { dx: number; dy: number };
}

const r = (n: number) => Math.round(n * 10) / 10;

function centerOf(box: LayoutBox): Point {
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}

function boxPerimeterAnchor(box: LayoutBox, target: Point, margin = 2): Point {
  const c = centerOf(box);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) {
    return { x: box.x + box.width + margin, y: c.y };
  }
  const halfW = box.width / 2 + margin;
  const halfH = box.height / 2 + margin;
  const tx = Math.abs(dx) > 1e-6 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(dy) > 1e-6 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(tx, ty);
  return {
    x: c.x + dx * scale,
    y: c.y + dy * scale,
  };
}

function evalCubic(p0: Point, c1: Point, c2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * p3.y,
  };
}

function findNodeBoxByCenter(layout: MindmapLayoutResult, center: Point): LayoutBox | undefined {
  for (const node of layout.nodes.values()) {
    const c = centerOf(node.contentBox);
    if (Math.abs(c.x - center.x) < 1e-3 && Math.abs(c.y - center.y) < 1e-3) {
      return node.contentBox;
    }
  }
  return undefined;
}

/**
 * Produces a lightweight layout view with only the dragged relationship's control point
 * updated, avoiding store dispatches, CRDT updates, and full layout recomputes during pointermove.
 * Mirrors `@loomind/core`'s perimeter port routing so live drag previews match committed layout.
 */
export function applyRelationshipControlPreview(
  layout: MindmapLayoutResult,
  preview: RelationshipControlPreview | null,
): MindmapLayoutResult {
  if (!preview) return layout;
  const idx = layout.relationships.findIndex((rel) => rel.id === preview.relId);
  if (idx === -1) return layout;
  const current = layout.relationships[idx];
  const fromCenter = current.p0;
  const toCenter = current.p3;
  const curStart = current.startPort ?? fromCenter;
  const curEnd = current.endPort ?? toCenter;
  const curDx = curEnd.x - curStart.x;
  const curDy = curEnd.y - curStart.y;

  const c1Offset =
    preview.handle === "c1"
      ? preview.offset
      : (preview.otherOffset ?? {
          dx: current.c1.x - (curStart.x + curDx * 0.33),
          dy: current.c1.y - (curStart.y + curDy * 0.33),
        });
  const c2Offset =
    preview.handle === "c2"
      ? preview.offset
      : (preview.otherOffset ?? {
          dx: current.c2.x - (curStart.x + curDx * 0.67),
          dy: current.c2.y - (curStart.y + curDy * 0.67),
        });

  const fromBox =
    (preview.fromId ? layout.nodes.get(preview.fromId)?.contentBox : undefined) ??
    findNodeBoxByCenter(layout, fromCenter);
  const toBox =
    (preview.toId ? layout.nodes.get(preview.toId)?.contentBox : undefined) ??
    findNodeBoxByCenter(layout, toCenter);

  const baseDx = toCenter.x - fromCenter.x;
  const baseDy = toCenter.y - fromCenter.y;
  const hint1: Point = {
    x: fromCenter.x + baseDx * 0.33 + c1Offset.dx,
    y: fromCenter.y + baseDy * 0.33 + c1Offset.dy,
  };
  const hint2: Point = {
    x: fromCenter.x + baseDx * 0.67 + c2Offset.dx,
    y: fromCenter.y + baseDy * 0.67 + c2Offset.dy,
  };

  const startPort = fromBox ? boxPerimeterAnchor(fromBox, hint1) : curStart;
  const endPort = toBox ? boxPerimeterAnchor(toBox, hint2) : curEnd;
  const dx = endPort.x - startPort.x;
  const dy = endPort.y - startPort.y;
  const c1: Point = {
    x: startPort.x + dx * 0.33 + c1Offset.dx,
    y: startPort.y + dy * 0.33 + c1Offset.dy,
  };
  const c2: Point = {
    x: startPort.x + dx * 0.67 + c2Offset.dx,
    y: startPort.y + dy * 0.67 + c2Offset.dy,
  };
  const svgPath = `M ${r(startPort.x)} ${r(startPort.y)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(endPort.x)} ${r(endPort.y)}`;
  const mid = evalCubic(startPort, c1, c2, endPort, 0.5);
  const nextRelationships = layout.relationships.slice();
  nextRelationships[idx] = {
    ...current,
    startPort,
    endPort,
    c1,
    c2,
    svgPath,
    labelPos: current.title ? mid : undefined,
  };
  return { ...layout, relationships: nextRelationships };
}
