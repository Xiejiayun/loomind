import type { MindmapTopic } from "../../model/document.js";
import type { LayoutBox, LayoutBuildContext, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { layoutHorizontalFlextree, unionBox } from "./flextree-util.js";

function estimateVisualBranchHeight(
  topic: MindmapTopic,
  side: LayoutNode["side"],
  ctx: LayoutBuildContext,
  gap: number,
  branchExtraGap = 0,
): number {
  const own = ctx.measurements.get(topic.id)!.height;
  if (topic.collapsed || topic.children.length === 0) return own;
  if (topic.structure && topic.structure !== "mindmap" && topic.structure !== "logic") {
    return ctx.measureSubtree(topic, side, topic.structure).height;
  }
  let sum = gap * (topic.children.length - 1);
  for (let i = 0; i < topic.children.length; i++) {
    sum += estimateVisualBranchHeight(topic.children[i], side, ctx, gap);
  }
  return Math.max(own, sum) + branchExtraGap;
}

function clockwiseSides(children: MindmapTopic[], ctx: LayoutBuildContext) {
  const gap = ctx.skeleton.siblingGap * ctx.spacingScale;
  const weights = children.map((child) => {
    const side: LayoutNode["side"] = child.direction === "left" ? "left" : "right";
    // Each clockwise root branch occupies its subtree height plus its inter-branch clearance (~child height) + gap
    return estimateVisualBranchHeight(child, side, ctx, gap) + ctx.measurements.get(child.id)!.height + gap;
  });
  let total = 0, right = 0;
  children.forEach((child, index) => {
    total += weights[index];
    if (child.direction === "right") right += weights[index];
  });
  let bestDifference = Math.abs(total - 2 * right), split = 0;
  children.forEach((child, index) => {
    if (child.direction === "left" || child.direction === "right") return;
    right += weights[index];
    const difference = Math.abs(total - 2 * right);
    if (difference <= bestDifference) { bestDifference = difference; split = index + 1; }
  });
  const rightChildren: MindmapTopic[] = [], leftChildren: MindmapTopic[] = [];
  children.forEach((child, index) => {
    const onRight = child.direction === "right" || (child.direction !== "left" && index < split);
    (onRight ? rightChildren : leftChildren).push(child);
  });
  return { rightChildren, leftChildren: leftChildren.reverse() };
}

export const mindmapStructurePlugin: StructureLayoutPlugin = {
  structure: "mindmap",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    // Non-root nodes continue expanding on their current side
    if (parentNode.side === "left" || parentNode.side === "right") {
      return layoutHorizontalFlextree(
        parent,
        parentNode,
        parent.children,
        parentNode.side === "left" ? -1 : 1,
        ctx,
      );
    }

    if (ctx.sheet.direction === "leftRight") {
      return layoutHorizontalFlextree(parent, parentNode, parent.children, 1, ctx);
    }
    if (ctx.sheet.direction === "rightLeft") {
      return layoutHorizontalFlextree(parent, parentNode, parent.children, -1, ctx);
    }

    if (ctx.sheet.branchOrder === "clockwise") {
      const { rightChildren, leftChildren } = clockwiseSides(parent.children, ctx);
      return unionBox(layoutHorizontalFlextree(parent, parentNode, rightChildren, 1, ctx),
        layoutHorizontalFlextree(parent, parentNode, leftChildren, -1, ctx));
    }

    // Bilateral balanced partition by true visual subtree height:
    // Pass 1 pre-accumulates pinned `left`/`right` branch heights so unpinned children
    // balance around pinned ones rather than piling onto the same side.
    const gap = ctx.skeleton.siblingGap * ctx.spacingScale;
    const branchWeights = parent.children.map((child) => {
      const probeSide: LayoutNode["side"] = child.direction === "left" ? "left" : "right";
      return estimateVisualBranchHeight(child, probeSide, ctx, gap) + gap;
    });

    let rightWeight = 0;
    let leftWeight = 0;
    const unpinnedIndices: number[] = [];
    const assignedSide = new Array<"left" | "right">(parent.children.length);

    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      if (child.direction === "right") {
        assignedSide[i] = "right";
        rightWeight += branchWeights[i];
      } else if (child.direction === "left") {
        assignedSide[i] = "left";
        leftWeight += branchWeights[i];
      } else {
        unpinnedIndices.push(i);
      }
    }

    // Check if unpinned branch heights have significant variance (>1.35x); if so, use
    // Longest Processing Time (LPT) assignment (preserving original order within each side)
    // to minimize |leftHeight - rightHeight|; for uniform branches keep stable order tie-breaking.
    if (unpinnedIndices.length > 0) {
      let minW = Infinity;
      let maxW = -Infinity;
      for (let k = 0; k < unpinnedIndices.length; k++) {
        const w = branchWeights[unpinnedIndices[k]];
        if (w < minW) minW = w;
        if (w > maxW) maxW = w;
      }
      const order =
        maxW > minW * 1.35
          ? [...unpinnedIndices].sort((a, b) => branchWeights[b] - branchWeights[a] || a - b)
          : unpinnedIndices;
      for (let k = 0; k < order.length; k++) {
        const idx = order[k];
        if (rightWeight <= leftWeight) {
          assignedSide[idx] = "right";
          rightWeight += branchWeights[idx];
        } else {
          assignedSide[idx] = "left";
          leftWeight += branchWeights[idx];
        }
      }
    }

    const rightChildren: MindmapTopic[] = [];
    const leftChildren: MindmapTopic[] = [];
    for (let i = 0; i < parent.children.length; i++) {
      if (assignedSide[i] === "right") rightChildren.push(parent.children[i]);
      else leftChildren.push(parent.children[i]);
    }

    let bounds = parentNode.box;
    if (rightChildren.length > 0) {
      bounds = unionBox(bounds, layoutHorizontalFlextree(parent, parentNode, rightChildren, 1, ctx));
    }
    if (leftChildren.length > 0) {
      bounds = unionBox(bounds, layoutHorizontalFlextree(parent, parentNode, leftChildren, -1, ctx));
    }
    return bounds;
  },
};
