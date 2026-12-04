import { getLocale, type Locale } from "../i18n.js";
import { richTextToPlainText, type MindmapDocument, type MindmapTopic, type TopicCitation } from "../model/document.js";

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

function renderTopicTree(topic: MindmapTopic, depth: number, lines: string[]): void {
  const title = richTextToPlainText(topic.title).trim();
  const indent = "  ".repeat(Math.max(0, depth - 2));
  const check = topic.task ? (topic.task.status === "done" ? "[x] " : "[ ] ") : "";
  const badges = topic.labels?.length ? ` \`[${topic.labels.join(" · ")}]\`` : "";
  const citeMark = topic.provenance?.citations?.length
    ? ` *(Ref: ${topic.provenance.citations.map((c) => c.locator ? `${c.sourceName} ${c.locator}` : c.sourceName).join("; ")})*`
    : "";

  if (depth === 1) {
    lines.push(`\n## ${title}${badges}${citeMark}\n`);
    if (topic.subtitle) lines.push(`> ${topic.subtitle}\n`);
    if (topic.note?.text.trim()) lines.push(`${topic.note.text.trim()}\n`);
  } else {
    lines.push(`${indent}- ${check}**${title}**${badges}${citeMark}`);
    if (topic.subtitle) lines.push(`${indent}  - _${topic.subtitle}_`);
    if (topic.note?.text.trim()) {
      const snippet = topic.note.text.trim().split("\n")[0];
      lines.push(`${indent}  - ${snippet}`);
    }
  }

  for (const child of topic.children) {
    renderTopicTree(child, depth + 1, lines);
  }
}

function collectTasks(topic: MindmapTopic, out: Array<{ title: string; done: boolean }>): void {
  if (topic.task) {
    out.push({ title: richTextToPlainText(topic.title).trim(), done: topic.task.status === "done" });
  }
  for (const child of topic.children) collectTasks(child, out);
}

/**
 * Compiles a live MindmapDocument into a structured Markdown deliverable
 * (PRD, Decision Memo, or Meeting Minutes) while preserving tasks and source citations.
 */
export function compileMindmapToBrief(
  doc: MindmapDocument,
  kind: BriefDeliverableKind,
  locale: Locale = getLocale(),
  sheetId?: string,
): string {
  const isEn = locale === "en";
  const sheet = doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const root = sheet.rootTopic;
  const rootTitle = richTextToPlainText(root.title).trim() || sheet.title;
  const date = new Date().toISOString().slice(0, 10);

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

  if (root.note?.text.trim()) {
    lines.push(`\n${root.note.text.trim()}`);
  }

  for (const branch of root.children) {
    renderTopicTree(branch, 1, lines);
  }

  const tasks: Array<{ title: string; done: boolean }> = [];
  collectTasks(root, tasks);
  if (tasks.length > 0) {
    lines.push(`\n## ${isEn ? "Action Items & Tasks" : "行动项与待办任务"}\n`);
    for (const task of tasks) {
      lines.push(`- [${task.done ? "x" : " "}] ${task.title}`);
    }
  }

  const citations = new Map<string, TopicCitation>();
  collectCitations(root, citations);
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
