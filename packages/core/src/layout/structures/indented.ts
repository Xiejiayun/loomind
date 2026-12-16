import type { MindmapTopic } from "../../model/document.js";
import { attachEdgeLabel } from "../edge-label.js";
import { buildRoughSvgPath, fnv1aSeed } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutEdge, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { unionBox } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

export const indentedStructurePlugin: StructureLayoutPlugin = {
  structure: "indented",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const baseIndentX = 28;
    const gapY = 10 * ctx.spacingScale;
    let maxChildLabelW = 0;
    if (ctx.edgeLabelSizes.size > 0) {
      for (const child of parent.children) {
        const ls = ctx.edgeLabelSizes.get(child.id);
        if (ls && ls.width > maxChildLabelW) maxChildLabelW = ls.width;
      }
    }
    const indentX = maxChildLabelW > 0 ? Math.max(baseIndentX, 14 + maxChildLabelW + 24) : baseIndentX;
    let cursorY = parentNode.box.y + parentNode.box.height + gapY;
    let bounds = parentNode.box;

    const trunkX = parentNode.contentBox.x + 14;
    const trunkStartY = parentNode.underlineMode
      ? parentNode.contentBox.y + parentNode.contentBox.height - 1
      : parentNode.contentBox.y + parentNode.contentBox.height;

    let prevY = trunkStartY;
    let prevLabelBottom = parentNode.box.y + parentNode.box.height;

    const pureIndentedFallbackCache = ctx.isPureIndentedSubtree ? null : new WeakMap<MindmapTopic, boolean>();
    const checkPureIndented = (t: MindmapTopic): boolean => {
      if (ctx.isPureIndentedSubtree) {
        return ctx.isPureIndentedSubtree(t, t.structure ?? "indented");
      }
      if (t.structure && t.structure !== "indented") return false;
      const cached = pureIndentedFallbackCache!.get(t);
      if (cached !== undefined) return cached;
      let ok = true;
      if (!t.collapsed) {
        for (let k = 0; k < t.children.length; k++) {
          if (!checkPureIndented(t.children[k])) {
            ok = false;
            break;
          }
        }
      }
      pureIndentedFallbackCache!.set(t, ok);
      return ok;
    };

    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      const childStructure = child.structure ?? "indented";
      const isPureIndentedChild =
        childStructure === "indented" &&
        !child.collapsed &&
        child.children.length > 0 &&
        checkPureIndented(child);
      // Pure indented subtrees always have metrics.x >= 0 and metrics.y >= 0 because children
      // expand strictly down & right — skip the 2x dry-run measureSubtree pass!
      const metrics = isPureIndentedChild
        ? { x: 0, y: 0, width: 0, height: 0 }
        : ctx.measureSubtree(child, "right", childStructure);
      const childLabel = ctx.edgeLabels.get(child.id);
      const childLabelSize = ctx.edgeLabelSizes.get(child.id);
      const childM = ctx.measurements.get(child.id)!;
      const contentOffsetY = childM.calloutHeight > 0 ? childM.calloutHeight + 10 : 0;
      const childDepth = ctx.stats.get(child.id)?.depth ?? 2;
      const childToken = childDepth === 0 ? ctx.skeleton.depth0 : childDepth === 1 ? ctx.skeleton.depth1 : ctx.skeleton.depth2Plus;
      const childShape = child.shape && child.shape !== "auto" ? child.shape : childToken.shape;
      const childUnderline = childShape === "underline" || (child.shape === undefined && childToken.underlineMode);

      if (childLabelSize) {
        const targetOffsetInSlot =
          -Math.min(0, metrics.y) + contentOffsetY + (childUnderline ? childM.contentHeight - 1 : childM.contentHeight / 2);
        const minTargetY = prevLabelBottom + childLabelSize.height / 2 + 6;
        const neededCursorY = minTargetY - targetOffsetInSlot;
        if (cursorY < neededCursorY) cursorY = neededCursorY;
      }

      // Ensure indented child cards always start to the right of the parent's vertical trunk
      // even when the parent has a wide callout (where contentBox.x > box.x) or the child has one.
      const childContentOffsetX = childM.calloutHeight > 0 ? Math.round((childM.width - childM.contentWidth) * 0.5) : 0;
      const minChildXForTrunk = trunkX + Math.max(14, indentX - 14) - childContentOffsetX;
      const childX = Math.max(parentNode.box.x + indentX, minChildXForTrunk) - Math.min(0, metrics.x);
      const childY = cursorY - Math.min(0, metrics.y);
      const subBox = ctx.placeSubtree(
        child,
        childX,
        childY,
        "right",
        childStructure,
      );
      const cNode = ctx.nodes.get(child.id)!;
      const targetY = cNode.underlineMode
        ? Math.round((cNode.contentBox.y + cNode.contentBox.height - 1) * 10) / 10
        : cNode.contentBox.y + cNode.contentBox.height / 2;
      const endX = cNode.underlineMode
        ? cNode.contentBox.x + cNode.contentBox.width
        : cNode.contentBox.x;
      if (cNode.underlineMode) {
        cNode.underlineDrawnByEdge = true;
      }

      // Chain vertical trunk segment from previous child's junction so each vertical span
      // is drawn exactly once (zero multi-stroke overlap & zero color overwriting).
      if (!ctx.dryRun) {
        const rawPath = `M ${r(trunkX)} ${r(prevY)} V ${r(targetY)} H ${r(endX)}`;
        const seed = fnv1aSeed(`ind:${parent.id}->${child.id}`);
        const edge: LayoutEdge = {
          id: `e:${parent.id}->${child.id}`,
          fromId: parent.id,
          toId: child.id,
          kind: "elbow",
          svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(rawPath, seed) : rawPath,
          color: cNode.accentColor,
          strokeWidth: cNode.underlineDrawnByEdge ? Math.max(1.2, cNode.strokeWidth) : 1.5,
          handdrawn: ctx.theme.handdrawn,
          seed,
        };
        if (childLabel && childLabelSize) {
          const stubLeft = Math.min(trunkX, cNode.contentBox.x);
          const stubRight = Math.max(trunkX, cNode.contentBox.x);
          attachEdgeLabel(edge, childLabel, childLabelSize, {
            x: (stubLeft + stubRight) / 2,
            y: targetY,
          });
          if (edge.labelBox) {
            bounds = unionBox(bounds, edge.labelBox);
            prevLabelBottom = Math.max(subBox.y + subBox.height, edge.labelBox.y + edge.labelBox.height);
          }
        } else {
          prevLabelBottom = subBox.y + subBox.height;
        }
        ctx.edges.push(edge);
      } else if (childLabel && childLabelSize) {
        const stubLeft = Math.min(trunkX, cNode.contentBox.x);
        const stubRight = Math.max(trunkX, cNode.contentBox.x);
        const lb: LayoutBox = {
          x: (stubLeft + stubRight) / 2 - childLabelSize.width / 2,
          y: targetY - childLabelSize.height / 2,
          width: childLabelSize.width,
          height: childLabelSize.height,
        };
        bounds = unionBox(bounds, lb);
        prevLabelBottom = Math.max(subBox.y + subBox.height, lb.y + lb.height);
      } else {
        prevLabelBottom = subBox.y + subBox.height;
      }

      prevY = targetY;
      bounds = unionBox(bounds, subBox);
      const nextFloor = Math.max(subBox.y + subBox.height, prevLabelBottom);
      cursorY = nextFloor + gapY;
    }

    return bounds;
  },
};
