import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  richTextToPlainText,
  type EvidenceBinding,
  type EvidenceSourceRef,
  type MindmapSheet,
  type MindmapTopic,
  type TopicCitation,
} from "./document.js";
import { EvidenceBindingSchema } from "./evidence-schema.js";

export type TopicEvidenceStatus = "none" | "unbound" | "bound" | "reviewed" | "stale" | "missing";
export type EvidenceChangeReason = "content" | "citations" | "context";
export interface TopicEvidenceState {
  status: TopicEvidenceStatus;
  reasons: EvidenceChangeReason[];
}

export interface TopicEvidenceHashes {
  contentHash: string;
  citationsHash: string;
  contextHash: string;
}

export interface CreateTopicEvidenceBindingOptions {
  kind: EvidenceBinding["kind"];
  sources?: readonly EvidenceSourceRef[];
  reviewedAt?: string;
}

/** Coverage is a user-selected set of claims, not all diagram headings. */
export function isTopicEvidenceRequired(topic: MindmapTopic): boolean {
  return topic.provenance?.evidenceRequired ?? Boolean(topic.provenance?.citations?.length || topic.provenance?.evidenceBinding);
}

const encoder = new TextEncoder();
const lexical = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const digest = (value: unknown): string => bytesToHex(sha256(encoder.encode(JSON.stringify(value))));

// Deliberately excludes presentation, origin and the binding itself. Title marks
// and canvas rearrangements do not change a claim; its wording, numbers and links do.
function semanticContent(topic: MindmapTopic) {
  return {
    title: richTextToPlainText(topic.title),
    subtitle: topic.subtitle ?? "",
    note: topic.note?.text ?? "",
    properties: (topic.properties ?? []).map((p) => ({ key: p.key, value: p.value, kind: p.kind ?? "text" }))
      .sort((a, b) => lexical(JSON.stringify(a), JSON.stringify(b))),
    labels: [...(topic.labels ?? [])].sort(lexical),
    edgeLabel: topic.edgeLabel ?? "",
    callout: topic.callout ? richTextToPlainText(topic.callout.title) : "",
    equation: topic.equation?.latex ?? "",
    image: topic.image?.resourceId ?? "",
    href: topic.href ? {
      kind: topic.href.kind,
      target: topic.href.target,
      mapId: topic.href.kind === "mapTopic" ? topic.href.mapId : "",
      label: topic.href.label ?? "",
    } : null,
    task: topic.task ? {
      status: topic.task.status,
      owner: topic.task.owner ?? "",
      priority: topic.task.priority ?? null,
      startDate: topic.task.startDate ?? "",
      dueDate: topic.task.dueDate ?? "",
      progress: topic.task.progress ?? null,
    } : null,
  };
}

function citationRecord(c: TopicCitation) {
  return {
    id: c.id, sourceName: c.sourceName, sourceKind: c.sourceKind,
    locator: c.locator ?? "", quote: c.quote ?? "", url: c.url ?? "",
    page: c.page ?? null, paragraph: c.paragraph ?? null,
    firstLine: c.firstLine ?? null, lastLine: c.lastLine ?? null,
  };
}

interface SemanticSubtree {
  id: string;
  content: ReturnType<typeof semanticContent>;
  children: SemanticSubtree[];
}

function semanticSubtree(topic: MindmapTopic): SemanticSubtree {
  return { id: topic.id, content: semanticContent(topic), children: topic.children.map(semanticSubtree) };
}

interface IndexedTopic {
  topic: MindmapTopic;
  parentId: string | null;
  rootKind: "tree" | "floating" | "summary";
  summaryId?: string;
}

function indexTopics(sheet: MindmapSheet): Map<string, IndexedTopic> {
  const index = new Map<string, IndexedTopic>();
  const visit = (topic: MindmapTopic, parentId: string | null, rootKind: IndexedTopic["rootKind"], summaryId?: string) => {
    index.set(topic.id, { topic, parentId, rootKind, summaryId });
    topic.children.forEach((child) => visit(child, topic.id, rootKind, summaryId));
  };
  visit(sheet.rootTopic, null, "tree");
  sheet.floatingTopics.forEach((topic) => visit(topic, null, "floating"));
  sheet.summaries.forEach((summary) => visit(summary.topic, summary.parentId, "summary", summary.id));
  return index;
}

function currentHashes(sheet: MindmapSheet, index: Map<string, IndexedTopic>, entry: IndexedTopic, sources: readonly EvidenceSourceRef[]): TopicEvidenceHashes {
  const ancestors: Array<{ id: string; content: ReturnType<typeof semanticContent> }> = [];
  const visited = new Set([entry.topic.id]);
  let parentId = entry.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = index.get(parentId);
    if (!parent) break;
    ancestors.push({ id: parentId, content: semanticContent(parent.topic) });
    parentId = parent.parentId;
  }
  const relationships = sheet.relationships
    .filter((r) => r.fromId === entry.topic.id || r.toId === entry.topic.id)
    .map((r) => ({
      fromId: r.fromId, toId: r.toId, title: r.title ?? "", semanticKind: r.semanticKind ?? "relates", arrow: r.arrow ?? "end",
      // Changing the other end's claim can change the meaning of support/contradiction.
      counterpart: (() => {
        const other = index.get(r.fromId === entry.topic.id ? r.toId : r.fromId)?.topic;
        return other ? semanticContent(other) : null;
      })(),
    }))
    .sort((a, b) => lexical(JSON.stringify(a), JSON.stringify(b)));
  const summary = entry.summaryId ? sheet.summaries.find((s) => s.id === entry.summaryId) : undefined;
  const summaryParent = summary ? index.get(summary.parentId)?.topic : undefined;
  return {
    contentHash: digest({ version: 1, claim: semanticContent(entry.topic) }),
    citationsHash: digest({
      version: 1,
      citations: (entry.topic.provenance?.citations ?? []).map(citationRecord)
        .sort((a, b) => lexical(JSON.stringify(a), JSON.stringify(b))),
      sources: sources.map((s) => ({ citationId: s.citationId, sourceId: s.sourceId, versionId: s.versionId, passageId: s.passageId }))
        .sort((a, b) => lexical(JSON.stringify(a), JSON.stringify(b))),
    }),
    contextHash: digest({
      version: 1, sheetId: sheet.id, topicId: entry.topic.id,
      rootKind: entry.rootKind, ancestors, relationships,
      summary: summary ? {
        parentId: summary.parentId,
        covered: summaryParent?.children.slice(summary.startIndex, summary.endIndex + 1)
          .map(semanticSubtree) ?? [],
      } : null,
    }),
  };
}

/**
 * Creates a synchronous checkpoint from one captured sheet. Call after canonical
 * citations have been applied. This does not decide whether evidence supports a
 * claim. `reviewed` is reserved for an explicit user action, never model output.
 * No await occurs between capture and hashing; async callers must compare their
 * captured version with the latest sheet before committing this result.
 */
export function createTopicEvidenceBinding(
  sheet: MindmapSheet,
  topicId: string,
  options: CreateTopicEvidenceBindingOptions,
): EvidenceBinding | null {
  const index = indexTopics(sheet);
  const entry = index.get(topicId);
  if (!entry?.topic.provenance?.citations?.length) return null;
  const citations = entry.topic.provenance.citations;
  const citationIds = new Set(citations.map((c) => c.id));
  if (citationIds.size !== citations.length) return null;
  // Explicit review retains known passage identities, without claiming that the
  // original file is still present or has been checked for external updates.
  const sources = [...(options.sources ?? entry.topic.provenance.evidenceBinding?.sources?.filter((s) => citationIds.has(s.citationId)) ?? [])];
  if (sources.some((source) => !citationIds.has(source.citationId) || source.passageId !== source.citationId)) return null;
  const binding = {
    version: 1 as const,
    ...currentHashes(sheet, index, entry, sources),
    kind: options.kind,
    ...(sources.length ? { sources } : {}),
    ...(options.kind === "reviewed" ? { reviewedAt: options.reviewedAt ?? new Date().toISOString() } : {}),
  };
  const parsed = EvidenceBindingSchema.safeParse(binding);
  return parsed.success ? parsed.data : null;
}

/**
 * Derives freshness without mutating provenance, so undo, peers and old-file
 * round trips cannot preserve a sticky "verified" flag after substantive edits.
 * `bound` and `reviewed` only describe unchanged captured content, not truth.
 */
function stateForEntry(sheet: MindmapSheet, index: Map<string, IndexedTopic>, entry: IndexedTopic | undefined): TopicEvidenceState {
  if (!entry) return { status: "missing", reasons: [] };
  const provenance = entry.topic.provenance;
  const binding = provenance?.evidenceBinding;
  if (!binding) return { status: provenance?.citations?.length ? "unbound" : "none", reasons: [] };
  const parsed = EvidenceBindingSchema.safeParse(binding);
  if (!parsed.success) return { status: "unbound", reasons: [] };
  const hashes = currentHashes(sheet, index, entry, parsed.data.sources ?? []);
  const reasons: EvidenceChangeReason[] = [];
  if (hashes.contentHash !== binding.contentHash) reasons.push("content");
  if (hashes.citationsHash !== binding.citationsHash) reasons.push("citations");
  if (hashes.contextHash !== binding.contextHash) reasons.push("context");
  if (reasons.length) return { status: "stale", reasons };
  if (!provenance?.citations?.length) return { status: "none", reasons: [] };
  return { status: binding.kind === "reviewed" ? "reviewed" : "bound", reasons: [] };
}

export function getTopicEvidenceState(sheet: MindmapSheet, topicId: string): TopicEvidenceState {
  const index = indexTopics(sheet);
  return stateForEntry(sheet, index, index.get(topicId));
}

/** Current semantic identity, including uncited claims, for review preconditions. */
export function getTopicEvidenceHashes(sheet: MindmapSheet, topicId: string): TopicEvidenceHashes | null {
  const index = indexTopics(sheet);
  const entry = index.get(topicId);
  return entry ? currentHashes(sheet, index, entry, entry.topic.provenance?.evidenceBinding?.sources ?? []) : null;
}

/** Build the topology once for coverage/exports; memoize against an immutable sheet. */
export function getSheetEvidenceStates(sheet: MindmapSheet): Map<string, TopicEvidenceState> {
  const index = indexTopics(sheet);
  return new Map([...index].map(([id, entry]) => [id, stateForEntry(sheet, index, entry)]));
}
