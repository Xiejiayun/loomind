import type { AiSourcePassageInput, AiSourceTaskSession } from "@mindmap/editor";
import { computeSourceSelectionHash, validateSourceTaskInput } from "../../../../packages/ai/src/source-task.js";

export interface NamedSourceDraft {
  sourceId: string;
  versionId: string;
  name: string;
  text: string;
  selected: number[];
}

export const MAX_SOURCE_CHARS = 100_000;
export const MAX_NAMED_SOURCES = 5;

/** Keep every nonblank source character; never summarize or silently discard a tail. */
export function splitSourceText(text: string): string[] {
  const chunks: string[] = [];
  for (const paragraph of text.split(/\r?\n\s*\r?\n/).map((part) => part.trim()).filter(Boolean)) {
    let remaining = paragraph;
    while (remaining.length > 800) {
      let end = 800;
      // Avoid separating a UTF-16 surrogate pair at a wire-budget boundary.
      if (/[\uD800-\uDBFF]/.test(remaining[end - 1])) end--;
      chunks.push(remaining.slice(0, end));
      remaining = remaining.slice(end);
    }
    if (remaining) chunks.push(remaining);
  }
  return chunks;
}

export function sourcePassages(draft: NamedSourceDraft): AiSourcePassageInput[] {
  return splitSourceText(draft.text).map((quote, index) => ({
    id: `${draft.versionId}:${index + 1}`,
    sourceName: draft.name.trim(),
    sourceKind: "text",
    locator: `§${index + 1}`,
    quote,
  }));
}

export function createNamedSource(): NamedSourceDraft {
  return { sourceId: crypto.randomUUID(), versionId: crypto.randomUUID(), name: "", text: "", selected: [] };
}

/** Editing one source invalidates only its version/selection, not another source's manual choices. */
export function updateNamedSourceText(drafts: NamedSourceDraft[], sourceId: string, text: string): NamedSourceDraft[] {
  const remaining = Math.max(0, 24 - drafts.filter((draft) => draft.sourceId !== sourceId)
    .reduce((sum, draft) => sum + new Set(draft.selected).size, 0));
  const selected = Array.from({ length: Math.min(remaining, splitSourceText(text).length) }, (_, index) => index);
  return drafts.map((draft) => draft.sourceId === sourceId
    ? { ...draft, text, versionId: crypto.randomUUID(), selected } : draft);
}

/** Round-robin is explicit coverage, not a relevance or completeness claim. */
export function selectBalancedPassages(drafts: NamedSourceDraft[]): NamedSourceDraft[] {
  const selected = drafts.map(() => [] as number[]);
  const lengths = drafts.map((draft) => splitSourceText(draft.text).length);
  let count = 0;
  for (let i = 0; count < 24 && i < Math.max(0, ...lengths); i++) {
    for (let source = 0; source < drafts.length && count < 24; source++) {
      if (i < lengths[source]) { selected[source].push(i); count++; }
    }
  }
  return drafts.map((draft, index) => ({ ...draft, selected: selected[index] }));
}

export async function buildSourceTaskSession(
  drafts: NamedSourceDraft[], prompt: string, mapId: string, mode: "sources_only" | "sources_plus_web",
): Promise<AiSourceTaskSession> {
  if (!prompt.trim() || prompt.trim().length > 2_000) throw new Error("SOURCE_QUESTION_REQUIRED");
  if (!drafts.length || drafts.length > MAX_NAMED_SOURCES) throw new Error("SOURCE_BUDGET_EXCEEDED");
  if (drafts.some((draft) => draft.text.length > MAX_SOURCE_CHARS || !draft.text.trim() || !draft.name.trim())) {
    throw new Error("SOURCE_MATERIAL_INVALID");
  }
  const passages = drafts.flatMap((draft) => {
    const all = sourcePassages(draft);
    return [...new Set(draft.selected)].sort((a, b) => a - b).map((index) => {
      if (!Number.isInteger(index) || index < 0 || !all[index]) throw new Error("SOURCE_SELECTION_INVALID");
      return all[index];
    });
  });
  const task = {
    version: 1 as const, taskId: crypto.randomUUID(), mapId, mode, selectionHash: "",
    sources: drafts.map((draft) => ({
      sourceId: draft.sourceId, versionId: draft.versionId, displayName: draft.name.trim(),
      selectedPassageIds: [...new Set(draft.selected)].sort((a, b) => a - b).map((index) => `${draft.versionId}:${index + 1}`),
      availablePassageCount: splitSourceText(draft.text).length,
    })),
  };
  task.selectionHash = await computeSourceSelectionHash(task, passages);
  validateSourceTaskInput(task, passages);
  return { task, sourcePassages: passages, prompt: prompt.trim() };
}
