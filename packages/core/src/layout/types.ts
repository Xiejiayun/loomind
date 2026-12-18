import type RBush from "rbush";
import type {
  MindmapSheet,
  MindmapStructure,
  MindmapThemeConfig,
  MindmapTopic,
  RelationshipArrow,
  RelationshipSemanticKind,
  TopicShape,
  TopicStyleOverride,
} from "../model/document.js";
import type { PaletteSpec, SkeletonSpec } from "../theme/tokens.js";
import type { ThemeIllustrationId } from "../theme/illustrations.js";
import type { MeasuredEdgeLabel } from "./edge-label.js";
import type { TextMeasurer } from "./measurer.js";

export interface Point {
  x: number;
  y: number;
}

export interface BranchDragOffset {
  topicId: string;
  dx: number;
  dy: number;
}

export interface LayoutBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SpatialItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  topicId: string;
}

export interface SpatialEdgeItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  edge: LayoutEdge;
}

export interface LayoutNode {
  id: string;
  depth: number;
  branchIndex: number;
  side: "center" | "left" | "right" | "top" | "bottom";
  box: LayoutBox;
  contentBox: LayoutBox;
  accentColor: string;
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
  strokeDash?: TopicStyleOverride["strokeDash"];
  textColor: string;
  fontSize: number;
  fontWeight: 400 | 500 | 600 | 700;
  fontFamily?: string;
  fillPattern?: TopicStyleOverride["fillPattern"];
  lineKind?: TopicStyleOverride["lineKind"];
  lineWidth?: number;
  flatStyle?: boolean;
  centerContent?: boolean;
  illustration?: ThemeIllustrationId;
  paddingX: number;
  paddingY: number;
  cornerRadius: number;
  shape: Exclude<TopicShape, "auto">;
  underlineMode: boolean;
  underlineDrawnByEdge?: boolean;
  isDarkBg?: boolean;
  neonGlow?: boolean;
  handdrawnSeed: number;
  taskSummary?: { done: number; total: number };
  hiddenCount: number;
  calloutBox?: LayoutBox;
  /** True when this node's properties are already rendered as aligned tree-table columns. */
  propertiesInTable?: boolean;
}

export interface LayoutEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: "tapered" | "bezier" | "elbow" | "fold" | "brace" | "fishbone-rib" | "timeline-spine" | "table-cell";
  svgPath: string;
  fillPath?: string;
  bounds?: LayoutBox;
  label?: string;
  labelPos?: Point;
  labelBox?: LayoutBox;
  labelLines?: string[];
  color: string;
  strokeWidth: number;
  handdrawn: boolean;
  seed: number;
}

export interface LayoutBoundary {
  id: string;
  svgPath: string;
  bounds?: LayoutBox;
  badgeBox?: LayoutBox;
  title?: string;
  fillColor: string;
  strokeColor: string;
  badgeColor: string;
}

export interface LayoutSummary {
  id: string;
  bracePath: string;
  bounds?: LayoutBox;
  color: string;
  topicId: string;
}

export interface LayoutRelationship {
  id: string;
  svgPath: string;
  labelPos?: Point;
  bounds?: LayoutBox;
  title?: string;
  semanticKind?: RelationshipSemanticKind;
  arrow?: RelationshipArrow;
  p0: Point;
  c1: Point;
  c2: Point;
  p3: Point;
  /** Perimeter port on the source topic box where the SVG curve starts. */
  startPort?: Point;
  /** Perimeter port on the target topic box where the SVG curve ends. */
  endPort?: Point;
  color: string;
  strokeWidth: number;
  dash: "dashed" | "solid" | "dotted";
}

export interface LayoutTableHeader {
  id: string;
  label: string;
  box: LayoutBox;
  kind: "hierarchy" | "property";
  propertyKey?: string;
}

export interface LayoutTableCell {
  id: string;
  topicId: string;
  propertyKey: string;
  value: string;
  box: LayoutBox;
}

export interface MindmapLayoutResult {
  sheetId: string;
  bounds: LayoutBox;
  nodes: Map<string, LayoutNode>;
  edges: LayoutEdge[];
  boundaries: LayoutBoundary[];
  summaries: LayoutSummary[];
  relationships: LayoutRelationship[];
  tableHeaders?: LayoutTableHeader[];
  tableCells?: LayoutTableCell[];
  spatialIndex: RBush<SpatialItem>;
  edgeSpatialIndex?: RBush<SpatialEdgeItem>;
}

export interface NodeMeasurement {
  illustration?: ThemeIllustrationId;
  width: number;
  height: number;
  contentWidth: number;
  contentHeight: number;
  calloutHeight: number;
  calloutWidth: number;
}

export interface TopicStats {
  depth: number;
  branchIndex: number;
  taskSummary?: { done: number; total: number };
  hiddenCount: number;
  visibleWeight?: number;
}

export interface LayoutBuildContext {
  sheet: MindmapSheet;
  theme: MindmapThemeConfig;
  skeleton: SkeletonSpec;
  palette: PaletteSpec;
  measurer: TextMeasurer;
  spacingScale: number;
  stats: Map<string, TopicStats>;
  measurements: Map<string, NodeMeasurement>;
  edgeLabels: Map<string, string>;
  edgeLabelSizes: Map<string, MeasuredEdgeLabel>;
  nodes: Map<string, LayoutNode>;
  edges: LayoutEdge[];
  tableHeaders: LayoutTableHeader[];
  tableCells: LayoutTableCell[];
  placeSubtree: (
    topic: MindmapTopic,
    originX: number,
    originY: number,
    side: LayoutNode["side"],
    inheritedStructure: MindmapStructure,
  ) => LayoutBox;
  measureSubtree: (
    topic: MindmapTopic,
    side: LayoutNode["side"],
    inheritedStructure: MindmapStructure,
  ) => LayoutBox;
  /** True during dry-run subtree metric probes where SVG paths, edges, and table chrome can be skipped. */
  dryRun?: boolean;
  /** Memoized check for whether a subtree has zero non-indented structure overrides. */
  isPureIndentedSubtree?: (topic: MindmapTopic, inheritedStructure: MindmapStructure) => boolean;
  /** Re-measures a topic excluding inline property chips (used by treeTable when properties render in columns). */
  measureTopicWithoutProperties?: (topic: MindmapTopic) => NodeMeasurement;
  includeVisualBounds: (box: LayoutBox) => void;
  makeLayoutNode: (
    topic: MindmapTopic,
    x: number,
    y: number,
    side: LayoutNode["side"],
  ) => LayoutNode;
}

export interface StructureLayoutPlugin {
  structure: MindmapStructure;
  layoutChildren: (
    parent: MindmapTopic,
    parentNode: LayoutNode,
    ctx: LayoutBuildContext,
  ) => LayoutBox;
}
