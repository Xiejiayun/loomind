import type { MindmapTopic } from "../../model/document.js";
import { mixHexWithAlpha } from "../../theme/tokens.js";
import { fnv1aSeed } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { anchorForSide, createStandardEdge, unionBox } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

function computeMatrixColumns(itemCount: number): number {
  if (itemCount <= 2) return itemCount;
  if (itemCount === 3) return 3;
  if (itemCount === 4) return 2; // Classic crisp 2x2 quadrant / SWOT / Eisenhower matrix
  if (itemCount <= 6) return 3; // Balanced 3x2 grid
  return Math.min(4, Math.ceil(itemCount / 2)); // 7-8 -> 4x2, 9+ -> 4-column grid
}

export const matrixStructurePlugin: StructureLayoutPlugin = {
  structure: "matrix",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const cellPad = 16;
    const headerBandPadY = 10;
    const gap = 16 * ctx.spacingScale;
    const cols = computeMatrixColumns(parent.children.length);
    const cardMinW = cols >= 4 ? 210 : cols === 3 ? 225 : 240;

    const cells = parent.children.map((rowTopic) => {
      const rm = ctx.measurements.get(rowTopic.id)!;
      const headerBandH = rm.height + headerBandPadY * 2;
      let w = Math.max(cardMinW, rm.width + cellPad * 2);
      let bodyContentH: number;
      const childMetrics: LayoutBox[] = [];
      if (!rowTopic.collapsed && rowTopic.children.length > 0) {
        bodyContentH = 12;
        for (let ci = 0; ci < rowTopic.children.length; ci++) {
          const c = rowTopic.children[ci];
          const sub = ctx.measureSubtree(c, "right", c.structure ?? "indented");
          childMetrics.push(sub);
          w = Math.max(w, sub.width + cellPad * 2 + 12);
          bodyContentH += sub.height + (ci + 1 < rowTopic.children.length ? 10 : 0);
        }
        bodyContentH += cellPad;
      } else {
        bodyContentH = cellPad + 6;
      }
      return { topic: rowTopic, width: w, headerBandH, bodyContentH, childMetrics };
    });

    const colWidths = Array.from({ length: cols }, (_, ci) =>
      Math.max(...cells.filter((_, idx) => idx % cols === ci).map((c) => c.width), cardMinW),
    );
    const totalGridW = colWidths.reduce((a, b) => a + b, 0) + (cols - 1) * gap;
    const rootCenterX = parentNode.box.x + parentNode.box.width / 2;
    const startX = rootCenterX - totalGridW / 2;
    let cursorY = parentNode.box.y + parentNode.box.height + 36;
    let bounds = parentNode.box;

    // Clean vertical connector + top horizontal rail linking root to matrix columns
    const stemTop = parentNode.contentBox.y + parentNode.contentBox.height;
    const railY = cursorY - 16;
    const colCenters: number[] = [];
    let accX = startX;
    for (let ci = 0; ci < cols; ci++) {
      colCenters.push(accX + colWidths[ci] / 2);
      accX += colWidths[ci] + gap;
    }
    if (!ctx.dryRun) {
      const railLeft = colCenters[0];
      const railRight = colCenters[cols - 1];
      const drops = colCenters.map((cx) => `M ${r(cx)} ${r(railY)} V ${r(cursorY)}`).join(" ");
      const connectorPath =
        `M ${r(rootCenterX)} ${r(stemTop)} V ${r(railY)} ` +
        (cols > 1 ? `M ${r(railLeft)} ${r(railY)} H ${r(railRight)} ` : "") +
        drops;
      const stemMinX = cols > 1 ? Math.min(rootCenterX, railLeft) : rootCenterX - 2;
      const stemMaxX = cols > 1 ? Math.max(rootCenterX, railRight) : rootCenterX + 2;
      ctx.edges.push({
        id: `matrix-stem:${parent.id}`,
        fromId: parent.id,
        toId: parent.children[0].id,
        kind: "elbow",
        svgPath: connectorPath,
        bounds: {
          x: stemMinX,
          y: Math.min(stemTop, railY),
          width: Math.max(4, stemMaxX - stemMinX),
          height: Math.max(4, Math.abs(cursorY - stemTop)),
        },
        color: parentNode.accentColor,
        strokeWidth: 1.6,
        handdrawn: false,
        seed: fnv1aSeed(`matrix-stem:${parent.id}`),
      });
    }

    for (let row = 0; row < Math.ceil(cells.length / cols); row++) {
      const rowCells = cells.slice(row * cols, (row + 1) * cols);
      // Compute shared rowHeaderH first so every cell's bodyHeight starts below the SAME dividerY
      // and tall-body cells never overflow past the bottom border of the row!
      const rowHeaderH = Math.max(...rowCells.map((c) => c.headerBandH));
      const rowH = Math.max(...rowCells.map((c) => rowHeaderH + c.bodyContentH));
      let cursorX = startX;

      for (let ci = 0; ci < rowCells.length; ci++) {
        const cell = rowCells[ci];
        const cw = colWidths[ci];
        const headerY = cursorY + headerBandPadY + Math.round((rowHeaderH - cell.headerBandH) / 2);
        const headerNode = ctx.makeLayoutNode(cell.topic, cursorX + cellPad, headerY, "bottom");
        ctx.nodes.set(cell.topic.id, headerNode);

        // Rounded matrix cell border + subtle tinted header band with crisp divider
        const rad = 10;
        const x = headerNode.box.x - cellPad;
        const y = cursorY + (headerNode.box.y - headerY);
        const dividerY = y + rowHeaderH;
        if (!ctx.dryRun) {
          if (r(x) !== r(cursorX) || r(y) !== r(cursorY)) {
            ctx.includeVisualBounds({ x, y, width: cw, height: rowH });
            ctx.edges.push({
              id: `matrix-link:${cell.topic.id}`, fromId: parent.id, toId: cell.topic.id, kind: "elbow",
              svgPath: `M ${r(cursorX + cw / 2)} ${r(railY)} L ${r(x + cw / 2)} ${r(y)}`,
              color: headerNode.accentColor, strokeWidth: 1.6, handdrawn: false, seed: fnv1aSeed(cell.topic.id),
            });
          }
          const headerBandPath =
            `M ${r(x + rad)} ${r(y)} H ${r(x + cw - rad)} Q ${r(x + cw)} ${r(y)} ${r(x + cw)} ${r(y + rad)} ` +
            `V ${r(dividerY)} H ${r(x)} V ${r(y + rad)} Q ${r(x)} ${r(y)} ${r(x + rad)} ${r(y)} Z`;
          ctx.edges.push({
            id: `matrix-hdr:${parent.id}->${cell.topic.id}`,
            fromId: parent.id,
            toId: cell.topic.id,
            kind: "tapered",
            svgPath: headerBandPath,
            fillPath: headerBandPath,
            bounds: { x, y, width: cw, height: rowHeaderH },
            color: mixHexWithAlpha(headerNode.accentColor, ctx.palette.isDark ? 0.16 : 0.08),
            strokeWidth: 0,
            handdrawn: false,
            seed: fnv1aSeed(`matrix-hdr:${cell.topic.id}`),
          });

          const cellPath =
            `M ${r(x + rad)} ${r(y)} H ${r(x + cw - rad)} Q ${r(x + cw)} ${r(y)} ${r(x + cw)} ${r(y + rad)} ` +
            `V ${r(y + rowH - rad)} Q ${r(x + cw)} ${r(y + rowH)} ${r(x + cw - rad)} ${r(y + rowH)} ` +
            `H ${r(x + rad)} Q ${r(x)} ${r(y + rowH)} ${r(x)} ${r(y + rowH - rad)} ` +
            `V ${r(y + rad)} Q ${r(x)} ${r(y)} ${r(x + rad)} ${r(y)} Z ` +
            `M ${r(x)} ${r(dividerY)} H ${r(x + cw)}`;

          ctx.edges.push({
            id: `matrix:${parent.id}->${cell.topic.id}`,
            fromId: parent.id,
            toId: cell.topic.id,
            kind: "table-cell",
            svgPath: cellPath,
            bounds: { x, y, width: cw, height: rowH },
            color: headerNode.accentColor,
            strokeWidth: 1.5,
            handdrawn: false,
            seed: fnv1aSeed(cell.topic.id),
          });
        }

        let itemY = cursorY + rowHeaderH + 12;
        if (!cell.topic.collapsed) {
          for (let childIdx = 0; childIdx < cell.topic.children.length; childIdx++) {
            const child = cell.topic.children[childIdx];
            const metrics = cell.childMetrics[childIdx];
            const originX = cursorX + cellPad + 6 - (metrics ? metrics.x : 0);
            const originY = itemY - (metrics ? metrics.y : 0);
            const subBox = ctx.placeSubtree(
              child,
              originX,
              originY,
              "right",
              child.structure ?? "indented",
            );
            const item = ctx.nodes.get(child.id)!;
            if (!ctx.dryRun && (r(item.box.x) !== r(originX + (x - cursorX)) || r(item.box.y) !== r(originY + (y - cursorY)))) {
              ctx.edges.push(createStandardEdge(headerNode, item, anchorForSide(headerNode, "bottom"),
                anchorForSide(item, "top"), ctx, { forceKind: "elbow", verticalFirst: true }));
            }
            itemY = subBox.y + subBox.height + 10;
            bounds = unionBox(bounds, subBox);
          }
        }

        bounds = unionBox(bounds, { x: cursorX, y: cursorY, width: cw, height: rowH });
        cursorX += cw + gap;
      }

      cursorY += rowH + gap;
    }

    return bounds;
  },
};
