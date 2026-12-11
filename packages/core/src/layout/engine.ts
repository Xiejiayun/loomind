import RBush from "rbush";
import { DEFAULT_FLOATING_POSITION, richTextToPlainText } from "../model/document.js";
import type {
  MindmapDocument,
  MindmapSheet,
  MindmapStructure,
  MindmapThemeConfig,
  MindmapTopic,
  TopicShape,
  TopicThemeRole,
  TopicStyleOverride,
} from "../model/document.js";
import { findTopicLocation } from "../store/reducer.js";
import { getThemePalette } from "../theme/palettes.js";
import { getSkeleton } from "../theme/skeletons.js";
import { compositeHexOverBg, isDarkFill, mixHexWithAlpha, type DepthStyleToken } from "../theme/tokens.js";
import { CALLOUT_GAP, measureTopicBox } from "./box-anatomy.js";
import {
  attachEdgeLabel,
  measureEdgeLabel,
  type MeasuredEdgeLabel,
} from "./edge-label.js";
import { HeadlessTextMeasurer, type TextMeasurer } from "./measurer.js";
import { routeRelationships } from "./routing.js";
import { braceStructurePlugin } from "./structures/brace.js";
import { fishboneStructurePlugin } from "./structures/fishbone.js";
import { unionBox } from "./structures/flextree-util.js";
import { indentedStructurePlugin } from "./structures/indented.js";
import { logicStructurePlugin } from "./structures/logic.js";
import { matrixStructurePlugin } from "./structures/matrix.js";
import { mindmapStructurePlugin } from "./structures/mindmap.js";
import { orgStructurePlugin } from "./structures/org.js";
import { timelineStructurePlugin } from "./structures/timeline.js";
import { treeTableStructurePlugin } from "./structures/tree-table.js";
import {
  buildBoundaryPath,
  buildHorizontalSummaryBracePath,
  buildRoughSvgPath,
  buildSummaryBracePath,
  fnv1aSeed,
} from "./svg-paths.js";
import type {
  BranchDragOffset,
  LayoutBoundary,
  LayoutBox,
  LayoutBuildContext,
  LayoutEdge,
  LayoutNode,
  LayoutSummary,
  LayoutTableCell,
  LayoutTableHeader,
  MindmapLayoutResult,
  NodeMeasurement,
  SpatialEdgeItem,
  SpatialItem,
  StructureLayoutPlugin,
  TopicStats,
} from "./types.js";

const STRUCTURE_REGISTRY = new Map<MindmapStructure, StructureLayoutPlugin>([
  ["mindmap", mindmapStructurePlugin],
  ["logic", logicStructurePlugin],
  ["org", orgStructurePlugin],
  ["brace", braceStructurePlugin],
  ["indented", indentedStructurePlugin],
  ["timeline", timelineStructurePlugin],
  ["fishbone", fishboneStructurePlugin],
  ["treeTable", treeTableStructurePlugin],
  ["matrix", matrixStructurePlugin],
]);

const BUILTIN_STRUCTURE_LAYOUTS = new Map(
  [...STRUCTURE_REGISTRY].map(([id, plugin]) => [id, plugin.layoutChildren]),
);

export function registerStructurePlugin(plugin: StructureLayoutPlugin): void {
  STRUCTURE_REGISTRY.set(plugin.structure, plugin);
}

/** Custom plugins may use metadata that the built-in layouts ignore. */
export function hasCustomStructurePlugins(): boolean {
  for (const [id, plugin] of STRUCTURE_REGISTRY) {
    if (plugin.layoutChildren !== BUILTIN_STRUCTURE_LAYOUTS.get(id)) return true;
  }
  return false;
}

export function getStructurePlugin(structure: MindmapStructure): StructureLayoutPlugin {
  return STRUCTURE_REGISTRY.get(structure) ?? logicStructurePlugin;
}

function spacingMultiplier(spacing: MindmapSheet["spacing"]): number {
  if (spacing === "compact") return 0.78;
  if (spacing === "spacious") return 1.32;
  return 1.0;
}

function topicMeasureHash(topic: MindmapTopic, token: DepthStyleToken, hasTaskSummary: boolean): string {
  const titleText = richTextToPlainText(topic.title);
  const style = topic.style;
  const base = `${titleText}\x1f${topic.shape ?? ""}\x1f${topic.customWidth ?? ""}\x1f${
    style?.fontSize ?? token.fontSize
  }\x1f${style?.fontWeight ?? token.fontWeight}\x1f${style?.fontFamily ?? ""}\x1f${
    style?.strokeWidth ?? token.strokeWidth
  }\x1f${token.paddingX}\x1f${token.paddingY}\x1f${topic.task?.status ?? ""}\x1f${
    hasTaskSummary ? 1 : 0
  }\x1f${topic.note?.text ? 1 : 0}\x1f${topic.href?.target ? 1 : 0}`;
  if (
    !topic.subtitle &&
    !topic.markers?.length &&
    !topic.stickerId &&
    !topic.labels?.length &&
    !topic.properties?.length &&
    !topic.callout &&
    !topic.equation &&
    !topic.image &&
    !topic.provenance
  ) {
    return base;
  }
  const sub = topic.subtitle ?? "";
  const markers = topic.markers?.length ? topic.markers.join(",") : "";
  const labels = topic.labels?.length ? topic.labels.join("\x1e") : "";
  const props = topic.properties?.length
    ? topic.properties.map((p) => `${p.key}:${p.value}:${p.kind ?? ""}`).join("\x1e")
    : "";
  const callout = topic.callout ? richTextToPlainText(topic.callout.title) : "";
  const img = topic.image
    ? `${topic.image.resourceId}:${topic.image.width}x${topic.image.height}:${topic.image.pos}`
    : "";
  const cites = topic.provenance
    ? `${topic.provenance.origin}:${topic.provenance.citations?.length ?? 0}:${topic.provenance.citations?.[0]?.locator ?? ""}:${topic.provenance.citations?.[0]?.page ?? ""}:${topic.provenance.citations?.[0]?.paragraph ?? ""}:${topic.provenance.citations?.[0]?.firstLine ?? ""}:${topic.provenance.citations?.[0]?.lastLine ?? ""}`
    : "";
  return `${base}\x1f${sub}\x1f${markers}\x1f${topic.stickerId ?? ""}\x1f${labels}\x1f${props}\x1f${callout}\x1f${
    topic.equation?.latex ?? ""
  }\x1f${img}\x1f${cites}`;
}

interface LayoutOptions {
  drillRootId?: string | null;
  appearance?: "dark" | "light";
}

interface MeasureCacheEntry {
  isPlain: boolean;
  titleText: string;
  token: DepthStyleToken;
  hasTaskSummary: boolean;
  hash: string;
  measurement: NodeMeasurement;
}

interface DefaultNodePreset {
  accentColor: string;
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  textColor: string;
  fontSize: number;
  fontWeight: 400 | 500 | 600 | 700;
  paddingX: number;
  paddingY: number;
  cornerRadius: number;
  shape: Exclude<TopicShape, "auto">;
  underlineMode: boolean;
  isDarkBg: boolean;
}

function isPlainMeasureTopic(topic: MindmapTopic): boolean {
  return !(
    topic.style ||
    topic.shape ||
    topic.customWidth !== undefined ||
    topic.task ||
    topic.note ||
    topic.href ||
    topic.subtitle ||
    topic.markers?.length ||
    topic.stickerId ||
    topic.labels?.length ||
    topic.properties?.length ||
    topic.callout ||
    topic.equation ||
    topic.image ||
    topic.provenance
  );
}

const zeroOffset = { dx: 0, dy: 0 };

export class LayoutEngine {
  private measureCache = new Map<string, MeasureCacheEntry>();
  private edgeLabelCache = new Map<string, MeasuredEdgeLabel>();
  private seedCache = new Map<string, number>();
  private measurer: TextMeasurer;

  constructor(measurer?: TextMeasurer) {
    this.measurer = measurer ?? new HeadlessTextMeasurer();
  }

  setMeasurer(measurer: TextMeasurer): void {
    this.measurer = measurer;
    this.measureCache.clear();
    this.edgeLabelCache.clear();
  }

  private getTopicSeed(id: string): number {
    let seed = this.seedCache.get(id);
    if (seed !== undefined) return seed;
    seed = fnv1aSeed(id);
    if (this.seedCache.size > 16_384) this.seedCache.clear();
    this.seedCache.set(id, seed);
    return seed;
  }

  compute(doc: MindmapDocument, sheetId?: string, opts?: LayoutOptions): MindmapLayoutResult {
    return this.place(this.measureSheet(doc, sheetId, opts));
  }

  prepare(doc: MindmapDocument, sheetId?: string, opts?: LayoutOptions) {
    const measured = this.measureSheet(doc, sheetId, opts);
    return (dragOffset?: BranchDragOffset) => this.place(measured, dragOffset);
  }

  private measureSheet(doc: MindmapDocument, sheetId?: string, opts?: LayoutOptions) {
    const sheet =
      doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
    const theme: MindmapThemeConfig = { ...doc.theme, ...sheet.theme };
    const skeleton = getSkeleton(theme.skeletonId);
    const palette = getThemePalette(theme, opts?.appearance);
    const spacingScale = spacingMultiplier(sheet.spacing);

    const activeRoot =
      opts?.drillRootId
        ? findTopicLocation(sheet, opts.drillRootId)?.topic ?? sheet.rootTopic
        : sheet.rootTopic;

    // Stage 1: Stats DFS (also populates O(1) topicById & visibleWeight in a single pass)
    const stats = new Map<string, TopicStats>();
    const offsets = new Map<string, typeof zeroOffset>();
    const topicById = new Map<string, MindmapTopic>();
    const collectStats = (
      topic: MindmapTopic,
      depth: number,
      branchIndex: number,
      inherited = zeroOffset,
    ): { done: number; total: number; totalDescendants: number; visibleWeight: number } => {
      topicById.set(topic.id, topic);
      const offset = topic.manualOffset ? {
        dx: inherited.dx + topic.manualOffset.dx,
        dy: inherited.dy + topic.manualOffset.dy,
      } : inherited;
      if (offset !== zeroOffset) offsets.set(topic.id, offset);
      let done = topic.task?.status === "done" ? 1 : 0;
      let total = topic.task ? 1 : 0;
      let desc = 0;
      let visibleWeight = 1;

      const kids = topic.children;
      const kidsLen = kids.length;
      const isCollapsed = Boolean(topic.collapsed);
      for (let i = 0; i < kidsLen; i++) {
        const childBranch = depth === 0 ? i : branchIndex;
        const c = collectStats(kids[i], depth + 1, childBranch, offset);
        done += c.done;
        total += c.total;
        desc += 1 + c.totalDescendants;
        if (!isCollapsed) visibleWeight += c.visibleWeight;
      }

      const taskSummary =
        total > 0 && kidsLen > 0 ? { done, total } : undefined;
      stats.set(topic.id, {
        depth,
        branchIndex,
        taskSummary,
        hiddenCount: isCollapsed ? desc : 0,
        visibleWeight: isCollapsed ? 1 : visibleWeight,
      });

      return { done, total, totalDescendants: desc, visibleWeight: isCollapsed ? 1 : visibleWeight };
    };

    collectStats(activeRoot, 0, 0);
    if (!opts?.drillRootId) {
      sheet.floatingTopics.forEach((topic, index) => collectStats(topic, 1, index));
      sheet.summaries.forEach((summary, index) => collectStats(summary.topic, 1, index));
    }

    // Stage 2: Incremental measurements
    const measurements = new Map<string, NodeMeasurement>();
    const edgeLabels = new Map<string, string>();
    const edgeLabelSizes = new Map<string, MeasuredEdgeLabel>();
    const tokenForDepth = (depth: number): DepthStyleToken =>
      depth === 0 ? skeleton.depth0 : depth === 1 ? skeleton.depth1 : skeleton.depth2Plus;

    const styledTopics = new Map<string, MindmapTopic>();
    const topicStyles = theme.topicStyles;
    const measureCache = this.measureCache;
    const edgeLabelCache = this.edgeLabelCache;
    const measurer = this.measurer;

    const measureTree = (source: MindmapTopic, role: TopicThemeRole, parentStyle?: TopicStyleOverride) => {
      let topic = source;
      if (source.edgeLabel) {
        edgeLabels.set(source.id, source.edgeLabel);
        let measuredLabel = edgeLabelCache.get(source.edgeLabel);
        if (!measuredLabel) {
          measuredLabel = measureEdgeLabel(source.edgeLabel, measurer);
          if (edgeLabelCache.size > 4096) edgeLabelCache.clear();
          edgeLabelCache.set(source.edgeLabel, measuredLabel);
        }
        edgeLabelSizes.set(source.id, measuredLabel);
      }
      const preset = topicStyles?.[role];
      if (preset || parentStyle?.lineWidth !== undefined || parentStyle?.lineKind || parentStyle?.lineColor) {
        const { shape, ...defaults } = preset ?? {};
        const style = { lineWidth: parentStyle?.lineWidth, lineKind: parentStyle?.lineKind === "tapered" ? "bezier" as const : parentStyle?.lineKind,
          lineColor: role === "mainTopic" && theme.rainbowBranches ? undefined : parentStyle?.lineColor,
          ...defaults, ...source.style };
        if (source.style?.fillColor && !source.style.fillPattern && style.fillPattern === "none") style.fillPattern = "solid";
        topic = { ...source, shape: source.shape ?? shape, style };
        styledTopics.set(topic.id, topic);
      }
      const st = stats.get(topic.id)!;
      const token = tokenForDepth(st.depth);
      const hasTaskSummary = st.taskSummary !== undefined;
      const cached = measureCache.get(topic.id);

      if (isPlainMeasureTopic(topic)) {
        const titleText = richTextToPlainText(topic.title);
        if (
          cached &&
          cached.isPlain &&
          cached.token === token &&
          cached.hasTaskSummary === hasTaskSummary &&
          cached.titleText === titleText
        ) {
          measurements.set(topic.id, cached.measurement);
        } else {
          const m = measureTopicBox(topic, token, measurer, hasTaskSummary);
          measureCache.set(topic.id, {
            isPlain: true,
            titleText,
            token,
            hasTaskSummary,
            hash: "",
            measurement: m,
          });
          measurements.set(topic.id, m);
        }
      } else {
        const hash = topicMeasureHash(topic, token, hasTaskSummary);
        if (cached && !cached.isPlain && cached.hash === hash) {
          measurements.set(topic.id, cached.measurement);
        } else {
          const m = measureTopicBox(topic, token, measurer, hasTaskSummary);
          measureCache.set(topic.id, {
            isPlain: false,
            titleText: "",
            token,
            hasTaskSummary,
            hash,
            measurement: m,
          });
          measurements.set(topic.id, m);
        }
      }

      if (!topic.collapsed) {
        const kids = topic.children;
        const childRole: TopicThemeRole = st.depth === 0 ? "mainTopic" : "subTopic";
        const nextParentStyle = topic.style;
        for (let i = 0; i < kids.length; i++) {
          measureTree(kids[i], childRole, nextParentStyle);
        }
      }
    };

    measureTree(activeRoot, "centralTopic");
    if (!opts?.drillRootId) {
      for (const f of sheet.floatingTopics) measureTree(f, "floatingTopic");
      for (const s of sheet.summaries) measureTree(s.topic, "summaryTopic");
    }

    // Evict stale cache entries from deleted topics or switched sheets to bound memory
    if (this.measureCache.size > measurements.size * 2 + 256) {
      for (const cachedId of this.measureCache.keys()) {
        if (!measurements.has(cachedId)) {
          this.measureCache.delete(cachedId);
        }
      }
    }

    return { sheet, theme, skeleton, palette, spacingScale, activeRoot, stats, offsets, topicById, measurements, edgeLabels, edgeLabelSizes, styledTopics, tokenForDepth, opts };
  }

  private place(measured: ReturnType<LayoutEngine["measureSheet"]>, dragOffset?: BranchDragOffset): MindmapLayoutResult {
    const { sheet, theme, skeleton, palette, spacingScale, activeRoot, stats, topicById, measurements, edgeLabels, edgeLabelSizes, styledTopics, tokenForDepth, opts } = measured;
    const offsets = dragOffset ? new Map(measured.offsets) : measured.offsets;
    if (dragOffset) {
      const branch = topicById.get(dragOffset.topicId);
      const shift = (topic: MindmapTopic) => {
        const base = measured.offsets.get(topic.id) ?? zeroOffset;
        offsets.set(topic.id, { dx: base.dx + dragOffset.dx, dy: base.dy + dragOffset.dy });
        if (!topic.collapsed) topic.children.forEach(shift);
      };
      if (branch) shift(branch);
    }

    // Stage 3: Recursive structure placement
    const nodes = new Map<string, LayoutNode>();
    const edges: LayoutEdge[] = [];
    const tableHeaders: LayoutTableHeader[] = [];
    const tableCells: LayoutTableCell[] = [];
    let displacedBounds: LayoutBox | undefined;

    // Precompute default node style presets per (depthBucket, branchColorSlot) once per layout pass.
    const branchCount = palette.branches.length;
    const rainbow = theme.rainbowBranches;
    const buildPreset = (depthBucket: 0 | 1 | 2, branchSlot: number): DefaultNodePreset => {
      const token = depthBucket === 0 ? skeleton.depth0 : depthBucket === 1 ? skeleton.depth1 : skeleton.depth2Plus;
      const branchColor = rainbow ? palette.branches[branchSlot] : palette.branches[0];
      const accentColor = depthBucket === 0 ? palette.rootStroke : branchColor;
      const shape = token.shape;
      const underlineMode = shape === "underline" || token.underlineMode;
      const fillColor =
        depthBucket === 0
          ? palette.rootFill
          : underlineMode
            ? "#00000000"
            : token.softFillAlpha > 0
              ? mixHexWithAlpha(branchColor, token.softFillAlpha)
              : palette.cardBg;
      const strokeWidth = palette.neonGlow && depthBucket === 0 ? 2 : token.strokeWidth;
      const strokeColor =
        depthBucket === 0
          ? palette.rootStroke
          : underlineMode
            ? branchColor
            : token.strokeWidth > 0
              ? branchColor
              : palette.cardBorder;
      const effectiveBg = underlineMode
        ? palette.canvasBg
        : compositeHexOverBg(fillColor, palette.canvasBg);
      const isDarkBg = isDarkFill(effectiveBg);
      const textColor = isDarkBg ? "#FFFFFFFF" : palette.isDark ? "#0F172AFF" : palette.textPrimary;
      return {
        accentColor,
        fillColor,
        strokeColor,
        strokeWidth,
        textColor,
        fontSize: token.fontSize,
        fontWeight: token.fontWeight,
        paddingX: token.paddingX,
        paddingY: token.paddingY,
        cornerRadius: token.cornerRadius,
        shape,
        underlineMode,
        isDarkBg,
      };
    };

    const preset0 = buildPreset(0, 0);
    const presets1 = new Array<DefaultNodePreset>(branchCount);
    const presets2 = new Array<DefaultNodePreset>(branchCount);
    for (let i = 0; i < branchCount; i++) {
      presets1[i] = buildPreset(1, i);
      presets2[i] = buildPreset(2, i);
    }
    const hasTopicStyles = Boolean(theme.topicStyles);
    const hasStyledTopics = styledTopics.size > 0;
    const neonGlow = palette.neonGlow;

    const makeLayoutNode = (
      source: MindmapTopic,
      x: number,
      y: number,
      side: LayoutNode["side"],
    ): LayoutNode => {
      const topic = hasStyledTopics ? (styledTopics.get(source.id) ?? source) : source;
      const st = stats.get(topic.id)!;
      const m = measurements.get(topic.id)!;

      // Fast path for unstyled default topics (95%+ of nodes): O(1) preset lookup, zero color math.
      if (topic.shape === undefined && topic.style === undefined) {
        const preset =
          st.depth === 0
            ? preset0
            : st.depth === 1
              ? presets1[st.branchIndex % branchCount]
              : presets2[st.branchIndex % branchCount];
        const hasCallout = m.calloutHeight > 0;
        const box: LayoutBox = { x, y, width: m.width, height: m.height };
        const contentOffsetX = hasCallout ? Math.round((m.width - m.contentWidth) * 0.5) : 0;
        const contentBox: LayoutBox = hasCallout
          ? { x: x + contentOffsetX, y: y + m.calloutHeight + CALLOUT_GAP, width: m.contentWidth, height: m.contentHeight }
          : box;
        const calloutBox: LayoutBox | undefined = hasCallout
          ? {
              x: x + Math.round((m.width - m.calloutWidth) * 0.5),
              y,
              width: m.calloutWidth,
              height: m.calloutHeight,
            }
          : undefined;

        return {
          id: topic.id,
          depth: st.depth,
          branchIndex: st.branchIndex,
          side,
          box,
          contentBox,
          accentColor: preset.accentColor,
          fillColor: preset.fillColor,
          strokeColor: preset.strokeColor,
          strokeWidth: preset.strokeWidth,
          textColor: preset.textColor,
          fontSize: preset.fontSize,
          fontWeight: preset.fontWeight,
          fontFamily: undefined,
          fillPattern: undefined,
          lineKind: undefined,
          lineWidth: undefined,
          flatStyle: hasTopicStyles,
          paddingX: preset.paddingX,
          paddingY: preset.paddingY,
          cornerRadius: preset.cornerRadius,
          shape: preset.shape,
          underlineMode: preset.underlineMode,
          isDarkBg: preset.isDarkBg,
          neonGlow,
          handdrawnSeed: this.getTopicSeed(topic.id),
          taskSummary: st.taskSummary,
          hiddenCount: st.hiddenCount,
          calloutBox,
        };
      }

      const token = tokenForDepth(st.depth);
      const branchColor = topic.style?.lineColor ?? (rainbow
        ? palette.branches[st.branchIndex % branchCount]
        : palette.branches[0]);
      const accentColor = st.depth === 0 ? palette.rootStroke : branchColor;

      const shape: Exclude<TopicShape, "auto"> =
        topic.shape && topic.shape !== "auto" ? topic.shape : token.shape;
      const explicitNonUnderline = Boolean(
        topic.shape && topic.shape !== "auto" && topic.shape !== "underline",
      );
      const underlineMode = shape === "underline" || (topic.shape === undefined && token.underlineMode);

      const defaultFill =
        st.depth === 0
          ? palette.rootFill
          : underlineMode
            ? "#00000000"
            : token.softFillAlpha > 0
              ? mixHexWithAlpha(branchColor, token.softFillAlpha)
              : explicitNonUnderline
                ? mixHexWithAlpha(branchColor, palette.isDark ? 0.22 : 0.12)
                : palette.cardBg;

      const defaultStrokeWidth =
        explicitNonUnderline && token.strokeWidth === 0
          ? shape === "capsule" || shape === "diamond" || shape === "hexagon" || shape === "cloud"
            ? 1.6
            : 1.2
          : explicitNonUnderline && token.underlineMode
            ? 1.5
            : token.strokeWidth;

      const defaultStroke =
        st.depth === 0
          ? palette.rootStroke
          : underlineMode
            ? branchColor
            : defaultStrokeWidth > 0
              ? branchColor
              : palette.cardBorder;

      const shapeCornerRadius =
        topic.shape && topic.shape !== "auto"
          ? shape === "rounded"
            ? 6
            : shape === "capsule"
              ? 18
              : shape === "pill"
                ? 9999
                : 0
          : token.cornerRadius;

      const pattern = topic.style?.fillPattern;
      const effectiveFill = pattern === "none" ? "#00000000" : topic.style?.fillColor ?? (pattern ? branchColor : defaultFill);
      const effectiveBg = underlineMode
        ? palette.canvasBg
        : compositeHexOverBg(effectiveFill, palette.canvasBg);
      const isDarkBg = isDarkFill(effectiveBg);
      const defaultText = isDarkBg
        ? "#FFFFFFFF"
        : palette.isDark
          ? "#0F172AFF"
          : palette.textPrimary;

      const hasCallout = m.calloutHeight > 0;
      const box: LayoutBox = { x, y, width: m.width, height: m.height };
      const contentOffsetX = hasCallout ? Math.round((m.width - m.contentWidth) * 0.5) : 0;
      const contentBox: LayoutBox = hasCallout
        ? { x: x + contentOffsetX, y: y + m.calloutHeight + CALLOUT_GAP, width: m.contentWidth, height: m.contentHeight }
        : box;
      const calloutBox: LayoutBox | undefined = hasCallout
        ? {
            x: x + Math.round((m.width - m.calloutWidth) * 0.5),
            y,
            width: m.calloutWidth,
            height: m.calloutHeight,
          }
        : undefined;

      return {
        id: topic.id,
        depth: st.depth,
        branchIndex: st.branchIndex,
        side,
        box,
        contentBox,
        accentColor,
        fillColor: effectiveFill,
        strokeColor: topic.style?.strokeColor ?? defaultStroke,
        strokeWidth: topic.style?.strokeWidth ?? (neonGlow && st.depth === 0 ? 2 : defaultStrokeWidth),
        ...(topic.style?.strokeDash ? { strokeDash: topic.style.strokeDash } : {}),
        textColor: topic.style?.textColor ?? defaultText,
        fontSize: topic.style?.fontSize ?? token.fontSize,
        fontWeight: topic.style?.fontWeight ?? token.fontWeight,
        fontFamily: topic.style?.fontFamily,
        fillPattern: pattern,
        lineKind: topic.style?.lineKind,
        lineWidth: topic.style?.lineWidth,
        flatStyle: Boolean(hasTopicStyles || pattern),
        paddingX: token.paddingX,
        paddingY: token.paddingY,
        cornerRadius: topic.style?.cornerRadius ?? shapeCornerRadius,
        shape,
        underlineMode,
        isDarkBg,
        neonGlow,
        handdrawnSeed: this.getTopicSeed(topic.id),
        taskSummary: st.taskSummary,
        hiddenCount: st.hiddenCount,
        calloutBox,
      };
    };

    const hasOffsets = offsets.size > 0;
    const subtreeMetricCache = new Map<string, LayoutBox>();

    // A structure lays out its descendants relative to its already-positioned root. Apply only
    // the remaining offset, before the structure reads node anchors to draw its connectors.
    const createContext = (
      frame: typeof zeroOffset,
      targetNodes: Map<string, LayoutNode>,
      targetEdges: LayoutEdge[],
      targetTableHeaders: LayoutTableHeader[],
      targetTableCells: LayoutTableCell[],
      dryRun: boolean,
    ): LayoutBuildContext => {
      const context: LayoutBuildContext = {
        sheet,
        theme,
        skeleton,
        palette,
        spacingScale,
        stats,
        measurements,
        edgeLabels,
        edgeLabelSizes,
        nodes: targetNodes,
        edges: targetEdges,
        tableHeaders: targetTableHeaders,
        tableCells: targetTableCells,
        measurer: this.measurer,
        dryRun,
        measureTopicWithoutProperties: (source: MindmapTopic) => {
          const styled = hasStyledTopics ? (styledTopics.get(source.id) ?? source) : source;
          const st = stats.get(source.id);
          const token = tokenForDepth(st?.depth ?? 2);
          return measureTopicBox(styled, token, this.measurer, st?.taskSummary !== undefined, {
            omitInlineProperties: true,
          });
        },
        includeVisualBounds(box) {
          if (!dryRun) {
            displacedBounds = displacedBounds ? unionBox(displacedBounds, box) : box;
          }
        },
        makeLayoutNode(topic, x, y, side) {
          if (dryRun || !hasOffsets) return makeLayoutNode(topic, x, y, side);
          const offset = offsets.get(topic.id) ?? zeroOffset;
          return makeLayoutNode(topic, x + (offset.dx - frame.dx), y + (offset.dy - frame.dy), side);
        },
        measureSubtree(topic, side, inheritedStructure) {
          const m = measurements.get(topic.id)!;
          if (topic.collapsed || topic.children.length === 0) {
            return { x: 0, y: 0, width: m.width, height: m.height };
          }
          const structure = topic.structure ?? inheritedStructure;
          const cacheKey = `${topic.id}:${side}:${structure}`;
          const cached = subtreeMetricCache.get(cacheKey);
          if (cached) return cached;
          const scratchNodes = new Map<string, LayoutNode>();
          const scratchCtx = createContext(zeroOffset, scratchNodes, [], [], [], true);
          const box = scratchCtx.placeSubtree(topic, 0, 0, side, structure);
          subtreeMetricCache.set(cacheKey, box);
          return box;
        },
        placeSubtree(topic, originX, originY, side, inheritedStructure) {
          const node = context.makeLayoutNode(topic, originX, originY, side);
          targetNodes.set(topic.id, node);
          let box = node.box;
          if (!topic.collapsed && topic.children.length > 0) {
            const plugin = getStructurePlugin(topic.structure ?? inheritedStructure);
            const offset = dryRun ? zeroOffset : (offsets.get(topic.id) ?? zeroOffset);
            const childCtx =
              offset === frame
                ? context
                : createContext(offset, targetNodes, targetEdges, targetTableHeaders, targetTableCells, dryRun);
            box = plugin.layoutChildren(topic, node, childCtx);
          }
          // Return the automatic slot for packing siblings; canvas bounds also include displaced geometry.
          if (!dryRun && (node.box.x !== originX || node.box.y !== originY)) {
            context.includeVisualBounds(box);
            return { ...box, x: box.x - (node.box.x - originX), y: box.y - (node.box.y - originY) };
          }
          return box;
        },
      };
      return context;
    };
    const ctx = createContext(zeroOffset, nodes, edges, tableHeaders, tableCells, false);

    const rootM = measurements.get(activeRoot.id)!;
    let totalBounds = ctx.placeSubtree(
      activeRoot,
      -rootM.width / 2,
      -rootM.height / 2,
      "center",
      activeRoot.structure ?? sheet.structure,
    );

    // Stage 4: Floating Topics, Summaries, Boundaries
    const summaries: LayoutSummary[] = [];
    const boundaries: LayoutBoundary[] = [];

    if (!opts?.drillRootId) {
      for (const f of sheet.floatingTopics) {
        const pos = f.floatingPos ?? DEFAULT_FLOATING_POSITION;
        const fBox = ctx.placeSubtree(f, pos.x, pos.y, "right", f.structure ?? "logic");
        totalBounds = unionBox(totalBounds, fBox);
      }

      for (const s of sheet.summaries) {
        const parentTopic = topicById.get(s.parentId);
        if (!parentTopic) continue;
        const slice = parentTopic.children.slice(s.startIndex, s.endIndex + 1);
        const subBox = collectVisibleSubtreeBox(slice, nodes);
        if (!subBox) continue;

        const sliceNodes = slice.map((c) => nodes.get(c.id)).filter((n): n is LayoutNode => Boolean(n));
        const firstNode = sliceNodes[0];
        const allVertical = sliceNodes.length > 0 && sliceNodes.every((n) => n.side === "bottom" || n.side === "top");
        const sumM = measurements.get(s.topic.id)!;

        // Collect topic IDs inside the summarized slice so collision avoidance ignores them
        const sliceIds = new Set<string>();
        const collectSliceIds = (t: MindmapTopic) => {
          sliceIds.add(t.id);
          if (!t.collapsed) {
            for (let i = 0; i < t.children.length; i++) collectSliceIds(t.children[i]);
          }
        };
        for (let i = 0; i < slice.length; i++) collectSliceIds(slice[i]);

        if (allVertical) {
          const isTop = firstNode?.side === "top";
          let braceY = isTop ? subBox.y - 16 : subBox.y + subBox.height + 16;
          // Push brace clear of any non-slice node intruding in the horizontal span
          for (const other of nodes.values()) {
            if (sliceIds.has(other.id)) continue;
            if (other.box.x < subBox.x + subBox.width && other.box.x + other.box.width > subBox.x) {
              if (isTop && other.box.y < subBox.y && other.box.y + other.box.height + 14 > braceY - 14 - sumM.height) {
                braceY = Math.min(braceY, other.box.y - 14);
              } else if (!isTop && other.box.y + other.box.height > subBox.y + subBox.height && other.box.y - 14 < braceY + 14 + sumM.height) {
                braceY = Math.max(braceY, other.box.y + other.box.height + 14);
              }
            }
          }
          const rawBracePath = buildHorizontalSummaryBracePath(
            braceY,
            subBox.x,
            subBox.x + subBox.width,
            isTop ? -1 : 1,
            s.brace,
            14,
          );
          const bracePath = theme.handdrawn
            ? buildRoughSvgPath(rawBracePath, fnv1aSeed(`sum:${s.id}`))
            : rawBracePath;
          const sumX = subBox.x + (subBox.width - sumM.width) / 2;
          const sumY = isTop ? braceY - 14 - sumM.height : braceY + 14;
          const placedSumBox = ctx.placeSubtree(
            s.topic,
            sumX,
            sumY,
            isTop ? "top" : "bottom",
            s.topic.structure ?? "org",
          );
          totalBounds = unionBox(totalBounds, { x: subBox.x, y: braceY - 8, width: subBox.width, height: 16 });
          totalBounds = unionBox(totalBounds, placedSumBox);
          summaries.push({
            id: s.id,
            bracePath,
            color: firstNode?.accentColor ?? palette.branches[0],
            topicId: s.topic.id,
          });
          continue;
        }

        const isLeft = firstNode?.side === "left";
        let braceX = isLeft ? subBox.x - 16 : subBox.x + subBox.width + 16;
        // Ensure brace + summary box clear any non-slice node overlapping the vertical span
        const sumY = subBox.y + (subBox.height - sumM.height) / 2;
        const bandTop = Math.min(subBox.y, sumY);
        const bandBottom = Math.max(subBox.y + subBox.height, sumY + sumM.height);
        for (const other of nodes.values()) {
          if (sliceIds.has(other.id)) continue;
          if (other.box.y < bandBottom && other.box.y + other.box.height > bandTop) {
            if (isLeft && other.box.x < subBox.x && other.box.x + other.box.width > braceX - 14 - sumM.width - 8) {
              braceX = Math.min(braceX, other.box.x - 16);
            } else if (!isLeft && other.box.x + other.box.width > subBox.x + subBox.width && other.box.x < braceX + 14 + sumM.width + 8) {
              braceX = Math.max(braceX, other.box.x + other.box.width + 16);
            }
          }
        }
        const rawBracePath = buildSummaryBracePath(
          braceX,
          subBox.y,
          subBox.y + subBox.height,
          isLeft ? -1 : 1,
          s.brace,
          14,
        );
        const bracePath = theme.handdrawn
          ? buildRoughSvgPath(rawBracePath, fnv1aSeed(`sum:${s.id}`))
          : rawBracePath;
        const sumX = isLeft ? braceX - 14 - sumM.width : braceX + 14;
        const placedSumBox = ctx.placeSubtree(
          s.topic,
          sumX,
          sumY,
          isLeft ? "left" : "right",
          s.topic.structure ?? "logic",
        );
        totalBounds = unionBox(totalBounds, { x: braceX - 8, y: subBox.y, width: 16, height: subBox.height });
        totalBounds = unionBox(totalBounds, placedSumBox);
        summaries.push({
          id: s.id,
          bracePath,
          color: firstNode?.accentColor ?? palette.branches[0],
          topicId: s.topic.id,
        });
      }

      for (const b of sheet.boundaries) {
        let targets: MindmapTopic[] = [];
        if (b.target.kind === "subtree") {
          const targetTopic = topicById.get(b.target.topicId);
          if (targetTopic) targets = [targetTopic];
        } else {
          const parentTopic = topicById.get(b.target.parentId);
          if (parentTopic) targets = parentTopic.children.slice(b.target.startIndex, b.target.endIndex + 1);
        }
        const subBox = collectVisibleSubtreeBox(targets, nodes);
        if (!subBox) continue;

        const padded: LayoutBox = {
          x: subBox.x - 16,
          y: subBox.y - 16,
          width: subBox.width + 32,
          height: subBox.height + 32,
        };
        const firstNode = targets[0] ? nodes.get(targets[0].id) : undefined;
        const baseColor = b.style?.strokeColor ?? firstNode?.accentColor ?? palette.branches[0];
        const fillColor = b.style?.fillColor ?? mixHexWithAlpha(baseColor, 0.08);
        const badgeColor = b.style?.badgeColor ?? baseColor;
        const badgeBox: LayoutBox | undefined = b.title
          ? (() => {
              const measuredTitle = this.measurer.measurePlainText(b.title, {
                fontSize: 11,
                fontWeight: 600,
                maxWidth: 320,
              });
              return {
                x: padded.x + 14,
                y: padded.y - 11,
                width: Math.max(44, Math.ceil(measuredTitle.width) + 18),
                height: 22,
              };
            })()
          : undefined;

        boundaries.push({
          id: b.id,
          svgPath: buildBoundaryPath(padded, b.shape),
          badgeBox,
          title: b.title,
          fillColor,
          strokeColor: baseColor,
          badgeColor,
        });
        totalBounds = unionBox(totalBounds, padded);
        if (badgeBox) totalBounds = unionBox(totalBounds, badgeBox);
      }
    }

    // Stage 4.5: Propagate child topic.edgeLabel onto any incoming parent->child LayoutEdge
    // not already positioned by its structure plugin, and ensure labelBox/labelLines are set.
    if (edgeLabels.size > 0) {
      for (let i = 0; i < edges.length; i++) {
        const edge = edges[i];
        if (!edge.id.startsWith("e:")) continue;
        const label = edge.label ?? edgeLabels.get(edge.toId);
        if (!label) continue;
        const measuredLabel = edgeLabelSizes.get(edge.toId) ?? measureEdgeLabel(label, this.measurer);
        if (edge.label && edge.labelPos && edge.labelBox && edge.labelLines) continue;
        if (edge.labelPos) {
          attachEdgeLabel(edge, label, measuredLabel, edge.labelPos);
          continue;
        }
        const fromNode = nodes.get(edge.fromId);
        const toNode = nodes.get(edge.toId);
        const from = fromNode?.contentBox;
        const to = toNode?.contentBox;
        if (from && to) {
          const fromCx = from.x + from.width / 2;
          const fromCy = from.y + from.height / 2;
          const toCx = to.x + to.width / 2;
          const toCy = to.y + to.height / 2;
          const horizontal = Math.abs(toCx - fromCx) > Math.abs(toCy - fromCy);
          if (horizontal) {
            const x0 = toCx >= fromCx ? Math.min(from.x + from.width, to.x) : Math.max(from.x, to.x + to.width);
            const x1 = toCx >= fromCx ? Math.max(from.x + from.width, to.x) : Math.min(from.x, to.x + to.width);
            const p0y = fromNode.underlineMode ? from.y + from.height - 1 : fromCy;
            const p3y = toNode.underlineMode ? to.y + to.height - 1 : toCy;
            attachEdgeLabel(edge, label, measuredLabel, { x: (x0 + x1) / 2, y: (p0y + p3y) / 2 });
          } else {
            const y0 = toCy >= fromCy ? Math.min(from.y + from.height, to.y) : Math.max(from.y, to.y + to.height);
            const y1 = toCy >= fromCy ? Math.max(from.y + from.height, to.y) : Math.min(from.y, to.y + to.height);
            attachEdgeLabel(edge, label, measuredLabel, { x: toCx, y: (y0 + y1) / 2 });
          }
        }
      }
    }

    // Stage 5: RBush spatial index + Relationship routing
    const spatialIndex = new RBush<SpatialItem>(16);
    const items = new Array<SpatialItem>(nodes.size);
    if (displacedBounds) totalBounds = unionBox(totalBounds, displacedBounds);
    if (edgeLabels.size > 0) {
      for (let i = 0; i < edges.length; i++) {
        const lb = edges[i].labelBox;
        if (lb) totalBounds = unionBox(totalBounds, lb);
      }
    }
    let itemIdx = 0;
    for (const node of nodes.values()) {
      const box = node.box;
      if (hasOffsets && offsets.has(node.id)) totalBounds = unionBox(totalBounds, box);
      items[itemIdx++] = {
        minX: box.x,
        minY: box.y,
        maxX: box.x + box.width,
        maxY: box.y + box.height,
        topicId: node.id,
      };
    }
    spatialIndex.load(items);

    let edgeSpatialIndex: RBush<SpatialEdgeItem> | undefined;
    const edgeLen = edges.length;
    if (edgeLen > 64) {
      edgeSpatialIndex = new RBush<SpatialEdgeItem>(16);
      const edgeItems = new Array<SpatialEdgeItem>(edgeLen);
      for (let i = 0; i < edgeLen; i++) {
        const edge = edges[i];
        const lb = edge.labelBox;
        const eb = edge.bounds;
        if (eb) {
          let minX = eb.x;
          let minY = eb.y;
          let maxX = eb.x + eb.width;
          let maxY = eb.y + eb.height;
          if (lb) {
            if (lb.x < minX) minX = lb.x;
            if (lb.y < minY) minY = lb.y;
            if (lb.x + lb.width > maxX) maxX = lb.x + lb.width;
            if (lb.y + lb.height > maxY) maxY = lb.y + lb.height;
          }
          edgeItems[i] = { minX, minY, maxX, maxY, edge };
          continue;
        }
        const from = nodes.get(edge.fromId)?.box;
        const to = nodes.get(edge.toId)?.box;
        if (!from || !to) {
          edgeItems[i] = {
            minX: totalBounds.x,
            minY: totalBounds.y,
            maxX: totalBounds.x + totalBounds.width,
            maxY: totalBounds.y + totalBounds.height,
            edge,
          };
          continue;
        }
        const fRight = from.x + from.width;
        const tRight = to.x + to.width;
        const fBot = from.y + from.height;
        const tBot = to.y + to.height;
        let minX = from.x < to.x ? from.x : to.x;
        let minY = from.y < to.y ? from.y : to.y;
        let maxX = fRight > tRight ? fRight : tRight;
        let maxY = fBot > tBot ? fBot : tBot;
        if (lb) {
          if (lb.x < minX) minX = lb.x;
          if (lb.y < minY) minY = lb.y;
          if (lb.x + lb.width > maxX) maxX = lb.x + lb.width;
          if (lb.y + lb.height > maxY) maxY = lb.y + lb.height;
        }
        edgeItems[i] = {
          minX,
          minY,
          maxX,
          maxY,
          edge,
        };
      }
      edgeSpatialIndex.load(edgeItems);
    }

    const relationships = opts?.drillRootId
      ? []
      : routeRelationships(sheet.relationships, nodes, spatialIndex, palette.textMuted).map((rel) =>
          theme.handdrawn
            ? { ...rel, svgPath: buildRoughSvgPath(rel.svgPath, fnv1aSeed(`rel:${rel.id}`)) }
            : rel,
        );
    for (let i = 0; i < relationships.length; i++) {
      const rb = relationships[i].bounds;
      if (rb) totalBounds = unionBox(totalBounds, rb);
    }

    return {
      sheetId: sheet.id,
      bounds: totalBounds,
      nodes,
      edges,
      boundaries,
      summaries,
      relationships,
      ...(tableHeaders.length > 0 ? { tableHeaders } : {}),
      ...(tableCells.length > 0 ? { tableCells } : {}),
      spatialIndex,
      edgeSpatialIndex,
    };
  }
}

function collectVisibleSubtreeBox(
  topics: MindmapTopic[],
  nodes: Map<string, LayoutNode>,
): LayoutBox | null {
  let box: LayoutBox | null = null;
  const walk = (t: MindmapTopic) => {
    const n = nodes.get(t.id);
    if (n) box = box ? unionBox(box, n.box) : n.box;
    if (!t.collapsed) {
      for (const c of t.children) walk(c);
    }
  };
  for (const t of topics) walk(t);
  return box;
}

export function computeSheetLayout(
  doc: MindmapDocument,
  sheetId?: string,
  measurer?: TextMeasurer,
): MindmapLayoutResult {
  return new LayoutEngine(measurer).compute(doc, sheetId);
}
