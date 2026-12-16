import {
  parseTranscriptPassages,
  parseYouTubeUrl,
  type OfficeFormat,
} from "@mindmap/core";
import type { AiSourcePassageInput, AiSourceTaskSession } from "@mindmap/editor";
import { computeSourceSelectionHash, validateSourceTaskInput } from "../../../../packages/ai/src/source-task.js";
import { getWebMessages } from "../i18n.js";

export interface NamedSourceParsedPassage {
  locator: string;
  quote: string;
  sourceKind: "text" | "web";
  url?: string;
}

export interface NamedSourceDraft {
  sourceId: string;
  versionId: string;
  name: string;
  text: string;
  selected: number[];
  /** Optional YouTube watch URL paired with a pasted/uploaded transcript. */
  videoUrl?: string;
  /** Pre-extracted structured passages from Office (.docx/.pptx/.xlsx) or timestamped transcripts. */
  extractedPassages?: NamedSourceParsedPassage[];
  /** Non-fatal parser warnings (e.g., missing formula caches, image-only slides, invalid YouTube URL). */
  warnings?: string[];
  /** Origin badge for preflight display. */
  sourceFormat?: "text" | OfficeFormat | "transcript";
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
  const sourceName = draft.name.trim().slice(0, 120);
  if (draft.extractedPassages && draft.extractedPassages.length > 0) {
    return draft.extractedPassages.map((item, index) => ({
      id: `${draft.versionId}:${index + 1}`,
      sourceName,
      sourceKind: item.sourceKind,
      locator: item.locator.slice(0, 80),
      quote: item.quote.slice(0, 800),
      ...(item.url ? { url: item.url } : {}),
    }));
  }
  if (draft.videoUrl?.trim() || draft.sourceFormat === "transcript") {
    const parsed = parseTranscriptPassages(draft.text, { videoUrl: draft.videoUrl });
    return parsed.passages.map((item, index) => ({
      id: `${draft.versionId}:${index + 1}`,
      sourceName,
      sourceKind: item.sourceKind,
      locator: item.locator.slice(0, 80),
      quote: item.quote.slice(0, 800),
      ...(item.url ? { url: item.url } : {}),
    }));
  }
  return splitSourceText(draft.text).map((quote, index) => ({
    id: `${draft.versionId}:${index + 1}`,
    sourceName,
    sourceKind: "text",
    locator: `§${index + 1}`,
    quote,
  }));
}

export function createNamedSource(): NamedSourceDraft {
  return { sourceId: crypto.randomUUID(), versionId: crypto.randomUUID(), name: "", text: "", selected: [] };
}

function defaultSelectedIndices(drafts: NamedSourceDraft[], excludeSourceId: string, availableCount: number): number[] {
  const remaining = Math.max(
    0,
    24 -
      drafts
        .filter((draft) => draft.sourceId !== excludeSourceId)
        .reduce((sum, draft) => sum + new Set(draft.selected).size, 0),
  );
  return Array.from({ length: Math.min(remaining, availableCount) }, (_, index) => index);
}

/** Editing one source invalidates only its version/selection, not another source's manual choices. */
export function updateNamedSourceText(drafts: NamedSourceDraft[], sourceId: string, text: string): NamedSourceDraft[] {
  return drafts.map((draft) => {
    if (draft.sourceId !== sourceId) return draft;
    const versionId = crypto.randomUUID();
    const videoUrl = draft.videoUrl;
    const parsedTranscript = videoUrl?.trim() || draft.sourceFormat === "transcript"
      ? parseTranscriptPassages(text, { videoUrl })
      : null;
    const availableCount = parsedTranscript ? parsedTranscript.passages.length : splitSourceText(text).length;
    const selected = defaultSelectedIndices(drafts, sourceId, availableCount);
    return {
      ...draft,
      text,
      versionId,
      selected,
      extractedPassages: undefined,
      warnings: parsedTranscript?.warnings.length ? parsedTranscript.warnings : undefined,
      sourceFormat: parsedTranscript && parsedTranscript.format !== "plain-text" ? "transcript" : "text",
    };
  });
}

/** Attaches or updates a YouTube URL on a transcript draft and recomputes bound passage URLs/warnings. */
export function updateNamedSourceVideoUrl(
  drafts: NamedSourceDraft[],
  sourceId: string,
  videoUrl: string,
): NamedSourceDraft[] {
  return drafts.map((draft) => {
    if (draft.sourceId !== sourceId) return draft;
    const versionId = crypto.randomUUID();
    const trimmed = videoUrl.trim();
    const parsed = parseTranscriptPassages(draft.text, { videoUrl: trimmed || undefined });
    const warnings = [...parsed.warnings];
    if (trimmed && parseYouTubeUrl(trimmed) && !draft.text.trim()) {
      warnings.push(getWebMessages().sources.videoUrlNeedsTranscript);
    }
    const availableCount = parsed.passages.length;
    const selected = defaultSelectedIndices(drafts, sourceId, availableCount);
    return {
      ...draft,
      videoUrl,
      versionId,
      selected,
      extractedPassages: undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      sourceFormat: trimmed || parsed.format !== "plain-text" ? "transcript" : "text",
    };
  });
}

/** Parses an uploaded `.docx`, `.pptx`, `.xlsx`, `.srt`, or `.vtt` file into a NamedSourceDraft. */
export async function parseNamedSourceFile(file: File, existingDrafts: NamedSourceDraft[]): Promise<NamedSourceDraft> {
  const dotIdx = file.name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
  const sourceId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const displayName = file.name.trim().slice(0, 120) || "Uploaded Source";

  if (ext === ".doc" || ext === ".ppt" || ext === ".xls") {
    throw new Error(getWebMessages().sources.legacyOfficeUnsupported(ext, `.${ext.slice(1)}x`));
  }

  if (ext === ".docx" || ext === ".pptx" || ext === ".xlsx") {
    const fmt = ext.slice(1) as OfficeFormat;
    const { MAX_OFFICE_ZIP_BYTES, parseOfficeSource } = await import("../../../../packages/core/src/io/office.js");
    if (file.size > MAX_OFFICE_ZIP_BYTES) throw new Error(getWebMessages().sources.tooLarge);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = parseOfficeSource(bytes, fmt, { fileName: file.name });
    const extractedPassages: NamedSourceParsedPassage[] = parsed.passages.map((p) => ({
      locator: p.locator,
      quote: p.quote,
      sourceKind: "text",
    }));
    const textPreview = extractedPassages.map((p) => `[${p.locator}] ${p.quote}`).join("\n\n").slice(0, MAX_SOURCE_CHARS);
    return {
      sourceId,
      versionId,
      name: displayName,
      text: textPreview || parsed.title,
      selected: defaultSelectedIndices(existingDrafts, sourceId, extractedPassages.length),
      extractedPassages,
      warnings: parsed.warnings.length > 0 ? parsed.warnings : undefined,
      sourceFormat: fmt,
    };
  }

  if (ext === ".srt" || ext === ".vtt" || ext === ".txt" || ext === ".md") {
    if (file.size > MAX_SOURCE_CHARS * 3 + 3) throw new Error(getWebMessages().sources.tooLarge);
    const rawText = (await file.text()).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    if (rawText.length > MAX_SOURCE_CHARS) throw new Error(getWebMessages().sources.tooLarge);
    const parsed = parseTranscriptPassages(rawText);
    return {
      sourceId,
      versionId,
      name: displayName,
      text: rawText,
      selected: defaultSelectedIndices(existingDrafts, sourceId, parsed.passages.length),
      warnings: parsed.warnings.length > 0 ? parsed.warnings : undefined,
      sourceFormat: ext === ".srt" || ext === ".vtt" || parsed.format !== "plain-text" ? "transcript" : "text",
    };
  }

  throw new Error(getWebMessages().sources.unsupportedSourceFile);
}

export function appendNamedSourceFile(drafts: NamedSourceDraft[], file: NamedSourceDraft): NamedSourceDraft[] {
  if (drafts.length >= MAX_NAMED_SOURCES || drafts.some((item) => item.sourceId === file.sourceId)) return drafts;
  const selected = defaultSelectedIndices(drafts, file.sourceId, sourcePassages(file).length);
  return [...drafts, { ...file, selected }];
}

/** Round-robin is explicit coverage, not a relevance or completeness claim. */
export function selectBalancedPassages(drafts: NamedSourceDraft[]): NamedSourceDraft[] {
  const selected = drafts.map(() => [] as number[]);
  const lengths = drafts.map((draft) => sourcePassages(draft).length);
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
  if (drafts.some((draft) => {
    const hasExtracted = Boolean(draft.extractedPassages?.length);
    return (!hasExtracted && (draft.text.length > MAX_SOURCE_CHARS || !draft.text.trim())) || !draft.name.trim();
  })) {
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
      sourceId: draft.sourceId, versionId: draft.versionId, displayName: draft.name.trim().slice(0, 120),
      selectedPassageIds: [...new Set(draft.selected)].sort((a, b) => a - b).map((index) => `${draft.versionId}:${index + 1}`),
      availablePassageCount: sourcePassages(draft).length,
    })),
  };
  task.selectionHash = await computeSourceSelectionHash(task, passages);
  validateSourceTaskInput(task, passages);
  return { task, sourcePassages: passages, prompt: prompt.trim() };
}
