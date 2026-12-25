import {
  buildPivotSuggestions,
  extractExplicitLanguageConstraint,
  extractSourcePassages,
  inferPromptLanguage,
  inferQuickIntentHints,
  resolveRequestedStructure,
  MindmapIntentSpecSchema,
  OutlineDraftSchema,
  type ClarifyingQuestion,
  type IntentGoalArchetype,
  type IntentGranularity,
  type MindmapIntentSpec,
  type OutlineDraft,
  type OutlineDraftBranch,
  type PivotSuggestion,
  type UserIntentHints,
} from "../../../packages/ai/src/intent.js";
import { evaluateAndRepairGeneratedMap } from "../../../packages/ai/src/quality.js";
import { isChineseLocale, type Locale } from "@mindmap/core/i18n";
import type { MindmapStructure } from "@mindmap/core";
import { cleanSearchQuery } from "./ai-search.js";
import { callAuxiliaryJsonModel, type WorkerAiRequest } from "./ai-providers.js";

const ULTRA_VAGUE_PROMPT_RE = /^(?:增长|出海|管理|架构|架构评审|性能|性能优化|安全|营销|产品|运营|团队|学习|创业|复盘|规划|战略|品牌|体验|效率|商业化|ai\s*应用|转型|创新|数据|研发|测试|部署|面试|晋升|职场|理财|growth|strategy|architecture|performance|security|marketing|product|operations|management|leadership|learning|startup|roadmap|scaling|branding|monetization|pricing|onboarding|ai|agent|agents|ai\s+agent|rust|cloud|testing|career)$/i;

function extractFirstBalancedJsonObject(text: string): Record<string, unknown> | null {
  let inString = false;
  let escape = false;
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\" && inString) { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // continue searching for next balanced object
        }
        start = -1;
      }
    }
  }
  return null;
}

export type IntentRouteTier = "A" | "B" | "C";

export interface IntentRouterResult {
  spec: MindmapIntentSpec;
  routeTier: IntentRouteTier;
  clarifyingQuestions?: ClarifyingQuestion[];
  outlineDraft?: OutlineDraft;
  routerUsedModel: boolean;
}

const STRUCTURE_LABELS_ZH: Record<MindmapStructure, string> = {
  mindmap: "思维导图",
  logic: "逻辑图",
  org: "组织结构",
  brace: "括号图",
  indented: "缩进目录",
  timeline: "时间轴",
  fishbone: "鱼骨图",
  treeTable: "树型表格",
  matrix: "矩阵图",
};

const STRUCTURE_LABELS_EN: Record<MindmapStructure, string> = {
  mindmap: "Mind Map",
  logic: "Logic Chart",
  org: "Org Chart",
  brace: "Brace Map",
  indented: "Indented Tree",
  timeline: "Timeline",
  fishbone: "Fishbone",
  treeTable: "Tree Table",
  matrix: "Matrix",
};

const ARCHETYPE_LABELS_ZH: Record<IntentGoalArchetype, string> = {
  decision_compare: "决策对比与权衡",
  execution_plan: "阶段排期与落地计划",
  root_cause: "故障/因果根因复盘",
  system_breakdown: "系统架构与模块拆解",
  knowledge_study: "知识学习与体系梳理",
  brainstorm_strategy: "策略发散与头脑风暴",
  meeting_sop: "会议纪要与标准流程 SOP",
  org_hierarchy: "组织架构与职责分工",
  source_synthesis: "原文资料忠实萃取",
};

const ARCHETYPE_LABELS_EN: Record<IntentGoalArchetype, string> = {
  decision_compare: "Decision comparison & trade-offs",
  execution_plan: "Execution roadmap & milestones",
  root_cause: "Root-cause postmortem",
  system_breakdown: "System architecture breakdown",
  knowledge_study: "Knowledge & study map",
  brainstorm_strategy: "Strategy & ideation",
  meeting_sop: "Meeting notes & SOP",
  org_hierarchy: "Organization & ownership",
  source_synthesis: "Faithful source synthesis",
};

const GRANULARITY_LABELS_ZH: Record<IntentGranularity, string> = {
  executive: "高管速览（2–3 层）",
  standard: "标准结构（3–4 层）",
  deep_actionable: "深度可执行（含任务/备注/指标）",
};

const GRANULARITY_LABELS_EN: Record<IntentGranularity, string> = {
  executive: "Executive overview (2–3 levels)",
  standard: "Standard balanced (3–4 levels)",
  deep_actionable: "Deep actionable (tasks, notes & metrics)",
};

const DEFAULT_PALETTE_FOR_ARCHETYPE: Record<IntentGoalArchetype, MindmapIntentSpec["recommendedPalette"]> = {
  decision_compare: "prism-vibrant",
  execution_plan: "aurora",
  root_cause: "sunset-coral",
  system_breakdown: "blueprint",
  knowledge_study: "xmind-rainbow",
  brainstorm_strategy: "warm-paper",
  meeting_sop: "forest-calm",
  org_hierarchy: "midnight-neon",
  source_synthesis: "minimal-ink",
};

const ARCHETYPE_DEFAULT_BRANCHES: Record<IntentGoalArchetype, { zh: string[]; en: string[] }> = {
  decision_compare: {
    zh: ["核心评估维度与权重", "备选方案横评（成本/收益/风险）", "关键权衡与边界条件", "推荐结论与落地前提"],
    en: ["Evaluation Criteria & Weights", "Candidate Options Comparison", "Key Trade-offs & Constraints", "Recommendation & Next Steps"],
  },
  execution_plan: {
    zh: ["目标与北极星验收指标", "阶段一：MVP 与关键路径", "阶段二：扩量优化与协同", "风险预案与资源分工"],
    en: ["Objectives & Success Metrics", "Phase 1: Foundation & MVP", "Phase 2: Scale & Rollout", "Risks, Owners & Guardrails"],
  },
  root_cause: {
    zh: ["现象界定与影响面", "直接触发因素", "系统性根因拆解（人/流程/技术/外部）", "短期止血与长期防复发"],
    en: ["Incident Impact & Symptoms", "Immediate Triggers", "Systemic Root Causes", "Mitigation & Prevention Actions"],
  },
  system_breakdown: {
    zh: ["核心目标与边界约束", "架构分层与核心模块", "关键数据流与接口契约", "高可用、性能与演进方向"],
    en: ["Scope & Non-Functional Goals", "Core Modules & Layers", "Data Flow & Contracts", "Reliability, Scaling & Evolution"],
  },
  knowledge_study: {
    zh: ["核心概念与底层原理", "知识体系与关键分支", "典型应用场景与案例", "常见误区与进阶实践"],
    en: ["Core Concepts & First Principles", "Key Pillars & Mental Models", "Practical Applications & Examples", "Pitfalls & Mastery Path"],
  },
  brainstorm_strategy: {
    zh: ["核心机会与用户洞察", "差异化策略方向", "高杠杆增长抓手", "验证实验与优先级排序"],
    en: ["Opportunity & User Insights", "Strategic Differentiators", "High-Leverage Growth Bets", "Experiments & Prioritization"],
  },
  meeting_sop: {
    zh: ["背景目标与核心共识", "标准执行步骤与判断分支", "关键决策与悬而未决问题", "行动项清单（负责人与截止时间）"],
    en: ["Context & Core Decisions", "Standard Operating Steps", "Open Questions & Escalations", "Action Items & Owners"],
  },
  org_hierarchy: {
    zh: ["核心职能板块与汇报线", "关键岗位与 RACI 权责边界", "跨团队协作接口", "编制节奏与能力建设"],
    en: ["Core Functions & Reporting Lines", "Key Roles & Ownership (RACI)", "Cross-Functional Interfaces", "Hiring & Capability Plan"],
  },
  source_synthesis: {
    zh: ["核心主旨与关键结论", "主要论点与事实依据", "关键数据与约束条件", "延伸待办与行动启示"],
    en: ["Executive Thesis & Takeaways", "Primary Arguments & Evidence", "Key Metrics & Constraints", "Actionable Implications"],
  },
};

function buildClarifyingQuestions(
  topic: string,
  quick: ReturnType<typeof inferQuickIntentHints>,
  locale: "zh" | "en",
): ClarifyingQuestion[] {
  const isEn = locale === "en";
  return [
    {
      id: "goal",
      question: isEn
        ? `What is your primary goal for "${topic}"?`
        : `关于「${topic}」，你最希望这张导图帮你解决什么？`,
      recommendedOptionId: quick.goalArchetype,
      allowCustom: true,
      options: [
        {
          id: "execution_plan",
          label: isEn ? "Actionable roadmap / plan" : "落地执行计划 / 路线图",
          description: isEn ? "Milestones, concrete tasks & metrics" : "含阶段里程碑、待办任务与验收指标",
          goalArchetype: "execution_plan",
          structure: "timeline",
          granularity: "deep_actionable",
        },
        {
          id: "decision_compare",
          label: isEn ? "Compare options / trade-offs" : "方案对比 / 决策权衡",
          description: isEn ? "Structured pros, cons & recommendation" : "用属性表横向对比优劣并给出结论",
          goalArchetype: "decision_compare",
          structure: "treeTable",
          granularity: "standard",
        },
        {
          id: "knowledge_study",
          label: isEn ? "Structured knowledge overview" : "系统梳理知识 / 框架全景",
          description: isEn ? "Core principles, modules & key concepts" : "厘清底层逻辑、核心脉络与要点",
          goalArchetype: "knowledge_study",
          structure: "mindmap",
          granularity: "standard",
        },
        {
          id: "root_cause",
          label: isEn ? "Diagnose problems / root causes" : "排查痛点 / 根因分析",
          description: isEn ? "Fishbone causes & concrete fixes" : "鱼骨图拆解卡点并给出改进动作",
          goalArchetype: "root_cause",
          structure: "fishbone",
          granularity: "deep_actionable",
        },
      ],
    },
    {
      id: "granularity",
      question: isEn ? "How detailed should the mind map be?" : "你期望的信息深度与颗粒度？",
      recommendedOptionId: quick.granularity,
      options: [
        {
          id: "executive",
          label: isEn ? "Executive brief (concise)" : "高管速览（精简 2–3 层）",
          description: isEn ? "15–25 crisp nodes for quick sharing" : "15–25 个凝练要点，适合汇报一页纸",
          granularity: "executive",
        },
        {
          id: "standard",
          label: isEn ? "Balanced standard map" : "标准结构（3–4 层平衡展开）",
          description: isEn ? "30–55 nodes with clear hierarchy" : "30–55 个节点，兼顾全局与重点",
          granularity: "standard",
        },
        {
          id: "deep_actionable",
          label: isEn ? "Deep actionable breakdown" : "深度落地（含任务/备注/指标）",
          description: isEn ? "Detailed steps, tasks, properties & notes" : "拆到可执行动作，补充备注与量化属性",
          granularity: "deep_actionable",
        },
      ],
    },
  ];
}

function buildOutlineDraftFromSpec(
  spec: MindmapIntentSpec,
  req: WorkerAiRequest,
  locale: "zh" | "en",
): OutlineDraft {
  const isEn = locale === "en";
  const branches: OutlineDraftBranch[] = [];

  if (req.sourcePassages && req.sourcePassages.length > 0) {
    // Derive outline skeleton headings from source passages
    const desired = Math.min(6, Math.max(3, spec.constraints.targetBranchCount ?? Math.min(5, Math.ceil(req.sourcePassages.length / 2))));
    const stride = Math.max(1, Math.floor(req.sourcePassages.length / desired));
    for (let i = 0; i < desired; i++) {
      const passage = req.sourcePassages[Math.min(req.sourcePassages.length - 1, i * stride)];
      const firstLine = passage.quote.split(/\r?\n/)[0].replace(/^#{1,6}\s*/, "").trim();
      const title = firstLine.length > 36 ? `${firstLine.slice(0, 34)}…` : firstLine || `${isEn ? "Section" : "主题"} ${i + 1}`;
      branches.push({
        id: `br-${i + 1}`,
        title,
        rationale: passage.locator ? `${passage.sourceName} (${passage.locator})` : passage.sourceName,
        includeTasks: spec.constraints.includeTasks,
      });
    }
  } else {
    const defaults = ARCHETYPE_DEFAULT_BRANCHES[spec.goalArchetype][isEn ? "en" : "zh"];
    const targetCount = spec.constraints.targetBranchCount
      ? Math.max(2, Math.min(8, spec.constraints.targetBranchCount))
      : defaults.length;
    for (let i = 0; i < targetCount; i++) {
      branches.push({
        id: `br-${i + 1}`,
        title: defaults[i] ?? (isEn ? `Pillar ${i + 1}` : `核心维度 ${i + 1}`),
        includeTasks: spec.constraints.includeTasks || spec.goalArchetype === "execution_plan",
      });
    }
  }

  const structureLabel = isEn
    ? STRUCTURE_LABELS_EN[spec.recommendedStructure]
    : STRUCTURE_LABELS_ZH[spec.recommendedStructure];
  return {
    title: spec.topic,
    structure: spec.recommendedStructure,
    granularity: spec.granularity,
    summary: isEn
      ? `Proposed ${branches.length}-branch ${structureLabel} skeleton for "${spec.topic}". Edit or confirm to generate the full map.`
      : `已围绕「${spec.topic}」规划 ${branches.length} 个主分支（${structureLabel}），确认或调整骨架后即可展开完整导图。`,
    branches,
  };
}

function applyClarificationAnswers(
  spec: MindmapIntentSpec,
  answers: Record<string, string>,
): MindmapIntentSpec {
  const next: MindmapIntentSpec = structuredClone(spec);
  const rawGoal = answers.goal?.trim();
  const goalAns = rawGoal
    ? rawGoal === "decision_compare" ||
      rawGoal === "execution_plan" ||
      rawGoal === "root_cause" ||
      rawGoal === "system_breakdown" ||
      rawGoal === "knowledge_study" ||
      rawGoal === "brainstorm_strategy" ||
      rawGoal === "meeting_sop" ||
      rawGoal === "org_hierarchy" ||
      rawGoal === "source_synthesis"
      ? rawGoal
      : /路线图|执行计划|actionable\s+roadmap|plan/i.test(rawGoal)
        ? "execution_plan"
        : /对比|决策|compare|trade-?offs?/i.test(rawGoal)
          ? "decision_compare"
          : /根因|痛点|diagnose|root\s*cause/i.test(rawGoal)
            ? "root_cause"
            : /知识|框架|overview|knowledge/i.test(rawGoal)
              ? "knowledge_study"
              : rawGoal
    : undefined;
  if (goalAns) {
    if (
      goalAns === "decision_compare" ||
      goalAns === "execution_plan" ||
      goalAns === "root_cause" ||
      goalAns === "system_breakdown" ||
      goalAns === "knowledge_study" ||
      goalAns === "brainstorm_strategy" ||
      goalAns === "meeting_sop" ||
      goalAns === "org_hierarchy" ||
      goalAns === "source_synthesis"
    ) {
      next.goalArchetype = goalAns;
      if (goalAns === "execution_plan") {
        next.recommendedStructure = "timeline";
        next.constraints.includeTasks = true;
      } else if (goalAns === "decision_compare") {
        next.recommendedStructure = "treeTable";
      } else if (goalAns === "root_cause") {
        next.recommendedStructure = "fishbone";
      } else if (goalAns === "system_breakdown") {
        next.recommendedStructure = "brace";
      } else if (goalAns === "org_hierarchy") {
        next.recommendedStructure = "org";
      } else if (goalAns === "meeting_sop") {
        next.recommendedStructure = "logic";
      } else {
        next.recommendedStructure = "mindmap";
      }
      next.recommendedPalette = DEFAULT_PALETTE_FOR_ARCHETYPE[goalAns];
    } else {
      next.goalSummary = `${next.topic}: ${goalAns}`.slice(0, 300);
    }
  }

  const rawGran = answers.granularity?.trim();
  const granAns = rawGran
    ? rawGran === "executive" || rawGran === "standard" || rawGran === "deep_actionable"
      ? rawGran
      : /高管|速览|executive|concise/i.test(rawGran)
        ? "executive"
        : /深度|落地|deep|actionable/i.test(rawGran)
          ? "deep_actionable"
          : /标准|balanced|standard/i.test(rawGran)
            ? "standard"
            : undefined
    : undefined;
  if (granAns === "executive" || granAns === "standard" || granAns === "deep_actionable") {
    next.granularity = granAns;
    if (granAns === "deep_actionable") {
      next.constraints.includeTasks = true;
    }
  }

  const structAns = answers.structure?.trim();
  if (
    structAns === "mindmap" || structAns === "logic" || structAns === "org" ||
    structAns === "brace" || structAns === "indented" || structAns === "timeline" ||
    structAns === "fishbone" || structAns === "treeTable" || structAns === "matrix"
  ) {
    next.recommendedStructure = structAns;
  }

  // After user clarification, ambiguity drops so we proceed directly to Tier A
  next.ambiguity = {
    ...next.ambiguity,
    score: 0.1,
    clarifyingQuestions: undefined,
  };
  next.routeTier = "A";
  return next;
}

function buildAssumptionsForSpec(
  goalArchetype: IntentGoalArchetype,
  recommendedStructure: MindmapStructure,
  granularity: IntentGranularity,
  isEn: boolean,
) {
  const archetypeLabel = isEn ? ARCHETYPE_LABELS_EN[goalArchetype] : ARCHETYPE_LABELS_ZH[goalArchetype];
  const granLabel = isEn ? GRANULARITY_LABELS_EN[granularity] : GRANULARITY_LABELS_ZH[granularity];
  return [
    {
      key: "goalArchetype",
      label: isEn ? "Scenario" : "场景框架",
      value: archetypeLabel,
      alternatives: isEn
        ? ["Execution roadmap", "Decision comparison", "Knowledge overview", "Root-cause analysis"]
        : ["落地执行计划", "决策对比", "知识体系梳理", "根因复盘"],
    },
    {
      key: "structure",
      label: isEn ? "Layout" : "导图结构",
      value: recommendedStructure,
      alternatives: ["mindmap", "logic", "timeline", "treeTable", "matrix", "fishbone", "brace"]
        .filter((s) => s !== recommendedStructure)
        .slice(0, 4),
    },
    {
      key: "granularity",
      label: isEn ? "Depth" : "颗粒度",
      value: granLabel,
      alternatives: isEn
        ? ["Executive brief", "Standard", "Deep actionable"]
        : ["高管速览", "标准结构", "深度可执行"],
    },
  ];
}

function applySteerOverrides(
  spec: MindmapIntentSpec,
  steer: WorkerAiRequest["steer"],
  isEn: boolean,
): MindmapIntentSpec {
  if (!steer) return spec;
  const next: MindmapIntentSpec = structuredClone(spec);
  if (steer.goalArchetype) {
    next.goalArchetype = steer.goalArchetype;
    next.recommendedPalette = DEFAULT_PALETTE_FOR_ARCHETYPE[steer.goalArchetype];
  }
  const requestedStructure = resolveRequestedStructure({ steer });
  if (requestedStructure) next.recommendedStructure = requestedStructure;
  if (steer.granularity) {
    next.granularity = steer.granularity;
  }
  const archetypeLabel = isEn ? ARCHETYPE_LABELS_EN[next.goalArchetype] : ARCHETYPE_LABELS_ZH[next.goalArchetype];
  next.goalSummary = isEn
    ? `${archetypeLabel} for "${next.topic}"`
    : `围绕「${next.topic}」构建${archetypeLabel}`;
  next.ambiguity.assumptions = buildAssumptionsForSpec(
    next.goalArchetype,
    next.recommendedStructure,
    next.granularity,
    isEn,
  );
  next.ambiguity.score = Math.min(next.ambiguity.score, 0.15);
  next.routeTier = "A";
  return next;
}

function applyRequestedStructure(spec: MindmapIntentSpec, req: WorkerAiRequest): MindmapIntentSpec {
  // Clarification can update a confirmed layout; preserve that resolved value as
  // the fallback while still giving new explicit layout choices precedence.
  const requested = resolveRequestedStructure({
    ...req,
    confirmedIntentSpec: req.confirmedIntentSpec ? spec : undefined,
  });
  if (!requested || requested === spec.recommendedStructure) return spec;
  return {
    ...spec,
    recommendedStructure: requested,
    ambiguity: {
      ...spec.ambiguity,
      assumptions: spec.ambiguity.assumptions.map((item) => item.key === "structure"
        ? { ...item, value: requested, alternatives: item.alternatives?.filter((value) => value !== requested) }
        : item),
    },
  };
}

function extractOutlineLanguageHint(outline: unknown): string | undefined {
  if (!outline || typeof outline !== "object" || Array.isArray(outline)) return undefined;
  const titles: string[] = [];
  const queue: unknown[] = [outline];
  while (queue.length > 0 && titles.length < 12) {
    const cur = queue.shift();
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) continue;
    const obj = cur as Record<string, unknown>;
    if (typeof obj.title === "string" && obj.title.trim()) {
      titles.push(obj.title.trim());
    }
    if (Array.isArray(obj.children)) {
      for (const child of obj.children) queue.push(child);
    }
  }
  return inferPromptLanguage(titles.join(" "));
}

/**
 * Deterministic Stage 0 + Stage 1 baseline intent spec builder.
 * Always executes in <1ms and guarantees a valid `MindmapIntentSpec` even
 * without an extra model round-trip or in Mock/test environments.
 */
export function buildDeterministicIntentSpec(req: WorkerAiRequest): IntentRouterResult {
  const fullLocale: Locale = req.locale ?? "zh";
  const isEn = !isChineseLocale(fullLocale);
  const promptLocale: "zh" | "en" = isEn ? "en" : "zh";
  const hasPassages = Boolean(req.sourcePassages && req.sourcePassages.length > 0);
  const totalSourceChars = (req.sourcePassages ?? []).reduce((sum, p) => sum + p.quote.length, 0) + req.prompt.length;

  // If caller already supplied a validated confirmedIntentSpec, honor it directly (Tier A)
  if (req.confirmedIntentSpec) {
    const parsed = MindmapIntentSpecSchema.safeParse(req.confirmedIntentSpec);
    if (parsed.success) {
      let spec = parsed.data;
      const explicitPromptLang = extractExplicitLanguageConstraint(req.prompt);
      if (explicitPromptLang) {
        spec.constraints = { ...spec.constraints, language: explicitPromptLang };
      } else if (!spec.constraints.language) {
        const preservedLang =
          req.userIntentHints?.language ??
          inferPromptLanguage(spec.topic) ??
          extractOutlineLanguageHint(req.context?.outline) ??
          inferPromptLanguage(req.prompt);
        if (preservedLang) {
          spec.constraints = { ...spec.constraints, language: preservedLang };
        }
      }
      if (req.clarificationAnswers && Object.keys(req.clarificationAnswers).length > 0) {
        spec = applyClarificationAnswers(spec, req.clarificationAnswers);
      }
      if (req.steer) {
        spec = applySteerOverrides(spec, req.steer, isEn);
      }
      spec = applyRequestedStructure(spec, req);
      spec.routeTier = "A";
      return { spec, routeTier: "A", routerUsedModel: false };
    }
  }

  const hints: UserIntentHints | undefined =
    req.researchMode || req.councilMode !== undefined
      ? {
          ...req.userIntentHints,
          ...(req.researchMode ? { researchMode: req.researchMode } : {}),
          ...(req.councilMode !== undefined ? { councilMode: req.councilMode } : {}),
        }
      : req.userIntentHints;
  const quick = inferQuickIntentHints(req.prompt, {
    hasSourcePassages: hasPassages,
    sourceChars: totalSourceChars,
    hints,
    locale: fullLocale,
  });

  const tone: MindmapIntentSpec["audienceAndTone"]["tone"] =
    hints?.tone ??
    (quick.goalArchetype === "execution_plan" || quick.goalArchetype === "meeting_sop"
      ? "actionable"
      : quick.goalArchetype === "knowledge_study"
        ? "pedagogical"
        : quick.goalArchetype === "brainstorm_strategy"
          ? "creative"
          : "analytical");

  const archetypeLabel = isEn ? ARCHETYPE_LABELS_EN[quick.goalArchetype] : ARCHETYPE_LABELS_ZH[quick.goalArchetype];
  const assumptions = buildAssumptionsForSpec(
    quick.goalArchetype,
    quick.recommendedStructure,
    quick.granularity,
    isEn,
  );

  const searchQuery =
    quick.groundingPolicy === "web_verify"
      ? cleanSearchQuery(req.prompt || quick.topic)
      : undefined;

  let spec: MindmapIntentSpec = {
    topic: quick.topic,
    goalSummary: isEn
      ? `${archetypeLabel} for "${quick.topic}"`
      : `围绕「${quick.topic}」构建${archetypeLabel}`,
    inputKind: quick.inputKind,
    goalArchetype: quick.goalArchetype,
    recommendedStructure: quick.recommendedStructure,
    recommendedPalette: DEFAULT_PALETTE_FOR_ARCHETYPE[quick.goalArchetype],
    granularity: quick.granularity,
    audienceAndTone: {
      ...(hints?.audience ? { role: hints.audience } : {}),
      tone,
    },
    groundingPolicy: quick.groundingPolicy,
    ...(searchQuery ? { searchQuery } : {}),
    constraints: {
      ...quick.constraints,
      ...(hints?.language ? { language: hints.language } : {}),
    },
    ambiguity: {
      score: quick.ambiguityScore,
      assumptions,
    },
    ...(hasPassages
      ? {
          sourceSummary: `${req.sourcePassages!.length} source passages (${totalSourceChars} chars) from ${req.sourcePassages![0].sourceName}`.slice(0, 1000),
        }
      : {}),
  };

  if (req.clarificationAnswers && Object.keys(req.clarificationAnswers).length > 0) {
    spec = applyClarificationAnswers(spec, req.clarificationAnswers);
  }
  if (req.steer) {
    spec = applySteerOverrides(spec, req.steer, isEn);
  }
  if (req.approvedOutline) {
    const parsedOutline = OutlineDraftSchema.safeParse(req.approvedOutline);
    if (parsedOutline.success) {
      spec.topic = parsedOutline.data.title;
      spec.recommendedStructure = parsedOutline.data.structure;
      spec.granularity = parsedOutline.data.granularity;
      spec.ambiguity.score = 0.08;
    }
  }
  spec = applyRequestedStructure(spec, req);

  // Decide adaptive tier (A = direct generate, B = fast clarify, C = outline confirmation)
  const hasExplicitConfirmation = Boolean(
    req.skipClarify ||
    req.approvedOutline ||
    req.confirmedIntentSpec ||
    req.steer ||
    (req.clarificationAnswers && Object.keys(req.clarificationAnswers).length > 0),
  );

  // Tier C: long source document (>1500 chars) or explicit outline review preference
  const isLongComplexSource = totalSourceChars > 1_500 || Boolean(hints?.preferOutlineReview);
  if (!hasExplicitConfirmation && isLongComplexSource) {
    spec.routeTier = "C";
    const outlineDraft = buildOutlineDraftFromSpec(spec, req, promptLocale);
    return {
      spec,
      routeTier: "C",
      outlineDraft,
      routerUsedModel: false,
    };
  }

  // Tier B: only pause for quick clarification on genuinely underspecified 1–2 word generic terms
  // (e.g. "增长", "growth", "AI Agent"). Clear topical subjects like "北京历史", "唐朝历史", or
  // "苏州一日游" must generate directly onto the canvas without blocking the user on a blank sheet.
  const normalizedPrompt = req.prompt.trim().replace(/[?？!！。.，,]+$/g, "").trim();
  const isUltraVagueTerm = ULTRA_VAGUE_PROMPT_RE.test(normalizedPrompt);
  if (!hasExplicitConfirmation && spec.ambiguity.score >= 0.7 && isUltraVagueTerm) {
    const clarifyingQuestions = buildClarifyingQuestions(spec.topic, quick, promptLocale);
    spec.ambiguity.clarifyingQuestions = clarifyingQuestions;
    spec.routeTier = "B";
    return {
      spec,
      routeTier: "B",
      clarifyingQuestions,
      routerUsedModel: false,
    };
  }

  spec.routeTier = "A";
  return {
    spec,
    routeTier: "A",
    routerUsedModel: false,
  };
}

export function shouldSkipGenerateMapRouterModel(
  req: WorkerAiRequest,
  baseline: IntentRouterResult,
): boolean {
  if (
    req.confirmedIntentSpec ||
    req.approvedOutline ||
    req.clarificationAnswers ||
    req.steer
  ) {
    return true;
  }
  // Tier B (clarify) and Tier C (outline_draft) exit immediately without running generation
  // or web search, so calling an external LLM router only adds latency and cost.
  if (baseline.routeTier === "B" || baseline.routeTier === "C") {
    return true;
  }
  // Source-isolated tasks have an explicit contract (sources_only / sources_plus_web); no router needed.
  if (req.sourceTask) {
    return true;
  }
  // When user explicitly turned research off and provided explicit structure/archetype hints, deterministic spec is exact.
  const explicitResearchMode = req.researchMode ?? req.userIntentHints?.researchMode;
  if (
    explicitResearchMode === "off" &&
    Boolean(req.userIntentHints?.goalArchetype || req.userIntentHints?.structure)
  ) {
    return true;
  }
  return false;
}

/**
 * Optional Stage 1 LLM-assisted intent refinement (only invoked when `env.PRO_ROUTER_MODEL`
 * is explicitly configured so existing single-LLM-call workflows and tests retain zero extra latency
 * unless operators opt into a dedicated fast router model).
 */
export async function routeGenerateMapIntent(
  env: Env,
  req: WorkerAiRequest,
  signal: AbortSignal,
): Promise<IntentRouterResult> {
  const baseline = buildDeterministicIntentSpec(req);

  // Skip LLM router call when deterministic routing is already conclusive or no PRO_ROUTER_MODEL is configured
  const dedicatedRouterModel = env.PRO_ROUTER_MODEL?.trim();
  const routerBaseUrl = (env.PRO_ROUTER_BASE_URL?.trim() || env.PRO_LLM_BASE_URL?.trim() || "").replace(/\/+$/, "");
  const routerApiKey = env.PRO_ROUTER_API_KEY?.trim() || env.PRO_LLM_API_KEY?.trim() || "";
  if (
    !dedicatedRouterModel ||
    !routerBaseUrl ||
    !routerApiKey ||
    shouldSkipGenerateMapRouterModel(req, baseline)
  ) {
    return baseline;
  }

  try {
    const baseUrl = routerBaseUrl;
    const apiKey = routerApiKey;

    const systemPrompt = [
      "You are Loomind's ultra-fast Intent Router. Classify the user's mind-map request into a compact JSON object.",
      "Output ONLY valid JSON with keys: topic, goalSummary, goalArchetype, recommendedStructure, granularity, groundingPolicy, searchQuery (optional), searchAngles (optional array of up to 3 complementary search queries), ambiguityScore (0..1).",
      "Allowed goalArchetype: decision_compare, execution_plan, root_cause, system_breakdown, knowledge_study, brainstorm_strategy, meeting_sop, org_hierarchy, source_synthesis.",
      "Allowed recommendedStructure: mindmap, logic, org, brace, indented, timeline, fishbone, treeTable, matrix.",
      "Choose the layout from the dominant content relationship: chronology -> timeline; comparable items with shared attributes -> treeTable; two-axis/quadrant classification -> matrix; reporting hierarchy -> org; composition/categories -> brace; reasoning/procedure -> logic; grouped causes -> fishbone; compact reference outline -> indented; thematic exploration -> mindmap. Honor explicit user layout choices; do not use mindmap as a universal template or vary layouts without a content reason.",
      "Allowed granularity: executive, standard, deep_actionable.",
      "Allowed groundingPolicy: none (personal plan/brainstorm/framework), user_sources_only (pasted text/notes/docs), web_verify (latest facts/product docs/pricing/tech comparisons).",
    ].join("\n");

    const rawContent = await callAuxiliaryJsonModel(
      {
        baseUrl,
        apiKey,
        model: dedicatedRouterModel,
        mode: env.PRO_ROUTER_BASE_URL?.trim() ? "auto" : ((env.PRO_LLM_API_MODE?.trim().toLowerCase() || "auto") as "auto" | "responses" | "chat"),
        cacheUnavailable: true,
      },
      {
        systemPrompt,
        userContent: JSON.stringify({
          prompt: req.prompt.slice(0, 1200),
          hasSourcePassages: Boolean(req.sourcePassages?.length),
          hints: req.userIntentHints,
          baseline: {
            goalArchetype: baseline.spec.goalArchetype,
            recommendedStructure: baseline.spec.recommendedStructure,
            groundingPolicy: baseline.spec.groundingPolicy,
          },
        }),
        temperature: 0.1,
        maxTokens: 320,
        timeoutMs: 4_500,
      },
      signal,
    );
    if (!rawContent) return baseline;

    const rawObj = extractFirstBalancedJsonObject(rawContent);
    if (!rawObj) return baseline;

    const rawAngles = Array.isArray(rawObj.searchAngles)
      ? rawObj.searchAngles
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 200))
          .slice(0, 4)
      : undefined;
    const explicitResearchMode = req.researchMode ?? req.userIntentHints?.researchMode;
    const forcedGrounding =
      explicitResearchMode === "deep"
        ? "web_verify"
        : explicitResearchMode === "off"
          ? (req.sourcePassages?.length ? "user_sources_only" : "none")
          : undefined;
    const requestedStructure = resolveRequestedStructure(req);

    const merged = MindmapIntentSpecSchema.safeParse({
      ...baseline.spec,
      ...(typeof rawObj.topic === "string" && rawObj.topic.trim() ? { topic: rawObj.topic.trim().slice(0, 120) } : {}),
      ...(typeof rawObj.goalSummary === "string" && rawObj.goalSummary.trim() ? { goalSummary: rawObj.goalSummary.trim().slice(0, 300) } : {}),
      ...(typeof rawObj.goalArchetype === "string" ? { goalArchetype: rawObj.goalArchetype } : {}),
      ...(requestedStructure
        ? { recommendedStructure: requestedStructure }
        : typeof rawObj.recommendedStructure === "string" ? { recommendedStructure: rawObj.recommendedStructure } : {}),
      ...(typeof rawObj.granularity === "string" ? { granularity: rawObj.granularity } : {}),
      ...(forcedGrounding
        ? { groundingPolicy: forcedGrounding }
        : typeof rawObj.groundingPolicy === "string"
          ? { groundingPolicy: rawObj.groundingPolicy }
          : {}),
      ...(typeof rawObj.searchQuery === "string" && rawObj.searchQuery.trim() ? { searchQuery: rawObj.searchQuery.trim().slice(0, 256) } : {}),
      ...(rawAngles && rawAngles.length > 0 ? { searchAngles: rawAngles } : {}),
      ambiguity: {
        ...baseline.spec.ambiguity,
        ...(typeof rawObj.ambiguityScore === "number" && Number.isFinite(rawObj.ambiguityScore)
          ? { score: Math.max(0, Math.min(1, rawObj.ambiguityScore)) }
          : {}),
      },
    });

    if (!merged.success) return baseline;
    const spec = merged.data;
    const fullLocale: Locale = req.locale ?? "zh";
    const promptLocale: "zh" | "en" = isChineseLocale(fullLocale) ? "zh" : "en";
    const totalSourceChars = (req.sourcePassages ?? []).reduce((sum, p) => sum + p.quote.length, 0) + req.prompt.length;

    if (!req.skipClarify && totalSourceChars > 1_500) {
      spec.routeTier = "C";
      return {
        spec,
        routeTier: "C",
        outlineDraft: buildOutlineDraftFromSpec(spec, req, promptLocale),
        routerUsedModel: true,
      };
    }

    const normalizedPrompt = req.prompt.trim().replace(/[?？!！。.，,]+$/g, "").trim();
    const isUltraVagueTerm = ULTRA_VAGUE_PROMPT_RE.test(normalizedPrompt);
    if (!req.skipClarify && spec.ambiguity.score >= 0.7 && isUltraVagueTerm && !req.userIntentHints?.goalArchetype) {
      const quick = inferQuickIntentHints(req.prompt, { locale: fullLocale });
      const questions = buildClarifyingQuestions(spec.topic, quick, promptLocale);
      spec.ambiguity.clarifyingQuestions = questions;
      spec.routeTier = "B";
      return {
        spec,
        routeTier: "B",
        clarifyingQuestions: questions,
        routerUsedModel: true,
      };
    }

    spec.routeTier = "A";
    return { spec, routeTier: "A", routerUsedModel: true };
  } catch {
    if (signal.aborted) throw signal.reason;
    return baseline;
  }
}

export type ChatRouteMode =
  | "qa"
  | "map_edit"
  | "research_qa"
  | "critique"
  | "diverge"
  | "media_request";

export interface ChatRouteResult {
  chatMode: ChatRouteMode;
  searchQuery?: string;
  searchAngles?: string[];
  needsMediaSearch: boolean;
  preferCriticSpecialist: boolean;
  routerUsedModel: boolean;
}

const CHAT_MEDIA_REQUEST_RE = /(?:(?:配|找|搜|搜索|查|加|添|添加|插入|贴|放|补|补充|来|要|换|生成)(?:一?[张幅组份些个]|[几多两二三四五六七八九十\d]+[张幅组份些个]?)?(?:给)?(?:(?:高清|高分辨率|清晰|精美|好看|真实|实景|实拍|参考|相关|匹配|合适|对应|代表性|经典)(?:的)?)*?(?:图|图片|配图|照片|插图|示意图|架构图|截图|海报|封面)|图片|配图|照片|插图|示意图|架构图|截图|海报|封面|\b(?:image|images|photo|photos|picture|pictures|visual|visuals|diagram|illustration|illustrations)\b)/i;
const CHAT_CRITIQUE_RE = /(?:盲点|质检|反方|质疑|漏洞|挑刺|红队|审视风险|批判|反对意见|\b(?:red\s*team|blind\s*spots?|critique|devil'?s\s+advocate|stress[- ]?test|counter[- ]?arguments?|poke\s+holes)\b)/i;
const CHAT_DIVERGE_RE = /(?:跨界|反共识|二阶效应|发散|脑洞|另类视角|逆向思维|\b(?:diverge|contrarian|cross[- ]?domain|second[- ]?order|unconventional|lateral\s+thinking)\b)/i;
const CHAT_PURE_EDIT_RE = /(?:重命名|改名|改标题|移动|挪到|调整|平衡|左右|排序|排列|加外框|聚类|概要|摘要|换配色|换布局|换结构|切到|改成|转为|拆分任务|待办|\b(?:rename|retitle|move|reorder|rearrange|balance|sort|left|right|boundary|cluster|summarize|summary|restyle|palette|layout|skeleton|structure|tasks?|todo)\b)/i;
const CHAT_RESEARCH_RE = /(?:最新|查一下|搜索|联网|调研|数据|价格|定价|官方文档|基准|案例|对比|\b(?:latest|search|lookup|look\s+up|research|official\s+docs?|pricing|benchmark|metrics?|stats?|case\s+study|202[5-9])\b)/i;
const CHAT_QA_RE = /(?:为什么|怎么|如何|是什么|有哪些|解释|区别|含义|多少|[?？]|\b(?:why|how|what|which|who|when|where|explain|compare|difference|summarize\s+what)\b)/i;
const VALID_CHAT_MODES = new Set<ChatRouteMode>(["qa", "map_edit", "research_qa", "critique", "diverge", "media_request"]);

const CHAT_REFERENTIAL_RE = /(?:这个|当前|该节点|这个分支|这张导图|当前导图|本图|导图|脑图|思维导图|节点|分支|刚才|上面|这里|它|它们|这几个|那个|\b(?:this|that|here|current|above|it|them|these|those|mind\s*map|map|node|nodes|branch|branches|topic|topics)\b)/i;

const CHAT_MEDIA_MAP_CONTEXT_RE = /(?:这张导图|当前导图|本图|导图|脑图|思维导图|主要节点|各个节点|每个节点|关键节点|这个节点|当前节点|该节点|节点|分支|主题|\b(?:this\s+(?:map|mind\s*map|node|topic|branch|sheet)|current\s+(?:map|node|topic|branch)|the\s+(?:map|mind\s*map|nodes?|topics?|branches?)|key\s+nodes?|main\s+nodes?|each\s+node)\b)/i;

/**
 * Extracts concrete subject terms from a chat media request by stripping generic
 * image-request wrappers, polite prefixes, counts, map/node references, and media nouns.
 * Returns empty string when the prompt has no standalone subject (e.g. "添加三张图片", "add 3 images").
 */
function extractMediaRequestSubject(prompt: string): string {
  let text = prompt.trim();
  if (!text) return "";

  text = text
    // Strip Chinese polite / action lead-ins and referential map targets
    .replace(/^(?:请|麻烦|能不能|可以|帮|帮忙)?(?:帮我|给我|替我|为我)?/u, "")
    .replace(/(?:^|\s)(?:给|为|往|在|把)(?:这[张个份幅]|当前|本|该)?(?:思维导图|导图|脑图|本图|主要节点|各个节点|每个节点|关键节点|所有节点|全部节点|节点|分支|主题)(?:里|中|上)?/gu, " ")
    .replace(/(?:这[张个份幅]|当前|本|该)(?:思维导图|导图|脑图|节点|分支|主题)/gu, " ")
    .replace(/(?:本图|主要节点|各个节点|每个节点|关键节点|所有节点|全部节点|导图|脑图|思维导图)/gu, " ")
    // Strip Chinese media request verbs, quantifiers, quality adjectives, and media nouns
    .replace(/(?:再|也|顺便|一起|分别)?(?:添加|加上|加入|插入|配上|配几张|配一些|配|贴上|贴|放上|放|补充|补上|补|找一下|找找|找|搜一下|搜搜|搜索|搜|查一下|查|来|要|换|生成)(?:一下)?/gu, " ")
    .replace(/(?:[一几多两二三四五六七八九十\d]+[张幅组份些个]|[几多两二三四五六七八九十\d]+(?=\s*(?:给|高清|实景|实拍|参考|相关|图片|配图|照片|插图|图|$)))(?:给)?/gu, " ")
    .replace(/(?:高清|高分辨率|清晰|精美|好看|真实|实景|实拍|相关|匹配|合适|对应|代表性|经典)(?:的)?/gu, " ")
    .replace(/(?:图片|配图|照片|插图|示意图|架构图|截图|海报|封面|图像|影像|图)/gu, " ")
    // Strip English polite / action wrappers, counts, adjectives, targets, and media nouns
    .replace(/\b(?:please|can|could|would|you|help|me|for|to|into|onto|on|in|of|about|with|some|any|few|several|more|relevant|related|matching|good|nice|high[- ]?res(?:olution)?|hd|real|actual|the|this|that|these|those|current|my|our|a|an)\b/gi, " ")
    .replace(/\b(?:add|insert|attach|include|put|find|search|fetch|get|give|show|generate|create|source|pick|use|need|want)\b/gi, " ")
    .replace(/\b(?:mind\s*maps?|maps?|nodes?|topics?|branches?|sheets?|diagrams?|illustrations?|images?|photos?|photographs?|pictures?|visuals?|artwork|artworks|screenshots?|posters?|covers?)\b/gi, " ")
    .replace(/\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi, " ")
    // Normalize Chinese/English conjunctions and punctuation into clean spaces
    .replace(/[，,、；;：:。！？!?/-]+/gu, " ")
    .replace(/(?:^|\s)(?:和|与|及|以及|还有|的|给|把|把这|一下|and|or)(?=\s|$)/giu, " ")
    // Strip trailing/leading Chinese filler particles glued to phrases (e.g. "太和殿和钟表馆的" -> "太和殿 钟表馆")
    .replace(/(?:的|给)+(?=\s|$)/gu, " ")
    .replace(/(?:^|\s)(?:关于|有关|的|给)+/gu, " ")
    .replace(/([\u3400-\u9fff]{2,})(?:和|与|及|以及)([\u3400-\u9fff]{2,})/gu, "$1 $2")
    .replace(/(?:^|\s)(?:给|的|把|在|往|为)(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  // Single stray CJK character or 1-char Latin remnant is not a real standalone subject
  if (text.length < 2) return "";
  return text;
}

function findOutlineTopicChain(
  outline: unknown,
  targetTopicId: string,
): { rootTitle?: string; targetTitle?: string; parentTitle?: string } {
  if (!outline || typeof outline !== "object" || Array.isArray(outline)) return {};
  const rootObj = outline as { id?: unknown; title?: unknown; children?: unknown };
  const rootTitle = typeof rootObj.title === "string" && rootObj.title.trim() ? rootObj.title.trim() : undefined;
  const stack: Array<{ node: unknown; parentTitle?: string }> = [{ node: outline }];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (!cur.node || typeof cur.node !== "object" || Array.isArray(cur.node)) continue;
    const obj = cur.node as { id?: unknown; title?: unknown; children?: unknown };
    const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : undefined;
    if (obj.id === targetTopicId && title) {
      return { rootTitle, targetTitle: title, parentTitle: cur.parentTitle };
    }
    if (Array.isArray(obj.children)) {
      for (const child of obj.children) {
        stack.push({ node: child, parentTitle: title ?? cur.parentTitle });
      }
    }
  }
  return { rootTitle };
}

function buildDeterministicChatSearchQuery(
  req: WorkerAiRequest,
  chatMode: ChatRouteMode,
): string | undefined {
  const prompt = req.prompt.trim();
  const chain = findOutlineTopicChain(req.context?.outline, req.targetTopicId);
  const focusTitle = chain.targetTitle && chain.targetTitle !== chain.rootTitle
    ? (chain.rootTitle ? `${chain.rootTitle} ${chain.targetTitle}` : chain.targetTitle)
    : (chain.targetTitle ?? chain.rootTitle);

  if (!prompt) return focusTitle ? cleanSearchQuery(focusTitle) : undefined;

  if (chatMode === "media_request") {
    const extractedSubject = extractMediaRequestSubject(prompt);
    const cleanedFocus = focusTitle ? cleanSearchQuery(focusTitle) : undefined;

    if (!extractedSubject) {
      return cleanedFocus;
    }

    if (cleanedFocus) {
      const subjectLower = extractedSubject.toLowerCase();
      const targetLower = (chain.targetTitle ?? cleanedFocus).toLowerCase();
      const rootLower = (chain.rootTitle ?? cleanedFocus).toLowerCase();
      // If user explicitly asked for an unrelated self-contained subject without map references
      // (e.g. "给我找几张梵高星月夜的高清图片" while browsing another map), keep their explicit subject cleanly.
      const mentionsMapContext = CHAT_MEDIA_MAP_CONTEXT_RE.test(prompt);
      const alreadyMentionsFocus =
        subjectLower.includes(targetLower) ||
        subjectLower.includes(rootLower) ||
        (chain.rootTitle ? rootLower.includes(subjectLower) : false);
      if (alreadyMentionsFocus) {
        // When user named a sub-subject that is already part of focusTitle or contains focusTitle,
        // keep full focusTitle if subject is just a fragment of rootTitle, otherwise keep extractedSubject.
        if (subjectLower.includes(targetLower) || subjectLower.includes(rootLower)) {
          return cleanSearchQuery(extractedSubject);
        }
        return cleanSearchQuery(`${cleanedFocus} ${extractedSubject}`);
      }
      // If user asks to add/attach images to the map (e.g. "添加三张太和殿和钟表馆的图片" or "给导图配太和殿的图")
      // vs standalone lookup ("给我找几张梵高星月夜的高清图片"):
      const isAddOrAttachToMap =
        mentionsMapContext ||
        /(?:添加|插入|加上|加入|配|贴|放|补|\b(?:add|insert|attach|include|put)\b)/i.test(prompt);
      if (isAddOrAttachToMap) {
        return cleanSearchQuery(`${cleanedFocus} ${extractedSubject}`);
      }
    }

    return cleanSearchQuery(extractedSubject);
  }

  // When the user gives a short referential or structural command (e.g. "把左右分支平衡一下", "rename this",
  // "展开这个节点", "查一下最新数据"), anchor the search query onto the actual map/topic subject.
  const isReferential =
    prompt.length <= 28 &&
    /(?:这个|当前|该节点|这个分支|这张导图|当前导图|本图|导图|刚才|上面|这里|左右|一下|\b(?:this|that|here|current|above|it|them|map|mind\s*map)\b)/i.test(prompt);
  if ((chatMode === "map_edit" || isReferential) && focusTitle) {
    const cleanedPrompt = cleanSearchQuery(prompt);
    if (chatMode === "map_edit" && CHAT_PURE_EDIT_RE.test(prompt) && !CHAT_RESEARCH_RE.test(prompt)) {
      return cleanSearchQuery(focusTitle);
    }
    if (!cleanedPrompt.toLowerCase().includes((chain.targetTitle ?? focusTitle).toLowerCase())) {
      return cleanSearchQuery(`${focusTitle} ${cleanedPrompt}`);
    }
  }
  return undefined;
}

/**
 * Deterministic <1ms chat turn classifier used as baseline for multi-model chat orchestration.
 */
export function buildDeterministicChatRoute(req: WorkerAiRequest): ChatRouteResult {
  const prompt = req.prompt.trim();
  const wantsImages = CHAT_MEDIA_REQUEST_RE.test(prompt);
  const deep = req.researchMode === "deep" || req.userIntentHints?.researchMode === "deep";
  const isCritique = CHAT_CRITIQUE_RE.test(prompt);
  const isDiverge = !isCritique && CHAT_DIVERGE_RE.test(prompt);
  const isPureEdit = CHAT_PURE_EDIT_RE.test(prompt) && !CHAT_RESEARCH_RE.test(prompt) && !wantsImages;
  const isResearch = deep || CHAT_RESEARCH_RE.test(prompt);

  let chatMode: ChatRouteMode;
  if (wantsImages) chatMode = "media_request";
  else if (isCritique) chatMode = "critique";
  else if (isDiverge) chatMode = "diverge";
  else if (isPureEdit) chatMode = "map_edit";
  else if (isResearch) chatMode = "research_qa";
  else if (CHAT_QA_RE.test(prompt)) chatMode = "qa";
  else chatMode = "map_edit";

  const searchQuery = buildDeterministicChatSearchQuery(req, chatMode);
  const needsMediaSearch = Boolean(
    wantsImages ||
    deep ||
    chatMode === "critique" ||
    chatMode === "diverge",
  );
  const preferCriticSpecialist = Boolean(chatMode === "critique" || chatMode === "diverge");

  return {
    chatMode,
    ...(searchQuery ? { searchQuery } : {}),
    needsMediaSearch,
    preferCriticSpecialist,
    routerUsedModel: false,
  };
}

export function shouldSkipChatRouterModel(
  req: WorkerAiRequest,
  baseline: ChatRouteResult,
): boolean {
  const prompt = req.prompt.trim();
  if (!prompt) return true;
  if (req.sourceTask) return true;
  const deep = req.researchMode === "deep" || req.userIntentHints?.researchMode === "deep";
  if (deep) return false;
  // Unambiguous pure structural/layout edits (no research or media cues) never benefit from an extra LLM router turn.
  if (
    baseline.chatMode === "map_edit" &&
    CHAT_PURE_EDIT_RE.test(prompt) &&
    !CHAT_RESEARCH_RE.test(prompt) &&
    !CHAT_MEDIA_REQUEST_RE.test(prompt) &&
    !CHAT_QA_RE.test(prompt)
  ) {
    return true;
  }
  if (baseline.chatMode === "media_request") {
    const extractedSubject = extractMediaRequestSubject(prompt);
    const hasOutline = Boolean(req.context?.outline);
    const isContextualMediaEdit =
      CHAT_REFERENTIAL_RE.test(prompt) ||
      CHAT_MEDIA_MAP_CONTEXT_RE.test(prompt) ||
      (hasOutline && /(?:添加|插入|加上|加入|配|贴|放|补|\b(?:add|insert|attach|include|put)\b)/i.test(prompt));
    // Only skip the router model for self-contained media queries with a concrete subject and no map-context ambiguity.
    if (!extractedSubject || extractedSubject.length < 3 || isContextualMediaEdit) {
      return false;
    }
    return prompt.length >= 6;
  }
  // Explicit non-referential critique/diverge commands already have exact deterministic routing.
  if (
    (baseline.chatMode === "critique" || baseline.chatMode === "diverge") &&
    !CHAT_REFERENTIAL_RE.test(prompt) &&
    prompt.length >= 6
  ) {
    return true;
  }
  return false;
}

/**
 * Optional Stage 1 fast router for `chat` turns when `PRO_ROUTER_MODEL` is configured.
 * Classifies sub-intent, refines contextual search queries using the selected node & history,
 * and signals whether Grok media search or Critic specialist cooperation adds value.
 */
export async function routeChatIntent(
  env: Env,
  req: WorkerAiRequest,
  signal: AbortSignal,
): Promise<ChatRouteResult> {
  const baseline = buildDeterministicChatRoute(req);
  const dedicatedRouterModel = env.PRO_ROUTER_MODEL?.trim();
  const routerBaseUrl = (env.PRO_ROUTER_BASE_URL?.trim() || env.PRO_LLM_BASE_URL?.trim() || "").replace(/\/+$/, "");
  const routerApiKey = env.PRO_ROUTER_API_KEY?.trim() || env.PRO_LLM_API_KEY?.trim() || "";
  if (
    !dedicatedRouterModel ||
    !routerBaseUrl ||
    !routerApiKey ||
    shouldSkipChatRouterModel(req, baseline)
  ) {
    return baseline;
  }

  try {
    const chain = findOutlineTopicChain(req.context?.outline, req.targetTopicId);
    const systemPrompt = [
      "You are Loomind's ultra-fast Chat Intent Router. Classify the user's follow-up chat turn on an existing mind map.",
      "Output ONLY valid JSON with keys: chatMode, searchQuery (optional concise factual search query anchored to the map topic, never raw editing verbs), searchAngles (optional up to 3 angles for deep research), needsMediaSearch (boolean: true ONLY if images/diagrams/social sentiment genuinely help this turn), preferCriticSpecialist (boolean: true ONLY if user asks for red-team critique, blind spots, contrarian, or divergent brainstorming).",
      "Allowed chatMode: qa, map_edit, research_qa, critique, diverge, media_request.",
    ].join("\n");

    const rawContent = await callAuxiliaryJsonModel(
      {
        baseUrl: routerBaseUrl,
        apiKey: routerApiKey,
        model: dedicatedRouterModel,
        mode: env.PRO_ROUTER_BASE_URL?.trim() ? "auto" : ((env.PRO_LLM_API_MODE?.trim().toLowerCase() || "auto") as "auto" | "responses" | "chat"),
        cacheUnavailable: true,
      },
      {
        systemPrompt,
        userContent: JSON.stringify({
          prompt: req.prompt.slice(0, 800),
          mapTitle: chain.rootTitle,
          targetTopic: chain.targetTitle,
          parentTopic: chain.parentTitle,
          recentHistory: (req.history ?? []).slice(-4).map((h) => ({ role: h.role, content: h.content.slice(0, 200) })),
          deepResearch: req.researchMode === "deep" || req.userIntentHints?.researchMode === "deep",
          baseline: {
            chatMode: baseline.chatMode,
            needsMediaSearch: baseline.needsMediaSearch,
            preferCriticSpecialist: baseline.preferCriticSpecialist,
          },
        }),
        temperature: 0.1,
        maxTokens: 220,
        timeoutMs: 3_500,
      },
      signal,
    );
    if (!rawContent) return baseline;

    const rawObj = extractFirstBalancedJsonObject(rawContent);
    if (!rawObj) return baseline;

    const chatMode: ChatRouteMode =
      typeof rawObj.chatMode === "string" && VALID_CHAT_MODES.has(rawObj.chatMode as ChatRouteMode)
        ? (rawObj.chatMode as ChatRouteMode)
        : baseline.chatMode;
    const rawQuery = typeof rawObj.searchQuery === "string" && rawObj.searchQuery.trim()
      ? cleanSearchQuery(rawObj.searchQuery.trim().slice(0, 220))
      : baseline.searchQuery;
    const rawAngles = Array.isArray(rawObj.searchAngles)
      ? rawObj.searchAngles
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim().slice(0, 180))
          .slice(0, 3)
      : undefined;
    const deep = req.researchMode === "deep" || req.userIntentHints?.researchMode === "deep";
    const needsMediaSearch = Boolean(
      baseline.needsMediaSearch ||
      deep ||
      chatMode === "media_request" ||
      rawObj.needsMediaSearch === true,
    );
    const preferCriticSpecialist = Boolean(
      chatMode === "critique" ||
      chatMode === "diverge" ||
      rawObj.preferCriticSpecialist === true,
    );

    return {
      chatMode,
      ...(rawQuery ? { searchQuery: rawQuery } : {}),
      ...(rawAngles && rawAngles.length > 0 ? { searchAngles: rawAngles } : {}),
      needsMediaSearch,
      preferCriticSpecialist,
      routerUsedModel: true,
    };
  } catch {
    if (signal.aborted) throw signal.reason;
    return baseline;
  }
}

export {
  buildPivotSuggestions,
  evaluateAndRepairGeneratedMap,
  extractSourcePassages,
  type PivotSuggestion,
};
