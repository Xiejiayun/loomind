import type RBush from "rbush";
import type { MindmapRelationship } from "../model/document.js";
import type { LayoutBox, LayoutNode, LayoutRelationship, Point, SpatialItem } from "./types.js";

const r = (n: number) => Math.round(n * 10) / 10;

function centerOf(box: LayoutBox): Point {
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}

/**
 * Computes the anchor point on the perimeter of `box` along the ray from its center
 * toward `target`, inset outward by `margin` pixels so arrowheads land cleanly at the border.
 */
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

const SAMPLE_TS = [0.15, 0.3, 0.5, 0.7, 0.85];
const CANDIDATE_OFFSETS = [0, -28, 28, -56, 56, -92, 92, -136, 136];

export function routeRelationships(
  relationships: MindmapRelationship[],
  nodes: Map<string, LayoutNode>,
  spatialIndex: RBush<SpatialItem>,
  defaultColor: string,
): LayoutRelationship[] {
  const results: LayoutRelationship[] = [];

  for (const rel of relationships) {
    const from = nodes.get(rel.fromId);
    const to = nodes.get(rel.toId);
    if (!from || !to) continue;

    const fromCenter = centerOf(from.contentBox);
    const toCenter = centerOf(to.contentBox);
    const baseDx = toCenter.x - fromCenter.x;
    const baseDy = toCenter.y - fromCenter.y;
    const baseLen = Math.hypot(baseDx, baseDy) || 1;
    const baseNx = -baseDy / baseLen;
    const baseNy = baseDx / baseLen;

    let p0: Point;
    let p3: Point;
    let c1: Point;
    let c2: Point;

    if (rel.control1Offset || rel.control2Offset) {
      const hint1 = {
        x: fromCenter.x + baseDx * 0.33 + (rel.control1Offset?.dx ?? 0),
        y: fromCenter.y + baseDy * 0.33 + (rel.control1Offset?.dy ?? 0),
      };
      const hint2 = {
        x: fromCenter.x + baseDx * 0.67 + (rel.control2Offset?.dx ?? 0),
        y: fromCenter.y + baseDy * 0.67 + (rel.control2Offset?.dy ?? 0),
      };
      p0 = boxPerimeterAnchor(from.contentBox, hint1);
      p3 = boxPerimeterAnchor(to.contentBox, hint2);
      const dx = p3.x - p0.x;
      const dy = p3.y - p0.y;
      c1 = {
        x: p0.x + dx * 0.33 + (rel.control1Offset?.dx ?? 0),
        y: p0.y + dy * 0.33 + (rel.control1Offset?.dy ?? 0),
      };
      c2 = {
        x: p0.x + dx * 0.67 + (rel.control2Offset?.dx ?? 0),
        y: p0.y + dy * 0.67 + (rel.control2Offset?.dy ?? 0),
      };
    } else {
      let bestP0 = boxPerimeterAnchor(from.contentBox, toCenter);
      let bestP3 = boxPerimeterAnchor(to.contentBox, fromCenter);
      let bestC1 = { x: bestP0.x + (bestP3.x - bestP0.x) * 0.33 - baseNx * 28, y: bestP0.y + (bestP3.y - bestP0.y) * 0.33 - baseNy * 28 };
      let bestC2 = { x: bestP0.x + (bestP3.x - bestP0.x) * 0.67 - baseNx * 28, y: bestP0.y + (bestP3.y - bestP0.y) * 0.67 - baseNy * 28 };
      let bestScore = Number.POSITIVE_INFINITY;

      for (const off of CANDIDATE_OFFSETS) {
        const aimFrom = {
          x: fromCenter.x + baseDx * 0.33 + baseNx * off,
          y: fromCenter.y + baseDy * 0.33 + baseNy * off,
        };
        const aimTo = {
          x: fromCenter.x + baseDx * 0.67 + baseNx * off,
          y: fromCenter.y + baseDy * 0.67 + baseNy * off,
        };
        const tp0 = boxPerimeterAnchor(from.contentBox, aimFrom);
        const tp3 = boxPerimeterAnchor(to.contentBox, aimTo);
        const dx = tp3.x - tp0.x;
        const dy = tp3.y - tp0.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const tc1 = { x: tp0.x + dx * 0.33 + nx * off, y: tp0.y + dy * 0.33 + ny * off };
        const tc2 = { x: tp0.x + dx * 0.67 + nx * off, y: tp0.y + dy * 0.67 + ny * off };

        let hits = 0;
        for (let si = 0; si < SAMPLE_TS.length; si++) {
          const pt = evalCubic(tp0, tc1, tc2, tp3, SAMPLE_TS[si]);
          const found = spatialIndex.search({
            minX: pt.x - 5,
            minY: pt.y - 5,
            maxX: pt.x + 5,
            maxY: pt.y + 5,
          });
          for (let fi = 0; fi < found.length; fi++) {
            const id = found[fi].topicId;
            if (id !== rel.fromId && id !== rel.toId) hits += 1;
          }
        }
        // Check midpoint label clearance when relationship carries a title
        if (rel.title) {
          const mid = evalCubic(tp0, tc1, tc2, tp3, 0.5);
          const halfLabelW = Math.max(24, rel.title.length * 4 + 8);
          const labelHits = spatialIndex.search({
            minX: mid.x - halfLabelW,
            minY: mid.y - 12,
            maxX: mid.x + halfLabelW,
            maxY: mid.y + 12,
          });
          for (let fi = 0; fi < labelHits.length; fi++) {
            const id = labelHits[fi].topicId;
            if (id !== rel.fromId && id !== rel.toId) hits += 0.5;
          }
        }
        // Slight preference for moderate gentle arc over flat 0 when collision-free
        const curvePenalty = off === 0 ? 0.15 : Math.abs(off) * 0.001;
        const score = hits * 10 + curvePenalty;
        if (score < bestScore) {
          bestScore = score;
          bestP0 = tp0;
          bestP3 = tp3;
          bestC1 = tc1;
          bestC2 = tc2;
          if (hits === 0 && off !== 0) break;
        }
      }

      p0 = bestP0;
      p3 = bestP3;
      c1 = bestC1;
      c2 = bestC2;
    }

    const svgPath = `M ${r(p0.x)} ${r(p0.y)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(p3.x)} ${r(p3.y)}`;
    const mid = evalCubic(p0, c1, c2, p3, 0.5);

    results.push({
      id: rel.id,
      svgPath,
      labelPos: rel.title ? mid : undefined,
      title: rel.title,
      semanticKind: rel.semanticKind,
      arrow: rel.arrow ?? "end",
      p0: fromCenter,
      c1,
      c2,
      p3: toCenter,
      startPort: p0,
      endPort: p3,
      color: rel.style?.strokeColor ?? defaultColor,
      strokeWidth: rel.style?.strokeWidth ?? 1.8,
      dash: rel.style?.dash ?? "dashed",
    });
  }

  return results;
}
