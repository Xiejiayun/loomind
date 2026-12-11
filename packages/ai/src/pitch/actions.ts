import {
  collectAllTopics,
  computeTopicHash,
  extractPitchSignals,
  generateId,
  getLocale,
  getMeaningfulIntentGoal,
  isChineseLocale,
  getPitchDeckJsonByteLength,
  PITCH_DECK_MAX_JSON_BYTES,
  PITCH_DECK_MAX_SLIDES,
  PitchDeckV2Schema,
  PitchOutlineSchema,
  PitchQaItemSchema,
  PitchSlideV2Schema,
  serializePitchSignalDigest,
  type Locale,
  type MindmapDocument,
  type PitchDeckV2,
  type PitchDensity,
  type PitchIntentConfig,
  type PitchOutline,
  type PitchQaItem,
  type PitchScenario,
  type PitchSlideV2,
  type PresentationThemeId,
  type SlideArchetype,
} from "@loomind/core";
import { inferPromptLanguage } from "../intent.js";
import {
  AiClientError,
  type AiSourcePassageInput,
  type AiStreamEvent,
  type AiTransport,
} from "../protocol.js";
import {
  PitchGapResearchResultSchema,
  type PitchGapResearchResult,
  type PitchSlideOp,
  type PitchWebContextEventData,
} from "./protocol.js";
import {
  buildPitchGroundingContext,
  verifyPitchDeck,
  verifyPitchQaItems,
  verifyPitchSlide,
  type VerifyPitchDeckResult,
} from "./verifier.js";

// ============================================================================
// Pitch v2 Client Orchestrator Actions (@loomind/ai)
// - defaultPitchIntentForSheet
// - generatePitchOutline (Stage 1)
// - synthesizePitchDeck (Stage 2 + Stage 3 verification + partial resume)
// - runPitchSlideOp (per-slide AI co-creation)
// ============================================================================

export type PitchStreamStatusStage = "connecting" | "thinking" | "streaming";

export interface GeneratePitchOutlineOptions {
  transport: AiTransport;
  doc: MindmapDocument;
  sheetId?: string;
  intent: PitchIntentConfig;
  contextNotes?: string;
  sourcePassages?: AiSourcePassageInput[];
  locale?: Locale;
  signal?: AbortSignal;
  onStatus?: (stage: PitchStreamStatusStage) => void;
  onOutline?: (outline: PitchOutline) => void;
  onEvent?: (event: AiStreamEvent) => void;
}

export interface SynthesizePitchDeckOptions {
  transport: AiTransport;
  doc: MindmapDocument;
  sheetId?: string;
  outline: PitchOutline;
  intent: PitchIntentConfig;
  contextNotes?: string;
  sourcePassages?: AiSourcePassageInput[];
  themeId?: PresentationThemeId;
  brandAccent?: string;
  showEpistemicBadges?: boolean;
  locale?: Locale;
  /** Optional partial slides from an interrupted run to resume from */
  existingSlides?: PitchSlideV2[];
  /** Optional explicit 0-based index to resume synthesis from (defaults to existingSlides.length) */
  startSlideIndex?: number;
  signal?: AbortSignal;
  onStatus?: (stage: PitchStreamStatusStage) => void;
  onSlide?: (slide: PitchSlideV2, index: number, total: number) => void;
  onQa?: (qaBrief: PitchQaItem[]) => void;
  onWebContext?: (ctx: PitchWebContextEventData) => void;
  onVerification?: (result: VerifyPitchDeckResult) => void;
  onEvent?: (event: AiStreamEvent) => void;
}

export interface RunPitchSlideOpOptions {
  transport: AiTransport;
  doc: MindmapDocument;
  sheetId?: string;
  deck: PitchDeckV2;
  slideId: string;
  slideOp: PitchSlideOp;
  targetAudience?: string;
  targetArchetype?: SlideArchetype;
  contextNotes?: string;
  sourcePassages?: AiSourcePassageInput[];
  locale?: Locale;
  signal?: AbortSignal;
  onStatus?: (stage: PitchStreamStatusStage) => void;
  onWebContext?: (ctx: PitchWebContextEventData) => void;
  onEvent?: (event: AiStreamEvent) => void;
}

export interface RunPitchSlideOpResult {
  slide: PitchSlideV2;
  qaAdditions?: PitchQaItem[];
}

export interface ResearchPitchGapOptions {
  transport: AiTransport;
  doc: MindmapDocument;
  sheetId?: string;
  deck: PitchDeckV2;
  slideId: string;
  blockId?: string;
  gapPrompt: string;
  targetTopicId?: string;
  maxSearches?: 1 | 2;
  locale?: Locale;
  signal?: AbortSignal;
  onStatus?: (stage: PitchStreamStatusStage) => void;
  onWebContext?: (ctx: PitchWebContextEventData) => void;
  onEvent?: (event: AiStreamEvent) => void;
}

function resolveSheet(doc: MindmapDocument, sheetId?: string) {
  return doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
}

function attachTopicHashesToSlide(
  slide: PitchSlideV2,
  topicHashMap: ReadonlyMap<string, string>,
): PitchSlideV2 {
  const sourceHashes: Record<string, string> = {};
  for (const tid of slide.sourceTopicIds) {
    const hash = topicHashMap.get(tid);
    if (hash) sourceHashes[tid] = hash;
  }
  return { ...slide, sourceHashes };
}

function buildTopicHashMap(doc: MindmapDocument, sheetId?: string): Map<string, string> {
  const sheet = resolveSheet(doc, sheetId);
  const all = collectAllTopics(sheet);
  const map = new Map<string, string>();
  for (const [id, topic] of all) {
    map.set(id, computeTopicHash(topic));
  }
  return map;
}

/**
 * Multi-pass UTF-8 byte budget trimmer so an AI-synthesized deck never silently
 * exceeds the persistence cap (`PITCH_DECK_MAX_JSON_BYTES`, 128 KiB) and gets
 * rejected by `sheet/setPitchDeck`.
 */
function enforcePitchDeckByteBudget(deck: PitchDeckV2): PitchDeckV2 {
  if (getPitchDeckJsonByteLength(deck) <= PITCH_DECK_MAX_JSON_BYTES) return deck;
  const trimmed: PitchDeckV2 = structuredClone(deck);

  // Pass 1: Trim long overflowText and non-essential speakerNotes transition/opening hooks
  for (const slide of trimmed.slides) {
    if (slide.speakerNotes.overflowText) {
      slide.speakerNotes.overflowText = slide.speakerNotes.overflowText.slice(0, 600);
    }
    if (slide.speakerNotes.talkingPoints.length > 4) {
      slide.speakerNotes.talkingPoints = slide.speakerNotes.talkingPoints.slice(0, 4);
    }
  }
  if (getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES) return trimmed;

  // Pass 2: Trim speakerNotes text aggressively & cap qaBrief
  if (trimmed.qaBrief && trimmed.qaBrief.length > 5) {
    trimmed.qaBrief = trimmed.qaBrief.slice(0, 5);
  }
  for (const slide of trimmed.slides) {
    delete slide.speakerNotes.overflowText;
    delete slide.speakerNotes.transitionToNext;
    if (slide.speakerNotes.openingHook) {
      slide.speakerNotes.openingHook = slide.speakerNotes.openingHook.slice(0, 160);
    }
    slide.speakerNotes.talkingPoints = slide.speakerNotes.talkingPoints
      .slice(0, 3)
      .map((tp) => tp.slice(0, 180));
    slide.speakerNotes.caveatsAndSources = slide.speakerNotes.caveatsAndSources
      .slice(0, 4)
      .map((c) => c.slice(0, 160));
  }
  if (getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES) return trimmed;

  // Pass 3: Drop qaBrief and speakerNotes details while preserving on-slide content
  delete trimmed.qaBrief;
  for (const slide of trimmed.slides) {
    delete slide.speakerNotes.openingHook;
    slide.speakerNotes.talkingPoints = [];
    slide.speakerNotes.caveatsAndSources = slide.speakerNotes.caveatsAndSources.slice(0, 2);
  }
  if (getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES) return trimmed;

  // Pass 4: Compact GroundedText body strings progressively
  for (const maxText of [240, 140, 80]) {
    for (const slide of trimmed.slides) {
      for (const blk of slide.blocks) {
        if (blk.kind === "cards") {
          for (const c of blk.items) c.body.text = c.body.text.slice(0, maxText);
        } else if (blk.kind === "bullets") {
          for (const b of blk.items) {
            if (b.detail) b.detail.text = b.detail.text.slice(0, maxText);
          }
        } else if (blk.kind === "table") {
          for (const r of blk.rows) {
            for (const cell of r.cells) cell.text = cell.text.slice(0, maxText);
          }
        } else if (blk.kind === "timeline") {
          for (const t of blk.items) t.detail.text = t.detail.text.slice(0, maxText);
        } else if (blk.kind === "callout") {
          blk.content.text = blk.content.text.slice(0, maxText);
        } else if (blk.kind === "quadrant") {
          for (const qItem of blk.items) qItem.rationale.text = qItem.rationale.text.slice(0, maxText);
        }
      }
      if (slide.footerTakeaway) {
        slide.footerTakeaway.text = slide.footerTakeaway.text.slice(0, maxText);
      }
    }
    if (getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES) return trimmed;
  }

  return trimmed;
}

/**
 * Smartly pre-fills a `PitchIntentConfig` from `sheet.intent` and the Stage 0
 * `PitchSignalDigest` (0ms, offline).
 */
export function defaultPitchIntentForSheet(
  doc: MindmapDocument,
  sheetId?: string,
  locale?: Locale,
): PitchIntentConfig {
  const sheet = resolveSheet(doc, sheetId);
  const digest = extractPitchSignals(doc, sheet.id);
  const resolvedLocale = locale ?? getLocale();

  // Detect document language from root title + top branch titles so English mindmaps
  // opened in a Chinese UI stay English (and vice versa) instead of forcing UI locale.
  const langSample = [
    digest.rootTitle,
    digest.rootSubtitle ?? "",
    ...digest.branches.slice(0, 6).map((b) => b.title),
  ]
    .filter(Boolean)
    .join(" ");
  const hasKana = /[\u3040-\u30FF]/.test(langSample);
  const hasHangul = /[\uAC00-\uD7AF]/.test(langSample);
  const hasCyrillic = /[\u0400-\u04FF]/.test(langSample);
  const hasCjk = /[\u3400-\u9FFF]/.test(langSample);
  let language: Locale;
  if (hasKana) {
    language = "ja";
  } else if (hasHangul) {
    language = "ko";
  } else if (hasCyrillic) {
    language = "ru";
  } else if (hasCjk) {
    language = resolvedLocale === "zh-TW" ? "zh-TW" : "zh";
  } else {
    const inferred = inferPromptLanguage(langSample);
    if (inferred === "Chinese") {
      language = resolvedLocale === "zh-TW" ? "zh-TW" : "zh";
    } else if (inferred === "English" || /[A-Za-z]{2,}/.test(digest.rootTitle)) {
      language =
        resolvedLocale === "es" ||
        resolvedLocale === "fr" ||
        resolvedLocale === "de" ||
        resolvedLocale === "pt"
          ? resolvedLocale
          : "en";
    } else {
      language = resolvedLocale;
    }
  }

  const rawScenario = digest.intent?.scenario?.toLowerCase() ?? "";
  const meaningfulGoal = getMeaningfulIntentGoal(digest.intent?.goal);
  const combinedGuideText = `${digest.rootTitle} ${digest.rootSubtitle ?? ""} ${meaningfulGoal ?? ""} ${digest.branches.slice(0, 6).map((b) => b.title).join(" ")}`;
  const isVisualGuide =
    /导览|指南|教程|科普|赏析|艺术|画作|作品|名画|画家|图谱|睡莲|麦垛|博物馆|美术馆|展览|历史|攻略|入门|路线|学习|课程|读书|笔记|旅行|游记|\b(?:guides?|tours?|galler(?:y|ies)|museums?|exhibitions?|masterpieces?|art(?:s|ists?|works?)?|paint(?:ings?|ers?)?|histor(?:y|ies)|explainers?|stud(?:y|ies)|courses?|handbooks?|travel|itinerar(?:y|ies)|cultures?)\b/i.test(
      combinedGuideText,
    ) ||
    (digest.tasks.total === 0 && digest.images.length >= 3);
  let scenario: PitchScenario = "executive_briefing";
  if (/decision|compare|trade.?off|选型|决策|对比/.test(rawScenario)) {
    scenario = "decision_review";
  } else if (/investor|fund|pitch|融资|投资/.test(rawScenario)) {
    scenario = "investor_pitch";
  } else if (/launch|product|release|发布|上线/.test(rawScenario)) {
    scenario = "product_launch";
  } else if (/project|review|retro|roadmap|复盘|进度|项目/.test(rawScenario)) {
    scenario = "project_review";
  } else if (/teach|learn|study|explain|课程|教学|知识|导览|赏析/.test(rawScenario)) {
    scenario = "teaching_explainer";
  } else if (isVisualGuide) {
    scenario = "teaching_explainer";
  } else if (
    digest.relationships.some((r) => r.semanticKind === "contradicts") ||
    digest.comparableProperties.length > 0
  ) {
    scenario = "decision_review";
  } else if (digest.tasks.total >= 3 || digest.structure === "timeline") {
    scenario = "project_review";
  }

  let density: PitchDensity = "balanced";
  if (digest.intent?.granularity === "executive") {
    density = "concise_exec";
  } else if (digest.intent?.granularity === "deep_actionable") {
    density = "detailed_readahead";
  } else if (digest.topology.signalDensity === "sparse") {
    density = "concise_exec";
  } else if (digest.topology.nodeCount >= 40) {
    density = "detailed_readahead";
  }

  const targetSlideCount = Math.max(
    4,
    Math.min(
      14,
      density === "concise_exec"
        ? Math.min(7, Math.max(5, digest.topology.branchCount + 2))
        : Math.min(12, Math.max(6, digest.topology.branchCount + 3)),
    ),
  );

  return {
    scenario,
    ...(digest.intent?.audience ? { audience: digest.intent.audience } : {}),
    ...(meaningfulGoal ? { goal: meaningfulGoal } : {}),
    density,
    groundingMode: digest.citations.length > 0 ? "with_sources" : "map_only",
    targetSlideCount,
    language,
  };
}

/**
 * Stage 1 Client Action: Streams a reviewable SCQA `PitchOutline` Storyboard
 * via the configured `AiTransport`.
 */
export async function generatePitchOutline(
  opts: GeneratePitchOutlineOptions,
): Promise<PitchOutline> {
  const {
    transport,
    doc,
    sheetId,
    intent,
    contextNotes,
    sourcePassages,
    signal,
    onStatus,
    onOutline,
    onEvent,
  } = opts;
  const sheet = resolveSheet(doc, sheetId);
  const locale = opts.locale ?? intent.language ?? getLocale();
  const digest = extractPitchSignals(doc, sheet.id);
  const signalDigest = serializePitchSignalDigest(digest, 16_000);

  let receivedOutline: PitchOutline | null = null;

  for await (const ev of transport.stream(
    {
      tier: "pro",
      intent: "pitch_outline",
      prompt: "",
      locale,
      targetTopicId: sheet.rootTopic.id,
      ...(sourcePassages?.length ? { sourcePassages: sourcePassages.slice(0, 24) } : {}),
      pitchPayload: {
        stage: "outline",
        intent,
        signalDigest,
        ...(contextNotes?.trim() ? { contextNotes: contextNotes.trim().slice(0, 4_000) } : {}),
      },
    },
    signal,
  )) {
    onEvent?.(ev);
    if (ev.event === "status") {
      onStatus?.(ev.data.stage);
    } else if (ev.event === "pitch_outline") {
      const parsed = PitchOutlineSchema.safeParse(ev.data);
      if (!parsed.success) {
        throw new AiClientError(
          "INVALID_OUTPUT",
          !isChineseLocale(locale)
            ? "Received an invalid presentation storyboard from AI."
            : "AI 返回的演示故事板结构无效。",
        );
      }
      receivedOutline = parsed.data;
      onOutline?.(parsed.data);
    }
  }

  if (!receivedOutline) {
    throw new AiClientError(
      "INVALID_OUTPUT",
      !isChineseLocale(locale)
        ? "AI stream ended without producing a presentation storyboard."
        : "AI 流已结束，但未返回演示故事板。",
    );
  }

  return receivedOutline;
}

/**
 * Stage 2 + Stage 3 Client Action: Streams per-slide synthesis for an approved
 * `PitchOutline`, supports partial-deck resume (`existingSlides` / `startSlideIndex`),
 * attaches fresh `computeTopicHash` fingerprints, runs Stage 3 `verifyPitchDeck`
 * ONCE on raw slides (no double-verification corruption), and enforces the
 * `PITCH_DECK_MAX_JSON_BYTES` UTF-8 persistence cap via `getPitchDeckJsonByteLength`
 * + `PitchDeckV2Schema`.
 */
export async function synthesizePitchDeck(
  opts: SynthesizePitchDeckOptions,
): Promise<PitchDeckV2> {
  const {
    transport,
    doc,
    sheetId,
    outline,
    intent,
    contextNotes,
    sourcePassages,
    themeId = "editorial-porcelain",
    brandAccent,
    showEpistemicBadges = true,
    existingSlides = [],
    signal,
    onStatus,
    onSlide,
    onQa,
    onWebContext,
    onVerification,
    onEvent,
  } = opts;
  const sheet = resolveSheet(doc, sheetId);
  const locale = opts.locale ?? intent.language ?? getLocale();
  const digest = extractPitchSignals(doc, sheet.id);
  const signalDigest = serializePitchSignalDigest(digest, 16_000);
  const topicHashMap = buildTopicHashMap(doc, sheet.id);
  // Precompute grounding context (rebuilt dynamically if Worker streams verified `pitch_web_context`)
  let webContext: PitchWebContextEventData | undefined;
  let groundingContext = buildPitchGroundingContext(digest, { contextNotes, sourcePassages });

  const maxAllowedSlides = Math.min(PITCH_DECK_MAX_SLIDES, Math.max(outline.slides.length, existingSlides.length));
  const clampedStart =
    opts.startSlideIndex !== undefined
      ? Math.max(0, Math.min(outline.slides.length, existingSlides.length, opts.startSlideIndex))
      : Math.max(0, Math.min(outline.slides.length, existingSlides.length));

  // Keep raw unverified slides in `rawSlidesByIndex` so final `verifyPitchDeck` runs ONCE
  // cleanly without double-verifying already-mutated slides!
  const rawSlidesByIndex = new Map<number, PitchSlideV2>();
  for (let i = 0; i < clampedStart && i < existingSlides.length; i++) {
    rawSlidesByIndex.set(i, attachTopicHashesToSlide(existingSlides[i], topicHashMap));
  }

  let qaBrief: PitchQaItem[] | undefined;

  if (clampedStart < outline.slides.length) {
    for await (const ev of transport.stream(
      {
        tier: "pro",
        intent: "pitch_synthesize",
        prompt: "",
        locale,
        targetTopicId: sheet.rootTopic.id,
        ...(sourcePassages?.length ? { sourcePassages: sourcePassages.slice(0, 24) } : {}),
        pitchPayload: {
          stage: "synthesize",
          intent,
          signalDigest,
          outline,
          ...(contextNotes?.trim() ? { contextNotes: contextNotes.trim().slice(0, 4_000) } : {}),
          ...(clampedStart > 0
            ? {
                startSlideIndex: clampedStart,
                existingSlideTitles: Array.from(rawSlidesByIndex.values()).map((s) => s.headline),
              }
            : {}),
        },
      },
      signal,
    )) {
      onEvent?.(ev);
      if (ev.event === "status") {
        onStatus?.(ev.data.stage);
      } else if (ev.event === "pitch_web_context") {
        webContext = ev.data;
        onWebContext?.(ev.data);
        groundingContext = buildPitchGroundingContext(digest, {
          contextNotes,
          sourcePassages,
          webSources: ev.data.sources,
          researchBrief: ev.data.researchBrief,
          verifiedImageUrls: ev.data.images.map((img) => img.imageUrl),
        });
      } else if (ev.event === "pitch_slide") {
        const parsed = PitchSlideV2Schema.safeParse(ev.data.slide);
        if (!parsed.success) continue;
        const rawSlide = attachTopicHashesToSlide(parsed.data, topicHashMap);

        // Bound `ev.data.index` cleanly within [0, maxAllowedSlides - 1]
        const rawIdx =
          typeof ev.data.index === "number" && Number.isInteger(ev.data.index) && ev.data.index >= 0
            ? ev.data.index
            : rawSlidesByIndex.size;
        const targetIdx =
          rawIdx < maxAllowedSlides
            ? rawIdx
            : rawSlidesByIndex.size < PITCH_DECK_MAX_SLIDES
              ? rawSlidesByIndex.size
              : -1;
        if (targetIdx < 0) continue;

        rawSlidesByIndex.set(targetIdx, rawSlide);

        // Produce a grounded live preview without storing the mutated copy into rawSlidesByIndex
        if (onSlide) {
          const preview = verifyPitchSlide(rawSlide, digest, {
            contextNotes,
            sourcePassages,
            groundingContext,
          });
          onSlide(
            preview.slide,
            targetIdx,
            Math.max(outline.slides.length, Math.min(PITCH_DECK_MAX_SLIDES, ev.data.total ?? outline.slides.length)),
          );
        }
      } else if (ev.event === "pitch_qa") {
        const validQa: PitchQaItem[] = [];
        for (const item of ev.data.qaBrief ?? []) {
          const parsed = PitchQaItemSchema.safeParse(item);
          if (parsed.success) validQa.push(parsed.data);
        }
        if (validQa.length > 0) {
          qaBrief = validQa;
          if (onQa) {
            const verifiedQaPreview = verifyPitchQaItems(validQa, digest, {
              contextNotes,
              sourcePassages,
              groundingContext,
            });
            onQa(verifiedQaPreview.qaItems);
          }
        }
      }
    }
  }

  const orderedSlides = Array.from(rawSlidesByIndex.entries())
    .sort(([a], [b]) => a - b)
    .slice(0, PITCH_DECK_MAX_SLIDES)
    .map(([, s]) => attachTopicHashesToSlide(s, topicHashMap));

  if (orderedSlides.length === 0) {
    throw new AiClientError(
      "INVALID_OUTPUT",
      !isChineseLocale(locale)
        ? "AI stream ended without generating any presentation slides."
        : "AI 流已结束，但未生成任何演示页面。",
    );
  }

  const now = new Date().toISOString();
  const rawDeck: PitchDeckV2 = {
    version: 2,
    deckId: generateId("deck"),
    title: outline.deckTitle,
    ...(outline.deckSubtitle ? { subtitle: outline.deckSubtitle } : {}),
    governingThought: outline.governingThought,
    mode: "ai_synthesized",
    intent,
    theme: {
      themeId,
      ...(brandAccent ? { brandAccent } : {}),
      showEpistemicBadges,
    },
    slides: orderedSlides,
    ...(qaBrief?.length ? { qaBrief } : {}),
    generatedAt: now,
    updatedAt: now,
  };

  // Single authoritative Stage 3 full-deck verification (uses precomputed or web-enriched groundingContext)
  const verification = verifyPitchDeck(rawDeck, digest, {
    contextNotes,
    sourcePassages,
    ...(webContext
      ? {
          webSources: webContext.sources,
          researchBrief: webContext.researchBrief,
          verifiedImageUrls: webContext.images.map((img) => img.imageUrl),
        }
      : {}),
    groundingContext,
  });

  const hashedDeck: PitchDeckV2 = {
    ...verification.deck,
    slides: verification.deck.slides.map((s) => attachTopicHashesToSlide(s, topicHashMap)),
  };

  // Enforce the UTF-8 persistence budget (`PITCH_DECK_MAX_JSON_BYTES`) + schema validation before returning
  const budgetedDeck = enforcePitchDeckByteBudget(hashedDeck);
  const schemaCheck = PitchDeckV2Schema.safeParse(budgetedDeck);
  if (!schemaCheck.success) {
    const byteLen = getPitchDeckJsonByteLength(budgetedDeck);
    throw new AiClientError(
      "INVALID_OUTPUT",
      !isChineseLocale(locale)
        ? `Generated presentation deck failed schema validation (${byteLen} bytes): ${schemaCheck.error.issues[0]?.message ?? "invalid structure"}.`
        : `生成的演示文稿未通过结构或体积校验（${byteLen} 字节）：${schemaCheck.error.issues[0]?.message ?? "结构无效"}。`,
    );
  }

  const finalVerification: VerifyPitchDeckResult = {
    ...verification,
    deck: schemaCheck.data,
  };
  onVerification?.(finalVerification);

  return schemaCheck.data;
}

/**
 * Per-Slide Co-Creation Client Action (`pitch_slide_op`).
 * Returns the verified updated `PitchSlideV2` (with refreshed `sourceHashes`)
 * plus verified optional `qaAdditions` (e.g. from `red_team_slide`).
 */
export async function runPitchSlideOp(
  opts: RunPitchSlideOpOptions,
): Promise<RunPitchSlideOpResult> {
  const {
    transport,
    doc,
    sheetId,
    deck,
    slideId,
    slideOp,
    targetAudience,
    targetArchetype,
    contextNotes,
    sourcePassages,
    signal,
    onStatus,
    onWebContext,
    onEvent,
  } = opts;
  const sheet = resolveSheet(doc, sheetId);
  const targetSlide = deck.slides.find((s) => s.slideId === slideId);
  const intent = deck.intent ?? defaultPitchIntentForSheet(doc, sheet.id, opts.locale);
  const locale = opts.locale ?? intent.language ?? getLocale();

  if (!targetSlide) {
    throw new AiClientError(
      "INVALID_REQUEST",
      !isChineseLocale(locale) ? `Slide "${slideId}" not found in deck.` : `演示文稿中未找到页面「${slideId}」。`,
    );
  }

  const digest = extractPitchSignals(doc, sheet.id);
  const signalDigest = serializePitchSignalDigest(digest, 16_000);
  const topicHashMap = buildTopicHashMap(doc, sheet.id);
  let groundingContext = buildPitchGroundingContext(digest, { contextNotes, sourcePassages });

  let patchedSlide: PitchSlideV2 | null = null;
  let qaAdditions: PitchQaItem[] | undefined;

  for await (const ev of transport.stream(
    {
      tier: "pro",
      intent: "pitch_slide_op",
      prompt: "",
      locale,
      targetTopicId: sheet.rootTopic.id,
      ...(sourcePassages?.length ? { sourcePassages: sourcePassages.slice(0, 24) } : {}),
      pitchPayload: {
        stage: "slide_op",
        intent,
        signalDigest,
        slide: targetSlide,
        slideOp,
        ...(targetAudience ? { targetAudience } : {}),
        ...(targetArchetype ? { targetArchetype } : {}),
        existingSlideTitles: deck.slides
          .filter((s) => s.slideId !== slideId)
          .map((s) => s.headline),
        ...(contextNotes?.trim() ? { contextNotes: contextNotes.trim().slice(0, 4_000) } : {}),
      },
    },
    signal,
  )) {
    onEvent?.(ev);
    if (ev.event === "status") {
      onStatus?.(ev.data.stage);
    } else if (ev.event === "pitch_web_context") {
      onWebContext?.(ev.data);
      groundingContext = buildPitchGroundingContext(digest, {
        contextNotes,
        sourcePassages,
        webSources: ev.data.sources,
        researchBrief: ev.data.researchBrief,
        verifiedImageUrls: ev.data.images.map((img) => img.imageUrl),
      });
    } else if (ev.event === "pitch_slide_patch") {
      const parsed = PitchSlideV2Schema.safeParse(ev.data.slide);
      if (!parsed.success) {
        throw new AiClientError(
          "INVALID_OUTPUT",
          !isChineseLocale(locale) ? "AI returned an invalid updated slide." : "AI 返回的更新页面结构无效。",
        );
      }
      patchedSlide = { ...parsed.data, slideId: targetSlide.slideId };
      if (Array.isArray(ev.data.qaAdditions)) {
        const validQa: PitchQaItem[] = [];
        for (const item of ev.data.qaAdditions) {
          const parsedQa = PitchQaItemSchema.safeParse(item);
          if (parsedQa.success) validQa.push(parsedQa.data);
        }
        if (validQa.length > 0) qaAdditions = validQa;
      }
    }
  }

  if (!patchedSlide) {
    throw new AiClientError(
      "INVALID_OUTPUT",
      !isChineseLocale(locale)
        ? "AI stream ended without returning an updated slide."
        : "AI 流已结束，但未返回更新后的页面。",
    );
  }

  const verified = verifyPitchSlide(
    attachTopicHashesToSlide(patchedSlide, topicHashMap),
    digest,
    { contextNotes, sourcePassages, groundingContext },
  );

  // Verify qaAdditions (sourceRefs, epistemic downgrade, numeric grounding)
  const verifiedQaAdditions = qaAdditions?.length
    ? verifyPitchQaItems(qaAdditions, digest, { contextNotes, sourcePassages, groundingContext }).qaItems
    : undefined;

  return {
    slide: attachTopicHashesToSlide(verified.slide, topicHashMap),
    ...(verifiedQaAdditions?.length ? { qaAdditions: verifiedQaAdditions } : {}),
  };
}

/**
 * Opt-In Web Gap Research Client Action (`pitch_research_gap`).
 * Runs 1-2 bounded Tavily searches via the Worker (or degrades gracefully if
 * search is unavailable/quota-reached) and returns a reviewable
 * `PitchGapResearchResult` with real URLs & citations.
 */
export async function researchPitchGap(
  opts: ResearchPitchGapOptions,
): Promise<PitchGapResearchResult> {
  const {
    transport,
    doc,
    sheetId,
    deck,
    slideId,
    blockId,
    gapPrompt,
    targetTopicId,
    maxSearches = 1,
    signal,
    onStatus,
    onEvent,
  } = opts;
  const sheet = resolveSheet(doc, sheetId);
  const targetSlide = deck.slides.find((s) => s.slideId === slideId);
  const intent = deck.intent ?? defaultPitchIntentForSheet(doc, sheet.id, opts.locale);
  const locale = opts.locale ?? intent.language ?? getLocale();
  const cleanPrompt = gapPrompt.trim().slice(0, 300);

  if (!cleanPrompt) {
    throw new AiClientError(
      "INVALID_REQUEST",
      !isChineseLocale(locale) ? "Please provide a gap prompt to research." : "请提供需要检索验证的缺口问题。",
    );
  }

  const digest = extractPitchSignals(doc, sheet.id);
  const signalDigest = serializePitchSignalDigest(digest, 12_000);
  let result: PitchGapResearchResult | null = null;

  for await (const ev of transport.stream(
    {
      tier: "pro",
      intent: "pitch_research_gap",
      prompt: cleanPrompt,
      locale,
      targetTopicId: targetTopicId ?? targetSlide?.sourceTopicIds[0] ?? sheet.rootTopic.id,
      pitchPayload: {
        stage: "research_gap",
        intent: { ...intent, groundingMode: "opt_in_web" },
        signalDigest,
        ...(targetSlide ? { slide: targetSlide } : {}),
        gapQuery: {
          slideId,
          ...(blockId ? { blockId } : {}),
          gapPrompt: cleanPrompt,
          ...(targetTopicId ? { targetTopicId } : {}),
          maxSearches,
        },
      },
    },
    signal,
  )) {
    onEvent?.(ev);
    if (ev.event === "status") {
      onStatus?.(ev.data.stage);
    } else if (ev.event === "pitch_gap_result") {
      const parsed = PitchGapResearchResultSchema.safeParse(ev.data);
      if (!parsed.success) {
        throw new AiClientError(
          "INVALID_OUTPUT",
          !isChineseLocale(locale) ? "AI returned an invalid gap research result." : "AI 返回的缺口检索结果格式无效。",
        );
      }
      result = parsed.data;
    }
  }

  if (!result) {
    throw new AiClientError(
      "INVALID_OUTPUT",
      !isChineseLocale(locale)
        ? "AI stream ended without returning a gap research result."
        : "AI 流已结束，但未返回缺口检索结果。",
    );
  }

  return result;
}
