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
  sourceKind: "text" | "web" | "pdf";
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
  /** Pre-extracted structured passages from Office (.docx/.pptx/.xlsx), PDF (.pdf), or timestamped transcripts. */
  extractedPassages?: NamedSourceParsedPassage[];
  /** Non-fatal parser warnings (e.g., missing formula caches, image-only slides, invalid YouTube URL, truncated PDF pages). */
  warnings?: string[];
  /** Origin badge for preflight display. */
  sourceFormat?: "text" | OfficeFormat | "pdf" | "transcript";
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

const EN_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "for", "from", "how",
  "in", "into", "is", "it", "its", "of", "on", "or", "should", "that", "the", "their",
  "these", "this", "to", "was", "we", "what", "when", "where", "which", "who", "why", "with",
]);

function extractRelevanceTerms(text: string): string[] {
  const lower = text.toLowerCase();
  const terms: string[] = [];

  for (const match of lower.matchAll(/[\p{Script=Latin}\p{Script=Cyrillic}0-9]+(?:[-_.][\p{Script=Latin}\p{Script=Cyrillic}0-9]+)*/gu)) {
    const raw = match[0].replace(/^[-_.]+|[-_.]+$/g, "");
    if (!raw || (raw.length < 2 && !/\d/.test(raw)) || EN_STOPWORDS.has(raw)) continue;
    terms.push(raw);
    if (raw.length >= 5) {
      const stem = raw.replace(/(?:ing|tion|ions|ments|ment|ness|ities|ity|ed|es|s)$/, "");
      if (stem.length >= 3 && stem !== raw && !EN_STOPWORDS.has(stem)) {
        terms.push(stem);
      }
    }
  }

  for (const match of lower.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)) {
    const chars = Array.from(match[0]);
    if (chars.length === 1) {
      terms.push(chars[0]);
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        terms.push(chars[i] + chars[i + 1]);
      }
    }
  }

  return terms;
}

/** Parses an uploaded `.pdf`, `.docx`, `.pptx`, `.xlsx`, `.srt`, `.vtt`, `.txt`, or `.md` file into a NamedSourceDraft. */
export async function parseNamedSourceFile(file: File, existingDrafts: NamedSourceDraft[]): Promise<NamedSourceDraft> {
  const dotIdx = file.name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
  const sourceId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const displayName = file.name.trim().slice(0, 120) || "Uploaded Source";

  if (ext === ".doc" || ext === ".ppt" || ext === ".xls") {
    throw new Error(getWebMessages().sources.legacyOfficeUnsupported(ext, `.${ext.slice(1)}x`));
  }

  if (ext === ".pdf") {
    const { MAX_PDF_SOURCE_BYTES, parsePdfSourceBytes } = await import("./pdf-source.js");
    if (file.size > MAX_PDF_SOURCE_BYTES) throw new Error(getWebMessages().sources.tooLarge);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const parsed = await parsePdfSourceBytes(bytes, { fileName: file.name });
    const extractedPassages: NamedSourceParsedPassage[] = parsed.passages.map((p) => ({
      locator: p.locator,
      quote: p.quote,
      sourceKind: "pdf",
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
      sourceFormat: "pdf",
    };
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

export function appendNamedSourceFile(
  drafts: NamedSourceDraft[],
  file: NamedSourceDraft,
  query?: string,
): NamedSourceDraft[] {
  if (drafts.length >= MAX_NAMED_SOURCES || drafts.some((item) => item.sourceId === file.sourceId)) return drafts;
  const passages = sourcePassages(file);
  const remaining = Math.max(
    0,
    24 - drafts.reduce((sum, draft) => sum + new Set(draft.selected).size, 0),
  );
  if (query?.trim() && passages.length > remaining && remaining > 0) {
    const rankedSingle = selectRelevantPassages([{ ...file, selected: [] }], query, remaining);
    return [...drafts, rankedSingle[0]];
  }
  const selected = defaultSelectedIndices(drafts, file.sourceId, passages.length);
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

/**
 * Deterministic BM25 + CJK 2-gram / Latin stem relevance selector across all sources.
 * Preserves per-source diversity (at least 1 passage per non-empty source) and enforces both
 * the 24-passage count cap and the 24,000-character serialized prompt budget.
 */
export function selectRelevantPassages(
  drafts: NamedSourceDraft[],
  query: string,
  maxPassages = 24,
  maxPromptChars = 24_000,
): NamedSourceDraft[] {
  if (drafts.length === 0) return drafts;
  const budget = Math.max(1, Math.min(24, Math.floor(maxPassages)));
  const uniqueQueryTerms = [...new Set(extractRelevanceTerms(query))];
  if (uniqueQueryTerms.length === 0) {
    return selectBalancedPassages(drafts);
  }

  interface CandidatePassage {
    sourceIdx: number;
    passageIdx: number;
    serializedBytes: number;
    score: number;
  }

  const allSourcePassages = drafts.map((draft) => sourcePassages(draft));
  const candidates: CandidatePassage[] = [];
  const docFreq = new Map<string, number>();
  const termCountsList: Array<Map<string, number>> = [];
  const docLengths: number[] = [];

  for (let sIdx = 0; sIdx < allSourcePassages.length; sIdx += 1) {
    const list = allSourcePassages[sIdx];
    for (let pIdx = 0; pIdx < list.length; pIdx += 1) {
      const passage = list[pIdx];
      const text = `${passage.locator ?? ""} ${passage.quote}`;
      const terms = extractRelevanceTerms(text);
      const tf = new Map<string, number>();
      for (const term of terms) {
        tf.set(term, (tf.get(term) ?? 0) + 1);
      }
      for (const qTerm of uniqueQueryTerms) {
        if (tf.has(qTerm)) {
          docFreq.set(qTerm, (docFreq.get(qTerm) ?? 0) + 1);
        }
      }
      termCountsList.push(tf);
      docLengths.push(Math.max(1, terms.length));
      candidates.push({
        sourceIdx: sIdx,
        passageIdx: pIdx,
        serializedBytes: JSON.stringify(passage).length + 1,
        score: 0,
      });
    }
  }

  if (candidates.length === 0) {
    return drafts.map((draft) => ({ ...draft, selected: [] }));
  }

  const totalDocs = candidates.length;
  const avgDocLen = docLengths.reduce((sum, len) => sum + len, 0) / totalDocs;
  const k1 = 1.2;
  const b = 0.75;
  const normalizedPhrase = query.trim().toLowerCase();

  for (let i = 0; i < candidates.length; i += 1) {
    const tfMap = termCountsList[i];
    const dl = docLengths[i];
    let score = 0;
    for (const qTerm of uniqueQueryTerms) {
      const tf = tfMap.get(qTerm) ?? 0;
      if (tf === 0) continue;
      const df = docFreq.get(qTerm) ?? 0;
      const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
      const denom = tf + k1 * (1 - b + b * (dl / avgDocLen));
      score += idf * ((tf * (k1 + 1)) / denom);
    }
    if (normalizedPhrase.length >= 3) {
      const p = allSourcePassages[candidates[i].sourceIdx][candidates[i].passageIdx];
      if (`${p.locator ?? ""} ${p.quote}`.toLowerCase().includes(normalizedPhrase)) {
        score += 2.5;
      }
    }
    candidates[i].score = score;
  }

  const hasAnyRelevantHit = candidates.some((c) => c.score > 0);
  if (!hasAnyRelevantHit) {
    return selectBalancedPassages(drafts);
  }

  const bySource = drafts.map((_, sIdx) =>
    candidates
      .filter((c) => c.sourceIdx === sIdx)
      .sort((a, b) => b.score - a.score || a.passageIdx - b.passageIdx),
  );

  const chosenBySource = drafts.map(() => new Set<number>());
  let chosenCount = 0;
  let usedChars = 2;

  const tryPick = (cand: CandidatePassage): boolean => {
    if (chosenCount >= budget) return false;
    if (chosenBySource[cand.sourceIdx].has(cand.passageIdx)) return false;
    if (usedChars + cand.serializedBytes > maxPromptChars) return false;
    chosenBySource[cand.sourceIdx].add(cand.passageIdx);
    chosenCount += 1;
    usedChars += cand.serializedBytes;
    return true;
  };

  for (let sIdx = 0; sIdx < bySource.length && chosenCount < budget; sIdx += 1) {
    const top = bySource[sIdx][0];
    if (top) tryPick(top);
  }

  const globalSorted = [...candidates].sort(
    (a, b) => b.score - a.score || a.passageIdx - b.passageIdx || a.sourceIdx - b.sourceIdx,
  );
  for (const cand of globalSorted) {
    if (chosenCount >= budget) break;
    tryPick(cand);
  }

  return drafts.map((draft, sIdx) => ({
    ...draft,
    selected: [...chosenBySource[sIdx]].sort((a, b) => a - b),
  }));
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
