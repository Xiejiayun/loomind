import { collectAllTopics, type MindmapSheet } from "@mindmap/core/model";

/** Stable identity of the fields omitted by the pre-source-evidence client. */
export function sourceEvidenceProjection(sheets: readonly MindmapSheet[]): string | null {
  const entries: Array<{ key: string; value: unknown }> = [];
  const add = (path: string[], value: unknown) => {
    if (value !== undefined) entries.push({ key: JSON.stringify(path), value });
  };
  for (const sheet of sheets) {
    add([sheet.id, "sourceTask"], sheet.sourceTask);
    for (const topic of collectAllTopics(sheet).values()) {
      add([sheet.id, "topic", topic.id, "evidenceBinding"], topic.provenance?.evidenceBinding);
      add([sheet.id, "topic", topic.id, "evidenceRequired"], topic.provenance?.evidenceRequired);
    }
    for (const slide of sheet.pitchDeck?.slides ?? []) add([sheet.id, "slide", slide.slideId, "sourceCitations"], slide.sourceCitations);
  }
  if (!entries.length) return null;
  entries.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return JSON.stringify(entries, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
}
