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

const SEMANTIC_KIND_LABEL: Record<string, string> = {
  depends: "depends",
  blocks: "blocks",
  supports: "supports",
  contradicts: "contradicts",
  relates: "relates",
};

function estimateLabelHalfWidth(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    units +=
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef)
        ? 11
        : 6.5;
  }
  return Math.max(24, Math.ceil(units * 0.5) + 12);
}

/**
 * Exact Liang-Barsky / slab intersection test between segment AB and axis-aligned box.
 */
function segmentIntersectsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const ratio = q / p;
    if (p < 0) {
      if (ratio > t1) return false;
      if (ratio > t0) t0 = ratio;
    } else {
      if (ratio < t0) return false;
      if (ratio < t1) t1 = ratio;
    }
    return true;
  };

  return (
    clip(-dx, ax - minX) &&
    clip(dx, maxX - ax) &&
    clip(-dy, ay - minY) &&
    clip(dy, maxY - ay)
  );
}

function boxesOverlap(a: LayoutBox, b: LayoutBox, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

function computeCurveBounds(p0: Point, c1: Point, c2: Point, p3: Point, labelBox?: LayoutBox): LayoutBox {
  let minX = Math.min(p0.x, p3.x);
  let maxX = Math.max(p0.x, p3.x);
  let minY = Math.min(p0.y, p3.y);
  let maxY = Math.max(p0.y, p3.y);
  // Sample curve tightly to get true visual bounding box without control-hull bloat
  for (let i = 1; i < 12; i++) {
    const pt = evalCubic(p0, c1, c2, p3, i / 12);
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (labelBox) {
    if (labelBox.x < minX) minX = labelBox.x;
    if (labelBox.y < minY) minY = labelBox.y;
    if (labelBox.x + labelBox.width > maxX) maxX = labelBox.x + labelBox.width;
    if (labelBox.y + labelBox.height > maxY) maxY = labelBox.y + labelBox.height;
  }
  return { x: minX - 4, y: minY - 4, width: maxX - minX + 8, height: maxY - minY + 8 };
}

export function routeRelationships(
  relationships: MindmapRelationship[],
  nodes: Map<string, LayoutNode>,
  spatialIndex: RBush<SpatialItem>,
  defaultColor: string,
): LayoutRelationship[] {
  const results: LayoutRelationship[] = [];
  const placedLabelBoxes: LayoutBox[] = [];

  for (const rel of relationships) {
    const from = nodes.get(rel.fromId);
    const to = nodes.get(rel.toId);
    if (!from || !to) continue;

    const fromCenter = centerOf(from.contentBox);
    const toCenter = centerOf(to.contentBox);
    const badgeText = rel.semanticKind ? SEMANTIC_KIND_LABEL[rel.semanticKind] : undefined;
    const fullLabelText =
      rel.title && badgeText
        ? `${badgeText} · ${rel.title}`
        : rel.title ?? badgeText;
    const halfLabelW = fullLabelText ? estimateLabelHalfWidth(fullLabelText) : 0;

    let p0: Point;
    let p3: Point;
    let c1: Point;
    let c2: Point;

    // Clean self-loop arc above top-right corner when fromId === toId
    if (rel.fromId === rel.toId) {
      const b = from.contentBox;
      p0 = { x: b.x + b.width * 0.75, y: b.y - 2 };
      p3 = { x: b.x + b.width + 2, y: b.y + b.height * 0.45 };
      const loopR = Math.max(42, Math.min(84, b.height * 1.1));
      c1 = { x: p0.x + loopR * 0.25 + (rel.control1Offset?.dx ?? 0), y: p0.y - loopR + (rel.control1Offset?.dy ?? 0) };
      c2 = { x: p3.x + loopR + (rel.control2Offset?.dx ?? 0), y: p3.y - loopR * 0.45 + (rel.control2Offset?.dy ?? 0) };
    } else if (rel.control1Offset || rel.control2Offset) {
      const baseDx = toCenter.x - fromCenter.x;
      const baseDy = toCenter.y - fromCenter.y;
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
      const baseDx = toCenter.x - fromCenter.x;
      const baseDy = toCenter.y - fromCenter.y;
      const baseLen = Math.hypot(baseDx, baseDy) || 1;
      const baseNx = -baseDy / baseLen;
      const baseNy = baseDx / baseLen;

      // Distance-scaled candidate tiers: gently arched for short links, sweeping clearance for long cross-map links.
      const maxArc = Math.max(220, Math.min(540, baseLen * 0.62));
      const rawTiers = [
        Math.max(24, Math.min(44, baseLen * 0.14)),
        Math.max(48, Math.min(96, baseLen * 0.26)),
        Math.max(88, Math.min(168, baseLen * 0.4)),
        Math.max(144, Math.min(280, baseLen * 0.56)),
        maxArc,
      ];
      const tiers: number[] = [];
      for (const mag of rawTiers) {
        const rounded = Math.round(mag);
        if (tiers.length === 0 || rounded > tiers[tiers.length - 1] + 12) tiers.push(rounded);
      }

      const chordSteps = Math.max(8, Math.min(20, Math.ceil(baseLen / 56)));

      const evaluateOffset = (off: number): { hits: number; score: number; tp0: Point; tp3: Point; tc1: Point; tc2: Point } => {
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

        // Single RBush query over the candidate curve's control-hull AABB, then exact chord-vs-AABB intersection.
        const hullMinX = Math.min(tp0.x, tc1.x, tc2.x, tp3.x) - 6;
        const hullMinY = Math.min(tp0.y, tc1.y, tc2.y, tp3.y) - 6;
        const hullMaxX = Math.max(tp0.x, tc1.x, tc2.x, tp3.x) + 6;
        const hullMaxY = Math.max(tp0.y, tc1.y, tc2.y, tp3.y) + 6;
        const nearby = spatialIndex.search({ minX: hullMinX, minY: hullMinY, maxX: hullMaxX, maxY: hullMaxY });

        let hits = 0;
        if (nearby.length > 0) {
          const hitTopics = new Set<string>();
          let prev = tp0;
          for (let si = 1; si <= chordSteps; si++) {
            const cur = si === chordSteps ? tp3 : evalCubic(tp0, tc1, tc2, tp3, si / chordSteps);
            const segMinX = prev.x < cur.x ? prev.x : cur.x;
            const segMaxX = prev.x > cur.x ? prev.x : cur.x;
            const segMinY = prev.y < cur.y ? prev.y : cur.y;
            const segMaxY = prev.y > cur.y ? prev.y : cur.y;
            for (let fi = 0; fi < nearby.length; fi++) {
              const item = nearby[fi];
              if (item.topicId === rel.fromId || item.topicId === rel.toId) continue;
              if (hitTopics.has(item.topicId)) continue;
              if (segMaxX < item.minX - 4 || segMinX > item.maxX + 4 || segMaxY < item.minY - 4 || segMinY > item.maxY + 4) {
                continue;
              }
              if (segmentIntersectsBox(prev.x, prev.y, cur.x, cur.y, item.minX - 3, item.minY - 3, item.maxX + 3, item.maxY + 3)) {
                hitTopics.add(item.topicId);
                hits += 1;
              }
            }
            prev = cur;
          }
        }

        // Check midpoint label clearance against both topic boxes and previously placed relationship labels
        if (fullLabelText) {
          const mid = evalCubic(tp0, tc1, tc2, tp3, 0.5);
          const labelRect: LayoutBox = {
            x: mid.x - halfLabelW,
            y: mid.y - 11,
            width: halfLabelW * 2,
            height: 22,
          };
          const labelHits = spatialIndex.search({
            minX: labelRect.x,
            minY: labelRect.y,
            maxX: labelRect.x + labelRect.width,
            maxY: labelRect.y + labelRect.height,
          });
          hits += labelHits.length * 2;
          for (let li = 0; li < placedLabelBoxes.length; li++) {
            if (boxesOverlap(labelRect, placedLabelBoxes[li], 4)) {
              hits += 2;
            }
          }
        }

        // Slight preference for routing outward (away from dense origin center) and keeping moderate curvature
        const midPt = evalCubic(tp0, tc1, tc2, tp3, 0.5);
        const outwardBias = off === 0 ? 0.15 : Math.abs(off) * 0.0012 - Math.min(0.04, Math.hypot(midPt.x, midPt.y) * 0.00003);
        const score = hits * 10 + outwardBias;
        return { hits, score, tp0, tp3, tc1, tc2 };
      };

      // Evaluate symmetric tier pairs (+mag and -mag) together so we pick the cleaner side
      const flatRes = evaluateOffset(0);
      let bestScore = flatRes.score;
      let bestP0 = flatRes.tp0;
      let bestP3 = flatRes.tp3;
      let bestC1 = flatRes.tc1;
      let bestC2 = flatRes.tc2;

      for (let ti = 0; ti < tiers.length; ti++) {
        const mag = tiers[ti];
        const neg = evaluateOffset(-mag);
        const pos = evaluateOffset(mag);
        const better = neg.score <= pos.score ? neg : pos;
        if (better.score < bestScore) {
          bestScore = better.score;
          bestP0 = better.tp0;
          bestP3 = better.tp3;
          bestC1 = better.tc1;
          bestC2 = better.tc2;
        }
        if (better.hits === 0) break;
      }

      p0 = bestP0;
      p3 = bestP3;
      c1 = bestC1;
      c2 = bestC2;
    }

    const svgPath = `M ${r(p0.x)} ${r(p0.y)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(p3.x)} ${r(p3.y)}`;
    const mid = evalCubic(p0, c1, c2, p3, 0.5);
    let labelBox: LayoutBox | undefined;
    if (fullLabelText) {
      labelBox = {
        x: mid.x - halfLabelW,
        y: mid.y - 11,
        width: halfLabelW * 2,
        height: 22,
      };
      placedLabelBoxes.push(labelBox);
    }

    results.push({
      id: rel.id,
      svgPath,
      labelPos: fullLabelText ? mid : undefined,
      bounds: computeCurveBounds(p0, c1, c2, p3, labelBox),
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
