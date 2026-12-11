import type { MindmapTopic } from "../../model/document.js";
import { attachEdgeLabel } from "../edge-label.js";
import { buildRoughSvgPath, fnv1aSeed } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutEdge, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { unionBox } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

export const timelineStructurePlugin: StructureLayoutPlugin = {
  structure: "timeline",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const dir = ctx.sheet.direction;
    let maxChildLabelW = 0;
    let maxChildLabelH = 0;
    if (ctx.edgeLabelSizes.size > 0) {
      for (const child of parent.children) {
        const ls = ctx.edgeLabelSizes.get(child.id);
        if (!ls) continue;
        if (ls.width > maxChildLabelW) maxChildLabelW = ls.width;
        if (ls.height > maxChildLabelH) maxChildLabelH = ls.height;
      }
    }
    if (dir === "topDown" || dir === "bottomUp") {
      const goUp = dir === "bottomUp";
      const spineX = parentNode.contentBox.x + parentNode.contentBox.width / 2;
      const startGapY = 30 * ctx.spacingScale;
      const sameSideGapY = 28 * ctx.spacingScale;
      const minStepY = 56 * ctx.spacingScale;
      const baseArmX = 32 * ctx.spacingScale;
      const armX = maxChildLabelW > 0 ? Math.max(baseArmX, maxChildLabelW + 24) : baseArmX;
      const tailPadY = 24 * ctx.spacingScale;

      let bounds = parentNode.box;
      const spineStartY = goUp
        ? parentNode.contentBox.y
        : parentNode.contentBox.y + parentNode.contentBox.height;
      const firstSlotY = goUp
        ? parentNode.box.y - startGapY
        : parentNode.box.y + parentNode.box.height + startGapY;
      let rightCursorY = firstSlotY;
      let leftCursorY = firstSlotY;
      let prevStemY: number | undefined;
      let prevSlotTop = firstSlotY;
      let prevSlotBottom = firstSlotY;
      let lastAnchorY = goUp ? spineStartY - 24 : spineStartY + 24;

      for (let i = 0; i < parent.children.length; i++) {
        const child = parent.children[i];
        const onRight = i % 2 === 0;
        const m = ctx.measurements.get(child.id)!;
        const childSide: LayoutNode["side"] = onRight ? "right" : "left";
        const childStructure = child.structure ?? "indented";
        const metrics = ctx.measureSubtree(child, childSide, childStructure);

        const contentOffsetY = m.calloutHeight > 0 ? m.calloutHeight + 10 : 0;
        const stemOffsetFromSlotTop = -metrics.y + contentOffsetY + m.contentHeight / 2;
        const sideCursorY = onRight ? rightCursorY : leftCursorY;
        let slotY = goUp ? sideCursorY - metrics.height : sideCursorY;
        if (prevStemY !== undefined) {
          const prevSpanAdvance = goUp
            ? Math.min(prevStemY - minStepY, (prevStemY + prevSlotTop) / 2)
            : Math.max(prevStemY + minStepY, (prevStemY + prevSlotBottom) / 2);
          const minChronoSlotY = prevSpanAdvance - stemOffsetFromSlotTop;
          slotY = goUp ? Math.min(slotY, minChronoSlotY) : Math.max(slotY, minChronoSlotY);
        }

        const slotX = onRight ? spineX + armX : spineX - armX - metrics.width;
        const childX = slotX - metrics.x;
        const childY = slotY - metrics.y;
        const subBox = ctx.placeSubtree(
          child,
          childX,
          childY,
          childSide,
          childStructure,
        );
        const cNode = ctx.nodes.get(child.id)!;
        const stemY = cNode.contentBox.y + cNode.contentBox.height / 2;
        const spineInset = 1.2;
        const stemStartX = onRight ? spineX + spineInset : spineX - spineInset;
        const targetX = onRight ? cNode.contentBox.x : cNode.contentBox.x + cNode.contentBox.width;

        const label = ctx.edgeLabels.get(child.id);
        const measuredLabel = ctx.edgeLabelSizes.get(child.id);
        if (!ctx.dryRun) {
          const stemPath = `M ${r(stemStartX)} ${r(stemY)} H ${r(targetX)}`;
          const seed = fnv1aSeed(`tl-vstem:${child.id}`);
          const stemEdge: LayoutEdge = {
            id: `e:${parent.id}->${child.id}`,
            fromId: parent.id,
            toId: child.id,
            kind: "elbow",
            svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(stemPath, seed, true) : stemPath,
            color: cNode.accentColor,
            strokeWidth: 2,
            handdrawn: ctx.theme.handdrawn,
            seed,
          };
          if (label && measuredLabel) {
            const dotOffset = 5;
            const armInnerX = onRight ? spineX + dotOffset : spineX - dotOffset;
            const clearEndX = onRight
              ? (subBox.x > armInnerX ? Math.min(targetX, subBox.x) : targetX)
              : (subBox.x + subBox.width < armInnerX ? Math.max(targetX, subBox.x + subBox.width) : targetX);
            attachEdgeLabel(stemEdge, label, measuredLabel, {
              x: (armInnerX + clearEndX) / 2,
              y: stemY,
            });
            if (stemEdge.labelBox) bounds = unionBox(bounds, stemEdge.labelBox);
          }
          ctx.edges.push(stemEdge);

          // Milestone dot on vertical spine
          const dotR = 4.5;
          const dotPath = `M ${r(spineX - dotR)} ${r(stemY)} A ${dotR} ${dotR} 0 1 0 ${r(spineX + dotR)} ${r(stemY)} A ${dotR} ${dotR} 0 1 0 ${r(spineX - dotR)} ${r(stemY)} Z`;
          ctx.edges.push({
            id: `tl-dot:${child.id}`,
            fromId: parent.id,
            toId: child.id,
            kind: "tapered",
            svgPath: dotPath,
            fillPath: dotPath,
            color: cNode.accentColor,
            strokeWidth: 1,
            handdrawn: false,
            seed,
          });
        } else if (label && measuredLabel) {
          const dotOffset = 5;
          const armInnerX = onRight ? spineX + dotOffset : spineX - dotOffset;
          const clearEndX = onRight
            ? (subBox.x > armInnerX ? Math.min(targetX, subBox.x) : targetX)
            : (subBox.x + subBox.width < armInnerX ? Math.max(targetX, subBox.x + subBox.width) : targetX);
          bounds = unionBox(bounds, {
            x: (armInnerX + clearEndX) / 2 - measuredLabel.width / 2,
            y: stemY - measuredLabel.height / 2,
            width: measuredLabel.width,
            height: measuredLabel.height,
          });
        }

        // Keep chronological progression from the slot edge (not manual drag offsets) and
        // extend the spine cleanly past the outermost milestone's full vertical extent.
        prevStemY = slotY + stemOffsetFromSlotTop;
        const slotTop = slotY;
        const slotBottom = slotY + metrics.height;
        prevSlotTop = slotTop;
        prevSlotBottom = slotBottom;
        if (onRight) {
          rightCursorY = goUp ? slotTop - sameSideGapY : slotBottom + sameSideGapY;
        } else {
          leftCursorY = goUp ? slotTop - sameSideGapY : slotBottom + sameSideGapY;
        }
        // Track the actual visual extent (including manual drag offsets) so the spine
        // covers dragged milestones too without disturbing sibling slot packing.
        const visualTop = Math.min(subBox.y, cNode.box.y);
        const visualBottom = Math.max(subBox.y + subBox.height, cNode.box.y + cNode.box.height);
        const outerY = goUp
          ? Math.min(stemY - 28, visualTop - tailPadY)
          : Math.max(stemY + 28, visualBottom + tailPadY);
        lastAnchorY = goUp ? Math.min(lastAnchorY, outerY) : Math.max(lastAnchorY, outerY);
        bounds = unionBox(bounds, subBox);
      }

      // Main vertical timeline spine with directional arrow chevron
      const arrowY = lastAnchorY;
      const minY = Math.min(spineStartY, arrowY) - (goUp ? 4 : 0);
      const maxY = Math.max(spineStartY, arrowY) + (goUp ? 0 : 4);
      const spineBounds: LayoutBox = { x: spineX - 8, y: minY, width: 16, height: Math.max(8, maxY - minY) };
      if (!ctx.dryRun) {
        const chevron = goUp
          ? `M ${r(spineX - 6)} ${r(arrowY + 8)} L ${r(spineX)} ${r(arrowY)} L ${r(spineX + 6)} ${r(arrowY + 8)}`
          : `M ${r(spineX - 6)} ${r(arrowY - 8)} L ${r(spineX)} ${r(arrowY)} L ${r(spineX + 6)} ${r(arrowY - 8)}`;
        const spinePath = `M ${r(spineX)} ${r(spineStartY)} V ${r(arrowY)} ${chevron}`;
        const spineSeed = fnv1aSeed(`tl-vspine:${parent.id}`);
        ctx.edges.push({
          id: `spine:${parent.id}`,
          fromId: parent.id,
          toId: parent.children[parent.children.length - 1].id,
          kind: "timeline-spine",
          svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(spinePath, spineSeed, true) : spinePath,
          bounds: spineBounds,
          color: parentNode.accentColor,
          strokeWidth: 3.5,
          handdrawn: ctx.theme.handdrawn,
          seed: spineSeed,
        });
      }

      return unionBox(bounds, spineBounds);
    }

    const spineY = parentNode.contentBox.y + parentNode.contentBox.height / 2;
    const baseStartGapX = 34 * ctx.spacingScale;
    const startGapX = maxChildLabelW > 0 ? Math.max(baseStartGapX, Math.ceil(maxChildLabelW / 2) + 18) : baseStartGapX;
    const baseSameSideGapX = 36 * ctx.spacingScale;
    const sameSideGapX = maxChildLabelW > 0 ? Math.max(baseSameSideGapX, Math.ceil(maxChildLabelW / 2) + 20) : baseSameSideGapX;
    const baseMinStepX = 76 * ctx.spacingScale;
    const minStepX = maxChildLabelW > 0 ? Math.max(baseMinStepX, maxChildLabelW + 20) : baseMinStepX;
    const baseArmY = 28 * ctx.spacingScale;
    const armY = maxChildLabelH > 0 ? Math.max(baseArmY, maxChildLabelH + 22) : baseArmY;
    const tailPadX = 24 * ctx.spacingScale;
    const goLeft = parentNode.side === "left" || dir === "rightLeft";

    const firstSlotX = goLeft
      ? parentNode.box.x - startGapX
      : parentNode.box.x + parentNode.box.width + startGapX;
    let aboveCursorX = firstSlotX;
    let belowCursorX = firstSlotX;
    let prevStemX: number | undefined;
    let prevSlotRight = firstSlotX;
    let prevSlotLeft = firstSlotX;
    let bounds = parentNode.box;
    let spineStartX = goLeft
      ? parentNode.contentBox.x
      : parentNode.contentBox.x + parentNode.contentBox.width;
    let lastAnchorX = goLeft ? spineStartX - 24 : spineStartX + 24;

    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      const above = i % 2 === 0;
      const m = ctx.measurements.get(child.id)!;
      const childSide: LayoutNode["side"] = goLeft ? "left" : "right";
      const childStructure = child.structure ?? "indented";
      const metrics = ctx.measureSubtree(child, childSide, childStructure);

      // Compute the automatic stem X offset relative to the subtree's slot left edge so
      // alternating above/below milestones stagger smoothly in chronological order without
      // leaving excessive gaps between consecutive milestones.
      const isIndentedWithKids =
        child.children.length > 0 && !child.collapsed && childStructure === "indented";
      const contentOffsetX = m.calloutHeight > 0 ? Math.round((m.width - m.contentWidth) * 0.5) : 0;
      const stemInset = isIndentedWithKids ? 14 : Math.min(20, m.contentWidth / 2);
      const stemOffsetFromSlotLeft =
        -metrics.x + contentOffsetX + (goLeft && !isIndentedWithKids ? m.contentWidth - stemInset : stemInset);
      const sideCursorX = above ? aboveCursorX : belowCursorX;
      let slotX = goLeft ? sideCursorX - metrics.width : sideCursorX;
      if (prevStemX !== undefined) {
        // Advance each alternating milestone past at least the previous stem + minStepX
        // and roughly halfway through the previous milestone so alternating cards read as
        // a cohesive staggered timeline rather than widely separated columns.
        const prevSpanAdvance = goLeft
          ? Math.min(prevStemX - minStepX, (prevStemX + prevSlotLeft) / 2)
          : Math.max(prevStemX + minStepX, (prevStemX + prevSlotRight) / 2);
        const chronoSlotX = prevSpanAdvance - stemOffsetFromSlotLeft;
        slotX = goLeft ? Math.min(slotX, chronoSlotX) : Math.max(slotX, chronoSlotX);
      }

      // Ensure the stem's label pill (centered at stemX) clears the root box.
      const ownLabelSize = ctx.edgeLabelSizes.get(child.id);
      if (ownLabelSize) {
        const halfLabelW = ownLabelSize.width / 2;
        if (goLeft) {
          const maxStemFromRoot = parentNode.box.x - 10 - halfLabelW;
          const maxSlotFromRoot = maxStemFromRoot - stemOffsetFromSlotLeft;
          if (slotX > maxSlotFromRoot) slotX = maxSlotFromRoot;
        } else {
          const minStemFromRoot = parentNode.box.x + parentNode.box.width + 10 + halfLabelW;
          const minSlotFromRoot = minStemFromRoot - stemOffsetFromSlotLeft;
          if (slotX < minSlotFromRoot) slotX = minSlotFromRoot;
        }
      }

      // Place upper branches so the ENTIRE subtree clears the horizontal spine cleanly!
      const slotY = above ? spineY - armY - metrics.height : spineY + armY;
      const childX = slotX - metrics.x;
      const childY = slotY - metrics.y;
      const subBox = ctx.placeSubtree(
        child,
        childX,
        childY,
        childSide,
        childStructure,
      );
      const cNode = ctx.nodes.get(child.id)!;
      // Align stemX with indented.ts trunkX (cNode.x + 14) whenever indented children are shown,
      // and otherwise mirror near the leading edge (right edge for left-expanding timelines).
      const resolvedStemInset = isIndentedWithKids
        ? 14
        : Math.min(20, cNode.contentBox.width / 2);
      const stemX =
        goLeft && !isIndentedWithKids
          ? cNode.contentBox.x + cNode.contentBox.width - resolvedStemInset
          : cNode.contentBox.x + resolvedStemInset;
      const spineInset = 1.2;
      const stemStartY = above ? spineY - spineInset : spineY + spineInset;
      const targetY = above
        ? cNode.contentBox.y + cNode.contentBox.height
        : cNode.calloutBox
          ? cNode.calloutBox.y
          : cNode.contentBox.y;

      const label = ctx.edgeLabels.get(child.id);
      const measuredLabel = ctx.edgeLabelSizes.get(child.id);
      if (!ctx.dryRun) {
        const stemPath = `M ${r(stemX)} ${r(stemStartY)} V ${r(targetY)}`;
        const seed = fnv1aSeed(`tl-stem:${child.id}`);
        const stemEdge: LayoutEdge = {
          id: `e:${parent.id}->${child.id}`,
          fromId: parent.id,
          toId: child.id,
          kind: "elbow",
          svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(stemPath, seed, true) : stemPath,
          color: cNode.accentColor,
          strokeWidth: 2,
          handdrawn: ctx.theme.handdrawn,
          seed,
        };
        if (label && measuredLabel) {
          const dotOffset = 5;
          const armInnerY = above ? spineY - dotOffset : spineY + dotOffset;
          const clearEndY = above
            ? (subBox.y + subBox.height < armInnerY ? Math.max(targetY, subBox.y + subBox.height) : targetY)
            : (subBox.y > armInnerY ? Math.min(targetY, subBox.y) : targetY);
          attachEdgeLabel(stemEdge, label, measuredLabel, {
            x: stemX,
            y: (armInnerY + clearEndY) / 2,
          });
          if (stemEdge.labelBox) bounds = unionBox(bounds, stemEdge.labelBox);
        }
        ctx.edges.push(stemEdge);

        // Milestone dot on spine
        const dotR = 4.5;
        const dotPath = `M ${r(stemX - dotR)} ${r(spineY)} A ${dotR} ${dotR} 0 1 0 ${r(stemX + dotR)} ${r(spineY)} A ${dotR} ${dotR} 0 1 0 ${r(stemX - dotR)} ${r(spineY)} Z`;
        ctx.edges.push({
          id: `tl-dot:${child.id}`,
          fromId: parent.id,
          toId: child.id,
          kind: "tapered",
          svgPath: dotPath,
          fillPath: dotPath,
          color: cNode.accentColor,
          strokeWidth: 1,
          handdrawn: false,
          seed,
        });
      } else if (label && measuredLabel) {
        const dotOffset = 5;
        const armInnerY = above ? spineY - dotOffset : spineY + dotOffset;
        const clearEndY = above
          ? (subBox.y + subBox.height < armInnerY ? Math.max(targetY, subBox.y + subBox.height) : targetY)
          : (subBox.y > armInnerY ? Math.min(targetY, subBox.y) : targetY);
        bounds = unionBox(bounds, {
          x: stemX - measuredLabel.width / 2,
          y: (armInnerY + clearEndY) / 2 - measuredLabel.height / 2,
          width: measuredLabel.width,
          height: measuredLabel.height,
        });
      }

      const slotLeft = slotX;
      const slotRight = slotX + metrics.width;
      prevStemX = slotLeft + stemOffsetFromSlotLeft;
      prevSlotLeft = slotLeft;
      prevSlotRight = slotRight;

      const visualLeft = Math.min(subBox.x, cNode.box.x);
      const visualRight = Math.max(subBox.x + subBox.width, cNode.box.x + cNode.box.width);
      if (goLeft) {
        if (above) {
          aboveCursorX = slotLeft - sameSideGapX;
        } else {
          belowCursorX = slotLeft - sameSideGapX;
        }
        spineStartX = Math.max(spineStartX, stemX);
        // Extend spine past the outermost milestone's full horizontal extent so the
        // last item never protrudes beyond the spine arrow.
        lastAnchorX = Math.min(lastAnchorX, stemX - 28, visualLeft - tailPadX);
      } else {
        if (above) {
          aboveCursorX = slotRight + sameSideGapX;
        } else {
          belowCursorX = slotRight + sameSideGapX;
        }
        spineStartX = Math.min(spineStartX, stemX);
        // Extend spine past the outermost milestone's full horizontal extent so the
        // rightmost item never protrudes beyond the spine arrow.
        lastAnchorX = Math.max(lastAnchorX, stemX + 28, visualRight + tailPadX);
      }
      bounds = unionBox(bounds, subBox);
    }

    // Main horizontal timeline spine with subtle directional arrow chevron
    const spineMinX = Math.min(spineStartX, lastAnchorX) - (goLeft ? 4 : 0);
    const spineMaxX = Math.max(spineStartX, lastAnchorX) + (goLeft ? 0 : 4);
    const spineBounds: LayoutBox = {
      x: spineMinX,
      y: spineY - 8,
      width: Math.max(8, spineMaxX - spineMinX),
      height: 16,
    };
    if (!ctx.dryRun) {
      const spineChevron = goLeft
        ? `M ${r(lastAnchorX + 8)} ${r(spineY - 6)} L ${r(lastAnchorX)} ${r(spineY)} L ${r(lastAnchorX + 8)} ${r(spineY + 6)}`
        : `M ${r(lastAnchorX - 8)} ${r(spineY - 6)} L ${r(lastAnchorX)} ${r(spineY)} L ${r(lastAnchorX - 8)} ${r(spineY + 6)}`;
      const spinePath = `M ${r(spineStartX)} ${r(spineY)} H ${r(lastAnchorX)} ${spineChevron}`;
      const spineSeed = fnv1aSeed(`tl-spine:${parent.id}`);
      ctx.edges.push({
        id: `spine:${parent.id}`,
        fromId: parent.id,
        toId: parent.children[parent.children.length - 1].id,
        kind: "timeline-spine",
        svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(spinePath, spineSeed, true) : spinePath,
        bounds: spineBounds,
        color: parentNode.accentColor,
        strokeWidth: 3.5,
        handdrawn: ctx.theme.handdrawn,
        seed: spineSeed,
      });
    }

    return unionBox(bounds, spineBounds);
  },
};
