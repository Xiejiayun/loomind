import { richTextToPlainText, type MindmapDocument, type MindmapSheet, type MindmapTopic } from "./document.js";
import { collectAllTopics } from "./invariants.js";

export type TopicDiffField =
  | "title"
  | "subtitle"
  | "note"
  | "labels"
  | "task"
  | "equation"
  | "image"
  | "href"
  | "provenance"
  | "style";

export interface TopicDiffEntry {
  sheetId: string;
  sheetTitle: string;
  topicId: string;
  title: string;
  previousTitle?: string;
  changedFields?: TopicDiffField[];
}

export interface DocumentDiffSummary {
  added: TopicDiffEntry[];
  removed: TopicDiffEntry[];
  modified: TopicDiffEntry[];
  unchangedCount: number;
  sheetsAdded: number;
  sheetsRemoved: number;
}

function collectSheetTopics(sheet: MindmapSheet): Map<string, MindmapTopic> {
  return collectAllTopics(sheet);
}

function diffTopicFields(before: MindmapTopic, after: MindmapTopic): TopicDiffField[] {
  const fields: TopicDiffField[] = [];
  if (richTextToPlainText(before.title) !== richTextToPlainText(after.title)) fields.push("title");
  if ((before.subtitle ?? "") !== (after.subtitle ?? "")) fields.push("subtitle");
  if ((before.note?.text ?? "") !== (after.note?.text ?? "")) fields.push("note");
  if (JSON.stringify(before.labels ?? []) !== JSON.stringify(after.labels ?? [])) fields.push("labels");
  if ((before.task?.status ?? null) !== (after.task?.status ?? null)) fields.push("task");
  if ((before.equation?.latex ?? "") !== (after.equation?.latex ?? "")) fields.push("equation");
  if ((before.image?.resourceId ?? "") !== (after.image?.resourceId ?? "")) fields.push("image");
  if (JSON.stringify(before.href ?? null) !== JSON.stringify(after.href ?? null)) fields.push("href");
  if (JSON.stringify(before.provenance ?? null) !== JSON.stringify(after.provenance ?? null)) fields.push("provenance");
  if (
    before.shape !== after.shape ||
    before.structure !== after.structure ||
    JSON.stringify(before.style ?? null) !== JSON.stringify(after.style ?? null)
  ) {
    fields.push("style");
  }
  return fields;
}

/**
 * Computes a deterministic topic-level structural diff between two versions of a mind map.
 */
export function diffMindmapDocuments(before: MindmapDocument, after: MindmapDocument): DocumentDiffSummary {
  const added: TopicDiffEntry[] = [];
  const removed: TopicDiffEntry[] = [];
  const modified: TopicDiffEntry[] = [];
  let unchangedCount = 0;

  const beforeSheets = new Map(before.sheets.map((s) => [s.id, s]));
  const afterSheets = new Map(after.sheets.map((s) => [s.id, s]));
  let sheetsAdded = 0;
  let sheetsRemoved = 0;

  for (const sheet of after.sheets) {
    const prevSheet = beforeSheets.get(sheet.id);
    const nextTopics = collectSheetTopics(sheet);
    if (!prevSheet) {
      sheetsAdded += 1;
      for (const topic of nextTopics.values()) {
        added.push({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          topicId: topic.id,
          title: richTextToPlainText(topic.title) || topic.id,
        });
      }
      continue;
    }
    const prevTopics = collectSheetTopics(prevSheet);
    for (const [id, topic] of nextTopics) {
      const prev = prevTopics.get(id);
      if (!prev) {
        added.push({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          topicId: id,
          title: richTextToPlainText(topic.title) || id,
        });
      } else {
        const changedFields = diffTopicFields(prev, topic);
        if (changedFields.length > 0) {
          modified.push({
            sheetId: sheet.id,
            sheetTitle: sheet.title,
            topicId: id,
            title: richTextToPlainText(topic.title) || id,
            previousTitle: richTextToPlainText(prev.title) || id,
            changedFields,
          });
        } else {
          unchangedCount += 1;
        }
      }
    }
    for (const [id, prev] of prevTopics) {
      if (!nextTopics.has(id)) {
        removed.push({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          topicId: id,
          title: richTextToPlainText(prev.title) || id,
        });
      }
    }
  }

  for (const prevSheet of before.sheets) {
    if (!afterSheets.has(prevSheet.id)) {
      sheetsRemoved += 1;
      for (const topic of collectSheetTopics(prevSheet).values()) {
        removed.push({
          sheetId: prevSheet.id,
          sheetTitle: prevSheet.title,
          topicId: topic.id,
          title: richTextToPlainText(topic.title) || topic.id,
        });
      }
    }
  }

  return { added, removed, modified, unchangedCount, sheetsAdded, sheetsRemoved };
}
