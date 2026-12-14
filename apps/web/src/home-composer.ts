import {
  isChineseLocale,
  parseYouTubeUrl,
  type Locale,
  type MindmapStructure,
  type ParsedYouTubeUrl,
} from "@mindmap/core";
import type { AiSourcePassageInput, InitialAiPayload, UserIntentHints } from "@mindmap/editor";
import {
  classifyInputKind,
  extractSourcePassages,
  inferQuickIntentHints,
  type IntentGoalArchetype,
  type IntentGranularity,
  type IntentInputKind,
  type QuickIntentInference,
} from "../../../packages/ai/src/intent.js";
import { prepareSourcePassages } from "../../../packages/ai/src/source-task.js";
import { aiSeedTitle, outlineNodeCount, parseOutline, type OutlineNode } from "./outline.js";

export const MAX_COMPOSER_CHARS = 24_000;
export const MAX_DIRECT_PROMPT_CHARS = 2_000;

export type OutlineSubmissionMode = "outline" | "ai_refine";

export interface HomeIntentChipSelection {
  goalArchetype: IntentGoalArchetype | "auto";
  structure: MindmapStructure | "auto";
  granularity: IntentGranularity | "auto";
}

export const DEFAULT_HOME_INTENT_CHIPS: HomeIntentChipSelection = {
  goalArchetype: "auto",
  structure: "auto",
  granularity: "auto",
};

export interface HomeComposerAnalysis {
  trimmed: string;
  charCount: number;
  isBlank: boolean;
  exceedsLimit: boolean;
  inputKind: IntentInputKind;
  shouldOfferOutlineImport: boolean;
  parsedOutline: OutlineNode | null;
  outlineNodes: number;
  outlineBranches: number;
  isLongGroundingSource: boolean;
  estimatedPassages: number;
  sourcePassages: AiSourcePassageInput[];
  nonblankChars: number;
  evidenceChars: number;
  detectedUrl: string | null;
  detectedYouTube: ParsedYouTubeUrl | null;
  quickHints: QuickIntentInference | null;
  showPredictionBadge: boolean;
}

const URL_EXTRACT_RE = /https?:\/\/[^\s"'<>)\]}]+/i;

export function buildUserIntentHints(chips: HomeIntentChipSelection): UserIntentHints | undefined {
  const hints: UserIntentHints = {};
  if (chips.goalArchetype !== "auto") hints.goalArchetype = chips.goalArchetype;
  if (chips.structure !== "auto") hints.structure = chips.structure;
  if (chips.granularity !== "auto") hints.granularity = chips.granularity;
  return Object.keys(hints).length > 0 ? hints : undefined;
}

export function analyzeHomeInput(
  rawText: string,
  chips: HomeIntentChipSelection,
  locale: Locale,
): HomeComposerAnalysis {
  const trimmed = rawText.trim();
  const charCount = trimmed.length;
  const isBlank = charCount === 0;
  const exceedsLimit = charCount > MAX_COMPOSER_CHARS;

  if (isBlank) {
    return {
      trimmed,
      charCount: 0,
      isBlank: true,
      exceedsLimit: false,
      inputKind: "topic_seed",
      shouldOfferOutlineImport: false,
      parsedOutline: null,
      outlineNodes: 0,
      outlineBranches: 0,
      isLongGroundingSource: false,
      estimatedPassages: 0,
      sourcePassages: [],
      nonblankChars: 0,
      evidenceChars: 0,
      detectedUrl: null,
      detectedYouTube: null,
      quickHints: null,
      showPredictionBadge: false,
    };
  }

  const classification = classifyInputKind(trimmed, false, { sourceChars: charCount });
  let parsedOutline: OutlineNode | null = null;
  let outlineNodes = 0;
  let outlineBranches = 0;

  if (classification.inputKind === "structured_outline" && classification.shouldOfferOutlineImport) {
    try {
      const candidate = parseOutline(trimmed);
      if (candidate.children.length > 0) {
        parsedOutline = candidate;
        outlineNodes = outlineNodeCount(candidate);
        outlineBranches = candidate.children.length;
      }
    } catch {
      parsedOutline = null;
    }
  }

  const isLongGroundingSource =
    classification.inputKind === "source_doc" ||
    classification.inputKind === "raw_notes" ||
    charCount > MAX_DIRECT_PROMPT_CHARS;

  const sourcePassages = isLongGroundingSource
    ? prepareSourcePassages(extractSourcePassages(trimmed, {
        sourceName: isChineseLocale(locale) ? "首页粘贴资料" : "Pasted Notes",
        sourceKind: "text",
      }))
    : [];
  const countChars = (text: string) => Array.from(text.replace(/\s/g, "")).length;

  const urlMatch = URL_EXTRACT_RE.exec(trimmed);
  const detectedUrl = classification.inputKind === "url_reference" && urlMatch ? urlMatch[0] : null;
  const detectedYouTube = urlMatch ? parseYouTubeUrl(urlMatch[0]) : null;

  const explicitHints = buildUserIntentHints(chips);
  const quickHints = inferQuickIntentHints(trimmed, {
    hasSourcePassages: isLongGroundingSource,
    sourceChars: charCount,
    hints: explicitHints,
    locale,
  });

  return {
    trimmed,
    charCount,
    isBlank: false,
    exceedsLimit,
    inputKind: classification.inputKind,
    shouldOfferOutlineImport: Boolean(parsedOutline),
    parsedOutline,
    outlineNodes,
    outlineBranches,
    isLongGroundingSource,
    estimatedPassages: sourcePassages.length,
    sourcePassages,
    nonblankChars: countChars(trimmed),
    evidenceChars: sourcePassages.reduce((total, passage) => total + countChars(passage.quote), 0),
    detectedUrl,
    detectedYouTube,
    quickHints,
    showPredictionBadge: charCount > 8 && !parsedOutline,
  };
}

function buildCompactGroundedPrompt(
  rawText: string,
  quickHints: QuickIntentInference | null,
  locale: Locale,
): string {
  const trimmed = rawText.trim();
  const blankSplitIdx = trimmed.indexOf("\n\n");
  if (blankSplitIdx > 0 && blankSplitIdx <= 280 && trimmed.length - blankSplitIdx >= 120) {
    const leadInstruction = trimmed.slice(0, blankSplitIdx).trim();
    if (leadInstruction.length >= 6 && leadInstruction.length <= MAX_DIRECT_PROMPT_CHARS) {
      return leadInstruction;
    }
  }

  if (trimmed.length <= MAX_DIRECT_PROMPT_CHARS) {
    return trimmed;
  }

  const topic = quickHints?.topic?.trim() || aiSeedTitle(trimmed.split(/\r?\n/)[0] || trimmed);
  return isChineseLocale(locale)
    ? `请忠实提炼我粘贴的原文资料，围绕「${topic}」构建清晰可追溯的思维导图，保留关键事实、数据与行动项并标注引用来源。`
    : `Faithfully synthesize my pasted source material around "${topic}" into a clear, source-grounded mind map preserving key facts, metrics, and action items with citations.`;
}

export function buildHomeAiSubmission(
  input: string | HomeComposerAnalysis,
  chips: HomeIntentChipSelection,
  locale: Locale,
  options?: { fromOutlineRefine?: boolean },
): {
  seedTitle: string;
  payload: InitialAiPayload;
} {
  const analysis = typeof input === "string" ? analyzeHomeInput(input, chips, locale) : input;
  const { trimmed, sourcePassages } = analysis;
  const userIntentHints = buildUserIntentHints(chips);

  let prompt: string;
  if (options?.fromOutlineRefine) {
    const refinePrefix = isChineseLocale(locale)
      ? "请帮我提炼、重组并深化以下大纲，优化层级结构与表达清晰度：\n\n"
      : "Refine, reorganize, and enrich the following outline into a clearer mind map:\n\n";
    const combined = `${refinePrefix}${trimmed}`;
    prompt = combined.length <= MAX_DIRECT_PROMPT_CHARS
      ? combined
      : buildCompactGroundedPrompt(trimmed, analysis.quickHints, locale);
  } else if (sourcePassages.length > 0) {
    prompt = buildCompactGroundedPrompt(trimmed, analysis.quickHints, locale);
  } else {
    prompt = trimmed.slice(0, MAX_DIRECT_PROMPT_CHARS);
  }

  // Keep seedTitle strictly equal to `aiSeedTitle(prompt)` so EditorWorkspace's `aiSeedTitle`
  // matches `sheet.rootTopic.title` and `AiChatPanel.isGenerationSeed` routes initial creation to `generate_map`!
  const seedTitle = aiSeedTitle(prompt);

  const mergedHints: UserIntentHints | undefined =
    options?.fromOutlineRefine
      ? {
          ...userIntentHints,
          inputKind: "structured_outline",
        }
      : userIntentHints;

  const payload: InitialAiPayload = {
    prompt,
    ...(mergedHints && Object.keys(mergedHints).length > 0 ? { userIntentHints: mergedHints } : {}),
    ...(sourcePassages.length ? { sourcePassages } : {}),
  };

  return { seedTitle, payload };
}
