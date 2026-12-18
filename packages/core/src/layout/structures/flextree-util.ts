import type { MindmapTopic } from "../../model/document.js";
import { getDepthToken } from "../../theme/skeletons.js";
import {
  attachEdgeLabel,
  EDGE_LABEL_CORRIDOR_X,
  EDGE_LABEL_MARGIN_X,
  EDGE_LABEL_SIBLING_GAP_Y,
  evaluateHorizontalBezier,
  resolveHorizontalSiblingLabelCollisions,
  type MeasuredEdgeLabel,
} from "../edge-label.js";
import {
  buildBezierSvgPath,
  buildElbowPath,
  buildRoughSvgPath,
  buildTaperedRibbonPath,
  fnv1aSeed,
  fnv1aSeedArrow,
} from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutEdge, LayoutNode, NodeMeasurement, Point } from "../types.js";
import { FastFlexNode, runFastFlextree } from "./flextree-fast.js";

export function unionBox(a: LayoutBox, b: LayoutBox): LayoutBox {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function anchorForSide(
  node: LayoutNode,
  side: "left" | "right" | "top" | "bottom",
): Point {
  const b = node.contentBox;
  const underlineY = Math.round((b.y + b.height - 1) * 10) / 10;
  if (side === "left") {
    return { x: b.x, y: node.underlineMode ? underlineY : b.y + b.height / 2 };
  }
  if (side === "right") {
    return { x: b.x + b.width, y: node.underlineMode ? underlineY : b.y + b.height / 2 };
  }
  if (side === "top") {
    return { x: b.x + b.width / 2, y: b.y };
  }
  return { x: b.x + b.width / 2, y: b.y + b.height };
}

function buildRootFanPath(box: LayoutBox, target: Point): string {
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
  const centerX = box.x + halfWidth;
  const centerY = box.y + halfHeight;
  const rise = (target.y - centerY) * 0.8;
  const scale = halfHeight / Math.max(halfHeight, Math.abs(rise));
  const startX = centerX + (target.x < centerX ? -halfWidth : halfWidth) * scale;
  const startY = centerY + rise * scale;
  const deltaX = target.x - startX;
  const deltaY = target.y - startY;
  const round = (value: number) => Math.round(value * 10) / 10;
  return `M ${round(startX)} ${round(startY)} C ${round(startX + deltaX * 0.22)} ${round(startY + deltaY * 0.64)}, ${round(startX + deltaX * 0.53)} ${round(target.y)}, ${round(target.x)} ${round(target.y)}`;
}

export function createStandardEdge(
  parentNode: LayoutNode,
  childNode: LayoutNode,
  p0: Point,
  p3: Point,
  ctx: LayoutBuildContext,
  opts?: { forceKind?: LayoutEdge["kind"]; verticalFirst?: boolean; busOffset?: number },
): LayoutEdge {
  const defaultKind = ctx.skeleton.defaultEdgeKind;
  const kind: LayoutEdge["kind"] =
    opts?.forceKind ?? parentNode.lineKind ??
    (defaultKind === "tapered" && parentNode.depth === 0 ? "tapered" : defaultKind === "tapered" ? "bezier" : defaultKind);

  const seed = fnv1aSeedArrow(parentNode.id, childNode.id);
  const handdrawn = ctx.theme.handdrawn;
  const dirX = p3.x >= p0.x ? 1 : -1;
  const hasBusOffset = opts?.busOffset !== undefined && !opts?.verticalFirst && Math.abs(p3.x - p0.x) > opts.busOffset + 4;
  const foldX = hasBusOffset ? p0.x + dirX * opts.busOffset! : (p0.x + p3.x) / 2;
  if (parentNode.depth === 0 && ctx.sheet.branchOrder === "clockwise" && parentNode.lineKind && !opts?.forceKind &&
      (childNode.side === "left" || childNode.side === "right")) {
    const box = parentNode.contentBox;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const dx = (kind === "fold" ? foldX : p3.x) - center.x, dy = p3.y - center.y;
    const scale = 1 / Math.max(1, Math.abs(dx) / (box.width / 2), Math.abs(dy) / (box.height / 2));
    p0 = { x: center.x + dx * scale, y: center.y + dy * scale };
  }
  let svgPath: string;
  let fillPath: string | undefined;
  const r1 = (n: number) => Math.round(n * 10) / 10;

  if (kind === "tapered") {
    // Slightly tuck endpoints into pill cards so there is never a hairline seam
    const dir = p3.x >= p0.x ? 1 : -1;
    const adjP0 = { x: p0.x - dir * 1.5, y: p0.y };
    const adjP3 = { x: p3.x + dir * 1.5, y: p3.y };
    const width = parentNode.lineWidth;
    const res = buildTaperedRibbonPath(adjP0, adjP3, width === undefined ? 7 : width * 2.5, width === undefined ? 1.8 : width * 0.6);
    svgPath = handdrawn ? buildRoughSvgPath(res.svgPath, seed) : res.svgPath;
    fillPath = !handdrawn ? res.fillPath : parentNode.lineKind === "tapered" ? buildRoughSvgPath(res.fillPath, seed, true) : undefined;
  } else {
    const fan = parentNode.depth === 0 && ctx.skeleton.fanRootEdges && !parentNode.lineKind &&
      !parentNode.underlineMode && !opts?.forceKind && !opts?.verticalFirst && !ctx.edgeLabels.has(childNode.id);
    let raw = kind === "fold"
      ? `M ${r1(p0.x)} ${r1(p0.y)} L ${r1(foldX)} ${r1(p3.y)} H ${r1(p3.x)}`
      : kind === "elbow"
        ? hasBusOffset
          ? `M ${r1(p0.x)} ${r1(p0.y)} H ${r1(foldX)} V ${r1(p3.y)} H ${r1(p3.x)}`
          : buildElbowPath(p0, p3, opts?.verticalFirst)
        : fan ? buildRootFanPath(parentNode.contentBox, p3) : buildBezierSvgPath(p0.x, p0.y, p3.x, p3.y, !opts?.verticalFirst);
    if (childNode.underlineMode && !opts?.verticalFirst) {
      const farX =
        childNode.side === "left"
          ? childNode.contentBox.x
          : childNode.contentBox.x + childNode.contentBox.width;
      raw = `${raw} H ${Math.round(farX * 10) / 10}`;
      childNode.underlineDrawnByEdge = true;
    }
    svgPath = handdrawn ? buildRoughSvgPath(raw, seed) : raw;
  }

  return {
    id: `e:${parentNode.id}->${childNode.id}`,
    fromId: parentNode.id,
    toId: childNode.id,
    kind,
    svgPath,
    fillPath,
    color: childNode.accentColor,
    strokeWidth: parentNode.lineWidth ?? (
      childNode.underlineDrawnByEdge
        ? Math.max(1.2, childNode.strokeWidth)
        : parentNode.depth === 0
          ? 2.6
          : 1.6),
    handdrawn,
    seed,
  };
}

/**
 * Lay out a one-sided horizontal tree (dir = +1 right, -1 left) using fast van der Ploeg flextree.
 * Stops flextree recursion whenever a child overrides `topic.structure`, delegating
 * that child's subtree back to `ctx.placeSubtree`.
 */
export function layoutHorizontalFlextree(
  parent: MindmapTopic,
  parentNode: LayoutNode,
  children: MindmapTopic[],
  dir: 1 | -1,
  ctx: LayoutBuildContext,
  opts?: { levelGap?: number; siblingGap?: number; skipEdges?: boolean },
): LayoutBox {
  if (children.length === 0) return parentNode.box;

  const levelGap = (opts?.levelGap ?? ctx.skeleton.levelGap) * ctx.spacingScale;
  const siblingGap = (opts?.siblingGap ?? ctx.skeleton.siblingGap) * ctx.spacingScale;
  const parentStructure = parent.structure ?? ctx.sheet.structure;
  const side: LayoutNode["side"] = dir === 1 ? "right" : "left";
  const measurements = ctx.measurements;
  const edgeLabels = ctx.edgeLabels;
  const edgeLabelSizes = ctx.edgeLabelSizes;
  const skipEdges = Boolean(opts?.skipEdges || ctx.dryRun);
  const elbowBusOffset = Math.min(18, Math.max(12, levelGap * 0.35));

  interface HorizontalFlexMeta {
    measurement: NodeMeasurement;
    customBounds?: LayoutBox;
    corridorStartOffset: number;
    corridorGap: number;
    hasLabeledChildren: boolean;
    subtreeHasLabeledCorridor: boolean;
  }

  const isCustomStructure = (t: MindmapTopic): boolean =>
    Boolean(
      !t.collapsed &&
      t.children.length > 0 &&
      t.structure &&
      t.structure !== parentStructure &&
      (parentStructure === "brace" || (t.structure !== "logic" && t.structure !== "mindmap")),
    );

  const isTopicUnderline = (t: MindmapTopic): boolean => {
    const depth = ctx.stats.get(t.id)?.depth ?? 2;
    const token = getDepthToken(ctx.skeleton, depth);
    const shape = t.shape && t.shape !== "auto" ? t.shape : token.shape;
    return shape === "underline" || (t.shape === undefined && token.underlineMode);
  };

  const resolveEdgeKindForParent = (t: MindmapTopic): LayoutEdge["kind"] => {
    const defaultKind = ctx.skeleton.defaultEdgeKind;
    const lineKind = t.style?.lineKind;
    if (lineKind) return lineKind;
    const depth = ctx.stats.get(t.id)?.depth ?? 2;
    return defaultKind === "tapered" && depth === 0 ? "tapered" : defaultKind === "tapered" ? "bezier" : defaultKind;
  };

  const hasEdgeLabels = !skipEdges && edgeLabelSizes.size > 0;
  const statsMap = ctx.stats;
  const parentKindDefault = resolveEdgeKindForParent(parent);

  // Measure any custom-structure subtree once so flextree allocates its true bounding box.
  const buildFlex = (
    t: MindmapTopic,
    isRoot: boolean,
    parentFlex: FastFlexNode<MindmapTopic, HorizontalFlexMeta> | null,
    parentHasMultiCurveLabels: boolean,
    parentMaxLabelH: number,
  ): FastFlexNode<MindmapTopic, HorizontalFlexMeta> => {
    const m = measurements.get(t.id)!;
    const custom = !isRoot && isCustomStructure(t);
    const customBounds = custom ? ctx.measureSubtree(t, side, t.structure!) : undefined;
    const visibleKids = isRoot ? children : (!custom && !t.collapsed ? t.children : []);

    let maxChildLabelW = 0;
    let maxChildLabelH = 0;
    let labeledChildCount = 0;
    let outgoingLevelGap = isRoot && parentNode.depth === 0 && opts?.levelGap === undefined && ctx.skeleton.rootLevelGap !== undefined
      ? ctx.skeleton.rootLevelGap * ctx.spacingScale
      : levelGap;
    let passMultiCurveLabels = false;
    const ownHeight = customBounds ? customBounds.height : m.height;
    let xSize = ownHeight + siblingGap;

    if (hasEdgeLabels) {
      if (visibleKids.length > 0) {
        for (let i = 0; i < visibleKids.length; i++) {
          const ls = edgeLabelSizes.get(visibleKids[i].id);
          if (!ls) continue;
          labeledChildCount += 1;
          if (ls.width > maxChildLabelW) maxChildLabelW = ls.width;
          if (ls.height > maxChildLabelH) maxChildLabelH = ls.height;
        }
      }

      const parentKind = isRoot ? parentKindDefault : resolveEdgeKindForParent(t);
      const usesBus = parentKind === "elbow" || parentKind === "fold";
      if (maxChildLabelW > 0) {
        const corridorMin = usesBus
          ? elbowBusOffset + maxChildLabelW + 24
          : maxChildLabelW + EDGE_LABEL_CORRIDOR_X;
        outgoingLevelGap = Math.max(outgoingLevelGap, corridorMin);
      }

      // For bezier/tapered parents with >=2 labeled children, curve midpoints compress Y separation by ~50%
      // (or ~65% toward child). Reserve enough sibling slot height so adjacent label pills always clear cleanly.
      if (!isRoot && parentHasMultiCurveLabels) {
        const ownLabel = edgeLabelSizes.get(t.id);
        const refH = ownLabel ? ownLabel.height : parentMaxLabelH;
        const minSlotForLabels = Math.ceil((refH + EDGE_LABEL_SIBLING_GAP_Y) * 1.9);
        if (xSize < minSlotForLabels) xSize = minSlotForLabels;
      }

      // If an underline-mode node has a labeled child whose label sits centered near y = bottom - 1
      // (protruding ~halfLabelH below the node's own bottom), pad its vertical slot so a wider sibling
      // below it in compact spacing never overlaps the protruding label pill.
      if (!isRoot && maxChildLabelH > 0 && isTopicUnderline(t)) {
        const overhang = Math.ceil(maxChildLabelH / 2) + 8;
        if (xSize < ownHeight + overhang * 2) {
          xSize = ownHeight + overhang * 2;
        }
      }

      // Also ensure the vertical slot covers any edge label attached to this child's incoming edge
      // (including tall wrapped multi-line labels or underline-mode overhang below the child's bottom edge)
      // so adjacent cousins in a neighboring branch column cannot tuck into the label's vertical span.
      const ownLabel = !isRoot ? edgeLabelSizes.get(t.id) : undefined;
      if (ownLabel) {
        const minForOwnLabel = ownLabel.height + siblingGap + 6;
        if (xSize < minForOwnLabel) xSize = minForOwnLabel;
        if (isTopicUnderline(t)) {
          const overhang = Math.ceil(ownLabel.height / 2) + 8;
          if (xSize < ownHeight + overhang * 2) {
            xSize = ownHeight + overhang * 2;
          }
        }
      }
      passMultiCurveLabels = !usesBus && labeledChildCount >= 2;
    }

    const ySize = (customBounds ? customBounds.width : m.width) + outgoingLevelGap;
    const node = new FastFlexNode<MindmapTopic, HorizontalFlexMeta>(t, xSize, ySize, {
      measurement: m,
      customBounds,
      corridorStartOffset: customBounds ? customBounds.width : m.width,
      corridorGap: outgoingLevelGap,
      hasLabeledChildren: maxChildLabelW > 0,
      subtreeHasLabeledCorridor: maxChildLabelW > 0,
    });
    node.parent = parentFlex;

    if (visibleKids.length > 0) {
      const len = visibleKids.length;
      const kids = new Array<FastFlexNode<MindmapTopic, HorizontalFlexMeta>>(len);
      for (let i = 0; i < len; i++) {
        const kidNode = buildFlex(visibleKids[i], false, node, passMultiCurveLabels, maxChildLabelH);
        kids[i] = kidNode;
        if (kidNode.meta.subtreeHasLabeledCorridor) {
          node.meta.subtreeHasLabeledCorridor = true;
        }
      }
      node.children = kids;
    }
    return node;
  };

  const treeRoot = buildFlex(parent, true, null, false, 0);
  const isClockwiseRoot = ctx.sheet.branchOrder === "clockwise" && parentNode.depth === 0;
  let spacingFn: ((a: MindmapTopic, b: MindmapTopic) => number) | undefined;
  let rootChildGap = 0;
  if (isClockwiseRoot) {
    const branchClearance = new Map<number, number>();
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      branchClearance.set(statsMap.get(child.id)!.branchIndex, Math.min(56, measurements.get(child.id)!.height));
    }
    spacingFn = (first, second) => {
      const left = statsMap.get(first.id)!.branchIndex;
      const right = statsMap.get(second.id)!.branchIndex;
      return left === right ? 0 : ((branchClearance.get(left) ?? 0) + (branchClearance.get(right) ?? 0)) / 2;
    };
  } else if (parentNode.depth === 0 && children.length > 1) {
    // Give distinct depth-1 main branches gentle visual breathing room via zero-overhead
    // scalar rootChildGap in flextree (avoids per-comparison callback & Map lookups).
    rootChildGap = ctx.skeleton.rootBranchGap === undefined || opts?.siblingGap !== undefined
      ? Math.round(siblingGap * 0.75)
      : ctx.skeleton.rootBranchGap * ctx.spacingScale;
  }

  runFastFlextree(treeRoot, spacingFn, rootChildGap);

  // When a subtree has a widened outgoing edge-label corridor, an adjacent sibling's shallower
  // children can overlap that corridor in the depth axis (y) and tuck vertically into the fan
  // space between the parent and its outer children (since flextree only tracks the parent's own
  // height `xSize` across the corridor span, not the vertical envelope of the outgoing edge labels).
  // Use monotonic y-sorted sweep intervals to detect corridor collisions in O((U + L) log(U + L))
  // instead of O(N^2) pairwise scanning across all descendants.
  if (!skipEdges && edgeLabelSizes.size > 0 && treeRoot.meta.subtreeHasLabeledCorridor) {
    interface SubtreeSpan {
      yStart: number;
      yEnd: number;
      xMin: number;
      xMax: number;
    }
    const collectSpans = (
      flex: FastFlexNode<MindmapTopic, HorizontalFlexMeta>,
      outNodes: SubtreeSpan[],
      outCorridors: SubtreeSpan[],
    ) => {
      const ownW = flex.meta.corridorStartOffset;
      outNodes.push({
        yStart: flex.y,
        yEnd: flex.y + ownW,
        xMin: flex.x - flex.xSize * 0.5,
        xMax: flex.x + flex.xSize * 0.5,
      });
      if (flex.children && flex.children.length > 0) {
        if (flex.meta.hasLabeledChildren) {
          let cMinX = Infinity;
          let cMaxX = -Infinity;
          for (let i = 0; i < flex.children.length; i++) {
            const kid = flex.children[i];
            const ls = edgeLabelSizes.get(kid.data.id);
            if (!ls) continue;
            // Label center lies between parent.x and kid.x (typically t=0.5..0.58 for curves, or kid.x for elbow/fold)
            const lo = Math.min(flex.x, kid.x) - ls.height * 0.5 - 6;
            const hi = Math.max(flex.x, kid.x) + ls.height * 0.5 + 6;
            if (lo < cMinX) cMinX = lo;
            if (hi > cMaxX) cMaxX = hi;
          }
          if (cMinX < cMaxX) {
            outCorridors.push({
              yStart: flex.y + ownW,
              yEnd: flex.y + flex.ySize,
              xMin: cMinX,
              xMax: cMaxX,
            });
          }
        }
        for (let i = 0; i < flex.children.length; i++) {
          collectSpans(flex.children[i], outNodes, outCorridors);
        }
      }
    };
    const shiftSubtreeX = (flex: FastFlexNode<MindmapTopic, HorizontalFlexMeta>, dx: number) => {
      flex.x += dx;
      if (flex.children) {
        for (let i = 0; i < flex.children.length; i++) shiftSubtreeX(flex.children[i], dx);
      }
    };
    // Build a compact bottom-envelope (maximum xMax per disjoint y-interval) from a list of spans
    // in O(K log K), then query a sorted list of lower spans in O(U + L) linear sweep time!
    interface YEnvelopeSeg {
      yStart: number;
      yEnd: number;
      maxX: number;
    }
    const buildBottomEnvelope = (spans: SubtreeSpan[]): YEnvelopeSeg[] => {
      if (spans.length === 0) return [];
      const coords = new Array<number>(spans.length * 2);
      for (let i = 0; i < spans.length; i++) {
        coords[i * 2] = spans[i].yStart;
        coords[i * 2 + 1] = spans[i].yEnd;
      }
      coords.sort((a, b) => a - b);
      // Deduplicate coordinates
      let uniqLen = 0;
      for (let i = 0; i < coords.length; i++) {
        if (uniqLen === 0 || coords[i] !== coords[uniqLen - 1]) {
          coords[uniqLen++] = coords[i];
        }
      }
      if (uniqLen < 2) return [];
      const bucketCount = uniqLen - 1;
      const bucketMax = new Float64Array(bucketCount);
      bucketMax.fill(-Infinity);
      // Binary search helper for coordinate index
      const findIdx = (val: number): number => {
        let lo = 0;
        let hi = uniqLen - 1;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (coords[mid] < val) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      // For each span, update covered elementary intervals (typically 1-4 intervals per span)
      for (let i = 0; i < spans.length; i++) {
        const s = spans[i];
        const from = findIdx(s.yStart);
        const to = findIdx(s.yEnd);
        for (let b = from; b < to; b++) {
          if (s.xMax > bucketMax[b]) bucketMax[b] = s.xMax;
        }
      }
      const segs: YEnvelopeSeg[] = [];
      for (let b = 0; b < bucketCount; b++) {
        const mx = bucketMax[b];
        if (mx === -Infinity) continue;
        const prev = segs.length > 0 ? segs[segs.length - 1] : undefined;
        if (prev && prev.yEnd === coords[b] && prev.maxX === mx) {
          prev.yEnd = coords[b + 1];
        } else {
          segs.push({ yStart: coords[b], yEnd: coords[b + 1], maxX: mx });
        }
      }
      return segs;
    };
    const computeOverlapAgainstEnvelope = (env: YEnvelopeSeg[], lowerSorted: SubtreeSpan[]): number => {
      if (env.length === 0 || lowerSorted.length === 0) return 0;
      let needed = 0;
      let ei = 0;
      for (let li = 0; li < lowerSorted.length; li++) {
        const l = lowerSorted[li];
        while (ei < env.length && env[ei].yEnd <= l.yStart) ei += 1;
        let k = ei;
        while (k < env.length && env[k].yStart < l.yEnd) {
          const overlap = env[k].maxX - l.xMin + 8;
          if (overlap > needed) needed = overlap;
          k += 1;
        }
      }
      return needed;
    };
    const separateCorridorSiblings = (flex: FastFlexNode<MindmapTopic, HorizontalFlexMeta>) => {
      if (!flex.meta.subtreeHasLabeledCorridor) return;
      const kids = flex.children;
      if (!kids || kids.length === 0) return;
      for (let i = 0; i < kids.length; i++) separateCorridorSiblings(kids[i]);
      if (kids.length < 2) return;

      // Only collect full node/corridor spans for sibling groups that actually contain a corridor.
      let anyCorridorSibling = false;
      for (let i = 0; i < kids.length; i++) {
        if (kids[i].meta.subtreeHasLabeledCorridor) {
          anyCorridorSibling = true;
          break;
        }
      }
      if (!anyCorridorSibling) return;

      // Maintain compact bottom envelopes instead of unbounded arrays so checking N siblings is O(N log N)
      // instead of O(N^2) cumulative growth.
      const prevNodeSpans: SubtreeSpan[] = [];
      const prevCorridorSpans: SubtreeSpan[] = [];
      collectSpans(kids[0], prevNodeSpans, prevCorridorSpans);
      let prevNodeEnv = buildBottomEnvelope(prevNodeSpans);
      let prevCorridorEnv = buildBottomEnvelope(prevCorridorSpans);

      const mergeEnvelopeWithSpans = (base: YEnvelopeSeg[], added: SubtreeSpan[]): YEnvelopeSeg[] => {
        if (added.length === 0) return base;
        if (base.length === 0) return buildBottomEnvelope(added);
        const combined = new Array<SubtreeSpan>(base.length + added.length);
        for (let i = 0; i < base.length; i++) {
          combined[i] = { yStart: base[i].yStart, yEnd: base[i].yEnd, xMin: 0, xMax: base[i].maxX };
        }
        for (let i = 0; i < added.length; i++) combined[base.length + i] = added[i];
        return buildBottomEnvelope(combined);
      };

      let totalShift = 0;
      for (let i = 1; i < kids.length; i++) {
        const curNodes: SubtreeSpan[] = [];
        const curCorridors: SubtreeSpan[] = [];
        collectSpans(kids[i], curNodes, curCorridors);
        if (curNodes.length > 1) curNodes.sort((a, b) => a.yStart - b.yStart);
        if (curCorridors.length > 1) curCorridors.sort((a, b) => a.yStart - b.yStart);

        let needed = 0;
        if (prevCorridorEnv.length > 0) {
          const n1 = computeOverlapAgainstEnvelope(prevCorridorEnv, curNodes);
          if (n1 > needed) needed = n1;
          const n3 = computeOverlapAgainstEnvelope(prevCorridorEnv, curCorridors);
          if (n3 > needed) needed = n3;
        }
        if (curCorridors.length > 0 && prevNodeEnv.length > 0) {
          const n2 = computeOverlapAgainstEnvelope(prevNodeEnv, curCorridors);
          if (n2 > needed) needed = n2;
        }

        if (needed > 0) {
          shiftSubtreeX(kids[i], needed);
          totalShift += needed;
          for (let k = 0; k < curNodes.length; k++) {
            curNodes[k].xMin += needed;
            curNodes[k].xMax += needed;
          }
          for (let k = 0; k < curCorridors.length; k++) {
            curCorridors[k].xMin += needed;
            curCorridors[k].xMax += needed;
          }
        }
        prevNodeEnv = mergeEnvelopeWithSpans(prevNodeEnv, curNodes);
        prevCorridorEnv = mergeEnvelopeWithSpans(prevCorridorEnv, curCorridors);
      }

      // Re-center parent vertically over its adjusted children span
      if (totalShift > 0) {
        const first = kids[0];
        const last = kids[kids.length - 1];
        flex.x = (first.x - first.xSize * 0.5 + last.x + last.xSize * 0.5) * 0.5;
      }
    };
    separateCorridorSiblings(treeRoot);
  }

  // Align flextree root with parentNode.box
  const parentBoxX = parentNode.box.x;
  const parentBoxRight = parentBoxX + parentNode.box.width;
  const rootCenterY = parentNode.box.y + parentNode.box.height * 0.5;
  const offsetY = rootCenterY - treeRoot.x;

  let minX = parentBoxX;
  let minY = parentNode.box.y;
  let maxX = parentBoxRight;
  let maxY = parentNode.box.y + parentNode.box.height;

  const useSharedElbowBus = !skipEdges && ctx.skeleton.defaultEdgeKind === "elbow" && !ctx.theme.topicStyles && !parentNode.lineKind;
  const elbowGroups = useSharedElbowBus ? new Map<string, { pNode: LayoutNode; children: LayoutNode[] }>() : null;

  const recordElbow = (pNode: LayoutNode, cNode: LayoutNode) => {
    let group = elbowGroups!.get(pNode.id);
    if (!group) {
      group = { pNode, children: [] };
      elbowGroups!.set(pNode.id, group);
    }
    group.children.push(cNode);
  };

  const pSide: "right" | "left" = dir === 1 ? "right" : "left";
  const cSide: "left" | "right" = dir === 1 ? "left" : "right";
  const nodesMap = ctx.nodes;
  const edgesArr = ctx.edges;
  const defaultEdgeKind = ctx.skeleton.defaultEdgeKind;
  const handdrawn = ctx.theme.handdrawn;

  interface PendingCurveLabel {
    edge: LayoutEdge;
    measured: MeasuredEdgeLabel;
    p0: Point;
    p3: Point;
    minCenterX: number;
    maxCenterX: number;
  }
  const curveLabelGroups = edgeLabelSizes.size > 0 && !skipEdges
    ? new Map<string, PendingCurveLabel[]>()
    : null;

  const attachHorizontalEdgeLabel = (
    edge: LayoutEdge,
    pNode: LayoutNode,
    cNode: LayoutNode,
    p0: Point,
    p3: Point,
    busX?: number,
  ) => {
    if (!curveLabelGroups) return;
    const label = edgeLabels.get(cNode.id);
    const measured = edgeLabelSizes.get(cNode.id);
    if (!label || !measured) return;

    const gapLeft = Math.min(p0.x, p3.x);
    const gapRight = Math.max(p0.x, p3.x);
    const corridorSpan = gapRight - gapLeft;
    const halfW = measured.width / 2;
    const marginX = Math.min(EDGE_LABEL_MARGIN_X, Math.max(0, (corridorSpan - measured.width) / 2));
    const minCenterX = gapLeft + halfW + marginX;
    const maxCenterX = gapRight - halfW - marginX;
    const clampX = (x: number) =>
      minCenterX <= maxCenterX ? Math.max(minCenterX, Math.min(maxCenterX, x)) : (gapLeft + gapRight) / 2;

    if (busX !== undefined && (edge.kind === "elbow" || edge.kind === "fold")) {
      const segMinX = Math.min(busX, p3.x);
      const segMaxX = Math.max(busX, p3.x);
      const segSpan = segMaxX - segMinX;
      const segMargin = Math.min(10, Math.max(0, (segSpan - measured.width) / 2));
      const segMinCenter = segMinX + halfW + segMargin;
      const segMaxCenter = segMaxX - halfW - segMargin;
      const centerX =
        segMinCenter <= segMaxCenter
          ? (segMinX + segMaxX) / 2
          : clampX((gapLeft + gapRight) / 2);
      attachEdgeLabel(edge, label, measured, { x: centerX, y: p3.y });
      let group = curveLabelGroups.get(pNode.id);
      if (!group) {
        group = [];
        curveLabelGroups.set(pNode.id, group);
      }
      group.push({
        edge,
        measured,
        p0,
        p3,
        minCenterX: segMinCenter <= segMaxCenter ? segMinCenter : minCenterX,
        maxCenterX: segMinCenter <= segMaxCenter ? segMaxCenter : maxCenterX,
      });
      return;
    }

    // Evaluate along the actual cubic Bezier curve slightly toward the child (t = 0.58)
    // when the corridor has slack so sibling fan labels separate cleanly while keeping
    // generous clearance from both parent and child cards.
    const pt = evaluateHorizontalBezier(p0, p3, 0.56);
    const cx = clampX(pt.x);
    // Re-match curve Y at clamped X if clamping shifted X back near midpoint
    const midX = (p0.x + p3.x) / 2;
    const cy =
      Math.abs(cx - pt.x) > 1 && Math.abs(pt.x - midX) > 0.5
        ? evaluateHorizontalBezier(p0, p3, 0.5 + 0.06 * ((cx - midX) / (pt.x - midX))).y
        : pt.y;
    attachEdgeLabel(edge, label, measured, { x: cx, y: cy });
    let group = curveLabelGroups.get(pNode.id);
    if (!group) {
      group = [];
      curveLabelGroups.set(pNode.id, group);
    }
    group.push({ edge, measured, p0, p3, minCenterX, maxCenterX });
  };

  const pushFastHorizontalEdge = (pNode: LayoutNode, cNode: LayoutNode, parentHasLabeledChild: boolean) => {
    const pb = pNode.contentBox;
    const cb = cNode.contentBox;
    const p0x = dir === 1 ? pb.x + pb.width : pb.x;
    const p0y = pNode.underlineMode ? Math.round((pb.y + pb.height - 1) * 10) / 10 : pb.y + pb.height * 0.5;
    const p3x = dir === 1 ? cb.x : cb.x + cb.width;
    const p3y = cNode.underlineMode ? Math.round((cb.y + cb.height - 1) * 10) / 10 : cb.y + cb.height * 0.5;
    const kind: LayoutEdge["kind"] =
      pNode.lineKind ??
      (defaultEdgeKind === "tapered" && pNode.depth === 0 ? "tapered" : defaultEdgeKind === "tapered" ? "bezier" : defaultEdgeKind);

    if (kind === "bezier" && !handdrawn && !(pNode.depth === 0 && (ctx.skeleton.fanRootEdges || (isClockwiseRoot && pNode.lineKind)))) {
      let svgPath = buildBezierSvgPath(p0x, p0y, p3x, p3y, true);
      if (cNode.underlineMode) {
        const farX = cNode.side === "left" ? cb.x : cb.x + cb.width;
        svgPath = `${svgPath} H ${Math.round(farX * 10) / 10}`;
        cNode.underlineDrawnByEdge = true;
      }
      // Compute edge bounds inline during placement so Stage 5 avoids 2x Map.get() lookups per edge
      const pBox = pNode.box;
      const cBox = cNode.box;
      const fRight = pBox.x + pBox.width;
      const tRight = cBox.x + cBox.width;
      const fBot = pBox.y + pBox.height;
      const tBot = cBox.y + cBox.height;
      const bMinX = pBox.x < cBox.x ? pBox.x : cBox.x;
      const bMinY = pBox.y < cBox.y ? pBox.y : cBox.y;
      const bMaxX = fRight > tRight ? fRight : tRight;
      const bMaxY = fBot > tBot ? fBot : tBot;
      const edge: LayoutEdge = {
        id: `e:${pNode.id}->${cNode.id}`,
        fromId: pNode.id,
        toId: cNode.id,
        kind: "bezier",
        svgPath,
        fillPath: undefined,
        bounds: { x: bMinX, y: bMinY, width: bMaxX - bMinX, height: bMaxY - bMinY },
        color: cNode.accentColor,
        strokeWidth: pNode.lineWidth ?? (cNode.underlineDrawnByEdge ? Math.max(1.2, cNode.strokeWidth) : pNode.depth === 0 ? 2.6 : 1.6),
        handdrawn: false,
        seed: fnv1aSeedArrow(pNode.id, cNode.id),
      };
      edgesArr.push(edge);
      if (curveLabelGroups) {
        attachHorizontalEdgeLabel(edge, pNode, cNode, { x: p0x, y: p0y }, { x: p3x, y: p3y });
      }
      return;
    }

    const useBus = parentHasLabeledChild && (kind === "elbow" || kind === "fold");
    const edge = createStandardEdge(
      pNode,
      cNode,
      { x: p0x, y: p0y },
      { x: p3x, y: p3y },
      ctx,
      useBus ? { busOffset: elbowBusOffset } : undefined,
    );
    edgesArr.push(edge);
    if (curveLabelGroups) {
      const dirX = p3x >= p0x ? 1 : -1;
      const busX = useBus && Math.abs(p3x - p0x) > elbowBusOffset + 4 ? p0x + dirX * elbowBusOffset : undefined;
      attachHorizontalEdgeLabel(edge, pNode, cNode, { x: p0x, y: p0y }, { x: p3x, y: p3y }, busX);
    }
  };

  const placeChildren = (flexParent: FastFlexNode<MindmapTopic, HorizontalFlexMeta>, pNode: LayoutNode) => {
    const kids = flexParent.children;
    if (kids === null) return;
    let parentHasLabeledChild = false;
    if (edgeLabelSizes.size > 0) {
      for (let i = 0; i < kids.length; i++) {
        if (edgeLabelSizes.has(kids[i].data.id)) {
          parentHasLabeledChild = true;
          break;
        }
      }
    }
    for (let i = 0; i < kids.length; i++) {
      const node = kids[i];
      const t = node.data;
      const m = node.meta.measurement;
      const customBounds = node.meta.customBounds;

      if (customBounds) {
        const slotMinX = dir === 1 ? parentBoxX + node.y : parentBoxRight - node.y - customBounds.width;
        const slotMinY = node.x + offsetY - customBounds.height * 0.5;
        const originX = slotMinX - customBounds.x;
        const originY = slotMinY - customBounds.y;
        const subBox = ctx.placeSubtree(t, originX, originY, side, t.structure!);
        const cNode = nodesMap.get(t.id)!;
        if (subBox.x < minX) minX = subBox.x;
        if (subBox.y < minY) minY = subBox.y;
        if (subBox.x + subBox.width > maxX) maxX = subBox.x + subBox.width;
        if (subBox.y + subBox.height > maxY) maxY = subBox.y + subBox.height;
        if (!skipEdges) {
          if (useSharedElbowBus) {
            recordElbow(pNode, cNode);
          } else {
            const p0 = anchorForSide(pNode, pSide);
            const p3 = anchorForSide(cNode, cSide);
            const kind =
              pNode.lineKind ??
              (defaultEdgeKind === "tapered" && pNode.depth === 0 ? "tapered" : defaultEdgeKind === "tapered" ? "bezier" : defaultEdgeKind);
            const useBus = parentHasLabeledChild && (kind === "elbow" || kind === "fold");
            const edge = createStandardEdge(pNode, cNode, p0, p3, ctx, useBus ? { busOffset: elbowBusOffset } : undefined);
            edgesArr.push(edge);
            const dirX = p3.x >= p0.x ? 1 : -1;
            const busX = useBus && Math.abs(p3.x - p0.x) > elbowBusOffset + 4 ? p0.x + dirX * elbowBusOffset : undefined;
            attachHorizontalEdgeLabel(edge, pNode, cNode, p0, p3, busX);
          }
        }
        continue;
      }

      const x = dir === 1 ? parentBoxX + node.y : parentBoxRight - node.y - m.width;
      const y = node.x + offsetY - m.height * 0.5;

      const cNode = ctx.makeLayoutNode(t, x, y, side);
      nodesMap.set(t.id, cNode);
      if (cNode.box.x !== x || cNode.box.y !== y) {
        ctx.includeVisualBounds(cNode.box);
      }
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      const rx = x + cNode.box.width;
      const by = y + cNode.box.height;
      if (rx > maxX) maxX = rx;
      if (by > maxY) maxY = by;

      if (!skipEdges) {
        if (useSharedElbowBus) {
          recordElbow(pNode, cNode);
        } else {
          pushFastHorizontalEdge(pNode, cNode, parentHasLabeledChild);
        }
      }

      if (node.children !== null) {
        placeChildren(node, cNode);
      }
    }
  };

  placeChildren(treeRoot, parentNode);

  if (useSharedElbowBus && elbowGroups) {
    const rr = (n: number) => Math.round(n * 10) / 10;
    const handdrawn = ctx.theme.handdrawn;
    for (const { pNode, children: kids } of elbowGroups.values()) {
      const p0 = anchorForSide(pNode, dir === 1 ? "right" : "left");
      const hasLabeledChild = edgeLabelSizes.size > 0 && kids.some((k) => edgeLabelSizes.has(k.id));
      if (kids.length === 1) {
        const cNode = kids[0];
        const p3 = anchorForSide(cNode, dir === 1 ? "left" : "right");
        const edge = createStandardEdge(pNode, cNode, p0, p3, ctx, hasLabeledChild ? { busOffset: elbowBusOffset } : undefined);
        ctx.edges.push(edge);
        const dirX = p3.x >= p0.x ? 1 : -1;
        const busX = hasLabeledChild && Math.abs(p3.x - p0.x) > elbowBusOffset + 4 ? p0.x + dirX * elbowBusOffset : undefined;
        attachHorizontalEdgeLabel(edge, pNode, cNode, p0, p3, busX);
        continue;
      }

      const items = kids.map((cNode) => ({
        cNode,
        p3: anchorForSide(cNode, dir === 1 ? "left" : "right"),
      }));
      const targetRailX =
        dir === 1
          ? Math.min(...items.map((it) => it.p3.x))
          : Math.max(...items.map((it) => it.p3.x));
      const span = Math.abs(targetRailX - p0.x);
      const xm =
        hasLabeledChild && span > elbowBusOffset + 12
          ? p0.x + dir * elbowBusOffset
          : (p0.x + targetRailX) / 2;
      const baseStroke = pNode.depth === 0 ? 2.4 : 1.6;

      // Single horizontal stem from parent to shared vertical rail
      const stemRaw = `M ${rr(p0.x)} ${rr(p0.y)} H ${rr(xm)}`;
      const stemSeed = fnv1aSeed(`elbow-stem:${pNode.id}:${dir}`);
      ctx.edges.push({
        id: `elbow-stem:${pNode.id}:${dir}`,
        fromId: pNode.id,
        toId: kids[0].id,
        kind: "elbow",
        svgPath: handdrawn ? buildRoughSvgPath(stemRaw, stemSeed) : stemRaw,
        bounds: { x: Math.min(p0.x, xm), y: p0.y - baseStroke, width: Math.max(1, Math.abs(xm - p0.x)), height: baseStroke * 2 },
        color: pNode.depth === 0 && ctx.theme.rainbowBranches ? pNode.accentColor : kids[0].accentColor,
        strokeWidth: baseStroke,
        handdrawn,
        seed: stemSeed,
      });

      const upper = items
        .filter((it) => it.p3.y <= p0.y)
        .sort((a, b) => b.p3.y - a.p3.y);
      const lower = items
        .filter((it) => it.p3.y > p0.y)
        .sort((a, b) => a.p3.y - b.p3.y);

      const emitVerticalSide = (list: typeof items) => {
        let prevY = p0.y;
        for (const { cNode, p3 } of list) {
          let endX = p3.x;
          if (cNode.underlineMode) {
            endX =
              cNode.side === "left"
                ? cNode.contentBox.x
                : cNode.contentBox.x + cNode.contentBox.width;
            cNode.underlineDrawnByEdge = true;
          }
          const raw =
            Math.abs(p3.y - prevY) < 0.2
              ? `M ${rr(xm)} ${rr(prevY)} H ${rr(endX)}`
              : `M ${rr(xm)} ${rr(prevY)} V ${rr(p3.y)} H ${rr(endX)}`;
          const seed = fnv1aSeedArrow(pNode.id, cNode.id);
          const sw = cNode.underlineDrawnByEdge ? Math.max(1.2, cNode.strokeWidth) : baseStroke;
          const edge: LayoutEdge = {
            id: `e:${pNode.id}->${cNode.id}`,
            fromId: pNode.id,
            toId: cNode.id,
            kind: "elbow",
            svgPath: handdrawn ? buildRoughSvgPath(raw, seed) : raw,
            bounds: {
              x: Math.min(xm, endX) - sw,
              y: Math.min(prevY, p3.y) - sw,
              width: Math.abs(endX - xm) + sw * 2,
              height: Math.abs(p3.y - prevY) + sw * 2,
            },
            color: cNode.accentColor,
            strokeWidth: sw,
            handdrawn,
            seed,
          };
          ctx.edges.push(edge);
          attachHorizontalEdgeLabel(edge, pNode, cNode, p0, p3, xm);
          prevY = p3.y;
        }
      };

      emitVerticalSide(upper);
      emitVerticalSide(lower);
    }
  }

  if (curveLabelGroups && curveLabelGroups.size > 0) {
    // Sort node boxes once by x-start (with prefix max-right) so each labeled group
    // locates intersecting corridor nodes in O(log N + K) instead of O(G * N).
    const nodeBoxes = new Array<LayoutBox>(nodesMap.size);
    let idx = 0;
    for (const node of nodesMap.values()) nodeBoxes[idx++] = node.box;
    nodeBoxes.sort((a, b) => a.x - b.x);
    const prefixMaxRight = new Float64Array(nodeBoxes.length);
    let runningRight = -Infinity;
    for (let i = 0; i < nodeBoxes.length; i++) {
      const right = nodeBoxes[i].x + nodeBoxes[i].width;
      if (right > runningRight) runningRight = right;
      prefixMaxRight[i] = runningRight;
    }
    const queryNodesInXBand = (minX: number, maxX: number): LayoutBox[] => {
      if (nodeBoxes.length === 0) return [];
      // Find first index whose x >= maxX (upper bound exclusive)
      let lo = 0;
      let hi = nodeBoxes.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (nodeBoxes[mid].x < maxX) lo = mid + 1;
        else hi = mid;
      }
      const upperIdx = lo;
      const result: LayoutBox[] = [];
      for (let i = upperIdx - 1; i >= 0; i--) {
        if (prefixMaxRight[i] <= minX) break;
        const nb = nodeBoxes[i];
        if (nb.x + nb.width > minX) result.push(nb);
      }
      return result;
    };
    for (const group of curveLabelGroups.values()) {
      let bandMinX = Infinity;
      let bandMaxX = -Infinity;
      for (let i = 0; i < group.length; i++) {
        const box = group[i].edge.labelBox;
        if (!box) continue;
        if (box.x < bandMinX) bandMinX = box.x;
        if (box.x + box.width > bandMaxX) bandMaxX = box.x + box.width;
      }
      const candidates = Number.isFinite(bandMinX)
        ? queryNodesInXBand(bandMinX - 2, bandMaxX + 2)
        : [];
      resolveHorizontalSiblingLabelCollisions(group, candidates, EDGE_LABEL_SIBLING_GAP_Y);
    }
  }

  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
