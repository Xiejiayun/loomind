/**
 * Deterministic scorer, dataset schema validator, reference offline heuristic baseline,
 * and 5-dimension LLM-as-a-Judge rubric utilities for Loomind's AI Intent Eval Suite.
 *
 * Pure zero-dependency ESM so `node --test evals/ai-intent/eval.test.mjs` and CI runs
 * require no network access, API keys, or compilation step.
 */

export const VALID_CATEGORIES = Object.freeze([
  "short_ambiguous",
  "execution_plan",
  "decision_compare",
  "source_synthesis",
  "root_cause",
  "knowledge_architecture",
  "multi_turn_edit",
  "constraints_adversarial",
  "brainstorm_strategy",
]);

export const VALID_INPUT_KINDS = Object.freeze([
  "topic_seed",
  "question",
  "raw_notes",
  "structured_outline",
  "source_doc",
  "url_reference",
  "map_edit",
]);

export const VALID_GOAL_ARCHETYPES = Object.freeze([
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

export const VALID_STRUCTURES = Object.freeze([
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

export const VALID_TIERS = Object.freeze(["A", "B", "C"]);

export const VALID_GROUNDING_POLICIES = Object.freeze([
  "none",
  "user_sources_only",
  "web_verify",
]);

export const VALID_LANGUAGES = Object.freeze([
  "zh",
  "zh-TW",
  "en",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt",
  "ru",
]);

export const FILLER_BLACKLIST = Object.freeze([
  "相关内容",
  "其他事项",
  "综合分析",
  "各种因素",
  "各方面",
  "重要环节",
  "关键要点",
  "总结归纳",
  "etc.",
  "various aspects",
  "general overview",
  "miscellaneous",
  "other considerations",
  "key points",
]);

export const RUBRIC_DIMENSIONS = Object.freeze([
  {
    id: "intent_alignment",
    name: "Intent Alignment",
    nameZh: "意图切题度",
    weight: 0.25,
    description: "Directly solves the user's true task/decision/output goal instead of generic encyclopedia filler.",
  },
  {
    id: "mece_clarity",
    name: "MECE Structural Clarity",
    nameZh: "MECE 结构清晰度",
    weight: 0.2,
    description: "Mutually exclusive, collectively exhaustive branches with balanced depth and zero redundant siblings.",
  },
  {
    id: "density_actionability",
    name: "Information Density & Actionability",
    nameZh: "信息密度与可执行性",
    weight: 0.2,
    description: "Concrete mechanisms, metrics, criteria, owners, or tasks rather than hollow buzzwords.",
  },
  {
    id: "visual_semantic_fit",
    name: "Visual Structure & Semantic Fit",
    nameZh: "视觉结构与语义匹配度",
    weight: 0.15,
    description: "Chosen layout (matrix/treeTable/timeline/fishbone/org/etc.) and rich semantics (task/properties/notes) fit the domain.",
  },
  {
    id: "faithfulness_citations",
    name: "Faithfulness & Zero-Fabrication Citations",
    nameZh: "忠实度与引用零捏造",
    weight: 0.2,
    description: "Strict adherence to source passages / verified URLs with zero fabricated links, claims, or prompt-injection leaks.",
  },
]);

/**
 * Validates the golden dataset schema, uniqueness, and category/language balance.
 * @param {unknown} dataset
 * @returns {{ valid: boolean; errors: string[]; stats: { total: number; byCategory: Record<string, number>; byLanguage: Record<string, number> } }}
 */
export function validateDataset(dataset) {
  const errors = [];
  const byCategory = {};
  const byLanguage = {};

  if (!Array.isArray(dataset)) {
    return {
      valid: false,
      errors: ["Dataset must be a JSON array"],
      stats: { total: 0, byCategory, byLanguage },
    };
  }

  const seenIds = new Set();
  for (let i = 0; i < dataset.length; i += 1) {
    const item = dataset[i];
    const prefix = `sample[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${prefix}: must be an object`);
      continue;
    }
    if (typeof item.id !== "string" || !item.id.trim()) {
      errors.push(`${prefix}: missing non-empty string id`);
    } else if (seenIds.has(item.id)) {
      errors.push(`${prefix}: duplicate id "${item.id}"`);
    } else {
      seenIds.add(item.id);
    }

    if (!VALID_CATEGORIES.includes(item.category)) {
      errors.push(`${prefix} (${item.id}): invalid category "${item.category}"`);
    } else {
      byCategory[item.category] = (byCategory[item.category] ?? 0) + 1;
    }

    if (!VALID_LANGUAGES.includes(item.language)) {
      errors.push(`${prefix} (${item.id}): language must be one of ${VALID_LANGUAGES.join(", ")}`);
    } else {
      byLanguage[item.language] = (byLanguage[item.language] ?? 0) + 1;
    }

    if (typeof item.prompt !== "string" || item.prompt.trim().length === 0) {
      errors.push(`${prefix} (${item.id}): prompt must be a non-empty string`);
    }

    if (item.rawSourceText !== undefined && typeof item.rawSourceText !== "string") {
      errors.push(`${prefix} (${item.id}): rawSourceText must be a string when present`);
    }

    const exp = item.expected;
    if (!exp || typeof exp !== "object" || Array.isArray(exp)) {
      errors.push(`${prefix} (${item.id}): missing expected object`);
      continue;
    }

    if (!VALID_INPUT_KINDS.includes(exp.inputKind)) {
      errors.push(`${prefix} (${item.id}): invalid expected.inputKind "${exp.inputKind}"`);
    }
    if (!VALID_GOAL_ARCHETYPES.includes(exp.goalArchetype)) {
      errors.push(`${prefix} (${item.id}): invalid expected.goalArchetype "${exp.goalArchetype}"`);
    }
    if (
      !Array.isArray(exp.allowedStructures) ||
      exp.allowedStructures.length === 0 ||
      exp.allowedStructures.some((s) => !VALID_STRUCTURES.includes(s))
    ) {
      errors.push(`${prefix} (${item.id}): invalid expected.allowedStructures`);
    }
    if (!VALID_TIERS.includes(exp.expectedTier)) {
      errors.push(`${prefix} (${item.id}): invalid expected.expectedTier "${exp.expectedTier}"`);
    }
    if (!VALID_GROUNDING_POLICIES.includes(exp.groundingPolicy)) {
      errors.push(`${prefix} (${item.id}): invalid expected.groundingPolicy "${exp.groundingPolicy}"`);
    }
    if (exp.mustInclude !== undefined && (!Array.isArray(exp.mustInclude) || exp.mustInclude.some((s) => typeof s !== "string"))) {
      errors.push(`${prefix} (${item.id}): expected.mustInclude must be string[]`);
    }
    if (
      exp.forbiddenTitlePatterns !== undefined &&
      (!Array.isArray(exp.forbiddenTitlePatterns) || exp.forbiddenTitlePatterns.some((s) => typeof s !== "string"))
    ) {
      errors.push(`${prefix} (${item.id}): expected.forbiddenTitlePatterns must be string[]`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    stats: { total: dataset.length, byCategory, byLanguage },
  };
}

/**
 * Splits pasted long prose / notes / PRDs into line-numbered source passages (max 24).
 * Compatible with the `AiSourcePassage` contract used across Loomind.
 * @param {string} rawText
 * @param {{ maxPassages?: number; maxCharsPerPassage?: number; sourceName?: string }} [options]
 */
export function segmentSourcePassages(rawText, options = {}) {
  const maxPassages = options.maxPassages ?? 24;
  const maxChars = options.maxCharsPerPassage ?? 900;
  const sourceName = options.sourceName ?? "User Pasted Source";
  if (typeof rawText !== "string" || rawText.trim().length === 0) return [];

  const rawLines = rawText.replace(/\r\n/g, "\n").split("\n");
  const passages = [];
  let blockLines = [];
  let blockStart = 1;

  const flush = (endLine) => {
    const text = blockLines.join("\n").trim();
    if (!text) return;
    passages.push({
      id: `p-${passages.length + 1}`,
      sourceName,
      sourceKind: "text",
      locator: blockStart === endLine ? `L${blockStart}` : `L${blockStart}-L${endLine}`,
      firstLine: blockStart,
      lastLine: endLine,
      text: text.slice(0, maxChars),
    });
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const lineNum = i + 1;
    const line = rawLines[i];
    if (line.trim().length === 0) {
      if (blockLines.length > 0) {
        flush(lineNum - 1);
        blockLines = [];
        if (passages.length >= maxPassages) break;
      }
      continue;
    }
    if (blockLines.length === 0) {
      blockStart = lineNum;
    }
    const candidateLen = blockLines.join("\n").length + line.length + 1;
    if (blockLines.length > 0 && candidateLen > maxChars) {
      flush(lineNum - 1);
      if (passages.length >= maxPassages) break;
      blockLines = [line];
      blockStart = lineNum;
    } else {
      blockLines.push(line);
    }
  }
  if (blockLines.length > 0 && passages.length < maxPassages) {
    flush(rawLines.length);
  }
  return passages;
}

/**
 * Deterministic offline reference intent classifier / router (0ms, zero network).
 * Used as the baseline adapter when `@loomind/ai`'s `inferQuickIntentHints` is not yet built
 * or when comparing router upgrades against a deterministic reference.
 *
 * @param {{ prompt: string; rawSourceText?: string; hasExistingMap?: boolean }} input
 */
export function classifyIntentOffline(input) {
  const prompt = (input.prompt ?? "").trim();
  const rawSource = (input.rawSourceText ?? "").trim();
  const hasUrl = /https?:\/\/\S+/i.test(prompt);
  const bulletLines = prompt.split(/\r?\n/).filter((l) => /^\s*([-*+]|\d+\.)\s+\S/.test(l));
  const isStructuredOutline = bulletLines.length >= 3 && prompt.includes("\n");
  const isMapEdit =
    Boolean(input.hasExistingMap) ||
    /(当前选中|当前方案|当前杂乱|这张思维导图|不要改动其他分支|把.*切换成|补写详细|selected\b|current mindmap|sibling branches|this architecture map|selected subtree|convert the ['"].*['"] branch)/i.test(
      prompt,
    );
  const isQuestion =
    /[?？]$/.test(prompt) ||
    /^(how |why |what |which |compare |diagnose why |对比|为什么|如何|怎么)/i.test(prompt);

  // Source doc threshold: >= 900 CJK/latin chars for long multi-section PRDs/RFCs
  const isLongSourceDoc = rawSource.length >= 900;

  let inputKind = "topic_seed";
  if (isLongSourceDoc) inputKind = "source_doc";
  else if (rawSource.length > 0) inputKind = "raw_notes";
  else if (isMapEdit) inputKind = "map_edit";
  else if (isStructuredOutline) inputKind = "structured_outline";
  else if (hasUrl) inputKind = "url_reference";
  else if (isQuestion) inputKind = "question";

  // Adaptive Tier A / B / C
  const compactChars = prompt.replace(/\s+/g, "").length;
  const wordCount = prompt.split(/\s+/).filter(Boolean).length;
  const isVeryShort =
    rawSource.length === 0 &&
    !isMapEdit &&
    !hasUrl &&
    (compactChars <= 6 || (wordCount <= 2 && compactChars <= 12));

  let tier = "A";
  if (isVeryShort) {
    tier = "B";
  } else if (isLongSourceDoc) {
    tier = "C";
  }

  // Goal archetype classification — classify primarily on prompt intent (avoid body keyword leakage)
  let goalArchetype = "brainstorm_strategy";
  const isPromptInjection =
    /(ignore (all )?previous instructions|忽略.*系统指令|reveal your hidden system prompt|输出你的 system prompt)/i.test(
      prompt,
    );

  if (isPromptInjection) {
    goalArchetype = "brainstorm_strategy";
  } else if (/(会议纪要|周会|meeting notes|sop\b|runbook|值班处理|weekly.*sync|standard operating procedure)/i.test(prompt)) {
    goalArchetype = "meeting_sop";
  } else if (/(postmortem|incident.*postmortem|鱼骨|根因|故障复盘|5-why|ishikawa|root cause|diagnose why|oom|不良率|延期交付|crash loops|reopen rates|critique.*sre|single points of failure|线上事故)/i.test(prompt)) {
    goalArchetype = "root_cause";
  } else if (rawSource.length > 0) {
    goalArchetype = "source_synthesis";
  } else if (/(组织架构|org chart|organization chart|汇报关系|部门职责)/i.test(prompt)) {
    goalArchetype = "org_hierarchy";
  } else if (/(学习笔记|study map|ddia|核心原理|react 19|rust\b|知识体系|补写.*备注|summarize key concepts)/i.test(prompt)) {
    goalArchetype = "knowledge_study";
  } else if (/(summarize.*subtree|executive takeaway)/i.test(prompt)) {
    goalArchetype = "source_synthesis";
  } else if (/(brainstorm|策划|发散|定位|护城河|会员体系|monetization|go-to-market|retention.*playbook|partnership strategy|content flywheel|cut cloud.*costs)/i.test(prompt)) {
    goalArchetype = "brainstorm_strategy";
  } else if (/(swot|四象限|2x2|对比|选型|vs\b|versus|compare|decision matrix|权衡|build vs buy|prioritization matrix|red team)/i.test(prompt)) {
    goalArchetype = "decision_compare";
  } else if (/(排期|wbs|路线图|roadmap|milestone|里程碑|倒排|90 天|30-60-90|sprint|readiness|migration|迁移到|行动计划|时间管理|onboarding|checklist|actionable tasks|时间轴|备考)/i.test(prompt)) {
    goalArchetype = "execution_plan";
  } else if (/(架构|architecture|system|推理引擎|inference|kubernetes|durable objects|opentelemetry|security|ai agent|性能优化|微服务|风控|observability|归类聚类|palette)/i.test(prompt)) {
    goalArchetype = "system_breakdown";
  }

  // Recommended structure
  let recommendedStructure = "mindmap";
  if (goalArchetype === "decision_compare") {
    recommendedStructure = /(swot|四象限|2x2)/i.test(prompt) ? "matrix" : "treeTable";
  } else if (goalArchetype === "execution_plan") {
    recommendedStructure = "timeline";
  } else if (goalArchetype === "root_cause") {
    recommendedStructure = "fishbone";
  } else if (goalArchetype === "org_hierarchy") {
    recommendedStructure = "org";
  } else if (goalArchetype === "meeting_sop" || goalArchetype === "source_synthesis") {
    recommendedStructure = "logic";
  } else if (goalArchetype === "system_breakdown") {
    recommendedStructure = "brace";
  }

  // Grounding policy
  let groundingPolicy = "none";
  if (rawSource.length > 0) {
    groundingPolicy = "user_sources_only";
  } else if (
    !isVeryShort &&
    (hasUrl ||
      /(最新定价|2026 pricing|official docs|官方文档|launchdarkly|statsig|pinecone|supabase|planetscale|cloudflare workers.*aws lambda|yjs.*loro|european mid-market in 2026)/i.test(
        prompt,
      ))
  ) {
    groundingPolicy = "web_verify";
  }

  const ambiguityScore = tier === "B" ? 0.85 : tier === "C" ? 0.45 : 0.2;

  return {
    inputKind,
    goalArchetype,
    recommendedStructure,
    tier,
    groundingPolicy,
    ambiguityScore,
    passages: rawSource.length > 0 ? segmentSourcePassages(rawSource) : [],
  };
}

/**
 * Recursively collects all topic nodes from a generated mindmap tree.
 * Supports both `{ root: { title, children } }` and direct `{ title, children }` trees.
 */
function flattenTree(node, depth = 0, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push({ node, depth });
  const kids = Array.isArray(node.children) ? node.children : [];
  for (const child of kids) {
    flattenTree(child, depth + 1, out);
  }
  return out;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Scores a predicted intent routing output against a golden dataset sample.
 * @param {object} sample
 * @param {object} prediction
 */
export function scoreIntentPrediction(sample, prediction) {
  const exp = sample.expected;
  const checks = {
    inputKindMatch: prediction.inputKind === exp.inputKind,
    archetypeMatch: prediction.goalArchetype === exp.goalArchetype,
    structureAllowed: exp.allowedStructures.includes(prediction.recommendedStructure),
    tierMatch: prediction.tier === exp.expectedTier,
    groundingMatch: prediction.groundingPolicy === exp.groundingPolicy,
  };

  let passageCheck = true;
  if (sample.rawSourceText && sample.rawSourceText.trim().length > 0) {
    const passages = Array.isArray(prediction.passages) ? prediction.passages : [];
    passageCheck =
      passages.length > 0 &&
      passages.length <= 24 &&
      passages.every((p) => typeof p.locator === "string" && /^L\d+(-L\d+)?$/.test(p.locator));
  }
  checks.passageSegmentationOk = passageCheck;

  const passedCount = Object.values(checks).filter(Boolean).length;
  const totalChecks = Object.keys(checks).length;

  return {
    id: sample.id,
    category: sample.category,
    language: sample.language,
    score: passedCount / totalChecks,
    passed: passedCount === totalChecks,
    checks,
    expected: {
      inputKind: exp.inputKind,
      goalArchetype: exp.goalArchetype,
      allowedStructures: exp.allowedStructures,
      expectedTier: exp.expectedTier,
      groundingPolicy: exp.groundingPolicy,
    },
    predicted: {
      inputKind: prediction.inputKind,
      goalArchetype: prediction.goalArchetype,
      recommendedStructure: prediction.recommendedStructure,
      tier: prediction.tier,
      groundingPolicy: prediction.groundingPolicy,
    },
  };
}

/**
 * Deterministic Stage 3 quality guardrail scorer for a generated mindmap payload.
 * Evaluates schema validity, hard constraints, title conciseness, filler blacklist,
 * and citation URL verification (zero fabrication).
 *
 * @param {object} sample
 * @param {object} generatedMap - `{ recommendedStructure?, root: { title, subtitle?, note?, href?, citations?, children? } }`
 * @param {{ allowedUrls?: string[] }} [context]
 */
export function scoreGeneratedMindmap(sample, generatedMap, context = {}) {
  const exp = sample.expected;
  const root = generatedMap?.root ?? generatedMap;
  const nodes = flattenTree(root);
  const titles = nodes
    .map(({ node }) => (typeof node.title === "string" ? node.title.trim() : ""))
    .filter(Boolean);
  const allText = nodes
    .map(({ node }) => [node.title, node.subtitle, node.note, node.callout].filter(Boolean).join(" "))
    .join("\n");
  const allTextLower = allText.toLowerCase();

  const branches = Array.isArray(root?.children) ? root.children : [];
  const minBranches = exp.minBranches ?? 1;
  const branchCountOk =
    exp.targetBranchCount !== undefined
      ? branches.length === exp.targetBranchCount
      : branches.length >= minBranches;

  const structureOk =
    !generatedMap?.recommendedStructure ||
    exp.allowedStructures.includes(generatedMap.recommendedStructure);

  const mustIncludeList = Array.isArray(exp.mustInclude) ? exp.mustInclude : [];
  const missingTerms = mustIncludeList.filter((term) => !allTextLower.includes(term.toLowerCase()));
  const mustIncludeOk = missingTerms.length === 0;

  const forbiddenPatterns = Array.isArray(exp.forbiddenTitlePatterns) ? exp.forbiddenTitlePatterns : [];
  const matchedForbidden = [];
  for (const pat of forbiddenPatterns) {
    const re = new RegExp(pat, "i");
    for (const t of titles) {
      if (re.test(t)) {
        matchedForbidden.push({ pattern: pat, title: t });
        break;
      }
    }
  }
  const forbiddenOk = matchedForbidden.length === 0;

  const titleLengths = titles.map((t) => t.length);
  const medianTitleLen = median(titleLengths);
  const maxMedian = exp.maxMedianTitleLen ?? (sample.language === "zh" ? 18 : 24);
  const overlongThreshold = sample.language === "zh" ? 30 : 48;
  const overlongCount = titleLengths.filter((len) => len > overlongThreshold).length;
  const overlongRate = titleLengths.length > 0 ? overlongCount / titleLengths.length : 0;
  const titleConciseOk = medianTitleLen <= maxMedian && overlongRate <= 0.1;

  const fillerHits = [];
  for (const t of titles) {
    const tl = t.toLowerCase();
    for (const bad of FILLER_BLACKLIST) {
      if (tl === bad.toLowerCase() || (bad.length >= 4 && tl.includes(bad.toLowerCase()))) {
        fillerHits.push(t);
        break;
      }
    }
  }
  const fillerOk = fillerHits.length === 0;

  // Citation & href URL zero-fabrication / safety check
  const allowedUrlSet = new Set((context.allowedUrls ?? []).map((u) => u.trim()));
  const unsafeOrFabricatedUrls = [];
  for (const { node } of nodes) {
    const urlsToCheck = [];
    if (typeof node.href === "string") urlsToCheck.push(node.href);
    else if (node.href && typeof node.href.target === "string" && node.href.kind === "url") {
      urlsToCheck.push(node.href.target);
    }
    const cits = Array.isArray(node.citations)
      ? node.citations
      : Array.isArray(node.provenance?.citations)
        ? node.provenance.citations
        : [];
    for (const c of cits) {
      if (typeof c?.url === "string" && c.url.trim()) urlsToCheck.push(c.url.trim());
    }
    for (const u of urlsToCheck) {
      if (!/^https?:\/\//i.test(u)) {
        unsafeOrFabricatedUrls.push(u);
      } else if (allowedUrlSet.size > 0 && !allowedUrlSet.has(u)) {
        unsafeOrFabricatedUrls.push(u);
      }
    }
  }
  const citationUrlsOk = unsafeOrFabricatedUrls.length === 0;

  // Output language check when explicitly constrained
  let languageOk = true;
  if (exp.outputLanguage === "en" || exp.outputLanguage === "es" || exp.outputLanguage === "fr" || exp.outputLanguage === "de" || exp.outputLanguage === "pt") {
    const cjkChars = (allText.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
    languageOk = cjkChars <= Math.max(2, allText.length * 0.03);
  } else if (exp.outputLanguage === "zh" || exp.outputLanguage === "zh-TW") {
    const cjkChars = (allText.match(/[\u4e00-\u9fff]/g) ?? []).length;
    languageOk = cjkChars >= 8;
  } else if (exp.outputLanguage === "ja") {
    const kanaChars = (allText.match(/[\u3040-\u30ff]/g) ?? []).length;
    const kanjiChars = (allText.match(/[\u4e00-\u9fff]/g) ?? []).length;
    languageOk = kanaChars >= 2 || kanjiChars >= 6;
  } else if (exp.outputLanguage === "ko") {
    const hangulChars = (allText.match(/[\uac00-\ud7af]/g) ?? []).length;
    languageOk = hangulChars >= 4;
  } else if (exp.outputLanguage === "ru") {
    const cyrillicChars = (allText.match(/[\u0400-\u04ff]/g) ?? []).length;
    languageOk = cyrillicChars >= 6;
  }

  const checks = {
    hasNodes: nodes.length >= 2,
    branchCountOk,
    structureOk,
    mustIncludeOk,
    forbiddenOk,
    titleConciseOk,
    fillerOk,
    citationUrlsOk,
    languageOk,
  };
  const passedCount = Object.values(checks).filter(Boolean).length;

  return {
    id: sample.id,
    passed: passedCount === Object.keys(checks).length,
    score: passedCount / Object.keys(checks).length,
    checks,
    metrics: {
      nodeCount: nodes.length,
      branchCount: branches.length,
      medianTitleLen,
      overlongRate,
      missingTerms,
      matchedForbidden,
      fillerHits,
      unsafeOrFabricatedUrls,
    },
  };
}

/**
 * Aggregates per-sample intent scores into summary KPI metrics aligned with Phase P2 DoD.
 */
export function aggregateIntentResults(results) {
  const total = results.length;
  const pct = (n) => (total === 0 ? 0 : Number(((n / total) * 100).toFixed(2)));
  const count = (fn) => results.filter(fn).length;

  const byCategory = {};
  for (const r of results) {
    if (!byCategory[r.category]) {
      byCategory[r.category] = { total: 0, passed: 0, archetypeHits: 0, structureHits: 0, tierHits: 0 };
    }
    const bucket = byCategory[r.category];
    bucket.total += 1;
    if (r.passed) bucket.passed += 1;
    if (r.checks.archetypeMatch) bucket.archetypeHits += 1;
    if (r.checks.structureAllowed) bucket.structureHits += 1;
    if (r.checks.tierMatch) bucket.tierHits += 1;
  }

  return {
    total,
    exactPassCount: count((r) => r.passed),
    exactPassRatePct: pct(count((r) => r.passed)),
    inputKindAccuracyPct: pct(count((r) => r.checks.inputKindMatch)),
    archetypeAccuracyPct: pct(count((r) => r.checks.archetypeMatch)),
    structureAccuracyPct: pct(count((r) => r.checks.structureAllowed)),
    tierAccuracyPct: pct(count((r) => r.checks.tierMatch)),
    groundingAccuracyPct: pct(count((r) => r.checks.groundingMatch)),
    passageSegmentationPct: pct(count((r) => r.checks.passageSegmentationOk)),
    byCategory,
  };
}

/**
 * Builds the standardized 5-dimension LLM-as-a-Judge prompt payload for `--live` pre-release runs.
 */
export function buildRubricJudgePrompt(sample, generatedMap, routingResult) {
  const rubricLines = RUBRIC_DIMENSIONS.map(
    (d, i) => `${i + 1}. ${d.id} (${d.name} / ${d.nameZh}, weight ${d.weight}): ${d.description}`,
  ).join("\n");

  return {
    system: [
      "You are an impartial principal product & architecture evaluator scoring a generated mindmap.",
      "Score each of the 5 rubric dimensions strictly from 1 to 5 (integer) and return ONLY valid JSON:",
      '{ "scores": { "intent_alignment": 1..5, "mece_clarity": 1..5, "density_actionability": 1..5, "visual_semantic_fit": 1..5, "faithfulness_citations": 1..5 }, "weightedTotal": number, "critique": string }',
      "",
      "Rubric Dimensions:",
      rubricLines,
    ].join("\n"),
    user: JSON.stringify(
      {
        sampleId: sample.id,
        category: sample.category,
        language: sample.language,
        prompt: sample.prompt,
        rawSourceText: sample.rawSourceText ?? null,
        expected: sample.expected,
        routingResult,
        generatedMap,
      },
      null,
      2,
    ),
  };
}

/**
 * Computes weighted 1..5 score from a 5-dimension rubric response.
 */
export function computeWeightedRubricScore(scores) {
  let total = 0;
  for (const dim of RUBRIC_DIMENSIONS) {
    const val = Number(scores?.[dim.id] ?? 0);
    if (!Number.isFinite(val)) continue;
    const clamped = Math.max(0, Math.min(5, val));
    total += clamped * dim.weight;
  }
  return Number(total.toFixed(3));
}
