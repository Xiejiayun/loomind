import { resolveTaskCitationsInValue } from "../../../packages/ai/src/source-task.js";
import {
  GroundedTextSchema,
  isChineseLocale,
  normalizeLocale,
  PitchOutlineSchema,
  PitchQaItemSchema,
  PitchSlideV2Schema,
  sanitizeSafeHref,
  ScqaStageSchema,
  SlideArchetypeSchema,
  SlideBlockSchema,
  type GroundedText,
  type Locale,
  type PitchIntentConfig,
  type PitchOutline,
  type PitchOutlineSlide,
  type PitchQaItem,
  type PitchSlideV2,
  type SlideArchetype,
  type SlideBlock,
  type TopicCitation,
} from "@mindmap/core";
import {
  buildPitchOutlinePrompts,
  buildPitchResearchGapPrompts,
  buildPitchSlideOpPrompts,
  buildPitchSynthesizePrompts,
  PitchGapResearchResultSchema,
  type PitchGapResearchResult,
  type PitchStreamPayload,
} from "../../../packages/ai/src/pitch/index.js";
import type { AiGenerationLifetime } from "./ai-lifecycle.js";
import { AiGenerationError, createTextBudget } from "./ai-lifecycle.js";
import type { StreamEmit, WorkerAiRequest } from "./ai-providers.js";
import type { SearchImageResult, SearchSource } from "./ai-search.js";

// ============================================================================
// Pitch v2 Worker Helpers: Linear O(N) NDJSON / Brace-Depth Slide Scanner,
// Prompt Wiring, Fallback Parsing & Deterministic Mock Generators
// ============================================================================

export interface PitchPromptResolution {
  system: string;
  user: string;
}

function resolvePitchLocale(req: WorkerAiRequest, intent: PitchIntentConfig): Locale {
  if (intent.language) return normalizeLocale(intent.language);
  if (req.locale) return normalizeLocale(req.locale);
  return "zh";
}

function isNonChinesePitchLocale(req: WorkerAiRequest, intent: PitchIntentConfig): boolean {
  return !isChineseLocale(resolvePitchLocale(req, intent));
}

export function buildPitchPromptsForWorker(
  req: WorkerAiRequest,
  searchResults?: SearchSource[],
  researchBrief?: string,
  searchImages?: SearchImageResult[],
): PitchPromptResolution {
  const payload = req.pitchPayload;
  if (!payload) {
    throw new AiGenerationError("INVALID_OUTPUT", "Missing pitchPayload for pitch request.");
  }
  const locale = resolvePitchLocale(req, payload.intent);
  const wantsWebEnrichment = payload.intent.groundingMode === "opt_in_web";
  const mappedWebSources =
    wantsWebEnrichment && searchResults?.length
      ? searchResults.map((s) => ({
          title: s.title,
          url: s.url,
          domain: s.domain,
          sourceType: s.sourceType,
          description: s.description,
        }))
      : undefined;
  const mappedSearchImages =
    searchImages?.length
      ? searchImages.map((img) => ({
          imageUrl: img.imageUrl,
          sourceUrl: img.sourceUrl,
          title: img.title,
          domain: img.domain,
        }))
      : undefined;
  const activeBrief = wantsWebEnrichment ? researchBrief : undefined;

  if (req.intent === "pitch_outline") {
    return buildPitchOutlinePrompts({
      digest: payload.signalDigest,
      intent: payload.intent,
      contextNotes: payload.contextNotes,
      sourcePassages: req.sourcePassages,
      strictSourceTask: Boolean(req.sourceTask),
      webSources: mappedWebSources,
      researchBrief: activeBrief,
      searchImages: mappedSearchImages,
      locale,
    });
  }
  if (req.intent === "pitch_synthesize" && payload.outline) {
    return buildPitchSynthesizePrompts({
      digest: payload.signalDigest,
      outline: payload.outline,
      intent: payload.intent,
      contextNotes: payload.contextNotes,
      sourcePassages: req.sourcePassages,
      strictSourceTask: Boolean(req.sourceTask),
      webSources: mappedWebSources,
      researchBrief: activeBrief,
      searchImages: mappedSearchImages,
      locale,
      startSlideIndex: payload.startSlideIndex ?? 0,
    });
  }
  if (req.intent === "pitch_slide_op" && payload.slide && payload.slideOp) {
    return buildPitchSlideOpPrompts({
      digest: payload.signalDigest,
      slide: payload.slide,
      slideOp: payload.slideOp,
      intent: payload.intent,
      targetAudience: payload.targetAudience,
      targetArchetype: payload.targetArchetype,
      existingSlideTitles: payload.existingSlideTitles,
      contextNotes: payload.contextNotes,
      sourcePassages: req.sourcePassages,
      strictSourceTask: Boolean(req.sourceTask),
      webSources: mappedWebSources,
      researchBrief: activeBrief,
      searchImages: mappedSearchImages,
      locale,
    });
  }
  if (req.intent === "pitch_research_gap" && payload.gapQuery) {
    return buildPitchResearchGapPrompts({
      digest: payload.signalDigest,
      slide: payload.slide,
      gapPrompt: payload.gapQuery.gapPrompt,
      webSources: (searchResults ?? []).map((s) => ({
        title: s.title,
        url: s.url,
        domain: s.domain,
        sourceType: s.sourceType,
        description: s.description,
      })),
      locale,
    });
  }
  throw new AiGenerationError("INVALID_OUTPUT", "Incomplete pitchPayload for requested pitch intent.");
}

/**
 * Builds an honest degraded `PitchGapResearchResult` when opt-in web search is
 * unconfigured, quota-limited, timed out, or returns zero matching sources.
 * Never fabricates numbers or URLs.
 */
export function buildDegradedPitchGapResult(
  req: WorkerAiRequest,
  degradedReason: string,
  usedWebSearch = false,
): PitchGapResearchResult {
  const payload = req.pitchPayload!;
  const gapQuery = payload.gapQuery!;
  const isEn = isNonChinesePitchLocale(req, payload.intent);
  const reasonNote =
    degradedReason === "unconfigured"
      ? isEn
        ? "Web search is not configured on this server."
        : "当前服务端未配置联网检索。"
      : degradedReason === "quota_reached"
        ? isEn
          ? "Web search quota has been reached for now."
          : "当前联网检索额度已用完。"
        : degradedReason === "timeout"
          ? isEn
            ? "Web search timed out before sources were returned."
            : "联网检索请求超时，未能返回外部来源。"
          : degradedReason === "no_results"
            ? isEn
              ? "No verified web sources directly matched this gap query."
              : "未检索到与该缺口直接匹配的权威网页来源。"
            : isEn
              ? "Web search is temporarily unavailable."
              : "联网检索服务暂时不可用。";

  return {
    slideId: gapQuery.slideId,
    ...(gapQuery.blockId ? { blockId: gapQuery.blockId } : {}),
    gapPrompt: gapQuery.gapPrompt,
    candidateText: isEn
      ? `Unable to verify "${gapQuery.gapPrompt.slice(0, 120)}" via web search right now — confirm with internal records or attach a primary source.`
      : `暂无法通过联网核验「${gapQuery.gapPrompt.slice(0, 90)}」——建议结合内部数据或补充一手资料后再替换占位符。`,
    epistemic: "synthesis",
    citations: [],
    caveat: reasonNote,
    usedWebSearch,
    degradedReason: degradedReason.slice(0, 120),
  };
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const firstNl = trimmed.indexOf("\n");
  const body = firstNl !== -1 ? trimmed.slice(firstNl + 1) : trimmed.slice(3);
  const lastFence = body.lastIndexOf("```");
  return (lastFence !== -1 ? body.slice(0, lastFence) : body).trim();
}

function parseJsonObjectLoose(raw: string): Record<string, unknown> | null {
  const clean = stripCodeFences(raw);
  if (!clean) return null;
  try {
    const parsed = JSON.parse(clean);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const first = clean.indexOf("{");
    const last = clean.lastIndexOf("}");
    if (first === -1 || last <= first) return null;
    try {
      const parsed = JSON.parse(clean.slice(first, last + 1));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
}

/**
 * Normalizes a raw slide object from an LLM into a valid `PitchSlideV2` if possible
 * (filling safe defaults for missing optional/required containers like `sourceHashes`
 * and `speakerNotes`, validating `archetype`/`scqaStage`/`footerTakeaway` and individual
 * `blocks` so one malformed block or enum value degrades gracefully instead of dropping
 * the entire slide, while rejecting slides missing a real headline).
 */
export function normalizeRawPitchSlide(
  raw: unknown,
  fallbackId: string,
  fallbackArchetype: SlideArchetype = "structured-list",
): PitchSlideV2 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const headline = typeof obj.headline === "string" ? obj.headline.trim().slice(0, 200) : "";
  if (!headline) return null;

  const rawNotes =
    obj.speakerNotes && typeof obj.speakerNotes === "object" && !Array.isArray(obj.speakerNotes)
      ? (obj.speakerNotes as Record<string, unknown>)
      : {};
  const parsedArchetype = SlideArchetypeSchema.safeParse(obj.archetype);
  const parsedScqa = ScqaStageSchema.safeParse(obj.scqaStage);
  const parsedFooter = obj.footerTakeaway ? GroundedTextSchema.safeParse(obj.footerTakeaway) : null;

  const validBlocks: SlideBlock[] = [];
  if (Array.isArray(obj.blocks)) {
    for (const rawBlock of obj.blocks) {
      if (validBlocks.length >= 4) break;
      const parsedBlock = SlideBlockSchema.safeParse(rawBlock);
      if (parsedBlock.success) validBlocks.push(parsedBlock.data);
    }
  }

  const candidate = {
    slideId: typeof obj.slideId === "string" && obj.slideId.trim() ? obj.slideId.trim().slice(0, 64) : fallbackId,
    archetype: parsedArchetype.success ? parsedArchetype.data : fallbackArchetype,
    ...(typeof obj.variant === "string" && obj.variant.trim() ? { variant: obj.variant.trim().slice(0, 48) } : {}),
    ...(parsedScqa.success ? { scqaStage: parsedScqa.data } : {}),
    ...(typeof obj.eyebrow === "string" && obj.eyebrow.trim() ? { eyebrow: obj.eyebrow.trim().slice(0, 80) } : {}),
    headline,
    headlineEpistemic:
      obj.headlineEpistemic === "source" || obj.headlineEpistemic === "synthesis" || obj.headlineEpistemic === "question"
        ? obj.headlineEpistemic
        : "synthesis",
    ...(typeof obj.subheadline === "string" && obj.subheadline.trim()
      ? { subheadline: obj.subheadline.trim().slice(0, 280) }
      : {}),
    blocks: validBlocks,
    ...(parsedFooter?.success ? { footerTakeaway: parsedFooter.data } : {}),
    speakerNotes: {
      ...(typeof rawNotes.openingHook === "string" && rawNotes.openingHook.trim()
        ? { openingHook: rawNotes.openingHook.trim().slice(0, 400) }
        : {}),
      talkingPoints: Array.isArray(rawNotes.talkingPoints)
        ? rawNotes.talkingPoints.filter((s): s is string => typeof s === "string").map((s) => s.slice(0, 400)).slice(0, 10)
        : [],
      ...(typeof rawNotes.overflowText === "string" ? { overflowText: rawNotes.overflowText.slice(0, 2400) } : {}),
      ...(typeof rawNotes.transitionToNext === "string" && rawNotes.transitionToNext.trim()
        ? { transitionToNext: rawNotes.transitionToNext.trim().slice(0, 280) }
        : {}),
      caveatsAndSources: Array.isArray(rawNotes.caveatsAndSources)
        ? rawNotes.caveatsAndSources.filter((s): s is string => typeof s === "string").map((s) => s.slice(0, 280)).slice(0, 10)
        : [],
      ...(typeof rawNotes.estimatedSeconds === "number" && Number.isFinite(rawNotes.estimatedSeconds)
        ? { estimatedSeconds: Math.max(10, Math.min(900, Math.round(rawNotes.estimatedSeconds))) }
        : {}),
    },
    sourceTopicIds: Array.isArray(obj.sourceTopicIds)
      ? obj.sourceTopicIds.filter((s): s is string => typeof s === "string" && s.length > 0).slice(0, 40)
      : [],
    sourceHashes:
      obj.sourceHashes && typeof obj.sourceHashes === "object" && !Array.isArray(obj.sourceHashes)
        ? obj.sourceHashes
        : {},
    ...(Array.isArray(obj.sourceCitations) ? { sourceCitations: obj.sourceCitations } : {}),
  };

  const parsed = PitchSlideV2Schema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Linear O(N) streaming JSON object scanner.
 * Scans incoming character chunks once (never re-scanning past emitted objects)
 * and yields each completed top-level `{...}` JSON object as soon as its closing
 * brace arrives. Handles both NDJSON (`{"type":"slide",...}\n{"type":"slide",...}`)
 * and wrapped single-object `{ "slides": [ {...}, {...} ], "qaBrief": [...] }`.
 */
export const LINEAR_SCANNER_MAX_OBJECT_CHARS = 256_000;
export const LINEAR_SCANNER_MAX_TOTAL_CHARS = 4_194_304;
const PITCH_SYNTH_FALLBACK_MAX_CHARS = 384_000;

export class LinearJsonSlideScanner {
  private inString = false;
  private escape = false;
  private depth = 0;
  private objChunks: string[] = [];
  private objChars = 0;
  private overflowedCurrentObj = false;
  private totalScanned = 0;
  private wrapperSlidesMode = false;
  private wrapperUsed = false;
  private wrapperArrayDepth = 0;
  private readonly maxObjectChars: number;
  private readonly maxTotalChars: number;

  constructor(opts?: { maxObjectChars?: number; maxTotalChars?: number }) {
    this.maxObjectChars = opts?.maxObjectChars ?? LINEAR_SCANNER_MAX_OBJECT_CHARS;
    this.maxTotalChars = opts?.maxTotalChars ?? LINEAR_SCANNER_MAX_TOTAL_CHARS;
  }

  private resetObjBuffer(seed?: string): void {
    this.overflowedCurrentObj = false;
    if (seed) {
      this.objChunks = [seed];
      this.objChars = seed.length;
    } else {
      this.objChunks = [];
      this.objChars = 0;
    }
  }

  private currentObjString(): string {
    if (this.overflowedCurrentObj) return "";
    return this.objChunks.length <= 1 ? (this.objChunks[0] ?? "") : this.objChunks.join("");
  }

  /**
   * Feeds a new text chunk in O(chunk.length) time and returns any newly completed
   * JSON strings (either top-level NDJSON objects or individual elements inside
   * a top-level `"slides": [...]` wrapper array).
   */
  push(chunk: string): Array<{ kind: "ndjson" | "wrapper_slide"; json: string }> {
    const out: Array<{ kind: "ndjson" | "wrapper_slide"; json: string }> = [];
    if (this.totalScanned >= this.maxTotalChars) return out;
    const boundedChunk =
      this.totalScanned + chunk.length > this.maxTotalChars
        ? chunk.slice(0, this.maxTotalChars - this.totalScanned)
        : chunk;
    let captureStart = this.depth > 0 ? 0 : -1;

    const flushCapture = (endExclusive: number) => {
      if (captureStart !== -1 && endExclusive > captureStart) {
        if (!this.overflowedCurrentObj) {
          const pieceLen = endExclusive - captureStart;
          if (this.objChars + pieceLen > this.maxObjectChars) {
            this.overflowedCurrentObj = true;
            this.objChunks = [];
            this.objChars = this.maxObjectChars + 1;
          } else {
            this.objChunks.push(boundedChunk.slice(captureStart, endExclusive));
            this.objChars += pieceLen;
          }
        }
      }
      captureStart = -1;
    };

    for (let i = 0; i < boundedChunk.length; i++) {
      const ch = boundedChunk[i];
      this.totalScanned += 1;

      if (this.escape) {
        this.escape = false;
        continue;
      }
      if (ch === "\\" && this.inString) {
        this.escape = true;
        continue;
      }
      if (ch === '"') {
        this.inString = !this.inString;
        continue;
      }
      if (this.inString) continue;

      // Detect wrapped `{ "slides": [ ... ] }` streaming mode at depth 1
      if (!this.wrapperSlidesMode && this.depth === 1 && ch === "[") {
        flushCapture(i + 1);
        const prefix = this.currentObjString();
        if (/"slides"\s*:\s*\[$/.test(prefix)) {
          this.wrapperSlidesMode = true;
          this.wrapperUsed = true;
          this.wrapperArrayDepth = 1;
          this.resetObjBuffer();
          captureStart = -1;
          continue;
        }
        captureStart = i + 1;
      }

      if (this.wrapperSlidesMode) {
        if (ch === "[" && this.depth === 1) {
          this.wrapperArrayDepth += 1;
        } else if (ch === "]" && this.depth === 1) {
          this.wrapperArrayDepth -= 1;
          if (this.wrapperArrayDepth === 0) {
            this.wrapperSlidesMode = false;
            // Remain at depth 1 inside outer wrapper object; tail parsed cleanly for qaBrief
            this.resetObjBuffer("{");
            captureStart = i + 1;
          }
        } else if (ch === "{") {
          if (this.depth === 1) {
            this.resetObjBuffer();
            captureStart = i;
          }
          this.depth += 1;
        } else if (ch === "}") {
          this.depth -= 1;
          if (this.depth === 1) {
            flushCapture(i + 1);
            const jsonStr = this.currentObjString();
            if (jsonStr.length > 1) {
              out.push({ kind: "wrapper_slide", json: jsonStr });
            }
            this.resetObjBuffer();
          }
        }
        continue;
      }

      if (ch === "{") {
        if (this.depth === 0) {
          this.resetObjBuffer();
          captureStart = i;
          this.wrapperUsed = false;
        }
        this.depth += 1;
      } else if (ch === "}" && this.depth > 0) {
        this.depth -= 1;
        if (this.depth === 0) {
          flushCapture(i + 1);
          const jsonStr = this.currentObjString();
          if (!this.wrapperUsed && jsonStr.length > 1) {
            out.push({ kind: "ndjson", json: jsonStr });
          } else if (this.wrapperUsed && jsonStr.includes('"qaBrief"')) {
            // Reconstruct minimal valid object for trailing wrapper fields like `,"qaBrief":[...]`
            const tail = jsonStr.replace(/^\{\s*,?\s*/, "{");
            out.push({ kind: "ndjson", json: tail });
          }
          this.resetObjBuffer();
          this.wrapperUsed = false;
        }
      }
    }

    if (this.depth > 0 && !(this.wrapperSlidesMode && this.depth === 1)) {
      flushCapture(boundedChunk.length);
    }

    return out;
  }

  get scannedChars(): number {
    return this.totalScanned;
  }
}

/**
 * Consumes an upstream token stream for `pitch_outline`, `pitch_synthesize`,
 * `pitch_slide_op`, or `pitch_research_gap`, emitting typed Pitch SSE events
 * with O(N) per-slide streaming for `pitch_synthesize`.
 */
function sanitizeSlideVerifiedImageUrls(
  slide: PitchSlideV2,
  allowedImagesByUrl: ReadonlyMap<string, SearchImageResult>,
): PitchSlideV2 {
  const nextBlocks: SlideBlock[] = [];
  for (const blk of slide.blocks) {
    if (blk.kind === "visual-media" && blk.mediaKind === "image") {
      const next = { ...blk };
      if (next.imageUrl) {
        const verified = allowedImagesByUrl.get(next.imageUrl.trim());
        if (verified) {
          next.imageUrl = verified.imageUrl;
          if (verified.sourceUrl) next.imageSourceUrl = verified.sourceUrl;
        } else {
          delete next.imageUrl;
          delete next.imageSourceUrl;
        }
      }
      if (next.resourceId || next.imageUrl) {
        nextBlocks.push(next);
      }
      continue;
    }
    if (blk.kind === "cards") {
      const items = blk.items.map((item) => {
        if (!item.imageUrl) return item;
        const verified = allowedImagesByUrl.get(item.imageUrl.trim());
        if (verified) {
          return {
            ...item,
            imageUrl: verified.imageUrl,
            ...(verified.sourceUrl ? { imageSourceUrl: verified.sourceUrl } : {}),
          };
        }
        const { imageUrl: _droppedUrl, imageSourceUrl: _droppedSrc, ...rest } = item;
        return rest;
      });
      nextBlocks.push({ ...blk, items });
      continue;
    }
    nextBlocks.push(blk);
  }
  return { ...slide, blocks: nextBlocks };
}

function scoreImageRelevance(text: string, img: SearchImageResult): number {
  const haystack = `${img.title ?? ""} ${img.sourceUrl ?? ""} ${img.imageUrl}`.toLowerCase();
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter((t) => t.length >= 2);
  let score = 0;
  for (const tok of tokens) {
    if (haystack.includes(tok)) {
      score += tok.length >= 4 ? 3 : 2;
    }
  }
  return score;
}

function attachVerifiedSearchImagesFallback(
  slide: PitchSlideV2,
  pool: SearchImageResult[],
  usedUrls: Set<string>,
): PitchSlideV2 {
  if (pool.length === 0) return slide;
  // Record URLs already chosen by the LLM on this slide
  for (const blk of slide.blocks) {
    if (blk.kind === "visual-media" && blk.imageUrl) usedUrls.add(blk.imageUrl);
    if (blk.kind === "cards") {
      for (const item of blk.items) {
        if (item.imageUrl) usedUrls.add(item.imageUrl);
      }
    }
  }

  const pickBestUnused = (queryText: string, minScore = 0): SearchImageResult | undefined => {
    const unused = pool.filter((img) => !usedUrls.has(img.imageUrl));
    if (unused.length === 0) return undefined;
    let best: SearchImageResult | undefined;
    let bestScore = -1;
    for (const img of unused) {
      const sc = scoreImageRelevance(queryText, img);
      if (sc > bestScore) {
        bestScore = sc;
        best = img;
      }
    }
    if (best && bestScore >= minScore) {
      usedUrls.add(best.imageUrl);
      return best;
    }
    return undefined;
  };

  // 1. Hero cover: attach a signature visual if it has no visual-media block yet
  if (slide.archetype === "hero-cover") {
    const hasVisual = slide.blocks.some((b) => b.kind === "visual-media" && b.mediaKind === "image");
    if (!hasVisual && slide.blocks.length < 4) {
      const picked = pickBestUnused(`${slide.headline} ${slide.subheadline ?? ""}`, 0);
      if (picked) {
        return {
          ...slide,
          variant: "editorial-split-visual",
          blocks: [
            {
              kind: "visual-media",
              id: `${slide.slideId}-hero-img`,
              mediaKind: "image",
              imageUrl: picked.imageUrl,
              ...(picked.sourceUrl ? { imageSourceUrl: picked.sourceUrl } : {}),
              imageFit: "cover",
              caption: {
                text: (picked.title || slide.headline).slice(0, 120),
                epistemic: "source",
                sourceRefs: slide.sourceTopicIds.slice(0, 1).map((topicId) => ({ topicId, field: "title" as const })),
              },
            },
            ...slide.blocks,
          ],
        };
      }
    }
    return slide;
  }

  // 2. Bento-grid visual cards: match verified images to cards lacking visuals when strong match exists
  if (slide.archetype === "bento-grid") {
    let changed = false;
    const nextBlocks = slide.blocks.map((blk) => {
      if (blk.kind !== "cards") return blk;
      const nextItems = blk.items.map((item) => {
        if (item.imageResourceId || item.imageUrl) return item;
        const picked = pickBestUnused(`${item.title} ${item.body.text}`, 2);
        if (!picked) return item;
        changed = true;
        return {
          ...item,
          imageUrl: picked.imageUrl,
          ...(picked.sourceUrl ? { imageSourceUrl: picked.sourceUrl } : {}),
          imageAlt: (picked.title || item.title).slice(0, 160),
        };
      });
      return { ...blk, items: nextItems };
    });
    return changed ? { ...slide, blocks: nextBlocks } : slide;
  }

  return slide;
}

export async function consumePitchTokenStream(
  tokens: AsyncIterable<string>,
  req: WorkerAiRequest,
  emit: StreamEmit,
  lifetime: AiGenerationLifetime,
  searchResults?: SearchSource[],
  searchImages?: SearchImageResult[],
  researchBrief?: string,
): Promise<void> {
  const payload = req.pitchPayload!;
  const isEn = isNonChinesePitchLocale(req, payload.intent);
  const checkTextBudget = createTextBudget();
  emit("status", { stage: "streaming" });

  // Build strict allowlist of verified external image URLs returned by Worker media search
  const verifiedImages = searchImages ?? [];
  const allowedImagesByUrl = new Map<string, SearchImageResult>();
  for (const img of verifiedImages) {
    if (img.imageUrl) allowedImagesByUrl.set(img.imageUrl.trim(), img);
  }
  const wantsWebContextEvent =
    (req.intent === "pitch_synthesize" || req.intent === "pitch_slide_op") &&
    ((payload.intent.groundingMode === "opt_in_web" && ((searchResults?.length ?? 0) > 0 || Boolean(researchBrief))) ||
      verifiedImages.length > 0);
  if (wantsWebContextEvent) {
    emit("pitch_web_context", {
      sources:
        payload.intent.groundingMode === "opt_in_web"
          ? (searchResults ?? []).slice(0, 8).map((s) => ({
              title: s.title,
              url: s.url,
              ...(s.domain ? { domain: s.domain } : {}),
              ...(s.description ? { description: s.description.slice(0, 320) } : {}),
            }))
          : [],
      images: verifiedImages.slice(0, 16).map((img) => ({
        imageUrl: img.imageUrl,
        ...(img.sourceUrl ? { sourceUrl: img.sourceUrl } : {}),
        ...(img.title ? { title: img.title } : {}),
        ...(img.domain ? { domain: img.domain } : {}),
      })),
      ...(payload.intent.groundingMode === "opt_in_web" && researchBrief
        ? { researchBrief: researchBrief.slice(0, 3_500) }
        : {}),
    });
  }

  if (req.intent === "pitch_synthesize") {
    const outline = payload.outline!;
    const totalSlides = outline.slides.length;
    const startIdx = Math.min(Math.max(0, payload.startSlideIndex ?? 0), totalSlides);
    const scanner = new LinearJsonSlideScanner();
    const fallbackChunks: string[] = [];
    let fallbackChars = 0;
    let emittedSlides = 0;
    let nextSequentialSlot = startIdx;
    let emittedQa = false;
    const seenIndices = new Set<number>();
    const usedImageUrls = new Set<string>();

    const tryEmitSlideObject = (rawSlide: unknown, explicitIdx?: number) => {
      let idx: number;
      if (typeof explicitIdx === "number") {
        if (!Number.isInteger(explicitIdx) || explicitIdx < 0 || explicitIdx >= totalSlides) return;
        idx = explicitIdx;
      } else {
        idx = nextSequentialSlot;
        nextSequentialSlot += 1;
        if (idx >= totalSlides) return;
      }
      if (seenIndices.has(idx)) return;
      const outlineSlide = outline.slides[idx];
      const normalized = normalizeRawPitchSlide(
        req.sourceTask ? resolveTaskCitationsInValue(rawSlide, req.sourcePassages ?? []) : rawSlide,
        outlineSlide?.slideId ?? `slide-${idx + 1}`,
        outlineSlide?.archetype ?? "structured-list",
      );
      if (!normalized) return;
      const sanitized = sanitizeSlideVerifiedImageUrls(normalized, allowedImagesByUrl);
      const enriched = attachVerifiedSearchImagesFallback(sanitized, verifiedImages, usedImageUrls);
      seenIndices.add(idx);
      emittedSlides += 1;
      emit("pitch_slide", { index: idx, total: totalSlides, slide: enriched });
    };

    const tryEmitQa = (rawQa: unknown) => {
      if (emittedQa || !Array.isArray(rawQa)) return;
      const valid: PitchQaItem[] = [];
      for (const item of rawQa.slice(0, 12)) {
        const parsed = PitchQaItemSchema.safeParse(req.sourceTask ? resolveTaskCitationsInValue(item, req.sourcePassages ?? []) : item);
        if (parsed.success) valid.push(parsed.data);
      }
      if (valid.length > 0) {
        emittedQa = true;
        emit("pitch_qa", { qaBrief: valid });
      }
    };

    for await (const delta of tokens) {
      lifetime.signal.throwIfAborted();
      if (!delta) continue;
      const textBytes = checkTextBudget(delta);
      lifetime.onText(delta, textBytes);
      if (fallbackChars < PITCH_SYNTH_FALLBACK_MAX_CHARS) {
        const remaining = PITCH_SYNTH_FALLBACK_MAX_CHARS - fallbackChars;
        const piece = delta.length > remaining ? delta.slice(0, remaining) : delta;
        fallbackChunks.push(piece);
        fallbackChars += piece.length;
      }

      const completed = scanner.push(delta);
      for (const frame of completed) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(frame.json);
        } catch {
          continue;
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
        const obj = parsed as Record<string, unknown>;

        if (frame.kind === "wrapper_slide") {
          tryEmitSlideObject(obj);
          continue;
        }

        if (obj.type === "slide" && obj.slide) {
          tryEmitSlideObject(obj.slide, typeof obj.index === "number" ? obj.index : undefined);
        } else if (obj.type === "qa" && Array.isArray(obj.qaBrief)) {
          tryEmitQa(obj.qaBrief);
        } else if (Array.isArray(obj.slides)) {
          // Single JSON object `{ slides: [...], qaBrief?: [...] }` emitted as one top-level object
          for (let i = 0; i < obj.slides.length; i++) {
            tryEmitSlideObject(obj.slides[i], startIdx + i);
          }
          if (Array.isArray(obj.qaBrief)) tryEmitQa(obj.qaBrief);
        } else if (Array.isArray(obj.qaBrief)) {
          tryEmitQa(obj.qaBrief);
        } else if (typeof obj.headline === "string" && Array.isArray(obj.blocks)) {
          tryEmitSlideObject(obj);
        }
      }
    }

    lifetime.signal.throwIfAborted();

    // Final fallback parse for wrapped `{ slides, qaBrief }`, single slide JSON, or trailing `qaBrief`
    if (emittedSlides === 0 || !emittedQa) {
      const fullObj = parseJsonObjectLoose(fallbackChunks.join(""));
      if (fullObj) {
        if (emittedSlides === 0) {
          if (Array.isArray(fullObj.slides)) {
            for (let i = 0; i < fullObj.slides.length; i++) {
              tryEmitSlideObject(fullObj.slides[i], startIdx + i);
            }
          } else if (fullObj.type === "slide" && fullObj.slide) {
            tryEmitSlideObject(
              fullObj.slide,
              typeof fullObj.index === "number" ? fullObj.index : startIdx,
            );
          } else if (typeof fullObj.headline === "string" && Array.isArray(fullObj.blocks)) {
            tryEmitSlideObject(fullObj, startIdx);
          }
        }
        if (!emittedQa && Array.isArray(fullObj.qaBrief)) {
          tryEmitQa(fullObj.qaBrief);
        }
      }
    }

    if (emittedSlides === 0) {
      throw new AiGenerationError(
        "INVALID_OUTPUT",
        isEn
          ? "Model did not return valid presentation slides."
          : "模型未返回有效的演示页面结构。",
      );
    }

    const summary = isEn
      ? `Synthesized ${emittedSlides} presentation slide(s)`
      : `已生成 ${emittedSlides} 页结构化演示文稿`;
    emit("done", { summary, appliedCount: emittedSlides });
    return;
  }

  // pitch_outline or pitch_slide_op: single JSON object
  let accumulated = "";
  for await (const delta of tokens) {
    lifetime.signal.throwIfAborted();
    if (!delta) continue;
    const textBytes = checkTextBudget(delta);
    lifetime.onText(delta, textBytes);
    accumulated += delta;
  }
  lifetime.signal.throwIfAborted();

  const parsedObj = parseJsonObjectLoose(accumulated);
  if (!parsedObj) {
    throw new AiGenerationError(
      "INVALID_OUTPUT",
      isEn ? "Model returned invalid Pitch JSON." : "模型未返回有效的演示 JSON 结构。",
    );
  }

  if (req.intent === "pitch_outline") {
    const candidate = {
      ...parsedObj,
      // Always enforce the validated client intent rather than trusting model-echoed intent fields.
      intent: payload.intent,
    };
    const parsed = PitchOutlineSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new AiGenerationError(
        "INVALID_OUTPUT",
        isEn ? "Model returned an invalid presentation storyboard." : "模型返回的演示故事板结构无效。",
      );
    }
    emit("pitch_outline", parsed.data);
    emit("done", {
      summary: isEn
        ? `Generated ${parsed.data.slides.length}-slide storyboard`
        : `已规划 ${parsed.data.slides.length} 页演示故事板`,
      appliedCount: parsed.data.slides.length,
    });
    return;
  }

  if (req.intent === "pitch_research_gap") {
    const gapQuery = payload.gapQuery!;
    const allowedSources = searchResults ?? [];
    const allowedByUrl = new Map<string, SearchSource>();
    for (const s of allowedSources) {
      const safe = sanitizeSafeHref(s.url);
      if (safe) allowedByUrl.set(safe, { ...s, url: safe });
    }

    const verifiedCitations: TopicCitation[] = [];
    const seenUrls = new Set<string>();
    if (Array.isArray(parsedObj.citations)) {
      for (const rawCit of parsedObj.citations.slice(0, 8)) {
        if (!rawCit || typeof rawCit !== "object" || Array.isArray(rawCit)) continue;
        const c = rawCit as Record<string, unknown>;
        const rawUrl = typeof c.url === "string" ? sanitizeSafeHref(c.url.trim()) : undefined;
        if (!rawUrl || !allowedByUrl.has(rawUrl) || seenUrls.has(rawUrl)) continue;
        seenUrls.add(rawUrl);
        const src = allowedByUrl.get(rawUrl)!;
        verifiedCitations.push({
          id: typeof c.id === "string" && c.id.trim() ? c.id.trim().slice(0, 64) : `web-${verifiedCitations.length + 1}`,
          sourceName: (typeof c.sourceName === "string" && c.sourceName.trim() ? c.sourceName.trim() : src.title).slice(0, 120),
          sourceKind: "search",
          url: rawUrl,
          ...(typeof c.locator === "string" && c.locator.trim()
            ? { locator: c.locator.trim().slice(0, 80) }
            : { locator: src.domain.slice(0, 80) }),
          ...(typeof c.quote === "string" && c.quote.trim()
            ? { quote: c.quote.trim().slice(0, 280) }
            : src.description
              ? { quote: src.description.slice(0, 280) }
              : {}),
        });
      }
    }

    const rawText = typeof parsedObj.candidateText === "string" ? parsedObj.candidateText.trim().slice(0, 600) : "";
    if (!rawText) {
      throw new AiGenerationError(
        "INVALID_OUTPUT",
        isEn ? "Model returned an empty gap research result." : "模型返回的证据缺口核验结果为空。",
      );
    }

    // Only allow `epistemic: "source"` when at least one verified search URL citation backs the finding.
    const epistemic: "source" | "synthesis" =
      parsedObj.epistemic === "source" && verifiedCitations.length > 0 ? "source" : "synthesis";
    const caveat =
      typeof parsedObj.caveat === "string" && parsedObj.caveat.trim()
        ? parsedObj.caveat.trim().slice(0, 280)
        : undefined;

    const candidate: PitchGapResearchResult = {
      slideId: gapQuery.slideId,
      ...(gapQuery.blockId ? { blockId: gapQuery.blockId } : {}),
      gapPrompt: gapQuery.gapPrompt,
      candidateText: rawText,
      epistemic,
      citations: verifiedCitations,
      ...(caveat ? { caveat } : {}),
      usedWebSearch: allowedSources.length > 0,
    };

    const parsedGap = PitchGapResearchResultSchema.safeParse(candidate);
    if (!parsedGap.success) {
      throw new AiGenerationError(
        "INVALID_OUTPUT",
        isEn ? "Model returned an invalid gap research payload." : "模型返回的证据缺口结果结构无效。",
      );
    }

    emit("pitch_gap_result", parsedGap.data);
    emit("done", {
      summary: isEn
        ? `Researched gap with ${parsedGap.data.citations.length} verified source(s)`
        : `已完成缺口检索并附带 ${parsedGap.data.citations.length} 条可验证来源`,
      appliedCount: 1,
    });
    return;
  }

  // pitch_slide_op
  const targetSlide = payload.slide!;
  const rawSlide = parsedObj.slide ?? parsedObj;
  const normalized = normalizeRawPitchSlide(
    req.sourceTask ? resolveTaskCitationsInValue(rawSlide, req.sourcePassages ?? []) : rawSlide,
    targetSlide.slideId,
    payload.targetArchetype ?? targetSlide.archetype,
  );
  if (!normalized) {
    throw new AiGenerationError(
      "INVALID_OUTPUT",
      isEn ? "Model returned an invalid updated slide." : "模型返回的更新页面结构无效。",
    );
  }
  const sanitizedPatchSlide = sanitizeSlideVerifiedImageUrls(normalized, allowedImagesByUrl);
  const qaAdditions: PitchQaItem[] = [];
  if (Array.isArray(parsedObj.qaAdditions)) {
    for (const item of parsedObj.qaAdditions.slice(0, 6)) {
      const parsedQa = PitchQaItemSchema.safeParse(item);
      if (parsedQa.success) qaAdditions.push(parsedQa.data);
    }
  }
  emit("pitch_slide_patch", {
    slideId: targetSlide.slideId,
    slide: { ...sanitizedPatchSlide, slideId: targetSlide.slideId },
    ...(qaAdditions.length > 0 ? { qaAdditions } : {}),
  });
  emit("done", {
    summary: isEn ? `Updated slide "${sanitizedPatchSlide.headline}"` : `已更新页面「${sanitizedPatchSlide.headline}」`,
    appliedCount: 1,
  });
}

// ============================================================================
// Deterministic Mock Generators for Local Dev & Worker Tests (`AI_ALLOW_MOCK`)
// Parses the Stage 0 serialized signal digest so mock outputs reference REAL
// topicIds and titles from the user's mindmap (zero fabricated numbers!).
// ============================================================================

interface ParsedDigestKpi {
  topicId: string;
  label: string;
  value: string;
  delta?: string;
}

interface ParsedDigestChart {
  parentId: string;
  chartType: "bar" | "col" | "line" | "doughnut";
  title: string;
  unit?: string;
  categories: string[];
  series: Array<{ name: string; values: number[] }>;
}

interface ParsedDigestQuadrant {
  parentId: string;
  title: string;
  xAxis: [string, string];
  yAxis: [string, string];
}

interface ParsedDigestQuote {
  citationId: string;
  topicId: string;
  verbatim: string;
  attribution: string;
}

interface ParsedDigestSummary {
  rootTitle: string;
  branches: Array<{ topicId: string; title: string; children: Array<{ topicId: string; title: string }> }>;
  hasBlocked: boolean;
  hasConflict: boolean;
  hasComparableTable: boolean;
  hasDatedMilestones: boolean;
  kpis: ParsedDigestKpi[];
  charts: ParsedDigestChart[];
  quadrants: ParsedDigestQuadrant[];
  quotes: ParsedDigestQuote[];
}

function parseSignalDigestForMock(digestText: string): ParsedDigestSummary {
  const lines = digestText.split(/\r?\n/);
  let rootTitle = "Presentation Briefing";
  const branches: ParsedDigestSummary["branches"] = [];
  const kpis: ParsedDigestKpi[] = [];
  const charts: ParsedDigestChart[] = [];
  const quadrants: ParsedDigestQuadrant[] = [];
  const quotes: ParsedDigestQuote[] = [];
  let section = "";
  let currentBranch: ParsedDigestSummary["branches"][number] | null = null;

  for (const line of lines) {
    if (line.startsWith("# MINDMAP SIGNAL DIGEST:")) {
      rootTitle = line.slice("# MINDMAP SIGNAL DIGEST:".length).trim().split("—")[0].trim() || rootTitle;
    } else if (line.startsWith("## ")) {
      section = line.trim();
    } else if (section.startsWith("## BRANCHES & OUTLINE")) {
      if (line.startsWith("- [")) {
        const m = line.match(/^- \[([^\]]+)\]\s+([^(\n]+)/);
        if (m) {
          currentBranch = { topicId: m[1].trim(), title: m[2].trim(), children: [] };
          branches.push(currentBranch);
        }
      } else if (line.startsWith("  - [") && currentBranch) {
        const m = line.match(/^\s+- \[([^\]]+)\]\s+([^(\n]+)/);
        if (m) {
          currentBranch.children.push({ topicId: m[1].trim(), title: m[2].trim() });
        }
      }
    } else if (section.startsWith("## KPI CANDIDATES") && line.startsWith("- [")) {
      // - [topicId] Label: Value (+delta) — sample
      const m = line.match(/^- \[([^\]]+)\]\s+([^:]+):\s+([^\s(—]+)(?:\s+\(([^)]+)\))?/);
      if (m) {
        kpis.push({
          topicId: m[1].trim(),
          label: m[2].trim(),
          value: m[3].trim(),
          ...(m[4] ? { delta: m[4].trim() } : {}),
        });
      }
    } else if (section.startsWith("## VERIFIED CHART CANDIDATES") && line.startsWith("- [")) {
      // - [parentId] col "Title" unit=% cats=[A, B] Series=[10,20]
      const m = line.match(/^- \[([^\]]+)\]\s+(bar|col|line|doughnut)\s+"([^"]+)"\s+unit=([^\s]+)\s+cats=\[([^\]]+)\]\s+(.+)$/);
      if (m) {
        const categories = m[5].split(",").map((c) => c.trim()).filter(Boolean);
        const series: Array<{ name: string; values: number[] }> = [];
        for (const seg of m[6].split(";")) {
          const sm = seg.trim().match(/^([^=]+)=\[([^\]]+)\]$/);
          if (!sm) continue;
          const values = sm[2].split(",").map((v) => Number(v.trim())).filter((n) => Number.isFinite(n));
          if (values.length === categories.length) {
            series.push({ name: sm[1].trim(), values });
          }
        }
        if (categories.length >= 2 && series.length >= 1) {
          charts.push({
            parentId: m[1].trim(),
            chartType: m[2] as ParsedDigestChart["chartType"],
            title: m[3].trim(),
            unit: m[4] === "none" ? undefined : m[4].trim(),
            categories,
            series,
          });
        }
      }
    } else if (section.startsWith("## EXPLICIT 2x2 QUADRANT CANDIDATES") && line.startsWith("- [")) {
      // - [parentId] "Title" X=[Low -> High] Y=[Low -> High] items=4
      const m = line.match(/^- \[([^\]]+)\]\s+"([^"]+)"\s+X=\[([^\]>]+?)\s*->\s*([^\]]+)\]\s+Y=\[([^\]>]+?)\s*->\s*([^\]]+)\]/);
      if (m) {
        quadrants.push({
          parentId: m[1].trim(),
          title: m[2].trim(),
          xAxis: [m[3].trim(), m[4].trim()],
          yAxis: [m[5].trim(), m[6].trim()],
        });
      }
    } else if (section.startsWith("## VERBATIM QUOTES") && line.startsWith("- [")) {
      // - [citationId] on topicId: "verbatim" — attribution
      const m = line.match(/^- \[([^\]]+)\]\s+on\s+([^:]+):\s+"([^"]+)"\s+—\s+(.+)$/);
      if (m) {
        quotes.push({
          citationId: m[1].trim(),
          topicId: m[2].trim(),
          verbatim: m[3].trim(),
          attribution: m[4].trim(),
        });
      }
    }
  }

  return {
    rootTitle,
    branches,
    hasBlocked: /BLOCKED \[|blocked=[1-9]/.test(digestText),
    hasConflict: /--contradicts/.test(digestText),
    hasComparableTable: digestText.includes("## COMPARABLE PROPERTY TABLES"),
    hasDatedMilestones: /MILESTONE \[/.test(digestText),
    kpis,
    charts,
    quadrants,
    quotes,
  };
}

function makeMockGrounded(
  text: string,
  topicIds: string[],
  epistemic: GroundedText["epistemic"] = "synthesis",
  placeholderPrompt?: string,
): GroundedText {
  return {
    text,
    epistemic,
    sourceRefs: topicIds.filter(Boolean).slice(0, 4).map((topicId) => ({ topicId, field: "title" as const })),
    ...(placeholderPrompt ? { placeholderPrompt } : {}),
  };
}

function buildMockOutline(payload: PitchStreamPayload, isEn: boolean): PitchOutline {
  const parsed = parseSignalDigestForMock(payload.signalDigest);
  const rootTitle = parsed.rootTitle;
  const branches = parsed.branches;
  const allBranchIds = branches.map((b) => b.topicId);

  const slides: PitchOutlineSlide[] = [
    {
      slideId: "slide-1",
      order: 0,
      scqaStage: "cover",
      archetype: "hero-cover",
      headline: rootTitle,
      objective: isEn
        ? "Frame the briefing scope, audience, and decision focus."
        : "锚定本次演示的核心议题、目标受众与决策重点。",
      sourceTopicIds: allBranchIds.slice(0, 4),
    },
    {
      slideId: "slide-2",
      order: 1,
      scqaStage: "answer",
      archetype: "executive-thesis",
      headline: isEn
        ? `${rootTitle}: Sequence high-leverage pillars while resolving critical trade-offs`
        : `${rootTitle}：优先落地核心支柱并前置化解关键权衡`,
      objective: isEn
        ? "Deliver the Pyramid Principle governing answer upfront."
        : "以金字塔原则开篇直出核心结论与支撑支柱。",
      sourceTopicIds: allBranchIds.slice(0, 6),
      keySignals: branches.slice(0, 3).map((b) => b.title),
    },
  ];

  // Inject eligible Phase 2 visual-proof slides when Stage 0 digest exposes verified candidates
  if (parsed.kpis.length >= 2) {
    slides.push({
      slideId: `slide-${slides.length + 1}`,
      order: slides.length,
      scqaStage: "evidence",
      archetype: "kpi-scorecard",
      headline: isEn
        ? `${rootTitle} core metrics establish a grounded baseline`
        : `${rootTitle} 核心量化指标奠定决策基线`,
      objective: isEn
        ? "Surface verified KPI figures directly from the mindmap."
        : "直接呈现导图中已核验的核心量化指标与基线。",
      sourceTopicIds: Array.from(new Set(parsed.kpis.map((k) => k.topicId))).slice(0, 6),
      keySignals: parsed.kpis.slice(0, 4).map((k) => `${k.label}: ${k.value}`),
    });
  }

  if (parsed.charts.length >= 1) {
    const ch = parsed.charts[0];
    slides.push({
      slideId: `slide-${slides.length + 1}`,
      order: slides.length,
      scqaStage: "evidence",
      archetype: "split-insight-visual",
      headline: isEn
        ? `${ch.title} highlights clear quantitative separation`
        : `${ch.title} 清晰展现各选项的量化差异`,
      objective: isEn
        ? `Compare comparable ${ch.title} values across options.`
        : `横向对比「${ch.title}」的同量纲数据表现。`,
      sourceTopicIds: [ch.parentId, ...allBranchIds.slice(0, 3)].slice(0, 6),
      keySignals: ch.categories.slice(0, 4),
    });
  }

  if (parsed.quadrants.length >= 1) {
    const q = parsed.quadrants[0];
    slides.push({
      slideId: `slide-${slides.length + 1}`,
      order: slides.length,
      scqaStage: "evidence",
      archetype: "quadrant-2x2",
      headline: isEn
        ? `${q.title}: Prioritize high-leverage options on ${q.xAxis[1]} vs ${q.yAxis[1]}`
        : `${q.title}：基于二维象限聚焦高优先级选项`,
      objective: isEn
        ? "Map explicit 2x2 positioning across competing options."
        : "基于导图二维属性定位各方案的优先级象限。",
      sourceTopicIds: [q.parentId, ...allBranchIds.slice(0, 3)].slice(0, 6),
    });
  }

  if (parsed.quotes.length >= 1) {
    const qt = parsed.quotes[0];
    slides.push({
      slideId: `slide-${slides.length + 1}`,
      order: slides.length,
      scqaStage: "evidence",
      archetype: "evidence-quote",
      headline: isEn
        ? "Primary source evidence validates the core thesis"
        : "一手原文引证直接支撑核心判断",
      objective: isEn
        ? "Anchor the argument with a verbatim cited quote."
        : "用可溯源的一手原话强化关键论点的可信度。",
      sourceTopicIds: [qt.topicId],
    });
  }

  const primaryBranches = branches.slice(0, 3);
  primaryBranches.forEach((b, idx) => {
    const archetype: SlideArchetype =
      idx === 0 && parsed.hasComparableTable
        ? "comparison-matrix"
        : idx === 1 && parsed.hasDatedMilestones
          ? "timeline-roadmap"
          : b.children.length >= 3
            ? "bento-grid"
            : "structured-list";

    slides.push({
      slideId: `slide-${slides.length + 1}`,
      order: slides.length,
      scqaStage: idx === 0 ? "situation" : "evidence",
      archetype,
      headline: isEn
        ? `${b.title} anchors ${b.children.length > 0 ? `${b.children.length} concrete execution levers` : "a core strategic pillar"}`
        : `${b.title}：拆解关键抓手与落地路径`,
      objective: isEn
        ? `Synthesize actionable takeaways and trade-offs for ${b.title}.`
        : `提炼「${b.title}」的核心判断、权衡点与落地支撑。`,
      sourceTopicIds: [b.topicId, ...b.children.map((c) => c.topicId)].slice(0, 8),
      keySignals: b.children.slice(0, 3).map((c) => c.title),
    });
  });

  slides.push({
    slideId: `slide-${slides.length + 1}`,
    order: slides.length,
    scqaStage: "action",
    archetype: "risk-action-plan",
    headline: isEn
      ? "Resolve key execution risks and align owners before committing scale"
      : "前置解除关键卡点并明确责任分工与验证指标",
    objective: isEn
      ? "Clarify owners, mitigations, and missing evidence gates."
      : "对齐核心风险应对、责任人及待补齐的量化验收指标。",
    sourceTopicIds: allBranchIds.slice(0, 6),
    missingEvidence: [
      isEn
        ? "Baseline & target success metrics to be confirmed with stakeholders"
        : "会前与干系人确认基线与目标量化指标",
    ],
  });

  return {
    deckTitle: rootTitle,
    deckSubtitle: payload.intent.audience
      ? isEn
        ? `Prepared for ${payload.intent.audience}`
        : `面向 ${payload.intent.audience}`
      : isEn
        ? "Executive Strategy Briefing"
        : "结构化决策演示",
    governingThought: isEn
      ? `Executing ${rootTitle} requires aligning on core priorities upfront and validating quantitative success gates before scaling.`
      : `推进「${rootTitle}」需先就核心优先级与关键取舍达成共识，并在扩量前补齐可验证的量化验收标准。`,
    intent: payload.intent,
    slides,
    detectedGaps: [
      isEn
        ? "Confirm quantitative baseline and target KPIs before executive review."
        : "建议会前补充当前基线与目标 KPI 数值。",
    ],
    estimatedMinutes: Math.max(4, slides.length),
  };
}

function buildMockSlideForOutline(
  outlineSlide: PitchOutlineSlide,
  parsed: ParsedDigestSummary,
  intent: PitchIntentConfig,
  isEn: boolean,
): PitchSlideV2 {
  const topicIds = outlineSlide.sourceTopicIds;
  const primaryId = topicIds[0] ?? parsed.branches[0]?.topicId ?? "root";
  const matchingBranch = parsed.branches.find((b) => topicIds.includes(b.topicId));

  if (outlineSlide.archetype === "hero-cover") {
    return {
      slideId: outlineSlide.slideId,
      archetype: "hero-cover",
      variant: "editorial-left",
      scqaStage: "cover",
      eyebrow: isEn ? "EXECUTIVE BRIEFING" : "结构化决策汇报",
      headline: outlineSlide.headline,
      headlineEpistemic: topicIds.length > 0 ? "source" : "synthesis",
      subheadline: intent.goal || outlineSlide.objective,
      blocks: [
        {
          kind: "cards",
          id: `${outlineSlide.slideId}-cards`,
          items: (parsed.branches.slice(0, 3).length > 0
            ? parsed.branches.slice(0, 3)
            : [{ topicId: primaryId, title: outlineSlide.headline, children: [] }]
          ).map((b, idx) => ({
            id: `cover-c-${idx + 1}`,
            title: b.title,
            badge: `0${idx + 1}`,
            body: makeMockGrounded(
              b.children.length > 0
                ? b.children.slice(0, 2).map((c) => c.title).join(" · ")
                : isEn
                  ? "Core strategic pillar"
                  : "核心战略维度",
              [b.topicId],
              b.children.length > 0 ? "source" : "synthesis",
            ),
          })),
        },
      ],
      speakerNotes: {
        openingHook: isEn
          ? `Today we walk through ${outlineSlide.headline} with a focus on key decisions and sequencing.`
          : `今天围绕「${outlineSlide.headline}」梳理核心判断、取舍与推进节奏。`,
        talkingPoints: [outlineSlide.objective],
        transitionToNext: isEn
          ? "Let's start with the headline conclusion."
          : "我们先看最核心的整体结论。",
        caveatsAndSources: [],
        estimatedSeconds: 30,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "executive-thesis") {
    const pillars = (parsed.branches.slice(0, 3).length > 0
      ? parsed.branches.slice(0, 3)
      : [{ topicId: primaryId, title: isEn ? "Priority 1" : "核心支柱 1", children: [] }]
    ).map((b, idx) => ({
      id: `thesis-p-${idx + 1}`,
      title: b.title,
      badge: `0${idx + 1}`,
      body: makeMockGrounded(
        b.children.length > 0
          ? b.children.slice(0, 3).map((c) => c.title).join(" · ")
          : isEn
            ? `Align qualitative scope and ownership around ${b.title}.`
            : `明确「${b.title}」的边界与推进优先级。`,
        [b.topicId],
        b.children.length > 0 ? "source" : "synthesis",
      ),
    }));

    return {
      slideId: outlineSlide.slideId,
      archetype: "executive-thesis",
      variant: "thesis-plus-pillars",
      scqaStage: "answer",
      eyebrow: isEn ? "EXECUTIVE THESIS" : "核心结论",
      headline: outlineSlide.headline,
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "callout",
          id: `${outlineSlide.slideId}-thesis`,
          tone: "thesis",
          label: isEn ? "Governing Answer" : "核心主张",
          content: makeMockGrounded(outlineSlide.objective, topicIds, "synthesis"),
        },
        {
          kind: "cards",
          id: `${outlineSlide.slideId}-pillars`,
          items: pillars,
        },
      ],
      speakerNotes: {
        openingHook: isEn
          ? "If there is one takeaway to align on today, it is this sequencing."
          : "如果今天只对齐一件事，就是这页的核心结论。",
        talkingPoints: pillars.map((p) => `${p.title}: ${p.body.text}`),
        transitionToNext: isEn
          ? "Let's unpack each pillar and its key trade-offs."
          : "接下来逐一展开关键支柱与权衡逻辑。",
        caveatsAndSources: [],
        estimatedSeconds: 60,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "risk-action-plan") {
    return {
      slideId: outlineSlide.slideId,
      archetype: "risk-action-plan",
      variant: "owner-table",
      scqaStage: "action",
      eyebrow: isEn ? "RISKS & ACTION PLAN" : "风险与行动计划",
      headline: outlineSlide.headline,
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "table",
          id: `${outlineSlide.slideId}-table`,
          tableRole: "risk",
          columns: isEn
            ? ["Workstream / Risk", "Key Trade-off", "Mitigation", "Success Gate"]
            : ["事项 / 风险", "关键权衡", "缓解与动作", "验收门槛"],
          rows: [
            {
              highlight: true,
              cells: [
                makeMockGrounded(
                  parsed.branches[0]?.title ?? (isEn ? "Execution readiness" : "落地就绪度"),
                  [primaryId],
                  "source",
                ),
                makeMockGrounded(
                  isEn ? "Speed to launch vs. architectural resilience" : "上线速度与系统稳健性的权衡",
                  [primaryId],
                  "synthesis",
                ),
                makeMockGrounded(
                  isEn ? "Sequence phased rollout with explicit rollback guardrails" : "分阶段灰度发布并前置回滚护栏",
                  [primaryId],
                  "synthesis",
                ),
                makeMockGrounded(
                  isEn ? "[Confirm baseline & target KPI]" : "[待确认基线与目标 KPI]",
                  [primaryId],
                  "placeholder",
                  isEn ? "Fill agreed quantitative success metric before launch" : "上线前补充团队对齐的量化目标指标",
                ),
              ],
            },
          ],
        },
      ],
      speakerNotes: {
        openingHook: isEn
          ? "Before we leave the room, let's lock owners and measurable exit criteria."
          : "散会前我们需要锁定核心风险的责任人与可验证的验收门槛。",
        talkingPoints: [
          isEn
            ? "Focus on resolving blockers before expanding scope."
            : "优先解除关键阻塞项，再扩大推进范围。",
        ],
        caveatsAndSources: [
          isEn
            ? "Evidence prep: attach baseline metrics prior to stakeholder sign-off."
            : "证据准备：评审签字前补充当前基线数据。",
        ],
        estimatedSeconds: 55,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "bento-grid" && matchingBranch && matchingBranch.children.length >= 2) {
    return {
      slideId: outlineSlide.slideId,
      archetype: "bento-grid",
      variant: "bento-3col",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "KEY INSIGHTS" : "核心拆解",
      headline: outlineSlide.headline,
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "cards",
          id: `${outlineSlide.slideId}-cards`,
          items: matchingBranch.children.slice(0, 6).map((c, idx) => ({
            id: `${outlineSlide.slideId}-c-${idx + 1}`,
            title: c.title,
            badge: `0${idx + 1}`,
            body: makeMockGrounded(
              isEn
                ? `Structured driver under ${matchingBranch.title}; clarify concrete trade-offs and deliverables.`
                : `「${matchingBranch.title}」下的核心抓手，需明确权衡与落地交付。`,
              [c.topicId],
              "synthesis",
            ),
          })),
        },
      ],
      speakerNotes: {
        talkingPoints: matchingBranch.children.slice(0, 4).map((c) => c.title),
        caveatsAndSources: [],
        estimatedSeconds: 50,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "timeline-roadmap") {
    const items = (matchingBranch?.children.length ? matchingBranch.children : parsed.branches).slice(0, 4);
    const effective = items.length >= 2
      ? items
      : [
          { topicId: primaryId, title: isEn ? "Phase 1: Align & Validate" : "阶段一：对齐与验证" },
          { topicId: primaryId, title: isEn ? "Phase 2: Build & Rollout" : "阶段二：落地与扩量" },
        ];
    return {
      slideId: outlineSlide.slideId,
      archetype: "timeline-roadmap",
      variant: "horizontal-stepper",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "EXECUTION ROADMAP" : "推进路线图",
      headline: outlineSlide.headline,
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "timeline",
          id: `${outlineSlide.slideId}-timeline`,
          items: effective.map((it, idx) => ({
            step: `0${idx + 1}`,
            title: it.title,
            detail: makeMockGrounded(
              isEn ? `Deliver milestone "${it.title}" with clear exit criteria.` : `推进「${it.title}」并落实阶段验收标准。`,
              [it.topicId],
              "synthesis",
            ),
          })),
        },
      ],
      speakerNotes: {
        talkingPoints: effective.map((it, idx) => `Step ${idx + 1}: ${it.title}`),
        caveatsAndSources: [],
        estimatedSeconds: 50,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "kpi-scorecard" && parsed.kpis.length >= 2) {
    return {
      slideId: outlineSlide.slideId,
      archetype: "kpi-scorecard",
      variant: "kpi-band",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "KEY METRICS" : "核心指标",
      headline: outlineSlide.headline,
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "cards",
          id: `${outlineSlide.slideId}-metrics`,
          items: parsed.kpis.slice(0, 4).map((kpi, idx) => ({
            id: `${outlineSlide.slideId}-kpi-${idx + 1}`,
            title: kpi.label,
            metric: {
              value: kpi.value,
              ...(kpi.delta ? { delta: kpi.delta } : {}),
            },
            body: makeMockGrounded(
              isEn
                ? `Verified baseline metric extracted directly from "${kpi.label}".`
                : `直接提取自「${kpi.label}」的已核验基线指标。`,
              [kpi.topicId],
              "source",
            ),
          })),
        },
      ],
      speakerNotes: {
        talkingPoints: parsed.kpis.slice(0, 4).map((k) => `${k.label}: ${k.value}`),
        caveatsAndSources: [],
        estimatedSeconds: 45,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "split-insight-visual" && parsed.charts.length >= 1) {
    const ch = parsed.charts[0];
    return {
      slideId: outlineSlide.slideId,
      archetype: "split-insight-visual",
      variant: "left-insight-right-chart",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "DATA PROOF" : "量化实证",
      headline: outlineSlide.headline,
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "bullets",
          id: `${outlineSlide.slideId}-bullets`,
          items: ch.categories.slice(0, 3).map((cat, idx) => ({
            lead: cat,
            detail: makeMockGrounded(
              `${ch.series[0].name}: ${ch.series[0].values[idx]}${ch.unit ?? ""}`,
              [ch.parentId],
              "source",
            ),
          })),
        },
        {
          kind: "visual-media",
          id: `${outlineSlide.slideId}-chart`,
          mediaKind: "chart",
          chartType: ch.chartType,
          ...(ch.unit ? { unit: ch.unit } : {}),
          categories: ch.categories,
          series: ch.series,
          caption: makeMockGrounded(ch.title, [ch.parentId], "source"),
        },
      ],
      speakerNotes: {
        talkingPoints: [`${ch.title} (${ch.categories.join(", ")})`],
        caveatsAndSources: [],
        estimatedSeconds: 55,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "quadrant-2x2" && parsed.quadrants.length >= 1) {
    const q = parsed.quadrants[0];
    const matched = parsed.branches.find((b) => b.topicId === q.parentId);
    const qItems = (matched?.children.length ? matched.children : parsed.branches).slice(0, 4);
    const positions: Array<"q1" | "q2" | "q3" | "q4"> = ["q1", "q2", "q3", "q4"];
    const effectiveItems =
      qItems.length >= 2
        ? qItems
        : [
            { topicId: q.parentId, title: isEn ? "High-priority initiative" : "高优先级方案" },
            { topicId: q.parentId, title: isEn ? "Secondary initiative" : "次优备选方案" },
          ];
    return {
      slideId: outlineSlide.slideId,
      archetype: "quadrant-2x2",
      variant: "matrix-2x2",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "STRATEGIC POSITIONING" : "二维战略象限",
      headline: outlineSlide.headline,
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quadrant",
          id: `${outlineSlide.slideId}-quad`,
          xAxis: q.xAxis,
          yAxis: q.yAxis,
          items: effectiveItems.map((it, idx) => ({
            id: `q-item-${idx + 1}`,
            label: it.title,
            quadrant: positions[idx % positions.length],
            rationale: makeMockGrounded(
              isEn ? `Positioned along ${q.xAxis[1]} & ${q.yAxis[1]}.` : `基于「${q.xAxis[1]}」与「${q.yAxis[1]}」维度定位。`,
              [it.topicId],
              "synthesis",
            ),
          })),
        },
      ],
      speakerNotes: {
        talkingPoints: effectiveItems.map((it) => it.title),
        caveatsAndSources: [],
        estimatedSeconds: 50,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "evidence-quote" && parsed.quotes.length >= 1) {
    const qt = parsed.quotes[0];
    return {
      slideId: outlineSlide.slideId,
      archetype: "evidence-quote",
      variant: "editorial-quote",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "PRIMARY EVIDENCE" : "一手引证",
      headline: outlineSlide.headline,
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quote",
          id: `${outlineSlide.slideId}-quote`,
          verbatim: qt.verbatim,
          attribution: qt.attribution,
          citationId: qt.citationId,
          implication: makeMockGrounded(
            isEn ? "Directly grounds the strategic recommendation." : "直接为一手核心结论提供原文支撑。",
            [qt.topicId],
            "synthesis",
          ),
        },
      ],
      speakerNotes: {
        talkingPoints: [`${qt.attribution}: ${qt.verbatim}`],
        caveatsAndSources: [],
        estimatedSeconds: 40,
      },
      sourceTopicIds: [qt.topicId],
      sourceHashes: {},
    };
  }

  if (outlineSlide.archetype === "comparison-matrix") {
    const rowsSource = (matchingBranch?.children.length ? matchingBranch.children : parsed.branches).slice(0, 4);
    const effectiveRows = rowsSource.length >= 2
      ? rowsSource
      : [
          { topicId: primaryId, title: isEn ? "Option A" : "方案 A" },
          { topicId: primaryId, title: isEn ? "Option B" : "方案 B" },
        ];
    return {
      slideId: outlineSlide.slideId,
      archetype: "comparison-matrix",
      variant: "structured-table",
      scqaStage: outlineSlide.scqaStage,
      eyebrow: isEn ? "COMPARISON MATRIX" : "方案横向对比",
      headline: outlineSlide.headline,
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "table",
          id: `${outlineSlide.slideId}-cmp`,
          tableRole: "comparison",
          columns: isEn ? ["Option", "Primary Advantage", "Key Trade-off"] : ["选项", "核心优势", "主要权衡"],
          rows: effectiveRows.map((r) => ({
            cells: [
              makeMockGrounded(r.title, [r.topicId], "source"),
              makeMockGrounded(isEn ? "Strong alignment with core objective" : "与核心目标高度契合", [r.topicId], "synthesis"),
              makeMockGrounded(isEn ? "Requires upfront alignment & validation" : "需前置资源对齐与可行性验证", [r.topicId], "synthesis"),
            ],
          })),
        },
      ],
      speakerNotes: {
        talkingPoints: effectiveRows.map((r) => r.title),
        caveatsAndSources: [],
        estimatedSeconds: 55,
      },
      sourceTopicIds: topicIds,
      sourceHashes: {},
    };
  }

  // Default: structured-list
  const bulletSource = matchingBranch?.children.length
    ? matchingBranch.children.slice(0, 4)
    : (outlineSlide.keySignals ?? [outlineSlide.objective]).slice(0, 4).map((t) => ({ topicId: primaryId, title: t }));

  return {
    slideId: outlineSlide.slideId,
    archetype: "structured-list",
    scqaStage: outlineSlide.scqaStage,
    eyebrow: isEn ? "STRUCTURED ANALYSIS" : "要点拆解",
    headline: outlineSlide.headline,
    headlineEpistemic: "synthesis",
    blocks: [
      {
        kind: "bullets",
        id: `${outlineSlide.slideId}-bullets`,
        items: bulletSource.map((item) => ({
          lead: item.title,
          detail: makeMockGrounded(
            isEn
              ? `Key consideration supporting "${outlineSlide.headline}".`
              : `支撑「${outlineSlide.headline}」的关键分析维度。`,
            [item.topicId],
            "synthesis",
          ),
        })),
      },
    ],
    speakerNotes: {
      talkingPoints: bulletSource.map((b) => b.title),
      caveatsAndSources: [],
      estimatedSeconds: 45,
    },
    sourceTopicIds: topicIds,
    sourceHashes: {},
  };
}

export async function runMockPitchStream(
  req: WorkerAiRequest,
  emit: StreamEmit,
  signal: AbortSignal,
): Promise<void> {
  const payload = req.pitchPayload;
  if (!payload) {
    throw new AiGenerationError("INVALID_OUTPUT", "Missing pitchPayload.");
  }
  const isEn = isNonChinesePitchLocale(req, payload.intent);
  emit("status", { stage: "streaming" });
  signal.throwIfAborted();

  if (req.intent === "pitch_outline") {
    const outline = buildMockOutline(payload, isEn);
    emit("pitch_outline", outline);
    emit("done", {
      summary: isEn
        ? `Generated ${outline.slides.length}-slide storyboard (Mock preview)`
        : `已生成 ${outline.slides.length} 页演示故事板（Mock 预览）`,
      appliedCount: outline.slides.length,
    });
    return;
  }

  if (req.intent === "pitch_synthesize") {
    const outline = payload.outline ?? buildMockOutline(payload, isEn);
    const parsed = parseSignalDigestForMock(payload.signalDigest);
    const startIdx = payload.startSlideIndex ?? 0;
    const total = outline.slides.length;
    let count = 0;

    for (let i = startIdx; i < total; i++) {
      signal.throwIfAborted();
      const slide = buildMockSlideForOutline(outline.slides[i], parsed, payload.intent, isEn);
      emit("pitch_slide", { index: i, total, slide });
      count += 1;
    }

    const qaBrief: PitchQaItem[] = [
      {
        id: "qa-1",
        persona: isEn ? "Executive Sponsor" : "决策高管",
        question: isEn
          ? `What is the single biggest trade-off in "${outline.deckTitle}"?`
          : `「${outline.deckTitle}」最核心的取舍点在哪里？`,
        suggestedAnswer: makeMockGrounded(
          outline.governingThought,
          outline.slides[1]?.sourceTopicIds ?? [],
          "synthesis",
        ),
        relatedSlideIds: [outline.slides[1]?.slideId ?? "slide-2"],
        prepGap: isEn
          ? "Confirm quantitative success threshold before final sign-off."
          : "终审前确认核心量化验收门槛。",
      },
    ];
    emit("pitch_qa", { qaBrief });
    emit("done", {
      summary: isEn
        ? `Synthesized ${count} presentation slide(s) (Mock preview)`
        : `已生成 ${count} 页演示文稿（Mock 预览）`,
      appliedCount: count,
    });
    return;
  }

  if (req.intent === "pitch_research_gap") {
    const gapQuery = payload.gapQuery!;
    const mockResult: PitchGapResearchResult = {
      slideId: gapQuery.slideId,
      ...(gapQuery.blockId ? { blockId: gapQuery.blockId } : {}),
      gapPrompt: gapQuery.gapPrompt,
      candidateText: isEn
        ? `Verified benchmark context for "${gapQuery.gapPrompt.slice(0, 100)}" (Mock preview — confirm exact internal figure before external sharing).`
        : `已针对「${gapQuery.gapPrompt.slice(0, 80)}」检索到参考佐证（Mock 预览——对外汇报前请核对内部真实口径）。`,
      epistemic: "source",
      citations: [
        {
          id: "web-mock-1",
          sourceName: isEn ? "Industry Reference Brief (Mock)" : "行业参考报告（Mock）",
          sourceKind: "search",
          url: "https://example.org/benchmark-reference",
          locator: "example.org",
          quote: isEn
            ? `Reference context matching query: ${gapQuery.gapPrompt.slice(0, 120)}`
            : `与缺口「${gapQuery.gapPrompt.slice(0, 90)}」匹配的参考摘录`,
        },
      ],
      caveat: isEn ? "Mock web-research preview; configure Pro LLM gateway for live citations." : "当前为 Mock 联网核验预览，接入 Pro 模型网关后将返回真实来源。",
      usedWebSearch: true,
    };
    emit("pitch_gap_result", mockResult);
    emit("done", {
      summary: isEn ? "Researched evidence gap (Mock preview)" : "已完成证据缺口核验（Mock 预览）",
      appliedCount: 1,
    });
    return;
  }

  // pitch_slide_op
  const slide = payload.slide!;
  const op = payload.slideOp!;
  const updated: PitchSlideV2 = structuredClone(slide);
  const qaAdditions: PitchQaItem[] = [];

  if (op === "sharpen_takeaway") {
    updated.headline = isEn
      ? `Key Takeaway: ${slide.headline}`
      : `核心判断：${slide.headline}`;
  } else if (op === "deepen_insight") {
    const parsed = parseSignalDigestForMock(payload.signalDigest);
    const matchedBranch = parsed.branches.find((b) => slide.sourceTopicIds.includes(b.topicId)) ?? parsed.branches[0];
    const insightText = isEn
      ? `Key implication: align trade-offs around ${matchedBranch?.title ?? parsed.rootTitle} before scaling execution.`
      : `深度洞察：在全面推进前需优先厘清「${matchedBranch?.title ?? parsed.rootTitle}」的核心权衡与依赖关系。`;
    updated.footerTakeaway = makeMockGrounded(insightText, slide.sourceTopicIds, "synthesis");
    updated.speakerNotes = {
      ...updated.speakerNotes,
      talkingPoints: [...updated.speakerNotes.talkingPoints, insightText].slice(0, 10),
    };
  } else if (op === "refresh_from_mindmap") {
    const parsed = parseSignalDigestForMock(payload.signalDigest);
    const validIds = new Set<string>();
    for (const b of parsed.branches) {
      validIds.add(b.topicId);
      for (const c of b.children) validIds.add(c.topicId);
    }
    const keptIds = slide.sourceTopicIds.filter((id) => validIds.size === 0 || validIds.has(id));
    const matchedBranch = parsed.branches.find((b) => keptIds.includes(b.topicId));
    updated.sourceTopicIds = keptIds.length > 0 ? keptIds : slide.sourceTopicIds;
    if (matchedBranch && !updated.subheadline) {
      updated.subheadline = isEn
        ? `Synced with latest mindmap branch: ${matchedBranch.title}`
        : `已同步最新导图分支：${matchedBranch.title}`;
    }
    updated.speakerNotes = {
      ...updated.speakerNotes,
      caveatsAndSources: [
        ...updated.speakerNotes.caveatsAndSources,
        isEn ? "Refreshed from latest Stage 0 mindmap signal digest." : "已根据最新思维导图信号摘要刷新。",
      ].slice(0, 10),
    };
  } else if (op === "switch_archetype") {
    updated.archetype =
      payload.targetArchetype ??
      (slide.archetype === "bento-grid"
        ? "structured-list"
        : slide.archetype === "structured-list"
          ? "bento-grid"
          : "structured-list");
  } else if (op === "rewrite_for_audience" && payload.targetAudience) {
    updated.subheadline = isEn
      ? `Tailored for ${payload.targetAudience}`
      : `面向 ${payload.targetAudience} 定制视角`;
  } else if (op === "red_team_slide") {
    qaAdditions.push({
      id: `qa-rt-${slide.slideId}`,
      persona: isEn ? "Skeptical Reviewer" : "质疑视角评审",
      question: isEn
        ? `What assumption on "${slide.headline}" would break this recommendation first?`
        : `「${slide.headline}」中最先可能失效的隐含假设是什么？`,
      suggestedAnswer: makeMockGrounded(
        isEn
          ? "Explicitly validate empirical baseline metrics and owner readiness before scaling."
          : "在全面推进前需先行验证基线数据与关键节点责任人就绪度。",
        slide.sourceTopicIds,
        "synthesis",
      ),
      relatedSlideIds: [slide.slideId],
      prepGap: isEn ? "Prepare fallback criteria for review." : "准备异常情况下的降级与回滚标准。",
    });
  } else if (op === "expand_speaker_script") {
    updated.speakerNotes = {
      ...updated.speakerNotes,
      openingHook:
        updated.speakerNotes.openingHook ||
        (isEn
          ? `Let's zoom in on why "${slide.headline}" matters for our decision.`
          : `让我们聚焦「${slide.headline}」，看它如何直接影响最终决策。`),
      talkingPoints: [
        ...updated.speakerNotes.talkingPoints,
        isEn
          ? "Tie this point back to the governing thesis and concrete next-step owner."
          : "将本页结论回扣核心主张，并明确下一步责任归属。",
      ].slice(0, 10),
      estimatedSeconds: Math.min(900, (updated.speakerNotes.estimatedSeconds ?? 45) + 20),
    };
  }

  emit("pitch_slide_patch", {
    slideId: slide.slideId,
    slide: updated,
    ...(qaAdditions.length > 0 ? { qaAdditions } : {}),
  });
  emit("done", {
    summary: isEn ? `Applied ${op} to slide (Mock preview)` : `已对当前页面执行 ${op}（Mock 预览）`,
    appliedCount: 1,
  });
}
