import { getLocale, isChineseLocale } from "../../i18n.js";
import type { MindmapTopic } from "../../model/document.js";
import { mixHexWithAlpha } from "../../theme/tokens.js";
import { fnv1aSeed } from "../svg-paths.js";
import type { LayoutBox, LayoutBuildContext, LayoutNode, StructureLayoutPlugin } from "../types.js";
import { anchorForSide, createStandardEdge, unionBox } from "./flextree-util.js";

const r = (n: number) => Math.round(n * 10) / 10;

export const treeTableStructurePlugin: StructureLayoutPlugin = {
  structure: "treeTable",
  layoutChildren(parent: MindmapTopic, parentNode: LayoutNode, ctx: LayoutBuildContext): LayoutBox {
    if (parent.children.length === 0) return parentNode.box;

    const cellPadX = 16;
    const cellPadY = 10;
    const minRowH = Math.round(40 * ctx.spacingScale);
    const minColW = Math.round(128 * ctx.spacingScale);
    const minPropColW = Math.round(96 * ctx.spacingScale);

    // 1. Scan structured property keys first so we know whether properties will render
    // as aligned table columns (in which case inline property chips are omitted from topic boxes!).
    const propertyKeys: string[] = [];
    const propertyKeySet = new Set<string>();
    const propColWidths = new Map<string, number>();

    const scanPropKeys = (t: MindmapTopic) => {
      if (t.properties?.length) {
        for (const prop of t.properties) {
          if (!propertyKeySet.has(prop.key) && propertyKeys.length < 8) {
            propertyKeySet.add(prop.key);
            propertyKeys.push(prop.key);
            const hdrW = ctx.measurer.measurePlainText(prop.key, {
              fontSize: 11,
              fontWeight: 600,
              maxWidth: 220,
            }).width;
            propColWidths.set(prop.key, Math.max(minPropColW, Math.ceil(hdrW + cellPadX * 2)));
          }
          if (propertyKeySet.has(prop.key)) {
            const valW = ctx.measurer.measurePlainText(prop.value, {
              fontSize: 11,
              fontWeight: 400,
              maxWidth: 220,
            }).width;
            const prevW = propColWidths.get(prop.key) ?? minPropColW;
            propColWidths.set(prop.key, Math.max(prevW, Math.ceil(valW + cellPadX * 2)));
          }
        }
      }
      if (!t.collapsed) {
        for (const c of t.children) scanPropKeys(c);
      }
    };
    for (const child of parent.children) scanPropKeys(child);

    const hasProperties = propertyKeys.length > 0;
    const cellMeasurements = new Map<string, ReturnType<NonNullable<LayoutBuildContext["measureTopicWithoutProperties"]>>>();
    const getCellMeasurement = (t: MindmapTopic) => {
      if (!hasProperties || !t.properties?.length || !ctx.measureTopicWithoutProperties) {
        return ctx.measurements.get(t.id)!;
      }
      let cached = cellMeasurements.get(t.id);
      if (!cached) {
        cached = ctx.measureTopicWithoutProperties(t);
        cellMeasurements.set(t.id, cached);
      }
      return cached;
    };

    // 2. Measure max depth & uniform column width per depth (1..maxDepth) using true rendered box widths
    let maxDepth = 1;
    const colWidths = new Map<number, number>();
    const scanCols = (t: MindmapTopic, depth: number) => {
      maxDepth = Math.max(maxDepth, depth);
      const m = getCellMeasurement(t);
      const neededW = Math.max(minColW, m.width + cellPadX * 2 + (depth === 1 ? 10 : 4));
      colWidths.set(depth, Math.max(colWidths.get(depth) ?? 0, neededW));
      if (!t.collapsed) {
        for (const c of t.children) scanCols(c, depth + 1);
      }
    };
    for (const child of parent.children) scanCols(child, 1);

    // Pre-compute hierarchy column X offsets (relative to tableLeft)
    const colOffsets = new Map<number, number>();
    let hierarchyTableW = 0;
    for (let d = 1; d <= maxDepth; d++) {
      colOffsets.set(d, hierarchyTableW);
      hierarchyTableW += colWidths.get(d) ?? minColW;
    }

    // Pre-compute property column X offsets (appended right of hierarchy columns)
    const propColOffsets = new Map<string, number>();
    let totalPropW = 0;
    for (const key of propertyKeys) {
      propColOffsets.set(key, hierarchyTableW + totalPropW);
      totalPropW += propColWidths.get(key) ?? minPropColW;
    }

    const rawTableW = hierarchyTableW + totalPropW;
    const totalTableW = Math.max(rawTableW, parentNode.box.width + cellPadX * 2);
    // If parentNode is wider than columns combined, distribute extra width to last property column or last hierarchy column
    const extraW = totalTableW - rawTableW;
    if (extraW > 0) {
      if (hasProperties) {
        const lastKey = propertyKeys[propertyKeys.length - 1];
        propColWidths.set(lastKey, (propColWidths.get(lastKey) ?? minPropColW) + extraW);
      } else {
        colWidths.set(maxDepth, (colWidths.get(maxDepth) ?? minColW) + extraW);
        hierarchyTableW += extraW;
      }
    }

    // 3. Measure exact merged row heights (zero gap -> crisp shared gridlines)
    const rowHeights = new Map<string, number>();
    const measureRowH = (t: MindmapTopic): number => {
      const m = getCellMeasurement(t);
      const selfH = Math.max(minRowH, m.height + cellPadY * 2);
      if (t.collapsed || t.children.length === 0) {
        rowHeights.set(t.id, selfH);
        return selfH;
      }
      const kidsH = t.children.reduce((acc, c) => acc + measureRowH(c), 0);
      const h = Math.max(selfH, kidsH);
      rowHeights.set(t.id, h);
      return h;
    };
    const bodyH = parent.children.reduce((acc, c) => acc + measureRowH(c), 0);

    // 3. Position table centered under a flush top header band containing parentNode
    const headerPadY = 14;
    const headerH = parentNode.box.height + headerPadY * 2;
    const colHeaderH = hasProperties ? 32 : 0;
    const tableLeft = parentNode.box.x + parentNode.box.width / 2 - totalTableW / 2;
    const tableTop = parentNode.box.y - headerPadY;
    const colHeaderTop = tableTop + headerH;
    const bodyTop = colHeaderTop + colHeaderH;
    const tableRight = tableLeft + totalTableW;
    const tableBottom = bodyTop + bodyH;
    const hierarchyRight = hasProperties ? tableLeft + hierarchyTableW : tableRight;
    const gridColor = ctx.palette.cardBorder;

    const tableBounds: LayoutBox = {
      x: tableLeft,
      y: tableTop,
      width: totalTableW,
      height: headerH + colHeaderH + bodyH,
    };

    // Fast path for dry-run subtree metric probes: exact bounds already computed above!
    if (ctx.dryRun) {
      return unionBox(parentNode.box, tableBounds);
    }

    // Subtle header background fill
    const rad = 12;
    const headerBgPath =
      `M ${r(tableLeft + rad)} ${r(tableTop)} H ${r(tableRight - rad)} ` +
      `Q ${r(tableRight)} ${r(tableTop)} ${r(tableRight)} ${r(tableTop + rad)} ` +
      `V ${r(colHeaderTop)} H ${r(tableLeft)} V ${r(tableTop + rad)} ` +
      `Q ${r(tableLeft)} ${r(tableTop)} ${r(tableLeft + rad)} ${r(tableTop)} Z`;
    ctx.edges.push({
      id: `tt-hdrbg:${parent.id}`,
      fromId: parent.id,
      toId: parent.id,
      kind: "tapered",
      svgPath: headerBgPath,
      fillPath: headerBgPath,
      bounds: { x: tableLeft, y: tableTop, width: totalTableW, height: headerH },
      color: mixHexWithAlpha(parentNode.accentColor, ctx.palette.isDark ? 0.16 : 0.06),
      strokeWidth: 0,
      handdrawn: false,
      seed: fnv1aSeed(`tt-hdr:${parent.id}`),
    });

      // Place cells recursively with flush right-edge spanning for shallow leaves
    const gridLines: string[] = [`M ${r(tableLeft)} ${r(colHeaderTop)} H ${r(tableRight)}`];

    if (hasProperties) {
      // Column Header sub-band fill + dividers + structured column header metadata
      const colHdrPath = `M ${r(tableLeft)} ${r(colHeaderTop)} H ${r(tableRight)} V ${r(bodyTop)} H ${r(tableLeft)} Z`;
      ctx.edges.push({
        id: `tt-colhdrbg:${parent.id}`,
        fromId: parent.id,
        toId: parent.id,
        kind: "tapered",
        svgPath: colHdrPath,
        fillPath: colHdrPath,
        bounds: { x: tableLeft, y: colHeaderTop, width: totalTableW, height: colHeaderH },
        color: mixHexWithAlpha(parentNode.accentColor, ctx.palette.isDark ? 0.22 : 0.11),
        strokeWidth: 0,
        handdrawn: false,
        seed: fnv1aSeed(`tt-colhdrbg:${parent.id}`),
      });
      gridLines.push(`M ${r(tableLeft)} ${r(bodyTop)} H ${r(tableRight)}`);

      const isEn = !isChineseLocale(getLocale());
      for (let d = 1; d <= maxDepth; d++) {
        const cx = tableLeft + (colOffsets.get(d) ?? 0);
        const cw = colWidths.get(d) ?? minColW;
        if (d > 1) {
          gridLines.push(`M ${r(cx)} ${r(colHeaderTop)} V ${r(bodyTop)}`);
        }
        const label =
          d === 1
            ? isEn
              ? "Category"
              : "分类 / 主题"
            : isEn
              ? `Level ${d}`
              : `子项 ${d}`;
        ctx.tableHeaders.push({
          id: `tt-hdr:${parent.id}:d${d}`,
          label,
          box: { x: cx, y: colHeaderTop, width: cw, height: colHeaderH },
          kind: "hierarchy",
        });
      }

      for (const key of propertyKeys) {
        const px = tableLeft + (propColOffsets.get(key) ?? hierarchyTableW);
        const pw = propColWidths.get(key) ?? minPropColW;
        gridLines.push(`M ${r(px)} ${r(colHeaderTop)} V ${r(tableBottom)}`);
        ctx.tableHeaders.push({
          id: `tt-hdr:${parent.id}:p:${key}`,
          label: key,
          box: { x: px, y: colHeaderTop, width: pw, height: colHeaderH },
          kind: "property",
          propertyKey: key,
        });
      }
    }

    const placeCell = (
      t: MindmapTopic,
      depth: number,
      rowY: number,
      allocatedH: number,
      parentCell: LayoutNode,
      inheritedProps?: ReadonlyMap<string, string>,
    ) => {
      const colX = tableLeft + (colOffsets.get(depth) ?? 0);
      const isLeaf = t.collapsed || t.children.length === 0;
      const cellW = isLeaf ? hierarchyRight - colX : (colWidths.get(depth) ?? minColW);
      const m = getCellMeasurement(t);

      // Merge ancestor properties with this topic's own properties (child overrides ancestor)
      // so non-leaf topic properties appear in aligned leaf rows instead of being dropped.
      let mergedProps: Map<string, string> | ReadonlyMap<string, string> | undefined = inheritedProps;
      if (hasProperties && t.properties?.length) {
        const nextMap = new Map<string, string>(inheritedProps);
        for (const prop of t.properties) {
          nextMap.set(prop.key, prop.value);
        }
        mergedProps = nextMap;
      }

      const nodeX = colX + (depth === 1 ? cellPadX + 4 : cellPadX);
      const nodeY = rowY + (allocatedH - m.height) / 2;
      const node = ctx.makeLayoutNode(t, nodeX, nodeY, "right");
      if (hasProperties && t.properties?.length) {
        // Align rendered card box with inline-properties-omitted measurement (no phantom whitespace)
        const dx = node.box.x - nodeX;
        const dy = node.box.y - nodeY;
        const hasCallout = m.calloutHeight > 0;
        node.box = { x: nodeX + dx, y: nodeY + dy, width: m.width, height: m.height };
        node.contentBox = hasCallout
          ? {
              x: node.box.x + Math.round((m.width - m.contentWidth) * 0.5),
              y: node.box.y + m.calloutHeight + 10,
              width: m.contentWidth,
              height: m.contentHeight,
            }
          : node.box;
        if (hasCallout) {
          node.calloutBox = {
            x: node.box.x + Math.round((m.width - m.calloutWidth) * 0.5),
            y: node.box.y,
            width: m.calloutWidth,
            height: m.calloutHeight,
          };
        }
      }

      // Clean flat cell typography inside the table (no ugly double-border box inside box)
      if (!t.style?.fillColor) {
        node.fillColor = "#00000000";
        node.isDarkBg = ctx.palette.isDark;
        if (!t.style?.textColor) {
          node.textColor = ctx.palette.isDark ? "#F8FAFCFF" : ctx.palette.textPrimary;
        }
      }
      if (!t.style?.strokeColor) node.strokeWidth = 0;
      node.underlineMode = false;
      if (hasProperties) node.propertiesInTable = true;
      ctx.nodes.set(t.id, node);
      if (node.box.x !== nodeX || node.box.y !== nodeY) {
        ctx.edges.push(createStandardEdge(parentCell, node, anchorForSide(parentCell, "right"),
          anchorForSide(node, "left"), ctx, { forceKind: "elbow" }));
      }

      // Subtle Level-1 rainbow left accent bar + faint tint
      if (depth === 1) {
        const tintPath = `M ${r(colX)} ${r(rowY)} H ${r(colX + cellW)} V ${r(rowY + allocatedH)} H ${r(colX)} Z`;
        ctx.edges.push({
          id: `tt-tint:${t.id}`,
          fromId: parent.id,
          toId: t.id,
          kind: "tapered",
          svgPath: tintPath,
          fillPath: tintPath,
          bounds: { x: colX, y: rowY, width: cellW, height: allocatedH },
          color: mixHexWithAlpha(node.accentColor, ctx.palette.isDark ? 0.14 : 0.06),
          strokeWidth: 0,
          handdrawn: false,
          seed: fnv1aSeed(`tt-tint:${t.id}`),
        });

        const barPath = `M ${r(colX + 2)} ${r(rowY + 6)} V ${r(rowY + allocatedH - 6)}`;
        ctx.edges.push({
          id: `tt-bar:${t.id}`,
          fromId: parent.id,
          toId: t.id,
          kind: "table-cell",
          svgPath: barPath,
          bounds: { x: colX, y: rowY, width: 6, height: allocatedH },
          color: node.accentColor,
          strokeWidth: 3.5,
          handdrawn: false,
          seed: fnv1aSeed(`tt-bar:${t.id}`),
        });
      }

      // Emit aligned structured property cells for leaf rows (inheriting non-leaf ancestor properties when not overridden)
      if (hasProperties && isLeaf) {
        for (const key of propertyKeys) {
          const px = tableLeft + (propColOffsets.get(key) ?? hierarchyTableW);
          const pw = propColWidths.get(key) ?? minPropColW;
          const val = mergedProps?.get(key) ?? "";
          ctx.tableCells.push({
            id: `tt-cell:${t.id}:${key}`,
            topicId: t.id,
            propertyKey: key,
            value: val,
            box: { x: px, y: rowY, width: pw, height: allocatedH },
          });
        }
        if (rowY + allocatedH < tableBottom - 0.5) {
          gridLines.push(`M ${r(hierarchyRight)} ${r(rowY + allocatedH)} H ${r(tableRight)}`);
        }
      }

      // Horizontal divider at bottom of this cell (skip outermost bottom border)
      if (rowY + allocatedH < tableBottom - 0.5) {
        gridLines.push(`M ${r(colX)} ${r(rowY + allocatedH)} H ${r(colX + cellW)}`);
      }

      if (!isLeaf) {
        // Vertical divider separating this cell from its children column
        const divX = colX + cellW;
        gridLines.push(`M ${r(divX)} ${r(rowY)} V ${r(rowY + allocatedH)}`);

        const kidsSum = t.children.reduce((acc, c) => acc + (rowHeights.get(c.id) ?? minRowH), 0);
        const scale = kidsSum > 0 ? allocatedH / kidsSum : 1;
        let cy = rowY;
        for (let i = 0; i < t.children.length; i++) {
          const c = t.children[i];
          const ch =
            i === t.children.length - 1
              ? rowY + allocatedH - cy
              : (rowHeights.get(c.id) ?? minRowH) * scale;
          placeCell(c, depth + 1, cy, ch, node, mergedProps);
          cy += ch;
        }
      }
    };

    let cursorY = bodyTop;
    for (const child of parent.children) {
      const ch = rowHeights.get(child.id) ?? minRowH;
      placeCell(child, 1, cursorY, ch, parentNode);
      cursorY += ch;
    }

    // Emit shared inner hairline gridlines
    ctx.edges.push({
      id: `tt-grid:${parent.id}`,
      fromId: parent.id,
      toId: parent.children[0].id,
      kind: "table-cell",
      svgPath: gridLines.join(" "),
      bounds: tableBounds,
      color: gridColor,
      strokeWidth: 1,
      handdrawn: false,
      seed: fnv1aSeed(`tt-grid:${parent.id}`),
    });

    // Emit crisp unified outer rounded border
    const outerPath =
      `M ${r(tableLeft + rad)} ${r(tableTop)} H ${r(tableRight - rad)} ` +
      `Q ${r(tableRight)} ${r(tableTop)} ${r(tableRight)} ${r(tableTop + rad)} ` +
      `V ${r(tableBottom - rad)} Q ${r(tableRight)} ${r(tableBottom)} ${r(tableRight - rad)} ${r(tableBottom)} ` +
      `H ${r(tableLeft + rad)} Q ${r(tableLeft)} ${r(tableBottom)} ${r(tableLeft)} ${r(tableBottom - rad)} ` +
      `V ${r(tableTop + rad)} Q ${r(tableLeft)} ${r(tableTop)} ${r(tableLeft + rad)} ${r(tableTop)} Z`;
    ctx.edges.push({
      id: `tt-outer:${parent.id}`,
      fromId: parent.id,
      toId: parent.children[0].id,
      kind: "table-cell",
      svgPath: outerPath,
      bounds: tableBounds,
      color: gridColor,
      strokeWidth: 1.5,
      handdrawn: false,
      seed: fnv1aSeed(`tt-outer:${parent.id}`),
    });

    return unionBox(parentNode.box, tableBounds);
  },
};
