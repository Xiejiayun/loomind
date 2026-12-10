import { getLocale, isChineseLocale, type Locale } from "../i18n.js";
import {
  richTextToPlainText,
  type MindmapDocument,
  type MindmapTask,
  type MindmapTopic,
  type TopicCitation,
} from "../model/document.js";
import { collectAllTopics } from "../model/invariants.js";

export type BriefDeliverableKind = "prd" | "decision-memo" | "meeting-minutes";

function collectCitations(topic: MindmapTopic, out: Map<string, TopicCitation>): void {
  if (topic.provenance?.citations) {
    for (const c of topic.provenance.citations) {
      const key = `${c.sourceName}:${c.locator ?? ""}:${c.url ?? ""}`;
      if (!out.has(key)) out.set(key, c);
    }
  }
  for (const child of topic.children) collectCitations(child, out);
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
  const citeMark = topic.provenance?.citations?.length
    ? ` *(Ref: ${topic.provenance.citations.map((c) => c.locator ? `${c.sourceName} ${c.locator}` : c.sourceName).join("; ")})*`
    : "";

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

function collectTasks(topic: MindmapTopic, out: Array<{ title: string; task: MindmapTask }>): void {
  if (topic.task) {
    out.push({ title: richTextToPlainText(topic.title).trim(), task: topic.task });
  }
  for (const child of topic.children) collectTasks(child, out);
}

function collectTopicsWithProperties(topic: MindmapTopic, out: MindmapTopic[]): void {
  if (topic.properties && topic.properties.length > 0) {
    out.push(topic);
  }
  for (const child of topic.children) collectTopicsWithProperties(child, out);
}

/**
 * Compiles a live MindmapDocument into a structured Markdown deliverable
 * (PRD, Decision Memo, or Meeting Minutes) while preserving intent profile,
 * full multi-line notes, structured properties tables, summaries, relationships,
 * tasks, and source citations.
 */
export function compileMindmapToBrief(
  doc: MindmapDocument,
  kind: BriefDeliverableKind,
  locale: Locale = getLocale(),
  sheetId?: string,
): string {
  const isEn = !isChineseLocale(locale);
  const sheet = doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const root = sheet.rootTopic;
  const rootTitle = richTextToPlainText(root.title).trim() || sheet.title;
  const date = new Date().toISOString().slice(0, 10);
  const topicMap = collectAllTopics(sheet);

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
  const topicsWithProps: MindmapTopic[] = [];
  collectTopicsWithProperties(root, topicsWithProps);
  for (const f of sheet.floatingTopics) collectTopicsWithProperties(f, topicsWithProps);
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
      lines.push(`- **${sumTitle}**${scope}`);
      if (sum.topic.note?.text.trim()) {
        renderMultilineNote(sum.topic.note.text, "  ", lines);
      }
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

  const tasks: Array<{ title: string; task: MindmapTask }> = [];
  collectTasks(root, tasks);
  for (const f of sheet.floatingTopics) collectTasks(f, tasks);
  if (tasks.length > 0) {
    lines.push(`\n## ${isEn ? "Action Items & Tasks" : "行动项与待办任务"}\n`);
    for (const entry of tasks) {
      const checked = entry.task.status === "done" ? "x" : " ";
      lines.push(`- [${checked}] ${entry.title}${formatTaskMeta(entry.task)}`);
    }
  }

  const citations = new Map<string, TopicCitation>();
  collectCitations(root, citations);
  for (const f of sheet.floatingTopics) collectCitations(f, citations);
  for (const s of sheet.summaries) collectCitations(s.topic, citations);
  if (citations.size > 0) {
    lines.push(`\n## ${isEn ? "References & Evidence" : "参考来源与证据附录"}\n`);
    let idx = 0;
    for (const c of citations.values()) {
      idx += 1;
      const loc = c.locator ? ` (${c.locator})` : "";
      const link = c.url ? ` — ${c.url}` : "";
      lines.push(`${idx}. **${c.sourceName}**${loc}${link}`);
      if (c.quote) lines.push(`   > ${c.quote.replace(/\s+/g, " ").slice(0, 240)}`);
    }
  }

  return lines.join("\n").trim() + "\n";
}
