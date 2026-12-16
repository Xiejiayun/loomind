import { z } from "zod";
import { normalizeUrlKeyForCitationCheck } from "./citation-url.js";
import {
  findTopicLocation,
  isSafeExternalAssetUrl,
  MindmapStructureSchema,
  MindmapTaskSchema,
  MindmapTaskStatusSchema,
  PaletteIdSchema,
  richTextToPlainText,
  sanitizeSafeHref,
  SkeletonIdSchema,
  TopicCitationSchema,
  TopicOriginSchema,
  TopicPropertySchema,
  type Locale,
  type MindmapDocument,
  type MindmapLayoutResult,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapTask,
  type MindmapTaskStatus,
  type MindmapTopic,
  type PaletteId,
  type RelationshipArrow,
  type RelationshipSemanticKind,
  type SheetIntentProfile,
  type SkeletonId,
  type TopicCitation,
  type TopicOrigin,
  type TopicProperty,
} from "@loomind/core";
import {
  AiTopicImageSchema,
  type AiMindmapStream,
  type AiStreamBoundary,
  type AiStreamRelationship,
  type AiStreamSummary,
  type AiTopicImage,
  type AiTopicNode,
  type AiTopicTaskInput,
  type DeepPartial,
} from "./schema.js";
import type {
  ClarifyingQuestion,
  IntentGoalArchetype,
  IntentGranularity,
  MindmapIntentSpec,
  OutlineDraft,
  PivotSuggestion,
  UserIntentHints,
} from "./intent.js";
import type {
  PitchGapResearchResult,
  PitchQaEventData,
  PitchSlideEventData,
  PitchSlidePatchEventData,
  PitchStreamPayload,
  PitchWebContextEventData,
} from "./pitch/protocol.js";
import type { PitchOutline } from "@loomind/core";

import { resolveTaskCitationsInValue, type AiSourceTaskInput, type AiSourceTaskContinuation, type AiSourceTaskReceipt } from "./source-task.js";

export type AiTier = "free" | "pro";

export type AiIntent =
  | "generate_map"
  | "expand"
  | "deepDive"
  | "diverge"
  | "tasks"
  | "summarize"
  | "cluster"
  | "elaborateNote"
  | "restyle"
  | "critique"
  | "chat"
  | "pitch_outline"
  | "pitch_synthesize"
  | "pitch_slide_op"
  | "pitch_research_gap";

export type AiErrorCode =
  | "SOURCE_BUDGET_EXCEEDED"
  | "SOURCE_TASK_RESTORE_REQUIRED"
  | "SOURCE_MODE_CONFLICT"
  | "SOURCE_TASK_INVALID"
  | "AUTH_REQUIRED"
  | "RATE_LIMITED"
  | "PRO_NOT_CONFIGURED"
  | "FREE_UNAVAILABLE"
  | "UPSTREAM_ERROR"
  | "UPSTREAM_TIMEOUT"
  | "INVALID_OUTPUT"
  | "INVALID_REQUEST"
  | "ABORTED"
  | "NETWORK_ERROR";

export class AiClientError extends Error {
  constructor(
    public readonly code: AiErrorCode,
    message: string,
    public readonly status?: number,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "AiClientError";
  }
}

export interface AiConfigResponse {
  tier: AiTier;
  available: boolean;
  webSearchAvailable?: boolean;
  /** The host requires a completed web search for every AI generation. */
  webSearchRequired?: boolean;
  /** The host performs Grok image search alongside web search so nodes can embed verified imagery. */
  imageSearchAvailable?: boolean;
  /** The host supports real-time X post search (Grok x_search) in deep research & critique passes. */
  xSearchAvailable?: boolean;
  multiModelCouncilAvailable?: boolean;
  criticModelLabel?: string;
  routerModelLabel?: string;
  isMock: boolean;
  providerLabel: string;
  modelLabel: string;
  dailyLimit: number;
  remainingToday: number;
  requiresLogin: boolean;
}

export interface CompactCitationRef {
  id: string;
  sourceName: string;
  locator?: string;
  url?: string;
}

export interface CompactTopicNode {
  id: string;
  title: string;
  structure?: MindmapStructure;
  side?: "left" | "right";
  subtreeSize?: number;
  subtitle?: string;
  labels?: string[];
  markers?: string[];
  callout?: string;
  edgeLabel?: string;
  properties?: TopicProperty[];
  task?: MindmapTaskStatus;
  taskMeta?: Omit<MindmapTask, "status">;
  hasImage?: true;
  note?: string;
  origin?: TopicOrigin;
  citationsCount?: number;
  citations?: CompactCitationRef[];
  truncatedChildren?: number;
  children?: CompactTopicNode[];
}

export interface CompactSummaryRef {
  parentId: string;
  title: string;
  startIndex: number;
  endIndex: number;
  brace?: string;
  note?: string;
}

export interface CompactBoundaryRef {
  targetTopicId?: string;
  parentId?: string;
  startIndex?: number;
  endIndex?: number;
  title?: string;
}

export interface CompactRelationshipRef {
  fromId: string;
  toId: string;
  title?: string;
  semanticKind?: RelationshipSemanticKind;
}

export interface AiContextSnapshot {
  sheetId: string;
  structure: MindmapStructure;
  direction?: MindmapSheet["direction"];
  branchOrder?: MindmapSheet["branchOrder"];
  paletteId: PaletteId;
  activeTopicId: string | null;
  selectedTopicIds: string[];
  intent?: SheetIntentProfile;
  summaries?: CompactSummaryRef[];
  boundaries?: CompactBoundaryRef[];
  relationships?: CompactRelationshipRef[];
  outline: CompactTopicNode;
  truncated: boolean;
}

export interface AiExecutionPlan {
  goal: string;
  approach?: string;
  steps: string[];
}

export type AiStepPhase = "analyze" | "search" | "plan" | "execute" | "verify";
export type AiStepStatus = "pending" | "running" | "done" | "error";
export type AiSearchSourceKind = "official" | "docs" | "community" | "social" | "web";

export type AiSearchDescriptionKind = "snippet" | "context_excerpt";

export interface AiSearchSource {
  title: string;
  url: string;
  domain?: string;
  sourceType?: AiSearchSourceKind;
  imageUrl?: string;
  description?: string;
  descriptionKind?: AiSearchDescriptionKind;
  angle?: string;
}

export interface AiSearchImage {
  imageUrl: string;
  sourceUrl?: string;
  title?: string;
  domain?: string;
}

export interface AiSearchAngleCoverage {
  angle: string;
  query: string;
  sourceCount: number;
  status: "ok" | "empty" | "error";
}

export interface AiExecutionStep {
  id: string;
  phase: AiStepPhase;
  title: string;
  detail?: string;
  status: AiStepStatus;
  topicId?: string;
  count?: number;
  sources?: AiSearchSource[];
  images?: AiSearchImage[];
  researchBrief?: string;
  angleCoverage?: AiSearchAngleCoverage[];
}

export interface AiExecutionHighlight {
  topicId: string;
  title: string;
}

export interface AiExecutionStats {
  addedNodes: number;
  updatedNodes: number;
  layoutChanged?: string;
  paletteChanged?: string;
  durationMs?: number;
}

export interface AiExecutionOutcome {
  summary: string;
  appliedCount: number;
  stats: AiExecutionStats;
  highlights: AiExecutionHighlight[];
}

export interface AiChatHistoryTurn {
  sourceTaskId?: string;
  role: "user" | "assistant";
  content: string;
  planSummary?: string;
  resultSummary?: string;
  topicIds?: string[];
}

export interface AiSourcePassageInput {
  id: string;
  sourceName: string;
  sourceKind: "pdf" | "web" | "text";
  locator?: string;
  quote: string;
  url?: string;
}

export interface AiSteerInput {
  goalArchetype?: IntentGoalArchetype;
  structure?: MindmapStructure;
  granularity?: IntentGranularity;
  action?: string;
}

export type AiResearchMode = "auto" | "deep" | "off";

export interface AiStreamRequest {
  tier: AiTier;
  intent: AiIntent;
  prompt: string;
  locale: Locale;
  targetTopicId?: string;
  context?: AiContextSnapshot;
  history?: AiChatHistoryTurn[];
  sourcePassages?: AiSourcePassageInput[];
  sourceTask?: AiSourceTaskInput;
  sourceTaskContinuation?: AiSourceTaskContinuation;
  userIntentHints?: UserIntentHints;
  confirmedIntentSpec?: MindmapIntentSpec;
  clarificationAnswers?: Record<string, string>;
  approvedOutline?: OutlineDraft;
  steer?: AiSteerInput;
  skipClarify?: boolean;
  researchMode?: AiResearchMode;
  councilMode?: boolean;
  pitchPayload?: PitchStreamPayload;
}

const VALID_STRUCTURES = new Set<MindmapStructure>([
  "mindmap",
  "logic",
  "org",
  "brace",
  "indented",
  "timeline",
  "fishbone",
  "treeTable",
  "matrix",
]);

const VALID_SKELETONS = new Set<SkeletonId>([
  "xmind-organic",
  "classic-cards",
  "minimal-pill",
  "editorial-underline",
  "technical-elbow",
]);

const VALID_PALETTES = new Set<PaletteId>([
  "workspace",
  "xmind-rainbow",
  "aurora",
  "warm-paper",
  "midnight-neon",
  "obsidian-gold",
  "minimal-ink",
  "prism-vibrant",
  "forest-calm",
  "sunset-coral",
  "blueprint",
]);

const VALID_TASK_STATUSES = new Set<MindmapTaskStatus>([
  "todo",
  "in_progress",
  "done",
  "blocked",
]);

const VALID_PROPERTY_KINDS = new Set<NonNullable<TopicProperty["kind"]>>([
  "text",
  "number",
  "score",
  "tag",
  "date",
]);

const VALID_BRACES = new Set<NonNullable<AiStreamSummary["brace"]>>([
  "curly",
  "bracket",
  "angled",
  "round",
]);

const VALID_BOUNDARY_SHAPES = new Set<NonNullable<AiStreamBoundary["shape"]>>([
  "rounded",
  "cloud",
  "bracket",
  "waves",
]);

const VALID_REL_KINDS = new Set<RelationshipSemanticKind>([
  "depends",
  "blocks",
  "supports",
  "contradicts",
  "relates",
]);

const VALID_REL_ARROWS = new Set<RelationshipArrow>(["end", "both", "none"]);

const PATH_REF_RE = /^0(?:-\d{1,3}){0,6}$/;
const MARKER_ID_RE = /^[a-z]+:[a-z0-9_-]{1,20}$/;

const branchIdList = z.array(z.string().min(1).max(120)).max(240);

export type AiSafeChildItem = {
  title: string;
  subtitle?: string;
  structure?: MindmapStructure;
  labels?: string[];
  markers?: string[];
  note?: string;
  callout?: string;
  edgeLabel?: string;
  properties?: TopicProperty[];
  task?: MindmapTaskStatus | MindmapTask;
  image?: AiTopicImage;
  origin?: TopicOrigin;
  citations?: TopicCitation[];
  children?: AiSafeChildItem[];
};

const AiSafeChildItemBaseSchema = z.object({
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().max(120).optional(),
  structure: MindmapStructureSchema.optional(),
  labels: z.array(z.string().trim().min(1).max(18)).max(3).optional(),
  markers: z.array(z.string().regex(MARKER_ID_RE)).max(4).optional(),
  note: z.string().max(8000).optional(),
  callout: z.string().max(120).optional(),
  edgeLabel: z.string().max(60).optional(),
  properties: z.array(TopicPropertySchema).max(8).optional(),
  task: z.union([MindmapTaskStatusSchema, MindmapTaskSchema]).optional(),
  image: AiTopicImageSchema.optional(),
  origin: TopicOriginSchema.optional(),
  citations: z.array(TopicCitationSchema).max(6).optional(),
});

export const AiSafeChildItemSchema: z.ZodType<AiSafeChildItem> = AiSafeChildItemBaseSchema.extend({
  children: z.array(z.lazy(() => AiSafeChildItemSchema)).max(8).optional(),
});

export const AiSafeCommandSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("arrangeRootBranches"),
    targetTopicId: z.string().min(1).max(120),
    left: branchIdList,
    right: branchIdList,
  }),
  z.object({
    kind: z.literal("setTitle"),
    targetTopicId: z.string().min(1).max(120),
    title: z.string().trim().min(1).max(120),
  }),
  z.object({
    kind: z.literal("addChildren"),
    targetTopicId: z.string().min(1).max(120),
    items: z.array(AiSafeChildItemSchema).min(1).max(10),
  }),
  z.object({
    kind: z.literal("setImage"),
    targetTopicId: z.string().min(1).max(120),
    image: AiTopicImageSchema,
  }),
  z.object({
    kind: z.literal("setProvenance"),
    targetTopicId: z.string().min(1).max(120),
    origin: TopicOriginSchema,
    citations: z.array(TopicCitationSchema).max(12).optional(),
  }),
  z.object({
    kind: z.literal("setSummary"),
    targetTopicId: z.string().min(1).max(120),
    title: z.string().trim().min(1).max(120),
    note: z.string().max(2000).optional(),
  }),
  z.object({
    kind: z.literal("setBoundary"),
    targetTopicId: z.string().min(1).max(120),
    title: z.string().trim().min(1).max(60),
  }),
  z.object({
    kind: z.literal("setNote"),
    targetTopicId: z.string().min(1).max(120),
    markdown: z.string().trim().min(1).max(8000),
  }),
  z.object({
    kind: z.literal("setProperties"),
    targetTopicId: z.string().min(1).max(120),
    properties: z.array(TopicPropertySchema).min(1).max(8),
  }),
  z.object({
    kind: z.literal("setBranchStructure"),
    targetTopicId: z.string().min(1).max(120),
    structure: MindmapStructureSchema,
  }),
  z.object({
    kind: z.literal("setStyle"),
    structure: MindmapStructureSchema.optional(),
    skeletonId: SkeletonIdSchema.optional(),
    paletteId: PaletteIdSchema.optional(),
  }),
]);

export type AiSafeCommand = z.infer<typeof AiSafeCommandSchema>;

export interface AiStreamMeta {
  sourceTask?: AiSourceTaskReceipt;
  requestId: string;
  tier: AiTier;
  providerLabel: string;
  modelLabel: string;
  isMock: boolean;
  webSearchRequired?: boolean;
  imageSearchAvailable?: boolean;
  xSearchAvailable?: boolean;
  multiModelCouncilAvailable?: boolean;
  remainingToday: number;
  dailyLimit: number;
}

export interface AiClarifyEventData {
  sourceTask?: AiSourceTaskReceipt;
  spec: MindmapIntentSpec;
  questions: ClarifyingQuestion[];
  quotaCharged?: boolean;
}

export interface AiOutlineDraftEventData {
  sourceTask?: AiSourceTaskReceipt;
  spec: MindmapIntentSpec;
  outline: OutlineDraft;
  quotaCharged?: boolean;
}

export interface AiPivotSuggestionsEventData {
  suggestions: PivotSuggestion[];
}

export type AiStreamEvent =
  | { event: "meta"; data: AiStreamMeta }
  | { event: "status"; data: { stage: "connecting" | "thinking" | "streaming" } }
  | { event: "intent_spec"; data: { spec: MindmapIntentSpec } }
  | { event: "clarify"; data: AiClarifyEventData }
  | { event: "outline_draft"; data: AiOutlineDraftEventData }
  | { event: "plan"; data: AiExecutionPlan }
  | { event: "step"; data: AiExecutionStep }
  | { event: "map_patch"; data: { partial: DeepPartial<AiMindmapStream>; qualityRepaired?: boolean } }
  | { event: "commands"; data: { ops: AiSafeCommand[] } }
  | { event: "message_delta"; data: { delta: string } }
  | { event: "pivot_suggestions"; data: AiPivotSuggestionsEventData }
  | { event: "pitch_outline"; data: PitchOutline }
  | { event: "pitch_slide"; data: PitchSlideEventData }
  | { event: "pitch_qa"; data: PitchQaEventData }
  | { event: "pitch_slide_patch"; data: PitchSlidePatchEventData }
  | { event: "pitch_gap_result"; data: PitchGapResearchResult }
  | { event: "pitch_web_context"; data: PitchWebContextEventData }
  | { event: "error"; data: { code: AiErrorCode; message: string; retryAfterSec?: number } }
  | {
      event: "done";
      data: {
        summary: string;
        appliedCount: number;
        stats?: AiExecutionStats;
        highlights?: AiExecutionHighlight[];
        awaitingInput?: "clarify" | "outline_draft";
        qualityRepaired?: boolean;
        qualityPassed?: boolean;
        qualityScore?: number;
        qualitySummary?: AiQualitySummary;
        missingConstraints?: string[];
        truncatedNodes?: number;
      };
    };

const summaryCount = z.number().int().nonnegative().safe();
export const AiQualitySummarySchema = z.object({
  medianTitleLength: summaryCount,
  repairedCount: summaryCount,
  strippedCitationCount: summaryCount,
  boilerplateCount: summaryCount,
  checked: summaryCount,
  satisfied: summaryCount,
}).refine((data) => data.satisfied <= data.checked && data.strippedCitationCount <= data.repairedCount);
export type AiQualitySummary = z.infer<typeof AiQualitySummarySchema>;

export interface AiTransport {
  stream(request: AiStreamRequest, signal?: AbortSignal): AsyncIterable<AiStreamEvent>;
}

export const AI_LIMITS = {
  MAX_PROMPT_CHARS: 2_000,
  MAX_CONTEXT_CHARS: 16_000,
  MAX_NODES: 120,
  MAX_DEPTH: 6,
  MAX_CHILDREN_PER_NODE: 12,
  MAX_TITLE_CHARS: 120,
  MAX_SUBTITLE_CHARS: 120,
  MAX_LABEL_CHARS: 18,
  MAX_LABELS: 3,
  MAX_MARKERS: 4,
  MAX_PROPERTIES: 8,
  MAX_EDGE_LABEL_CHARS: 60,
  MAX_CALLOUT_CHARS: 120,
  MAX_NOTE_CHARS: 8_000,
  MAX_SAFE_COMMANDS: 24,
} as const;

export function isValidStructure(v: unknown): v is MindmapStructure {
  return typeof v === "string" && VALID_STRUCTURES.has(v as MindmapStructure);
}

export function isValidSkeleton(v: unknown): v is SkeletonId {
  return typeof v === "string" && VALID_SKELETONS.has(v as SkeletonId);
}

export function isValidPalette(v: unknown): v is PaletteId {
  return typeof v === "string" && VALID_PALETTES.has(v as PaletteId);
}

/**
 * Serializes the active sheet into a compact text-only outline for AI prompts.
 * Strips binary assets (`doc.assets`) and visual styling, prioritizing the
 * active topic's ancestor path and subtree when truncating large maps, while
 * preserving sheet intent and structural metadata (summaries/boundaries/relationships).
 */
export function serializeAiContext(
  doc: MindmapDocument,
  sheetId: string,
  activeTopicId: string | null,
  selectedTopicIds: string[] = [],
  maxChars: number = AI_LIMITS.MAX_CONTEXT_CHARS,
  layout?: MindmapLayoutResult,
): AiContextSnapshot {
  const sheet = doc.sheets.find((s) => s.id === sheetId) ?? doc.sheets[0];
  const structure = sheet.rootTopic.structure ?? sheet.structure;
  const bilateral = structure === "mindmap" && sheet.direction === "bilateral";
  const wholeMap = !activeTopicId || activeTopicId === sheet.rootTopic.id;
  const expandMainBranches: Array<() => void> = [];
  const canvasNodes = layout?.sheetId === sheet.id && layout.nodes.get(sheet.rootTopic.id)?.side === "center" ? layout.nodes : undefined;
  const ancestorIds = new Set<string>();

  if (activeTopicId) {
    const loc = findTopicLocation(sheet, activeTopicId);
    if (loc) {
      let current: string | null = loc.topic.id;
      while (current) {
        ancestorIds.add(current);
        const curLoc = findTopicLocation(sheet, current);
        current = curLoc?.parent?.id ?? null;
      }
    }
  }

  let budget = maxChars;
  let truncated = false;

  // Reserve a small portion of budget for sheet-level intent and decorations when present
  let intent: SheetIntentProfile | undefined;
  if (sheet.intent && budget > 800) {
    intent = {
      goal: sheet.intent.goal.slice(0, 300),
      ...(sheet.intent.scenario ? { scenario: sheet.intent.scenario.slice(0, 80) } : {}),
      ...(sheet.intent.audience ? { audience: sheet.intent.audience.slice(0, 120) } : {}),
      ...(sheet.intent.tone ? { tone: sheet.intent.tone } : {}),
      ...(sheet.intent.granularity ? { granularity: sheet.intent.granularity } : {}),
      ...(sheet.intent.constraints?.length ? { constraints: sheet.intent.constraints.slice(0, 8).map((c) => c.slice(0, 120)) } : {}),
      ...(sheet.intent.criteria?.length ? { criteria: sheet.intent.criteria.slice(0, 6).map((c) => c.slice(0, 120)) } : {}),
      ...(sheet.intent.sourceSummary ? { sourceSummary: sheet.intent.sourceSummary.slice(0, 400) } : {}),
    };
    budget -= Math.min(800, JSON.stringify(intent).length);
  }

  const pack = (topic: MindmapTopic, depth: number, inFocusBranch: boolean): CompactTopicNode => {
    const title = richTextToPlainText(topic.title).trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS);
    const node: CompactTopicNode = { id: topic.id, title };
    budget -= title.length + topic.id.length + 24;
    if (depth === 1 && bilateral) {
      const side = canvasNodes?.get(topic.id)?.side ?? topic.direction;
      if (side === "left" || side === "right") {
        node.side = side;
        budget -= 16;
      }
      node.subtreeSize = countBranchTopics(topic);
      budget -= 20;
    }

    if (topic.structure && depth >= 1) {
      node.structure = topic.structure;
      budget -= topic.structure.length + 16;
    }
    if (topic.subtitle && budget > 120) {
      const sub = topic.subtitle.trim().slice(0, 80);
      if (sub) {
        node.subtitle = sub;
        budget -= sub.length + 14;
      }
    }
    if (topic.labels?.length && budget > 120) {
      node.labels = topic.labels.slice(0, 3).map((l: string) => l.slice(0, 18));
      budget -= JSON.stringify(node.labels).length + 12;
    }
    if (topic.markers?.length && budget > 180) {
      node.markers = topic.markers.slice(0, AI_LIMITS.MAX_MARKERS);
      budget -= JSON.stringify(node.markers).length + 12;
    }
    if (topic.callout && budget > 200) {
      const calloutText = richTextToPlainText(topic.callout.title).trim().slice(0, 80);
      if (calloutText) {
        node.callout = calloutText;
        budget -= calloutText.length + 16;
      }
    }
    if (topic.edgeLabel && budget > 160) {
      const edge = topic.edgeLabel.trim().slice(0, AI_LIMITS.MAX_EDGE_LABEL_CHARS);
      if (edge) {
        node.edgeLabel = edge;
        budget -= edge.length + 14;
      }
    }
    if (topic.properties?.length && budget > 220) {
      node.properties = topic.properties.slice(0, 6).map((p) => ({
        key: p.key.slice(0, 32),
        value: p.value.slice(0, 64),
        ...(p.kind ? { kind: p.kind } : {}),
      }));
      budget -= Math.min(240, JSON.stringify(node.properties).length + 16);
    }
    if (topic.task?.status) {
      node.task = topic.task.status;
      budget -= 16;
      const meta: Omit<MindmapTask, "status"> = {};
      if (topic.task.priority !== undefined) meta.priority = topic.task.priority;
      if (topic.task.owner) meta.owner = topic.task.owner;
      if (topic.task.startDate) meta.startDate = topic.task.startDate;
      if (topic.task.dueDate) meta.dueDate = topic.task.dueDate;
      if (topic.task.progress !== undefined) meta.progress = topic.task.progress;
      if (Object.keys(meta).length > 0 && budget > 220) {
        node.taskMeta = meta;
        budget -= Math.min(120, JSON.stringify(meta).length + 14);
      }
    }
    if (topic.image && budget > 160) {
      node.hasImage = true;
      budget -= 16;
    }
    if (topic.provenance) {
      node.origin = topic.provenance.origin;
      if (topic.provenance.citations?.length) {
        node.citationsCount = topic.provenance.citations.length;
        if ((inFocusBranch || topic.id === activeTopicId) && budget > 600) {
          const compactCites: CompactCitationRef[] = topic.provenance.citations.slice(0, 3).map((c) => ({
            id: c.id.slice(0, 40),
            sourceName: c.sourceName.slice(0, 80),
            ...(c.locator ? { locator: c.locator.slice(0, 48) } : {}),
            ...(c.url ? { url: c.url.slice(0, 180) } : {}),
          }));
          if (compactCites.length > 0) {
            node.citations = compactCites;
            budget -= Math.min(360, JSON.stringify(compactCites).length + 16);
          }
        }
      }
      budget -= 24;
    }
    if (topic.note?.text && budget > 240) {
      const isActive = topic.id === activeTopicId;
      const maxNoteLen = isActive
        ? Math.min(1200, Math.max(280, Math.floor(budget * 0.25)))
        : inFocusBranch
          ? 400
          : budget > 3000
            ? 160
            : 0;
      if (maxNoteLen > 0) {
        const snippet = topic.note.text.trim().slice(0, maxNoteLen);
        if (snippet) {
          node.note = snippet;
          budget -= snippet.length + 12;
        }
      }
    }

    if (topic.children.length) {
      // Keep the main branch IDs available before spending the whole-map budget on descendants.
      if (depth === 1 && bilateral && wholeMap) expandMainBranches.push(() => packChildren(topic, node, depth, inFocusBranch));
      else packChildren(topic, node, depth, inFocusBranch);
    }
    return node;
  };

  function packChildren(topic: MindmapTopic, node: CompactTopicNode, depth: number, inFocusBranch: boolean) {
    const nextFocus = inFocusBranch || topic.id === activeTopicId;
    const allowExpand = nextFocus || ancestorIds.has(topic.id) || (depth < 3 && budget > 800);
    if (!allowExpand || depth >= AI_LIMITS.MAX_DEPTH) {
      node.truncatedChildren = topic.children.length;
      truncated = true;
      return;
    }
    for (const child of topic.children) {
      if (budget <= 200 && !ancestorIds.has(child.id)) {
        node.truncatedChildren = (node.truncatedChildren ?? 0) + 1;
        truncated = true;
      } else {
        (node.children ??= []).push(pack(child, depth + 1, nextFocus));
      }
    }
  }

  const outline = pack(sheet.rootTopic, 0, wholeMap);
  for (const expand of expandMainBranches) expand();

  let summaries: CompactSummaryRef[] | undefined;
  if (sheet.summaries.length > 0 && budget > 120) {
    const out: CompactSummaryRef[] = [];
    for (const s of sheet.summaries.slice(0, 8)) {
      const summaryNote = s.topic.note?.text?.trim().slice(0, 160);
      const entry: CompactSummaryRef = {
        parentId: s.parentId,
        title: richTextToPlainText(s.topic.title).trim().slice(0, 80),
        startIndex: s.startIndex,
        endIndex: s.endIndex,
        ...(s.brace ? { brace: s.brace } : {}),
        ...(summaryNote ? { note: summaryNote } : {}),
      };
      const cost = JSON.stringify(entry).length + 2;
      if (budget - cost < 0) {
        truncated = true;
        break;
      }
      out.push(entry);
      budget -= cost;
    }
    if (out.length > 0) summaries = out;
  }

  let boundaries: CompactBoundaryRef[] | undefined;
  if (sheet.boundaries.length > 0 && budget > 120) {
    const out: CompactBoundaryRef[] = [];
    for (const b of sheet.boundaries.slice(0, 8)) {
      const entry: CompactBoundaryRef = {
        ...(b.target.kind === "subtree"
          ? { targetTopicId: b.target.topicId }
          : { parentId: b.target.parentId, startIndex: b.target.startIndex, endIndex: b.target.endIndex }),
        ...(b.title ? { title: b.title.slice(0, 60) } : {}),
      };
      const cost = JSON.stringify(entry).length + 2;
      if (budget - cost < 0) {
        truncated = true;
        break;
      }
      out.push(entry);
      budget -= cost;
    }
    if (out.length > 0) boundaries = out;
  }

  let relationships: CompactRelationshipRef[] | undefined;
  if (sheet.relationships.length > 0 && budget > 120) {
    const out: CompactRelationshipRef[] = [];
    for (const r of sheet.relationships.slice(0, 12)) {
      const entry: CompactRelationshipRef = {
        fromId: r.fromId,
        toId: r.toId,
        ...(r.title ? { title: r.title.slice(0, 60) } : {}),
        ...(r.semanticKind ? { semanticKind: r.semanticKind } : {}),
      };
      const cost = JSON.stringify(entry).length + 2;
      if (budget - cost < 0) {
        truncated = true;
        break;
      }
      out.push(entry);
      budget -= cost;
    }
    if (out.length > 0) relationships = out;
  }

  return {
    sheetId: sheet.id,
    structure,
    direction: sheet.direction,
    branchOrder: sheet.branchOrder,
    paletteId: sheet.theme?.paletteId ?? doc.theme.paletteId,
    activeTopicId,
    selectedTopicIds: selectedTopicIds.slice(0, 10),
    ...(intent ? { intent } : {}),
    ...(summaries?.length ? { summaries } : {}),
    ...(boundaries?.length ? { boundaries } : {}),
    ...(relationships?.length ? { relationships } : {}),
    outline,
    truncated,
  };
}

function countBranchTopics(root: MindmapTopic): number {
  const pending = [root];
  let count = 0;
  while (pending.length) {
    const topic = pending.pop()!;
    count++;
    for (const child of topic.children) pending.push(child);
  }
  return count;
}

export function sanitizeAiPlan(raw: unknown): AiExecutionPlan | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const goal = typeof obj.goal === "string" ? obj.goal.trim().slice(0, 220) : "";
  const approach = typeof obj.approach === "string" && obj.approach.trim()
    ? obj.approach.trim().slice(0, 280)
    : undefined;
  const steps = Array.isArray(obj.steps)
    ? obj.steps
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 120))
        .slice(0, 8)
    : [];
  if (!goal && steps.length === 0) return null;
  return {
    goal: goal || steps[0] || "",
    ...(approach ? { approach } : {}),
    steps,
  };
}

export function coerceTaskPriority(raw: unknown): 1 | 2 | 3 | 4 | undefined {
  if (raw === 1 || raw === 2 || raw === 3 || raw === 4) return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "1" || lower === "urgent" || lower === "critical" || lower === "p0" || lower === "p1") return 1;
    if (lower === "2" || lower === "high" || lower === "p2") return 2;
    if (lower === "3" || lower === "medium" || lower === "normal" || lower === "p3") return 3;
    if (lower === "4" || lower === "low" || lower === "p4") return 4;
  }
  return undefined;
}

function sanitizeTaskInput(raw: unknown): AiTopicTaskInput | undefined {
  if (typeof raw === "string") {
    return VALID_TASK_STATUSES.has(raw as MindmapTaskStatus) ? (raw as MindmapTaskStatus) : undefined;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.status !== "string" || !VALID_TASK_STATUSES.has(obj.status as MindmapTaskStatus)) {
    return undefined;
  }
  const task: MindmapTask = { status: obj.status as MindmapTaskStatus };
  const coercedPriority = coerceTaskPriority(obj.priority);
  if (coercedPriority !== undefined) {
    task.priority = coercedPriority;
  }
  if (typeof obj.owner === "string" && obj.owner.trim()) {
    task.owner = obj.owner.trim().slice(0, 80);
  }
  if (typeof obj.startDate === "string" && obj.startDate.trim()) {
    task.startDate = obj.startDate.trim().slice(0, 32);
  }
  if (typeof obj.dueDate === "string" && obj.dueDate.trim()) {
    task.dueDate = obj.dueDate.trim().slice(0, 32);
  }
  if (typeof obj.progress === "number" && Number.isFinite(obj.progress)) {
    task.progress = Math.max(0, Math.min(100, Math.round(obj.progress)));
  }
  return task;
}

function sanitizeNodeCitations(raw: unknown): TopicCitation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TopicCitation[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim().slice(0, 80) : `cit-${out.length + 1}`;
    const sourceName = typeof obj.sourceName === "string" ? obj.sourceName.trim().slice(0, 200) : "";
    if (!sourceName) continue;
    const sourceKind =
      obj.sourceKind === "pdf" || obj.sourceKind === "web" || obj.sourceKind === "text" || obj.sourceKind === "search"
        ? obj.sourceKind
        : "text";
    const locator = typeof obj.locator === "string" && obj.locator.trim() ? obj.locator.trim().slice(0, 120) : undefined;
    const quote = typeof obj.quote === "string" && obj.quote.trim() ? obj.quote.trim().slice(0, 2000) : undefined;
    const safeUrl = typeof obj.url === "string" && obj.url.trim() ? sanitizeSafeHref(obj.url.trim()) ?? undefined : undefined;
    const page = typeof obj.page === "number" && Number.isInteger(obj.page) && obj.page >= 1 ? obj.page : undefined;
    const paragraph = typeof obj.paragraph === "number" && Number.isInteger(obj.paragraph) && obj.paragraph >= 1 ? obj.paragraph : undefined;
    const firstLine = typeof obj.firstLine === "number" && Number.isInteger(obj.firstLine) && obj.firstLine >= 1 ? obj.firstLine : undefined;
    const lastLine = typeof obj.lastLine === "number" && Number.isInteger(obj.lastLine) && obj.lastLine >= 1 ? obj.lastLine : undefined;
    out.push({
      id,
      sourceName,
      sourceKind,
      ...(locator ? { locator } : {}),
      ...(quote ? { quote } : {}),
      ...(safeUrl ? { url: safeUrl } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(paragraph !== undefined ? { paragraph } : {}),
      ...(firstLine !== undefined ? { firstLine } : {}),
      ...(lastLine !== undefined ? { lastLine } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeTopicImageInput(raw: unknown): AiTopicImage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const rawUrl = typeof obj.url === "string" ? obj.url.trim() : "";
  if (!rawUrl || !/^https:\/\//i.test(rawUrl) || !isSafeExternalAssetUrl(rawUrl)) {
    return undefined;
  }
  const sourceUrl = typeof obj.sourceUrl === "string" && obj.sourceUrl.trim()
    ? sanitizeSafeHref(obj.sourceUrl.trim()) ?? undefined
    : undefined;
  const alt = typeof obj.alt === "string" && obj.alt.trim() ? obj.alt.trim().slice(0, 160) : undefined;
  const pos = obj.pos === "top" || obj.pos === "left" || obj.pos === "right" ? obj.pos : undefined;
  return {
    url: rawUrl,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(alt ? { alt } : {}),
    ...(pos ? { pos } : {}),
  };
}

function sanitizePropertiesInput(raw: unknown): TopicProperty[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TopicProperty[] = [];
  const seenKeys = new Set<string>();
  for (const item of raw) {
    if (out.length >= AI_LIMITS.MAX_PROPERTIES) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj.key === "string" ? obj.key.trim().slice(0, 40) : "";
    if (!key || seenKeys.has(key)) continue;
    const value =
      typeof obj.value === "string"
        ? obj.value.trim().slice(0, 120)
        : typeof obj.value === "number" && Number.isFinite(obj.value)
          ? String(obj.value)
          : "";
    const kind =
      typeof obj.kind === "string" && VALID_PROPERTY_KINDS.has(obj.kind as NonNullable<TopicProperty["kind"]>)
        ? (obj.kind as NonNullable<TopicProperty["kind"]>)
        : undefined;
    seenKeys.add(key);
    out.push({ key, value, ...(kind ? { kind } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

export interface SanitizeAiSafeCommandsOptions {
  allowedCitationUrls?: readonly string[];
  allowedSourcePassageIds?: readonly string[];
  sourcePassages?: readonly AiSourcePassageInput[];
  allowedImageUrls?: readonly string[];
  enforceGrounding?: boolean;
}

function normalizeImageKeyForCheck(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "").toLowerCase();
}

function filterGroundedCitations(
  citations: TopicCitation[] | undefined,
  allowedUrls: ReadonlySet<string>,
  allowedSourceIds: ReadonlySet<string>,
  enforceGrounding: boolean,
): TopicCitation[] | undefined {
  if (!citations?.length) return undefined;
  if (!enforceGrounding) return citations;
  const kept: TopicCitation[] = [];
  for (const cite of citations) {
    if (allowedSourceIds.has(cite.id) && !cite.url) {
      kept.push(cite);
    } else if (cite.sourceKind === "web" || cite.sourceKind === "search") {
      const normalized = cite.url ? normalizeUrlKeyForCitationCheck(cite.url) : null;
      if (normalized && allowedUrls.has(normalized)) {
        kept.push(cite);
      }
    } else if (allowedSourceIds.has(cite.id)) {
      kept.push(cite);
    } else if (cite.url) {
      const normalized = normalizeUrlKeyForCitationCheck(cite.url);
      if (normalized && allowedUrls.has(normalized)) {
        kept.push(cite);
      }
    }
  }
  return kept.length > 0 ? kept : undefined;
}

function sanitizeChildItemInput(
  raw: unknown,
  depth: number,
  allowedUrls: ReadonlySet<string>,
  allowedSourceIds: ReadonlySet<string>,
  allowedImages: ReadonlySet<string>,
  enforceGrounding: boolean,
): AiSafeChildItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS) : "";
  if (!title) return null;

  const item: AiSafeChildItem = { title };
  if (typeof obj.subtitle === "string" && obj.subtitle.trim()) {
    item.subtitle = obj.subtitle.trim().slice(0, AI_LIMITS.MAX_SUBTITLE_CHARS);
  }
  if (isValidStructure(obj.structure)) {
    item.structure = obj.structure;
  }
  if (Array.isArray(obj.labels)) {
    const labels = obj.labels
      .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
      .map((l) => l.trim().slice(0, AI_LIMITS.MAX_LABEL_CHARS))
      .slice(0, AI_LIMITS.MAX_LABELS);
    if (labels.length > 0) item.labels = labels;
  }
  if (Array.isArray(obj.markers)) {
    const markers = obj.markers
      .filter((m): m is string => typeof m === "string" && MARKER_ID_RE.test(m.trim()))
      .map((m) => m.trim())
      .slice(0, AI_LIMITS.MAX_MARKERS);
    if (markers.length > 0) item.markers = markers;
  }
  if (typeof obj.note === "string" && obj.note.trim()) {
    item.note = obj.note.trim().slice(0, AI_LIMITS.MAX_NOTE_CHARS);
  }
  if (typeof obj.callout === "string" && obj.callout.trim()) {
    item.callout = obj.callout.trim().slice(0, AI_LIMITS.MAX_CALLOUT_CHARS);
  }
  if (typeof obj.edgeLabel === "string" && obj.edgeLabel.trim()) {
    item.edgeLabel = obj.edgeLabel.trim().slice(0, AI_LIMITS.MAX_EDGE_LABEL_CHARS);
  }
  const properties = sanitizePropertiesInput(obj.properties);
  if (properties) item.properties = properties;
  const task = sanitizeTaskInput(obj.task);
  if (task) item.task = task;

  const image = sanitizeTopicImageInput(obj.image);
  if (image && (!enforceGrounding || allowedImages.has(normalizeImageKeyForCheck(image.url)))) {
    item.image = image;
  }

  const rawCitations = sanitizeNodeCitations(obj.citations)?.slice(0, 6);
  const citations = filterGroundedCitations(rawCitations, allowedUrls, allowedSourceIds, enforceGrounding);
  if (citations) {
    item.citations = citations;
  }
  if (obj.origin === "source" || obj.origin === "ai" || obj.origin === "human") {
    item.origin = obj.origin === "source" && enforceGrounding && !citations ? "ai" : obj.origin;
  } else if (citations) {
    item.origin = "source";
  }

  if (depth < 2 && Array.isArray(obj.children)) {
    const children: AiSafeChildItem[] = [];
    for (const child of obj.children.slice(0, 8)) {
      const cleanChild = sanitizeChildItemInput(
        child,
        depth + 1,
        allowedUrls,
        allowedSourceIds,
        allowedImages,
        enforceGrounding,
      );
      if (cleanChild) children.push(cleanChild);
    }
    if (children.length > 0) item.children = children;
  }
  return item;
}

/**
 * Normalizes and validates raw model-emitted `ops` into strictly compliant `AiSafeCommand[]`:
 * clamps overlong strings/arrays, coerces task priorities, and when `enforceGrounding` is set,
 * strips unverified external image URLs and fabricated citations instead of dropping valid ops.
 */
export function sanitizeAiSafeCommands(
  rawOps: unknown,
  options: SanitizeAiSafeCommandsOptions = {},
): AiSafeCommand[] {
  if (!Array.isArray(rawOps)) return [];
  const enforceGrounding = Boolean(options.enforceGrounding);
  const allowedUrls = new Set<string>();
  for (const url of options.allowedCitationUrls ?? []) {
    const norm = normalizeUrlKeyForCitationCheck(url);
    if (norm) allowedUrls.add(norm);
  }
  const allowedSourceIds = new Set<string>(
    (options.sourcePassages?.map((item) => item.id) ?? options.allowedSourcePassageIds ?? []).map((id) => id.trim()).filter(Boolean),
  );
  for (const item of options.sourcePassages ?? []) {
    const url = item.url && normalizeUrlKeyForCitationCheck(item.url);
    if (url) allowedUrls.add(url);
  }
  const allowedImages = new Set<string>(
    (options.allowedImageUrls ?? []).map((url) => normalizeImageKeyForCheck(url)).filter(Boolean),
  );

  const out: AiSafeCommand[] = [];
  const bounded = rawOps.slice(0, AI_LIMITS.MAX_SAFE_COMMANDS);
  const ops = options.sourcePassages
    ? resolveTaskCitationsInValue(bounded, options.sourcePassages, options.allowedCitationUrls) : bounded;
  for (const rawOp of ops) {
    if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) continue;
    const obj = rawOp as Record<string, unknown>;
    const kind = typeof obj.kind === "string" ? obj.kind.trim() : "";
    const targetTopicId = typeof obj.targetTopicId === "string" ? obj.targetTopicId.trim().slice(0, 120) : "";

    let candidate: unknown = null;
    switch (kind) {
      case "arrangeRootBranches": {
        if (!targetTopicId || !Array.isArray(obj.left) || !Array.isArray(obj.right)) break;
        const left = obj.left
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          .map((id) => id.trim().slice(0, 120))
          .slice(0, 240);
        const right = obj.right
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          .map((id) => id.trim().slice(0, 120))
          .slice(0, 240);
        candidate = { kind, targetTopicId, left, right };
        break;
      }
      case "setTitle": {
        const title = typeof obj.title === "string" ? obj.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS) : "";
        if (!targetTopicId || !title) break;
        candidate = { kind, targetTopicId, title };
        break;
      }
      case "addChildren": {
        if (!targetTopicId || !Array.isArray(obj.items)) break;
        const items: AiSafeChildItem[] = [];
        for (const rawItem of obj.items.slice(0, 10)) {
          const clean = sanitizeChildItemInput(
            rawItem,
            0,
            allowedUrls,
            allowedSourceIds,
            allowedImages,
            enforceGrounding,
          );
          if (clean) items.push(clean);
        }
        if (items.length === 0) break;
        candidate = { kind, targetTopicId, items };
        break;
      }
      case "setImage": {
        if (!targetTopicId) break;
        const image = sanitizeTopicImageInput(obj.image);
        if (!image) break;
        if (enforceGrounding && !allowedImages.has(normalizeImageKeyForCheck(image.url))) break;
        candidate = { kind, targetTopicId, image };
        break;
      }
      case "setProvenance": {
        if (!targetTopicId) break;
        const rawCitations = sanitizeNodeCitations(obj.citations);
        const citations = filterGroundedCitations(rawCitations, allowedUrls, allowedSourceIds, enforceGrounding);
        const rawOrigin = obj.origin === "source" || obj.origin === "ai" || obj.origin === "human" ? obj.origin : null;
        if (!rawOrigin) break;
        const origin = rawOrigin === "source" && enforceGrounding && !citations ? "ai" : rawOrigin;
        if (enforceGrounding && rawOrigin === "source" && !citations && rawCitations?.length) break;
        candidate = { kind, targetTopicId, origin, ...(citations ? { citations } : {}) };
        break;
      }
      case "setSummary": {
        const title = typeof obj.title === "string" ? obj.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS) : "";
        if (!targetTopicId || !title) break;
        const note = typeof obj.note === "string" && obj.note.trim() ? obj.note.trim().slice(0, 2000) : undefined;
        candidate = { kind, targetTopicId, title, ...(note ? { note } : {}) };
        break;
      }
      case "setBoundary": {
        const title = typeof obj.title === "string" ? obj.title.trim().slice(0, 60) : "";
        if (!targetTopicId || !title) break;
        candidate = { kind, targetTopicId, title };
        break;
      }
      case "setNote": {
        const markdown = typeof obj.markdown === "string" ? obj.markdown.trim().slice(0, AI_LIMITS.MAX_NOTE_CHARS) : "";
        if (!targetTopicId || !markdown) break;
        candidate = { kind, targetTopicId, markdown };
        break;
      }
      case "setProperties": {
        if (!targetTopicId) break;
        const properties = sanitizePropertiesInput(obj.properties);
        if (!properties?.length) break;
        candidate = { kind, targetTopicId, properties };
        break;
      }
      case "setBranchStructure": {
        if (!targetTopicId || !isValidStructure(obj.structure)) break;
        candidate = { kind, targetTopicId, structure: obj.structure };
        break;
      }
      case "setStyle": {
        const styleOp: Record<string, unknown> = { kind };
        if (isValidStructure(obj.structure)) styleOp.structure = obj.structure;
        if (isValidSkeleton(obj.skeletonId)) styleOp.skeletonId = obj.skeletonId;
        if (isValidPalette(obj.paletteId)) styleOp.paletteId = obj.paletteId;
        if (Object.keys(styleOp).length <= 1) break;
        candidate = styleOp;
        break;
      }
      default:
        break;
    }

    if (!candidate) continue;
    const parsed = AiSafeCommandSchema.safeParse(candidate);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export interface AiSanitizeTruncationReport {
  truncated: boolean;
  droppedNodes: number;
  droppedMainBranches: number;
  totalNodesKept: number;
}

/**
 * Sanitizes a streaming partial mindmap payload against Loomind's node count,
 * depth, field length, and enum invariants before applying to the canvas.
 *
 * Uses breadth-first allocation so all top-level main branches are always preserved
 * before deeper leaf subtrees consume the node budget (preventing silent loss of
 * trailing main branches when an early branch is unusually deep).
 */
export function sanitizeAiMindmapPartialWithStats(
  raw: DeepPartial<AiMindmapStream> | undefined,
): { sanitized: DeepPartial<AiMindmapStream>; truncation: AiSanitizeTruncationReport } {
  const emptyTruncation: AiSanitizeTruncationReport = {
    truncated: false,
    droppedNodes: 0,
    droppedMainBranches: 0,
    totalNodesKept: 0,
  };
  if (!raw || typeof raw !== "object") return { sanitized: {}, truncation: emptyTruncation };

  const out: DeepPartial<AiMindmapStream> = {};
  if (typeof raw.title === "string" && raw.title.trim()) {
    out.title = raw.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS);
  }
  if (isValidStructure(raw.recommendedStructure)) {
    out.recommendedStructure = raw.recommendedStructure;
  }
  if (isValidPalette(raw.recommendedPalette)) {
    out.recommendedPalette = raw.recommendedPalette;
  }
  if (isValidSkeleton(raw.recommendedSkeleton)) {
    out.recommendedSkeleton = raw.recommendedSkeleton;
  }

  const sanitizeFields = (node: DeepPartial<AiTopicNode>, depth: number): DeepPartial<AiTopicNode> => {
    const clean: DeepPartial<AiTopicNode> = {};
    if (typeof node.title === "string") {
      const trimmed = node.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS);
      if (trimmed) clean.title = trimmed;
    }
    if (typeof node.subtitle === "string") {
      const sub = node.subtitle.trim().slice(0, AI_LIMITS.MAX_SUBTITLE_CHARS);
      if (sub) clean.subtitle = sub;
    }
    if (depth >= 1 && isValidStructure(node.structure)) {
      clean.structure = node.structure;
    }
    const cleanTask = sanitizeTaskInput(node.task);
    if (cleanTask) {
      clean.task = cleanTask;
    }
    if (Array.isArray(node.labels)) {
      const labels = node.labels
        .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
        .map((l) => l.trim().slice(0, AI_LIMITS.MAX_LABEL_CHARS))
        .slice(0, AI_LIMITS.MAX_LABELS);
      if (labels.length > 0) clean.labels = labels;
    }
    if (Array.isArray(node.markers)) {
      const markers = node.markers
        .filter((m): m is string => typeof m === "string" && MARKER_ID_RE.test(m.trim()))
        .map((m) => m.trim())
        .slice(0, AI_LIMITS.MAX_MARKERS);
      if (markers.length > 0) clean.markers = markers;
    }
    if (typeof node.note === "string") {
      const note = node.note.trim().slice(0, AI_LIMITS.MAX_NOTE_CHARS);
      if (note) clean.note = note;
    }
    if (typeof node.callout === "string") {
      const callout = node.callout.trim().slice(0, AI_LIMITS.MAX_CALLOUT_CHARS);
      if (callout) clean.callout = callout;
    }
    if (typeof node.edgeLabel === "string") {
      const edgeLabel = node.edgeLabel.trim().slice(0, AI_LIMITS.MAX_EDGE_LABEL_CHARS);
      if (edgeLabel) clean.edgeLabel = edgeLabel;
    }
    const cleanProps = sanitizePropertiesInput(node.properties);
    if (cleanProps) {
      clean.properties = cleanProps;
    }
    const cleanImage = sanitizeTopicImageInput(node.image);
    if (cleanImage) {
      clean.image = cleanImage;
    }
    if (node.origin === "source" || node.origin === "ai" || node.origin === "human") {
      clean.origin = node.origin;
    }
    const cleanCitations = sanitizeNodeCitations(node.citations);
    if (cleanCitations) {
      clean.citations = cleanCitations;
    }
    return clean;
  };

  const countSubtreeRaw = (node: DeepPartial<AiTopicNode> | undefined): number => {
    if (!node || typeof node !== "object") return 0;
    let count = 1;
    if (Array.isArray(node.children)) {
      for (const ch of node.children) count += countSubtreeRaw(ch);
    }
    return count;
  };

  let totalNodes = 0;
  let droppedNodes = 0;
  let droppedMainBranches = 0;

  if (raw.root && typeof raw.root === "object") {
    const cleanRoot = sanitizeFields(raw.root, 0);
    totalNodes = 1;
    out.root = cleanRoot;

    interface QueueEntry {
      rawNode: DeepPartial<AiTopicNode>;
      cleanNode: DeepPartial<AiTopicNode>;
      depth: number;
    }
    const queue: QueueEntry[] = [{ rawNode: raw.root, cleanNode: cleanRoot, depth: 0 }];
    let cursor = 0;

    while (cursor < queue.length) {
      const { rawNode, cleanNode, depth } = queue[cursor++];
      if (!Array.isArray(rawNode.children) || rawNode.children.length === 0) continue;

      if (depth >= AI_LIMITS.MAX_DEPTH) {
        for (const ch of rawNode.children) droppedNodes += countSubtreeRaw(ch);
        continue;
      }

      const validRawChildren = rawNode.children.filter(
        (ch): ch is DeepPartial<AiTopicNode> =>
          Boolean(ch && typeof ch === "object" && ((typeof ch.title === "string" && ch.title.trim()) || (Array.isArray(ch.children) && ch.children.length > 0))),
      );
      const keptChildren: DeepPartial<AiTopicNode>[] = [];

      for (let idx = 0; idx < validRawChildren.length; idx += 1) {
        const rawChild = validRawChildren[idx];
        if (idx >= AI_LIMITS.MAX_CHILDREN_PER_NODE || totalNodes >= AI_LIMITS.MAX_NODES) {
          droppedNodes += countSubtreeRaw(rawChild);
          if (depth === 0) droppedMainBranches += 1;
          continue;
        }
        const cleanChild = sanitizeFields(rawChild, depth + 1);
        if (!cleanChild.title && (!Array.isArray(rawChild.children) || rawChild.children.length === 0)) {
          continue;
        }
        totalNodes += 1;
        keptChildren.push(cleanChild);
        queue.push({ rawNode: rawChild, cleanNode: cleanChild, depth: depth + 1 });
      }
      if (keptChildren.length > 0) {
        cleanNode.children = keptChildren;
      }
    }
  }

  if (Array.isArray(raw.summaries)) {
    const summaries: AiStreamSummary[] = [];
    for (const item of raw.summaries.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const parentPath = typeof item.parentPath === "string" ? item.parentPath.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS) : "";
      if (!PATH_REF_RE.test(parentPath) || !title) continue;
      const brace = typeof item.brace === "string" && VALID_BRACES.has(item.brace as NonNullable<AiStreamSummary["brace"]>)
        ? (item.brace as NonNullable<AiStreamSummary["brace"]>)
        : undefined;
      const startIndex = typeof item.startIndex === "number" && Number.isInteger(item.startIndex) && item.startIndex >= 0
        ? item.startIndex
        : undefined;
      const endIndex = typeof item.endIndex === "number" && Number.isInteger(item.endIndex) && item.endIndex >= 0
        ? item.endIndex
        : undefined;
      const note = typeof item.note === "string" && item.note.trim() ? item.note.trim().slice(0, 2000) : undefined;
      summaries.push({
        parentPath,
        title,
        ...(startIndex !== undefined ? { startIndex } : {}),
        ...(endIndex !== undefined ? { endIndex } : {}),
        ...(brace ? { brace } : {}),
        ...(note ? { note } : {}),
      });
    }
    if (summaries.length > 0) out.summaries = summaries;
  }

  if (Array.isArray(raw.boundaries)) {
    const boundaries: AiStreamBoundary[] = [];
    for (const item of raw.boundaries.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const targetPath = typeof item.targetPath === "string" ? item.targetPath.trim() : "";
      if (!PATH_REF_RE.test(targetPath)) continue;
      const shape = typeof item.shape === "string" && VALID_BOUNDARY_SHAPES.has(item.shape as NonNullable<AiStreamBoundary["shape"]>)
        ? (item.shape as NonNullable<AiStreamBoundary["shape"]>)
        : undefined;
      const title = typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 60) : undefined;
      boundaries.push({
        targetPath,
        ...(shape ? { shape } : {}),
        ...(title ? { title } : {}),
      });
    }
    if (boundaries.length > 0) out.boundaries = boundaries;
  }

  if (Array.isArray(raw.relationships)) {
    const relationships: AiStreamRelationship[] = [];
    for (const item of raw.relationships.slice(0, 20)) {
      if (!item || typeof item !== "object") continue;
      const fromPath = typeof item.fromPath === "string" ? item.fromPath.trim() : "";
      const toPath = typeof item.toPath === "string" ? item.toPath.trim() : "";
      if (!PATH_REF_RE.test(fromPath) || !PATH_REF_RE.test(toPath) || fromPath === toPath) continue;
      const title = typeof item.title === "string" && item.title.trim() ? item.title.trim().slice(0, 80) : undefined;
      const semanticKind = typeof item.semanticKind === "string" && VALID_REL_KINDS.has(item.semanticKind as RelationshipSemanticKind)
        ? (item.semanticKind as RelationshipSemanticKind)
        : undefined;
      const arrow = typeof item.arrow === "string" && VALID_REL_ARROWS.has(item.arrow as RelationshipArrow)
        ? (item.arrow as RelationshipArrow)
        : undefined;
      relationships.push({
        fromPath,
        toPath,
        ...(title ? { title } : {}),
        ...(semanticKind ? { semanticKind } : {}),
        ...(arrow ? { arrow } : {}),
      });
    }
    if (relationships.length > 0) out.relationships = relationships;
  }

  return {
    sanitized: out,
    truncation: {
      truncated: droppedNodes > 0,
      droppedNodes,
      droppedMainBranches,
      totalNodesKept: totalNodes,
    },
  };
}

export function sanitizeAiMindmapPartial(
  raw: DeepPartial<AiMindmapStream> | undefined,
): DeepPartial<AiMindmapStream> {
  return sanitizeAiMindmapPartialWithStats(raw).sanitized;
}

/**
 * Best-effort parser for streaming JSON objects (tolerates outer markdown code
 * fences and incomplete trailing strings/brackets/commas without corrupting
 * JSON string values that contain markdown code fences or array string items).
 */
export function parsePartialJson(rawText: string): unknown | null {
  let text = rawText.trim();
  if (!text) return null;

  // Fast path: valid JSON as-is (preserves markdown code blocks embedded inside string values)
  if (text.startsWith("{")) {
    try {
      return JSON.parse(text);
    } catch {
      // Fall through to streaming repair
    }
  }

  // Only strip outer markdown code fences when text does NOT already start with `{`
  if (!text.startsWith("{")) {
    const outerFenceMatch = text.match(/```(?:json|JSON)?\s*\n?([\s\S]*)$/);
    if (outerFenceMatch) {
      let inner = outerFenceMatch[1];
      const closingFence = inner.lastIndexOf("```");
      if (closingFence !== -1) {
        inner = inner.slice(0, closingFence);
      }
      text = inner.trim();
    }
  }

  const objStart = text.indexOf("{");
  if (objStart === -1) return null;
  text = text.slice(objStart);

  try {
    return JSON.parse(text);
  } catch {
    // Attempt best-effort repair for truncated streaming JSON
  }

  let inString = false;
  let escape = false;
  const stack: string[] = [];

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === "{") stack.push("}");
      else if (ch === "[") stack.push("]");
      else if ((ch === "}" || ch === "]") && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
  }

  let repaired = text;
  if (escape) repaired = repaired.slice(0, -1);
  if (inString) repaired += '"';

  // Trim truncated primitive tokens (`tru`, `fal`, `nul`, bare `-`) outside strings
  if (!inString) {
    repaired = repaired.replace(/([:[,]\s*)(?:t(?:r(?:u)?)?|f(?:a(?:l(?:s)?)?)?|n(?:u(?:l)?)?|-)\s*$/, "$1null");
  }

  repaired = repaired
    .replace(/,\s*$/, "")
    .replace(/:\s*$/, ": null");

  // Only strip a dangling object key (e.g. `{"a":1,"b"` or `{"b"`) when innermost container is an object (`}`),
  // NEVER when inside an array (`]`) where `"b"` is a valid string element!
  if (stack[stack.length - 1] === "}") {
    repaired = repaired
      .replace(/,\s*"(?:[^"\\]|\\.)*"\s*$/, "")
      .replace(/\{\s*"(?:[^"\\]|\\.)*"\s*$/, "{");
  }

  while (stack.length > 0) {
    repaired = repaired.replace(/,\s*$/, "");
    repaired += stack.pop();
  }

  try {
    return JSON.parse(repaired);
  } catch {
    return null;
  }
}
