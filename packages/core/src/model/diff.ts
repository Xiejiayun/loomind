import { richTextToPlainText, type MindmapDocument, type MindmapSheet, type MindmapTopic } from "./document.js";
import { collectAllTopics } from "./invariants.js";
import { canonicalJson } from "./schema.js";

export type TopicDiffField =
  | "title"
  | "subtitle"
  | "note"
  | "labels"
  | "properties"
  | "markers"
  | "callout"
  | "edgeLabel"
  | "task"
  | "equation"
  | "image"
  | "href"
  | "provenance"
  | "style"
  | "moved";

export interface TopicDiffEntry {
  sheetId: string;
  sheetTitle: string;
  topicId: string;
  title: string;
  previousTitle?: string;
  changedFields?: TopicDiffField[];
  previousParentId?: string | null;
  nextParentId?: string | null;
}

export type SheetDiffEntityKind =
  | "boundary"
  | "summary"
  | "relationship"
  | "intent"
  | "pitchPlan"
  | "pitchDeck"
  | "theme"
  | "structure";

export interface SheetDiffEntry {
  sheetId: string;
  sheetTitle: string;
  kind: SheetDiffEntityKind;
  entityId?: string;
  change: "added" | "removed" | "modified";
}

export interface DocumentDiffSummary {
  added: TopicDiffEntry[];
  removed: TopicDiffEntry[];
  modified: TopicDiffEntry[];
  moved?: TopicDiffEntry[];
  sheetChanges?: SheetDiffEntry[];
  unchangedCount: number;
  sheetsAdded: number;
  sheetsRemoved: number;
}

function collectSheetTopics(sheet: MindmapSheet): Map<string, MindmapTopic> {
  return collectAllTopics(sheet);
}

interface TopicPosition {
  parentId: string | null;
  containerKind: "root" | "floating" | "summary" | "child";
  siblingIndex: number;
}

function collectTopicPositions(sheet: MindmapSheet): Map<string, TopicPosition> {
  const positions = new Map<string, TopicPosition>();
  const walk = (topic: MindmapTopic, parentId: string | null, containerKind: TopicPosition["containerKind"], siblingIndex: number) => {
    positions.set(topic.id, { parentId, containerKind, siblingIndex });
    for (let i = 0; i < topic.children.length; i++) {
      walk(topic.children[i], topic.id, "child", i);
    }
  };
  walk(sheet.rootTopic, null, "root", 0);
  for (let i = 0; i < sheet.floatingTopics.length; i++) {
    walk(sheet.floatingTopics[i], null, "floating", i);
  }
  for (let i = 0; i < sheet.summaries.length; i++) {
    walk(sheet.summaries[i].topic, sheet.summaries[i].id, "summary", i);
  }
  return positions;
}

/**
 * Returns the set of child IDs whose relative order among surviving common siblings changed
 * under the same parent (ignoring pure index shifts caused solely by adding/removing other siblings).
 */
function findReorderedSiblings(beforeIds: readonly string[], afterIds: readonly string[]): Set<string> {
  const afterSet = new Set(afterIds);
  const beforeCommon = beforeIds.filter((id) => afterSet.has(id));
  if (beforeCommon.length <= 1) return new Set();
  const beforeSet = new Set(beforeCommon);
  const afterCommon = afterIds.filter((id) => beforeSet.has(id));
  const reordered = new Set<string>();
  for (let i = 0; i < beforeCommon.length; i++) {
    if (beforeCommon[i] !== afterCommon[i]) {
      reordered.add(beforeCommon[i]);
      reordered.add(afterCommon[i]);
    }
  }
  return reordered;
}

function diffTopicFields(before: MindmapTopic, after: MindmapTopic, wasMoved: boolean): TopicDiffField[] {
  const fields: TopicDiffField[] = [];
  if (
    richTextToPlainText(before.title) !== richTextToPlainText(after.title) ||
    canonicalJson(before.title) !== canonicalJson(after.title)
  ) {
    fields.push("title");
  }
  if ((before.subtitle ?? "") !== (after.subtitle ?? "")) fields.push("subtitle");
  if ((before.note?.text ?? "") !== (after.note?.text ?? "")) fields.push("note");
  if (JSON.stringify(before.labels ?? []) !== JSON.stringify(after.labels ?? [])) fields.push("labels");
  if (canonicalJson(before.properties ?? []) !== canonicalJson(after.properties ?? [])) fields.push("properties");
  if (JSON.stringify(before.markers ?? []) !== JSON.stringify(after.markers ?? [])) fields.push("markers");
  if (canonicalJson(before.callout ?? null) !== canonicalJson(after.callout ?? null)) fields.push("callout");
  if ((before.edgeLabel ?? "") !== (after.edgeLabel ?? "")) fields.push("edgeLabel");
  if (canonicalJson(before.task ?? null) !== canonicalJson(after.task ?? null)) fields.push("task");
  if ((before.equation?.latex ?? "") !== (after.equation?.latex ?? "")) fields.push("equation");
  if (canonicalJson(before.image ?? null) !== canonicalJson(after.image ?? null)) fields.push("image");
  if (canonicalJson(before.href ?? null) !== canonicalJson(after.href ?? null)) fields.push("href");
  if (canonicalJson(before.provenance ?? null) !== canonicalJson(after.provenance ?? null)) fields.push("provenance");
  if (
    before.shape !== after.shape ||
    before.structure !== after.structure ||
    before.direction !== after.direction ||
    before.stickerId !== after.stickerId ||
    before.illustrationId !== after.illustrationId ||
    before.illustrationHint !== after.illustrationHint ||
    canonicalJson(before.style ?? null) !== canonicalJson(after.style ?? null)
  ) {
    fields.push("style");
  }
  if (wasMoved) fields.push("moved");
  return fields;
}

function diffEntityCollection<T extends { id: string }>(
  sheetId: string,
  sheetTitle: string,
  kind: "boundary" | "summary" | "relationship",
  beforeItems: readonly T[],
  afterItems: readonly T[],
  out: SheetDiffEntry[],
): void {
  const prevById = new Map(beforeItems.map((item) => [item.id, item]));
  const nextById = new Map(afterItems.map((item) => [item.id, item]));
  for (const item of afterItems) {
    const prev = prevById.get(item.id);
    if (!prev) {
      out.push({ sheetId, sheetTitle, kind, entityId: item.id, change: "added" });
    } else if (canonicalJson(prev) !== canonicalJson(item)) {
      out.push({ sheetId, sheetTitle, kind, entityId: item.id, change: "modified" });
    }
  }
  for (const prev of beforeItems) {
    if (!nextById.has(prev.id)) {
      out.push({ sheetId, sheetTitle, kind, entityId: prev.id, change: "removed" });
    }
  }
}

/**
 * Computes a deterministic topic-level and sheet-level structural diff between two versions of a mind map.
 */
export function diffMindmapDocuments(before: MindmapDocument, after: MindmapDocument): DocumentDiffSummary {
  const added: TopicDiffEntry[] = [];
  const removed: TopicDiffEntry[] = [];
  const modified: TopicDiffEntry[] = [];
  const moved: TopicDiffEntry[] = [];
  const sheetChanges: SheetDiffEntry[] = [];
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
    const prevPositions = collectTopicPositions(prevSheet);
    const nextPositions = collectTopicPositions(sheet);

    // Precompute sibling reordering among surviving children for each shared parent
    const reorderedIds = new Set<string>();
    for (const [parentId, nextParent] of nextTopics) {
      const prevParent = prevTopics.get(parentId);
      if (!prevParent) continue;
      const changed = findReorderedSiblings(
        prevParent.children.map((c) => c.id),
        nextParent.children.map((c) => c.id),
      );
      for (const id of changed) reorderedIds.add(id);
    }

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
        const prevPos = prevPositions.get(id);
        const nextPos = nextPositions.get(id);
        const parentChanged =
          prevPos !== undefined &&
          nextPos !== undefined &&
          (prevPos.parentId !== nextPos.parentId || prevPos.containerKind !== nextPos.containerKind);
        const wasMoved = parentChanged || reorderedIds.has(id);
        const changedFields = diffTopicFields(prev, topic, wasMoved);
        if (changedFields.length > 0) {
          const entry: TopicDiffEntry = {
            sheetId: sheet.id,
            sheetTitle: sheet.title,
            topicId: id,
            title: richTextToPlainText(topic.title) || id,
            previousTitle: richTextToPlainText(prev.title) || id,
            changedFields,
            ...(wasMoved
              ? {
                  previousParentId: prevPos?.parentId ?? null,
                  nextParentId: nextPos?.parentId ?? null,
                }
              : {}),
          };
          modified.push(entry);
          if (wasMoved) moved.push(entry);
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

    // Sheet-level decorations & intent diff
    diffEntityCollection(sheet.id, sheet.title, "boundary", prevSheet.boundaries, sheet.boundaries, sheetChanges);
    diffEntityCollection(sheet.id, sheet.title, "summary", prevSheet.summaries, sheet.summaries, sheetChanges);
    diffEntityCollection(sheet.id, sheet.title, "relationship", prevSheet.relationships, sheet.relationships, sheetChanges);
    if (!prevSheet.intent && sheet.intent) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "intent", change: "added" });
    } else if (prevSheet.intent && !sheet.intent) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "intent", change: "removed" });
    } else if (
      prevSheet.intent &&
      sheet.intent &&
      canonicalJson(prevSheet.intent) !== canonicalJson(sheet.intent)
    ) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "intent", change: "modified" });
    }
    if (!prevSheet.pitchPlan && sheet.pitchPlan) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "pitchPlan", change: "added" });
    } else if (prevSheet.pitchPlan && !sheet.pitchPlan) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "pitchPlan", change: "removed" });
    } else if (
      prevSheet.pitchPlan &&
      sheet.pitchPlan &&
      canonicalJson(prevSheet.pitchPlan) !== canonicalJson(sheet.pitchPlan)
    ) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "pitchPlan", change: "modified" });
    }
    if (!prevSheet.pitchDeck && sheet.pitchDeck) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "pitchDeck", change: "added" });
    } else if (prevSheet.pitchDeck && !sheet.pitchDeck) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "pitchDeck", change: "removed" });
    } else if (
      prevSheet.pitchDeck &&
      sheet.pitchDeck &&
      canonicalJson(prevSheet.pitchDeck) !== canonicalJson(sheet.pitchDeck)
    ) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "pitchDeck", change: "modified" });
    }
    if (!prevSheet.theme && sheet.theme) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "theme", change: "added" });
    } else if (prevSheet.theme && !sheet.theme) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "theme", change: "removed" });
    } else if (
      prevSheet.theme &&
      sheet.theme &&
      canonicalJson(prevSheet.theme) !== canonicalJson(sheet.theme)
    ) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "theme", change: "modified" });
    }
    if (
      prevSheet.structure !== sheet.structure ||
      prevSheet.direction !== sheet.direction ||
      prevSheet.spacing !== sheet.spacing
    ) {
      sheetChanges.push({ sheetId: sheet.id, sheetTitle: sheet.title, kind: "structure", change: "modified" });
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

  return {
    added,
    removed,
    modified,
    ...(moved.length > 0 ? { moved } : {}),
    ...(sheetChanges.length > 0 ? { sheetChanges } : {}),
    unchangedCount,
    sheetsAdded,
    sheetsRemoved,
  };
}
