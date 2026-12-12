import type { MindmapTopic } from "../../model/document.js";
import { attachEdgeLabel } from "../edge-label.js";
import { buildRoughSvgPath, fnv1aSeed } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutEdge, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { unionBox } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

export const fishboneStructurePlugin: StructureLayoutPlugin = {
  structure: "fishbone",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const spineY = parentNode.contentBox.y + parentNode.contentBox.height / 2;
    const headLeftX = parentNode.contentBox.x;
    const tan60 = Math.tan(Math.PI / 3);
    const ribGapX = 40 * ctx.spacingScale;
    const subGapY = 14 * ctx.spacingScale;

    const measureGrandSubtree = (t: MindmapTopic): LayoutBox =>
      ctx.measureSubtree(t, "left", t.structure ?? "logic");

    // Pre-compute required vertical rib height for upper and lower halves independently
    const calcGrandSlotHeight = (grand: MindmapTopic, est: LayoutBox): number => {
      const labelSize = ctx.edgeLabelSizes.get(grand.id);
      if (!labelSize) return est.height;
      const gm = ctx.measurements.get(grand.id)!;
      const gDepth = ctx.stats.get(grand.id)?.depth ?? 2;
      const gToken = gDepth === 0 ? ctx.skeleton.depth0 : gDepth === 1 ? ctx.skeleton.depth1 : ctx.skeleton.depth2Plus;
      const gShape = grand.shape && grand.shape !== "auto" ? grand.shape : gToken.shape;
      const gUnderline = gShape === "underline" || (grand.shape === undefined && gToken.underlineMode);
      const anchorOffset = gm.height - (gUnderline ? 1 : gm.contentHeight / 2);
      const slotH = est.height;
      const anchorInSlot = -est.y + anchorOffset;
      const labelTop = anchorInSlot - labelSize.height / 2;
      const labelBottom = anchorInSlot + labelSize.height / 2;
      const extraTop = Math.max(0, -labelTop + 4);
      const extraBottom = Math.max(0, labelBottom - slotH + 4);
      return slotH + extraTop + extraBottom;
    };

    const calcRibRequiredHeight = (child: MindmapTopic): number => {
      const ownRibLabel = ctx.edgeLabelSizes.get(child.id);
      const minForRibLabel = ownRibLabel ? Math.max(120 * ctx.spacingScale, ownRibLabel.height + 90) : 110 * ctx.spacingScale;
      if (child.collapsed || child.children.length === 0) return minForRibLabel;
      const heights = child.children.map((g) => calcGrandSlotHeight(g, measureGrandSubtree(g)));
      const sumH = heights.reduce((a, b) => a + b, 0) + heights.length * subGapY;
      return Math.max(120 * ctx.spacingScale, minForRibLabel, sumH + 44);
    };

    const aboveChildren = parent.children.filter((_, i) => i % 2 === 0);
    const belowChildren = parent.children.filter((_, i) => i % 2 === 1);

    const upperRibH = Math.max(120 * ctx.spacingScale, ...aboveChildren.map(calcRibRequiredHeight));
    const lowerRibH = Math.max(120 * ctx.spacingScale, ...belowChildren.map(calcRibRequiredHeight));

    let bounds = parentNode.box;
    let tailX = headLeftX - 90;

    // Layout one side (above = true or false) from right to left with dynamic horizontal clearance
    const layoutSide = (ribs: MindmapTopic[], above: boolean, ribHeight: number, startOffsetX: number) => {
      // Rightmost available X boundary for the next rib's header and its right-edge join
      let rightLimitX = headLeftX - startOffsetX;

      for (const child of ribs) {
        const m = ctx.measurements.get(child.id)!;
        const tipDx = ribHeight / tan60;
        const ribLabel = ctx.edgeLabels.get(child.id);
        const ribLabelSize = ctx.edgeLabelSizes.get(child.id);
        const hasSubBones = !child.collapsed && child.children.length > 0;
        // When a primary rib has both sub-bones and a primary edgeLabel, its label sits to the right
        // of the slanted rib at frac = 0.25 (x = joinX - 0.25*tipDx + 10 .. + ribLabelSize.width).
        // Shift joinX left if needed so the label's right edge stays strictly <= rightLimitX!
        const ribLabelRightOverhang =
          ribLabelSize && hasSubBones
            ? Math.max(0, 10 + ribLabelSize.width - tipDx * 0.25)
            : ribLabelSize
              ? Math.max(0, ribLabelSize.width * 0.5 - tipDx * 0.5)
              : 0;

        // Ensure header right edge (tipX + m.width / 2), joinX, and rib label right edge stay strictly <= rightLimitX
        const joinX = Math.min(
          rightLimitX - ribLabelRightOverhang,
          rightLimitX + tipDx - m.width / 2,
        );
        const tipX = joinX - tipDx;
        const tipY = above ? spineY - ribHeight : spineY + ribHeight;

        const nodeX = tipX - m.width / 2;
        const nodeY = above ? tipY - m.height + 1 : tipY + 2;

        const cNode = ctx.makeLayoutNode(child, nodeX, nodeY, "left");
        ctx.nodes.set(child.id, cNode);
        bounds = unionBox(bounds, { ...cNode.box, x: nodeX, y: nodeY });
        const tipDxOffset = cNode.box.x - nodeX;
        const tipDyOffset = cNode.box.y - nodeY;

        let ribLeftmostX = Math.min(nodeX, tipX);

        // Slanted primary rib (±60°) starting cleanly on the near edge of the spine (never pokes through!)
        const spineInset = 1.2;
        const ribStartY = above ? spineY - spineInset : spineY + spineInset;
        const ribStartX = joinX - spineInset / tan60;
        const ribEndX = tipX + tipDxOffset;
        const ribEndY = tipY + tipDyOffset;
        if (!ctx.dryRun) {
          const ribPath = `M ${r(ribStartX)} ${r(ribStartY)} L ${r(ribEndX)} ${r(ribEndY)}`;
          const ribSeed = fnv1aSeed(`fish-rib:${child.id}`);
          const ribEdge: LayoutEdge = {
            id: `e:${parent.id}->${child.id}`,
            fromId: parent.id,
            toId: child.id,
            kind: "fishbone-rib",
            svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(ribPath, ribSeed, true) : ribPath,
            color: cNode.accentColor,
            strokeWidth: 2.0,
            handdrawn: ctx.theme.handdrawn,
            seed: ribSeed,
          };
          if (ribLabel && ribLabelSize) {
            // Place primary rib label near the spine-side quarter of the slanted rib (shifted right of rib
            // when sub-bones exist on the left) so it stays clear of sub-bone nodes/labels and other ribs.
            const frac = hasSubBones ? 0.25 : 0.5;
            const midX = ribStartX + (ribEndX - ribStartX) * frac;
            const midY = ribStartY + (ribEndY - ribStartY) * frac;
            const labelX = hasSubBones ? midX + ribLabelSize.width * 0.5 + 10 : midX;
            attachEdgeLabel(ribEdge, ribLabel, ribLabelSize, {
              x: labelX,
              y: midY,
            });
            if (ribEdge.labelBox) {
              bounds = unionBox(bounds, ribEdge.labelBox);
              ribLeftmostX = Math.min(ribLeftmostX, ribEdge.labelBox.x);
            }
          }
          ctx.edges.push(ribEdge);
        } else if (ribLabel && ribLabelSize) {
          const frac = hasSubBones ? 0.25 : 0.5;
          const midX = ribStartX + (ribEndX - ribStartX) * frac;
          const midY = ribStartY + (ribEndY - ribStartY) * frac;
          const labelX = hasSubBones ? midX + ribLabelSize.width * 0.5 + 10 : midX;
          const lb: LayoutBox = {
            x: labelX - ribLabelSize.width / 2,
            y: midY - ribLabelSize.height / 2,
            width: ribLabelSize.width,
            height: ribLabelSize.height,
          };
          bounds = unionBox(bounds, lb);
          ribLeftmostX = Math.min(ribLeftmostX, lb.x);
        }

        // Stack secondary sub-bones vertically with exact on-rib (rx, ry) attachment
        if (!child.collapsed && child.children.length > 0) {
          const grandSizes = child.children.map((g) => ({
            topic: g,
            est: measureGrandSubtree(g),
            m: ctx.measurements.get(g.id)!,
          }));

          let curDistFromSpine = 24;
          for (const { topic: grand, est, m: gm } of grandSizes) {
            const grandLabel = ctx.edgeLabels.get(grand.id);
            const grandLabelSize = ctx.edgeLabelSizes.get(grand.id);
            const gDepth = ctx.stats.get(grand.id)?.depth ?? 2;
            const gToken = gDepth === 0 ? ctx.skeleton.depth0 : gDepth === 1 ? ctx.skeleton.depth1 : ctx.skeleton.depth2Plus;
            const gShape = grand.shape && grand.shape !== "auto" ? grand.shape : gToken.shape;
            const gUnderline = gShape === "underline" || (grand.shape === undefined && gToken.underlineMode);
            const anchorOffset = gm.height - (gUnderline ? 1 : gm.contentHeight / 2);
            const anchorInSlot = -est.y + anchorOffset;
            const extraTop = grandLabelSize ? Math.max(0, grandLabelSize.height / 2 - anchorInSlot + 4) : 0;
            const extraBottom = grandLabelSize
              ? Math.max(0, anchorInSlot + grandLabelSize.height / 2 - est.height + 4)
              : 0;
            const slotTotalH = est.height + extraTop + extraBottom;

            // Reserve the entire subtree + label vertical slot so mixed-layout subtrees and
            // underline-mode sub-bone labels never overlap siblings or cross the horizontal spine.
            const slotTop = above
              ? spineY - curDistFromSpine - slotTotalH + extraTop
              : spineY + curDistFromSpine + extraTop;
            const gy = slotTop - est.y;
            const ry = gy + anchorOffset;
            const t = (ry - spineY) / (tipY - spineY);
            const rx = joinX + (tipX - joinX) * t;

            // Keep the entire subtree box to the left of the slanted rib (including callouts, overrides & edge labels).
            const rightExtent = Math.max(gm.width, est.x + est.width);
            const extraLabelClearance = grandLabelSize ? grandLabelSize.width + 24 : 0;
            const ribClearance =
              24 +
              extraLabelClearance +
              (above ? Math.max(anchorOffset, ry - slotTop) : Math.max(gm.height - anchorOffset, slotTop + est.height - ry)) / tan60;
            const gx = rx - ribClearance - rightExtent;

            const subBox = ctx.placeSubtree(
              grand,
              gx,
              gy,
              "left",
              grand.structure ?? "logic",
            );
            const gNode = ctx.nodes.get(grand.id)!;
            bounds = unionBox(bounds, subBox);
            ribLeftmostX = Math.min(ribLeftmostX, subBox.x);

            // In underlineMode, draw ONE continuous horizontal sub-bone from slanted rib all the way under the text!
            let subEndX = gNode.contentBox.x + gNode.contentBox.width;
            if (gNode.underlineMode) {
              subEndX = gNode.contentBox.x;
              gNode.underlineDrawnByEdge = true;
            }
            const junctionX = rx + t * tipDxOffset;
            const junctionY = ry + t * tipDyOffset;
            const anchorY = gNode.contentBox.y + (gNode.underlineMode ? gNode.contentBox.height - 1 : gNode.contentBox.height / 2);
            if (!ctx.dryRun) {
              const lead = r(junctionY) === r(anchorY) ? "" : ` L ${r(gNode.contentBox.x + gNode.contentBox.width)} ${r(anchorY)}`;
              const subPath = `M ${r(junctionX)} ${r(junctionY)}${lead} H ${r(subEndX)}`;
              const subSeed = fnv1aSeed(`fish-sub:${grand.id}`);
              const subEdge: LayoutEdge = {
                id: `e:${child.id}->${grand.id}`,
                fromId: child.id,
                toId: grand.id,
                kind: "fishbone-rib",
                svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(subPath, subSeed, true) : subPath,
                color: cNode.accentColor,
                strokeWidth: gNode.underlineMode ? Math.max(1.2, gNode.strokeWidth) : 1.5,
                handdrawn: ctx.theme.handdrawn,
                seed: subSeed,
              };
              if (grandLabel && grandLabelSize) {
                const gNodeRight = gNode.contentBox.x + gNode.contentBox.width;
                attachEdgeLabel(subEdge, grandLabel, grandLabelSize, {
                  x: (gNodeRight + junctionX) / 2,
                  y: anchorY,
                });
                if (subEdge.labelBox) {
                  bounds = unionBox(bounds, subEdge.labelBox);
                }
              }
              ctx.edges.push(subEdge);
            } else if (grandLabel && grandLabelSize) {
              const gNodeRight = gNode.contentBox.x + gNode.contentBox.width;
              bounds = unionBox(bounds, {
                x: (gNodeRight + junctionX) / 2 - grandLabelSize.width / 2,
                y: anchorY - grandLabelSize.height / 2,
                width: grandLabelSize.width,
                height: grandLabelSize.height,
              });
            }

            curDistFromSpine += slotTotalH + subGapY;
          }
        }

        tailX = Math.min(tailX, ribLeftmostX - 36, joinX - 48);
        // Next rib on this side must sit completely to the left of this rib's entire subtree
        rightLimitX = ribLeftmostX - ribGapX;
      }
    };

    layoutSide(aboveChildren, true, upperRibH, 54);
    layoutSide(belowChildren, false, lowerRibH, 96);

    // Main horizontal spine + tail fin chevron on the left + arrow pointing into fish head
    const spineBounds: LayoutBox = {
      x: tailX - 20,
      y: spineY - 24,
      width: headLeftX - tailX + 22,
      height: 48,
    };
    if (!ctx.dryRun) {
      const tailFin =
        `M ${r(tailX - 18)} ${r(spineY - 22)} L ${r(tailX)} ${r(spineY)} L ${r(tailX - 18)} ${r(spineY + 22)} ` +
        `M ${r(tailX)} ${r(spineY)} H ${r(headLeftX - 4)} ` +
        `M ${r(headLeftX - 12)} ${r(spineY - 6)} L ${r(headLeftX - 2)} ${r(spineY)} L ${r(headLeftX - 12)} ${r(spineY + 6)}`;
      const spineSeed = fnv1aSeed(`fish-spine:${parent.id}`);
      ctx.edges.push({
        id: `spine:${parent.id}`,
        fromId: parent.id,
        toId: parent.children[0].id,
        kind: "timeline-spine",
        svgPath: ctx.theme.handdrawn ? buildRoughSvgPath(tailFin, spineSeed) : tailFin,
        bounds: spineBounds,
        color: parentNode.accentColor,
        strokeWidth: 3.2,
        handdrawn: ctx.theme.handdrawn,
        seed: spineSeed,
      });
    }

    return unionBox(bounds, spineBounds);
  },
};
