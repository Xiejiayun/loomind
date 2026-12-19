import { z } from "zod";
import {
  MindmapStructureSchema,
  MindmapTaskSchema,
  MindmapTaskStatusSchema,
  PaletteIdSchema,
  RelationshipArrowSchema,
  RelationshipSemanticKindSchema,
  SkeletonIdSchema,
  TopicCitationSchema,
  TopicOriginSchema,
  TopicPropertySchema,
  isSafeExternalAssetUrl,
  type MindmapStructure,
  type MindmapTask,
  type MindmapTaskStatus,
  type PaletteId,
  type RelationshipArrow,
  type RelationshipSemanticKind,
  type SkeletonId,
  type TopicCitation,
  type TopicOrigin,
  type TopicProperty,
} from "@loomind/core";

export type AiTopicTaskInput = MindmapTaskStatus | MindmapTask;

export interface AiTopicImage {
  /** Verified direct HTTPS image URL returned by search. */
  url: string;
  /** Optional source webpage URL for provenance/attribution. */
  sourceUrl?: string;
  /** Optional short caption/alt text. */
  alt?: string;
  pos?: "top" | "left" | "right";
}

export interface AiTopicNode {
  title: string;
  subtitle?: string;
  illustrationHint?: string;
  /** Optional per-branch hybrid structure override (e.g. `timeline`, `treeTable`, `matrix`, `fishbone`, `logic`, `org`, `brace`). */
  structure?: MindmapStructure;
  task?: AiTopicTaskInput;
  labels?: string[];
  markers?: string[];
  note?: string;
  callout?: string;
  properties?: TopicProperty[];
  edgeLabel?: string;
  image?: AiTopicImage;
  origin?: TopicOrigin;
  citations?: TopicCitation[];
  passageIds?: string[];
  children?: AiTopicNode[];
}

export interface AiStreamSummary {
  /** Deterministic path to parent topic, e.g. "0" (root) or "0-1" (2nd main branch). */
  parentPath: string;
  startIndex?: number;
  endIndex?: number;
  brace?: "curly" | "bracket" | "angled" | "round";
  title: string;
  note?: string;
}

export interface AiStreamBoundary {
  /** Deterministic path to target topic, e.g. "0-0". */
  targetPath: string;
  shape?: "rounded" | "cloud" | "bracket" | "waves";
  title?: string;
}

export interface AiStreamRelationship {
  /** Deterministic path to source topic, e.g. "0-0-1". */
  fromPath: string;
  /** Deterministic path to target topic, e.g. "0-2-0". */
  toPath: string;
  title?: string;
  semanticKind?: RelationshipSemanticKind;
  arrow?: RelationshipArrow;
}

const AiTopicTaskSchema = z.union([MindmapTaskStatusSchema, MindmapTaskSchema]);

export const AiTopicImageSchema = z.object({
  url: z.string().refine((val) => isSafeExternalAssetUrl(val), "Invalid image URL"),
  sourceUrl: z.string().optional(),
  alt: z.string().max(160).optional(),
  pos: z.enum(["top", "left", "right"]).optional(),
});

export const AiTopicSchema: z.ZodType<AiTopicNode> = z.lazy(() =>
  z.object({
    title: z.string().trim().min(1).max(120),
    subtitle: z.string().max(120).optional(),
    illustrationHint: z.string().max(24).optional(),
    structure: MindmapStructureSchema.optional(),
    task: AiTopicTaskSchema.optional(),
    labels: z.array(z.string().max(18)).max(3).optional(),
    markers: z.array(z.string().max(32)).max(4).optional(),
    note: z.string().max(8000).optional(),
    callout: z.string().max(120).optional(),
    properties: z.array(TopicPropertySchema).max(8).optional(),
    edgeLabel: z.string().max(60).optional(),
    image: AiTopicImageSchema.optional(),
    origin: TopicOriginSchema.optional(),
    citations: z.array(TopicCitationSchema).max(12).optional(),
    passageIds: z.array(z.string().min(1).max(64)).max(12).optional(),
    children: z.array(AiTopicSchema).max(12).optional(),
  }),
);

export const AiPlanSchema = z.object({
  goal: z.string(),
  approach: z.string().optional(),
  steps: z.array(z.string()),
});

export const AiStreamSummarySchema = z.object({
  parentPath: z.string().min(1).max(60),
  startIndex: z.number().int().min(0).optional(),
  endIndex: z.number().int().min(0).optional(),
  brace: z.enum(["curly", "bracket", "angled", "round"]).optional(),
  title: z.string().min(1).max(120),
  note: z.string().max(2000).optional(),
});

export const AiStreamBoundarySchema = z.object({
  targetPath: z.string().min(1).max(60),
  shape: z.enum(["rounded", "cloud", "bracket", "waves"]).optional(),
  title: z.string().max(60).optional(),
});

export const AiStreamRelationshipSchema = z.object({
  fromPath: z.string().min(1).max(60),
  toPath: z.string().min(1).max(60),
  title: z.string().max(80).optional(),
  semanticKind: RelationshipSemanticKindSchema.optional(),
  arrow: RelationshipArrowSchema.optional(),
});

export const AiMindmapStreamSchema = z.object({
  plan: AiPlanSchema.optional(),
  title: z.string(),
  recommendedStructure: MindmapStructureSchema.optional(),
  recommendedPalette: PaletteIdSchema.optional(),
  recommendedSkeleton: SkeletonIdSchema.optional(),
  root: AiTopicSchema,
  summaries: z.array(AiStreamSummarySchema).max(12).optional(),
  boundaries: z.array(AiStreamBoundarySchema).max(12).optional(),
  relationships: z.array(AiStreamRelationshipSchema).max(20).optional(),
  summary: z.string().optional(),
});

export type AiMindmapStream = {
  plan?: z.infer<typeof AiPlanSchema>;
  title: string;
  recommendedStructure?: MindmapStructure;
  recommendedPalette?: PaletteId;
  recommendedSkeleton?: SkeletonId;
  root: AiTopicNode;
  summaries?: AiStreamSummary[];
  boundaries?: AiStreamBoundary[];
  relationships?: AiStreamRelationship[];
  summary?: string;
};

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? Array<DeepPartial<U> | undefined>
    : T[K] extends object | undefined
      ? DeepPartial<NonNullable<T[K]>>
      : T[K];
};
