import {
  analyzeXMindImport,
  getTemplate,
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  importLoomindBackup,
  TEMPLATES,
  type Locale,
  type MindmapDocument,
  type MindmapStructure,
  type MindmapTemplate,
  type XMindDiagnosticsReport,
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
import { aiSeedTitle, outlineNodeCount, parseOutline, type OutlineNode } from "./outline.js";

export const MAX_COMPOSER_CHARS = 24_000;
export const MAX_DIRECT_PROMPT_CHARS = 2_000;
export const MAX_XMIND_IMPORT_BYTES = 32 * 1024 * 1024;
export const MAX_TEXT_IMPORT_BYTES = 16 * 1024 * 1024;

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
  detectedUrl: string | null;
  quickHints: QuickIntentInference | null;
  showPredictionBadge: boolean;
}

export interface HomeScenarioStarter {
  id: string;
  tag: string;
  label: string;
  prompt: string;
  structure: MindmapStructure;
  goalArchetype: IntentGoalArchetype;
  granularity?: IntentGranularity;
}

export interface ImportedFileResult {
  document: MindmapDocument;
  fileName: string;
  format: "xmind" | "markdown" | "opml" | "json";
  xmindReport?: XMindDiagnosticsReport;
}

export const HOME_GOAL_OPTIONS: Array<{
  value: IntentGoalArchetype | "auto";
  zh: string;
  en: string;
}> = [
  { value: "auto", zh: "场景：自动", en: "Goal: Auto" },
  { value: "execution_plan", zh: "落地计划", en: "Execution Plan" },
  { value: "decision_compare", zh: "决策对比", en: "Decision Compare" },
  { value: "root_cause", zh: "根因复盘", en: "Root Cause" },
  { value: "system_breakdown", zh: "系统拆解", en: "System Breakdown" },
  { value: "knowledge_study", zh: "知识学习", en: "Knowledge Study" },
  { value: "brainstorm_strategy", zh: "头脑风暴", en: "Brainstorm" },
  { value: "meeting_sop", zh: "会议 / SOP", en: "Meeting / SOP" },
  { value: "org_hierarchy", zh: "组织架构", en: "Org Hierarchy" },
  { value: "source_synthesis", zh: "长文提炼", en: "Source Synthesis" },
];

export const HOME_STRUCTURE_OPTIONS: Array<{
  value: MindmapStructure | "auto";
  zh: string;
  en: string;
}> = [
  { value: "auto", zh: "结构：自动", en: "Structure: Auto" },
  { value: "mindmap", zh: "思维导图", en: "Mind Map" },
  { value: "logic", zh: "逻辑图", en: "Logic Chart" },
  { value: "timeline", zh: "时间轴", en: "Timeline" },
  { value: "treeTable", zh: "树型表格", en: "Tree Table" },
  { value: "matrix", zh: "二维矩阵", en: "Matrix" },
  { value: "fishbone", zh: "鱼骨图", en: "Fishbone" },
  { value: "brace", zh: "括号图", en: "Brace Map" },
  { value: "org", zh: "组织架构图", en: "Org Chart" },
  { value: "indented", zh: "缩进目录", en: "Indented" },
];

export const HOME_GRANULARITY_OPTIONS: Array<{
  value: IntentGranularity | "auto";
  zh: string;
  en: string;
}> = [
  { value: "auto", zh: "颗粒度：标准", en: "Depth: Standard" },
  { value: "executive", zh: "高管速览", en: "Executive Brief" },
  { value: "standard", zh: "标准展开", en: "Standard" },
  { value: "deep_actionable", zh: "深度可执行", en: "Deep Actionable" },
];

export const HOME_IMPORT_EXTENSIONS = [
  ".xmind",
  ".md",
  ".markdown",
  ".opml",
  ".xml",
  ".json",
] as const;

const URL_EXTRACT_RE = /https?:\/\/[^\s"'<>)\]}]+/i;

export function getGoalArchetypeLabel(archetype: IntentGoalArchetype, locale: Locale): string {
  const match = HOME_GOAL_OPTIONS.find((item) => item.value === archetype);
  if (!match) return archetype;
  return locale === "zh" ? match.zh : match.en;
}

export function getStructureLabel(structure: MindmapStructure, locale: Locale): string {
  const match = HOME_STRUCTURE_OPTIONS.find((item) => item.value === structure);
  if (!match) return structure;
  return locale === "zh" ? match.zh : match.en;
}

export function getGranularityLabel(granularity: IntentGranularity, locale: Locale): string {
  const match = HOME_GRANULARITY_OPTIONS.find((item) => item.value === granularity);
  if (!match) return granularity;
  return locale === "zh" ? match.zh : match.en;
}

export function getHomeScenarioStarters(locale: Locale): HomeScenarioStarter[] {
  if (locale === "zh") {
    return [
      {
        id: "starter-roadmap",
        tag: "时间轴",
        label: "产品发布路线图",
        prompt: "制定一份新一代 AI 产品的分阶段发布路线图，包含核心里程碑、负责人分工、任务项与关键验收指标",
        structure: "timeline",
        goalArchetype: "execution_plan",
        granularity: "deep_actionable",
      },
      {
        id: "starter-matrix",
        tag: "矩阵",
        label: "技术选型利弊对比",
        prompt: "横向对比 Cloudflare Workers + D1 与自建 Kubernetes + Postgres 的成本、延迟、运维复杂度与扩展性权衡",
        structure: "matrix",
        goalArchetype: "decision_compare",
        granularity: "standard",
      },
      {
        id: "starter-fishbone",
        tag: "鱼骨图",
        label: "线上故障根因复盘",
        prompt: "对核心支付链路超时故障进行根因复盘，从变更发布、容量瓶颈、依赖超时与监控盲区拆解改进任务",
        structure: "fishbone",
        goalArchetype: "root_cause",
        granularity: "deep_actionable",
      },
      {
        id: "starter-okr",
        tag: "任务树",
        label: "拆解季度 OKR 与待办",
        prompt: "规划 Q3 产品研发团队的核心目标 O、可量化关键结果 KR、阶段行动项与风险预案",
        structure: "logic",
        goalArchetype: "execution_plan",
        granularity: "deep_actionable",
      },
    ];
  }

  return [
    {
      id: "starter-roadmap",
      tag: "Timeline",
      label: "Product launch roadmap",
      prompt: "Create a phased product launch roadmap with key milestones, owners, concrete deliverables, and success metrics",
      structure: "timeline",
      goalArchetype: "execution_plan",
      granularity: "deep_actionable",
    },
    {
      id: "starter-matrix",
      tag: "Matrix",
      label: "Tech stack trade-offs",
      prompt: "Compare Cloudflare Workers + D1 versus Kubernetes + Postgres across cost, latency, operational overhead, and scaling trade-offs",
      structure: "matrix",
      goalArchetype: "decision_compare",
      granularity: "standard",
    },
    {
      id: "starter-fishbone",
      tag: "Fishbone",
      label: "Incident root-cause review",
      prompt: "Run a root-cause postmortem for checkout latency spikes across deployments, capacity, upstream dependencies, and monitoring gaps",
      structure: "fishbone",
      goalArchetype: "root_cause",
      granularity: "deep_actionable",
    },
    {
      id: "starter-okr",
      tag: "Task Tree",
      label: "Quarterly OKRs & tasks",
      prompt: "Plan Q3 product engineering objectives, measurable key results, actionable tasks, and delivery risks",
      structure: "logic",
      goalArchetype: "execution_plan",
      granularity: "deep_actionable",
    },
  ];
}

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
      detectedUrl: null,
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

  const estimatedPassages = isLongGroundingSource
    ? extractSourcePassages(trimmed, { maxPassages: 24 }).length
    : 0;

  const urlMatch = URL_EXTRACT_RE.exec(trimmed);
  const detectedUrl = classification.inputKind === "url_reference" && urlMatch ? urlMatch[0] : null;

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
    estimatedPassages,
    detectedUrl,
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
  return locale === "zh"
    ? `请忠实提炼我粘贴的原文资料，围绕「${topic}」构建清晰可追溯的思维导图，保留关键事实、数据与行动项并标注引用来源。`
    : `Faithfully synthesize my pasted source material around "${topic}" into a clear, source-grounded mind map preserving key facts, metrics, and action items with citations.`;
}

export function buildHomeAiSubmission(
  rawText: string,
  chips: HomeIntentChipSelection,
  locale: Locale,
  options?: { fromOutlineRefine?: boolean },
): {
  seedTitle: string;
  payload: InitialAiPayload;
} {
  const analysis = analyzeHomeInput(rawText, chips, locale);
  const trimmed = analysis.trimmed;
  const userIntentHints = buildUserIntentHints(chips);

  const shouldExtractPassages =
    analysis.isLongGroundingSource ||
    trimmed.length > MAX_DIRECT_PROMPT_CHARS;

  const sourcePassages: AiSourcePassageInput[] | undefined = shouldExtractPassages
    ? extractSourcePassages(trimmed, {
        sourceName: locale === "zh" ? "首页粘贴资料" : "Pasted Notes",
        sourceKind: "text",
        maxPassages: 24,
      })
    : undefined;

  let prompt: string;
  if (options?.fromOutlineRefine) {
    const refinePrefix = locale === "zh"
      ? "请帮我提炼、重组并深化以下大纲，优化层级结构与表达清晰度：\n\n"
      : "Refine, reorganize, and enrich the following outline into a clearer mind map:\n\n";
    const combined = `${refinePrefix}${trimmed}`;
    prompt = combined.length <= MAX_DIRECT_PROMPT_CHARS
      ? combined
      : buildCompactGroundedPrompt(trimmed, analysis.quickHints, locale);
  } else if (sourcePassages && sourcePassages.length > 0) {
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
    ...(sourcePassages && sourcePassages.length > 0 ? { sourcePassages } : {}),
  };

  return { seedTitle, payload };
}

export function listBuiltinTemplates(): MindmapTemplate[] {
  return TEMPLATES;
}

export function createDocumentFromBuiltinTemplate(templateId: string): MindmapDocument {
  return getTemplate(templateId).create();
}

export async function importMindmapDocumentFromFile(
  file: Pick<File, "name" | "size" | "text" | "arrayBuffer">,
  locale: Locale = "zh",
): Promise<ImportedFileResult> {
  const dotIdx = file.name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";

  if (!HOME_IMPORT_EXTENSIONS.includes(ext as (typeof HOME_IMPORT_EXTENSIONS)[number])) {
    throw new Error(
      locale === "zh"
        ? `暂不支持的文件格式「${ext || file.name}」，请选择 .xmind、.md、.opml 或 .json 文件。`
        : `Unsupported file format "${ext || file.name}". Choose a .xmind, .md, .opml, or .json file.`,
    );
  }

  const limit = ext === ".xmind" ? MAX_XMIND_IMPORT_BYTES : MAX_TEXT_IMPORT_BYTES;
  if (file.size > limit) {
    const limitMb = Math.round(limit / (1024 * 1024));
    throw new Error(
      locale === "zh"
        ? `文件过大（上限 ${limitMb} MB），请压缩或拆分后再导入。`
        : `File exceeds the ${limitMb} MB limit. Please reduce its size and try again.`,
    );
  }

  if (ext === ".xmind") {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const xmindReport = analyzeXMindImport(bytes, locale);
    const document = importFromXMind(bytes);
    return { document, fileName: file.name, format: "xmind", xmindReport };
  }

  const text = await file.text();
  if (ext === ".json") {
    return { document: importLoomindBackup(text), fileName: file.name, format: "json" };
  }
  if (ext === ".opml" || ext === ".xml") {
    return { document: importFromOpml(text), fileName: file.name, format: "opml" };
  }
  return { document: importFromMarkdown(text), fileName: file.name, format: "markdown" };
}
