import type { MindmapTopic } from "../../model/document.js";
import { attachEdgeLabel } from "../edge-label.js";
import { buildRoughSvgPath, fnv1aSeed, fnv1aSeedArrow } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutEdge, LayoutNode, NodeMeasurement, StructureLayoutPlugin } from "../types.js";
import { FastFlexNode, runFastFlextree } from "./flextree-fast.js";
import { anchorForSide, createStandardEdge } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

export const orgStructurePlugin: StructureLayoutPlugin = {
  structure: "org",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const dir: 1 | -1 = ctx.sheet.direction === "bottomUp" ? -1 : 1;
    const siblingGap = 18 * ctx.spacingScale;
    const levelGap = 44 * ctx.spacingScale;
    const side: LayoutNode["side"] = dir === 1 ? "bottom" : "top";
    const measurements = ctx.measurements;
    const edgeLabels = ctx.edgeLabels;
    const edgeLabelSizes = ctx.edgeLabelSizes;
    const railOffset = Math.min(18, Math.max(12, levelGap * 0.35));

    interface OrgFlexMeta {
      measurement: NodeMeasurement;
      customBounds?: LayoutBox;
    }

    const buildFlex = (
      t: MindmapTopic,
      isRoot: boolean,
      parentFlex: FastFlexNode<MindmapTopic, OrgFlexMeta> | null,
    ): FastFlexNode<MindmapTopic, OrgFlexMeta> => {
      const m = measurements.get(t.id)!;
      const hasOverride = !isRoot && !t.collapsed && t.children.length > 0 && Boolean(t.structure && t.structure !== "org");
      const customBounds = hasOverride ? ctx.measureSubtree(t, side, t.structure!) : undefined;
      const ownLabel = !isRoot ? edgeLabelSizes.get(t.id) : undefined;
      const ownW = customBounds ? customBounds.width : m.width;
      const xSize = Math.max(ownW, ownLabel ? ownLabel.width + 10 : 0) + siblingGap;

      let maxChildLabelH = 0;
      if (!hasOverride && !t.collapsed && t.children.length > 0 && edgeLabelSizes.size > 0) {
        for (let i = 0; i < t.children.length; i++) {
          const ls = edgeLabelSizes.get(t.children[i].id);
          if (ls && ls.height > maxChildLabelH) maxChildLabelH = ls.height;
        }
      }
      const outgoingLevelGap =
        maxChildLabelH > 0 ? Math.max(levelGap, railOffset + maxChildLabelH + 24) : levelGap;
      const ySize = (customBounds ? customBounds.height : m.height) + outgoingLevelGap;
      const node = new FastFlexNode<MindmapTopic, OrgFlexMeta>(t, xSize, ySize, {
        measurement: m,
        customBounds,
      });
      node.parent = parentFlex;
      if (!hasOverride && !t.collapsed && t.children.length > 0) {
        const tKids = t.children;
        const kids = new Array<FastFlexNode<MindmapTopic, OrgFlexMeta>>(tKids.length);
        for (let i = 0; i < tKids.length; i++) kids[i] = buildFlex(tKids[i], false, node);
        node.children = kids;
      }
      return node;
    };

    const treeRoot = buildFlex(parent, true, null);
    runFastFlextree(treeRoot);

    const rootCenterX = parentNode.box.x + parentNode.box.width * 0.5;
    const offsetX = rootCenterX - treeRoot.x;
    const parentBoxY = parentNode.box.y;
    const parentBoxBottom = parentBoxY + parentNode.box.height;

    let minX = parentNode.box.x;
    let minY = parentBoxY;
    let maxX = parentNode.box.x + parentNode.box.width;
    let maxY = parentBoxBottom;

    const parentGroups = new Map<string, { pNode: LayoutNode; children: LayoutNode[] }>();
    const recordChild = (pNode: LayoutNode, cNode: LayoutNode) => {
      let group = parentGroups.get(pNode.id);
      if (!group) {
        group = { pNode, children: [] };
        parentGroups.set(pNode.id, group);
      }
      group.children.push(cNode);
    };

    const placeChildren = (flexParent: FastFlexNode<MindmapTopic, OrgFlexMeta>, pNode: LayoutNode) => {
      const kids = flexParent.children;
      if (kids === null) return;
      for (let i = 0; i < kids.length; i++) {
        const node = kids[i];
        const t = node.data;
        const m = node.meta.measurement;
        const customBounds = node.meta.customBounds;

        if (customBounds) {
          const slotMinX = node.x + offsetX - customBounds.width * 0.5;
          const slotMinY = dir === 1 ? parentBoxY + node.y : parentBoxBottom - node.y - customBounds.height;
          const originX = slotMinX - customBounds.x;
          const originY = slotMinY - customBounds.y;
          const subBox = ctx.placeSubtree(t, originX, originY, side, t.structure!);
          const cNode = ctx.nodes.get(t.id)!;
          if (subBox.x < minX) minX = subBox.x;
          if (subBox.y < minY) minY = subBox.y;
          if (subBox.x + subBox.width > maxX) maxX = subBox.x + subBox.width;
          if (subBox.y + subBox.height > maxY) maxY = subBox.y + subBox.height;
          recordChild(pNode, cNode);
          continue;
        }

        const x = node.x + offsetX - m.width * 0.5;
        const y = dir === 1 ? parentBoxY + node.y : parentBoxBottom - node.y - m.height;

        const cNode = ctx.makeLayoutNode(t, x, y, side);
        ctx.nodes.set(t.id, cNode);
        if (cNode.box.x !== x || cNode.box.y !== y) {
          ctx.includeVisualBounds(cNode.box);
        }
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x + cNode.box.width > maxX) maxX = x + cNode.box.width;
        if (y + cNode.box.height > maxY) maxY = y + cNode.box.height;
        recordChild(pNode, cNode);
        if (node.children !== null) placeChildren(node, cNode);
      }
    };

    placeChildren(treeRoot, parentNode);

    if (ctx.dryRun) {
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }

    // Emit non-overlapping bus-style elbow edges per parent (shared stem drawn once, rails chained outward)
    const handdrawn = ctx.theme.handdrawn;
    const topTargetFor = (cNode: LayoutNode) =>
      dir === 1 && cNode.calloutBox
        ? { x: cNode.calloutBox.x + cNode.calloutBox.width / 2, y: cNode.calloutBox.y }
        : anchorForSide(cNode, dir === 1 ? "top" : "bottom");
    for (const { pNode, children } of parentGroups.values()) {
      const p0 = anchorForSide(pNode, dir === 1 ? "bottom" : "top");
      const hasLabeledChild = edgeLabelSizes.size > 0 && children.some((c) => edgeLabelSizes.has(c.id));
      if (children.length === 1) {
        const cNode = children[0];
        const p3 = topTargetFor(cNode);
        const edge = createStandardEdge(pNode, cNode, p0, p3, ctx, { forceKind: "elbow", verticalFirst: true });
        const label = edgeLabels.get(cNode.id);
        const measured = edgeLabelSizes.get(cNode.id);
        if (label && measured) {
          const dropY = (p0.y + p3.y) / 2;
          attachEdgeLabel(edge, label, measured, { x: p3.x, y: dropY });
        }
        ctx.edges.push(edge);
        continue;
      }

      const items = children.map((cNode) => ({
        cNode,
        p3: topTargetFor(cNode),
      }));
      const targetRailY =
        dir === 1
          ? Math.min(...items.map((it) => it.p3.y))
          : Math.max(...items.map((it) => it.p3.y));
      const verticalSpan = Math.abs(targetRailY - p0.y);
      const ym =
        hasLabeledChild && verticalSpan > railOffset + 12
          ? p0.y + dir * railOffset
          : (p0.y + targetRailY) / 2;
      const strokeWidth = pNode.depth === 0 ? 2.4 : 1.6;

      // Single vertical stem from parent to horizontal rail
      const stemRaw = `M ${r(p0.x)} ${r(p0.y)} V ${r(ym)}`;
      const stemSeed = fnv1aSeed(`org-stem:${pNode.id}`);
      ctx.edges.push({
        id: `org-stem:${pNode.id}`,
        fromId: pNode.id,
        toId: children[0].id,
        kind: "elbow",
        svgPath: handdrawn ? buildRoughSvgPath(stemRaw, stemSeed) : stemRaw,
        bounds: { x: p0.x - strokeWidth, y: Math.min(p0.y, ym), width: strokeWidth * 2, height: Math.max(1, Math.abs(ym - p0.y)) },
        color: pNode.depth === 0 && ctx.theme.rainbowBranches ? pNode.accentColor : children[0].accentColor,
        strokeWidth,
        handdrawn,
        seed: stemSeed,
      });

      const leftSide = items
        .filter((it) => it.p3.x <= p0.x)
        .sort((a, b) => b.p3.x - a.p3.x);
      const rightSide = items
        .filter((it) => it.p3.x > p0.x)
        .sort((a, b) => a.p3.x - b.p3.x);

      const emitSide = (list: typeof items) => {
        let prevX = p0.x;
        for (const { cNode, p3 } of list) {
          const raw =
            Math.abs(p3.x - prevX) < 0.2
              ? `M ${r(prevX)} ${r(ym)} V ${r(p3.y)}`
              : `M ${r(prevX)} ${r(ym)} H ${r(p3.x)} V ${r(p3.y)}`;
          const seed = fnv1aSeedArrow(pNode.id, cNode.id);
          const edge: LayoutEdge = {
            id: `e:${pNode.id}->${cNode.id}`,
            fromId: pNode.id,
            toId: cNode.id,
            kind: "elbow",
            svgPath: handdrawn ? buildRoughSvgPath(raw, seed) : raw,
            bounds: {
              x: Math.min(prevX, p3.x) - strokeWidth,
              y: Math.min(ym, p3.y) - strokeWidth,
              width: Math.abs(p3.x - prevX) + strokeWidth * 2,
              height: Math.abs(p3.y - ym) + strokeWidth * 2,
            },
            color: cNode.accentColor,
            strokeWidth,
            handdrawn,
            seed,
          };
          const label = edgeLabels.get(cNode.id);
          const measured = edgeLabelSizes.get(cNode.id);
          if (label && measured) {
            attachEdgeLabel(edge, label, measured, { x: p3.x, y: (ym + p3.y) / 2 });
          }
          ctx.edges.push(edge);
          prevX = p3.x;
        }
      };

      emitSide(leftSide);
      emitSide(rightSide);
    }

    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  },
};
