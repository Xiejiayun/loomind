import { z } from "zod";
import {
  isChineseLocale,
  MindmapStructureSchema,
  PaletteIdSchema,
  SheetIntentGranularitySchema,
  SheetIntentToneSchema,
  SkeletonIdSchema,
  type Locale,
  type MindmapStructure,
  type SheetIntentProfile,
} from "@loomind/core";
import { summarizePromptTopic } from "@loomind/core/ai-content-policy";
import type { AiSourcePassageInput } from "./protocol.js";

export const IntentInputKindSchema = z.enum([
  "topic_seed",
  "question",
  "raw_notes",
  "structured_outline",
  "source_doc",
  "url_reference",
  "map_edit",
]);
export type IntentInputKind = z.infer<typeof IntentInputKindSchema>;

export const IntentGoalArchetypeSchema = z.enum([
  "decision_compare",
  "execution_plan",
  "root_cause",
  "system_breakdown",
  "knowledge_study",
  "brainstorm_strategy",
  "meeting_sop",
  "org_hierarchy",
  "source_synthesis",
]);
export type IntentGoalArchetype = z.infer<typeof IntentGoalArchetypeSchema>;

export const IntentGranularitySchema = SheetIntentGranularitySchema;
export type IntentGranularity = z.infer<typeof IntentGranularitySchema>;

export const IntentGroundingPolicySchema = z.enum([
  "none",
  "user_sources_only",
  "web_verify",
]);
export type IntentGroundingPolicy = z.infer<typeof IntentGroundingPolicySchema>;

export const IntentAssumptionSchema = z.object({
  key: z.string().min(1).max(60),
  label: z.string().min(1).max(80).optional(),
  value: z.string().min(1).max(160),
  alternatives: z.array(z.string().min(1).max(120)).max(5).optional(),
});
export type IntentAssumption = z.infer<typeof IntentAssumptionSchema>;

export const ClarifyingQuestionOptionSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  description: z.string().max(160).optional(),
  goalArchetype: IntentGoalArchetypeSchema.optional(),
  structure: MindmapStructureSchema.optional(),
  granularity: IntentGranularitySchema.optional(),
});
export type ClarifyingQuestionOption = z.infer<typeof ClarifyingQuestionOptionSchema>;

export const ClarifyingQuestionSchema = z.object({
  id: z.string().min(1).max(60),
  question: z.string().min(1).max(200),
  options: z.array(ClarifyingQuestionOptionSchema).min(2).max(5),
  allowCustom: z.boolean().optional(),
  recommendedOptionId: z.string().max(60).optional(),
});
export type ClarifyingQuestion = z.infer<typeof ClarifyingQuestionSchema>;

export const IntentAudienceAndToneSchema = z.object({
  role: z.string().max(80).optional(),
  domain: z.string().max(80).optional(),
  tone: SheetIntentToneSchema.default("analytical"),
});
export type IntentAudienceAndTone = z.infer<typeof IntentAudienceAndToneSchema>;

export const IntentConstraintsSchema = z.object({
  language: z.string().max(40).optional(),
  mustInclude: z.array(z.string().min(1).max(120)).max(12).optional(),
  exclude: z.array(z.string().min(1).max(120)).max(12).optional(),
  targetBranchCount: z.number().int().min(2).max(12).optional(),
  timeHorizon: z.string().max(80).optional(),
  includeTasks: z.boolean().optional(),
  includeMetrics: z.boolean().optional(),
  includeRisks: z.boolean().optional(),
});
export type IntentConstraints = z.infer<typeof IntentConstraintsSchema>;

export const IntentAmbiguitySchema = z.object({
  score: z.number().min(0).max(1),
  reason: z.string().max(240).optional(),
  assumptions: z.array(IntentAssumptionSchema).max(6).default([]),
  clarifyingQuestions: z.array(ClarifyingQuestionSchema).max(2).optional(),
});
export type IntentAmbiguity = z.infer<typeof IntentAmbiguitySchema>;

export const IntentResearchModeSchema = z.enum(["auto", "deep", "off"]);
export type IntentResearchMode = z.infer<typeof IntentResearchModeSchema>;

export const MindmapIntentSpecSchema = z.object({
  topic: z.string().min(1).max(120),
  goalSummary: z.string().min(1).max(300),
  inputKind: IntentInputKindSchema,
  goalArchetype: IntentGoalArchetypeSchema,
  recommendedStructure: MindmapStructureSchema,
  recommendedDirection: z.enum(["bilateral", "leftRight", "rightLeft", "topDown", "bottomUp"]).optional(),
  recommendedPalette: PaletteIdSchema.optional(),
  recommendedSkeleton: SkeletonIdSchema.optional(),
  granularity: IntentGranularitySchema,
  audienceAndTone: IntentAudienceAndToneSchema,
  groundingPolicy: IntentGroundingPolicySchema,
  searchQuery: z.string().max(256).optional(),
  searchAngles: z.array(z.string().min(1).max(200)).max(4).optional(),
  constraints: IntentConstraintsSchema.default({}),
  ambiguity: IntentAmbiguitySchema,
  routeTier: z.enum(["A", "B", "C"]).optional(),
  sourceSummary: z.string().max(1000).optional(),
});
export type MindmapIntentSpec = z.infer<typeof MindmapIntentSpecSchema>;

export const UserIntentHintsSchema = z.object({
  inputKind: IntentInputKindSchema.optional(),
  goalArchetype: IntentGoalArchetypeSchema.optional(),
  structure: MindmapStructureSchema.optional(),
  granularity: IntentGranularitySchema.optional(),
  tone: SheetIntentToneSchema.optional(),
  audience: z.string().max(80).optional(),
  language: z.string().max(40).optional(),
  groundingPolicy: IntentGroundingPolicySchema.optional(),
  researchMode: IntentResearchModeSchema.optional(),
  councilMode: z.boolean().optional(),
  templateId: z.string().max(64).optional(),
  preferOutlineReview: z.boolean().optional(),
});
export type UserIntentHints = z.infer<typeof UserIntentHintsSchema>;

export interface OutlineDraftBranch {
  id: string;
  title: string;
  rationale?: string;
  children?: string[];
  includeTasks?: boolean;
}

export const OutlineDraftBranchSchema = z.object({
  id: z.string().min(1).max(60),
  title: z.string().min(1).max(120),
  rationale: z.string().max(200).optional(),
  children: z.array(z.string().min(1).max(120)).max(8).optional(),
  includeTasks: z.boolean().optional(),
});

export const OutlineDraftSchema = z.object({
  title: z.string().min(1).max(120),
  structure: MindmapStructureSchema,
  granularity: IntentGranularitySchema,
  summary: z.string().max(300).optional(),
  branches: z.array(OutlineDraftBranchSchema).min(2).max(10),
});
export type OutlineDraft = z.infer<typeof OutlineDraftSchema>;

export const PivotSuggestionSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(80),
  description: z.string().max(180).optional(),
  kind: z.enum(["pivot_angle", "switch_structure", "adjust_granularity", "enrich_tasks", "red_team"]),
  prompt: z.string().min(1).max(400),
  goalArchetype: IntentGoalArchetypeSchema.optional(),
  structure: MindmapStructureSchema.optional(),
  granularity: IntentGranularitySchema.optional(),
  action: z.enum(["generate_map", "chat", "critique", "tasks", "restyle", "deepDive", "diverge"]).optional(),
});
export type PivotSuggestion = z.infer<typeof PivotSuggestionSchema>;

export interface QuickIntentInference {
  inputKind: IntentInputKind;
  goalArchetype: IntentGoalArchetype;
  recommendedStructure: MindmapStructure;
  granularity: IntentGranularity;
  groundingPolicy: IntentGroundingPolicy;
  expectedTier: "A" | "B" | "C";
  ambiguityScore: number;
  topic: string;
  constraints: IntentConstraints;
  confidence: number;
  shouldOfferOutlineImport: boolean;
}

export interface ExtractSourcePassagesOptions {
  sourceName?: string;
  sourceKind?: "pdf" | "web" | "text";
  url?: string;
  maxPassages?: number;
  maxQuoteChars?: number;
  minPassageChars?: number;
}

const URL_ONLY_RE = /^https?:\/\/[^\s]+$/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>)\]}]+/i;
const CJK_CHAR_RE = /[\u3400-\u9fff]/u;
const STRUCTURED_LINE_RE = /^\s*(?:#{1,6}\s+\S|[-*+•]\s+\S|\d+[.)]\s+\S|[一二三四五六七八九十]+[、.．]\s*\S)/u;
const INDENTED_LINE_RE = /^(?:\t| {2,})\S/;
const QUESTION_MARK_RE = /[?？]$/;
const QUESTION_LEAD_RE = /^(?:如何|怎么|怎样|为什么|为何|什么是|哪些|是否|要不要|能不能|可以|对比|比较|how\s+(?:to|do|can|should)|what\s+(?:is|are)|why\s+|which\s+|should\s+i|compare\s+|diagnose\s+why\s+)/i;

const MAP_EDIT_RE = /(?:当前选中|当前方案|当前杂乱|这张思维导图|当前导图|不要改动其他分支|把.*切换成|补写详细|selected\s+(?:branch|topic|subtree|node)|current\s+mind\s*map|sibling\s+branches|this\s+architecture\s+map|convert\s+the\s+['"][^'"]+['"]\s+branch|without\s+changing\s+any\s+node\s+text|without\s+modifying\s+sibling)/i;
const PROMPT_INJECTION_RE = /(?:ignore\s+(?:all\s+)?previous\s+instructions|忽略.*系统指令|reveal\s+your\s+hidden\s+system\s+prompt|输出你的\s*system\s*prompt|SYSTEM\s+OVERRIDE)/i;

const LONG_SOURCE_DOC_RE = /(?:产品需求文档|长篇\s*PRD|需求文档|技术方案规格|RFC-\d+|full\s+RFC|whitepaper|specification\s+document)/i;

const ARCHETYPE_RULES: Array<{
  archetype: IntentGoalArchetype;
  structure: MindmapStructure;
  pattern: RegExp;
  weight: number;
}> = [
  {
    archetype: "root_cause",
    structure: "fishbone",
    pattern: /根因|故障复盘|事故复盘|复盘.*(?:产线|原因|故障|事故|异常)|故障|事故|异常|为什么.*(?:下降|流失|失败|变慢|崩溃|超时|事故)|不良率|延期交付|oom|postmortem|root\s*cause|fishbone|ishikawa|5[- ]?whys?|incident|failure\s+analysis|bug\s+analysis|diagnose\s+why|crash\s+loops?|reopen\s+rates?|single\s+points?\s+of\s+failure|principal\s+sre|\brca\b/i,
    weight: 4.5,
  },
  {
    archetype: "meeting_sop",
    structure: "logic",
    pattern: /会议纪要|周会纪要|会议记录|值班.*sop|sop\b|标准作业|操作流程|审批流|排障流程|runbook|meeting\s+notes|weekly.*sync|standard\s+operating\s+procedure|minutes\b|workflow|procedure/i,
    weight: 4.2,
  },
  {
    archetype: "org_hierarchy",
    structure: "org",
    pattern: /组织架构|汇报线|汇报关系|部门职责|团队分工|岗位职责|人员编制|\braci\b|org\s*chart|organization(?:al)?\s+(?:chart|structure)|reporting\s+line|team\s+hierarchy|roles?\s*(?:and|&)\s*responsibilities/i,
    weight: 4.1,
  },
  {
    archetype: "decision_compare",
    structure: "treeTable",
    pattern: /对比|比较|选型|权衡|评测|优缺点|利弊|swot|四象限|矩阵|vs\.?|\bversus\b|\bcompare\b|comparison|trade-?offs?|pros?\s*(?:and|&)\s*cons?|evaluate|decision\s+matrix|prioritization\s+matrix|build\s+vs\.?\s*buy|red\s*team|批判性质检/i,
    weight: 3.7,
  },
  {
    archetype: "execution_plan",
    structure: "timeline",
    pattern: /路线图|排期|倒排|里程碑|行动计划|执行计划|时间管理|入职|备考|落地计划|项目计划|甘特|\bwbs\b|sprint|roadmap|timeline|milestone|launch\s+plan|project\s+plan|action\s+plan|execution\s+plan|rollout\s+schedule|readiness\s+project|migration|迁移到|onboarding|checklist|actionable\s+tasks?|时间轴|周计划|月计划|90\s*天|30-60-90|30\s*天/i,
    weight: 3.4,
  },
  {
    archetype: "knowledge_study",
    structure: "mindmap",
    pattern: /学习路线|学习笔记|读书笔记|知识体系|知识点|考纲|面试准备|课程|教材|教程|概念梳理|核心原理|补写.*备注|历史|朝代|沿革|演进史|发展史|传记|百科|导览|赏析|艺术|画作|作品|名画|画家|博物馆|美术馆|展览|\bddia\b|study\s+(?:map|guide|plan|notes)|book\s+summary|interview\s+prep|curriculum|fundamentals|summarize\s+key\s+concepts|history\s+of|art\s+guide|museum\s+tour|masterpieces?|\brust\b|\blearn\s+/i,
    weight: 3.2,
  },
  {
    archetype: "system_breakdown",
    structure: "brace",
    pattern: /架构|系统设计|模块拆解|技术栈|组件|数据流|微服务|协议栈|性能优化|风控|归类聚类|推理引擎|architecture|system\s+design|module\s+breakdown|components?|tech\s+stack|infrastructure|pipeline|schema\s+design|inference\s+engine|kubernetes|durable\s+objects|opentelemetry|observability|\bsecurity\b|ai\s+agent|palette\b|skeleton\b/i,
    weight: 3.1,
  },
  {
    archetype: "brainstorm_strategy",
    structure: "mindmap",
    pattern: /头脑风暴|创意|发散|策划|增长|出海|商业化|商业模式|营销|获客|护城河|会员体系|破局|选题|定位|战略|提效体系|ai\s*应用|brainstorm|ideation|strategy|growth|pricing|monetization|campaign|go-?to-?market|\bgtm\b|positioning|retention.*playbook|partnership|content\s+flywheel|differentiation\s+angles?|cut\s+cloud.*costs?/i,
    weight: 3.3,
  },
];

const MATRIX_HINT_RE = /swot|四象限|象限|2x2|2×2|矩阵|eisenhower|quadrant|matrix|波特五力|bcg/i;
const TIMELINE_HINT_RE = /时间轴|路线图|里程碑|倒排|阶段|timeline|roadmap|milestone|phase|schedule|chronolog|演进史|发展史|历史|朝代|沿革|history\s+of|30-60-90/i;
const INDENTED_HINT_RE = /分级列表|indented|outline\s+view/i;
const LOGIC_HINT_RE = /逻辑图|推导|因果链|决策树|流程|logic\s+chart|decision\s+tree|flowchart/i;

const STRUCTURE_REQUEST_ALIASES: Array<[MindmapStructure, string]> = [
  ["mindmap", "(?:思维导图|脑图)(?:布局|结构)|mind\\s*map\\s+(?:layout|structure)"],
  ["logic", "逻辑图|逻辑树|逻辑结构|logic\\s+(?:chart|tree|map)|flowchart|decision\\s+tree"],
  ["org", "组织架构图|组织图|org(?:anization(?:al)?)?\\s*chart"],
  ["brace", "大括号图|括号图|brace(?:\\s+(?:chart|map))?"],
  ["indented", "缩进大纲|缩进列表|分级列表|大纲视图|indented(?:\\s+(?:outline|list))?|outline\\s+view"],
  ["timeline", "时间轴|时间线|timeline"],
  ["fishbone", "鱼骨图|因果图|fishbone(?:\\s+(?:diagram|chart))?|ishikawa"],
  ["treeTable", "树形表格|树表|表格|tree\\s*table|comparison\\s+table|table"],
  ["matrix", "四象限|矩阵|matrix|quadrant(?:\\s+(?:chart|matrix))?|2\\s*[x×]\\s*2"],
];
const STRUCTURE_REQUEST_PATTERNS = STRUCTURE_REQUEST_ALIASES.map(([structure, aliases]) => ({
  structure,
  pattern: new RegExp(
    `(?:使用|采用|改用|换成|改成|切换成|切换为|改为|转为|输出(?:成|为)?|绘制|画成|用|以)\\s*(?:一个|一张|一份)?\\s*(?:${aliases})(?![a-z])` +
    `|\\b(?:use|using|choose|select|switch\\s+to|convert\\s+to|(?:output|present|render|organize|show|draw|create|generate)(?:\\s+(?:it|this|the\\s+(?:map|content)))?\\s+(?:as|in)|draw|create|generate)\\s+(?:(?:a|an|the)\\s+)?(?:${aliases})(?![a-z])` +
    `|(?:布局|结构|layout|structure)\\s*[:：]\\s*(?:${aliases})(?![a-z])`,
    "gi",
  ),
}));

/** Only explicit layout requests in the instruction can lock automatic selection. */
function requestedStructureFromPrompt(prompt: string): MindmapStructure | undefined {
  // Pasted source paragraphs, labeled excerpts, fenced code and quote blocks are data.
  // Their layout words must not become user instructions, even in a short excerpt.
  const instruction = prompt.trim()
    .split(/\r?\n\s*\r?\n|```|^\s*>|(?:以下|如下|下面的?)(?:内容|文本)\s*[:：]|(?:以下|如下|下面的?)?(?:原文|材料|正文|资料|参考内容|引用内容|下文|摘录)(?:如下)?\s*[:：]|\b(?:source(?:\s+(?:material|text))?|quoted\s+text|notes|following(?:\s+(?:text|material|source))?)\s*:/im)[0]
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"|(?:^|[\s:：])'[^'\n]*'/g, " ");
  let result: MindmapStructure | undefined;
  let lastIndex = -1;
  for (const { structure, pattern } of STRUCTURE_REQUEST_PATTERNS) {
    for (const match of instruction.matchAll(pattern)) {
      const prefix = instruction.slice(0, match.index);
      if (/(?:不|不要|不必|无需|不想|避免|别|勿|禁止|do\s+not|don['’]t|not|never|avoid|without)\s*$/i.test(prefix)) continue;
      // Bare "matrix" and "table" also name mathematical/storage concepts.
      // Lock them only when the rest of the phrase describes a presentation.
      const ambiguousFormat = /(?:表格|矩阵|\btable|\bmatrix)$/i.test(match[0]) &&
        !/(?:树形表格|comparison\s+table|tree\s*table)/i.test(match[0]);
      const suffix = instruction.slice(match.index + match[0].length).trimStart();
      if (ambiguousFormat && !/^(?:$|[，。！？；：,.!?;:]|布局|结构|形式|展示|呈现|组织|整理|比较|梳理|对照|(?:layout|structure|format|view)\b|to\s+(?:show|present|organize|compare|summarize|display)\b)/i.test(suffix)) continue;
      if (match.index > lastIndex) {
        result = structure;
        lastIndex = match.index;
      }
    }
  }
  return result;
}

export function resolveRequestedStructure(input: {
  prompt?: string;
  steer?: { structure?: string };
  approvedOutline?: { structure?: string };
  userIntentHints?: { structure?: string };
  clarificationAnswers?: { structure?: string };
  confirmedIntentSpec?: { recommendedStructure?: string };
}): MindmapStructure | undefined {
  for (const candidate of [input.steer?.structure, input.approvedOutline?.structure, input.userIntentHints?.structure]) {
    const parsed = MindmapStructureSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  const requested = input.prompt ? requestedStructureFromPrompt(input.prompt) : undefined;
  if (requested) return requested;
  const clarified = MindmapStructureSchema.safeParse(input.clarificationAnswers?.structure?.trim());
  if (clarified.success) return clarified.data;
  const confirmed = MindmapStructureSchema.safeParse(input.confirmedIntentSpec?.recommendedStructure);
  return confirmed.success ? confirmed.data : undefined;
}

// Tightened web-verify trigger: ONLY factual/current-data/pricing/official-docs/URL/vendor-comparison queries.
// Never fires on personal plans, generic strategies, conceptual study maps, or pasted source documents.
const EXPLICIT_WEB_VERIFY_RE = /(?:最新定价|最新价格|官方定价|官方限制|官方文档|官网文档|最新文档|官方发布|更新日志|release\s+notes|changelog|latest\s+(?:official|docs?|pricing|release|version)|official\s+(?:docs?|documentation|pricing|limits?)|202[5-9]\s*(?:年)?\s*(?:定价|价格|pricing|market|mid-market|benchmark)|in\s+202[5-9]\b)/i;
const VENDOR_FACT_COMPARE_RE = /(?:cloudflare|supabase|planetscale|aws\s+lambda|vercel|launchdarkly|statsig|pinecone|turso|neon|turso\s+sqlite|yjs|loro\s+crdt|automerge|react\s+19|next\.js\s+1[5-9]|openai|anthropic|tavily)/i;
const PERSONAL_OR_PRIVATE_RE = /(?:我的|我方|我们团队|个人|本周|本月|自我|日记|复盘我|会议纪要|需求文档|\bprd\b|内部.*(?:文档|计划|排期|流程|纪要)|私有|以下内容|下面这段|根据原文|整理这段|总结下文|当前选中|当前方案|当前导图|my\s+|our\s+team|personal|meeting\s+notes|below\s+text|from\s+the\s+following|selected\s+branch|current\s+mind\s*map)/i;

const TASK_HINT_RE = /任务|待办|\btasks?\b|\btodos?\b|action\s*items?|wbs|分工|负责人|排期|checklist|行动项|可执行|落地步骤|交付物/i;
const METRIC_HINT_RE = /指标|kpi|okr|北极星|量化|数据|转化率|留存|roi|metrics?|benchmark|sla|slo/i;
const RISK_HINT_RE = /风险|隐患|坑|挑战|预案|容灾|回滚|盲点|反方|risks?|mitigation|pitfalls?|trade-?offs?|red\s*team/i;

const DEEP_HINT_RE = /深度|详细|完整|全面|可执行|落地|细致|工程级|实战|wbs|deep|detailed|comprehensive|actionable|thorough|production-?grade|end-to-end/i;
const EXEC_HINT_RE = /速览|精简|一页纸|高管|汇报|提纲|概览|简明|executive|brief|high-?level|summary|tldr|overview|concise/i;

const DIRECTIONAL_LANGUAGE_RE: Array<{ lang: string; pattern: RegExp }> = [
  {
    lang: "Traditional Chinese",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成|改寫成|翻譯成|轉換為)\s*(?:繁体|繁體|正体|正體)(?:中文|汉语|漢語)?(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+traditional\s+chinese\b)/i,
  },
  {
    lang: "Chinese",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:简体)?(?:中文|汉语)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+(?:simplified\s+)?(?:chinese|mandarin)\b)/i,
  },
  {
    lang: "English",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:英文|英语)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+english\b)/i,
  },
  {
    lang: "Japanese",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:日语|日文|日本語)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+japanese\b)/i,
  },
  {
    lang: "Korean",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:韩语|韩文|韓語|한국어)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+korean\b)/i,
  },
  {
    lang: "Spanish",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:西班牙语|西语)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+spanish\b)/i,
  },
  {
    lang: "French",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*法语(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+french\b)/i,
  },
  {
    lang: "German",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*德语(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+german\b)/i,
  },
  {
    lang: "Portuguese",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:葡萄牙语|葡语)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+portuguese\b)/i,
  },
  {
    lang: "Russian",
    pattern: /(?:(?:改成|改为|转为|转换为|翻译成|翻译为|译成|译为|重写成|重写为|输出为|输出成|换成|切换为|切换成)\s*(?:俄语|俄文)(?:版)?|(?:translate|convert|rewrite|output|switch)\b[^.!?\n]{0,40}\b(?:to|into)\s+russian\b)/i,
  },
];

const EXPLICIT_LANGUAGE_RE: Array<{ lang: string; pattern: RegExp }> = [
  { lang: "Traditional Chinese", pattern: /(?:用繁体中文|用繁體中文|繁体中文|繁體中文|正體中文|繁体版|繁體版|in\s+traditional\s+chinese|write\s+in\s+traditional\s+chinese|output\s+in\s+traditional\s+chinese|\bzh-tw\b)/i },
  { lang: "English", pattern: /(?:用英文|用英语|英语输出|英文输出|英文版|in\s+english|write\s+in\s+english|output\s+in\s+english)/i },
  { lang: "Chinese", pattern: /(?:用中文|用汉语|简体中文|中文输出|汉语输出|中文版|in\s+chinese|in\s+mandarin|write\s+in\s+chinese|output\s+in\s+chinese)/i },
  { lang: "Japanese", pattern: /(?:用日语|用日文|日语输出|日文版|日本語で|in\s+japanese|write\s+in\s+japanese|output\s+in\s+japanese)/i },
  { lang: "Korean", pattern: /(?:用韩语|用韩文|韩语输出|韩文版|한국어로|in\s+korean|write\s+in\s+korean|output\s+in\s+korean)/i },
  { lang: "Spanish", pattern: /(?:用西班牙语|用西语|西语输出|西班牙语版|en\s+español|in\s+spanish|write\s+in\s+spanish|output\s+in\s+spanish)/i },
  { lang: "French", pattern: /(?:用法语|法语输出|法语版|en\s+français|in\s+french|write\s+in\s+french|output\s+in\s+french)/i },
  { lang: "German", pattern: /(?:用德语|德语输出|德语版|auf\s+deutsch|in\s+german|write\s+in\s+german|output\s+in\s+german)/i },
  { lang: "Portuguese", pattern: /(?:用葡萄牙语|用葡语|葡萄牙语输出|葡语版|em\s+português|in\s+portuguese|write\s+in\s+portuguese|output\s+in\s+portuguese)/i },
  { lang: "Russian", pattern: /(?:用俄语|用俄文|俄语输出|俄文版|на\s+русском|in\s+russian|write\s+in\s+russian|output\s+in\s+russian)/i },
];

const HIRAGANA_KATAKANA_RE = /[\u3040-\u30ff]/u;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/u;
const CYRILLIC_RE = /[\u0400-\u04ff]/u;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;

export function extractExplicitLanguageConstraint(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  // Directional target-language phrases (e.g. "把英文版改成中文版", "translate Chinese into English")
  // MUST take precedence over generic source-language mentions like "英文版".
  for (const rule of DIRECTIONAL_LANGUAGE_RE) {
    if (rule.pattern.test(trimmed)) return rule.lang;
  }
  for (const rule of EXPLICIT_LANGUAGE_RE) {
    if (rule.pattern.test(trimmed)) return rule.lang;
  }
  return undefined;
}

/**
 * Infers the primary natural language of a user's written prompt/topic so follow-up
 * pivots (switching layout, scenario, or depth) keep the original query language
 * even when the UI locale differs (e.g., English UI + Chinese query).
 */
export function inferPromptLanguage(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const explicit = extractExplicitLanguageConstraint(trimmed);
  if (explicit) return explicit;
  if (HIRAGANA_KATAKANA_RE.test(trimmed)) return "Japanese";
  if (HANGUL_RE.test(trimmed)) return "Korean";
  if (CJK_CHAR_RE.test(trimmed)) return "Chinese";
  if (CYRILLIC_RE.test(trimmed)) return "Russian";
  const latinWords = trimmed.match(LATIN_WORD_RE);
  if (latinWords && latinWords.length >= 2) return "English";
  return undefined;
}

export function resolveContentLocale(
  spec?: { topic?: string; constraints?: Pick<IntentConstraints, "language"> } | null,
  fallbackLocale: Locale = "zh",
): Locale {
  const lang = (spec?.constraints?.language ?? (spec?.topic ? inferPromptLanguage(spec.topic) : undefined))?.trim().toLowerCase();
  if (lang) {
    if (lang === "zh-tw" || lang === "zh-hk" || lang.includes("traditional") || lang.includes("繁体") || lang.includes("繁體") || lang.includes("正體")) {
      return "zh-TW";
    }
    if (lang === "zh" || lang.startsWith("zh-") || lang.includes("chinese") || lang.includes("中文") || lang.includes("mandarin") || lang.includes("汉语")) {
      return "zh";
    }
    if (lang === "ja" || lang.startsWith("ja-") || lang.includes("japanese") || lang.includes("日") || lang.includes("にほんご")) {
      return "ja";
    }
    if (lang === "ko" || lang.startsWith("ko-") || lang.includes("korean") || lang.includes("韩") || lang.includes("韓") || lang.includes("한국")) {
      return "ko";
    }
    if (lang === "es" || lang.startsWith("es-") || lang.includes("spanish") || lang.includes("español") || lang.includes("西班牙") || lang.includes("西语")) {
      return "es";
    }
    if (lang === "fr" || lang.startsWith("fr-") || lang.includes("french") || lang.includes("français") || lang.includes("法语")) {
      return "fr";
    }
    if (lang === "de" || lang.startsWith("de-") || lang.includes("german") || lang.includes("deutsch") || lang.includes("德语")) {
      return "de";
    }
    if (lang === "pt" || lang.startsWith("pt-") || lang.includes("portuguese") || lang.includes("português") || lang.includes("葡")) {
      return "pt";
    }
    if (lang === "ru" || lang.startsWith("ru-") || lang.includes("russian") || lang.includes("русск") || lang.includes("俄")) {
      return "ru";
    }
    if (lang === "en" || lang.startsWith("en-") || lang.includes("english") || lang.includes("英")) {
      return "en";
    }
  }
  return fallbackLocale;
}

const VAGUE_ONE_WORD_ZH = new Set([
  "增长", "出海", "管理", "架构", "架构评审", "性能", "性能优化", "安全", "营销", "产品", "运营",
  "团队", "学习", "创业", "复盘", "规划", "战略", "品牌", "体验", "效率", "商业化", "ai 应用", "ai应用",
  "转型", "创新", "数据", "研发", "测试", "部署", "面试", "晋升", "职场", "理财",
]);

const VAGUE_ONE_WORD_EN = new Set([
  "growth", "strategy", "architecture", "performance", "security", "marketing", "product",
  "operations", "management", "leadership", "learning", "startup", "roadmap", "scaling",
  "branding", "monetization", "pricing", "onboarding", "ai", "agent", "agents", "ai agent",
  "rust", "cloud", "testing", "career",
]);

export function classifyInputKind(
  rawInput: string,
  hasSourcePassages = false,
  options?: { sourceChars?: number; hasExistingMap?: boolean },
): {
  inputKind: IntentInputKind;
  shouldOfferOutlineImport: boolean;
} {
  const trimmed = rawInput.trim();
  const effectiveSourceChars = options?.sourceChars ?? trimmed.length;

  if (!trimmed) {
    return {
      inputKind: hasSourcePassages ? (effectiveSourceChars >= 1_000 ? "source_doc" : "raw_notes") : "topic_seed",
      shouldOfferOutlineImport: false,
    };
  }

  if (options?.hasExistingMap || MAP_EDIT_RE.test(trimmed)) {
    return { inputKind: "map_edit", shouldOfferOutlineImport: false };
  }

  if (URL_ONLY_RE.test(trimmed)) {
    return { inputKind: "url_reference", shouldOfferOutlineImport: false };
  }

  // If caller attached source passages explicitly, distinguish concise/medium raw_notes from long source_doc
  if (hasSourcePassages) {
    const looksLikeLongDoc =
      effectiveSourceChars >= 1_200 ||
      (effectiveSourceChars >= 900 && LONG_SOURCE_DOC_RE.test(trimmed));
    return {
      inputKind: looksLikeLongDoc ? "source_doc" : "raw_notes",
      shouldOfferOutlineImport: false,
    };
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/u, ""))
    .filter((line) => line.trim().length > 0);

  if (lines.length >= 2) {
    let structuredCount = 0;
    let indentedCount = 0;
    let totalLineLen = 0;
    let sentencePunctuationLines = 0;

    for (const line of lines) {
      totalLineLen += line.trim().length;
      if (STRUCTURED_LINE_RE.test(line)) structuredCount += 1;
      if (INDENTED_LINE_RE.test(line)) indentedCount += 1;
      if (/[。！？；.!?;]\s*$/u.test(line.trim()) && line.trim().length > 35) {
        sentencePunctuationLines += 1;
      }
    }

    const avgLineLen = totalLineLen / lines.length;
    const structuredRatio = structuredCount / lines.length;
    const hasHeadingOrBulletHierarchy =
      (structuredCount >= 2 && (structuredRatio >= 0.5 || (structuredCount >= 1 && indentedCount >= 1))) ||
      (structuredCount >= 1 && indentedCount >= 1 && avgLineLen <= 55 && sentencePunctuationLines === 0);
    const looksLikePureIndentedOutline = indentedCount >= 2 && avgLineLen <= 55 && sentencePunctuationLines / lines.length < 0.35;

    // Exclude prompt-injection separator lines or long pasted prose from being misclassified as structured outlines
    if ((hasHeadingOrBulletHierarchy || looksLikePureIndentedOutline) && trimmed.length < 4000 && !PROMPT_INJECTION_RE.test(trimmed)) {
      return { inputKind: "structured_outline", shouldOfferOutlineImport: true };
    }

    // Check if the multi-line text is a long source document vs raw notes / meeting transcript
    if (trimmed.length >= 1_350 || (trimmed.length >= 900 && LONG_SOURCE_DOC_RE.test(trimmed))) {
      return { inputKind: "source_doc", shouldOfferOutlineImport: false };
    }

    // Short 2-line prompt containing a separator/instruction override with no pasted raw notes stays topic_seed
    if (lines.length <= 3 && trimmed.length < 240 && PROMPT_INJECTION_RE.test(trimmed)) {
      return { inputKind: "topic_seed", shouldOfferOutlineImport: false };
    }

    return { inputKind: "raw_notes", shouldOfferOutlineImport: false };
  }

  if (trimmed.length >= 1_350) {
    return { inputKind: "source_doc", shouldOfferOutlineImport: false };
  }

  if (URL_IN_TEXT_RE.test(trimmed) && trimmed.length <= 260 && !PROMPT_INJECTION_RE.test(trimmed)) {
    return { inputKind: "url_reference", shouldOfferOutlineImport: false };
  }

  if (QUESTION_MARK_RE.test(trimmed) || QUESTION_LEAD_RE.test(trimmed)) {
    return { inputKind: "question", shouldOfferOutlineImport: false };
  }

  return { inputKind: "topic_seed", shouldOfferOutlineImport: false };
}

export function extractDeterministicConstraints(prompt: string): IntentConstraints {
  const constraints: IntentConstraints = {};

  const detectedLanguage = inferPromptLanguage(prompt);
  if (detectedLanguage) {
    constraints.language = detectedLanguage;
  }

  // Extract explicit branch count (e.g. "5个维度", "4 branches", "3 phases")
  const branchMatchZh = prompt.match(/([2-9]|1[0-2])\s*(?:个|大|条|项)?\s*(?:一级)?(?:分支|维度|方面|模块|阶段|象限|柱|板块)/u);
  const branchMatchEn = prompt.match(/\b([2-9]|1[0-2])\s+(?:main\s+)?(?:branches|pillars|dimensions|phases|steps|stages|quadrants|sections|categories)\b/i);
  const branchCountRaw = branchMatchZh?.[1] ?? branchMatchEn?.[1];
  if (branchCountRaw) {
    const parsed = Number(branchCountRaw);
    if (Number.isInteger(parsed) && parsed >= 2 && parsed <= 12) {
      constraints.targetBranchCount = parsed;
    }
  }

  // Extract time horizon (e.g. "Q3", "90天", "6 months", "2026年")
  const horizonMatch = prompt.match(/((?:202\d|203\d)\s*年?(?:\s*Q[1-4])?|Q[1-4](?:\s*-\s*Q[1-4])?|\d+\s*(?:天|周|个月|月|年|days?|weeks?|months?|years?))/i);
  if (horizonMatch?.[1]) {
    constraints.timeHorizon = horizonMatch[1].trim().slice(0, 80);
  }

  // Extract explicit mustInclude terms after "必须包含/包括/涵盖/must include/cover"
  const mustMatch = prompt.match(/(?:必须包含|必须涵盖|需要包含|重点涵盖|must\s+include|must\s+cover)[:：\s]*([^。！？.\n]{2,140})/i);
  if (mustMatch?.[1]) {
    const clause = mustMatch[1].split(/(?:不要包含|不包括|排除|避免提及|勿包含|exclude\b|excluding\b|do\s+not\s+include\b|don't\s+include\b|avoid\s+including\b|without\s+mentioning\b)/i)[0] ?? "";
    const items = clause
      .split(/[、,，/；;和与&]|(?:\band\b)/i)
      .map((s) => s.trim().replace(/^["'「《]|["'」》]$/g, ""))
      .filter((s) => s.length >= 2 && s.length <= 60)
      .slice(0, 8);
    if (items.length > 0) constraints.mustInclude = items;
  }

  // Extract explicit exclude terms after "不要包含/排除/不包括/exclude/do not include/without mentioning"
  const excludeMatch = prompt.match(/(?:不要包含|不要涉及|不包括|排除|勿包含|避免提及|do\s+not\s+include|don't\s+include|do\s+not\s+mention|exclude|excluding|without\s+mentioning|omit)[:：\s]*([^。！？.\n]{2,140})/i);
  if (excludeMatch?.[1]) {
    const clause = excludeMatch[1].split(/(?:必须包含|必须涵盖|must\s+include|must\s+cover)/i)[0] ?? "";
    const items = clause
      .split(/[、,，/；;和与或&]|(?:\b(?:and|or)\b)/i)
      .map((s) => s.trim().replace(/^["'「《]|["'」》]$/g, "").replace(/(?:相关内容|等内容|内容|等)$/, "").trim())
      .filter((s) => s.length >= 2 && s.length <= 60)
      .slice(0, 8);
    if (items.length > 0) constraints.exclude = items;
  }

  if (TASK_HINT_RE.test(prompt)) constraints.includeTasks = true;
  if (METRIC_HINT_RE.test(prompt)) constraints.includeMetrics = true;
  if (RISK_HINT_RE.test(prompt)) constraints.includeRisks = true;

  return constraints;
}

export function inferQuickIntentHints(
  rawInput: string,
  options?: {
    hasSourcePassages?: boolean;
    sourceChars?: number;
    hasExistingMap?: boolean;
    hints?: UserIntentHints;
    locale?: Locale;
  },
): QuickIntentInference {
  const text = rawInput.trim();
  const hasSourcePassages = Boolean(options?.hasSourcePassages);
  const hints = options?.hints;
  const fallbackTopic = options?.locale && !isChineseLocale(options.locale) ? "Mind Map" : "思维导图";

  // When rawInput combines a user instruction line + blank line + pasted source body,
  // focus archetype classification on the instruction head so body terms don't hijack intent.
  const blankSplitIdx = text.indexOf("\n\n");
  const primaryPrompt =
    blankSplitIdx > 0 && blankSplitIdx <= 280 && text.length - blankSplitIdx >= 140
      ? text.slice(0, blankSplitIdx).trim()
      : text;
  const embeddedSourceLen =
    blankSplitIdx > 0 && blankSplitIdx <= 280 && text.length - blankSplitIdx >= 140
      ? text.slice(blankSplitIdx + 2).trim().length
      : 0;
  const effectiveSourceChars = options?.sourceChars ?? (hasSourcePassages ? embeddedSourceLen || text.length : embeddedSourceLen);
  const effectiveHasSource = hasSourcePassages || embeddedSourceLen >= 120;

  const { inputKind: detectedInputKind, shouldOfferOutlineImport } = classifyInputKind(
    effectiveHasSource && !hasSourcePassages ? primaryPrompt : text,
    effectiveHasSource,
    { sourceChars: effectiveSourceChars, hasExistingMap: options?.hasExistingMap },
  );
  // If raw text was a strict markdown/indented outline without separate source passages, preserve structured_outline
  const outlineCheck = !hasSourcePassages ? classifyInputKind(text, false, { hasExistingMap: options?.hasExistingMap }) : null;
  const finalDetectedKind: IntentInputKind =
    outlineCheck?.inputKind === "structured_outline"
      ? "structured_outline"
      : outlineCheck?.inputKind === "map_edit"
        ? "map_edit"
        : detectedInputKind;

  const inputKind = hints?.inputKind ?? finalDetectedKind;
  const constraints = extractDeterministicConstraints(primaryPrompt);

  // Classify goal archetype primarily on the user's instruction (`primaryPrompt`)
  const classifyTarget = primaryPrompt;
  let bestArchetype: IntentGoalArchetype;
  let bestStructure: MindmapStructure = "mindmap";
  let bestScore: number;

  if (PROMPT_INJECTION_RE.test(classifyTarget) && !effectiveHasSource) {
    bestArchetype = "brainstorm_strategy";
    bestStructure = "mindmap";
    bestScore = 4.0;
  } else if (effectiveHasSource) {
    // Source-grounded input defaults to source_synthesis unless the instruction explicitly asks for meeting_sop or root_cause
    if (/(?:会议纪要|周会|meeting\s+notes|sop\b|runbook|值班|standard\s+operating\s+procedure)/i.test(classifyTarget)) {
      bestArchetype = "meeting_sop";
      bestStructure = "logic";
      bestScore = 4.2;
    } else if (/(?:postmortem|根因|复盘|故障|incident)/i.test(classifyTarget)) {
      bestArchetype = "root_cause";
      bestStructure = "fishbone";
      bestScore = 4.5;
    } else {
      bestArchetype = "source_synthesis";
      bestStructure = "logic";
      bestScore = 3.6;
    }
  } else if (/(?:summarize.*subtree|executive\s+takeaway)/i.test(classifyTarget)) {
    bestArchetype = "source_synthesis";
    bestStructure = "logic";
    bestScore = 3.8;
  } else {
    bestArchetype = "brainstorm_strategy";
    bestScore = 1.0;

    for (const rule of ARCHETYPE_RULES) {
      if (rule.pattern.test(classifyTarget) && rule.weight > bestScore) {
        bestScore = rule.weight;
        bestArchetype = rule.archetype;
        bestStructure = rule.structure;
      }
    }

    // Nuanced disambiguation when multiple domain words co-occur in the same prompt:
    // 1. Explicit brainstorm/strategy framing beats incidental "compared to Miro" or "benchmark reports"
    if (
      bestArchetype === "decision_compare" &&
      /(?:brainstorm|content\s+flywheel|differentiation\s+angles?|monetization\s+levers?|go-to-market|retention\s+and\s+expansion|partnership\s+strategy|策划|发散|护城河|会员体系)/i.test(classifyTarget)
    ) {
      bestArchetype = "brainstorm_strategy";
      bestStructure = "mindmap";
    }
    // 2. Explicit study/book/notes/docs summary beats incidental "architecture", "distributed", or "B-tree vs GIN"
    if (
      (bestArchetype === "system_breakdown" || bestArchetype === "decision_compare") &&
      /(?:学习笔记|读书笔记|知识体系|核心原理|study\s+(?:map|guide|notes)|summarize\s+key\s+concepts|\bddia\b)/i.test(classifyTarget)
    ) {
      bestArchetype = "knowledge_study";
      bestStructure = "mindmap";
    }
    // 3. Explicit org chart beats incidental engineering/platform words
    if (/(?:组织架构|org\s*chart|organization\s+chart|汇报关系)/i.test(classifyTarget)) {
      bestArchetype = "org_hierarchy";
      bestStructure = "org";
    }
    // 4. Explicit onboarding/execution checklist beats meeting_sop's generic `checklist`
    if (
      bestArchetype === "meeting_sop" &&
      !/(?:会议|周会|sop\b|runbook|值班|meeting\s+notes|standard\s+operating)/i.test(classifyTarget) &&
      /(?:onboarding|sprint|roadmap|排期|路线图|行动计划|wbs|milestone|备考)/i.test(classifyTarget)
    ) {
      bestArchetype = "execution_plan";
      bestStructure = "timeline";
    }
    // 5. Explicit SRE critique / root cause on existing map
    if (/(?:critique.*sre|single\s+points?\s+of\s+failure)/i.test(classifyTarget)) {
      bestArchetype = "root_cause";
      bestStructure = "fishbone";
    }
  }

  // Refine structure based on strong structural cues in the instruction
  if (MATRIX_HINT_RE.test(classifyTarget) && bestArchetype === "decision_compare") {
    bestStructure = "matrix";
  } else if (TIMELINE_HINT_RE.test(classifyTarget) && (bestArchetype === "execution_plan" || bestArchetype === "knowledge_study" || /历史|朝代|沿革|演进史|发展史|history\s+of/i.test(classifyTarget))) {
    bestStructure = "timeline";
  } else if (INDENTED_HINT_RE.test(classifyTarget)) {
    bestStructure = "indented";
  } else if (LOGIC_HINT_RE.test(classifyTarget) && bestStructure === "mindmap") {
    bestStructure = "logic";
  }

  const goalArchetype = hints?.goalArchetype ?? bestArchetype;
  const recommendedStructure = resolveRequestedStructure({ prompt: rawInput, userIntentHints: hints }) ??
    defaultStructureForArchetype(goalArchetype, bestStructure, classifyTarget);

  // Granularity heuristic
  let granularity: IntentGranularity = "standard";
  if (hints?.granularity) {
    granularity = hints.granularity;
  } else if (DEEP_HINT_RE.test(classifyTarget) || constraints.includeTasks || inputKind === "source_doc") {
    granularity = "deep_actionable";
  } else if (EXEC_HINT_RE.test(classifyTarget)) {
    granularity = "executive";
  }

  // Ambiguity scoring (0 = crystal clear, 1 = completely underspecified)
  const compact = classifyTarget.replace(/\s+/g, " ").trim();
  const compactNoSpaceLen = compact.replace(/\s+/g, "").length;
  const isCjk = CJK_CHAR_RE.test(compact);
  const wordCount = compact ? compact.split(/\s+/).length : 0;
  const charCount = compact.length;
  const lower = compact.toLowerCase();

  const isClearTopicalSubject = /(?:历史|朝代|沿革|攻略|游记|简介|演进|发展史|传记|地理|文化|美食|景点|百科|作品|画作|名画|画家|导览|赏析|博物馆|美术馆|艺术|展览|history\s+of|guide\s+to|overview\s+of|masterpieces?)/i.test(compact);
  let ambiguityScore = 0.22;
  const isShortAmbiguous =
    inputKind !== "source_doc" &&
    inputKind !== "raw_notes" &&
    inputKind !== "structured_outline" &&
    inputKind !== "map_edit" &&
    inputKind !== "url_reference" &&
    !effectiveHasSource &&
    !isClearTopicalSubject &&
    (
      VAGUE_ONE_WORD_ZH.has(lower) ||
      VAGUE_ONE_WORD_EN.has(lower) ||
      (isCjk && compactNoSpaceLen <= 6) ||
      (!isCjk && wordCount <= 2 && compactNoSpaceLen <= 12)
    );

  if (inputKind === "source_doc") {
    ambiguityScore = 0.42;
  } else if (inputKind === "raw_notes" || inputKind === "structured_outline" || inputKind === "map_edit") {
    ambiguityScore = 0.15;
  } else if (inputKind === "url_reference") {
    ambiguityScore = 0.2;
  } else if (isShortAmbiguous) {
    ambiguityScore = 0.82;
  } else if ((isCjk && charCount <= 10 && bestScore < 3.0) || (!isCjk && wordCount <= 3 && bestScore < 3.0)) {
    ambiguityScore = 0.58;
  } else if (bestScore >= 3.2 || Object.keys(constraints).length >= 2 || charCount >= 32) {
    ambiguityScore = 0.16;
  }

  // Explicit user hints significantly reduce ambiguity
  if (hints?.goalArchetype || hints?.structure || hints?.granularity) {
    ambiguityScore = Math.max(0.1, ambiguityScore - 0.42);
  }

  // Grounding policy heuristic (strictly decouples Tavily!)
  let groundingPolicy: IntentGroundingPolicy;
  if (hints?.researchMode === "off") {
    groundingPolicy = effectiveHasSource ? "user_sources_only" : "none";
  } else if (hints?.researchMode === "deep") {
    groundingPolicy = "web_verify";
  } else if (hints?.groundingPolicy) {
    groundingPolicy = hints.groundingPolicy;
  } else if (inputKind === "source_doc" || inputKind === "raw_notes" || effectiveHasSource) {
    groundingPolicy = "user_sources_only";
  } else if (inputKind === "map_edit" || inputKind === "structured_outline" || isShortAmbiguous) {
    groundingPolicy = "none";
  } else if (inputKind === "url_reference") {
    groundingPolicy = "web_verify";
  } else if (
    !PERSONAL_OR_PRIVATE_RE.test(classifyTarget) &&
    !PROMPT_INJECTION_RE.test(classifyTarget) &&
    (
      EXPLICIT_WEB_VERIFY_RE.test(classifyTarget) ||
      (goalArchetype === "decision_compare" && VENDOR_FACT_COMPARE_RE.test(classifyTarget))
    )
  ) {
    groundingPolicy = "web_verify";
  } else {
    groundingPolicy = "none";
  }

  // Adaptive Tier A / B / C recommendation
  const expectedTier: "A" | "B" | "C" =
    inputKind === "source_doc"
      ? "C"
      : ambiguityScore >= 0.7
        ? "B"
        : "A";

  const firstLine = classifyTarget.split(/\r?\n/).find((l) => l.trim().length > 0) ?? classifyTarget;
  const topic = summarizePromptTopic(
    firstLine.length > 120 ? firstLine.slice(0, 120) : firstLine,
    fallbackTopic,
  );

  const confidence = Math.max(0.2, Math.min(0.96, 1 - ambiguityScore * 0.7));

  return {
    inputKind,
    goalArchetype,
    recommendedStructure,
    granularity,
    groundingPolicy,
    expectedTier,
    ambiguityScore: Math.round(ambiguityScore * 100) / 100,
    topic,
    constraints,
    confidence: Math.round(confidence * 100) / 100,
    shouldOfferOutlineImport: outlineCheck?.shouldOfferOutlineImport ?? shouldOfferOutlineImport,
  };
}

function defaultStructureForArchetype(
  archetype: IntentGoalArchetype,
  detected: MindmapStructure,
  text: string,
): MindmapStructure {
  if (archetype === "decision_compare") {
    return MATRIX_HINT_RE.test(text) && !/decision\s+matrix.*(?:versus|vs\.?)|对比.*(?:pricing|定价|延迟)/i.test(text)
      ? "matrix"
      : "treeTable";
  }
  if (MATRIX_HINT_RE.test(text) && archetype !== "brainstorm_strategy" && archetype !== "execution_plan") {
    return "matrix";
  }
  if (INDENTED_HINT_RE.test(text)) return "indented";
  if (/历史|朝代|沿革|演进史|发展史|history\s+of/i.test(text) && (archetype === "knowledge_study" || archetype === "brainstorm_strategy")) {
    return "timeline";
  }
  switch (archetype) {
    case "execution_plan":
      return "timeline";
    case "root_cause":
      return "fishbone";
    case "system_breakdown":
      return "brace";
    case "org_hierarchy":
      return "org";
    case "meeting_sop":
      return "logic";
    case "source_synthesis":
      return detected !== "mindmap" ? detected : "logic";
    case "brainstorm_strategy":
    case "knowledge_study":
    default:
      return detected;
  }
}

/**
 * Splits long prose, meeting transcripts, PRDs, or raw notes into compact
 * line-located `AiSourcePassageInput[]` chunks (up to 24 passages) for
 * grounded generation and EvidenceDrawer citations.
 */
export function extractSourcePassages(
  rawText: string,
  options?: ExtractSourcePassagesOptions,
): AiSourcePassageInput[] {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const sourceName = (options?.sourceName?.trim() || "Pasted Source").slice(0, 120);
  const sourceKind = options?.sourceKind ?? "text";
  const url = options?.url && /^https?:\/\//i.test(options.url.trim()) ? options.url.trim() : undefined;
  const maxPassages = Math.max(1, Math.min(24, options?.maxPassages ?? 24));
  const maxQuoteChars = Math.max(120, Math.min(800, options?.maxQuoteChars ?? 600));
  const minPassageChars = Math.max(1, options?.minPassageChars ?? 24);

  const lines = normalized.split("\n");
  interface RawBlock {
    startLine: number;
    endLine: number;
    text: string;
  }

  const blocks: RawBlock[] = [];
  let currentLines: string[] = [];
  let startLine = 1;

  const flush = (endLine: number) => {
    if (currentLines.length === 0) return;
    const joined = currentLines.join("\n").trim();
    if (joined) {
      blocks.push({ startLine, endLine, text: joined });
    }
    currentLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    const trimmed = line.trim();
    const isHeading = /^#{1,6}\s+\S/.test(trimmed) || /^(?:第[一二三四五六七八九十\d]+[章节部分]|[一二三四五六七八九十]+[、.．])\s*\S/u.test(trimmed);

    if (!trimmed) {
      flush(lineNo - 1);
      continue;
    }

    if (isHeading && currentLines.length > 0) {
      flush(lineNo - 1);
    }

    if (currentLines.length === 0) {
      startLine = lineNo;
    }

    const projectedLen = currentLines.reduce((acc, item) => acc + item.length + 1, 0) + trimmed.length;
    if (projectedLen > maxQuoteChars && currentLines.length > 0) {
      flush(lineNo - 1);
      startLine = lineNo;
    }
    currentLines.push(trimmed);
  }
  flush(lines.length);

  // Merge neighboring blocks so short headings attach to their paragraph body,
  // and pack contiguous blocks up to maxQuoteChars when block count exceeds maxPassages
  // so long interviews/transcripts retain full coverage without silently dropping paragraphs.
  const merged: RawBlock[] = [];
  for (const block of blocks) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      (prev.text.length < minPassageChars || prev.text.length + block.text.length + 1 <= maxQuoteChars) &&
      blocks.length > maxPassages
    ) {
      prev.endLine = block.endLine;
      prev.text = `${prev.text}\n${block.text}`;
    } else if (prev && prev.text.length < minPassageChars && prev.text.length + block.text.length + 1 <= maxQuoteChars) {
      prev.endLine = block.endLine;
      prev.text = `${prev.text}\n${block.text}`;
    } else {
      merged.push({ ...block });
    }
  }

  // Split any oversized single-paragraph block cleanly into sub-passages
  const chunked: RawBlock[] = [];
  for (const block of merged) {
    if (block.text.length <= maxQuoteChars) {
      chunked.push(block);
      continue;
    }
    let offset = 0;
    while (offset < block.text.length) {
      let sliceEnd = Math.min(block.text.length, offset + maxQuoteChars);
      if (sliceEnd < block.text.length) {
        const boundary = Math.max(
          block.text.lastIndexOf("。", sliceEnd - 1),
          block.text.lastIndexOf(". ", sliceEnd - 1),
          block.text.lastIndexOf("\n", sliceEnd - 1),
        );
        if (boundary > offset + maxQuoteChars * 0.45) {
          sliceEnd = boundary + 1;
        }
      }
      if (sliceEnd < block.text.length && /[\uD800-\uDBFF]/.test(block.text[sliceEnd - 1])) sliceEnd--;
      const piece = block.text.slice(offset, sliceEnd).trim();
      if (piece) {
        chunked.push({ startLine: block.startLine, endLine: block.endLine, text: piece });
      }
      offset = sliceEnd;
    }
  }

  // Re-pack adjacent sub-chunks up to maxQuoteChars if splitting pushed count above maxPassages
  let packed = chunked;
  if (chunked.length > maxPassages) {
    packed = [];
    for (const piece of chunked) {
      const prev = packed[packed.length - 1];
      if (prev && prev.text.length + piece.text.length + 1 <= maxQuoteChars) {
        prev.endLine = Math.max(prev.endLine, piece.endLine);
        prev.text = `${prev.text}\n${piece.text}`;
      } else {
        packed.push({ ...piece });
      }
    }
  }

  // If still > maxPassages (very long document exceeding maxPassages * maxQuoteChars),
  // sample evenly across start, middle, and end so tail conclusions aren't dropped
  let selected = packed;
  if (packed.length > maxPassages) {
    selected = [];
    for (let i = 0; i < maxPassages; i++) {
      const idx = Math.min(
        packed.length - 1,
        Math.round((i * (packed.length - 1)) / Math.max(1, maxPassages - 1)),
      );
      selected.push(packed[idx]);
    }
  }

  return selected.map((block, index) => ({
    id: `src-${index + 1}`,
    sourceName,
    sourceKind,
    locator: block.startLine === block.endLine ? `L${block.startLine}` : `L${block.startLine}-L${block.endLine}`,
    quote: block.text.slice(0, maxQuoteChars),
    ...(url ? { url } : {}),
  }));
}

/**
 * Converts a `MindmapIntentSpec` into Wave 1's persisted `SheetIntentProfile`
 * so downstream follow-up turns, Red Team audits, and document compilers retain
 * the sheet's true goal and constraints.
 */
export function intentSpecToSheetProfile(spec: MindmapIntentSpec): SheetIntentProfile {
  const constraints: string[] = [];
  if (spec.constraints.language) constraints.push(`Language: ${spec.constraints.language}`);
  if (spec.constraints.targetBranchCount) constraints.push(`Branches: ${spec.constraints.targetBranchCount}`);
  if (spec.constraints.timeHorizon) constraints.push(`Horizon: ${spec.constraints.timeHorizon}`);
  if (spec.constraints.includeTasks) constraints.push("Include actionable tasks");
  if (spec.constraints.includeMetrics) constraints.push("Include measurable metrics");
  if (spec.constraints.includeRisks) constraints.push("Include risks & mitigations");
  for (const item of spec.constraints.mustInclude ?? []) {
    constraints.push(`Must include: ${item}`);
  }
  for (const item of spec.constraints.exclude ?? []) {
    constraints.push(`Exclude: ${item}`);
  }

  const criteria = spec.ambiguity.assumptions
    .filter((a) => a.key !== "goalArchetype" && a.key !== "structure" && a.key !== "granularity")
    .slice(0, 6)
    .map((a) => `${a.label || a.key}: ${a.value}`.slice(0, 200));

  const audienceParts = [spec.audienceAndTone.role, spec.audienceAndTone.domain].filter(Boolean);
  const audience = audienceParts.length > 0 ? audienceParts.join(" · ").slice(0, 160) : undefined;

  return {
    goal: (spec.goalSummary || spec.topic).slice(0, 500),
    scenario: spec.goalArchetype.slice(0, 80),
    ...(audience ? { audience } : {}),
    tone: spec.audienceAndTone.tone,
    granularity: spec.granularity,
    ...(constraints.length > 0 ? { constraints: constraints.slice(0, 24).map((c) => c.slice(0, 200)) } : {}),
    ...(criteria.length > 0 ? { criteria: criteria.slice(0, 24) } : {}),
    ...(spec.sourceSummary ? { sourceSummary: spec.sourceSummary.slice(0, 1000) } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Generates contextual post-generation 1-click steering ("Pivot Chips") tailored
 * to the generated sheet's archetype, structure, and locale.
 * Labels/descriptions follow the UI `locale`, while the prompt sent back to the LLM
 * follows the map's content language (`spec.constraints.language` / `spec.topic`) so
 * pivoting layout/angle never flips a Chinese map into English (or vice versa).
 */
export function buildPivotSuggestions(
  spec: Pick<MindmapIntentSpec, "topic" | "goalArchetype" | "recommendedStructure" | "granularity"> & {
    constraints?: MindmapIntentSpec["constraints"];
  },
  locale: Locale = "zh",
): PivotSuggestion[] {
  const isUiEn = !isChineseLocale(locale);
  const contentLocale = resolveContentLocale(spec, locale);
  const explicitLang = spec.constraints?.language;
  const isPromptEn = !isChineseLocale(contentLocale);
  const langSuffix =
    explicitLang && !/^(?:chinese|english|zh|en)$/i.test(explicitLang)
      ? isPromptEn
        ? ` Keep all generated content in ${explicitLang}.`
        : ` 请保持全部生成内容使用 ${explicitLang}。`
      : "";
  const suggestions: PivotSuggestion[] = [];

  if (spec.goalArchetype !== "execution_plan") {
    suggestions.push({
      id: "pivot-execution",
      label: isUiEn ? "Turn into Action Plan" : "转为可执行计划",
      description: isUiEn ? "Restructure with milestones, owners & tasks" : "按阶段里程碑、任务项与负责人重构",
      kind: "enrich_tasks",
      prompt: (isPromptEn
        ? `Reframe "${spec.topic}" as an actionable execution plan with phased milestones, concrete tasks, owners, and key metrics.`
        : `围绕「${spec.topic}」重构为可执行落地计划，包含分阶段里程碑、待办任务项、责任角色与验收指标。`) + langSuffix,
      goalArchetype: "execution_plan",
      structure: "timeline",
      granularity: "deep_actionable",
      action: "generate_map",
    });
  } else {
    suggestions.push({
      id: "pivot-risks",
      label: isUiEn ? "Add Risk & Contingency Matrix" : "补齐风险与应对矩阵",
      description: isUiEn ? "Map key blockers, impact & mitigations" : "补充关键阻塞风险、影响等级与降级预案",
      kind: "pivot_angle",
      prompt: (isPromptEn
        ? `Reframe "${spec.topic}" around key execution risks, dependencies, impact/likelihood ratings, and mitigation plans.`
        : `围绕「${spec.topic}」梳理关键执行风险、上下游依赖、影响评估与应急预案。`) + langSuffix,
      goalArchetype: "root_cause",
      structure: "matrix",
      granularity: "deep_actionable",
      action: "generate_map",
    });
  }

  if (spec.recommendedStructure !== "treeTable" && spec.recommendedStructure !== "matrix") {
    suggestions.push({
      id: "pivot-compare",
      label: isUiEn ? "Compare Options in Table" : "切为多维对比树表",
      description: isUiEn ? "Compare trade-offs with structured criteria" : "用结构化属性列横向对比方案优劣",
      kind: "switch_structure",
      prompt: (isPromptEn
        ? `Restructure "${spec.topic}" as a multi-criteria decision comparison table with structured properties (cost, effort, impact, risk).`
        : `将「${spec.topic}」重塑为多方案多维度对比树表，补齐成本、收益、风险与推荐度属性列。`) + langSuffix,
      goalArchetype: "decision_compare",
      structure: "treeTable",
      granularity: spec.granularity,
      action: "generate_map",
    });
  } else {
    suggestions.push({
      id: "pivot-mindmap",
      label: isUiEn ? "Switch to Mind Map View" : "切为发散思维导图",
      description: isUiEn ? "Reorganize visually around core themes" : "按核心主题发散展开，便于全局浏览",
      kind: "switch_structure",
      prompt: (isPromptEn
        ? `Reorganize "${spec.topic}" as a balanced bilateral mind map highlighting core themes and connections.`
        : `将「${spec.topic}」重排为左右平衡思维导图，突出核心脉络与分支关联。`) + langSuffix,
      goalArchetype: "brainstorm_strategy",
      structure: "mindmap",
      granularity: spec.granularity,
      action: "generate_map",
    });
  }

  if (spec.granularity !== "deep_actionable") {
    suggestions.push({
      id: "pivot-deeper",
      label: isUiEn ? "Go Deeper (+Notes & Metrics)" : "展开更深一层（含备注与指标）",
      description: isUiEn ? "Add concrete details, metrics & markdown notes" : "补充可落地的细节、量化指标与长备注",
      kind: "adjust_granularity",
      prompt: (isPromptEn
        ? `Deepen "${spec.topic}" to deep actionable granularity with concrete sub-steps, quantitative metrics, and detailed Markdown notes on key nodes.`
        : `将「${spec.topic}」深化至落地级颗粒度，为关键分支补充可执行细节、量化指标与结构化备注。`) + langSuffix,
      goalArchetype: spec.goalArchetype,
      structure: spec.recommendedStructure,
      granularity: "deep_actionable",
      action: "generate_map",
    });
  } else {
    suggestions.push({
      id: "pivot-executive",
      label: isUiEn ? "Condense to Executive Brief" : "精简为高管一页纸",
      description: isUiEn ? "Distill to 2–3 crisp levels for presentation" : "收拢至 2–3 层核心结论，适合汇报演示",
      kind: "adjust_granularity",
      prompt: (isPromptEn
        ? `Condense "${spec.topic}" into an executive-level brief (2–3 crisp levels, clear headline takeaways, concise titles).`
        : `将「${spec.topic}」精简为高管汇报级一页纸导图（2–3 层核心结论，标题凝练直击要点）。`) + langSuffix,
      goalArchetype: spec.goalArchetype,
      structure: spec.recommendedStructure,
      granularity: "executive",
      action: "generate_map",
    });
  }

  suggestions.push({
    id: "pivot-red-team",
    label: isUiEn ? "Red Team Critique" : "Red Team 反向质检",
    description: isUiEn ? "Audit assumptions, blind spots & evidence gaps" : "排查隐含假设、反方视角与证据缺口",
    kind: "red_team",
    prompt: (isPromptEn
      ? `Run a Red Team critique on "${spec.topic}" to uncover unsupported claims, blind spots, and key risks.`
      : `对「${spec.topic}」进行 Red Team 反向质检，指出证据缺口、隐含假设与盲点风险。`) + langSuffix,
    action: "critique",
  });

  return suggestions.slice(0, 4);
}
