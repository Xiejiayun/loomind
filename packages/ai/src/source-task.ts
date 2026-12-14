import { TopicCitationSchema, type TopicCitation } from "@loomind/core";
import { normalizeUrlKeyForCitationCheck } from "./citation-url.js";
import type { AiContextSnapshot, AiSourcePassageInput } from "./protocol.js";

export type AiSourceMode = "sources_only" | "sources_plus_web";
export type AiSourceTaskContinuation = "clarify" | "outline" | "retry" | "edit" | "pitch";
export interface AiSourceTaskSource {
  sourceId: string;
  versionId: string;
  displayName: string;
  selectedPassageIds: string[];
  availablePassageCount: number;
}
/** Metadata only. The selected original passages travel in request.sourcePassages. */
export interface AiSourceTaskInput {
  version: 1;
  taskId: string;
  mapId: string;
  mode: AiSourceMode;
  selectionHash: string;
  sources: AiSourceTaskSource[];
  continuationToken?: string;
}
export interface AiSourceTaskReceipt {
  taskId: string;
  selectionHash: string;
  continuationToken: string;
  expiresAt: string;
}
export type SourceTaskErrorCode = "SOURCE_BUDGET_EXCEEDED" | "SOURCE_TASK_RESTORE_REQUIRED" | "SOURCE_MODE_CONFLICT" | "SOURCE_TASK_INVALID";
export class SourceTaskError extends Error {
  constructor(public readonly code: SourceTaskErrorCode, message: string) {
    super(message);
    this.name = "SourceTaskError";
  }
}
export const SOURCE_TASK_LIMITS = {
  passages: 24, quoteChars: 800, sourceNameChars: 120, locatorChars: 80,
  idChars: 64, urlChars: 2048, promptChars: 24_000, requestBytes: 128 * 1024,
} as const;
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
function invalid(message: string): never { throw new SourceTaskError("SOURCE_TASK_INVALID", message); }
function bounded(value: unknown, max: number, label: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) invalid(`Missing ${label}.`);
  if (value.length > max) throw new SourceTaskError("SOURCE_BUDGET_EXCEEDED", `${label} exceeds ${max} characters.`);
}
export function prepareSourcePassages(input: readonly unknown[] = []): AiSourcePassageInput[] {
  const clip = (value: unknown, limit: number) => typeof value === "string"
    ? value.trim().slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") : "";
  const ids = new Set<string>();
  const passages: AiSourcePassageInput[] = [];
  for (const item of input.filter(record).slice(0, SOURCE_TASK_LIMITS.passages)) {
    const sourceName = clip(item.sourceName, SOURCE_TASK_LIMITS.sourceNameChars);
    const quote = clip(item.quote, SOURCE_TASK_LIMITS.quoteChars);
    if (!sourceName || !quote) continue;
    const id = clip(item.id, SOURCE_TASK_LIMITS.idChars) || `src-${passages.length + 1}`;
    if (ids.has(id)) invalid("Duplicate passage ID.");
    ids.add(id);
    const sourceKind = item.sourceKind === "pdf" || item.sourceKind === "web" ? item.sourceKind : "text";
    const locator = clip(item.locator, SOURCE_TASK_LIMITS.locatorChars);
    const url = typeof item.url === "string" && /^https?:\/\//i.test(item.url.trim()) && item.url.trim().length <= SOURCE_TASK_LIMITS.urlChars
      ? item.url.trim() : undefined;
    passages.push({ id, sourceName, sourceKind, quote, ...(locator ? { locator } : {}), ...(url ? { url } : {}) });
  }
  const lengths = passages.map((item) => JSON.stringify(item).length + 1);
  for (let count = passages.length; count > 0; count--) {
    const indices = Array.from({ length: count }, (_, index) => Math.round(index * (passages.length - 1) / Math.max(1, count - 1)));
    if (indices.reduce((sum, index) => sum + lengths[index], 1) <= SOURCE_TASK_LIMITS.promptChars) {
      return indices.map((index) => passages[index]);
    }
  }
  return [];
}

function quoteExcerpt(quote: string): string {
  if (quote.length <= 600) return quote;
  let end = 600;
  // Keep the visible excerpt contiguous without breaking an English word or surrogate pair.
  if (/[\p{L}\p{N}]/u.test(quote[end - 1]) && /[\p{L}\p{N}]/u.test(quote[end])) {
    const boundary = quote.slice(0, end).search(/\s+\S*$/u);
    if (boundary > 0) end = boundary;
  }
  if (/[\uD800-\uDBFF]/.test(quote[end - 1])) end--;
  return quote.slice(0, end).trimEnd();
}

/** Strict validation: never slice selected evidence or silently drop a record. */
export function validateSourceTaskInput(task: unknown, passages: unknown): asserts task is AiSourceTaskInput {
  if (!record(task) || task.version !== 1) invalid("Unsupported source task.");
  bounded(task.taskId, 64, "task ID");
  if (!/^[A-Za-z0-9_-]+$/.test(task.taskId)) invalid("Invalid task ID.");
  bounded(task.mapId, 120, "map ID");
  if (task.mode !== "sources_only" && task.mode !== "sources_plus_web") invalid("Invalid source mode.");
  if (typeof task.selectionHash !== "string" || !/^[a-f0-9]{64}$/.test(task.selectionHash)) invalid("Invalid selection hash.");
  if (task.continuationToken !== undefined) bounded(task.continuationToken, 4096, "continuation token");
  if (!Array.isArray(passages) || passages.length === 0) {
    throw new SourceTaskError("SOURCE_TASK_RESTORE_REQUIRED", "Restore the selected original passages before continuing.");
  }
  if (passages.length > SOURCE_TASK_LIMITS.passages || JSON.stringify(passages).length > SOURCE_TASK_LIMITS.promptChars) {
    throw new SourceTaskError("SOURCE_BUDGET_EXCEEDED", "Selected passages exceed the source budget. Choose fewer passages.");
  }
  const passageById = new Map<string, Record<string, unknown>>();
  for (const passage of passages) {
    if (!record(passage)) invalid("Invalid source passage.");
    if (Object.keys(passage).some((key) => !["id", "sourceName", "sourceKind", "locator", "quote", "url"].includes(key))) invalid("Unexpected source passage field.");
    bounded(passage.id, 64, "passage ID");
    bounded(passage.sourceName, 120, "source name");
    bounded(passage.quote, 800, "passage quote");
    if (passageById.has(passage.id)) invalid("Duplicate passage ID.");
    if (!["pdf", "web", "text"].includes(String(passage.sourceKind))) invalid("Invalid source kind.");
    if (passage.locator !== undefined) bounded(passage.locator, 80, "source locator");
    if (passage.url !== undefined) {
      bounded(passage.url, 2048, "source URL");
      try { if (!["https:", "http:"].includes(new URL(passage.url).protocol)) invalid("Invalid source URL."); }
      catch { invalid("Invalid source URL."); }
    }
    passageById.set(passage.id, passage);
  }
  if (!Array.isArray(task.sources) || task.sources.length === 0 || task.sources.length > 24) invalid("Invalid selected sources.");
  const sourceIds = new Set<string>();
  const selectedIds = new Set<string>();
  for (const source of task.sources) {
    if (!record(source)) invalid("Invalid selected source.");
    bounded(source.sourceId, 64, "source ID");
    bounded(source.versionId, 64, "source version ID");
    bounded(source.displayName, 120, "source display name");
    if (sourceIds.has(source.sourceId)) invalid("Duplicate source ID.");
    sourceIds.add(source.sourceId);
    if (!Array.isArray(source.selectedPassageIds) ||
        !Number.isSafeInteger(source.availablePassageCount) || (source.availablePassageCount as number) < source.selectedPassageIds.length) invalid("Invalid source coverage.");
    for (const id of source.selectedPassageIds) {
      if (typeof id !== "string" || selectedIds.has(id) || !passageById.has(id)) invalid("Selected passage identity mismatch.");
      if (passageById.get(id)!.sourceName !== source.displayName) invalid("Selected passage source name mismatch.");
      selectedIds.add(id);
    }
  }
  if (selectedIds.size !== passageById.size) invalid("Every passage must belong to one selected source.");
}

/** Stable over transport/source ordering; excludes credentials and task/map identity. */
export async function computeSourceSelectionHash(task: Pick<AiSourceTaskInput, "mode" | "sources">, passages: readonly AiSourcePassageInput[]): Promise<string> {
  const stable = {
    version: 1, mode: task.mode,
    sources: task.sources.map((s) => ({ sourceId: s.sourceId, versionId: s.versionId, displayName: s.displayName,
      selectedPassageIds: [...s.selectedPassageIds].sort(), availablePassageCount: s.availablePassageCount,
    })).sort((a, b) => a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0),
    passages: passages.map((p) => ({ id: p.id, sourceName: p.sourceName, sourceKind: p.sourceKind,
      locator: p.locator ?? null, quote: p.quote, url: p.url ?? null,
    })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  };
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(stable)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function validateSourceTaskRequestBudget(request: unknown): void {
  if (new TextEncoder().encode(JSON.stringify(request)).byteLength > SOURCE_TASK_LIMITS.requestBytes) {
    throw new SourceTaskError("SOURCE_BUDGET_EXCEEDED", "AI request exceeds 128 KiB. Reduce the selected content or edit context.");
  }
}

/** Private citations are identities, never model-authored quotations or locators. */
export function resolveTaskCitations(
  candidates: unknown, passages: readonly AiSourcePassageInput[], allowedSearchUrls: readonly string[] = [],
  stats?: { stripped: number; restored: number },
): TopicCitation[] {
  if (!Array.isArray(candidates)) return [];
  const byId = new Map(passages.map((p) => [p.id, p]));
  const urls = new Set(allowedSearchUrls.map(normalizeUrlKeyForCitationCheck).filter((key) => key !== null));
  const seen = new Set<string>();
  const result: TopicCitation[] = [];
  for (const candidate of candidates) {
    const id = typeof candidate === "string" ? candidate : record(candidate) && typeof candidate.id === "string" ? candidate.id : undefined;
    const canonical = id ? byId.get(id) : undefined;
    const link = !canonical && record(candidate) && (candidate.sourceKind === "search" || candidate.sourceKind === "web") &&
      typeof candidate.url === "string" ? normalizeUrlKeyForCitationCheck(candidate.url) : null;
    const value = canonical ?? (link && urls.has(link) && record(candidate)
      ? { id, sourceKind: candidate.sourceKind, sourceName: candidate.sourceName, url: candidate.url } : undefined);
    const parsed = TopicCitationSchema.safeParse(value);
    if (!parsed.success || seen.has(parsed.data.id) || result.length >= 12) {
      if (stats) stats.stripped++;
      continue;
    }
    if (stats && record(candidate) && (Object.keys(candidate).length !== Object.keys(parsed.data).length ||
      Object.entries(parsed.data).some(([key, field]) => candidate[key] !== field))) stats.restored++;
    seen.add(parsed.data.id);
    result.push(parsed.data);
  }
  return result;
}

/** Applies the same resolver before every preview/final/command boundary. */
export function resolveTaskCitationsInValue<T>(
  value: T, passages: readonly AiSourcePassageInput[], allowedSearchUrls: readonly string[] = [],
  stats?: { stripped: number; restored: number },
  scope: "selected" | "pitch-with-map" = "selected",
): T {
  const byId = new Map(passages.map((p) => [p.id, p]));
  const walk = (item: unknown, depth: number): unknown => {
    if (depth > 32) return undefined;
    if (Array.isArray(item)) return item.map((child) => walk(child, depth + 1)).filter((child) => child !== undefined);
    if (!record(item)) return item;
    if (scope === "selected" && item.kind === "quote" && !byId.has(String(item.citationId))) return undefined;
    const copy: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(item)) {
      if (key !== "citations" && key !== "passageIds" && key !== "sourceCitations") copy[key] = walk(val, depth + 1);
    }
    if (Array.isArray(item.citations) || Array.isArray(item.passageIds)) {
      const ids = Array.isArray(item.passageIds) ? item.passageIds : [];
      const citations = Array.isArray(item.citations) ? item.citations : [];
      const resolved = resolveTaskCitations([...ids, ...citations], passages, allowedSearchUrls, stats);
      if (!resolved.length && item.kind === "setProvenance" && item.origin === "source") return undefined;
      copy.citations = resolved;
      if (!resolved.length && (item.origin === "source" || item.origin === undefined)) copy.origin = "ai";
    } else if (item.origin === "source") {
      if (item.kind === "setProvenance") return undefined;
      copy.origin = "ai";
    }
    if (typeof item.citationId === "string") {
      const p = byId.get(item.citationId);
      if (!p && scope === "selected") { delete copy.citationId; delete copy.locator; }
      if (p) {
        if (p.locator) copy.locator = p.locator; else delete copy.locator;
        if (item.kind === "quote") {
          copy.verbatim = quoteExcerpt(p.quote); copy.attribution = p.sourceName;
          if (p.quote.length > 600) copy.isExcerpt = true; else delete copy.isExcerpt;
        }
      }
    }
    if (scope === "selected" && item.epistemic === "source" && Array.isArray(copy.sourceRefs) &&
        !copy.sourceRefs.some((ref) => record(ref) && typeof ref.citationId === "string" && byId.has(ref.citationId))) copy.epistemic = "synthesis";
    if (typeof item.slideId === "string" && Array.isArray(copy.blocks)) {
      const citationIds = new Set<string>();
      const collect = (child: unknown): void => {
        if (Array.isArray(child)) { child.forEach(collect); return; }
        if (!record(child)) return;
        if (typeof child.citationId === "string" && byId.has(child.citationId)) citationIds.add(child.citationId);
        Object.values(child).forEach(collect);
      };
      collect(copy.blocks); collect(copy.footerTakeaway);
      if (citationIds.size > 12) throw new SourceTaskError("SOURCE_BUDGET_EXCEEDED", "A presentation slide can retain at most 12 original source passages.");
      if (citationIds.size) copy.sourceCitations = resolveTaskCitations([...citationIds], passages);
    }
    return copy;
  };
  return walk(value, 0) as T;
}

/** Old slide prose remains editing context; old speaker evidence never becomes selected material. */
export function isolateSourceTaskSlide<T>(slide: T, passages: readonly AiSourcePassageInput[]): T {
  const resolved = resolveTaskCitationsInValue(slide, passages);
  if (!record(resolved)) return resolved;
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(clean);
    if (!record(value)) return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !["speakerNotes", "groundingWarning", "groundingWarnings", "placeholderPrompt"].includes(key))
      .map(([key, child]) => [key, clean(child)]));
  };
  return { ...clean(resolved) as T, speakerNotes: { talkingPoints: [], caveatsAndSources: [] } };
}

export function sourceTaskEvidenceRefs(task: AiSourceTaskInput, citations: readonly TopicCitation[]) {
  return citations.flatMap((citation) => {
    const source = task.sources.find((s) => s.selectedPassageIds.includes(citation.id));
    return source ? [{ citationId: citation.id, sourceId: source.sourceId, versionId: source.versionId, passageId: citation.id }] : [];
  });
}

/** Notes, quotes, provenance and unrelated branches are not selected evidence. */
export function isolateSourceTaskOutline(outline: unknown, targetTopicId?: string): unknown {
  const find = (initial: unknown): Record<string, unknown> | undefined => {
    const stack = [initial];
    for (let visited = 0; stack.length && visited < 1000; visited++) {
      const node = stack.pop();
      if (!record(node)) continue;
      if (!targetTopicId || node.id === targetTopicId) return node;
      if (Array.isArray(node.children)) stack.push(...node.children);
    }
    return undefined;
  };
  let count = 0;
  const clean = (node: unknown, depth: number): unknown => {
    if (!record(node) || depth > 12 || ++count > 120) return undefined;
    return { id: node.id, title: node.title, ...(typeof node.subtitle === "string" ? { subtitle: node.subtitle } : {}),
      ...(typeof node.structure === "string" ? { structure: node.structure } : {}),
      ...(typeof node.side === "string" ? { side: node.side } : {}),
      ...(Array.isArray(node.children) ? { children: node.children.map((c) => clean(c, depth + 1)).filter(Boolean) } : {}),
    };
  };
  return clean(find(outline), 0);
}

export function isolateSourceTaskContext(context: AiContextSnapshot, targetTopicId?: string): AiContextSnapshot | undefined {
  const outline = isolateSourceTaskOutline(context.outline, targetTopicId) as AiContextSnapshot["outline"] | undefined;
  if (!outline) return undefined;
  return {
    sheetId: context.sheetId, structure: context.structure, direction: context.direction,
    branchOrder: context.branchOrder, paletteId: context.paletteId,
    activeTopicId: targetTopicId ?? context.activeTopicId, selectedTopicIds: [], outline, truncated: true,
  };
}
