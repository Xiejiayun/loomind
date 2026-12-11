import { getLocale, isChineseLocale, type Locale } from "../i18n.js";
import {
  createRichText,
  richTextToPlainText,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapTopic,
} from "../model/document.js";
import { collectAllTopics } from "../model/invariants.js";
import {
  getPitchDeckJsonByteLength,
  PITCH_DECK_MAX_JSON_BYTES,
  PITCH_DECK_MAX_SLIDES,
  type BulletsSlideBlock,
  type CalloutSlideBlock,
  type CardsSlideBlock,
  type GroundedText,
  type PitchDeckV2,
  type PitchScenario,
  type PitchSlideV2,
  type PresentationThemeId,
  type QuadrantSlideBlock,
  type QuoteSlideBlock,
  type SlideBlock,
  type SlideCardItem,
  type SlideSourceRef,
  type SlideTableRow,
  type SlideTimelineItem,
  type SubtreeDiagramSlideBlock,
  type TableSlideBlock,
  type TimelineSlideBlock,
  type VisualMediaSlideBlock,
} from "./schema.js";
import {
  computePitchTopicHashes,
  extractPitchSignals,
  filterMeaningfulIntentCriteria,
  getMeaningfulIntentGoal,
  stripPitchMarkdownNoise,
  type PitchBranchSignal,
  type PitchChartCandidate,
  type PitchComparablePropertyGroup,
  type PitchEquationSignal,
  type PitchImageSignal,
  type PitchKpiCandidate,
  type PitchQuadrantCandidate,
  type PitchSignalDigest,
  type PitchVerbatimQuoteSignal,
} from "./signals.js";

// ============================================================================
// Offline Smart Compiler v2 (@loomind/core, 0ms, zero AI / zero DOM)
// Transforms raw MindmapDocument + Stage 0 Signals into a structured PitchDeckV2
// ============================================================================

export interface CompileSmartPitchOptions {
  sheetId?: string;
  locale?: Locale;
  appearance?: "light" | "dark";
  themeId?: PresentationThemeId;
}

const INLINE_PAYLOAD_SCRUB_RE = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*/gi;
const RAW_SVG_TAG_SCRUB_RE = /<svg\b[^>]*>/gi;

function scrubInlinePayload(raw: string): string {
  return raw
    .replace(INLINE_PAYLOAD_SCRUB_RE, "[image]")
    .replace(RAW_SVG_TAG_SCRUB_RE, "[svg]");
}

function cleanText(raw: string): string {
  return scrubInlinePayload(stripPitchMarkdownNoise(raw, false));
}

function clampNonEmpty(raw: string | undefined, maxLen: number, fallback: string): string {
  const cleaned = cleanText(raw ?? "");
  const effective = cleaned || fallback;
  return effective.slice(0, maxLen);
}

function clampOptional(raw: string | undefined, maxLen: number): string | undefined {
  if (!raw) return undefined;
  const cleaned = cleanText(raw);
  return cleaned ? cleaned.slice(0, maxLen) : undefined;
}

function firstSentence(raw: string, maxChars: number): string {
  const clean = cleanText(raw);
  if (clean.length <= maxChars) return clean;
  const cut = clean.slice(0, maxChars);
  const idx = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf(". "), cut.lastIndexOf("；"));
  if (idx >= Math.floor(maxChars * 0.45)) return cut.slice(0, idx + 1).trim();
  const sp = cut.lastIndexOf(" ");
  const prefix = (sp >= Math.floor(maxChars * 0.6) ? cut.slice(0, sp) : cut.slice(0, Math.max(1, maxChars - 1))).trim();
  return `${prefix.slice(0, Math.max(1, maxChars - 1))}…`;
}

function makeSourceGrounded(
  text: string,
  refs: SlideSourceRef[],
  epistemic: "source" | "synthesis" | "placeholder" = "source",
  placeholderPrompt?: string,
): GroundedText {
  const safeText = scrubInlinePayload(text).slice(0, 600);
  const safeRefs = refs
    .filter((r) => r.topicId.length > 0)
    .slice(0, 16)
    .map((r) => ({
      ...r,
      topicId: r.topicId.slice(0, 80),
      ...(r.citationId ? { citationId: r.citationId.slice(0, 80) } : {}),
      ...(r.locator ? { locator: r.locator.slice(0, 120) } : {}),
    }));
  const safePrompt = placeholderPrompt ? scrubInlinePayload(placeholderPrompt).slice(0, 240) : undefined;
  return {
    text: safeText,
    epistemic,
    sourceRefs: safeRefs,
    ...(safePrompt ? { placeholderPrompt: safePrompt } : {}),
  };
}

function collectSubtreeNotes(topic: MindmapTopic, out: string[], limit = 6): void {
  if (out.length >= limit) return;
  const title = richTextToPlainText(topic.title).trim();
  if (topic.note?.text.trim()) {
    const cleaned = cleanText(topic.note.text);
    if (cleaned) out.push(`${title}: ${cleaned.slice(0, 340)}`);
  }
  for (const child of topic.children) {
    if (out.length >= limit) break;
    collectSubtreeNotes(child, out, limit);
  }
}

function collectSubtreeTopicIds(topic: MindmapTopic, out: string[] = []): string[] {
  out.push(topic.id);
  for (const child of topic.children) {
    collectSubtreeTopicIds(child, out);
  }
  return out;
}

function pickHashes(
  topicIds: string[],
  allHashes: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of topicIds.slice(0, 40)) {
    if (allHashes[id]) out[id] = allHashes[id];
  }
  return out;
}

function buildCaveatsForTopics(
  topicIds: ReadonlySet<string>,
  digest: PitchSignalDigest,
): string[] {
  const caveats: string[] = [];
  for (const cit of digest.citations) {
    if (topicIds.has(cit.topicId) && caveats.length < 4) {
      caveats.push(
        `${cit.sourceName}${cit.locator ? ` (${cit.locator})` : ""}: ${cit.topicTitle}`,
      );
    }
  }
  return caveats;
}

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/g;
const LATIN_LETTER_RE = /[A-Za-z]/g;

/**
 * Infers whether the mindmap content itself is predominantly Chinese so Chinese
 * mindmaps opened in an English UI (e.g. `locale: "en"`) generate cohesive Chinese
 * slide chrome and headlines instead of mixing Chinese titles with English boilerplate.
 */
function inferContentIsZh(digest: PitchSignalDigest, fallbackLocale: Locale): boolean {
  const sample = [
    digest.rootTitle,
    digest.rootSubtitle ?? "",
    ...digest.branches.slice(0, 6).map((b) => b.title),
  ]
    .filter(Boolean)
    .join(" ");
  const cjkCount = (sample.match(CJK_CHAR_RE) ?? []).length;
  const latinCount = (sample.match(LATIN_LETTER_RE) ?? []).length;
  if (cjkCount >= 2 && cjkCount * 3 >= latinCount) return true;
  if (cjkCount === 0 && latinCount >= 4) return false;
  return isChineseLocale(fallbackLocale);
}

function isVisualGuideDigest(digest: PitchSignalDigest): boolean {
  const meaningfulGoal = getMeaningfulIntentGoal(digest.intent?.goal) ?? "";
  const combined = `${digest.rootTitle} ${digest.rootSubtitle ?? ""} ${meaningfulGoal} ${digest.intent?.scenario ?? ""} ${digest.branches.slice(0, 6).map((b) => b.title).join(" ")}`;
  if (
    /导览|指南|教程|科普|赏析|艺术|画作|作品|名画|画家|图谱|睡莲|麦垛|博物馆|美术馆|展览|历史|攻略|入门|路线|学习|课程|读书|笔记|人物|建筑|影评|书评|旅行|游记|\b(?:guides?|tours?|galler(?:y|ies)|museums?|exhibitions?|masterpieces?|art(?:s|ists?|works?)?|paint(?:ings?|ers?)?|histor(?:y|ies)|explainers?|stud(?:y|ies)|courses?|handbooks?|travel|itinerar(?:y|ies)|cultures?)\b/i.test(
      combined,
    )
  ) {
    return true;
  }
  const hasMetricOrExecBranch = digest.branches.some((b) =>
    /metric|kpi|roi|revenue|budget|target|quarter|okr|指标|营收|预算|目标|战略|商业/i.test(b.title),
  );
  return digest.tasks.total === 0 && !hasMetricOrExecBranch && digest.images.length >= 3;
}

function inferScenario(digest: PitchSignalDigest): PitchScenario {
  const sc = digest.intent?.scenario?.toLowerCase() ?? "";
  if (sc.includes("decision") || sc.includes("compare")) return "decision_review";
  if (sc.includes("investor") || sc.includes("pitch") || sc.includes("fund")) return "investor_pitch";
  if (sc.includes("launch") || sc.includes("product")) return "product_launch";
  if (sc.includes("project") || sc.includes("retro") || sc.includes("review")) return "project_review";
  if (sc.includes("teach") || sc.includes("learn") || sc.includes("study")) return "teaching_explainer";
  if (digest.relationships.some((r) => r.semanticKind === "contradicts")) return "decision_review";
  if (digest.tasks.total >= 3) return "project_review";
  if (isVisualGuideDigest(digest)) return "teaching_explainer";
  return "executive_briefing";
}

function isRiskOrActionBranch(branch: MindmapTopic, signal: PitchBranchSignal): boolean {
  if (signal.blockedTaskCount > 0) return true;
  if (signal.taskCount >= 2 && signal.datedTaskCount < signal.taskCount) return true;
  return /risk|blocker|issue|mitigat|action|next step|todo|plan|风险|阻塞|问题|行动|待办|计划/i.test(
    signal.title,
  ) && (branch.children.length > 0 || signal.taskCount > 0);
}

function isTimelineBranch(
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  sheetStructure: MindmapStructure,
): boolean {
  if (branch.structure === "timeline" || sheetStructure === "timeline") return true;
  if (signal.datedTaskCount >= 2) return true;
  if (
    /roadmap|timeline|milestone|phase|schedule|quarter|路线图|时间轴|里程碑|阶段|排期/i.test(
      signal.title,
    ) &&
    branch.children.length >= 2
  ) {
    return true;
  }
  const sequentialChildren = branch.children.filter((c) => {
    const t = richTextToPlainText(c.title).trim();
    return /^(?:Q[1-4]|Phase\s*\d|Step\s*\d|Stage\s*\d|M\d+|W\d+|20\d{2}|第[一二三四五六\d]+[阶步周月])/i.test(
      t,
    );
  });
  return sequentialChildren.length >= 2;
}

function findComparableGroupForTopic(
  topicId: string,
  groups: PitchComparablePropertyGroup[],
): PitchComparablePropertyGroup | undefined {
  return groups.find((g) => g.parentId === topicId);
}

function getTopicCalloutText(topic: MindmapTopic): string {
  return topic.callout ? richTextToPlainText(topic.callout.title).trim() : "";
}

function isCatalogMetadataGroup(
  branch: MindmapTopic,
  group: PitchComparablePropertyGroup,
): boolean {
  if (group.keys.length > 2) return false;
  // Quantitative/decision tables stay tables
  const hasNumericKeys = Object.values(group.keyKinds).some((k) => k === "number" || k === "score");
  if (hasNumericKeys) return false;
  const isCatalogKey = (k: string) =>
    /年代|年份|时期|时间|馆藏|收藏|博物馆|地点|位置|城市|作者|流派|尺寸|材质|版本|出处|来源|year|date|era|period|museum|collection|location|place|artist|author|medium|style|city/i.test(
      k,
    );
  const allCatalogKeys = group.keys.every(isCatalogKey);
  const childrenWithRichProse = branch.children.filter(
    (c) => Boolean(c.subtitle?.trim()) || Boolean(getTopicCalloutText(c)) || Boolean(c.note?.text?.trim()),
  ).length;
  return (allCatalogKeys && childrenWithRichProse >= 2) || (childrenWithRichProse >= Math.ceil(branch.children.length * 0.7) && group.keys.length <= 2);
}

function formatCompactChildMetadata(child: MindmapTopic): string | undefined {
  if (!child.properties?.length) return undefined;
  const parts = child.properties
    .slice(0, 2)
    .map((p) => p.value.trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  return parts.join(" · ").slice(0, 48);
}

function pickDistinctImage(
  candidates: PitchImageSignal[],
  usedResourceIds: Set<string>,
): PitchImageSignal | undefined {
  const unused = candidates.find((img) => !usedResourceIds.has(img.resourceId));
  return unused ?? candidates[0];
}

function buildHeroCoverSlide(
  sheet: MindmapSheet,
  digest: PitchSignalDigest,
  isZh: boolean,
  usedImageResourceIds: Set<string>,
): PitchSlideV2 {
  const rootTitle = digest.rootTitle || sheet.title;
  const inferredScenario = inferScenario(digest);
  const isTeachingGuide = inferredScenario === "teaching_explainer";
  const meaningfulGoal = getMeaningfulIntentGoal(digest.intent?.goal);
  const coverCards: SlideCardItem[] = [];
  if (digest.intent?.audience) {
    coverCards.push({
      id: "cover-meta-audience",
      title: digest.intent.audience,
      body: makeSourceGrounded(
        meaningfulGoal || rootTitle,
        [{ topicId: sheet.rootTopic.id, field: "title" }],
        "source",
      ),
      badge: isZh ? "目标受众" : "AUDIENCE",
    });
  }
  coverCards.push({
    id: "cover-meta-scope",
    title: isTeachingGuide
      ? isZh
        ? `${digest.topology.branchCount} 大主题篇章 · ${digest.topology.nodeCount} 项精选内容`
        : `${digest.topology.branchCount} Curated Chapters · ${digest.topology.nodeCount} Entries`
      : isZh
        ? `${digest.topology.branchCount} 个核心议题 · ${digest.topology.nodeCount} 个节点`
        : `${digest.topology.branchCount} Core Pillars · ${digest.topology.nodeCount} Topics`,
    body: makeSourceGrounded(
      digest.branches.slice(0, 4).map((b) => b.title).join(" · ") || rootTitle,
      [{ topicId: sheet.rootTopic.id, field: "title" }],
      "source",
    ),
    badge: isTeachingGuide ? (isZh ? "导览脉络" : "CHAPTERS") : isZh ? "结构脉络" : "SCOPE",
  });
  if (digest.tasks.total > 0) {
    coverCards.push({
      id: "cover-meta-tasks",
      title: isZh
        ? `${digest.tasks.byStatus.done}/${digest.tasks.total} 已完成${digest.tasks.byStatus.blocked > 0 ? ` · ${digest.tasks.byStatus.blocked} 项阻塞` : ""}`
        : `${digest.tasks.byStatus.done}/${digest.tasks.total} Done${digest.tasks.byStatus.blocked > 0 ? ` · ${digest.tasks.byStatus.blocked} Blocked` : ""}`,
      body: makeSourceGrounded(
        isZh ? "来自导图任务进度追踪" : "Tracked from mindmap milestones",
        [{ topicId: sheet.rootTopic.id, field: "task" }],
        "source",
      ),
      badge: isZh ? "执行状态" : "EXECUTION",
    });
  }
  if (digest.citations.length > 0) {
    coverCards.push({
      id: "cover-meta-citations",
      title: isZh ? `${digest.citations.length} 条可核验引证` : `${digest.citations.length} Verified Citations`,
      body: makeSourceGrounded(
        digest.citations[0]?.sourceName || rootTitle,
        [{ topicId: digest.citations[0]?.topicId ?? sheet.rootTopic.id, field: "citation" }],
        "source",
      ),
      badge: isZh ? "证据来源" : "EVIDENCE",
    });
  } else if (coverCards.length < 3 && digest.branches.length > 0) {
    coverCards.push({
      id: "cover-meta-agenda",
      title: digest.branches.slice(0, 3).map((b) => b.title).join(" · "),
      body: makeSourceGrounded(
        rootTitle,
        digest.branches.slice(0, 3).map((b) => ({ topicId: b.topicId, field: "title" as const })),
        "source",
      ),
      badge: isZh ? "核心议程" : "AGENDA",
    });
  }

  const subheadline =
    digest.rootSubtitle?.trim() ||
    meaningfulGoal ||
    findGlobalSummary(sheet, digest)?.text ||
    (digest.branches.length > 0
      ? (isZh ? "围绕 " : "Structured across ") +
        digest.branches
          .slice(0, 4)
          .map((b) => b.title)
          .join(isZh ? "、" : ", ")
      : undefined);

  const cards = coverCards.slice(0, 4);

  const scenarioEyebrowMap: Record<PitchScenario, { zh: string; en: string }> = {
    executive_briefing: { zh: "高管战略汇报", en: "EXECUTIVE BRIEFING" },
    decision_review: { zh: "方案决策评审", en: "DECISION REVIEW" },
    investor_pitch: { zh: "核心叙事路演", en: "INVESTOR PITCH" },
    product_launch: { zh: "产品发布演示", en: "PRODUCT LAUNCH" },
    project_review: { zh: "项目里程碑复盘", en: "PROJECT REVIEW" },
    teaching_explainer: { zh: "专题导览与深度赏析", en: "CURATED VISUAL GUIDE" },
  };
  const coverEyebrow = isZh
    ? scenarioEyebrowMap[inferredScenario].zh
    : scenarioEyebrowMap[inferredScenario].en;

  // Pick featured cover visual from root topic image (preferred), or a top-level chapter image on visual guides
  const rootImage = digest.images.find((img) => img.topicId === sheet.rootTopic.id);
  const heroImage =
    rootImage ??
    (isTeachingGuide ? digest.images.find((img) => img.depth <= 1) : undefined);
  const heroBlocks: SlideBlock[] = [];
  if (heroImage) {
    usedImageResourceIds.add(heroImage.resourceId);
    heroBlocks.push({
      kind: "visual-media",
      id: "cover-hero-visual",
      mediaKind: "image",
      resourceId: heroImage.resourceId,
      imageFit: "cover",
      caption: makeSourceGrounded(
        heroImage.topicTitle || rootTitle,
        [{ topicId: heroImage.topicId, field: "title" }],
        "source",
      ),
    });
  }
  if (cards.length > 0) {
    heroBlocks.push({ kind: "cards", id: "cover-cards", items: cards });
  }

  const rootNotes: string[] = [];
  if (sheet.rootTopic.note?.text.trim()) {
    rootNotes.push(cleanText(sheet.rootTopic.note.text).slice(0, 340));
  }
  const rootCalloutText = getTopicCalloutText(sheet.rootTopic);
  if (rootCalloutText) {
    rootNotes.push(cleanText(rootCalloutText).slice(0, 340));
  }
  if (meaningfulGoal) {
    rootNotes.push(`${isZh ? "核心目标" : "Core goal"}: ${meaningfulGoal}`);
  }

  return {
    slideId: "slide-cover",
    archetype: "hero-cover",
    variant: heroImage ? "editorial-split-visual" : "editorial-left",
    scqaStage: "cover",
    eyebrow: coverEyebrow,
    headline: rootTitle.slice(0, 200),
    headlineEpistemic: "source",
    subheadline: subheadline?.slice(0, 280),
    blocks: heroBlocks,
    speakerNotes: {
      openingHook: isTeachingGuide
        ? isZh
          ? `欢迎进入「${rootTitle}」专题导览，我们将在关键脉络与代表作品中建立直观印象。`
          : `Welcome to "${rootTitle}" — a curated visual walkthrough highlighting core themes and signature works.`
        : isZh
          ? `本次汇报围绕「${rootTitle}」展开，梳理关键结论、结构脉络与可执行下一步。`
          : `This briefing distills "${rootTitle}" into key conclusions, structural analysis, and concrete next steps.`,
      talkingPoints:
        rootNotes.length > 0
          ? rootNotes
          : digest.branches.slice(0, 4).map((b) => `${b.title} (${b.subtreeSize} nodes)`),
      transitionToNext: isTeachingGuide
        ? isZh
          ? "先从导览主线和整体章节结构切入。"
          : "Let's start with the viewing arc and core chapters."
        : isZh
          ? "接下来先看本次汇报的核心结论与支撑支柱。"
          : "Let's start with the executive thesis and supporting pillars.",
      caveatsAndSources: digest.citations.slice(0, 3).map((c) => c.sourceName),
      estimatedSeconds: 30,
    },
    sourceTopicIds: [sheet.rootTopic.id],
    sourceHashes: pickHashes([sheet.rootTopic.id], digest.topicHashes),
  };
}

function findGlobalSummary(sheet: MindmapSheet, digest: PitchSignalDigest) {
  const root = sheet.rootTopic;
  // Local summaries belong on their source slides, not the cover or deck thesis.
  return digest.summaries.find((summary) =>
    summary.text.trim().length > 0 && summary.parentId === root.id && root.children.length > 0 &&
    root.children.every((child) => summary.coveredTopicIds.includes(child.id)),
  );
}

function selectGlobalThesis(sheet: MindmapSheet, digest: PitchSignalDigest, isZh: boolean): GroundedText {
  const root = sheet.rootTopic;
  const goal = getMeaningfulIntentGoal(digest.intent?.goal);
  if (goal) return makeSourceGrounded(goal, [{ topicId: root.id }]);

  const globalSummary = findGlobalSummary(sheet, digest);
  if (globalSummary) {
    return makeSourceGrounded(globalSummary.text, [{ topicId: globalSummary.summaryTopicId, field: "summary" }]);
  }
  const rootCallout = getTopicCalloutText(root);
  if (rootCallout) return makeSourceGrounded(rootCallout, [{ topicId: root.id, field: "callout" }]);
  const rootNote = root.note?.text ? cleanText(root.note.text) : "";
  if (rootNote) return makeSourceGrounded(rootNote, [{ topicId: root.id, field: "note" }]);
  if (root.subtitle?.trim()) return makeSourceGrounded(root.subtitle.trim(), [{ topicId: root.id, field: "subtitle" }]);

  const names = digest.branches.slice(0, 4).map((branch) => branch.title).join(isZh ? "、" : ", ");
  return makeSourceGrounded(
    isZh ? `「${digest.rootTitle}」的主题概览${names ? `：${names}` : ""}。`
      : `Overview of "${digest.rootTitle}"${names ? `: ${names}` : ""}.`,
    digest.branches.slice(0, 4).map((branch) => ({ topicId: branch.topicId, field: "title" })),
    "synthesis",
  );
}

function buildExecutiveThesisSlide(
  sheet: MindmapSheet,
  digest: PitchSignalDigest,
  isZh: boolean,
): PitchSlideV2 {
  const isTeachingGuide = inferScenario(digest) === "teaching_explainer";
  const meaningfulCriteria = filterMeaningfulIntentCriteria(digest.intent?.criteria);
  const thesis = selectGlobalThesis(sheet, digest, isZh);
  const thesisText = thesis.text;
  // A local clause cut at a semicolon is not a deck-wide conclusion. Keep long
  // source statements in the body and use a complete, neutral heading instead.
  const headlineLimit = isZh ? 34 : 76;
  const overviewTitle = isZh ? `${digest.rootTitle}：主题概览` : `${digest.rootTitle}: Overview`;
  const headline = thesisText.length <= headlineLimit
    ? thesisText
    : overviewTitle.length <= headlineLimit ? overviewTitle : isZh ? "主题概览" : "Presentation Overview";

  const calloutBlock: CalloutSlideBlock = {
    kind: "callout",
    id: "exec-thesis-callout",
    tone: "thesis",
    label: isTeachingGuide ? (isZh ? "导览主线" : "CURATORIAL THREAD") : isZh ? "核心结论" : "Executive Thesis",
    content: thesis,
  };

  // Up to 4 supporting pillar cards (preserve branch order for guides; size-sorted for exec briefings)
  const pillarBranches = isTeachingGuide
    ? digest.branches.slice(0, 4)
    : [...digest.branches].sort((a, b) => b.subtreeSize - a.subtreeSize).slice(0, 3);

  const usedPillarAssets = new Set<string>();
  const pillarItems: SlideCardItem[] = pillarBranches.map((b, idx) => {
    const branchTopic = sheet.rootTopic.children.find((c) => c.id === b.topicId);
    const childTitles = (branchTopic?.children ?? [])
      .slice(0, 3)
      .map((c) => richTextToPlainText(c.title).trim())
      .filter(Boolean);
    const bodyText =
      b.summaryTexts[0] ||
      (isTeachingGuide && b.subtitle ? b.subtitle : "") ||
      b.calloutText ||
      (b.noteExcerpt ? firstSentence(b.noteExcerpt, 110) : "") ||
      (childTitles.length > 0
        ? childTitles.join(isZh ? " · " : " · ")
        : b.subtitle || (isZh ? "关键支撑维度" : "Key supporting pillar"));

    // Attach distinct branch image if available without duplicating identical assets across pillar cards
    let pillarImageRes: string | undefined;
    if (b.imageResourceId && !usedPillarAssets.has(b.imageResourceId)) {
      pillarImageRes = b.imageResourceId;
      usedPillarAssets.add(b.imageResourceId);
    }

    return {
      id: `pillar-${idx + 1}`,
      title: b.title,
      badge:
        b.blockedTaskCount > 0
          ? isZh
            ? `${b.blockedTaskCount} 项阻塞`
            : `${b.blockedTaskCount} blocked`
          : b.taskCount > 0
            ? `${b.taskCount} ${isZh ? "任务" : "tasks"}`
            : `0${idx + 1}`,
      ...(pillarImageRes ? { imageResourceId: pillarImageRes, imageAlt: b.title } : {}),
      body: makeSourceGrounded(
        bodyText,
        [{ topicId: b.topicId, field: b.summaryTexts[0] ? "summary" : "title" }],
        "source",
      ),
    };
  });

  const blocks: SlideBlock[] = [calloutBlock];
  if (pillarItems.length > 0) {
    blocks.push({ kind: "cards", id: "exec-pillars", items: pillarItems });
  }

  // Highlight critical conflict or blocked gate in footerTakeaway
  const conflict = digest.relationships.find((r) => r.semanticKind === "contradicts");
  const blockedCount = digest.tasks.byStatus.blocked;
  let footerTakeaway: GroundedText | undefined;
  if (conflict) {
    footerTakeaway = makeSourceGrounded(
      isZh
        ? `核心权衡：${conflict.fromTitle} 与 ${conflict.toTitle}${conflict.title ? `（${conflict.title}）` : ""} 需明确取舍。`
        : `Key trade-off: align on ${conflict.fromTitle} vs. ${conflict.toTitle}${conflict.title ? ` (${conflict.title})` : ""}.`,
      [
        { topicId: conflict.fromId, field: "relationship" },
        { topicId: conflict.toId, field: "relationship" },
      ],
      "source",
    );
  } else if (blockedCount > 0) {
    footerTakeaway = makeSourceGrounded(
      isZh
        ? `执行卡点：当前有 ${blockedCount} 项阻塞任务，推进前需优先明确责任人与解阻方案。`
        : `Execution gate: ${blockedCount} blocked task(s) require resolution before launch.`,
      digest.tasks.blockedItems.slice(0, 3).map((t) => ({ topicId: t.topicId, field: "task" })),
      "source",
    );
  }

  const sourceIds = Array.from(
    new Set([sheet.rootTopic.id, ...thesis.sourceRefs.map((ref) => ref.topicId), ...pillarBranches.map((b) => b.topicId)]),
  );

  return {
    slideId: "slide-exec-thesis",
    archetype: "executive-thesis",
    variant: "thesis-plus-pillars",
    scqaStage: "answer",
    eyebrow: isTeachingGuide ? (isZh ? "导览总览" : "CURATORIAL OVERVIEW") : isZh ? "执行摘要" : "EXECUTIVE SUMMARY",
    headline,
    headlineEpistemic: headline === thesisText && thesis.epistemic === "source" ? "source" : "synthesis",
    subheadline: meaningfulCriteria.length > 0
      ? `${isZh ? "决策标准" : "Decision criteria"}: ${meaningfulCriteria.slice(0, 4).join(" · ")}`
      : undefined,
    blocks,
    footerTakeaway,
    speakerNotes: {
      openingHook: isTeachingGuide
        ? isZh
          ? "先抓住这条主线，再去细看每个篇章里的代表作品与对照细节。"
          : "Keep this core viewing thread in mind as we explore each thematic chapter."
        : isZh
          ? "如果本次会议只记住一页，就是这一页的核心判断。"
          : "If there is one slide to remember from this deck, it is this synthesis.",
      talkingPoints: [
        thesisText,
        ...pillarItems.map((p) => `${p.title}: ${p.body.text}`),
      ],
      transitionToNext: isTeachingGuide
        ? isZh
          ? "接下来逐章赏析各主题的代表作与细节特征。"
          : "Next, let's walk through each thematic chapter and its signature works."
        : isZh
          ? "下面逐一拆解各核心主题与关键支撑细节。"
          : "Next, let's examine each major workstream and its supporting structure.",
      caveatsAndSources: digest.gaps.slice(0, 3).map((g) => g.summary),
      estimatedSeconds: 60,
    },
    sourceTopicIds: sourceIds,
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildComparisonSlide(
  slideId: string,
  title: string,
  group: PitchComparablePropertyGroup,
  digest: PitchSignalDigest,
  isZh: boolean,
  parentBranch?: MindmapTopic,
): PitchSlideV2 {
  const childById = new Map<string, MindmapTopic>();
  for (const c of parentBranch?.children ?? []) childById.set(c.id, c);
  const subtitleCount = group.rows.filter((r) => Boolean(childById.get(r.topicId)?.subtitle?.trim())).length;
  const includeTakeawayCol = subtitleCount >= 2 && group.keys.length <= 3;

  const baseKeys = group.keys.slice(0, includeTakeawayCol ? 3 : 4);
  const columns = [
    isZh ? "对象" : "Option",
    ...baseKeys,
    ...(includeTakeawayCol ? [isZh ? "看点与洞察" : "Key Highlight"] : []),
  ];
  const rows: SlideTableRow[] = group.rows.slice(0, 6).map((row) => {
    const child = childById.get(row.topicId);
    const cells: GroundedText[] = [
      makeSourceGrounded(row.title, [{ topicId: row.topicId, field: "title" }], "source"),
      ...baseKeys.map((key) => {
        const val = row.values[key];
        return val
          ? makeSourceGrounded(val, [{ topicId: row.topicId, field: "property" }], "source")
          : makeSourceGrounded("TBD", [{ topicId: row.topicId, field: "property" }], "placeholder", `Fill ${key} for ${row.title}`);
      }),
    ];
    if (includeTakeawayCol) {
      const insight = child?.subtitle?.trim() || (child?.note?.text ? firstSentence(child.note.text, 70) : "—");
      cells.push(makeSourceGrounded(insight, [{ topicId: row.topicId, field: child?.subtitle ? "subtitle" : "title" }], "source"));
    }
    return { cells };
  });

  const tableBlock: TableSlideBlock = {
    kind: "table",
    id: `${slideId}-table`,
    tableRole: "comparison",
    columns,
    rows,
  };

  const sourceIds = [group.parentId, ...group.rows.map((r) => r.topicId)];
  return {
    slideId,
    archetype: "comparison-matrix",
    variant: "structured-table",
    scqaStage: "evidence",
    eyebrow: isZh ? "多维对比" : "COMPARISON MATRIX",
    headline: isZh
      ? `${title}：跨 ${group.keys.length} 项核心维度对比`
      : `${title}: Comparing ${group.rows.length} options across ${group.keys.length} dimensions`,
    headlineEpistemic: "source",
    subheadline: filterMeaningfulIntentCriteria(digest.intent?.criteria).length > 0
      ? `${isZh ? "评估标准" : "Criteria"}: ${filterMeaningfulIntentCriteria(digest.intent?.criteria).slice(0, 4).join(" · ")}`
      : undefined,
    blocks: [tableBlock],
    speakerNotes: {
      talkingPoints: group.rows.map(
        (r) =>
          `${r.title}: ${group.keys.map((k) => `${k}=${r.values[k] ?? "TBD"}`).join(", ")}`,
      ),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 60,
    },
    sourceTopicIds: sourceIds,
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildTimelineSlide(
  slideId: string,
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  digest: PitchSignalDigest,
  isZh: boolean,
  stepOffset = 0,
): PitchSlideV2 {
  const sourceTopics = branch.children.length > 0 ? branch.children : [branch];
  const items: SlideTimelineItem[] = sourceTopics.slice(0, 5).map((child, idx) => {
    const childTitle = richTextToPlainText(child.title).trim() || `Step ${idx + 1}`;
    const childDetails = child.children
      .slice(0, 3)
      .map((g) => richTextToPlainText(g.title).trim())
      .filter(Boolean);
    const detailText =
      childDetails.join(" · ") ||
      child.subtitle ||
      (child.note?.text ? firstSentence(child.note.text, 90) : "") ||
      (isZh ? "关键里程碑交付项" : "Key milestone deliverable");

    const timeframe =
      child.task?.dueDate ||
      child.task?.startDate ||
      child.properties?.find((p) => p.kind === "date")?.value;

    return {
      step: String(stepOffset + idx + 1).padStart(2, "0"),
      timeframe,
      title: childTitle,
      detail: makeSourceGrounded(
        detailText,
        [{ topicId: child.id, field: childDetails.length > 0 ? "title" : "task" }],
        "source",
      ),
      owner: child.task?.owner,
      status: child.task?.status,
    };
  });

  const block: TimelineSlideBlock = {
    kind: "timeline",
    id: `${slideId}-timeline`,
    items,
  };

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = collectSubtreeTopicIds(branch);

  return {
    slideId,
    archetype: "timeline-roadmap",
    variant: "horizontal-stepper",
    scqaStage: "action",
    eyebrow: isZh ? "路线图与里程碑" : "TIMELINE & ROADMAP",
    headline: isZh
      ? `${signal.title}：分 ${items.length} 阶段推进关键里程碑`
      : `${signal.title}: ${items.length}-stage execution roadmap`,
    headlineEpistemic: "source",
    subheadline: signal.subtitle,
    blocks: [block],
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : items.map(
              (i) =>
                `${i.step} ${i.title}${i.timeframe ? ` (${i.timeframe})` : ""}: ${i.detail.text}`,
            ),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 55,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildRiskActionSlide(
  slideId: string,
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  digest: PitchSignalDigest,
  isZh: boolean,
): PitchSlideV2 {
  const columns = isZh
    ? ["事项 / 风险", "状态", "负责人 / 截止", "应对与细节"]
    : ["Item / Risk", "Status", "Owner / Due", "Mitigation / Detail"];

  const items = branch.children.length > 0 ? branch.children : [branch];
  const rows: SlideTableRow[] = items.slice(0, 6).map((item) => {
    const t = richTextToPlainText(item.title).trim();
    const statusLabel = item.task
      ? `${item.task.status}${item.task.priority ? ` · P${item.task.priority}` : ""}`
      : isZh
        ? "待确认"
        : "Open";
    const ownerDue = [item.task?.owner, item.task?.dueDate].filter(Boolean).join(" · ");
    const detail =
      item.children
        .slice(0, 2)
        .map((c) => richTextToPlainText(c.title).trim())
        .filter(Boolean)
        .join("；") ||
      item.subtitle ||
      (item.note?.text ? firstSentence(item.note.text, 80) : "");

    return {
      highlight: item.task?.status === "blocked" || item.task?.priority === 1,
      cells: [
        makeSourceGrounded(t, [{ topicId: item.id, field: "title" }], "source"),
        makeSourceGrounded(
          statusLabel,
          [{ topicId: item.id, field: item.task ? "task" : "title" }],
          item.task ? "source" : "synthesis",
        ),
        ownerDue
          ? makeSourceGrounded(ownerDue, [{ topicId: item.id, field: "task" }], "source")
          : makeSourceGrounded(
              "TBD",
              [{ topicId: item.id, field: "task" }],
              "placeholder",
              isZh ? `补充「${t}」的负责人与时间节点` : `Assign owner & target date for "${t}"`,
            ),
        makeSourceGrounded(
          detail || (isZh ? "需明确缓解措施与验收标准" : "Define mitigation & exit criteria"),
          [{ topicId: item.id, field: detail ? "title" : "task" }],
          detail ? "source" : "synthesis",
        ),
      ],
    };
  });

  const blocks: SlideBlock[] = [
    {
      kind: "table",
      id: `${slideId}-risk-table`,
      tableRole: signal.blockedTaskCount > 0 ? "risk" : "action",
      columns,
      rows,
    },
  ];

  if (signal.blockedTaskCount > 0) {
    blocks.push({
      kind: "callout",
      id: `${slideId}-gate-callout`,
      tone: "warning",
      label: isZh ? "关键阻塞提醒" : "Critical Blocker Gate",
      content: makeSourceGrounded(
        isZh
          ? `本分支存在 ${signal.blockedTaskCount} 项阻塞任务，建议会前确认根因与负责人。`
          : `${signal.blockedTaskCount} blocked task(s) in this workstream need an owner and unblocking plan.`,
        [{ topicId: branch.id, field: "task" }],
        "source",
      ),
    });
  }

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = collectSubtreeTopicIds(branch);

  return {
    slideId,
    archetype: "risk-action-plan",
    variant: "owner-table",
    scqaStage: "action",
    eyebrow: isZh ? "风险与行动计划" : "RISKS & ACTION PLAN",
    headline:
      signal.blockedTaskCount > 0
        ? isZh
          ? `${signal.title}：优先解除 ${signal.blockedTaskCount} 项关键阻塞`
          : `${signal.title}: Resolve ${signal.blockedTaskCount} blocked gate(s) first`
        : isZh
          ? `${signal.title}：明确关键行动项与责任分工`
          : `${signal.title}: Key risks, owners, and next steps`,
    headlineEpistemic: "source",
    subheadline: signal.subtitle,
    blocks,
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : rows.map((r) => r.cells.map((c) => c.text).join(" | ")),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 60,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildSubtreeSpotlightSlide(
  slideId: string,
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  digest: PitchSignalDigest,
  isZh: boolean,
  variant: "diagram-right-60" | "diagram-left-60",
): PitchSlideV2 {
  const highlights = branch.children
    .filter((c) => c.task?.status === "blocked" || c.task?.priority === 1 || c.children.length >= 2)
    .slice(0, 4)
    .map((c) => c.id);

  const diagramBlock: SubtreeDiagramSlideBlock = {
    kind: "subtree-diagram",
    id: `${slideId}-diagram`,
    rootTopicId: branch.id,
    maxDepth: signal.maxDepth >= 3 ? 3 : 2,
    structureOverride: branch.structure,
    highlightTopicIds: highlights.length > 0 ? highlights : undefined,
    caption: makeSourceGrounded(
      isZh
        ? `聚焦子树结构（共 ${signal.subtreeSize} 个节点）`
        : `Focused mindmap structure (${signal.subtreeSize} topics)`,
      [{ topicId: branch.id, field: "title" }],
      "source",
    ),
  };

  const bulletItems = branch.children.slice(0, 4).map((child) => {
    const childTitle = richTextToPlainText(child.title).trim();
    const grandTitles = child.children
      .slice(0, 3)
      .map((g) => richTextToPlainText(g.title).trim())
      .filter(Boolean);
    const detailText =
      grandTitles.join(" · ") ||
      child.subtitle ||
      (child.note?.text ? firstSentence(child.note.text, 88) : undefined);

    return {
      lead: childTitle,
      detail: detailText
        ? makeSourceGrounded(detailText, [{ topicId: child.id, field: "title" }], "source")
        : undefined,
      status: child.task?.status,
      badge: child.edgeLabel || child.labels?.[0],
    };
  });

  const bulletsBlock: BulletsSlideBlock = {
    kind: "bullets",
    id: `${slideId}-points`,
    items:
      bulletItems.length > 0
        ? bulletItems
        : [{ lead: signal.title, detail: makeSourceGrounded(signal.subtitle ?? signal.title, [{ topicId: branch.id, field: "title" }], "source") }],
  };

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = collectSubtreeTopicIds(branch);

  return {
    slideId,
    archetype: "subtree-spotlight",
    variant,
    scqaStage: "evidence",
    eyebrow: isZh ? "结构深度拆解" : "STRUCTURAL DEEP DIVE",
    headline: signal.summaryTexts[0]
      ? firstSentence(signal.summaryTexts[0], isZh ? 34 : 76)
      : isZh
        ? `${signal.title}：拆解 ${branch.children.length} 条核心脉络`
        : `${signal.title}: ${branch.children.length} core structural branches`,
    headlineEpistemic: "source",
    subheadline: signal.subtitle || signal.calloutText,
    blocks: [bulletsBlock, diagramBlock],
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : bulletItems.map((b) => `${b.lead}${b.detail ? ` — ${b.detail.text}` : ""}`),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 65,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildBentoGridSlide(
  slideId: string,
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  digest: PitchSignalDigest,
  isZh: boolean,
  variant: "bento-2x2" | "bento-3col" | "bento-1+2",
  validAssetIds?: ReadonlySet<string>,
): PitchSlideV2 {
  const items: SlideCardItem[] = branch.children.slice(0, 6).map((child, idx) => {
    const childTitle = richTextToPlainText(child.title).trim();
    const grand = child.children
      .slice(0, 3)
      .map((g) => richTextToPlainText(g.title).trim())
      .filter(Boolean);
    const compactMeta = formatCompactChildMetadata(child);
    const propsText = child.properties
      ?.slice(0, 2)
      .map((p) => `${p.key}: ${p.value}`)
      .join(" · ");
    // Prioritize evocative curatorial subtitle/children over raw property dumps (compactMeta goes into badge!)
    const bodyText =
      grand.join(" · ") ||
      child.subtitle?.trim() ||
      getTopicCalloutText(child) ||
      (child.note?.text ? firstSentence(child.note.text, 100) : "") ||
      propsText ||
      (isZh ? "核心要点" : "Key takeaway");

    const numericProp = child.properties?.find((p) => p.kind === "number" || p.kind === "score");
    const childImageRes =
      child.image?.resourceId && (!validAssetIds || validAssetIds.has(child.image.resourceId))
        ? child.image.resourceId
        : undefined;

    return {
      id: `${slideId}-card-${idx + 1}`,
      title: childTitle,
      badge: compactMeta ?? child.labels?.[0] ?? child.task?.status ?? `0${idx + 1}`,
      metric: numericProp ? { value: numericProp.value, unit: numericProp.key } : undefined,
      span: variant === "bento-1+2" && idx === 0 ? 2 : 1,
      ...(childImageRes ? { imageResourceId: childImageRes, imageAlt: childTitle } : {}),
      body: makeSourceGrounded(
        bodyText,
        [{ topicId: child.id, field: child.subtitle ? "subtitle" : "title" }],
        "source",
      ),
    };
  });

  const block: CardsSlideBlock = {
    kind: "cards",
    id: `${slideId}-cards`,
    items,
  };

  // Surface a child callout as crisp footerTakeaway so critical notes (e.g. "《向日葵》不是单独一幅画") aren't lost
  const childWithCallout = branch.children.find((c) => Boolean(getTopicCalloutText(c)));
  const childCalloutText = childWithCallout ? getTopicCalloutText(childWithCallout) : "";
  const footerTakeaway = childCalloutText
    ? makeSourceGrounded(
        cleanText(childCalloutText).slice(0, 220),
        [{ topicId: childWithCallout!.id, field: "callout" }],
        "source",
      )
    : undefined;

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = collectSubtreeTopicIds(branch);

  return {
    slideId,
    archetype: "bento-grid",
    variant,
    scqaStage: "evidence",
    eyebrow: isZh ? "主题赏析" : "KEY HIGHLIGHTS",
    headline: signal.summaryTexts[0]
      ? firstSentence(signal.summaryTexts[0], isZh ? 34 : 76)
      : isZh
        ? `${signal.title}：${items.length} 项核心看点`
        : `${signal.title}: ${items.length} core highlights`,
    headlineEpistemic: "source",
    subheadline: signal.subtitle || signal.calloutText,
    blocks: [block],
    footerTakeaway,
    speakerNotes: {
      talkingPoints:
        notes.length > 0 ? notes : items.map((c) => `${c.title}: ${c.body.text}`),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 55,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildStructuredListSlide(
  slideId: string,
  title: string,
  items: Array<{ topic: MindmapTopic; subtitle?: string }>,
  digest: PitchSignalDigest,
  isZh: boolean,
  eyebrow?: string,
  parentBranch?: MindmapTopic,
): PitchSlideV2 {
  const bullets: BulletsSlideBlock["items"] = items.slice(0, 5).map(({ topic, subtitle }) => {
    const t = richTextToPlainText(topic.title).trim();
    const childText = topic.children
      .slice(0, 3)
      .map((c) => richTextToPlainText(c.title).trim())
      .filter(Boolean)
      .join(" · ");
    const detail =
      childText ||
      subtitle ||
      topic.subtitle ||
      (topic.note?.text ? firstSentence(topic.note.text, 100) : undefined);

    return {
      lead: t,
      detail: detail
        ? makeSourceGrounded(detail, [{ topicId: topic.id, field: "title" }], "source")
        : undefined,
      status: topic.task?.status,
      badge: topic.labels?.[0] ?? topic.edgeLabel,
    };
  });

  const notes: string[] = [];
  if (parentBranch?.note?.text.trim()) {
    const parentTitle = richTextToPlainText(parentBranch.title).trim();
    const cleaned = cleanText(parentBranch.note.text);
    if (cleaned) notes.push(`${parentTitle}: ${cleaned.slice(0, 340)}`);
  }
  for (const { topic } of items) {
    collectSubtreeNotes(topic, notes, 6);
  }
  const sourceIds = Array.from(
    new Set([
      ...(parentBranch ? [parentBranch.id] : []),
      ...items.flatMap(({ topic }) => collectSubtreeTopicIds(topic)),
    ]),
  );

  return {
    slideId,
    archetype: "structured-list",
    variant: "clean-list",
    scqaStage: "evidence",
    eyebrow: eyebrow ?? (isZh ? "主题要点" : "STRUCTURED OVERVIEW"),
    headline: title,
    headlineEpistemic: "source",
    blocks: [{ kind: "bullets", id: `${slideId}-bullets`, items: bullets }],
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : bullets.map((b) => `${b.lead}${b.detail ? ` — ${b.detail.text}` : ""}`),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 45,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildSynthesisClosingSlide(
  digest: PitchSignalDigest,
  isZh: boolean,
): PitchSlideV2 {
  const columns = isZh
    ? ["关注项", "类型", "具体说明"]
    : ["Focus Area", "Type", "Next Step / Action"];

  const rows: SlideTableRow[] = [];
  for (const blocked of digest.tasks.blockedItems.slice(0, 3)) {
    rows.push({
      highlight: true,
      cells: [
        makeSourceGrounded(blocked.title, [{ topicId: blocked.topicId, field: "task" }], "source"),
        makeSourceGrounded(isZh ? "阻塞任务" : "Blocked", [{ topicId: blocked.topicId, field: "task" }], "source"),
        makeSourceGrounded(
          `${blocked.owner ? `@${blocked.owner} · ` : ""}${blocked.dueDate ?? (isZh ? "需明确解阻日期" : "Set unblock date")}`,
          [{ topicId: blocked.topicId, field: "task" }],
          blocked.dueDate ? "source" : "placeholder",
        ),
      ],
    });
  }

  for (const rel of digest.relationships.filter((r) => r.semanticKind === "contradicts" || r.semanticKind === "blocks").slice(0, 2)) {
    rows.push({
      cells: [
        makeSourceGrounded(`${rel.fromTitle} → ${rel.toTitle}`, [{ topicId: rel.fromId, field: "relationship" }], "source"),
        makeSourceGrounded(rel.semanticKind, [{ topicId: rel.fromId, field: "relationship" }], "source"),
        makeSourceGrounded(
          rel.title || (isZh ? "需在会上对齐权衡结论" : "Resolve dependency / trade-off in review"),
          [{ topicId: rel.toId, field: "relationship" }],
          rel.title ? "source" : "synthesis",
        ),
      ],
    });
  }

  for (const gap of digest.gaps.slice(0, Math.max(1, 5 - rows.length))) {
    rows.push({
      cells: [
        makeSourceGrounded(gap.kind.replace(/_/g, " "), gap.topicIds.map((id) => ({ topicId: id })), "synthesis"),
        makeSourceGrounded(isZh ? "待补证据" : "Prep Gap", gap.topicIds.map((id) => ({ topicId: id })), "placeholder"),
        makeSourceGrounded(gap.promptHint, gap.topicIds.map((id) => ({ topicId: id })), "placeholder"),
      ],
    });
  }

  const sourceIds = Array.from(
    new Set([
      // This page consumes sheet-wide relationships and rollups, including newly
      // introduced blockers that are not among its previously selected rows.
      digest.rootTopicId,
      ...digest.tasks.blockedItems.map((b) => b.topicId),
      ...digest.gaps.flatMap((g) => g.topicIds),
    ]),
  );

  return {
    slideId: "slide-closing-action",
    archetype: "risk-action-plan",
    variant: "decision-risks-split",
    scqaStage: "action",
    eyebrow: isZh ? "收尾与下一步" : "DECISIONS & NEXT STEPS",
    headline: isZh
      ? "会前准备、关键阻塞与决策清单"
      : "Key decisions, blockers, and follow-up actions",
    headlineEpistemic: "synthesis",
    blocks: [
      {
        kind: "table",
        id: "closing-action-table",
        tableRole: "action",
        columns,
        rows: rows.slice(0, 6),
      },
    ],
    speakerNotes: {
      talkingPoints: rows.map((r) => r.cells.map((c) => c.text).join(" — ")),
      caveatsAndSources: digest.gaps.map((g) => g.summary),
      estimatedSeconds: 50,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildKpiScorecardSlide(
  slideId: string,
  title: string,
  kpis: PitchKpiCandidate[],
  branch: MindmapTopic | undefined,
  digest: PitchSignalDigest,
  isZh: boolean,
): PitchSlideV2 {
  const selected = kpis.slice(0, 4);
  const items: SlideCardItem[] = selected.map((kpi, idx) => {
    const bodyText =
      kpi.sample || (isZh ? "基于导图结构化数值属性提取" : "Grounded directly from structured mindmap data");
    const metricSample = kpi.sample && kpi.sample.trim() !== bodyText.trim() ? kpi.sample : undefined;
    return {
      id: `${slideId}-kpi-${idx + 1}`,
      title: kpi.label,
      badge: kpi.delta ?? (isZh ? "实测指标" : "KPI"),
      metric: {
        value: kpi.value,
        unit: kpi.unit,
        delta: kpi.delta,
        ...(metricSample ? { sample: metricSample } : {}),
      },
      body: makeSourceGrounded(bodyText, kpi.sourceRefs, "source"),
    };
  });

  const cardsBlock: CardsSlideBlock = {
    kind: "cards",
    id: `${slideId}-kpi-cards`,
    items,
  };

  const blocks: SlideBlock[] = [cardsBlock];
  const noteText = branch?.note?.text.trim() ? firstSentence(branch.note.text, 160) : undefined;
  if (noteText) {
    blocks.push({
      kind: "callout",
      id: `${slideId}-kpi-note`,
      tone: "thesis",
      label: isZh ? "指标解读" : "Key Commentary",
      content: makeSourceGrounded(noteText, [{ topicId: branch!.id, field: "note" }], "source"),
    });
  }

  const sourceIds = Array.from(
    new Set([...(branch ? [branch.id] : []), ...selected.map((k) => k.topicId)]),
  );

  return {
    slideId,
    archetype: "kpi-scorecard",
    variant: selected.length === 4 ? "4-up-strip" : blocks.length > 1 ? "kpi-plus-commentary" : "3-up-hero",
    scqaStage: "evidence",
    eyebrow: isZh ? "核心量化指标" : "KPI SCORECARD",
    headline: isZh
      ? `${title}：${selected.length} 项核心量化指标一览`
      : `${title}: ${selected.length} grounded key metrics`,
    headlineEpistemic: "source",
    subheadline: branch?.subtitle,
    blocks,
    speakerNotes: {
      talkingPoints: selected.map(
        (k) => `${k.label}: ${k.value}${k.delta ? ` (${k.delta})` : ""}${k.sample ? ` — ${k.sample}` : ""}`,
      ),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 50,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildQuadrantSlide(
  slideId: string,
  candidate: PitchQuadrantCandidate,
  branch: MindmapTopic,
  digest: PitchSignalDigest,
  isZh: boolean,
): PitchSlideV2 {
  const quadrantBlock: QuadrantSlideBlock = {
    kind: "quadrant",
    id: `${slideId}-quadrant`,
    xAxis: candidate.xAxis,
    yAxis: candidate.yAxis,
    quadrantLabels: candidate.quadrantLabels,
    items: candidate.items.slice(0, 12).map((item, idx) => ({
      id: `${slideId}-q-${idx + 1}`,
      label: item.label,
      quadrant: item.quadrant,
      rationale: makeSourceGrounded(item.rationale, item.sourceRefs, "source"),
      badge: item.quadrant.toUpperCase(),
    })),
  };

  const q1Count = candidate.items.filter((i) => i.quadrant === "q1").length;
  const blocks: SlideBlock[] = [quadrantBlock];
  if (q1Count > 0) {
    const q1Names = candidate.items
      .filter((i) => i.quadrant === "q1")
      .slice(0, 3)
      .map((i) => i.label)
      .join(isZh ? "、" : ", ");
    blocks.push({
      kind: "callout",
      id: `${slideId}-quadrant-takeaway`,
      tone: "decision",
      label: isZh ? "优先象限" : "Top-Right Priority",
      content: makeSourceGrounded(
        isZh
          ? `高优先象限（${candidate.quadrantLabels[0]}）聚焦：${q1Names}。`
          : `Top-right priority (${candidate.quadrantLabels[0]}): ${q1Names}.`,
        candidate.items
          .filter((i) => i.quadrant === "q1")
          .slice(0, 3)
          .map((i) => ({ topicId: i.topicId, field: "property" })),
        "source",
      ),
    });
  }

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = Array.from(
    new Set([branch.id, ...candidate.items.map((i) => i.topicId)]),
  );

  return {
    slideId,
    archetype: "quadrant-2x2",
    variant: "labeled-quadrants",
    scqaStage: "evidence",
    eyebrow: isZh ? "二维定位矩阵" : "2×2 STRATEGIC QUADRANT",
    headline: isZh
      ? `${candidate.parentTitle}：按双维度定位 ${candidate.items.length} 个核心选项`
      : `${candidate.parentTitle}: Positioning ${candidate.items.length} options across 2 dimensions`,
    headlineEpistemic: "source",
    subheadline: `${candidate.xAxis[0]} → ${candidate.xAxis[1]}  |  ${candidate.yAxis[0]} → ${candidate.yAxis[1]}`,
    blocks,
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : candidate.items.map((i) => `[${i.quadrant.toUpperCase()}] ${i.label}: ${i.rationale}`),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 60,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildSplitInsightVisualSlide(
  slideId: string,
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  visual:
    | { kind: "chart"; chart: PitchChartCandidate }
    | { kind: "image"; image: PitchImageSignal }
    | { kind: "equation"; equation: PitchEquationSignal },
  digest: PitchSignalDigest,
  isZh: boolean,
  variant: "media-right" | "media-left" | "chart-dominant",
): PitchSlideV2 {
  const mediaBlock: VisualMediaSlideBlock =
    visual.kind === "chart"
      ? {
          kind: "visual-media",
          id: `${slideId}-chart`,
          mediaKind: "chart",
          chartType: visual.chart.chartType,
          categories: visual.chart.categories,
          series: visual.chart.series,
          unit: visual.chart.unit,
          sampleNote: visual.chart.sampleNote,
          caption: makeSourceGrounded(visual.chart.title, visual.chart.sourceRefs, "source"),
        }
      : visual.kind === "image"
        ? {
            kind: "visual-media",
            id: `${slideId}-image`,
            mediaKind: "image",
            resourceId: visual.image.resourceId,
            caption: makeSourceGrounded(
              visual.image.topicTitle,
              [{ topicId: visual.image.topicId, field: "title" }],
              "source",
            ),
          }
        : {
            kind: "visual-media",
            id: `${slideId}-equation`,
            mediaKind: "equation",
            latex: visual.equation.latex,
            caption: makeSourceGrounded(
              visual.equation.topicTitle,
              [{ topicId: visual.equation.topicId, field: "title" }],
              "source",
            ),
          };

  const bulletItems: BulletsSlideBlock["items"] =
    branch.children.length > 0
      ? branch.children.slice(0, 4).map((child) => {
          const ct = richTextToPlainText(child.title).trim();
          const compactMeta = formatCompactChildMetadata(child);
          const detailText =
            child.subtitle?.trim() ||
            (child.note?.text ? firstSentence(child.note.text, 90) : undefined) ||
            child.properties
              ?.slice(0, 2)
              .map((p) => `${p.key}: ${p.value}`)
              .join(" · ");
          return {
            lead: ct,
            detail: detailText
              ? makeSourceGrounded(
                  detailText,
                  [{ topicId: child.id, field: child.subtitle ? "subtitle" : "title" }],
                  "source",
                )
              : undefined,
            status: child.task?.status,
            badge: compactMeta ?? child.labels?.[0] ?? child.edgeLabel,
          };
        })
      : [
          {
            lead: signal.title,
            detail: makeSourceGrounded(
              signal.noteExcerpt
                ? firstSentence(signal.noteExcerpt, 120)
                : signal.subtitle || (isZh ? "关键视觉证据与结构说明" : "Supporting visual evidence"),
              [{ topicId: branch.id, field: signal.noteExcerpt ? "note" : "title" }],
              "source",
            ),
          },
        ];

  const bulletsBlock: BulletsSlideBlock = {
    kind: "bullets",
    id: `${slideId}-insights`,
    items: bulletItems,
  };

  const childWithCallout = branch.children.find((c) => Boolean(getTopicCalloutText(c)));
  const childCalloutText = childWithCallout ? getTopicCalloutText(childWithCallout) : "";
  const footerTakeaway = childCalloutText
    ? makeSourceGrounded(
        cleanText(childCalloutText).slice(0, 220),
        [{ topicId: childWithCallout!.id, field: "callout" }],
        "source",
      )
    : undefined;

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = collectSubtreeTopicIds(branch);

  return {
    slideId,
    archetype: "split-insight-visual",
    variant,
    scqaStage: "evidence",
    eyebrow:
      visual.kind === "chart"
        ? isZh
          ? "数据对比图表"
          : "DATA VISUALIZATION"
        : visual.kind === "equation"
          ? isZh
            ? "核心模型公式"
            : "QUANTITATIVE MODEL"
          : isZh
            ? "图文洞察"
            : "VISUAL INSIGHT",
    headline:
      visual.kind === "chart"
        ? visual.chart.title
        : signal.summaryTexts[0]
          ? firstSentence(signal.summaryTexts[0], isZh ? 34 : 76)
          : signal.title,
    headlineEpistemic: "source",
    subheadline:
      visual.kind === "chart"
        ? visual.chart.sampleNote
        : signal.subtitle || signal.calloutText,
    blocks: [bulletsBlock, mediaBlock],
    footerTakeaway,
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : bulletItems.map((b) => `${b.lead}${b.detail ? ` — ${b.detail.text}` : ""}`),
      caveatsAndSources: buildCaveatsForTopics(new Set(sourceIds), digest),
      estimatedSeconds: 55,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

function buildEvidenceQuoteSlide(
  slideId: string,
  quote: PitchVerbatimQuoteSignal,
  branch: MindmapTopic,
  signal: PitchBranchSignal,
  digest: PitchSignalDigest,
  isZh: boolean,
): PitchSlideV2 {
  const isTeachingGuide = inferScenario(digest) === "teaching_explainer";
  const implicationText =
    signal.summaryTexts[0] ||
    signal.calloutText ||
    (signal.noteExcerpt ? firstSentence(signal.noteExcerpt, 140) : "") ||
    (isTeachingGuide
      ? isZh
        ? `该原始记录直接佐证「${signal.title}」中的细节与馆藏脉络，可供深入对照阅读。`
        : `Directly documents the details and provenance behind "${signal.title}" for closer study.`
      : isZh
        ? `该引证直接支撑「${signal.title}」的核心判断，建议在决策讨论中保留原始出处口径。`
        : `Directly grounds the "${signal.title}" takeaway — retain source scope during decision review.`);

  const quoteBlock: QuoteSlideBlock = {
    kind: "quote",
    id: `${slideId}-quote`,
    verbatim: quote.verbatim,
    attribution: quote.attribution,
    citationId: quote.citationId,
    locator: quote.locator,
    implication: makeSourceGrounded(
      implicationText,
      [{ topicId: quote.topicId, field: "citation", citationId: quote.citationId, locator: quote.locator }],
      signal.summaryTexts[0] || signal.calloutText ? "source" : "synthesis",
    ),
  };

  const implicationCallout: CalloutSlideBlock = {
    kind: "callout",
    id: `${slideId}-implication`,
    tone: "thesis",
    label: isZh ? "核心启示" : "So What / Implication",
    content: makeSourceGrounded(
      implicationText,
      [{ topicId: quote.topicId, field: "citation", citationId: quote.citationId, locator: quote.locator }],
      signal.summaryTexts[0] || signal.calloutText ? "source" : "synthesis",
    ),
  };

  const notes: string[] = [];
  collectSubtreeNotes(branch, notes);
  const sourceIds = collectSubtreeTopicIds(branch);

  return {
    slideId,
    archetype: "evidence-quote",
    variant: "evidence-plus-implication",
    scqaStage: "evidence",
    eyebrow: isZh ? "原始引证" : "PRIMARY EVIDENCE",
    headline: isZh
      ? `${signal.title}：来自 ${quote.attribution} 的关键证据`
      : `${signal.title}: Grounded evidence from ${quote.attribution}`,
    headlineEpistemic: "source",
    subheadline: quote.locator ? `${quote.attribution} · ${quote.locator}` : quote.attribution,
    blocks: [quoteBlock, implicationCallout],
    speakerNotes: {
      talkingPoints:
        notes.length > 0
          ? notes
          : [`"${quote.verbatim}" — ${quote.attribution}${quote.locator ? ` (${quote.locator})` : ""}`, implicationText],
      caveatsAndSources: [
        `${quote.attribution}${quote.locator ? ` (${quote.locator})` : ""}${quote.url ? ` — ${quote.url}` : ""}`,
        ...buildCaveatsForTopics(new Set(sourceIds), digest),
      ].slice(0, 6),
      estimatedSeconds: 45,
    },
    sourceTopicIds: sourceIds.slice(0, 40),
    sourceHashes: pickHashes(sourceIds, digest.topicHashes),
  };
}

export interface DeckRhythmScore {
  score: number;
  consecutiveDuplicates: number;
  breatherCount: number;
  notes: string[];
}

const VISUAL_BREATHER_ARCHETYPES = new Set([
  "section-divider",
  "executive-thesis",
  "evidence-quote",
]);

/**
 * Scores a presentation deck's visual rhythm on a 0..100 scale:
 *  - Penalizes consecutive identical `(archetype, variant)` pairs (-18 each; -8 for same archetype with different variant),
 *  - Rewards visual breathers (`section-divider`, `executive-thesis`, `evidence-quote`) on decks >= 6 slides,
 *  - Rewards archetype diversity across content slides.
 */
export function scoreDeckRhythm(slides: PitchSlideV2[]): DeckRhythmScore {
  if (slides.length <= 1) {
    return { score: 100, consecutiveDuplicates: 0, breatherCount: 0, notes: [] };
  }

  let score = 100;
  let consecutiveDuplicates = 0;
  let breatherCount = 0;
  let denseRun = 0;
  let maxDenseRun = 0;
  const notes: string[] = [];
  const distinctArchetypes = new Set<string>();

  for (let i = 0; i < slides.length; i++) {
    const cur = slides[i];
    distinctArchetypes.add(cur.archetype);

    if (VISUAL_BREATHER_ARCHETYPES.has(cur.archetype)) {
      breatherCount += 1;
      denseRun = 0;
    } else if (cur.archetype !== "hero-cover") {
      denseRun += 1;
      if (denseRun > maxDenseRun) maxDenseRun = denseRun;
    }

    if (i > 0) {
      const prev = slides[i - 1];
      if (prev.archetype === cur.archetype) {
        if ((prev.variant ?? "") === (cur.variant ?? "")) {
          consecutiveDuplicates += 1;
          score -= 18;
          notes.push(
            `Slides ${i} & ${i + 1} share identical (${cur.archetype}, ${cur.variant ?? "default"})`,
          );
        } else {
          score -= 6;
        }
      }
    }
  }

  if (slides.length >= 8 && breatherCount === 0) {
    score -= 15;
    notes.push("Deck >= 8 slides has no visual breather (section-divider / executive-thesis / evidence-quote)");
  }
  if (maxDenseRun >= 5) {
    score -= 10;
    notes.push(`Long run of ${maxDenseRun} dense content slides without a visual breather`);
  }
  if (slides.length >= 5 && distinctArchetypes.size <= 2) {
    score -= 12;
    notes.push("Low layout diversity across deck");
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    consecutiveDuplicates,
    breatherCount,
    notes,
  };
}

/**
 * Deterministically optimizes visual rhythm without mutating caller slides:
 *  - Alternates variants or converts compatible consecutive duplicates (`bento-grid` <-> `structured-list`,
 *    `media-right` <-> `media-left`, `diagram-right-60` <-> `diagram-left-60`, etc.),
 *  - Inserts a `section-divider` visual breather for decks >= 8 slides if no breather exists or dense run >= 5.
 *    Callers preserving an approved outline can disable insertion with `insertSectionDivider: false`.
 */
export function optimizeDeckRhythm(
  slides: PitchSlideV2[],
  locale: Locale = "en",
  options?: { insertSectionDivider?: boolean },
): PitchSlideV2[] {
  const isZh = isChineseLocale(locale);
  const out = slides.map((s) => ({ ...s, blocks: [...s.blocks] }));

  for (let i = 1; i < out.length; i++) {
    const prev = out[i - 1];
    const cur = out[i];
    if (prev.archetype !== cur.archetype || (prev.variant ?? "") !== (cur.variant ?? "")) {
      continue;
    }

    if (cur.archetype === "subtree-spotlight") {
      cur.variant = prev.variant === "diagram-right-60" ? "diagram-left-60" : "diagram-right-60";
    } else if (cur.archetype === "split-insight-visual") {
      cur.variant = prev.variant === "media-right" ? "media-left" : "media-right";
    } else if (cur.archetype === "bento-grid") {
      const variants = ["bento-2x2", "bento-3col", "bento-1+2"];
      cur.variant = variants.find((v) => v !== prev.variant) ?? "bento-3col";
    } else if (cur.archetype === "structured-list") {
      // Cards cannot retain task status or the longer titles allowed in bullets.
      const bulletsBlk = cur.blocks.find((b): b is BulletsSlideBlock => b.kind === "bullets");
      if (
        bulletsBlk &&
        bulletsBlk.items.length >= 3 &&
        bulletsBlk.items.length <= 6 &&
        bulletsBlk.items.every((item) => item.lead.length <= 160 && item.status === undefined)
      ) {
        const cardsBlk: CardsSlideBlock = {
          kind: "cards",
          id: bulletsBlk.id,
          items: bulletsBlk.items.map((item, idx) => ({
            id: `${cur.slideId.slice(0, 60)}-c-${idx + 1}`,
            title: item.lead,
            badge: item.badge ?? `0${idx + 1}`,
            body:
              item.detail ??
              makeSourceGrounded(
                item.lead,
                cur.sourceTopicIds.slice(0, 1).map((topicId) => ({ topicId, field: "title" as const })),
                cur.sourceTopicIds.length > 0 ? "source" : "synthesis",
              ),
          })),
        };
        cur.archetype = "bento-grid";
        cur.variant = bulletsBlk.items.length === 3 ? "bento-1+2" : "bento-2x2";
        cur.blocks = cur.blocks.map((block) => block === bulletsBlk ? cardsBlk : block);
      } else {
        cur.variant = prev.variant === "clean-list" ? "numbered-list" : "clean-list";
      }
    } else if (cur.archetype === "timeline-roadmap") {
      cur.variant = prev.variant === "horizontal-stepper" ? "milestone-track" : "horizontal-stepper";
    } else if (cur.archetype === "comparison-matrix") {
      cur.variant = prev.variant === "structured-table" ? "versus-2col" : "structured-table";
    } else if (cur.archetype === "risk-action-plan") {
      cur.variant = prev.variant === "owner-table" ? "decision-risks-split" : "owner-table";
    } else if (cur.archetype === "kpi-scorecard") {
      cur.variant = prev.variant === "3-up-hero" ? "4-up-strip" : "3-up-hero";
    } else if (cur.archetype === "quadrant-2x2") {
      cur.variant = prev.variant === "labeled-quadrants" ? "axis-scatter" : "labeled-quadrants";
    } else if (cur.archetype === "evidence-quote") {
      cur.variant = prev.variant === "evidence-plus-implication" ? "pull-quote" : "evidence-plus-implication";
    }
  }

  // Insert a visual breather section-divider for decks >= 8 slides if missing or long dense run
  if (options?.insertSectionDivider !== false && out.length >= 8 && out.length < PITCH_DECK_MAX_SLIDES && !out.some((s) => s.archetype === "section-divider")) {
    const mid = Math.floor(out.length / 2);
    const anchor = out[mid] ?? out[0];
    out.splice(mid, 0, {
      slideId: "slide-divider-mid",
      archetype: "section-divider",
      variant: "big-number",
      scqaStage: "complication",
      eyebrow: "02",
      headline: isZh ? "深入拆解与落地路径" : "Deep Dive & Execution Path",
      headlineEpistemic: "synthesis",
      subheadline: isZh
        ? "从结构脉络转向具体推进、权衡与行动项"
        : "Moving from strategic structure to execution, trade-offs, and next steps",
      blocks: [],
      speakerNotes: {
        talkingPoints: [
          isZh ? "承上启下，进入后半段深度分析与行动拆解。" : "Transition into deep dive and execution planning.",
        ],
        caveatsAndSources: [],
        estimatedSeconds: 15,
      },
      sourceTopicIds: anchor.sourceTopicIds.slice(0, 1),
      sourceHashes: pickHashes(anchor.sourceTopicIds.slice(0, 1), anchor.sourceHashes),
    });
  }

  return out;
}

function compileAuthoredPitchPlan(
  doc: MindmapDocument,
  sheet: MindmapSheet,
  locale: Locale,
  themeId: PresentationThemeId,
): PitchDeckV2 {
  const topicMap = collectAllTopics(sheet);
  const entries = sheet.pitchPlan!.slides.flatMap((config) => {
    const topic = !config.hidden ? topicMap.get(config.topicId) : undefined;
    return topic ? [{ config, topic }] : [];
  });
  const projectTopic = (topic: MindmapTopic, depth: number): MindmapTopic => ({
    ...topic,
    children: depth > 0 ? topic.children.map((child) => projectTopic(child, depth - 1)) : [],
  });
  const selectedRoots = new Map<string, MindmapTopic>();
  for (const { config, topic } of entries) {
    const projected = projectTopic(topic, config.includeDeepChildren ? Infinity : 2);
    projected.title = createRichText(config.customTitle?.trim() || richTextToPlainText(topic.title));
    if (config.customNote !== undefined) projected.note = { format: "markdown", text: config.customNote };
    for (const root of topic.id === sheet.rootTopic.id ? projected.children : [projected]) {
      if (!selectedRoots.has(root.id) || config.includeDeepChildren) selectedRoots.set(root.id, root);
    }
  }
  const nestedIds = new Set<string>();
  for (const root of selectedRoots.values()) {
    for (const child of root.children) collectSubtreeTopicIds(child).forEach((id) => nestedIds.add(id));
  }
  const safeRoot: MindmapTopic = {
    ...sheet.rootTopic,
    children: [...selectedRoots.values()].filter((topic) => !nestedIds.has(topic.id)),
  };
  if (entries.length === 0) {
    // An explicit plan with no visible/resolvable entries must not fall back to
    // the original map or leak its notes, callouts, images, tasks or citations.
    safeRoot.subtitle = undefined;
    safeRoot.note = undefined;
    safeRoot.callout = undefined;
    safeRoot.image = undefined;
    safeRoot.equation = undefined;
    safeRoot.task = undefined;
    safeRoot.properties = undefined;
    safeRoot.provenance = undefined;
  }
  const safeSheet: MindmapSheet = {
    ...sheet,
    rootTopic: safeRoot,
    intent: entries.length ? sheet.intent : undefined,
    floatingTopics: [],
    summaries: [],
    boundaries: [],
    relationships: [],
  };
  const digest = extractPitchSignals({ ...doc, sheets: [safeSheet], activeSheetId: safeSheet.id }, safeSheet.id);
  // Overrides are presentation copy, not edits to the underlying source. Keep
  // source freshness anchored to the real document, including repeated entries.
  digest.topicHashes = computePitchTopicHashes(sheet);
  const isZh = inferContentIsZh(digest, locale);
  const slides: PitchSlideV2[] = [buildHeroCoverSlide(safeSheet, digest, isZh, new Set())];
  if (entries.length === 0) {
    slides[0] = {
      slideId: "slide-plan-empty",
      archetype: "hero-cover",
      headline: isZh ? "暂无可展示的章节" : "No visible sections",
      headlineEpistemic: "synthesis",
      subheadline: isZh ? "请在演示计划中显示有效章节。" : "Show a valid section in the presentation plan to continue.",
      blocks: [],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };
  }

  let slideLimitReached = false;
  for (const [entryIndex, { config, topic }] of entries.entries()) {
    const title = config.customTitle?.trim() || richTextToPlainText(topic.title);
    const note = config.customNote ?? topic.note?.text;
    const items: MindmapTopic[] = [];
    const collect = (children: MindmapTopic[], depth: number) => {
      for (const child of children) {
        items.push({ ...child, children: [] });
        if (depth > 0) collect(child.children, depth - 1);
      }
    };
    collect(topic.children, config.includeDeepChildren ? Infinity : 1);
    if (items.length === 0) items.push({ ...topic, title: createRichText(title), note: undefined, children: [] });
    const pages = Math.ceil(items.length / 5);
    for (let page = 0; page < pages; page++) {
      if (slides.length >= PITCH_DECK_MAX_SLIDES) { slideLimitReached = true; break; }
      const pageTitle = pages > 1 ? `${title} (${page + 1}/${pages})` : title;
      const parent = { ...topic, title: createRichText(title), note: undefined, children: [] };
      const slide = buildStructuredListSlide(
        `slide-plan-${entryIndex + 1}-p${page + 1}`,
        pageTitle,
        items.slice(page * 5, (page + 1) * 5).map((item) => ({ topic: item })),
        digest, isZh, undefined, parent,
      );
      if (note?.trim()) {
        slide.speakerNotes.talkingPoints.unshift(cleanText(note));
        if (note.length > 400) slide.speakerNotes.overflowText = cleanText(note);
      }
      if (page === 0 && topic.image && doc.assets[topic.image.resourceId]) {
        slide.archetype = "split-insight-visual";
        slide.variant = "media-right";
        slide.blocks.push({
          kind: "visual-media", id: `${slide.slideId}-image`, mediaKind: "image",
          resourceId: topic.image.resourceId,
          caption: makeSourceGrounded(title, [{ topicId: topic.id, field: "title" }]),
        });
      }
      slides.push(slide);
    }
    if (slideLimitReached) break;
  }
  return finishCompiledDeck(safeSheet, digest, slides, themeId, isZh, locale, true, slideLimitReached);
}

/**
 * Offline Smart Compiler v2. Runs 100% deterministically in `@loomind/core`
 * without any network, LLM, or DOM dependencies. Uses Stage 0 signals to map
 * mindmap structures, properties, tasks, relationships, summaries, and subtrees
 * into a structured, non-empty, visually rhythmic PitchDeckV2.
 */
export function compileSmartPitchDeck(
  doc: MindmapDocument,
  opts?: CompileSmartPitchOptions,
): PitchDeckV2 {
  const sheet =
    doc.sheets.find((s) => s.id === (opts?.sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const locale: Locale = opts?.locale ?? getLocale();
  const themeId: PresentationThemeId =
    opts?.themeId ?? (opts?.appearance === "dark" ? "obsidian-atelier" : "editorial-porcelain");

  if (sheet.pitchPlan?.slides.length) {
    return compileAuthoredPitchPlan(doc, sheet, locale, themeId);
  }

  const digest = extractPitchSignals(doc, sheet.id);
  const isZh = inferContentIsZh(digest, locale);
  const effectiveLocale: Locale = isZh ? (locale === "zh-TW" ? "zh-TW" : "zh") : locale;
  const isTeachingGuide = inferScenario(digest) === "teaching_explainer";
  const meaningfulIntentGoal = getMeaningfulIntentGoal(digest.intent?.goal);
  const slides: PitchSlideV2[] = [];
  const validAssetIds = new Set(Object.keys(doc.assets));
  const usedImageResourceIds = new Set<string>();

  // 1. Hero Cover
  slides.push(buildHeroCoverSlide(sheet, digest, isZh, usedImageResourceIds));

  // 2. Executive Thesis (when the map has >= 2 branches or summaries/meaningful intent)
  if (digest.branches.length >= 2 || digest.summaries.length > 0 || meaningfulIntentGoal) {
    slides.push(buildExecutiveThesisSlide(sheet, digest, isZh));
  }

  // 3. Sheet-level comparison matrix if root children share comparable properties or sheet is matrix/treeTable
  const rootComparable = findComparableGroupForTopic(sheet.rootTopic.id, digest.comparableProperties);
  if (
    rootComparable &&
    (sheet.structure === "matrix" || sheet.structure === "treeTable" || rootComparable.keys.length >= 2)
  ) {
    slides.push(
      buildComparisonSlide(
        "slide-root-comparison",
        digest.rootTitle,
        rootComparable,
        digest,
        isZh,
      ),
    );
  }

  // 4. Process main branches — merge thin stub branches instead of creating blank slides!
  const thinStubs: MindmapTopic[] = [];
  let spotlightCount = 0;
  let splitVisualCount = 0;
  let slideLimitReached = false;

  for (let i = 0; i < sheet.rootTopic.children.length; i++) {
    if (slides.length >= PITCH_DECK_MAX_SLIDES) {
      slideLimitReached = true;
      break;
    }
    const branch = sheet.rootTopic.children[i];
    const signal = digest.branches[i];
    if (!signal) continue;

    // Collect empty/thin stub branches (no children, no notes, no properties, no tasks, no image/equation/citation)
    const branchImages = digest.images.filter((img) => img.branchId === branch.id);
    const branchEquations = digest.equations.filter((eq) => eq.branchId === branch.id);
    const branchQuotes = digest.verbatimQuotes.filter((q) => q.branchId === branch.id);

    const isThinStub =
      branch.children.length === 0 &&
      !signal.hasNote &&
      signal.propertyKeys.length === 0 &&
      signal.taskCount === 0 &&
      !signal.hasCallout &&
      branchImages.length === 0 &&
      branchEquations.length === 0 &&
      branchQuotes.length === 0;
    if (isThinStub) {
      thinStubs.push(branch);
      continue;
    }

    const slideId = `slide-b-${i + 1}`;
    const branchComparable = findComparableGroupForTopic(branch.id, digest.comparableProperties);
    const branchQuadrant = digest.quadrantCandidates.find((q) => q.parentId === branch.id);
    const branchChart = digest.chartCandidates.find(
      (c) => c.parentId === branch.id || c.branchId === branch.id,
    );
    const branchKpis = digest.kpiCandidates.filter((k) => k.branchId === branch.id);
    const isKpiNamed = /kpi|metric|scorecard|performance|result|指标|核心数据|成效|表现/i.test(
      signal.title,
    );
    const isQuoteFocused =
      branchQuotes.length > 0 &&
      (branch.children.length <= 2 ||
        /quote|interview|customer|voice|evidence|research|引证|访谈|原声|证据|调研/i.test(
          signal.title,
        ));

    const isCatalogVisualBranch =
      Boolean(branchComparable && isCatalogMetadataGroup(branch, branchComparable)) &&
      branch.structure !== "matrix" &&
      branch.structure !== "treeTable";
    const distinctChildImages = branch.children.filter(
      (c) => Boolean(c.image?.resourceId && validAssetIds.has(c.image.resourceId)),
    );
    const chosenBranchImage = pickDistinctImage(branchImages, usedImageResourceIds);
    const hasFreshBranchImage = Boolean(
      chosenBranchImage && !usedImageResourceIds.has(chosenBranchImage.resourceId),
    );

    if (branchQuadrant) {
      // Strictly gated 2×2 quadrant (ONLY triggers on explicit 2 numeric axes or matrix + explicit xAxis/yAxis)
      slides.push(buildQuadrantSlide(slideId, branchQuadrant, branch, digest, isZh));
    } else if (branchChart && (!branchComparable || branchComparable.keys.length <= 2) && !isKpiNamed) {
      const variant = splitVisualCount % 2 === 0 ? "media-right" : "media-left";
      splitVisualCount += 1;
      slides.push(
        buildSplitInsightVisualSlide(
          slideId,
          branch,
          signal,
          { kind: "chart", chart: branchChart },
          digest,
          isZh,
          variant,
        ),
      );
    } else if (isTimelineBranch(branch, signal, sheet.structure)) {
      const pages = Math.max(1, Math.ceil(branch.children.length / 5));
      for (let page = 0; page < pages; page++) {
        if (slides.length >= PITCH_DECK_MAX_SLIDES) { slideLimitReached = true; break; }
        const pageBranch = { ...branch, children: branch.children.slice(page * 5, (page + 1) * 5) };
        const slide = buildTimelineSlide(page === 0 ? slideId : `${slideId}-p${page + 1}`, pageBranch, signal, digest, isZh, page * 5);
        if (pages > 1) slide.headline = `${signal.title} (${page + 1}/${pages})`;
        slides.push(slide);
      }
    } else if (isRiskOrActionBranch(branch, signal)) {
      const pages = Math.max(1, Math.ceil(branch.children.length / 6));
      for (let page = 0; page < pages; page++) {
        if (slides.length >= PITCH_DECK_MAX_SLIDES) { slideLimitReached = true; break; }
        const pageBranch = { ...branch, children: branch.children.slice(page * 6, (page + 1) * 6) };
        const slide = buildRiskActionSlide(page === 0 ? slideId : `${slideId}-p${page + 1}`, pageBranch, signal, digest, isZh);
        if (pages > 1) slide.headline = `${signal.title} (${page + 1}/${pages})`;
        slides.push(slide);
      }
    } else if (
      branchKpis.length >= 2 &&
      (isKpiNamed || (!isTeachingGuide && !branchComparable && !branchChart))
    ) {
      slides.push(buildKpiScorecardSlide(slideId, signal.title, branchKpis, branch, digest, isZh));
    } else if (branchChart && (!branchComparable || branchComparable.keys.length <= 2)) {
      const variant = splitVisualCount % 2 === 0 ? "media-right" : "media-left";
      splitVisualCount += 1;
      slides.push(
        buildSplitInsightVisualSlide(
          slideId,
          branch,
          signal,
          { kind: "chart", chart: branchChart },
          digest,
          isZh,
          variant,
        ),
      );
    } else if (distinctChildImages.length >= 2 && branch.children.length >= 2 && branch.children.length <= 6) {
      // Visual card gallery when children carry their own images
      for (const c of distinctChildImages) {
        if (c.image?.resourceId) usedImageResourceIds.add(c.image.resourceId);
      }
      const variant =
        branch.children.length === 3
          ? "bento-1+2"
          : branch.children.length === 4
            ? "bento-2x2"
            : "bento-3col";
      slides.push(buildBentoGridSlide(slideId, branch, signal, digest, isZh, variant, validAssetIds));
    } else if (isCatalogVisualBranch && chosenBranchImage && (hasFreshBranchImage || branch.children.length <= 3)) {
      // Curatorial / catalog branch with an artwork image -> visual split showcase instead of dry table
      usedImageResourceIds.add(chosenBranchImage.resourceId);
      const variant = splitVisualCount % 2 === 0 ? "media-right" : "media-left";
      splitVisualCount += 1;
      slides.push(
        buildSplitInsightVisualSlide(
          slideId,
          branch,
          signal,
          { kind: "image", image: chosenBranchImage },
          digest,
          isZh,
          variant,
        ),
      );
    } else if (isCatalogVisualBranch && branch.children.length >= 3 && branch.children.length <= 6) {
      // Rich curatorial catalog (e.g. 4 paintings with Year/Museum badges + evocative subtitles + callouts) -> Bento Cards!
      const variant =
        branch.children.length === 3
          ? "bento-1+2"
          : branch.children.length === 4
            ? "bento-2x2"
            : "bento-3col";
      slides.push(buildBentoGridSlide(slideId, branch, signal, digest, isZh, variant, validAssetIds));
    } else if (
      branchComparable ||
      branch.structure === "matrix" ||
      branch.structure === "treeTable"
    ) {
      if (branchComparable) {
        slides.push(buildComparisonSlide(slideId, signal.title, branchComparable, digest, isZh, branch));
      } else {
        // Synthesize structured comparison table from children + subchildren
        const synthGroup: PitchComparablePropertyGroup = {
          parentId: branch.id,
          parentTitle: signal.title,
          keys: [isZh ? "核心特征" : "Key Focus", isZh ? "补充细节" : "Details"],
          keyKinds: {},
          rows: branch.children.map((c) => ({
            topicId: c.id,
            title: richTextToPlainText(c.title).trim(),
            values: {
              [isZh ? "核心特征" : "Key Focus"]:
                c.children[0] ? richTextToPlainText(c.children[0].title).trim() : c.subtitle ?? "—",
              [isZh ? "补充细节" : "Details"]:
                c.children.slice(1, 3).map((g) => richTextToPlainText(g.title).trim()).join(" · ") ||
                (c.note?.text ? firstSentence(c.note.text, 70) : "—"),
            },
          })),
        };
        if (synthGroup.rows.length >= 2) {
          slides.push(buildComparisonSlide(slideId, signal.title, synthGroup, digest, isZh, branch));
        } else {
          slides.push(buildStructuredListSlide(slideId, signal.title, [{ topic: branch }], digest, isZh));
        }
      }
    } else if (isQuoteFocused) {
      slides.push(buildEvidenceQuoteSlide(slideId, branchQuotes[0], branch, signal, digest, isZh));
    } else if (
      (signal.maxDepth >= 3 && signal.subtreeSize >= 5) ||
      branch.structure === "fishbone" ||
      branch.structure === "org" ||
      branch.structure === "logic"
    ) {
      const variant = spotlightCount % 2 === 0 ? "diagram-right-60" : "diagram-left-60";
      spotlightCount += 1;
      slides.push(buildSubtreeSpotlightSlide(slideId, branch, signal, digest, isZh, variant));
    } else if (branchEquations.length > 0) {
      const variant = splitVisualCount % 2 === 0 ? "media-right" : "media-left";
      splitVisualCount += 1;
      slides.push(
        buildSplitInsightVisualSlide(
          slideId,
          branch,
          signal,
          { kind: "equation", equation: branchEquations[0] },
          digest,
          isZh,
          variant,
        ),
      );
    } else if (chosenBranchImage && (hasFreshBranchImage || branch.children.length < 3)) {
      usedImageResourceIds.add(chosenBranchImage.resourceId);
      const variant = splitVisualCount % 2 === 0 ? "media-right" : "media-left";
      splitVisualCount += 1;
      slides.push(
        buildSplitInsightVisualSlide(
          slideId,
          branch,
          signal,
          { kind: "image", image: chosenBranchImage },
          digest,
          isZh,
          variant,
        ),
      );
    } else if (branch.children.length >= 3 && branch.children.length <= 6) {
      const variant =
        branch.children.length === 3
          ? "bento-1+2"
          : branch.children.length === 4
            ? "bento-2x2"
            : "bento-3col";
      slides.push(buildBentoGridSlide(slideId, branch, signal, digest, isZh, variant, validAssetIds));
    } else if (signal.subtreeSize >= 5) {
      const variant = spotlightCount % 2 === 0 ? "diagram-right-60" : "diagram-left-60";
      spotlightCount += 1;
      slides.push(buildSubtreeSpotlightSlide(slideId, branch, signal, digest, isZh, variant));
    } else {
      const listTargets =
        branch.children.length > 0
          ? branch.children.map((c) => ({ topic: c }))
          : [{ topic: branch, subtitle: signal.noteExcerpt ? firstSentence(signal.noteExcerpt, 110) : undefined }];
      slides.push(
        buildStructuredListSlide(
          slideId,
          signal.summaryTexts[0]
            ? firstSentence(signal.summaryTexts[0], isZh ? 34 : 76)
            : signal.title,
          listTargets,
          digest,
          isZh,
          signal.title,
          branch.children.length > 0 ? branch : undefined,
        ),
      );
    }
  }

  // Merge all thin stub branches into a single consolidated overview slide instead of blank slides
  if (thinStubs.length > 0) {
    if (thinStubs.length >= 3 && thinStubs.length <= 6) {
      const cards: SlideCardItem[] = thinStubs.map((stub, idx) => {
        const stubTitle = richTextToPlainText(stub.title).trim();
        return {
          id: `stub-card-${idx + 1}`,
          title: stubTitle,
          badge: isZh ? "待细化" : "Outline",
          body: makeSourceGrounded(
            stub.subtitle || (isZh ? "主干要点，可补充具体数据与案例" : "Core topic — ready for supporting evidence"),
            [{ topicId: stub.id, field: "title" }],
            stub.subtitle ? "source" : "synthesis",
          ),
        };
      });
      slides.push({
        slideId: "slide-merged-stubs",
        archetype: "bento-grid",
        variant: thinStubs.length === 3 ? "bento-1+2" : thinStubs.length === 4 ? "bento-2x2" : "bento-3col",
        scqaStage: "situation",
        eyebrow: isZh ? "核心要点汇总" : "CONSOLIDATED PILLARS",
        headline: isZh
          ? `${digest.rootTitle}：${thinStubs.length} 项待展开主题概览`
          : `${digest.rootTitle}: ${thinStubs.length} key themes at a glance`,
        headlineEpistemic: "synthesis",
        blocks: [{ kind: "cards", id: "merged-stubs-cards", items: cards }],
        speakerNotes: {
          talkingPoints: thinStubs.map((s) => richTextToPlainText(s.title).trim()),
          caveatsAndSources: [
            isZh
              ? "以上分支暂无子节点或备注，已自动合并为概览页以避免空白幻灯片。"
              : "Thin branches without subtopics or notes were consolidated into one overview slide.",
          ],
          estimatedSeconds: 40,
        },
        sourceTopicIds: thinStubs.map((s) => s.id),
        sourceHashes: pickHashes(
          thinStubs.map((s) => s.id),
          digest.topicHashes,
        ),
      });
    } else {
      for (let start = 0; start < thinStubs.length; start += 5) {
        if (slides.length >= PITCH_DECK_MAX_SLIDES) { slideLimitReached = true; break; }
        slides.push(buildStructuredListSlide(
          `slide-merged-stubs-${start / 5 + 1}`,
          isZh ? "补充要点概览" : "Additional Key Themes",
          thinStubs.slice(start, start + 5).map((topic) => ({ topic })),
          digest,
          isZh,
          isZh ? "补充维度" : "ADDITIONAL THEMES",
        ));
      }
    }
  }

  // 5. Add a consolidated closing Risk & Action slide if there are blockers/conflicts/gaps and none was emitted yet
  const hasClosingAction = slides.some((s) => s.archetype === "risk-action-plan");
  if (
    !hasClosingAction &&
    (digest.tasks.blockedItems.length > 0 ||
      digest.relationships.some((r) => r.semanticKind === "contradicts" || r.semanticKind === "blocks") ||
      digest.gaps.length > 0)
  ) {
    slides.push(buildSynthesisClosingSlide(digest, isZh));
  }

  return finishCompiledDeck(sheet, digest, slides, themeId, isZh, effectiveLocale, false, slideLimitReached);
}

function finishCompiledDeck(
  sheet: MindmapSheet,
  digest: PitchSignalDigest,
  slides: PitchSlideV2[],
  themeId: PresentationThemeId,
  isZh: boolean,
  locale: Locale,
  authored = false,
  slideLimitReached = false,
): PitchDeckV2 {
  slideLimitReached ||= slides.length > PITCH_DECK_MAX_SLIDES;
  // Keep the closing action when a large source reaches the presentation limit.
  const closing = slides.at(-1);
  const limited = slides.length > PITCH_DECK_MAX_SLIDES && closing?.scqaStage === "action"
    ? [...slides.slice(0, PITCH_DECK_MAX_SLIDES - 1), closing]
    : slides.slice(0, PITCH_DECK_MAX_SLIDES);
  const rhythmicSlides = (authored ? limited : optimizeDeckRhythm(limited, locale))
    .map((slide) => sanitizeSlideForSchema(slide, isZh));
  const now = new Date().toISOString();
  const meaningfulIntentGoal = getMeaningfulIntentGoal(digest.intent?.goal);

  const deck: PitchDeckV2 = {
    version: 2,
    deckId: `deck-${sheet.id}`.slice(0, 64),
    title: clampNonEmpty(digest.rootTitle || sheet.title, 200, isZh ? "演示文稿" : "Presentation"),
    subtitle: clampOptional(digest.rootSubtitle ?? meaningfulIntentGoal, 300),
    governingThought: clampOptional(selectGlobalThesis(sheet, digest, isZh).text, 400),
    mode: "offline_smart",
    intent: {
      scenario: inferScenario(digest),
      audience: clampOptional(digest.intent?.audience, 160),
      goal: clampOptional(meaningfulIntentGoal, 400),
      density: "balanced",
      groundingMode: digest.citations.length > 0 ? "with_sources" : "map_only",
      targetSlideCount: Math.max(3, Math.min(PITCH_DECK_MAX_SLIDES, rhythmicSlides.length)),
      language: isZh ? "zh" : "en",
    },
    theme: {
      themeId,
      showEpistemicBadges: false,
    },
    slides: rhythmicSlides,
    generatedAt: now,
  };

  // Offline builders intentionally select representative rows, metrics, images,
  // quotes and excerpts. Say so on the delivered cover, not only in editor chrome.
  const originalFooter = deck.slides[0]?.footerTakeaway;
  setCompiledCoverageNotice(deck, isZh, slideLimitReached, false, originalFooter);
  return enforceDeckByteBudget(deck, isZh, slideLimitReached, originalFooter);
}

function sanitizeSlideForSchema(slide: PitchSlideV2, isZh: boolean): PitchSlideV2 {
  const defaultTitle = isZh ? "未命名要点" : "Untitled item";
  const sanitizeBlock = (block: SlideBlock): SlideBlock => {
    switch (block.kind) {
      case "cards":
        return {
          ...block,
          id: block.id.slice(0, 64),
          items: block.items.slice(0, 8).map((item, idx) => ({
            ...item,
            id: (item.id || `card-${idx + 1}`).slice(0, 64),
            title: clampNonEmpty(item.title, 160, defaultTitle),
            icon: clampOptional(item.icon, 40),
            badge: clampOptional(item.badge, 48),
            imageResourceId: clampOptional(item.imageResourceId, 128),
            imageUrl: clampOptional(item.imageUrl, 2048),
            imageAlt: clampOptional(item.imageAlt, 160),
            imageSourceUrl: clampOptional(item.imageSourceUrl, 2048),
            metric: item.metric
              ? {
                  value: clampNonEmpty(item.metric.value, 48, "—"),
                  unit: clampOptional(item.metric.unit, 32),
                  delta: clampOptional(item.metric.delta, 48),
                  sample: clampOptional(item.metric.sample, 120),
                }
              : undefined,
            body: makeSourceGrounded(item.body.text, item.body.sourceRefs, item.body.epistemic, item.body.placeholderPrompt),
          })),
        };
      case "table": {
        const columns = block.columns
          .slice(0, 8)
          .map((c, idx) => clampNonEmpty(c, 80, isZh ? `列 ${idx + 1}` : `Col ${idx + 1}`));
        while (columns.length < 2) columns.push(isZh ? `列 ${columns.length + 1}` : `Col ${columns.length + 1}`);
        return {
          ...block,
          id: block.id.slice(0, 64),
          columns,
          rows: block.rows.slice(0, 12).map((row) => ({
            ...row,
            cells: row.cells
              .slice(0, columns.length)
              .map((cell) => makeSourceGrounded(cell.text, cell.sourceRefs, cell.epistemic, cell.placeholderPrompt)),
          })),
        };
      }
      case "timeline":
        return {
          ...block,
          id: block.id.slice(0, 64),
          items: block.items.slice(0, 8).map((item, idx) => ({
            ...item,
            step: clampNonEmpty(item.step, 32, `0${idx + 1}`),
            timeframe: clampOptional(item.timeframe, 48),
            title: clampNonEmpty(item.title, 140, defaultTitle),
            detail: makeSourceGrounded(item.detail.text, item.detail.sourceRefs, item.detail.epistemic, item.detail.placeholderPrompt),
            owner: clampOptional(item.owner, 80),
          })),
        };
      case "callout":
        return {
          ...block,
          id: block.id.slice(0, 64),
          label: clampNonEmpty(block.label, 80, isZh ? "核心要点" : "Key Note"),
          content: makeSourceGrounded(block.content.text, block.content.sourceRefs, block.content.epistemic, block.content.placeholderPrompt),
        };
      case "bullets":
        return {
          ...block,
          id: block.id.slice(0, 64),
          items: block.items.slice(0, 10).map((item) => ({
            ...item,
            lead: clampNonEmpty(item.lead, 180, defaultTitle),
            detail: item.detail
              ? makeSourceGrounded(item.detail.text, item.detail.sourceRefs, item.detail.epistemic, item.detail.placeholderPrompt)
              : undefined,
            badge: clampOptional(item.badge, 48),
          })),
        };
      case "subtree-diagram":
        return {
          ...block,
          id: block.id.slice(0, 64),
          rootTopicId: block.rootTopicId.slice(0, 80),
          highlightTopicIds: block.highlightTopicIds?.map((id) => id.slice(0, 80)).filter(Boolean).slice(0, 24),
          caption: block.caption
            ? makeSourceGrounded(block.caption.text, block.caption.sourceRefs, block.caption.epistemic, block.caption.placeholderPrompt)
            : undefined,
        };
      case "quote":
        return {
          ...block,
          id: block.id.slice(0, 64),
          verbatim: clampNonEmpty(block.verbatim, 600, defaultTitle),
          attribution: clampNonEmpty(block.attribution, 160, isZh ? "来源" : "Source"),
          citationId: clampOptional(block.citationId, 80),
          locator: clampOptional(block.locator, 120),
          implication: block.implication
            ? makeSourceGrounded(block.implication.text, block.implication.sourceRefs, block.implication.epistemic, block.implication.placeholderPrompt)
            : undefined,
        };
      case "visual-media":
        return {
          ...block,
          id: block.id.slice(0, 64),
          resourceId: clampOptional(block.resourceId, 128),
          imageUrl: clampOptional(block.imageUrl, 2048),
          imageSourceUrl: clampOptional(block.imageSourceUrl, 2048),
          sampleNote: clampOptional(block.sampleNote, 160),
          caption: block.caption
            ? makeSourceGrounded(block.caption.text, block.caption.sourceRefs, block.caption.epistemic, block.caption.placeholderPrompt)
            : undefined,
        };
      case "quadrant":
        return {
          ...block,
          id: block.id.slice(0, 64),
          xAxis: [
            clampNonEmpty(block.xAxis[0], 64, "Low X"),
            clampNonEmpty(block.xAxis[1], 64, "High X"),
          ],
          yAxis: [
            clampNonEmpty(block.yAxis[0], 64, "Low Y"),
            clampNonEmpty(block.yAxis[1], 64, "High Y"),
          ],
          quadrantLabels: block.quadrantLabels
            ? [
                clampNonEmpty(block.quadrantLabels[0], 64, "Q1"),
                clampNonEmpty(block.quadrantLabels[1], 64, "Q2"),
                clampNonEmpty(block.quadrantLabels[2], 64, "Q3"),
                clampNonEmpty(block.quadrantLabels[3], 64, "Q4"),
              ]
            : undefined,
          items: block.items.slice(0, 12).map((item, idx) => ({
            ...item,
            id: (item.id || `q-${idx + 1}`).slice(0, 64),
            label: clampNonEmpty(item.label, 120, defaultTitle),
            badge: clampOptional(item.badge, 48),
            rationale: makeSourceGrounded(
              item.rationale.text,
              item.rationale.sourceRefs,
              item.rationale.epistemic,
              item.rationale.placeholderPrompt,
            ),
          })),
        };
    }
  };

  const sourceHashes: Record<string, string> = {};
  for (const [k, v] of Object.entries(slide.sourceHashes)) {
    if (k.length > 0 && k.length <= 80 && typeof v === "string") {
      sourceHashes[k] = v.slice(0, 64);
    }
  }

  return {
    ...slide,
    slideId: slide.slideId.slice(0, 64),
    variant: clampOptional(slide.variant, 48),
    eyebrow: clampOptional(slide.eyebrow, 80),
    headline: clampNonEmpty(slide.headline, 200, defaultTitle),
    subheadline: clampOptional(slide.subheadline, 280),
    blocks: slide.blocks.slice(0, 4).map(sanitizeBlock),
    footerTakeaway: slide.footerTakeaway
      ? makeSourceGrounded(
          slide.footerTakeaway.text,
          slide.footerTakeaway.sourceRefs,
          slide.footerTakeaway.epistemic,
          slide.footerTakeaway.placeholderPrompt,
        )
      : undefined,
    speakerNotes: {
      ...slide.speakerNotes,
      openingHook: clampOptional(slide.speakerNotes.openingHook, 400),
      talkingPoints: slide.speakerNotes.talkingPoints
        .map((tp) => scrubInlinePayload(tp).trim().slice(0, 400))
        .filter(Boolean)
        .slice(0, 10),
      overflowText: clampOptional(slide.speakerNotes.overflowText, 2400),
      transitionToNext: clampOptional(slide.speakerNotes.transitionToNext, 280),
      caveatsAndSources: slide.speakerNotes.caveatsAndSources
        .map((c) => scrubInlinePayload(c).trim().slice(0, 280))
        .filter(Boolean)
        .slice(0, 10),
    },
    sourceTopicIds: slide.sourceTopicIds.map((id) => id.slice(0, 80)).filter(Boolean).slice(0, 40),
    sourceHashes,
  };
}

function setCompiledCoverageNotice(
  deck: PitchDeckV2,
  isZh: boolean,
  slideLimitReached: boolean,
  byteLimitReached: boolean,
  originalFooter?: GroundedText,
): void {
  const cover = deck.slides[0];
  if (!cover || cover.slideId === "slide-plan-empty") return;
  const limit = slideLimitReached && byteLimitReached ? "30-slide / 128 KiB"
    : slideLimitReached ? "30-slide" : "128 KiB";
  const notice = slideLimitReached || byteLimitReached
    ? isZh
      ? `已按${slideLimitReached ? " 30 页" : ""}${slideLimitReached && byteLimitReached ? " /" : ""}${byteLimitReached ? " 128 KiB" : ""}上限精简；部分内容未纳入，请查看原导图。`
      : `${limit} limit reached; some content is omitted. See the mind map for full content.`
    : isZh ? "精选摘要；完整内容请查看原导图。" : "Selected summary; see the mind map for full content.";
  cover.footerTakeaway = makeSourceGrounded(
    [originalFooter?.text, notice].filter(Boolean).join("\n"),
    originalFooter?.sourceRefs ?? [],
    originalFooter?.epistemic ?? "synthesis",
  );
}

function enforceDeckByteBudget(
  deck: PitchDeckV2,
  isZh: boolean,
  slideLimitReached: boolean,
  originalFooter?: GroundedText,
): PitchDeckV2 {
  if (getPitchDeckJsonByteLength(deck) <= PITCH_DECK_MAX_JSON_BYTES) return deck;

  const trimmed: PitchDeckV2 = structuredClone(deck);
  setCompiledCoverageNotice(trimmed, isZh, slideLimitReached, true, originalFooter);

  // Pass 1: Trim verbose speaker notes & caveats
  for (const slide of trimmed.slides) {
    slide.speakerNotes.talkingPoints = slide.speakerNotes.talkingPoints
      .slice(0, 3)
      .map((tp) => tp.slice(0, 140));
    slide.speakerNotes.caveatsAndSources = slide.speakerNotes.caveatsAndSources
      .slice(0, 2)
      .map((c) => c.slice(0, 120));
    delete slide.speakerNotes.overflowText;
  }
  if (getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES) return trimmed;

  // Pass 2: Trim sourceTopicIds/sourceHashes metadata per slide & shorten block copy
  for (const slide of trimmed.slides) {
    const keepIds = slide.sourceTopicIds.slice(0, 8);
    slide.sourceTopicIds = keepIds;
    const prunedHashes: Record<string, string> = {};
    for (const id of keepIds) {
      if (slide.sourceHashes[id]) prunedHashes[id] = slide.sourceHashes[id];
    }
    slide.sourceHashes = prunedHashes;
    delete slide.speakerNotes.openingHook;
    delete slide.speakerNotes.transitionToNext;
    slide.speakerNotes.talkingPoints = slide.speakerNotes.talkingPoints
      .slice(0, 2)
      .map((tp) => tp.slice(0, 90));
    slide.speakerNotes.caveatsAndSources = [];
    for (const block of slide.blocks) {
      if (block.kind === "cards") {
        for (const item of block.items) {
          item.title = item.title.slice(0, 72);
          item.body.text = item.body.text.slice(0, 120);
          item.body.sourceRefs = item.body.sourceRefs.slice(0, 2);
        }
      } else if (block.kind === "bullets") {
        for (const item of block.items) {
          item.lead = item.lead.slice(0, 80);
          if (item.detail) {
            item.detail.text = item.detail.text.slice(0, 110);
            item.detail.sourceRefs = item.detail.sourceRefs.slice(0, 2);
          }
        }
      } else if (block.kind === "table") {
        block.rows = block.rows.slice(0, 5);
        for (const row of block.rows) {
          for (const cell of row.cells) {
            cell.text = cell.text.slice(0, 90);
            cell.sourceRefs = cell.sourceRefs.slice(0, 1);
          }
        }
      } else if (block.kind === "timeline") {
        for (const item of block.items) {
          item.title = item.title.slice(0, 64);
          item.detail.text = item.detail.text.slice(0, 100);
          item.detail.sourceRefs = item.detail.sourceRefs.slice(0, 1);
        }
      } else if (block.kind === "callout") {
        block.content.text = block.content.text.slice(0, 180);
        block.content.sourceRefs = block.content.sourceRefs.slice(0, 3);
      } else if (block.kind === "quadrant") {
        block.items = block.items.slice(0, 8);
        for (const item of block.items) {
          item.label = item.label.slice(0, 64);
          item.rationale.text = item.rationale.text.slice(0, 90);
          item.rationale.sourceRefs = item.rationale.sourceRefs.slice(0, 1);
        }
      }
    }
  }
  if (getPitchDeckJsonByteLength(trimmed) <= PITCH_DECK_MAX_JSON_BYTES) return trimmed;

  // Pass 3: Retain the cover and closing action as long as possible. The cover
  // disclosure remains present even when unusually large sources need fewer pages.
  while (trimmed.slides.length > 1 && getPitchDeckJsonByteLength(trimmed) > PITCH_DECK_MAX_JSON_BYTES) {
    const dropIdx = trimmed.slides.length > 2 ? trimmed.slides.length - 2 : 1;
    trimmed.slides.splice(dropIdx, 1);
  }
  if (trimmed.intent) {
    trimmed.intent.targetSlideCount = Math.max(3, Math.min(PITCH_DECK_MAX_SLIDES, trimmed.slides.length));
  }
  return trimmed;
}
