import type { TextMeasurer } from "./measurer.js";
import type { LayoutBox, LayoutEdge, LayoutNode, Point } from "./types.js";

export interface MeasuredEdgeLabel {
  width: number;
  height: number;
  lines: string[];
}

export const EDGE_LABEL_FONT_SIZE = 10;
export const EDGE_LABEL_FONT_WEIGHT = 600;
export const EDGE_LABEL_MAX_TEXT_WIDTH = 260;
export const EDGE_LABEL_MIN_WIDTH = 36;
export const EDGE_LABEL_PAD_X = 14;
export const EDGE_LABEL_SINGLE_LINE_HEIGHT = 18;
export const EDGE_LABEL_LINE_HEIGHT = 14;
export const EDGE_LABEL_MULTI_LINE_PAD_Y = 6;
export const EDGE_LABEL_CORRIDOR_X = 32;
export const EDGE_LABEL_MARGIN_X = 14;
export const EDGE_LABEL_SIBLING_GAP_Y = 8;

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function measureEdgeLabel(label: string, measurer: TextMeasurer): MeasuredEdgeLabel {
  const measured = measurer.measurePlainText(label, {
    fontSize: EDGE_LABEL_FONT_SIZE,
    fontWeight: EDGE_LABEL_FONT_WEIGHT,
    maxWidth: EDGE_LABEL_MAX_TEXT_WIDTH,
  });
  const lines = measured.lines.length > 0 ? measured.lines : [label];
  const width = Math.max(EDGE_LABEL_MIN_WIDTH, Math.ceil(measured.width) + EDGE_LABEL_PAD_X);
  const height =
    lines.length <= 1
      ? EDGE_LABEL_SINGLE_LINE_HEIGHT
      : lines.length * EDGE_LABEL_LINE_HEIGHT + EDGE_LABEL_MULTI_LINE_PAD_Y;
  return { width, height, lines };
}

export function createEdgeLabelBox(center: Point, measured: MeasuredEdgeLabel): LayoutBox {
  return {
    x: round1(center.x - measured.width / 2),
    y: round1(center.y - measured.height / 2),
    width: measured.width,
    height: measured.height,
  };
}

export function attachEdgeLabel(
  edge: LayoutEdge,
  label: string,
  measured: MeasuredEdgeLabel,
  center: Point,
): void {
  const pos: Point = { x: round1(center.x), y: round1(center.y) };
  edge.label = label;
  edge.labelPos = pos;
  edge.labelBox = createEdgeLabelBox(pos, measured);
  edge.labelLines = measured.lines;
}

export function evaluateHorizontalBezier(p0: Point, p3: Point, t: number): Point {
  const dx = (p3.x - p0.x) * 0.52;
  const x1 = p0.x + dx;
  const x2 = p3.x - dx;
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * x1 + 3 * mt * t2 * x2 + t2 * t * p3.x,
    y: (mt2 * mt + 3 * mt2 * t) * p0.y + (3 * mt * t2 + t2 * t) * p3.y,
  };
}

export function boxesIntersect(a: LayoutBox, b: LayoutBox, pad = 0): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/**
 * Deterministic per-parent vertical collision resolver for horizontal edges.
 * Ensures sibling label boxes maintain at least `minGapY` vertical separation
 * and do not collide with any nearby node boxes inside the same X corridor.
 */
export function resolveHorizontalSiblingLabelCollisions(
  items: Array<{
    edge: LayoutEdge;
    measured: MeasuredEdgeLabel;
    p0: Point;
    p3: Point;
    minCenterX: number;
    maxCenterX: number;
  }>,
  allNodes: Iterable<LayoutNode | LayoutBox>,
  minGapY = EDGE_LABEL_SIBLING_GAP_Y,
): void {
  if (items.length === 0) return;

  // Sort top-to-bottom by initial labelPos.y (tie-break by child anchor y)
  const ordered = [...items].sort((a, b) => {
    const ay = a.edge.labelPos?.y ?? a.p3.y;
    const by = b.edge.labelPos?.y ?? b.p3.y;
    return ay !== by ? ay - by : a.p3.y - b.p3.y;
  });

  // Collect only node boxes whose X range intersects the horizontal span of these labels
  let bandMinX = Infinity;
  let bandMaxX = -Infinity;
  for (const item of ordered) {
    const box = item.edge.labelBox;
    if (!box) continue;
    if (box.x < bandMinX) bandMinX = box.x;
    if (box.x + box.width > bandMaxX) bandMaxX = box.x + box.width;
  }
  const corridorNodes: LayoutBox[] = [];
  if (Number.isFinite(bandMinX)) {
    for (const n of allNodes) {
      const nb = "box" in n ? n.box : n;
      if (nb.x + nb.width + 2 > bandMinX && nb.x - 2 < bandMaxX) {
        corridorNodes.push(nb);
      }
    }
  }

  const centersY = ordered.map((item) => item.edge.labelPos!.y);
  const halfHeights = ordered.map((item) => item.measured.height / 2);

  // 1. Symmetric vertical spread pass to eliminate sibling label overlaps while staying balanced around ideal mean
  if (ordered.length > 1) {
    const idealMean = centersY.reduce((sum, y) => sum + y, 0) / ordered.length;
    let changed = false;
    for (let i = 1; i < ordered.length; i++) {
      const minY = centersY[i - 1] + halfHeights[i - 1] + halfHeights[i] + minGapY;
      if (centersY[i] < minY) {
        centersY[i] = minY;
        changed = true;
      }
    }
    if (changed) {
      const nextMean = centersY.reduce((sum, y) => sum + y, 0) / ordered.length;
      const shift = idealMean - nextMean;
      for (let i = 0; i < ordered.length; i++) {
        centersY[i] += shift;
      }
    }
  }

  // 2. Check node-box clearance for each label (e.g., an underline-mode overhang near a wide sibling below)
  if (corridorNodes.length > 0) {
    for (let i = 0; i < ordered.length; i++) {
      const item = ordered[i];
      const cx = item.edge.labelPos!.x;
      const hw = item.measured.width / 2;
      const hh = halfHeights[i];

      const overlapsAnyNode = (y: number, x = cx): boolean => {
        const cand: LayoutBox = { x: x - hw, y: y - hh, width: item.measured.width, height: item.measured.height };
        for (let k = 0; k < corridorNodes.length; k++) {
          if (boxesIntersect(cand, corridorNodes[k], 2)) return true;
        }
        return false;
      };

      if (overlapsAnyNode(centersY[i])) {
        // Try shifting X inside [minCenterX, maxCenterX] first if corridor has room
        let fixedX = cx;
        let resolved = false;
        if (item.maxCenterX > item.minCenterX + 1) {
          const candidatesX = [
            item.minCenterX,
            item.maxCenterX,
            (item.minCenterX + item.maxCenterX) / 2,
          ];
          for (const testX of candidatesX) {
            if (!overlapsAnyNode(centersY[i], testX)) {
              fixedX = testX;
              resolved = true;
              break;
            }
          }
        }
        if (resolved) {
          item.edge.labelPos = { x: round1(fixedX), y: round1(centersY[i]) };
          item.edge.labelBox = createEdgeLabelBox(item.edge.labelPos, item.measured);
          continue;
        }

        // Otherwise nudge Y up or down toward nearest clear slot respecting adjacent sibling labels
        const lowerBound =
          i > 0 ? centersY[i - 1] + halfHeights[i - 1] + hh + minGapY : -Infinity;
        const upperBound =
          i + 1 < ordered.length ? centersY[i + 1] - halfHeights[i + 1] - hh - minGapY : Infinity;

        let bestY = centersY[i];
        let bestDist = Infinity;
        for (const nb of corridorNodes) {
          const cand: LayoutBox = {
            x: cx - hw,
            y: centersY[i] - hh,
            width: item.measured.width,
            height: item.measured.height,
          };
          if (!boxesIntersect(cand, nb, 2)) continue;
          const aboveY = nb.y - hh - 4;
          const belowY = nb.y + nb.height + hh + 4;
          for (const candidateY of [aboveY, belowY]) {
            if (candidateY >= lowerBound && candidateY <= upperBound && !overlapsAnyNode(candidateY)) {
              const dist = Math.abs(candidateY - centersY[i]);
              if (dist < bestDist) {
                bestDist = dist;
                bestY = candidateY;
              }
            }
          }
        }
        if (bestDist < Infinity) {
          centersY[i] = bestY;
        } else {
          // Last resort: lift above or push below the blocking node and re-propagate sibling gap
          const blocker = corridorNodes.find((nb) =>
            boxesIntersect(
              { x: cx - hw, y: centersY[i] - hh, width: item.measured.width, height: item.measured.height },
              nb,
              2,
            ),
          );
          if (blocker) {
            const aboveY = blocker.y - hh - 4;
            const belowY = blocker.y + blocker.height + hh + 4;
            const preferAbove = Math.abs(aboveY - centersY[i]) <= Math.abs(belowY - centersY[i]);
            centersY[i] = preferAbove ? aboveY : belowY;
            if (preferAbove) {
              for (let j = i - 1; j >= 0; j--) {
                const maxPrevY = centersY[j + 1] - halfHeights[j + 1] - halfHeights[j] - minGapY;
                if (centersY[j] > maxPrevY) centersY[j] = maxPrevY;
              }
            } else {
              for (let j = i + 1; j < ordered.length; j++) {
                const minNextY = centersY[j - 1] + halfHeights[j - 1] + halfHeights[j] + minGapY;
                if (centersY[j] < minNextY) centersY[j] = minNextY;
              }
            }
          }
        }
      }
    }
  }

  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    const pos: Point = { x: round1(item.edge.labelPos!.x), y: round1(centersY[i]) };
    item.edge.labelPos = pos;
    item.edge.labelBox = createEdgeLabelBox(pos, item.measured);
  }
}
