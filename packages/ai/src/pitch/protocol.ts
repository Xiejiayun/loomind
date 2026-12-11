import { z } from "zod";
import {
  PitchIntentConfigSchema,
  PitchOutlineSchema,
  PitchQaItemSchema,
  PitchSlideV2Schema,
  SlideArchetypeSchema,
  TopicCitationSchema,
  type PitchIntentConfig,
  type PitchOutline,
  type PitchQaItem,
  type PitchSlideV2,
  type SlideArchetype,
  type TopicCitation,
} from "@loomind/core";

// ============================================================================
// Pitch v2 AI Streaming Protocol Contracts (@loomind/ai)
// ============================================================================

export type PitchAiIntent =
  | "pitch_outline"
  | "pitch_synthesize"
  | "pitch_slide_op"
  | "pitch_research_gap";

export type PitchStage = "outline" | "synthesize" | "slide_op" | "research_gap";

export type PitchSlideOp =
  | "sharpen_takeaway"
  | "deepen_insight"
  | "switch_archetype"
  | "rewrite_for_audience"
  | "red_team_slide"
  | "expand_speaker_script"
  | "refresh_from_mindmap";

export const PitchSlideOpSchema = z.enum([
  "sharpen_takeaway",
  "deepen_insight",
  "switch_archetype",
  "rewrite_for_audience",
  "red_team_slide",
  "expand_speaker_script",
  "refresh_from_mindmap",
]);

export const PitchStageSchema = z.enum(["outline", "synthesize", "slide_op", "research_gap"]);

export const PITCH_SIGNAL_DIGEST_MAX_CHARS = 24_000;
export const PITCH_CONTEXT_NOTES_MAX_CHARS = 4_000;
export const PITCH_GAP_PROMPT_MAX_CHARS = 300;
export const PITCH_GAP_MAX_SEARCHES = 2;

export interface PitchGapQuery {
  slideId: string;
  blockId?: string;
  gapPrompt: string;
  targetTopicId?: string;
  maxSearches?: 1 | 2;
}

export const PitchGapQuerySchema = z.object({
  slideId: z.string().min(1).max(64),
  blockId: z.string().min(1).max(64).optional(),
  gapPrompt: z.string().trim().min(1).max(PITCH_GAP_PROMPT_MAX_CHARS),
  targetTopicId: z.string().min(1).max(80).optional(),
  maxSearches: z.union([z.literal(1), z.literal(2)]).optional(),
});

export interface PitchGapResearchResult {
  slideId: string;
  blockId?: string;
  gapPrompt: string;
  candidateText: string;
  epistemic: "source" | "synthesis";
  citations: TopicCitation[];
  caveat?: string;
  usedWebSearch: boolean;
  degradedReason?: string;
}

export const PitchGapResearchResultSchema = z.object({
  slideId: z.string().min(1).max(64),
  blockId: z.string().min(1).max(64).optional(),
  gapPrompt: z.string().min(1).max(PITCH_GAP_PROMPT_MAX_CHARS),
  candidateText: z.string().min(1).max(600),
  epistemic: z.enum(["source", "synthesis"]),
  citations: z.array(TopicCitationSchema).max(8),
  caveat: z.string().max(280).optional(),
  usedWebSearch: z.boolean(),
  degradedReason: z.string().max(120).optional(),
});

export interface PitchStreamPayload {
  stage: PitchStage;
  intent: PitchIntentConfig;
  signalDigest: string;
  contextNotes?: string;
  outline?: PitchOutline;
  slide?: PitchSlideV2;
  slideOp?: PitchSlideOp;
  targetAudience?: string;
  targetArchetype?: SlideArchetype;
  existingSlideTitles?: string[];
  startSlideIndex?: number;
  gapQuery?: PitchGapQuery;
}

export const PitchStreamPayloadSchema = z
  .object({
    stage: PitchStageSchema,
    intent: PitchIntentConfigSchema,
    signalDigest: z.string().min(1).max(PITCH_SIGNAL_DIGEST_MAX_CHARS),
    contextNotes: z.string().max(PITCH_CONTEXT_NOTES_MAX_CHARS).optional(),
    outline: PitchOutlineSchema.optional(),
    slide: PitchSlideV2Schema.optional(),
    slideOp: PitchSlideOpSchema.optional(),
    targetAudience: z.string().max(160).optional(),
    targetArchetype: SlideArchetypeSchema.optional(),
    existingSlideTitles: z.array(z.string().max(200)).max(30).optional(),
    startSlideIndex: z.number().int().min(0).max(29).optional(),
    gapQuery: PitchGapQuerySchema.optional(),
  })
  .superRefine((payload, ctx) => {
    if (payload.stage === "synthesize" && !payload.outline) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["outline"],
        message: "pitch_synthesize requires an approved outline",
      });
    }
    if (payload.stage === "slide_op") {
      if (!payload.slide) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slide"],
          message: "pitch_slide_op requires the target slide",
        });
      }
      if (!payload.slideOp) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slideOp"],
          message: "pitch_slide_op requires slideOp",
        });
      }
    }
    if (payload.stage === "research_gap") {
      if (!payload.gapQuery) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["gapQuery"],
          message: "pitch_research_gap requires gapQuery",
        });
      }
    }
  });

export interface PitchOutlineEventData {
  outline: PitchOutline;
  quotaCharged?: boolean;
}

export interface PitchSlideEventData {
  index: number;
  total: number;
  slide: PitchSlideV2;
}

export interface PitchQaEventData {
  qaBrief: PitchQaItem[];
}

export interface PitchSlidePatchEventData {
  slideId: string;
  slide: PitchSlideV2;
  qaAdditions?: PitchQaItem[];
}

export interface PitchWebContextSource {
  title: string;
  url: string;
  domain?: string;
  description?: string;
}

export interface PitchWebContextImage {
  imageUrl: string;
  sourceUrl?: string;
  title?: string;
  domain?: string;
}

export interface PitchWebContextEventData {
  sources: PitchWebContextSource[];
  images: PitchWebContextImage[];
  researchBrief?: string;
}

export type PitchStreamEvent =
  | { event: "pitch_outline"; data: PitchOutline }
  | { event: "pitch_slide"; data: PitchSlideEventData }
  | { event: "pitch_qa"; data: PitchQaEventData }
  | { event: "pitch_slide_patch"; data: PitchSlidePatchEventData }
  | { event: "pitch_gap_result"; data: PitchGapResearchResult }
  | { event: "pitch_web_context"; data: PitchWebContextEventData };

export const PitchSlideEventDataSchema = z.object({
  index: z.number().int().min(0),
  total: z.number().int().min(1),
  slide: PitchSlideV2Schema,
});

export const PitchQaEventDataSchema = z.object({
  qaBrief: z.array(PitchQaItemSchema).max(12),
});

export const PitchSlidePatchEventDataSchema = z.object({
  slideId: z.string().min(1).max(64),
  slide: PitchSlideV2Schema,
  qaAdditions: z.array(PitchQaItemSchema).max(6).optional(),
});

export function isPitchAiIntent(intent: string): intent is PitchAiIntent {
  return (
    intent === "pitch_outline" ||
    intent === "pitch_synthesize" ||
    intent === "pitch_slide_op" ||
    intent === "pitch_research_gap"
  );
}
