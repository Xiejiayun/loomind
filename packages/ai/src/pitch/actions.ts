import { isolateSourceTaskContext, isolateSourceTaskSlide, prepareSourcePassages, resolveTaskCitationsInValue, validateSourceTaskInput, type AiSourceTaskInput, type AiSourceTaskContinuation } from "../source-task.js";
import {
  collectPitchSlideSourceTopicIds,
  computeDeckStaleness,
  computeSlideLayout,
  extractPitchSignals,
  generateId,
  getLocale,
  getMeaningfulIntentGoal,
  getPresentationTheme,
  isChineseLocale,
  getPitchDeckJsonByteLength,
  PITCH_DECK_MAX_JSON_BYTES,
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
  serializeAiContext,
  type AiSourcePassageInput,
  type AiStreamEvent,
  type AiTransport,
} from "../protocol.js";
import {
  PitchGapResearchResultSchema,
  PitchSlideEventDataSchema,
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
  sourceTask?: AiSourceTaskInput;
  sourceTaskContinuation?: AiSourceTaskContinuation;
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
  sourceTask?: AiSourceTaskInput;
  sourceTaskContinuation?: AiSourceTaskContinuation;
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
  /** Original deck position; required when the deck contains repeated slide IDs. */
  slideIndex?: number;
  slideOp: PitchSlideOp;
  targetAudience?: string;
  targetArchetype?: SlideArchetype;
  contextNotes?: string;
  sourcePassages?: AiSourcePassageInput[];
  sourceTask?: AiSourceTaskInput;
  sourceTaskContinuation?: AiSourceTaskContinuation;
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
  sourcePassages?: AiSourcePassageInput[];
  sourceTask?: AiSourceTaskInput;
  sourceTaskContinuation?: AiSourceTaskContinuation;
  transport: AiTransport;
  doc: MindmapDocument;
  sheetId?: string;
  deck: PitchDeckV2;
  slideId: string;
  /** Original deck position; required when the deck contains repeated slide IDs. */
  slideIndex?: number;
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

/** Custom transports use the same citation boundary as the hosted Worker. */
function createSourceTaskEventResolver(transport: AiTransport, task?: AiSourceTaskInput, passages: readonly AiSourcePassageInput[] = []) {
  // JS callers can omit a required option; completed-prefix resumes must not bypass this contract.
  if (task && !transport) throw new AiClientError("SOURCE_TASK_INVALID", "Source tasks require a server transport that authorizes their scope and signs continuation receipts.");
  const searchUrls = new Set<string>();
  return (event: AiStreamEvent): AiStreamEvent => {
    if (!task) {
      if (event.event !== "pitch_slide" && event.event !== "pitch_slide_patch" && event.event !== "pitch_qa") return event;
      return resolveTaskCitationsInValue(event, passages, [], undefined, "pitch-with-map");
    }
    if (task.mode === "sources_plus_web") {
      if (event.event === "pitch_web_context" || (event.event === "step" && event.data.phase === "search")) {
        for (const source of event.data.sources ?? []) searchUrls.add(source.url);
      }
    } else if (event.event === "pitch_web_context" &&
        (event.data.sources.length || event.data.images.length || event.data.researchBrief)) {
      throw new AiClientError("SOURCE_MODE_CONFLICT", "A sources-only task cannot accept web research.");
    }
    return resolveTaskCitationsInValue(event, passages, [...searchUrls]);
  };
}

function resolveSlideIndex(deck: PitchDeckV2, slideId: string, slideIndex?: number): number {
  if (slideIndex !== undefined) {
    return Number.isInteger(slideIndex) && slideIndex >= 0 && deck.slides[slideIndex]?.slideId === slideId ? slideIndex : -1;
  }
  const matches = deck.slides.flatMap((slide, index) => slide.slideId === slideId ? [index] : []);
  return matches.length === 1 ? matches[0] : -1;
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

/**
 * Multi-pass UTF-8 byte budget trimmer so an AI-synthesized deck never silently
 * exceeds the persistence cap (`PITCH_DECK_MAX_JSON_BYTES`, 128 KiB) and gets
 * rejected by `sheet/setPitchDeck`.
 */
function enforcePitchDeckByteBudget(deck: PitchDeckV2): PitchDeckV2 {
  if (getPitchDeckJsonByteLength(deck) <= PITCH_DECK_MAX_JSON_BYTES) return deck;
  const trimmed: PitchDeckV2 = structuredClone(deck);
  const originalFooter = trimmed.slides[0]?.footerTakeaway;
  const notice = isChineseLocale(deck.intent?.language ?? getLocale())
    ? "已按 128 KiB 上限精简；部分内容未纳入，请核对原始资料。"
    : "128 KiB limit reached; some content is omitted. Review the original sources.";
  const fitsBudget = () => {
    const cover = trimmed.slides[0];
    if (cover) {
      // Reapply after every compaction pass so truncating a footer cannot hide
      // the disclosure. Existing unresolved footer evidence remains unresolved.
      cover.footerTakeaway = {
        ...originalFooter,
        // Put the disclosure first so a long authored footer cannot hide it in
        // the bounded visible footer box.
        text: [notice, originalFooter?.text.slice(0, 400)].filter(Boolean).join("\n"),
        epistemic: originalFooter?.epistemic ?? "synthesis",
        sourceRefs: originalFooter?.sourceRefs ?? [],
      };
    }
    return getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES;
  };

  // Pass 1: Trim long overflowText and non-essential speakerNotes transition/opening hooks
  for (const slide of trimmed.slides) {
    if (slide.speakerNotes.overflowText) {
      slide.speakerNotes.overflowText = slide.speakerNotes.overflowText.slice(0, 600);
    }
    if (slide.speakerNotes.talkingPoints.length > 4) {
      slide.speakerNotes.talkingPoints = slide.speakerNotes.talkingPoints.slice(0, 4);
    }
  }
  if (fitsBudget()) return trimmed;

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
  if (fitsBudget()) return trimmed;

  // Pass 3: Drop qaBrief and speakerNotes details while preserving on-slide content
  delete trimmed.qaBrief;
  for (const slide of trimmed.slides) {
    delete slide.speakerNotes.openingHook;
    slide.speakerNotes.talkingPoints = [];
    slide.speakerNotes.caveatsAndSources = slide.speakerNotes.caveatsAndSources.slice(0, 2);
  }
  if (fitsBudget()) return trimmed;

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
    if (fitsBudget()) return trimmed;
  }

  // The verifier keeps editable source counts now. Apply the existing bounded
  // delivery projection only when that source still exceeds the storage limit,
  // retaining every approved page and its warning archive. Ordinary decks never
  // enter this lossy capacity fallback, and the cover always discloses omission.
  const theme = getPresentationTheme(deck.theme.themeId, undefined, deck.theme.brandAccent);
  trimmed.slides = trimmed.slides.map(slide => computeSlideLayout(slide, theme).normalizedSlide);
  if (fitsBudget()) return trimmed;
  // Layout can add derived overflow notes back after the earlier notes passes.
  // Their source is already covered by the explicit capacity disclosure.
  for (const slide of trimmed.slides) delete slide.speakerNotes.overflowText;
  if (fitsBudget()) return trimmed;

  return trimmed;
}

/**
 * Prepares a verified AI result or explicitly stopped AI draft for persistence.
 * Over-budget drafts may lose detail with a visible capacity notice. Do not use
 * this for ordinary authored edits or accepting a proposal into an existing deck;
 * those edits must fail validation without compacting unrelated saved content.
 */
export function prepareGeneratedPitchDeck(
  deck: PitchDeckV2,
  locale: Locale = deck.intent?.language ?? getLocale(),
): PitchDeckV2 {
  // The editor stamps this same fixed-width timestamp when saving. Account for
  // it here so an otherwise exact-limit generation is not rejected by the reducer.
  const budgetedDeck = enforcePitchDeckByteBudget({ ...deck, updatedAt: new Date().toISOString() });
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
  return schemaCheck.data;
}

/**
 * Smartly pre-fills a `PitchIntentConfig` from `sheet.intent` and the Stage 0
 * `PitchSignalDigest` offline.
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
    sourceTask,
    sourceTaskContinuation,
    signal,
    onStatus,
    onOutline,
    onEvent,
  } = opts;
  const sheet = resolveSheet(doc, sheetId);
  const locale = opts.locale ?? intent.language ?? getLocale();
  if (opts.sourceTask) validateSourceTaskInput(opts.sourceTask, opts.sourcePassages);
  const sourcePassages = sourceTask ? opts.sourcePassages : prepareSourcePassages(opts.sourcePassages);
  const resolveEvent = createSourceTaskEventResolver(transport, sourceTask, sourcePassages);
  const digest = extractPitchSignals(doc, sheet.id);
  const taskContext = opts.sourceTask ? isolateSourceTaskContext(serializeAiContext(doc, sheet.id, sheet.rootTopic.id, []), sheet.rootTopic.id) : undefined;
  const signalDigest = opts.sourceTask ? `EDIT CONTEXT ONLY (not evidence): ${JSON.stringify(taskContext?.outline ?? {})}` : serializePitchSignalDigest(digest, 16_000);

  let receivedOutline: PitchOutline | null = null;

  for await (const rawEvent of transport.stream(
    {
      tier: "pro",
      intent: "pitch_outline",
      prompt: "",
      locale,
      targetTopicId: sheet.rootTopic.id,
      ...(sourcePassages?.length ? { sourcePassages } : {}),
      ...(sourceTask ? { sourceTask, context: taskContext } : {}),
      ...(sourceTaskContinuation ? { sourceTaskContinuation } : {}),
      pitchPayload: {
        stage: "outline",
        intent,
        signalDigest,
        ...(!sourceTask && contextNotes?.trim() ? { contextNotes: contextNotes.trim().slice(0, 4_000) } : {}),
      },
    },
    signal,
  )) {
    const ev = resolveEvent(rawEvent);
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
 * attaches the shared source fingerprints, runs Stage 3 `verifyPitchDeck`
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
    sourceTask,
    sourceTaskContinuation,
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
  if (!PitchOutlineSchema.safeParse(outline).success) {
    throw new AiClientError("INVALID_REQUEST", isChineseLocale(locale)
      ? "请先确认有效的演示大纲。" : "A valid approved presentation outline is required.");
  }
  const expectedTotal = outline.slides.length;
  const startIndex = opts.startSlideIndex ?? existingSlides.length;
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex > expectedTotal || startIndex > existingSlides.length) {
    throw new AiClientError("INVALID_REQUEST", isChineseLocale(locale)
      ? "无法从指定位置继续生成：已保存的页面前缀不完整。" : "Cannot resume from this index: the saved slide prefix is incomplete.");
  }
  const checkAborted = () => {
    if (signal?.aborted) throw new AiClientError("ABORTED", "Request aborted");
  };
  checkAborted();
  if (opts.sourceTask) validateSourceTaskInput(opts.sourceTask, opts.sourcePassages);
  const sourcePassages = sourceTask ? opts.sourcePassages : prepareSourcePassages(opts.sourcePassages);
  const resolveEvent = createSourceTaskEventResolver(transport, sourceTask, sourcePassages);
  const digest = extractPitchSignals(doc, sheet.id);
  const taskContext = opts.sourceTask ? isolateSourceTaskContext(serializeAiContext(doc, sheet.id, sheet.rootTopic.id, []), sheet.rootTopic.id) : undefined;
  const signalDigest = opts.sourceTask ? `EDIT CONTEXT ONLY (not evidence): ${JSON.stringify(taskContext?.outline ?? {})}` : serializePitchSignalDigest(digest, 16_000);
  const topicHashMap = new Map(Object.entries(digest.topicHashes));
  // Precompute grounding context (rebuilt dynamically if Worker streams verified `pitch_web_context`)
  let webContext: PitchWebContextEventData | undefined;
  let groundingContext = buildPitchGroundingContext(digest, {
    restrictToSelectedSources: Boolean(opts.sourceTask), contextNotes, sourcePassages,
  });

  // Keep raw unverified slides in `rawSlidesByIndex` so final `verifyPitchDeck` runs ONCE
  // cleanly without double-verifying already-mutated slides!
  const rawSlidesByIndex = new Map<number, PitchSlideV2>();
  const slideIds = new Set<string>();
  for (let i = 0; i < startIndex; i++) {
    const parsed = PitchSlideV2Schema.safeParse(sourceTask ? resolveTaskCitationsInValue(existingSlides[i], sourcePassages ?? []) : existingSlides[i]);
    if (!parsed.success || slideIds.has(parsed.data.slideId)) {
      throw new AiClientError("INVALID_REQUEST", isChineseLocale(locale)
        ? "无法继续生成：已保存页面无效或含重复标识。" : "Cannot resume: saved slides are invalid or have duplicate identifiers.");
    }
    // Resuming does not regenerate the prefix. Keep its recorded source version
    // so edits made since the interrupted run still require review.
    rawSlidesByIndex.set(i, parsed.data);
    slideIds.add(parsed.data.slideId);
  }

  let qaBrief: PitchQaItem[] | undefined;

  if (startIndex < expectedTotal) {
    for await (const rawEvent of transport.stream(
      {
        tier: "pro",
        intent: "pitch_synthesize",
        prompt: "",
        locale,
        targetTopicId: sheet.rootTopic.id,
        ...(sourcePassages?.length ? { sourcePassages } : {}),
        ...(sourceTask ? { sourceTask, context: taskContext } : {}),
        ...(sourceTaskContinuation ? { sourceTaskContinuation } : {}),
        pitchPayload: {
          stage: "synthesize",
          intent,
          signalDigest,
          outline,
          ...(!sourceTask && contextNotes?.trim() ? { contextNotes: contextNotes.trim().slice(0, 4_000) } : {}),
          ...(startIndex > 0
            ? {
                startSlideIndex: startIndex,
                existingSlideTitles: Array.from(rawSlidesByIndex.values()).map((s) => s.headline),
              }
            : {}),
        },
      },
      signal,
    )) {
      const ev = resolveEvent(rawEvent);
      checkAborted();
      onEvent?.(ev);
      if (ev.event === "status") {
        onStatus?.(ev.data.stage);
      } else if (ev.event === "pitch_web_context") {
        webContext = ev.data;
        onWebContext?.(ev.data);
        groundingContext = buildPitchGroundingContext(digest, {
          restrictToSelectedSources: Boolean(opts.sourceTask),
          contextNotes,
          sourcePassages,
          webSources: ev.data.sources,
          researchBrief: ev.data.researchBrief,
          verifiedImageUrls: ev.data.images.map((img) => img.imageUrl),
        });
      } else if (ev.event === "pitch_slide") {
        const parsed = PitchSlideEventDataSchema.safeParse(ev.data);
        if (!parsed.success) {
          throw new AiClientError("INVALID_OUTPUT", isChineseLocale(locale)
            ? "AI 返回了无效的演示页面或页码，请重试。" : "AI returned an invalid presentation slide or index. Please retry.");
        }
        const { index: targetIdx, total, slide } = parsed.data;
        if (total !== expectedTotal || targetIdx < startIndex || targetIdx >= expectedTotal ||
            rawSlidesByIndex.has(targetIdx) || slideIds.has(slide.slideId)) {
          throw new AiClientError("INVALID_OUTPUT", isChineseLocale(locale)
            ? "AI 页面与已确认大纲不一致，或包含重复页面，请重试。"
            : "AI slides do not match the approved outline or contain duplicate pages. Please retry.");
        }
        const rawSlide = attachTopicHashesToSlide(slide, topicHashMap);
        rawSlidesByIndex.set(targetIdx, rawSlide);
        slideIds.add(slide.slideId);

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
            expectedTotal,
          );
        }
      } else if (ev.event === "error") {
        throw new AiClientError(ev.data.code, ev.data.message);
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

  checkAborted();
  const missingIndices = Array.from({ length: expectedTotal }, (_, index) => index)
    .filter((index) => !rawSlidesByIndex.has(index));
  if (missingIndices.length) {
    throw new AiClientError(
      "INVALID_OUTPUT",
      !isChineseLocale(locale)
        ? `AI stream ended with an incomplete presentation: received ${rawSlidesByIndex.size} of ${expectedTotal} slides. Missing slides: ${missingIndices.map((index) => index + 1).join(", ")}.`
        : `AI 生成未完成：已收到 ${rawSlidesByIndex.size}/${expectedTotal} 页，缺少第 ${missingIndices.map((index) => index + 1).join("、")} 页。`,
    );
  }
  const orderedSlides = Array.from({ length: expectedTotal }, (_, index) => rawSlidesByIndex.get(index)!);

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
    slides: verification.deck.slides.map((s, index) => index < startIndex
      ? { ...s, sourceTopicIds: [...existingSlides[index].sourceTopicIds], sourceHashes: { ...existingSlides[index].sourceHashes } }
      : attachTopicHashesToSlide(s, topicHashMap)),
  };
  if (startIndex > 0) {
    const originalPrefix = { ...rawDeck, slides: orderedSlides.slice(0, startIndex) };
    const verifiedPrefix = { ...hashedDeck, slides: hashedDeck.slides.slice(0, startIndex) };
    const originalStatus = computeDeckStaleness(originalPrefix, sheet);
    const verifiedStatus = computeDeckStaleness(verifiedPrefix, sheet);
    for (let index = 0; index < startIndex; index++) {
      const original = orderedSlides[index];
      const verified = hashedDeck.slides[index];
      const before = originalStatus[original.slideId];
      const after = verifiedStatus[verified.slideId];
      // Verification can prune an invalid body ref or move it into plain notes.
      // Keep a bounded dependency anchor when that would conceal old provenance.
      const missingId = before === "deleted" && after !== "deleted"
        ? [...collectPitchSlideSourceTopicIds(original), ...Object.keys(original.sourceHashes)]
          .find((id) => !topicHashMap.has(id))
        : undefined;
      if (missingId) {
        verified.sourceTopicIds = [...verified.sourceTopicIds.filter((id) => id !== missingId).slice(0, 39), missingId];
      } else if (before === "updated" && after === "fresh") {
        verified.sourceTopicIds = [...verified.sourceTopicIds.filter((id) => id !== sheet.rootTopic.id).slice(0, 39), sheet.rootTopic.id];
        verified.sourceHashes = Object.fromEntries(Object.entries(verified.sourceHashes).slice(0, 39));
        verified.sourceHashes[sheet.rootTopic.id] = "";
      }
    }
  }

  // Enforce the UTF-8 persistence budget (`PITCH_DECK_MAX_JSON_BYTES`) + schema validation before returning
  const preparedDeck = prepareGeneratedPitchDeck(hashedDeck, locale);

  const finalVerification: VerifyPitchDeckResult = {
    ...verification,
    deck: preparedDeck,
  };
  onVerification?.(finalVerification);

  return preparedDeck;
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
    sourceTask,
    sourceTaskContinuation,
    signal,
    onStatus,
    onWebContext,
    onEvent,
  } = opts;
  const sheet = resolveSheet(doc, sheetId);
  const targetIndex = resolveSlideIndex(deck, slideId, opts.slideIndex);
  const targetSlide = deck.slides[targetIndex];
  const intent = deck.intent ?? defaultPitchIntentForSheet(doc, sheet.id, opts.locale);
  const locale = opts.locale ?? intent.language ?? getLocale();

  if (!targetSlide) {
    throw new AiClientError(
      "INVALID_REQUEST",
      !isChineseLocale(locale) ? `Slide "${slideId}" not found in deck.` : `演示文稿中未找到页面「${slideId}」。`,
    );
  }

  if (opts.sourceTask) validateSourceTaskInput(opts.sourceTask, opts.sourcePassages);
  const sourcePassages = sourceTask ? opts.sourcePassages : prepareSourcePassages(opts.sourcePassages);
  const resolveEvent = createSourceTaskEventResolver(transport, sourceTask, sourcePassages);
  const digest = extractPitchSignals(doc, sheet.id);
  const taskContext = opts.sourceTask ? isolateSourceTaskContext(serializeAiContext(doc, sheet.id, sheet.rootTopic.id, []), sheet.rootTopic.id) : undefined;
  const signalDigest = opts.sourceTask ? `EDIT CONTEXT ONLY (not evidence): ${JSON.stringify(taskContext?.outline ?? {})}` : serializePitchSignalDigest(digest, 16_000);
  const topicHashMap = new Map(Object.entries(digest.topicHashes));
  let groundingContext = buildPitchGroundingContext(digest, {
    restrictToSelectedSources: Boolean(opts.sourceTask), contextNotes, sourcePassages,
  });

  let patchedSlide: PitchSlideV2 | null = null;
  let qaAdditions: PitchQaItem[] | undefined;

  for await (const rawEvent of transport.stream(
    {
      tier: "pro",
      intent: "pitch_slide_op",
      prompt: "",
      locale,
      targetTopicId: sheet.rootTopic.id,
      ...(sourcePassages?.length ? { sourcePassages } : {}),
      ...(sourceTask ? { sourceTask, context: taskContext } : {}),
      ...(sourceTaskContinuation ? { sourceTaskContinuation } : {}),
      pitchPayload: {
        stage: "slide_op",
        intent,
        signalDigest,
        slide: sourceTask ? isolateSourceTaskSlide(targetSlide, sourcePassages ?? []) : targetSlide,
        slideOp,
        ...(targetAudience ? { targetAudience } : {}),
        ...(targetArchetype ? { targetArchetype } : {}),
        existingSlideTitles: deck.slides
          .filter((_, index) => index !== targetIndex)
          .map((s) => s.headline),
        ...(!sourceTask && contextNotes?.trim() ? { contextNotes: contextNotes.trim().slice(0, 4_000) } : {}),
      },
    },
    signal,
  )) {
    const ev = resolveEvent(rawEvent);
    onEvent?.(ev);
    if (ev.event === "status") {
      onStatus?.(ev.data.stage);
    } else if (ev.event === "pitch_web_context") {
      onWebContext?.(ev.data);
      groundingContext = buildPitchGroundingContext(digest, {
        restrictToSelectedSources: Boolean(opts.sourceTask),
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
  if (opts.sourceTask?.mode === "sources_only") {
    throw new AiClientError("SOURCE_MODE_CONFLICT", "Switch to sources plus web before requesting web research.");
  }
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
  const targetIndex = resolveSlideIndex(deck, slideId, opts.slideIndex);
  const targetSlide = deck.slides[targetIndex];
  const intent = deck.intent ?? defaultPitchIntentForSheet(doc, sheet.id, opts.locale);
  const locale = opts.locale ?? intent.language ?? getLocale();
  const cleanPrompt = gapPrompt.trim().slice(0, 300);

  if (!targetSlide) {
    throw new AiClientError("INVALID_REQUEST", !isChineseLocale(locale)
      ? "The selected slide is missing or ambiguous. Select its original deck position."
      : "所选页面不存在或无法唯一定位，请指定它在演示文稿中的原始位置。");
  }

  if (!cleanPrompt) {
    throw new AiClientError(
      "INVALID_REQUEST",
      !isChineseLocale(locale) ? "Please provide a gap prompt to research." : "请提供需要检索验证的缺口问题。",
    );
  }

  if (opts.sourceTask) validateSourceTaskInput(opts.sourceTask, opts.sourcePassages);
  const resolveEvent = createSourceTaskEventResolver(transport, opts.sourceTask, opts.sourcePassages);
  const digest = extractPitchSignals(doc, sheet.id);
  const taskContext = opts.sourceTask ? isolateSourceTaskContext(serializeAiContext(doc, sheet.id, sheet.rootTopic.id, []), sheet.rootTopic.id) : undefined;
  const signalDigest = opts.sourceTask ? `EDIT CONTEXT ONLY (not evidence): ${JSON.stringify(taskContext?.outline ?? {})}` : serializePitchSignalDigest(digest, 12_000);
  let result: PitchGapResearchResult | null = null;

  for await (const rawEvent of transport.stream(
    {
      tier: "pro",
      intent: "pitch_research_gap",
      ...(opts.sourceTask ? { sourceTask: opts.sourceTask, sourcePassages: opts.sourcePassages, sourceTaskContinuation: opts.sourceTaskContinuation, context: taskContext } : {}),
      prompt: cleanPrompt,
      locale,
      targetTopicId: targetTopicId ?? targetSlide?.sourceTopicIds[0] ?? sheet.rootTopic.id,
      pitchPayload: {
        stage: "research_gap",
        intent: { ...intent, groundingMode: "opt_in_web" },
        signalDigest,
        ...(targetSlide ? { slide: opts.sourceTask ? isolateSourceTaskSlide(targetSlide, opts.sourcePassages ?? []) : targetSlide } : {}),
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
    const ev = resolveEvent(rawEvent);
    if (ev.event === "pitch_gap_result") {
      const parsed = PitchGapResearchResultSchema.safeParse(ev.data);
      if (!parsed.success) {
        throw new AiClientError(
          "INVALID_OUTPUT",
          !isChineseLocale(locale) ? "AI returned an invalid gap research result." : "AI 返回的缺口检索结果格式无效。",
        );
      }
      const citations = opts.sourceTask ? parsed.data.citations : parsed.data.citations.flatMap(({ id, sourceName, sourceKind, url }) =>
        (sourceKind === "search" || sourceKind === "web") && url ? [{ id, sourceName, sourceKind, url }] : []);
      result = { ...parsed.data, citations, epistemic: citations.length ? parsed.data.epistemic : "synthesis" };
      onEvent?.({ ...ev, data: result });
    } else {
      onEvent?.(ev);
      if (ev.event === "status") onStatus?.(ev.data.stage);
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
