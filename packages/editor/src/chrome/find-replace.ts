import {
  collectAllTopics,
  generateId,
  richTextToPlainText,
  type MindmapCommand,
  type MindmapSheet,
  type MindmapTopic,
  type RichTextDoc,
  type RichTextNode,
  type RichTextParagraph,
  type SyncAdapter,
} from "@loomind/core";

export interface SearchOptions {
  caseSensitive?: boolean;
}

export interface TopicSearchMatch {
  topicId: string;
  titleMatches: number;
  subtitleMatches: number;
  noteMatches: number;
  labelMatches: number;
  totalMatches: number;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchRegex(query: string, caseSensitive: boolean): RegExp | null {
  if (!query) return null;
  return new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
}

export function countOccurrences(text: string, query: string, opts?: SearchOptions): number {
  const re = buildSearchRegex(query, Boolean(opts?.caseSensitive));
  if (!re || !text) return 0;
  let count = 0;
  while (re.exec(text) !== null) count += 1;
  return count;
}

export function replaceInPlainString(
  text: string,
  query: string,
  replacement: string,
  opts?: SearchOptions,
): { text: string; count: number } {
  const re = buildSearchRegex(query, Boolean(opts?.caseSensitive));
  if (!re || !text) return { text, count: 0 };
  let count = 0;
  const next = text.replace(re, () => {
    count += 1;
    return replacement;
  });
  return { text: next, count };
}

/**
 * Replaces all occurrences of `query` in a TipTap RichTextDoc while preserving
 * existing inline formatting marks (bold, italic, highlight, color, etc.).
 */
export function replaceInRichText(
  doc: RichTextDoc,
  query: string,
  replacement: string,
  opts?: SearchOptions,
): { doc: RichTextDoc; count: number } {
  const re = buildSearchRegex(query, Boolean(opts?.caseSensitive));
  if (!re) return { doc, count: 0 };

  let totalCount = 0;

  const nextContent: RichTextParagraph[] = doc.content.map((para) => {
    if (!para.content || para.content.length === 0) return para;

    const fullText = para.content.map(run => run.text).join("");
    re.lastIndex = 0;
    let match = re.exec(fullText);
    if (!match) return para;

    const outputNodes: RichTextNode[] = [];
    const appendText = (text: string, marks?: RichTextNode["marks"]) => {
      if (!text) return;
      const prev = outputNodes[outputNodes.length - 1];
      if (prev && JSON.stringify(prev.marks ?? null) === JSON.stringify(marks ?? null)) {
        prev.text += text;
      } else {
        outputNodes.push(marks?.length ? { type: "text", text, marks: structuredClone(marks) } : { type: "text", text });
      }
    };

    let cursor = 0;
    let runEnd = 0;
    for (const run of para.content) {
      runEnd += run.text.length;
      while (match && match.index < runEnd) {
        appendText(fullText.slice(cursor, match.index), run.marks);
        appendText(replacement, run.marks);
        cursor = re.lastIndex;
        totalCount += 1;
        match = re.exec(fullText);
      }
      if (cursor < runEnd) {
        appendText(fullText.slice(cursor, runEnd), run.marks);
        cursor = runEnd;
      }
    }

    return outputNodes.length > 0
      ? { type: "paragraph", content: outputNodes }
      : { type: "paragraph" };
  });

  if (totalCount === 0) return { doc, count: 0 };
  return {
    doc: { type: "doc", content: nextContent },
    count: totalCount,
  };
}

/**
 * Searches all topics in a sheet (main tree, floating topics, and summary topics)
 * in pre-order DFS order across titles, subtitles, notes, and labels.
 */
export function findTopicsInSheet(
  sheet: MindmapSheet,
  query: string,
  opts?: SearchOptions,
): TopicSearchMatch[] {
  if (!query) return [];
  const results: TopicSearchMatch[] = [];

  const visit = (topic: MindmapTopic) => {
    const titleMatches = countOccurrences(richTextToPlainText(topic.title), query, opts);
    const subtitleMatches = topic.subtitle ? countOccurrences(topic.subtitle, query, opts) : 0;
    const noteMatches = topic.note?.text ? countOccurrences(topic.note.text, query, opts) : 0;
    const labelMatches = (topic.labels ?? []).reduce((sum, l) => sum + countOccurrences(l, query, opts), 0);
    const totalMatches = titleMatches + subtitleMatches + noteMatches + labelMatches;
    if (totalMatches > 0) {
      results.push({
        topicId: topic.id,
        titleMatches,
        subtitleMatches,
        noteMatches,
        labelMatches,
        totalMatches,
      });
    }
    for (const child of topic.children) visit(child);
  };

  visit(sheet.rootTopic);
  for (const f of sheet.floatingTopics) visit(f);
  for (const s of sheet.summaries) visit(s.topic);

  return results;
}

/**
 * Finds the ancestor IDs of `targetId` in `sheet` (from root down to immediate parent),
 * useful for auto-expanding collapsed branches when jumping to a search match.
 */
export function findAncestorTopicIds(sheet: MindmapSheet, targetId: string): string[] {
  const walk = (node: MindmapTopic, path: string[]): string[] | null => {
    if (node.id === targetId) return path;
    for (const c of node.children) {
      const found = walk(c, [...path, node.id]);
      if (found) return found;
    }
    return null;
  };
  const inMain = walk(sheet.rootTopic, []);
  if (inMain) return inMain;
  for (const f of sheet.floatingTopics) {
    const res = walk(f, []);
    if (res) return res;
  }
  for (const s of sheet.summaries) {
    const res = walk(s.topic, []);
    if (res) return res;
  }
  return [];
}

/**
 * Builds standard undoable MindmapCommands to replace occurrences of `query` in a single topic.
 */
export function buildReplaceCommandsForTopic(
  sheetId: string,
  topic: MindmapTopic,
  query: string,
  replacement: string,
  opts?: SearchOptions,
): { commands: MindmapCommand[]; count: number } {
  const commands: MindmapCommand[] = [];
  let count = 0;

  const titleRes = replaceInRichText(topic.title, query, replacement, opts);
  if (titleRes.count > 0) {
    commands.push({ type: "topic/setTitle", sheetId, topicId: topic.id, title: titleRes.doc });
    count += titleRes.count;
  }

  if (topic.subtitle) {
    const subRes = replaceInPlainString(topic.subtitle, query, replacement, opts);
    if (subRes.count > 0) {
      commands.push({ type: "topic/setSubtitle", sheetId, topicId: topic.id, subtitle: subRes.text });
      count += subRes.count;
    }
  }

  if (topic.note?.text) {
    const noteRes = replaceInPlainString(topic.note.text, query, replacement, opts);
    if (noteRes.count > 0) {
      commands.push({ type: "topic/setNote", sheetId, topicId: topic.id, text: noteRes.text });
      count += noteRes.count;
    }
  }

  if (topic.labels && topic.labels.length > 0) {
    let labelCount = 0;
    const nextLabels = topic.labels.map((l) => {
      const r = replaceInPlainString(l, query, replacement, opts);
      labelCount += r.count;
      return r.text;
    });
    if (labelCount > 0) {
      commands.push({ type: "topic/setLabels", sheetId, topicId: topic.id, labels: nextLabels });
      count += labelCount;
    }
  }

  return { commands, count };
}

const MAX_RETAINED_TOPIC_REFERENCES = 2_000_000;

export function replaceAllInSheet(
  sheet: MindmapSheet,
  matches: readonly TopicSearchMatch[],
  query: string,
  replacement: string,
  options: SearchOptions,
  dispatch: SyncAdapter["applyCommand"],
): void {
  const topics = collectAllTopics(sheet);
  const batchLimit = Math.max(1, Math.floor(MAX_RETAINED_TOPIC_REFERENCES / topics.size));
  const history = { coalesceKey: generateId("replace-all"), coalesceWindowMs: null };
  let commands: MindmapCommand[] = [];
  for (const match of matches) {
    const topic = topics.get(match.topicId);
    if (!topic) continue;
    commands.push(...buildReplaceCommandsForTopic(sheet.id, topic, query, replacement, options).commands);
    if (commands.length >= batchLimit) {
      if (dispatch({ type: "batch", sheetId: sheet.id, commands }, history)) return;
      commands = [];
    }
  }
  if (commands.length) dispatch({ type: "batch", sheetId: sheet.id, commands }, history);
}
