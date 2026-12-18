import { z } from "zod";
import { SUPPORTED_LOCALES, type Locale } from "../i18n.js";
import type { MindmapStructure, MindmapTaskStatus, TopicCitation } from "../model/document.js";
import { TopicCitationSchema } from "../model/citation-schema.js";
import { isSafeExternalAssetUrl } from "../model/svg-safety.js";

// ============================================================================
// Pitch v2 Canonical Intermediate Representation (IR) & Zod Schemas
// Shared across @loomind/core, @loomind/ai, @loomind/editor, and apps/web
// ============================================================================

export const PITCH_DECK_MAX_SLIDES = 30;
export const PITCH_DECK_MAX_JSON_BYTES = 131_072; // 128 KiB hard persistence cap

export const PitchMeetingSchema = z.object({
  version: z.literal(1),
  recordedAt: z.string().datetime(),
  pageHashes: z.array(z.string().regex(/^v2:[a-f0-9]{12}$/)).max(PITCH_DECK_MAX_SLIDES),
});
export type PitchMeeting = z.infer<typeof PitchMeetingSchema>;

export type EpistemicKind = "source" | "synthesis" | "placeholder";
export const EpistemicKindSchema = z.enum(["source", "synthesis", "placeholder"]);

export type SlideSourceField =
  | "title"
  | "subtitle"
  | "note"
  | "property"
  | "task"
  | "callout"
  | "summary"
  | "relationship"
  | "citation";

export const SlideSourceFieldSchema = z.enum([
  "title",
  "subtitle",
  "note",
  "property",
  "task",
  "callout",
  "summary",
  "relationship",
  "citation",
]);

export interface SlideSourceRef {
  topicId: string;
  field?: SlideSourceField;
  citationId?: string;
  locator?: string;
}

export const SlideSourceRefSchema = z.object({
  topicId: z.string().min(1).max(80),
  field: SlideSourceFieldSchema.optional(),
  citationId: z.string().min(1).max(80).optional(),
  locator: z.string().max(120).optional(),
});

export interface GroundedText {
  text: string;
  epistemic: EpistemicKind;
  sourceRefs: SlideSourceRef[];
  placeholderPrompt?: string;
  groundingWarning?: string;
}

export const GroundedTextSchema = z.object({
  text: z.string().max(600),
  epistemic: EpistemicKindSchema,
  sourceRefs: z.array(SlideSourceRefSchema).max(16),
  placeholderPrompt: z.string().max(240).optional(),
  groundingWarning: z.string().max(240).optional(),
});

export type PitchScenario =
  | "executive_briefing"
  | "decision_review"
  | "investor_pitch"
  | "product_launch"
  | "project_review"
  | "teaching_explainer";

export const PitchScenarioSchema = z.enum([
  "executive_briefing",
  "decision_review",
  "investor_pitch",
  "product_launch",
  "project_review",
  "teaching_explainer",
]);

export type PitchDensity = "concise_exec" | "balanced" | "detailed_readahead";
export const PitchDensitySchema = z.enum(["concise_exec", "balanced", "detailed_readahead"]);

export type PitchGroundingMode = "map_only" | "with_sources" | "opt_in_web";
export const PitchGroundingModeSchema = z.enum(["map_only", "with_sources", "opt_in_web"]);

export interface PitchIntentConfig {
  scenario: PitchScenario;
  audience?: string;
  goal?: string;
  density: PitchDensity;
  groundingMode: PitchGroundingMode;
  targetSlideCount?: number;
  language?: Locale;
}

export const PitchIntentConfigSchema = z.object({
  scenario: PitchScenarioSchema,
  audience: z.string().max(160).optional(),
  goal: z.string().max(400).optional(),
  density: PitchDensitySchema,
  groundingMode: PitchGroundingModeSchema,
  targetSlideCount: z.number().int().min(3).max(PITCH_DECK_MAX_SLIDES).optional(),
  language: z.enum(SUPPORTED_LOCALES).optional(),
});

export type SlideArchetype =
  // Phase 1 canonical 9 archetypes
  | "hero-cover"
  | "executive-thesis"
  | "section-divider"
  | "bento-grid"
  | "comparison-matrix"
  | "timeline-roadmap"
  | "subtree-spotlight"
  | "risk-action-plan"
  | "structured-list"
  // Phase 2 reserved archetypes
  | "kpi-scorecard"
  | "quadrant-2x2"
  | "split-insight-visual"
  | "evidence-quote";

export const PHASE1_SLIDE_ARCHETYPES: readonly SlideArchetype[] = [
  "hero-cover",
  "executive-thesis",
  "section-divider",
  "bento-grid",
  "comparison-matrix",
  "timeline-roadmap",
  "subtree-spotlight",
  "risk-action-plan",
  "structured-list",
] as const;

export const ALL_SLIDE_ARCHETYPES: readonly SlideArchetype[] = [
  ...PHASE1_SLIDE_ARCHETYPES,
  "kpi-scorecard",
  "quadrant-2x2",
  "split-insight-visual",
  "evidence-quote",
] as const;

export const SlideArchetypeSchema = z.enum([
  "hero-cover",
  "executive-thesis",
  "section-divider",
  "bento-grid",
  "comparison-matrix",
  "timeline-roadmap",
  "subtree-spotlight",
  "risk-action-plan",
  "structured-list",
  "kpi-scorecard",
  "quadrant-2x2",
  "split-insight-visual",
  "evidence-quote",
]);

export type ScqaStage = "cover" | "situation" | "complication" | "question" | "answer" | "evidence" | "action";
export const ScqaStageSchema = z.enum([
  "cover",
  "situation",
  "complication",
  "question",
  "answer",
  "evidence",
  "action",
]);

export type HeadlineEpistemic = "source" | "synthesis" | "question";
export const HeadlineEpistemicSchema = z.enum(["source", "synthesis", "question"]);

// ----------------------------------------------------------------------------
// Stage 1 Storyboard IR (PitchOutline)
// ----------------------------------------------------------------------------

export interface PitchOutlineSlide {
  slideId: string;
  order: number;
  scqaStage: ScqaStage;
  archetype: SlideArchetype;
  headline: string;
  objective: string;
  sourceTopicIds: string[];
  keySignals?: string[];
  missingEvidence?: string[];
}

export const PitchOutlineSlideSchema = z.object({
  slideId: z.string().min(1).max(64),
  order: z.number().int().min(0).max(PITCH_DECK_MAX_SLIDES),
  scqaStage: ScqaStageSchema,
  archetype: SlideArchetypeSchema,
  headline: z.string().min(1).max(200),
  objective: z.string().max(400),
  sourceTopicIds: z.array(z.string().min(1).max(80)).max(40),
  keySignals: z.array(z.string().max(160)).max(8).optional(),
  missingEvidence: z.array(z.string().max(200)).max(6).optional(),
});

export interface PitchOutline {
  deckTitle: string;
  deckSubtitle?: string;
  governingThought: string;
  intent: PitchIntentConfig;
  slides: PitchOutlineSlide[];
  detectedGaps?: string[];
  estimatedMinutes?: number;
}

export const PitchOutlineSchema = z.object({
  deckTitle: z.string().min(1).max(200),
  deckSubtitle: z.string().max(300).optional(),
  governingThought: z.string().min(1).max(400),
  intent: PitchIntentConfigSchema,
  slides: z.array(PitchOutlineSlideSchema).min(1).max(PITCH_DECK_MAX_SLIDES),
  detectedGaps: z.array(z.string().max(240)).max(16).optional(),
  estimatedMinutes: z.number().min(1).max(180).optional(),
});

// ----------------------------------------------------------------------------
// Canonical SlideBlock Discriminated Union (9 clean block kinds)
// ----------------------------------------------------------------------------

const PitchTaskStatusSchema = z.enum(["todo", "in_progress", "done", "blocked"]);
const PitchStructureSchema = z.enum([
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

export interface SlideCardMetric {
  value: string;
  unit?: string;
  delta?: string;
  sample?: string;
}

export const SlideCardMetricSchema = z.object({
  value: z.string().min(1).max(48),
  unit: z.string().max(32).optional(),
  delta: z.string().max(48).optional(),
  sample: z.string().max(120).optional(),
});

const SafePitchImageUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    (v) => !v.startsWith("data:") && !v.includes("<svg") && isSafeExternalAssetUrl(v),
    "imageUrl must be a safe http/https or workspace asset URL (never inline base64 or SVG)",
  );

export type SlideImageFit = "cover" | "contain";
export const SlideImageFitSchema = z.enum(["cover", "contain"]);

export interface SlideCardItem {
  id: string;
  title: string;
  body: GroundedText;
  icon?: string;
  badge?: string;
  metric?: SlideCardMetric;
  span?: 1 | 2;
  /** Optional reference to InlineAsset.resourceId (NEVER inline base64 data URI) */
  imageResourceId?: string;
  /** Optional verified external/workspace image URL */
  imageUrl?: string;
  imageAlt?: string;
  imageSourceUrl?: string;
}

export const SlideCardItemSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(160),
  body: GroundedTextSchema,
  icon: z.string().max(40).optional(),
  badge: z.string().max(48).optional(),
  metric: SlideCardMetricSchema.optional(),
  span: z.union([z.literal(1), z.literal(2)]).optional(),
  imageResourceId: z
    .string()
    .min(1)
    .max(128)
    .refine((v) => !v.startsWith("data:") && !v.includes("<svg"), "imageResourceId must not inline base64 or SVG")
    .optional(),
  imageUrl: SafePitchImageUrlSchema.optional(),
  imageAlt: z.string().max(160).optional(),
  imageSourceUrl: SafePitchImageUrlSchema.optional(),
});

export interface CardsSlideBlock {
  kind: "cards";
  id: string;
  items: SlideCardItem[];
}

export const CardsSlideBlockSchema = z.object({
  kind: z.literal("cards"),
  id: z.string().min(1).max(64),
  items: z.array(SlideCardItemSchema).min(1).max(8),
});

export type TableBlockRole = "comparison" | "risk" | "action";
export const TableBlockRoleSchema = z.enum(["comparison", "risk", "action"]);

export interface SlideTableRow {
  cells: GroundedText[];
  highlight?: boolean;
}

export const SlideTableRowSchema = z.object({
  cells: z.array(GroundedTextSchema).min(1).max(8),
  highlight: z.boolean().optional(),
});

export interface TableSlideBlock {
  kind: "table";
  id: string;
  tableRole?: TableBlockRole;
  columns: string[];
  rows: SlideTableRow[];
}

export const TableSlideBlockSchema = z.object({
  kind: z.literal("table"),
  id: z.string().min(1).max(64),
  tableRole: TableBlockRoleSchema.optional(),
  columns: z.array(z.string().min(1).max(80)).min(2).max(8),
  rows: z.array(SlideTableRowSchema).max(12),
});

export interface SlideTimelineItem {
  step: string;
  timeframe?: string;
  title: string;
  detail: GroundedText;
  owner?: string;
  status?: MindmapTaskStatus;
}

export const SlideTimelineItemSchema = z.object({
  step: z.string().min(1).max(32),
  timeframe: z.string().max(48).optional(),
  title: z.string().min(1).max(140),
  detail: GroundedTextSchema,
  owner: z.string().max(80).optional(),
  status: PitchTaskStatusSchema.optional(),
});

export interface TimelineSlideBlock {
  kind: "timeline";
  id: string;
  items: SlideTimelineItem[];
}

export const TimelineSlideBlockSchema = z.object({
  kind: z.literal("timeline"),
  id: z.string().min(1).max(64),
  items: z.array(SlideTimelineItemSchema).min(1).max(8),
});

export type CalloutTone = "thesis" | "decision" | "warning" | "gap";
export const CalloutToneSchema = z.enum(["thesis", "decision", "warning", "gap"]);

export interface CalloutSlideBlock {
  kind: "callout";
  id: string;
  tone: CalloutTone;
  label: string;
  content: GroundedText;
}

export const CalloutSlideBlockSchema = z.object({
  kind: z.literal("callout"),
  id: z.string().min(1).max(64),
  tone: CalloutToneSchema,
  label: z.string().min(1).max(80),
  content: GroundedTextSchema,
});

export interface SlideBulletItem {
  lead: string;
  detail?: GroundedText;
  status?: MindmapTaskStatus;
  badge?: string;
}

export const SlideBulletItemSchema = z.object({
  lead: z.string().min(1).max(180),
  detail: GroundedTextSchema.optional(),
  status: PitchTaskStatusSchema.optional(),
  badge: z.string().max(48).optional(),
});

export interface BulletsSlideBlock {
  kind: "bullets";
  id: string;
  items: SlideBulletItem[];
}

export const BulletsSlideBlockSchema = z.object({
  kind: z.literal("bullets"),
  id: z.string().min(1).max(64),
  items: z.array(SlideBulletItemSchema).min(1).max(10),
});

export interface SubtreeDiagramSlideBlock {
  kind: "subtree-diagram";
  id: string;
  rootTopicId: string;
  maxDepth: 1 | 2 | 3;
  structureOverride?: MindmapStructure;
  highlightTopicIds?: string[];
  caption?: GroundedText;
}

export const SubtreeDiagramSlideBlockSchema = z.object({
  kind: z.literal("subtree-diagram"),
  id: z.string().min(1).max(64),
  rootTopicId: z.string().min(1).max(80),
  maxDepth: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  structureOverride: PitchStructureSchema.optional(),
  highlightTopicIds: z.array(z.string().min(1).max(80)).max(24).optional(),
  caption: GroundedTextSchema.optional(),
});

export interface QuoteSlideBlock {
  kind: "quote";
  id: string;
  verbatim: string;
  attribution: string;
  citationId?: string;
  locator?: string;
  /** The visible quote is a contiguous excerpt; the slide retains the full source record. */
  isExcerpt?: boolean;
  implication?: GroundedText;
}

export const QuoteSlideBlockSchema = z.object({
  kind: z.literal("quote"),
  id: z.string().min(1).max(64),
  verbatim: z.string().min(1).max(600),
  attribution: z.string().min(1).max(160),
  citationId: z.string().max(80).optional(),
  locator: z.string().max(120).optional(),
  isExcerpt: z.boolean().optional(),
  implication: GroundedTextSchema.optional(),
});

export type VisualMediaKind = "image" | "equation" | "chart";
export const VisualMediaKindSchema = z.enum(["image", "equation", "chart"]);

export interface SlideChartSeries {
  name: string;
  values: number[];
}

export const SlideChartSeriesSchema = z.object({
  name: z.string().min(1).max(80),
  values: z.array(z.number().finite()).min(1).max(16),
});

export interface VisualMediaSlideBlock {
  kind: "visual-media";
  id: string;
  mediaKind: VisualMediaKind;
  /** Reference to InlineAsset.resourceId (NEVER inline base64 data URI) */
  resourceId?: string;
  /** Verified external or workspace image URL (NEVER inline base64 data URI) */
  imageUrl?: string;
  imageSourceUrl?: string;
  imageFit?: SlideImageFit;
  latex?: string;
  chartType?: "bar" | "col" | "line" | "doughnut";
  categories?: string[];
  series?: SlideChartSeries[];
  unit?: string;
  sampleNote?: string;
  caption?: GroundedText;
}

const VisualMediaSlideBlockObjectSchema = z.object({
  kind: z.literal("visual-media"),
  id: z.string().min(1).max(64),
  mediaKind: VisualMediaKindSchema,
  resourceId: z
    .string()
    .min(1)
    .max(128)
    .refine((v) => !v.startsWith("data:") && !v.includes("<svg"), "resourceId must not inline base64 or SVG")
    .optional(),
  imageUrl: SafePitchImageUrlSchema.optional(),
  imageSourceUrl: SafePitchImageUrlSchema.optional(),
  imageFit: SlideImageFitSchema.optional(),
  latex: z.string().max(600).optional(),
  chartType: z.enum(["bar", "col", "line", "doughnut"]).optional(),
  categories: z.array(z.string().max(64)).max(16).optional(),
  series: z.array(SlideChartSeriesSchema).max(6).optional(),
  unit: z.string().max(32).optional(),
  sampleNote: z.string().max(160).optional(),
  caption: GroundedTextSchema.optional(),
});

export const VisualMediaSlideBlockSchema = VisualMediaSlideBlockObjectSchema.superRefine((block, ctx) => {
  if (block.mediaKind === "image" && !block.resourceId && !block.imageUrl) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["resourceId"],
      message: "image visual-media block requires resourceId or imageUrl",
    });
  }
  if (block.mediaKind === "equation" && !block.latex) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["latex"],
      message: "equation visual-media block requires latex",
    });
  }
  if (block.mediaKind === "chart" && (!block.chartType || !block.categories?.length || !block.series?.length)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["chartType"],
      message: "chart visual-media block requires chartType, categories, and series",
    });
  }
});

export type QuadrantPosition = "q1" | "q2" | "q3" | "q4";
export const QuadrantPositionSchema = z.enum(["q1", "q2", "q3", "q4"]);

export interface SlideQuadrantItem {
  id: string;
  label: string;
  quadrant: QuadrantPosition; // q1=top-right, q2=top-left, q3=bottom-left, q4=bottom-right
  rationale: GroundedText;
  badge?: string;
}

export const SlideQuadrantItemSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  quadrant: QuadrantPositionSchema,
  rationale: GroundedTextSchema,
  badge: z.string().max(48).optional(),
});

export interface QuadrantSlideBlock {
  kind: "quadrant";
  id: string;
  xAxis: [string, string]; // [lowLabel, highLabel]
  yAxis: [string, string]; // [lowLabel, highLabel]
  quadrantLabels?: [string, string, string, string]; // [q1, q2, q3, q4]
  items: SlideQuadrantItem[]; // min 2, max 12
}

export const QuadrantSlideBlockSchema = z.object({
  kind: z.literal("quadrant"),
  id: z.string().min(1).max(64),
  xAxis: z.tuple([z.string().min(1).max(64), z.string().min(1).max(64)]),
  yAxis: z.tuple([z.string().min(1).max(64), z.string().min(1).max(64)]),
  quadrantLabels: z
    .tuple([
      z.string().min(1).max(64),
      z.string().min(1).max(64),
      z.string().min(1).max(64),
      z.string().min(1).max(64),
    ])
    .optional(),
  items: z.array(SlideQuadrantItemSchema).min(2).max(12),
});

export type SlideBlock =
  | CardsSlideBlock
  | TableSlideBlock
  | TimelineSlideBlock
  | CalloutSlideBlock
  | BulletsSlideBlock
  | SubtreeDiagramSlideBlock
  | QuoteSlideBlock
  | VisualMediaSlideBlock
  | QuadrantSlideBlock;

export const SlideBlockSchema: z.ZodType<SlideBlock> = z.discriminatedUnion("kind", [
  CardsSlideBlockSchema,
  TableSlideBlockSchema,
  TimelineSlideBlockSchema,
  CalloutSlideBlockSchema,
  BulletsSlideBlockSchema,
  SubtreeDiagramSlideBlockSchema,
  QuoteSlideBlockSchema,
  QuadrantSlideBlockSchema,
  // Zod discriminatedUnion requires ZodObject; superRefine wraps ZodEffects, so validate base object then refine
  VisualMediaSlideBlockObjectSchema,
]).superRefine((block, ctx) => {
  if (block.kind === "visual-media") {
    const res = VisualMediaSlideBlockSchema.safeParse(block);
    if (!res.success) {
      for (const issue of res.error.issues) ctx.addIssue(issue);
    }
  }
});

// ----------------------------------------------------------------------------
// Speaker Notes, Slide, Q&A, Theme Config, and Deck
// ----------------------------------------------------------------------------

export interface PitchSpeakerNotes {
  openingHook?: string;
  talkingPoints: string[];
  overflowText?: string;
  transitionToNext?: string;
  caveatsAndSources: string[];
  estimatedSeconds?: number;
}

export const PitchSpeakerNotesSchema = z.object({
  openingHook: z.string().max(400).optional(),
  talkingPoints: z.array(z.string().max(400)).max(10),
  overflowText: z.string().max(2400).optional(),
  transitionToNext: z.string().max(280).optional(),
  caveatsAndSources: z.array(z.string().max(280)).max(10),
  estimatedSeconds: z.number().int().min(10).max(900).optional(),
});

export interface PitchGroundingWarning {
  /** Stable surface identity; overflow warnings survive removal from the visible layout. */
  key: string;
  message: string;
  /** Content identity prevents an unrelated replacement at the same position clearing a warning. */
  claimKey?: string;
}

export const PitchGroundingWarningSchema = z.object({
  key: z.string().min(1).max(160),
  message: z.string().min(1).max(240),
  claimKey: z.string().regex(/^claim:[a-f0-9]{16}$/).optional(),
});

export interface PitchSlideV2 {
  slideId: string;
  archetype: SlideArchetype;
  variant?: string;
  scqaStage?: ScqaStage;
  eyebrow?: string;
  headline: string;
  headlineEpistemic: HeadlineEpistemic;
  subheadline?: string;
  blocks: SlideBlock[];
  footerTakeaway?: GroundedText;
  groundingWarnings?: PitchGroundingWarning[];
  speakerNotes: PitchSpeakerNotes;
  sourceTopicIds: string[];
  sourceHashes: Record<string, string>;
  /** Canonical original passages; redacted with private notes in public views. */
  sourceCitations?: TopicCitation[];
  userEdited?: boolean;
  hidden?: boolean;
}

export const PitchSlideV2Schema = z.object({
  slideId: z.string().min(1).max(64),
  archetype: SlideArchetypeSchema,
  variant: z.string().max(48).optional(),
  scqaStage: ScqaStageSchema.optional(),
  eyebrow: z.string().max(80).optional(),
  headline: z.string().min(1).max(200),
  headlineEpistemic: HeadlineEpistemicSchema,
  subheadline: z.string().max(280).optional(),
  blocks: z.array(SlideBlockSchema).max(4),
  footerTakeaway: GroundedTextSchema.optional(),
  groundingWarnings: z.array(PitchGroundingWarningSchema).max(10).optional(),
  speakerNotes: PitchSpeakerNotesSchema,
  sourceTopicIds: z.array(z.string().min(1).max(80)).max(40),
  sourceHashes: z.record(z.string().max(80), z.string().max(64)),
  sourceCitations: z.array(TopicCitationSchema).max(12).optional(),
  userEdited: z.boolean().optional(),
  hidden: z.boolean().optional(),
});

export interface PitchQaItem {
  id: string;
  persona: string;
  question: string;
  suggestedAnswer: GroundedText;
  relatedSlideIds: string[];
  prepGap?: string;
}

export const PitchQaItemSchema = z.object({
  id: z.string().min(1).max(64),
  persona: z.string().min(1).max(80),
  question: z.string().min(1).max(320),
  suggestedAnswer: GroundedTextSchema,
  relatedSlideIds: z.array(z.string().min(1).max(64)).max(8),
  prepGap: z.string().max(240).optional(),
});

export type PresentationThemeId =
  | "editorial-porcelain"
  | "obsidian-atelier"
  | "executive-slate"
  | "midnight-tech"
  | "minimal-ink"
  | "warm-studio";

export const PresentationThemeIdSchema = z.enum([
  "editorial-porcelain",
  "obsidian-atelier",
  "executive-slate",
  "midnight-tech",
  "minimal-ink",
  "warm-studio",
]);

const Hex6Or8Regex = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;

export interface PitchDeckThemeConfig {
  themeId: PresentationThemeId;
  brandAccent?: string;
  showEpistemicBadges?: boolean;
}

export const PitchDeckThemeConfigSchema = z.object({
  themeId: PresentationThemeIdSchema,
  brandAccent: z.string().regex(Hex6Or8Regex, "Must be 6- or 8-digit hex color").optional(),
  showEpistemicBadges: z.boolean().optional(),
});

export type PitchDeckMode = "offline_smart" | "ai_synthesized" | "hybrid_edited";
export const PitchDeckModeSchema = z.enum(["offline_smart", "ai_synthesized", "hybrid_edited"]);

export interface PitchDeckV2 {
  version: 2;
  deckId: string;
  title: string;
  subtitle?: string;
  governingThought?: string;
  mode: PitchDeckMode;
  intent?: PitchIntentConfig;
  theme: PitchDeckThemeConfig;
  slides: PitchSlideV2[];
  qaBrief?: PitchQaItem[];
  generatedAt: string;
  updatedAt?: string;
}

const pitchUtf8Encoder = new TextEncoder();
const INLINE_BASE64_IMAGE_RE = /data:image\/[a-z0-9.+-]+;base64,/i;
const RAW_SVG_DOCUMENT_RE = /<svg\b[^>]*>/i;

function utf8ByteLength(text: string): number {
  return pitchUtf8Encoder.encode(text).byteLength;
}

function hasInlineImageOrSvgPayload(deck: PitchDeckV2): boolean {
  for (const slide of deck.slides) {
    for (const block of slide.blocks) {
      if (block.kind === "visual-media") {
        if (
          block.resourceId &&
          (INLINE_BASE64_IMAGE_RE.test(block.resourceId) || RAW_SVG_DOCUMENT_RE.test(block.resourceId))
        ) {
          return true;
        }
        if (
          block.latex &&
          (INLINE_BASE64_IMAGE_RE.test(block.latex) || RAW_SVG_DOCUMENT_RE.test(block.latex))
        ) {
          return true;
        }
      }
    }
  }
  const checkText = (text?: string): boolean =>
    Boolean(text && (INLINE_BASE64_IMAGE_RE.test(text) || RAW_SVG_DOCUMENT_RE.test(text)));

  if (checkText(deck.title) || checkText(deck.subtitle) || checkText(deck.governingThought)) return true;
  for (const slide of deck.slides) {
    if (checkText(slide.headline) || checkText(slide.subheadline) || checkText(slide.eyebrow)) return true;
    if (slide.groundingWarnings?.some((warning) => checkText(warning.message) || checkText(warning.key))) return true;
    if (checkText(slide.footerTakeaway?.text)) return true;
    if (
      checkText(slide.speakerNotes.openingHook) ||
      checkText(slide.speakerNotes.overflowText) ||
      checkText(slide.speakerNotes.transitionToNext) ||
      slide.speakerNotes.talkingPoints.some(checkText) ||
      slide.speakerNotes.caveatsAndSources.some(checkText)
    ) {
      return true;
    }
    for (const block of slide.blocks) {
      if (block.kind === "cards") {
        if (
          block.items.some(
            (item) =>
              checkText(item.title) ||
              checkText(item.body.text) ||
              checkText(item.imageResourceId) ||
              checkText(item.imageUrl) ||
              checkText(item.imageAlt) ||
              checkText(item.imageSourceUrl),
          )
        ) {
          return true;
        }
      } else if (block.kind === "table") {
        if (block.columns.some(checkText) || block.rows.some((row) => row.cells.some((c) => checkText(c.text)))) {
          return true;
        }
      } else if (block.kind === "timeline") {
        if (block.items.some((item) => checkText(item.title) || checkText(item.detail.text))) return true;
      } else if (block.kind === "callout") {
        if (checkText(block.label) || checkText(block.content.text)) return true;
      } else if (block.kind === "bullets") {
        if (block.items.some((item) => checkText(item.lead) || checkText(item.detail?.text))) return true;
      } else if (block.kind === "subtree-diagram") {
        if (checkText(block.caption?.text)) return true;
      } else if (block.kind === "quote") {
        if (checkText(block.verbatim) || checkText(block.attribution) || checkText(block.implication?.text)) {
          return true;
        }
      } else if (block.kind === "visual-media") {
        if (
          checkText(block.caption?.text) ||
          checkText(block.sampleNote) ||
          checkText(block.imageUrl) ||
          checkText(block.imageSourceUrl)
        ) {
          return true;
        }
      } else if (block.kind === "quadrant") {
        if (
          block.xAxis.some(checkText) ||
          block.yAxis.some(checkText) ||
          block.quadrantLabels?.some(checkText) ||
          block.items.some((item) => checkText(item.label) || checkText(item.rationale.text) || checkText(item.badge))
        ) {
          return true;
        }
      }
    }
  }
  if (deck.qaBrief) {
    for (const qa of deck.qaBrief) {
      if (checkText(qa.question) || checkText(qa.suggestedAnswer.text) || checkText(qa.prepGap)) return true;
    }
  }
  return false;
}

export interface PitchDeckByteUsage {
  bytes: number;
  maxBytes: number;
  ratio: number;
  nearLimit: boolean;
  exceeds: boolean;
}

/**
 * Returns the exact UTF-8 byte length of a serialized PitchDeckV2.
 */
export function getPitchDeckJsonByteLength(deck: PitchDeckV2): number {
  return utf8ByteLength(JSON.stringify(deck));
}

/**
 * Computes UTF-8 byte usage metrics against `PITCH_DECK_MAX_JSON_BYTES` (128 KiB).
 * `nearLimit` is true whenever `ratio >= 0.8`.
 */
export function getPitchDeckByteUsage(deck: PitchDeckV2): PitchDeckByteUsage {
  const bytes = getPitchDeckJsonByteLength(deck);
  const maxBytes = PITCH_DECK_MAX_JSON_BYTES;
  const ratio = Number((bytes / maxBytes).toFixed(4));
  return {
    bytes,
    maxBytes,
    ratio,
    nearLimit: ratio >= 0.8,
    exceeds: bytes > maxBytes,
  };
}

/**
 * Checks that a serialized PitchDeckV2 stays within the 128 KiB UTF-8 persistence cap
 * and does not accidentally inline base64 data URIs or raw `<svg ...>` markup.
 */
export function isWithinPitchDeckByteBudget(deck: PitchDeckV2): boolean {
  const json = JSON.stringify(deck);
  if (utf8ByteLength(json) > PITCH_DECK_MAX_JSON_BYTES) return false;
  if (hasInlineImageOrSvgPayload(deck)) return false;
  return true;
}

export const PitchDeckV2Schema: z.ZodType<PitchDeckV2> = z
  .object({
    version: z.literal(2),
    deckId: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    subtitle: z.string().max(300).optional(),
    governingThought: z.string().max(400).optional(),
    mode: PitchDeckModeSchema,
    intent: PitchIntentConfigSchema.optional(),
    theme: PitchDeckThemeConfigSchema,
    slides: z.array(PitchSlideV2Schema).min(1).max(PITCH_DECK_MAX_SLIDES),
    qaBrief: z.array(PitchQaItemSchema).max(12).optional(),
    generatedAt: z.string().min(1).max(64),
    updatedAt: z.string().max(64).optional(),
  })
  .superRefine((deck, ctx) => {
    const json = JSON.stringify(deck);
    if (utf8ByteLength(json) > PITCH_DECK_MAX_JSON_BYTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `PitchDeckV2 exceeds max persistence budget of ${PITCH_DECK_MAX_JSON_BYTES} bytes`,
      });
    }
    if (hasInlineImageOrSvgPayload(deck)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PitchDeckV2 must not inline base64 images or raw SVG strings",
      });
    }
  });
