import type { MindmapTopic } from "../../model/document.js";
import { buildRoughSvgPath, fnv1aSeed } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { unionBox } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

export const timelineStructurePlugin: StructureLayoutPlugin = {
  structure: "timeline",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const dir = ctx.sheet.direction;
    if (dir === "topDown" || dir === "bottomUp") {
      const goUp = dir === "bottomUp";
      const spineX = parentNode.contentBox.x + parentNode.contentBox.width / 2;
      const gapY = 36 * ctx.spacingScale;
      const armX = 36 * ctx.spacingScale;

      let bounds = parentNode.box;
      const spineStartY = goUp
        ? parentNode.contentBox.y
        : parentNode.contentBox.y + parentNode.contentBox.height;
      let cursorY = goUp
        ? parentNode.box.y - gapY
        : parentNode.box.y + parentNode.box.height + gapY;
      let lastAnchorY = goUp ? spineStartY - 24 : spineStartY + 24;

      for (let i = 0; i < parent.children.length; i++) {
        const child = parent.children[i];
        const onRight = i % 2 === 0;
        const m = ctx.measurements.get(child.id)!;
        const childSide: LayoutNode["side"] = onRight ? "right" : "left";
        const childStructure = child.structure ?? "indented";
        const metrics = ctx.measureSubtree(child, childSide, childStructure);

        const slotX = onRight ? spineX + armX : spineX - armX - metrics.width;
        const slotY = goUp ? cursorY - metrics.height : cursorY;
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

        const stemPath = `M ${r(stemStartX)} ${r(stemY)} H ${r(targetX)}`;
        const seed = fnv1aSeed(`tl-vstem:${child.id}`);
        ctx.edges.push({
          id: `e:${parent.id}->${child.id}`,
          fromId: parent.id,
          toId: child.id,
          kind: "elbow",
          svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(stemPath, seed, true) : stemPath,
          color: cNode.accentColor,
          strokeWidth: 2,
          handdrawn: ctx.theme.handdrawn,
          seed,
        });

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

        lastAnchorY = goUp ? Math.min(lastAnchorY, stemY - 28) : Math.max(lastAnchorY, stemY + 28);
        bounds = unionBox(bounds, subBox);
        cursorY = goUp
          ? Math.min(cursorY - m.height, subBox.y) - gapY
          : Math.max(cursorY + m.height, subBox.y + subBox.height) + gapY;
      }

      // Main vertical timeline spine with directional arrow chevron
      const arrowY = lastAnchorY;
      const chevron = goUp
        ? `M ${r(spineX - 6)} ${r(arrowY + 8)} L ${r(spineX)} ${r(arrowY)} L ${r(spineX + 6)} ${r(arrowY + 8)}`
        : `M ${r(spineX - 6)} ${r(arrowY - 8)} L ${r(spineX)} ${r(arrowY)} L ${r(spineX + 6)} ${r(arrowY - 8)}`;
      const spinePath = `M ${r(spineX)} ${r(spineStartY)} V ${r(arrowY)} ${chevron}`;
      const spineSeed = fnv1aSeed(`tl-vspine:${parent.id}`);
      const minY = Math.min(spineStartY, arrowY);
      const maxY = Math.max(spineStartY, arrowY);
      const spineBounds: LayoutBox = { x: spineX - 8, y: minY, width: 16, height: Math.max(8, maxY - minY + 4) };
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

      return unionBox(bounds, spineBounds);
    }

    const spineY = parentNode.contentBox.y + parentNode.contentBox.height / 2;
    const gapX = 40 * ctx.spacingScale;
    const armY = 34 * ctx.spacingScale;
    const goLeft = parentNode.side === "left" || dir === "rightLeft";

    let cursorX = goLeft
      ? parentNode.box.x - gapX
      : parentNode.box.x + parentNode.box.width + gapX;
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

      // Place upper branches so the ENTIRE subtree clears the horizontal spine cleanly!
      const slotX = goLeft ? cursorX - metrics.width : cursorX;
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
      // Align stemX with indented.ts trunkX (cNode.x + 14) so upper stems run seamlessly
      // from the spine all the way up into cNode with zero gap and zero card crossing!
      const stemX =
        child.children.length > 0 && !child.collapsed && childStructure === "indented"
          ? cNode.contentBox.x + 14
          : cNode.contentBox.x + Math.min(20, cNode.contentBox.width / 2);
      const spineInset = 1.2;
      const stemStartY = above ? spineY - spineInset : spineY + spineInset;
      const targetY = above
        ? cNode.contentBox.y + cNode.contentBox.height
        : cNode.contentBox.y;

      const stemPath = `M ${r(stemX)} ${r(stemStartY)} V ${r(targetY)}`;
      const seed = fnv1aSeed(`tl-stem:${child.id}`);
      ctx.edges.push({
        id: `e:${parent.id}->${child.id}`,
        fromId: parent.id,
        toId: child.id,
        kind: "elbow",
        svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(stemPath, seed, true) : stemPath,
        color: cNode.accentColor,
        strokeWidth: 2,
        handdrawn: ctx.theme.handdrawn,
        seed,
      });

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

      if (goLeft) {
        spineStartX = Math.max(spineStartX, stemX);
        lastAnchorX = Math.min(lastAnchorX, stemX - 28);
        cursorX = Math.min(cursorX - m.width, subBox.x) - gapX;
      } else {
        spineStartX = Math.min(spineStartX, stemX);
        lastAnchorX = Math.max(lastAnchorX, stemX + 28);
        cursorX = Math.max(cursorX + m.width, subBox.x + subBox.width) + gapX;
      }
      bounds = unionBox(bounds, subBox);
    }

    // Main horizontal timeline spine with subtle directional arrow chevron
    const spineChevron = goLeft
      ? `M ${r(lastAnchorX + 8)} ${r(spineY - 6)} L ${r(lastAnchorX)} ${r(spineY)} L ${r(lastAnchorX + 8)} ${r(spineY + 6)}`
      : `M ${r(lastAnchorX - 8)} ${r(spineY - 6)} L ${r(lastAnchorX)} ${r(spineY)} L ${r(lastAnchorX - 8)} ${r(spineY + 6)}`;
    const spinePath = `M ${r(spineStartX)} ${r(spineY)} H ${r(lastAnchorX)} ${spineChevron}`;
    const spineSeed = fnv1aSeed(`tl-spine:${parent.id}`);
    const spineMinX = Math.min(spineStartX, lastAnchorX) - (goLeft ? 4 : 0);
    const spineMaxX = Math.max(spineStartX, lastAnchorX) + (goLeft ? 0 : 4);
    const spineBounds: LayoutBox = {
      x: spineMinX,
      y: spineY - 8,
      width: Math.max(8, spineMaxX - spineMinX),
      height: 16,
    };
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

    return unionBox(bounds, spineBounds);
  },
};
