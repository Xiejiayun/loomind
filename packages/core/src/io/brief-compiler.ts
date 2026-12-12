import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { getLocale, isChineseLocale, type Locale } from "../i18n.js";
import {
  richTextToPlainText,
  type EvidenceSourceRef,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapTask,
  type MindmapTopic,
  type TopicCitation,
} from "../model/document.js";
import { getSheetEvidenceStates, isTopicEvidenceRequired, type TopicEvidenceState } from "../model/evidence.js";
import { collectAllTopics } from "../model/invariants.js";

export type BriefDeliverableKind = "prd" | "decision-memo" | "meeting-minutes";

export interface BriefEvidenceClaim extends TopicEvidenceState {
  topicId: string;
  title: string;
  citationCount: number;
}

export interface BriefEvidenceReport {
  coverage: {
    required: number;
    cited: number;
    current: number;
    reviewed: number;
    stale: number;
    unbound: number;
    /** Required claims with no citations, including removed stale citations. */
    missing: number;
  };
  claims: BriefEvidenceClaim[];
}

/** Coverage describes declared evidence requirements, never factual accuracy. */
export function getBriefEvidenceReport(sheet: MindmapSheet): BriefEvidenceReport {
  const states = getSheetEvidenceStates(sheet);
  const claims = [...collectAllTopics(sheet).values()].filter(isTopicEvidenceRequired).map((topic) => ({
    topicId: topic.id,
    title: richTextToPlainText(topic.title).trim() || topic.id,
    citationCount: topic.provenance?.citations?.length ?? 0,
    ...states.get(topic.id)!,
  }));
  return {
    coverage: {
      required: claims.length,
      cited: claims.filter((claim) => claim.citationCount > 0).length,
      current: claims.filter((claim) => claim.status === "bound" || claim.status === "reviewed").length,
      reviewed: claims.filter((claim) => claim.status === "reviewed").length,
      stale: claims.filter((claim) => claim.status === "stale").length,
      unbound: claims.filter((claim) => claim.status === "unbound").length,
      missing: claims.filter((claim) => claim.citationCount === 0).length,
    },
    claims,
  };
}

export interface BriefCompileOptions {
  generatedAt?: string;
  fingerprint?: string;
  mapId?: string;
  cloudRevision?: number;
}

interface BriefReference {
  id: string;
  citation: TopicCitation;
  source?: EvidenceSourceRef;
}

function referenceFor(topic: MindmapTopic, citation: TopicCitation): BriefReference {
  const source = topic.provenance?.evidenceBinding?.sources?.find((item) => item.citationId === citation.id);
  // Names and page numbers are not identities. Include all captured fields so
  // even a legacy duplicate ID with different quotations remains distinguishable.
  const identity = JSON.stringify([
    source ? [source.sourceId, source.versionId, source.passageId] : null,
    citation.id, citation.sourceName, citation.sourceKind, citation.locator ?? null,
    citation.quote ?? null, citation.url ?? null, citation.page ?? null,
    citation.paragraph ?? null, citation.firstLine ?? null, citation.lastLine ?? null,
  ]);
  return { id: `evidence-${bytesToHex(sha256(new TextEncoder().encode(identity)))}`, citation, ...(source ? { source } : {}) };
}

function citationMarks(topic: MindmapTopic): string {
  const ids = new Set((topic.provenance?.citations ?? []).map((citation) => referenceFor(topic, citation).id));
  return [...ids].map((id) => `[^${id}]`).join("");
}

function evidenceLabel(state: TopicEvidenceState["status"], isEn: boolean): string {
  return (isEn ? {
    none: "No citations", unbound: "Older citations: review needed", bound: "Cited, not human reviewed",
    reviewed: "Current version reviewed", stale: "Changed since evidence checkpoint", missing: "Claim unavailable",
  } : {
    none: "无引用", unbound: "旧引用，待核对", bound: "有引用，未人工核对",
    reviewed: "已核对当前版本", stale: "内容已变化，待重新核对", missing: "判断已不可用",
  })[state];
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function formatTaskMeta(task: MindmapTask): string {
  const parts: string[] = [];
  if (task.status === "in_progress") parts.push("in_progress");
  else if (task.status === "blocked") parts.push("blocked");
  if (task.priority !== undefined) parts.push(`P${task.priority}`);
  if (task.owner) parts.push(`@${task.owner}`);
  if (task.startDate) parts.push(`start ${task.startDate}`);
  if (task.dueDate) parts.push(`due ${task.dueDate}`);
  if (task.progress !== undefined) parts.push(`${task.progress}%`);
  return parts.length > 0 ? ` (${parts.join(" · ")})` : "";
}

function renderMultilineNote(text: string, indent: string, lines: string[]): void {
  const noteLines = text.trim().split(/\r?\n/);
  for (const rawLine of noteLines) {
    lines.push(`${indent}> ${rawLine}`);
  }
}

function renderTopicTree(topic: MindmapTopic, depth: number, lines: string[]): void {
  const title = richTextToPlainText(topic.title).trim();
  const indent = "  ".repeat(Math.max(0, depth - 2));
  const check = topic.task ? (topic.task.status === "done" ? "[x] " : "[ ] ") : "";
  const taskMeta = topic.task ? formatTaskMeta(topic.task) : "";
  const edgePrefix = topic.edgeLabel ? `[${topic.edgeLabel}] ` : "";
  const badges = topic.labels?.length ? ` \`[${topic.labels.join(" · ")}]\`` : "";
  const citeMark = citationMarks(topic);

  if (depth === 1) {
    lines.push(`\n## ${edgePrefix}${title}${taskMeta}${badges}${citeMark}\n`);
    if (topic.subtitle) lines.push(`> ${topic.subtitle}\n`);
    if (topic.note?.text.trim()) lines.push(`${topic.note.text.trim()}\n`);
  } else {
    lines.push(`${indent}- ${check}${edgePrefix}**${title}**${taskMeta}${badges}${citeMark}`);
    if (topic.subtitle) lines.push(`${indent}  - _${topic.subtitle}_`);
    if (topic.note?.text.trim()) {
      renderMultilineNote(topic.note.text, `${indent}  `, lines);
    }
  }

  for (const child of topic.children) {
    renderTopicTree(child, depth + 1, lines);
  }
}

/**
 * Compiles the supplied MindmapDocument into a structured Markdown deliverable
 * (PRD, Decision Memo, or Meeting Minutes) while preserving intent profile,
 * full multi-line notes, structured properties tables, summaries, relationships,
 * tasks, and source citations.
 */
export function compileMindmapToBrief(
  doc: MindmapDocument,
  kind: BriefDeliverableKind,
  locale: Locale = getLocale(),
  sheetId?: string,
  options: BriefCompileOptions = {},
): string {
  const isEn = !isChineseLocale(locale);
  const sheet = doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const root = sheet.rootTopic;
  const rootTitle = richTextToPlainText(root.title).trim() || sheet.title;
  const date = (options.generatedAt ?? new Date().toISOString()).slice(0, 10);
  const topicMap = collectAllTopics(sheet);
  const evidence = getBriefEvidenceReport(sheet);

  const lines: string[] = [];
  if (kind === "prd") {
    lines.push(`# ${isEn ? "Product Requirements Document (PRD)" : "产品需求文档 (PRD)"}: ${rootTitle}`);
    lines.push(`\n- **${isEn ? "Date" : "日期"}**: ${date}`);
    lines.push(`- **${isEn ? "Source Canvas" : "来源画布"}**: ${sheet.title} (${sheet.structure})`);
    if (root.subtitle) lines.push(`- **${isEn ? "Executive Summary" : "核心摘要"}**: ${root.subtitle}`);
  } else if (kind === "decision-memo") {
    lines.push(`# ${isEn ? "Decision Memo" : "决策备忘录"}: ${rootTitle}`);
    lines.push(`\n- **${isEn ? "Date" : "日期"}**: ${date}`);
    lines.push(`- **${isEn ? "Status" : "状态"}**: ${isEn ? "Proposed / Under Review" : "提案评审中"}`);
    if (root.subtitle) lines.push(`- **${isEn ? "Decision Context" : "决策背景"}**: ${root.subtitle}`);
  } else {
    lines.push(`# ${isEn ? "Meeting Minutes" : "会议纪要"}: ${rootTitle}`);
    lines.push(`\n- **${isEn ? "Date" : "日期"}**: ${date}`);
    if (root.subtitle) lines.push(`- **${isEn ? "Agenda" : "议题概览"}**: ${root.subtitle}`);
  }

  if (options.fingerprint) {
    lines.push(`- **${isEn ? "Frozen source" : "冻结来源"}**: ${sheet.id}`);
    lines.push(`- **${isEn ? "Generated at" : "生成时间"}**: ${options.generatedAt ?? date}`);
    lines.push(`- **SHA-256**: ${options.fingerprint}`);
    if (options.mapId) lines.push(`- **${isEn ? "Map" : "地图"}**: ${options.mapId}`);
    if (options.cloudRevision !== undefined) lines.push(`- **${isEn ? "Saved revision" : "已保存版本"}**: ${options.cloudRevision}`);
  }

  if (sheet.intent) {
    const intent = sheet.intent;
    lines.push(`\n## ${isEn ? "Intent & Framing" : "意图背景与目标约束"}\n`);
    lines.push(`- **${isEn ? "Goal" : "核心目标"}**: ${intent.goal}`);
    if (intent.scenario) lines.push(`- **${isEn ? "Scenario" : "目标场景"}**: ${intent.scenario}`);
    if (intent.audience) lines.push(`- **${isEn ? "Audience" : "目标受众"}**: ${intent.audience}`);
    if (intent.tone) lines.push(`- **${isEn ? "Tone" : "表达基调"}**: ${intent.tone}`);
    if (intent.granularity) lines.push(`- **${isEn ? "Granularity" : "内容粒度"}**: ${intent.granularity}`);
    if (intent.constraints?.length) {
      lines.push(`- **${isEn ? "Constraints" : "硬性约束"}**: ${intent.constraints.join("; ")}`);
    }
    if (intent.criteria?.length) {
      lines.push(`- **${isEn ? "Evaluation Criteria" : "评估维度"}**: ${intent.criteria.join("; ")}`);
    }
    if (intent.sourceSummary) {
      lines.push(`- **${isEn ? "Source Summary" : "资料概要"}**: ${intent.sourceSummary}`);
    }
  }

  if (root.note?.text.trim()) {
    lines.push(`\n${root.note.text.trim()}`);
  }

  if (kind === "decision-memo") {
    lines.push(`\n## ${isEn ? "Decision" : "决策"}\n`);
    lines.push(`${rootTitle}${citationMarks(root)}`);
    lines.push(`\n## ${isEn ? "Options" : "备选项"}\n`);
    // Surface explicitly named options, not a model-inferred recommendation.
    const options = [...topicMap.values()].filter((topic) => /^(?:option\b|alternative\b|方案|备选)/i.test(richTextToPlainText(topic.title).trim()));
    if (options.length) for (const topic of options) lines.push(`- ${richTextToPlainText(topic.title)}${citationMarks(topic)}`);
    else lines.push(isEn ? "No options explicitly labelled in the source map." : "源图尚未明确标注备选项。");
    lines.push(`\n## ${isEn ? "Disagreements" : "分歧"}\n`);
    const contradictions = sheet.relationships.filter((relationship) => relationship.semanticKind === "contradicts");
    if (contradictions.length) for (const relationship of contradictions) {
      const from = topicMap.get(relationship.fromId);
      const to = topicMap.get(relationship.toId);
      lines.push(`- ${from ? richTextToPlainText(from.title) : relationship.fromId} ↔ ${to ? richTextToPlainText(to.title) : relationship.toId}${relationship.title ? `: ${relationship.title}` : ""}`);
    }
    else lines.push(isEn ? "No contradiction explicitly recorded in the source map." : "源图尚未记录明确的矛盾关系。");
    lines.push(`\n## ${isEn ? "Open Questions" : "未决问题"}\n`);
    const questions = [...topicMap.values()].filter((topic) => /^(?:open question\b|question\b|unknown\b|assumption\b|未决|问题|待确认|假设)/i.test(richTextToPlainText(topic.title).trim()));
    if (questions.length) for (const topic of questions) lines.push(`- ${richTextToPlainText(topic.title)}${citationMarks(topic)}`);
    else lines.push(isEn ? "No open questions explicitly labelled; evidence gaps below still need review." : "源图尚未明确标注未决问题；下方证据缺口仍需核对。");
  }

  if (kind === "decision-memo" || evidence.coverage.required > 0) {
    lines.push(`\n## ${isEn ? "Evidence & Review Gaps" : "依据与待核对缺口"}\n`);
    const coverage = evidence.coverage;
    lines.push(coverage.required === 0
      ? (isEn ? "No claims marked as requiring evidence. Coverage is not calculated." : "尚未标记需要依据的判断，不计算覆盖率。")
      : isEn
        ? `Required claims: ${coverage.required}; cited: ${coverage.cited}/${coverage.required}; unchanged checkpoints: ${coverage.current}/${coverage.required}; human reviewed: ${coverage.reviewed}/${coverage.required}.`
        : `需要依据的判断：${coverage.required}；有引用：${coverage.cited}/${coverage.required}；绑定未变化：${coverage.current}/${coverage.required}；已人工核对：${coverage.reviewed}/${coverage.required}。`);
    lines.push(isEn
      ? "These counts describe the selected claims and captured content, not whether citations prove a claim. A checkpoint does not certify truth."
      : "统计针对被标记为需要依据的判断及其捕获内容，不代表引文必然支持结论，也不是真实性认证。");
    for (const claim of evidence.claims) {
      const topic = topicMap.get(claim.topicId)!;
      const reasons = claim.reasons.length ? ` (${claim.reasons.join(", ")})` : "";
      lines.push(`- **${claim.title}**: ${evidenceLabel(claim.status, isEn)}${reasons}${citationMarks(topic)}`);
    }
  }

  for (const branch of root.children) {
    renderTopicTree(branch, 1, lines);
  }

  // Floating Topics (if any)
  if (sheet.floatingTopics.length > 0) {
    lines.push(`\n## ${isEn ? "Floating Notes & Topics" : "自由主题与补充笔记"}\n`);
    for (const floating of sheet.floatingTopics) {
      renderTopicTree(floating, 2, lines);
    }
  }

  // Structured Properties Comparison Table
  const topicsWithProps = [...topicMap.values()].filter((topic) => topic.properties?.length);
  if (topicsWithProps.length > 0) {
    const propKeys: string[] = [];
    const seen = new Set<string>();
    for (const t of topicsWithProps) {
      for (const p of t.properties ?? []) {
        if (!seen.has(p.key)) {
          seen.add(p.key);
          propKeys.push(p.key);
        }
      }
    }
    if (propKeys.length > 0) {
      lines.push(`\n## ${isEn ? "Structured Attributes Matrix" : "结构化属性对比表"}\n`);
      const itemHdr = isEn ? "Topic" : "主题";
      lines.push(`| ${itemHdr} | ${propKeys.map(escapeMdCell).join(" | ")} |`);
      lines.push(`| --- | ${propKeys.map(() => "---").join(" | ")} |`);
      for (const t of topicsWithProps) {
        const lookup = new Map((t.properties ?? []).map((p) => [p.key, p.value]));
        const topicLabel = escapeMdCell(richTextToPlainText(t.title).trim() || t.id);
        const cells = propKeys.map((k) => escapeMdCell(lookup.get(k) ?? "—"));
        lines.push(`| ${topicLabel} | ${cells.join(" | ")} |`);
      }
    }
  }

  // Summaries
  if (sheet.summaries.length > 0) {
    lines.push(`\n## ${isEn ? "Branch Summaries" : "分支概要总结"}\n`);
    for (const sum of sheet.summaries) {
      const parent = topicMap.get(sum.parentId);
      const covered = parent
        ? parent.children
            .slice(sum.startIndex, sum.endIndex + 1)
            .map((c) => richTextToPlainText(c.title).trim() || c.id)
        : [];
      const sumTitle = richTextToPlainText(sum.topic.title).trim() || sum.id;
      const scope = covered.length > 0 ? ` *(${covered.join(" + ")})*` : "";
      lines.push(`- **${sumTitle}**${scope}${citationMarks(sum.topic)}`);
      if (sum.topic.note?.text.trim()) renderMultilineNote(sum.topic.note.text, "  ", lines);
      for (const child of sum.topic.children) renderTopicTree(child, 3, lines);
    }
  }

  // Cross-branch Relationships
  if (sheet.relationships.length > 0) {
    lines.push(`\n## ${isEn ? "Cross-Branch Relationships" : "跨分支关联与依赖"}\n`);
    for (const rel of sheet.relationships) {
      const fromTopic = topicMap.get(rel.fromId);
      const toTopic = topicMap.get(rel.toId);
      const fromLabel = fromTopic ? richTextToPlainText(fromTopic.title).trim() || rel.fromId : rel.fromId;
      const toLabel = toTopic ? richTextToPlainText(toTopic.title).trim() || rel.toId : rel.toId;
      const arrow = rel.arrow === "both" ? "<->" : rel.arrow === "none" ? "--" : "->";
      const metaParts = [rel.semanticKind, rel.title].filter(Boolean);
      const label = metaParts.length > 0 ? `: ${metaParts.join(" — ")}` : "";
      lines.push(`- **${fromLabel}** ${arrow} **${toLabel}**${label}`);
    }
  }

  const tasks = [...topicMap.values()].filter((topic) => topic.task).map((topic) => ({ title: richTextToPlainText(topic.title).trim(), task: topic.task! }));
  if (tasks.length > 0 || kind === "decision-memo") {
    const heading = kind === "decision-memo" ? (isEn ? "Next Steps" : "下一步") : (isEn ? "Action Items & Tasks" : "行动项与待办任务");
    lines.push(`\n## ${heading}\n`);
    for (const entry of tasks) {
      const checked = entry.task.status === "done" ? "x" : " ";
      lines.push(`- [${checked}] ${entry.title}${formatTaskMeta(entry.task)}`);
    }
    if (!tasks.length) lines.push(isEn ? "No action items recorded in the source map." : "源图尚未记录行动项。");
  }

  const citations = new Map<string, BriefReference>();
  for (const topic of topicMap.values()) for (const citation of topic.provenance?.citations ?? []) {
    const reference = referenceFor(topic, citation);
    citations.set(reference.id, reference);
  }
  if (citations.size > 0) {
    lines.push(`\n## ${isEn ? "References & Evidence" : "参考来源与证据附录"}\n`);
    for (const { id, citation: c, source } of citations.values()) {
      const locator = c.locator ?? [c.page !== undefined ? `p.${c.page}` : "", c.paragraph !== undefined ? `§${c.paragraph}` : "", c.firstLine !== undefined ? `L${c.firstLine}${c.lastLine !== undefined ? `–${c.lastLine}` : ""}` : ""].filter(Boolean).join(" · ");
      const loc = locator ? ` (${locator})` : "";
      const link = c.url ? ` — ${c.url}` : "";
      lines.push(`[^${id}]: **${c.sourceName}**${loc}${link}`);
      lines.push(`    ${isEn ? "Citation ID" : "引文 ID"}: ${c.id}; ${isEn ? "Kind" : "类型"}: ${c.sourceKind}`);
      if (source) lines.push(`    ${isEn ? "Source / version / passage" : "来源 / 版本 / 片段"}: ${source.sourceId} / ${source.versionId} / ${source.passageId}`);
      const positions = [c.page !== undefined ? `page=${c.page}` : "", c.paragraph !== undefined ? `paragraph=${c.paragraph}` : "", c.firstLine !== undefined ? `firstLine=${c.firstLine}` : "", c.lastLine !== undefined ? `lastLine=${c.lastLine}` : ""].filter(Boolean);
      if (positions.length) lines.push(`    ${positions.join("; ")}`);
      if (c.quote) {
        lines.push("");
        for (const quoteLine of c.quote.split(/\r?\n/)) lines.push(`    > ${quoteLine}`);
      }
      lines.push("");
    }
  }

  return lines.join("\n").trim() + "\n";
}
