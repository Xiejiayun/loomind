import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  richTextToPlainText,
  type InlineAsset,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapTaskStatus,
  type MindmapTopic,
  type RelationshipSemanticKind,
  type SheetIntentProfile,
  type TopicPropertyKind,
} from "../model/document.js";
import { collectAllTopics } from "../model/invariants.js";
import { canonicalJson } from "../model/schema.js";
import { getSheetEvidenceStates, isTopicEvidenceRequired } from "../model/evidence.js";
import { collectPitchSlideGrounding, collectPitchSlideSourceTopicIds, getPitchGroundedTextEntries, limitPitchGroundingWarnings } from "./grounding.js";
import type { PitchDeckV2, QuadrantPosition, SlideChartSeries, SlideSourceRef } from "./schema.js";

// ============================================================================
// Stage 0 Deterministic Mindmap Signal Extractor (@loomind/core, 0ms, offline)
// ============================================================================

export type SignalDensity = "sparse" | "moderate" | "rich";

export interface PitchBranchSignal {
  topicId: string;
  title: string;
  subtitle?: string;
  structure?: MindmapStructure;
  subtreeSize: number;
  directChildCount: number;
  leafCount: number;
  maxDepth: number;
  hasNote: boolean;
  noteWordCount: number;
  noteExcerpt?: string;
  hasImage: boolean;
  imageResourceId?: string;
  descendantImageCount: number;
  hasCallout: boolean;
  calloutText?: string;
  labels: string[];
  propertyKeys: string[];
  numericPropertyCount: number;
  taskCount: number;
  blockedTaskCount: number;
  datedTaskCount: number;
  citationCount: number;
  relationshipCount: number;
  summaryTexts: string[];
  boundaryTitles: string[];
  contentHash: string;
}

export interface PitchSummarySignal {
  id: string;
  parentId: string;
  coveredTopicIds: string[];
  coveredTitles: string[];
  summaryTopicId: string;
  text: string;
  childrenTexts: string[];
}

export interface PitchBoundarySignal {
  id: string;
  title?: string;
  shape: string;
  coveredTopicIds: string[];
}

export interface PitchRelationshipSignal {
  id: string;
  fromId: string;
  fromTitle: string;
  toId: string;
  toTitle: string;
  semanticKind: RelationshipSemanticKind;
  title?: string;
}

export interface PitchComparablePropertyGroup {
  parentId: string;
  parentTitle: string;
  keys: string[];
  keyKinds: Record<string, TopicPropertyKind>;
  rows: Array<{
    topicId: string;
    title: string;
    values: Record<string, string>;
  }>;
}

export interface PitchTaskMilestone {
  topicId: string;
  title: string;
  branchId: string;
  status: MindmapTaskStatus;
  priority?: 1 | 2 | 3 | 4;
  owner?: string;
  startDate?: string;
  dueDate?: string;
  progress?: number;
}

export interface PitchTaskRollup {
  total: number;
  byStatus: Record<MindmapTaskStatus, number>;
  byPriority: Record<1 | 2 | 3 | 4, number>;
  blockedItems: PitchTaskMilestone[];
  datedMilestones: PitchTaskMilestone[];
  averageProgress?: number;
}

export interface PitchCalloutSignal {
  topicId: string;
  topicTitle: string;
  branchId: string;
  calloutId: string;
  text: string;
}

export interface PitchCitationSignal {
  topicId: string;
  topicTitle: string;
  citationId: string;
  sourceName: string;
  sourceKind: "pdf" | "web" | "text" | "search";
  locator?: string;
  quote?: string;
  url?: string;
}

export interface PitchImageSignal {
  topicId: string;
  topicTitle: string;
  branchId: string;
  depth: number;
  resourceId: string;
  width: number;
  height: number;
  hasExternalUrl: boolean;
  sourceUrl?: string;
  alt?: string;
}

export type PitchGapKind = "thin_branch" | "blocked_work" | "unresolved_conflict" | "missing_metrics";

export interface PitchGapSignal {
  kind: PitchGapKind;
  severity: "info" | "warn";
  topicIds: string[];
  summary: string;
  promptHint: string;
}

export interface PitchTopicBrief {
  topicId: string;
  parentId: string | null;
  branchId: string;
  depth: number;
  title: string;
  subtitle?: string;
  edgeLabel?: string;
  structure?: MindmapStructure;
  labels?: string[];
  calloutText?: string;
  noteExcerpt?: string;
  properties?: Array<{ key: string; value: string; kind?: TopicPropertyKind }>;
  task?: {
    status: MindmapTaskStatus;
    priority?: 1 | 2 | 3 | 4;
    owner?: string;
    startDate?: string;
    dueDate?: string;
    progress?: number;
  };
  citationCount: number;
  hasImage: boolean;
  imageResourceId?: string;
  contentHash: string;
}

export interface PitchKpiCandidate {
  id: string;
  label: string;
  value: string;
  numericValue: number;
  unit?: string;
  delta?: string;
  sample?: string;
  branchId: string;
  topicId: string;
  sourceRefs: SlideSourceRef[];
}

export interface PitchChartCandidate {
  id: string;
  parentId: string;
  parentTitle: string;
  branchId: string;
  chartType: "bar" | "col" | "line" | "doughnut";
  title: string;
  unit?: string;
  categories: string[];
  series: SlideChartSeries[];
  sampleNote: string;
  sourceRefs: SlideSourceRef[];
}

export interface PitchQuadrantCandidateItem {
  topicId: string;
  label: string;
  quadrant: QuadrantPosition;
  xValue?: number;
  yValue?: number;
  rationale: string;
  sourceRefs: SlideSourceRef[];
}

export interface PitchQuadrantCandidate {
  id: string;
  parentId: string;
  parentTitle: string;
  branchId: string;
  xAxis: [string, string];
  yAxis: [string, string];
  quadrantLabels: [string, string, string, string];
  items: PitchQuadrantCandidateItem[];
  sourceRefs: SlideSourceRef[];
}

export interface PitchVerbatimQuoteSignal {
  topicId: string;
  topicTitle: string;
  branchId: string;
  citationId: string;
  verbatim: string;
  attribution: string;
  locator?: string;
  url?: string;
}

export interface PitchEquationSignal {
  topicId: string;
  topicTitle: string;
  branchId: string;
  latex: string;
}

export interface PitchSignalDigest {
  sheetId: string;
  sheetTitle: string;
  rootTopicId: string;
  rootTitle: string;
  rootSubtitle?: string;
  structure: MindmapStructure;
  intent?: SheetIntentProfile;
  topology: {
    nodeCount: number;
    maxDepth: number;
    branchCount: number;
    floatingCount: number;
    imbalanceRatio: number;
    signalDensity: SignalDensity;
    notesCount: number;
    propertiesCount: number;
    citationsCount: number;
    tasksCount: number;
  };
  branches: PitchBranchSignal[];
  summaries: PitchSummarySignal[];
  boundaries: PitchBoundarySignal[];
  relationships: PitchRelationshipSignal[];
  comparableProperties: PitchComparablePropertyGroup[];
  kpiCandidates: PitchKpiCandidate[];
  chartCandidates: PitchChartCandidate[];
  quadrantCandidates: PitchQuadrantCandidate[];
  verbatimQuotes: PitchVerbatimQuoteSignal[];
  equations: PitchEquationSignal[];
  tasks: PitchTaskRollup;
  callouts: PitchCalloutSignal[];
  labels: Record<string, number>;
  citations: PitchCitationSignal[];
  images: PitchImageSignal[];
  gaps: PitchGapSignal[];
  topicHashes: Record<string, string>;
  topicBriefs: PitchTopicBrief[];
}

const utf8Encoder = new TextEncoder();

export function stripPitchMarkdownNoise(raw: string, preserveLinkUrl = true): string {
  return raw
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, preserveLinkUrl ? "$1 ($2)" : "$1")
    .replace(/(^|[^\w])(__|\*\*|~~|`)([^`]+?)\2(?=$|[^\w])/g, "$1$3")
    .replace(/(^|[^\w])([*_])([^\s*](?:[^*]*?[^\s*])?)\2(?=$|[^\w])/g, "$1$3")
    .replace(/[*`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function countWordsOrChars(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  const cjk = (clean.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) ?? []).length;
  const latinWords = clean
    .replace(/[\u3400-\u9FFF\uF900-\uFAFF]/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  return cjk + latinWords;
}

function hashPitchPayload(payload: unknown): string {
  return `v2:${bytesToHex(sha256(utf8Encoder.encode(JSON.stringify(payload)))).slice(0, 12)}`;
}

function topicContentForHash(topic: MindmapTopic) {
  return {
    t: richTextToPlainText(topic.title),
    sub: topic.subtitle ?? "",
    st: topic.structure ?? "",
    el: topic.edgeLabel ?? "",
    lbl: topic.labels ?? [],
    task: topic.task ?? null,
    props: topic.properties ?? [],
    co: topic.callout ? richTextToPlainText(topic.callout.title) : "",
    note: topic.note?.text ?? "",
    eq: topic.equation?.latex ?? "",
    img: topic.image?.resourceId ?? "",
    cit: (topic.provenance?.citations ?? []).map((c) => ({
      id: c.id,
      s: c.sourceName,
      k: c.sourceKind,
      l: c.locator ?? "",
      q: c.quote ?? "",
      u: c.url ?? "",
      p: c.page,
      paragraph: c.paragraph,
      firstLine: c.firstLine,
      lastLine: c.lastLine,
    })),
  };
}

function hashTopicForest(
  roots: MindmapTopic[],
  contexts?: Map<string, unknown>,
  pureHashes?: Record<string, string>,
  topicHashCache?: WeakMap<MindmapTopic, string>,
): Record<string, string> {
  const hashes: Record<string, string> = Object.create(null);

  if (!contexts && topicHashCache) {
    const visitCached = (topic: MindmapTopic): string => {
      const cached = topicHashCache.get(topic);
      if (cached !== undefined) {
        const kids = topic.children;
        for (let i = 0; i < kids.length; i++) visitCached(kids[i]);
        return hashes[topic.id] = cached;
      }
      const children = topic.children.map((child) => [child.id, visitCached(child)]);
      const hash = hashPitchPayload({
        ...topicContentForHash(topic), children,
      });
      topicHashCache.set(topic, hash);
      return hashes[topic.id] = hash;
    };
    for (const root of roots) visitCached(root);
    return hashes;
  }

  const visit = (topic: MindmapTopic): string => {
    // Hash each node once, after its children; never serialize a whole subtree.
    const children = topic.children.map((child) => [child.id, visit(child)]);
    const context = contexts?.get(topic.id);
    if (context === undefined && pureHashes && topic.children.every((c) => hashes[c.id] === pureHashes[c.id]) && Object.hasOwn(pureHashes, topic.id)) {
      // Only reuse pure hash when caller opted into cached incremental path (topicHashCache provided)
      if (topicHashCache) return hashes[topic.id] = pureHashes[topic.id];
    }
    return hashes[topic.id] = hashPitchPayload({
      ...topicContentForHash(topic), children, ...(context === undefined ? {} : { context }),
    });
  };
  for (const root of roots) visit(root);
  return hashes;
}

/** Hashes a topic's semantic subtree, including ordered child identities. */
export function computeTopicHash(topic: MindmapTopic): string {
  return hashTopicForest([topic])[topic.id];
}

export interface PitchTopicHashCache {
  /** WeakMap of pure topic subtree hashes for immutable MindmapTopic references (e.g. editor store snapshots). */
  pureTopics: WeakMap<MindmapTopic, string>;
  /** WeakMap of contextual sheet hashes for immutable MindmapSheet references. */
  sheets: WeakMap<MindmapSheet, Record<string, string>>;
}

export function createPitchTopicHashCache(): PitchTopicHashCache {
  return {
    pureTopics: new WeakMap(),
    sheets: new WeakMap(),
  };
}

/**
 * Computes all source fingerprints in O(topics + source text + metadata).
 * Sheet-aware hashes additionally track summary scope and global interpretation;
 * pure presentation styling and collapse/position state do not affect freshness.
 * Pass an optional `cache` (from `createPitchTopicHashCache()`) when inputs are immutable
 * store snapshots so unchanged subtrees and sheets are reused in O(1) without rehashing.
 */
export function computePitchTopicHashes(
  sheet: MindmapSheet,
  cache?: PitchTopicHashCache,
): Record<string, string> {
  if (cache) {
    const cachedSheet = cache.sheets.get(sheet);
    if (cachedSheet) return cachedSheet;
  }
  const roots = [sheet.rootTopic, ...sheet.floatingTopics, ...sheet.summaries.map((summary) => summary.topic)];
  const pureHashes = hashTopicForest(roots, undefined, undefined, cache?.pureTopics);
  const topics = collectAllTopics(sheet);
  const contexts = new Map<string, { summaries?: string[]; coverage?: string; firstSummary?: string; scope?: unknown; sheet?: unknown }>();
  const contextFor = (id: string) => {
    let context = contexts.get(id);
    if (!context) { context = {}; contexts.set(id, context); }
    return context;
  };
  const rangeEvents = new Map<string, Map<number, bigint>>();
  const summaryRanges = new Map<string, Array<{ start: number; end: number; signature: string }>>();
  const summarySignatures = sheet.summaries.map((summary) => {
    const scope = [summary.parentId, summary.startIndex, summary.endIndex];
    contextFor(summary.topic.id).scope = scope;
    const signature = hashPitchPayload([summary.id, scope, pureHashes[summary.topic.id]]);
    const parentContext = contextFor(summary.parentId);
    (parentContext.summaries ??= []).push(signature);

    const parent = topics.get(summary.parentId);
    if (parent) {
      const start = Math.max(0, summary.startIndex);
      const end = Math.min(parent.children.length, summary.endIndex + 1);
      if (start < end) {
        const events = rangeEvents.get(parent.id) ?? new Map<number, bigint>();
        rangeEvents.set(parent.id, events);
        const ranges = summaryRanges.get(parent.id) ?? [];
        ranges.push({ start, end, signature });
        summaryRanges.set(parent.id, ranges);
        const fingerprint = BigInt(`0x${signature.slice(3)}`);
        events.set(start, (events.get(start) ?? 0n) ^ fingerprint);
        events.set(end, (events.get(end) ?? 0n) ^ fingerprint);
      }
    }
    return signature;
  });
  // Range events attach summary dependencies only to covered children without
  // walking each range. XOR compactly fingerprints membership, while the first
  // applicable summary tracks copy selection independently of unrelated ordering.
  for (const [parentId, events] of rangeEvents) {
    const children = topics.get(parentId)!.children;
    let active = 0n;
    children.forEach((child, index) => {
      active ^= events.get(index) ?? 0n;
      if (active !== 0n) contextFor(child.id).coverage = active.toString(16);
    });
    // Skip assigned children so even heavily overlapping ranges assign each
    // child's first summary once; path compression avoids repeated range scans.
    const next = Array.from({ length: children.length + 1 }, (_, index) => index);
    const nextUnassigned = (index: number): number => {
      let end = index;
      while (next[end] !== end) end = next[end];
      while (next[index] !== end) {
        const following = next[index];
        next[index] = end;
        index = following;
      }
      return end;
    };
    for (const range of summaryRanges.get(parentId)!) {
      for (let index = nextUnassigned(range.start); index < range.end; index = next[index]) {
        contextFor(children[index].id).firstSummary = range.signature;
        next[index] = nextUnassigned(index + 1);
      }
    }
  }
  const intent = sheet.intent;
  contextFor(sheet.rootTopic.id).sheet = {
    structure: sheet.structure,
    fallbackTitle: richTextToPlainText(sheet.rootTopic.title).trim() ? undefined : sheet.title,
    intent: intent ? {
      goal: intent.goal, scenario: intent.scenario, audience: intent.audience,
      tone: intent.tone, granularity: intent.granularity, constraints: intent.constraints,
      criteria: intent.criteria, sourceSummary: intent.sourceSummary,
    } : undefined,
    summaries: summarySignatures,
    floating: sheet.floatingTopics.map((topic) => [topic.id, pureHashes[topic.id]]),
    relationships: sheet.relationships.map((relationship) => [
      relationship.id, relationship.fromId, relationship.toId, relationship.semanticKind, relationship.title,
    ]),
    boundaries: sheet.boundaries.map((boundary) => [boundary.id, boundary.target, boundary.title]),
  };
  const result = hashTopicForest(roots, contexts, pureHashes, cache?.pureTopics);
  if (cache) cache.sheets.set(sheet, result);
  return result;
}

export function computePitchMeetingPages(sheet: MindmapSheet, slides: PitchDeckV2["slides"]) {
  const hashes = computePitchTopicHashes(sheet);
  return slides.flatMap((slide, sourceIndex) => {
    if (slide.hidden) return [];
    const sources = collectPitchSlideSourceTopicIds(slide).map(id => [id, hashes[id] ?? null]);
    const hash = hashPitchPayload(canonicalJson({
      id: slide.slideId, headline: slide.headline, subheadline: slide.subheadline, eyebrow: slide.eyebrow,
      archetype: slide.archetype, variant: slide.variant, epistemic: slide.headlineEpistemic,
      blocks: slide.blocks, takeaway: slide.footerTakeaway, sources,
    }));
    return [{ sourceIndex, hash }];
  });
}

export type PitchSlideStaleness = "fresh" | "updated" | "deleted";

/**
 * Evaluates source staleness for each slide in a PitchDeckV2 against the
 * current MindmapSheet in raw slide order without mutating the deck.
 */
export function computeDeckSlideStaleness(
  deck: PitchDeckV2,
  sheet: MindmapSheet,
  hashCache?: PitchTopicHashCache,
): PitchSlideStaleness[] {
  const currentHashes = computePitchTopicHashes(sheet, hashCache);
  const parents = new Map<string, string>();
  const indexParents = (topic: MindmapTopic, parentId?: string) => {
    if (parentId) parents.set(topic.id, parentId);
    for (const child of topic.children) indexParents(child, topic.id);
  };
  indexParents(sheet.rootTopic);
  // The contextual root fingerprint also covers the independent sheet forests.
  for (const topic of [...sheet.floatingTopics, ...sheet.summaries.map((summary) => summary.topic)]) {
    indexParents(topic, sheet.rootTopic.id);
  }

  const result: PitchSlideStaleness[] = [];
  for (const slide of deck.slides) {
    const hashKeys = Object.keys(slide.sourceHashes);
    const usesRelationships = getPitchGroundedTextEntries(slide)
      .some(({ grounded }) => grounded.sourceRefs.some((ref) => ref.field === "relationship"));
    const refIds = new Set<string>([
      ...collectPitchSlideSourceTopicIds(slide), ...hashKeys,
      ...(usesRelationships ? [sheet.rootTopic.id] : []),
    ]);
    if (refIds.size === 0) {
      result.push("fresh");
      continue;
    }

    let anyDeleted = false;
    let anyUpdated = false;
    for (const topicId of refIds) {
      if (!Object.hasOwn(currentHashes, topicId)) {
        anyDeleted = true;
        break;
      }
      const recorded = slide.sourceHashes[topicId];
      if (recorded) {
        // Old own-topic hashes cannot establish subtree freshness.
        if (currentHashes[topicId] !== recorded) anyUpdated = true;
      } else {
        // Bounded page-level metadata may retain an ancestor instead of every
        // referenced descendant. Its hash is checked independently in this loop.
        let ancestor = parents.get(topicId);
        while (ancestor && !slide.sourceHashes[ancestor]) ancestor = parents.get(ancestor);
        if (!ancestor) anyUpdated = true;
      }
    }

    result.push(anyDeleted ? "deleted" : anyUpdated ? "updated" : "fresh");
  }

  return result;
}

/** Compatibility summary by ID; duplicate IDs retain the most severe status. */
export function computeDeckStaleness(
  deck: PitchDeckV2,
  sheet: MindmapSheet,
): Record<string, PitchSlideStaleness> {
  const statuses = computeDeckSlideStaleness(deck, sheet);
  const result: Record<string, PitchSlideStaleness> = {};
  const severity = { fresh: 0, updated: 1, deleted: 2 };
  deck.slides.forEach((slide, index) => {
    const previous = Object.hasOwn(result, slide.slideId) ? result[slide.slideId] : undefined;
    if (!previous || severity[statuses[index]] > severity[previous]) {
      Object.defineProperty(result, slide.slideId, { value: statuses[index], enumerable: true, configurable: true, writable: true });
    }
  });
  return result;
}

export interface PitchExportReadinessSummary {
  placeholderCount: number;
  placeholderSlideIds: string[];
  staleUpdatedSlideIds: string[];
  staleDeletedSlideIds: string[];
  evidenceReviewSlideIds: string[];
  externalImageCount: number;
  externalImageSlideIds: string[];
  hasWarnings: boolean;
}

function computeDeckEvidenceReviewNeeds(deck: PitchDeckV2, sheet: MindmapSheet): boolean[] {
  const topics = collectAllTopics(sheet);
  const evidence = getSheetEvidenceStates(sheet);
  const needsReview = (id: string): boolean => {
    const topic = topics.get(id);
    if (!topic) return true;
    // Opting out of the coverage denominator does not make an existing stale
    // citation fresh. Legacy uncited topics retain their existing behavior.
    if (!isTopicEvidenceRequired(topic) && !topic.provenance?.citations?.length && !topic.provenance?.evidenceBinding) return false;
    const status = evidence.get(id)?.status;
    return status !== "bound" && status !== "reviewed";
  };
  return deck.slides.map((slide) => {
    const ids = new Set([...collectPitchSlideSourceTopicIds(slide), ...Object.keys(slide.sourceHashes)]);
    for (const block of slide.blocks) {
      if (block.kind !== "subtree-diagram") continue;
      const visit = (topic: MindmapTopic, depth: number) => {
        ids.add(topic.id);
        if (depth < block.maxDepth) for (const child of topic.children) visit(child, depth + 1);
      };
      const root = topics.get(block.rootTopicId);
      if (root) visit(root, 0);
    }
    return [...ids].some(needsReview);
  });
}

/**
 * Inspects a PitchDeckV2 against its backing MindmapSheet to count unverified
 * `[TBD]` / `placeholder` claims, stale (`updated` / `deleted`) slides, and
 * non-inlined external image assets before presenting or exporting. Never mutates the deck.
 */
export function inspectPitchExportReadiness(
  deck: PitchDeckV2,
  sheet?: MindmapSheet,
  assets?: Record<string, InlineAsset>,
): PitchExportReadinessSummary {
  const staleness = sheet ? computeDeckSlideStaleness(deck, sheet) : [];
  const evidenceNeedsReview = sheet ? computeDeckEvidenceReviewNeeds(deck, sheet) : [];
  const placeholderSlideIds: string[] = [];
  const staleUpdatedSlideIds: string[] = [];
  const staleDeletedSlideIds: string[] = [];
  const evidenceReviewSlideIds: string[] = [];
  const externalImageSlideIds: string[] = [];
  let placeholderCount = 0;
  let externalImageCount = 0;

  for (const [index, slide] of deck.slides.entries()) {
    if (slide.hidden) continue;
    const status = staleness[index];
    if (status === "updated") staleUpdatedSlideIds.push(slide.slideId);
    else if (status === "deleted") staleDeletedSlideIds.push(slide.slideId);
    if (evidenceNeedsReview[index]) evidenceReviewSlideIds.push(slide.slideId);

    const slidePlaceholders = collectPitchSlideGrounding(slide).count;
    let slideExternalImages = 0;
    for (const block of slide.blocks) {
      if (block.kind === "visual-media" && assets && block.resourceId) {
        const asset = assets[block.resourceId];
        if (asset && !asset.dataBase64 && asset.externalUrl) slideExternalImages += 1;
      }
    }

    if (slidePlaceholders > 0) {
      placeholderCount += slidePlaceholders;
      placeholderSlideIds.push(slide.slideId);
    }
    if (slideExternalImages > 0) {
      externalImageCount += slideExternalImages;
      externalImageSlideIds.push(slide.slideId);
    }
  }

  return {
    placeholderCount,
    placeholderSlideIds,
    staleUpdatedSlideIds,
    staleDeletedSlideIds,
    evidenceReviewSlideIds,
    externalImageCount,
    externalImageSlideIds,
    hasWarnings:
      placeholderCount > 0 ||
      evidenceReviewSlideIds.length > 0 ||
      staleUpdatedSlideIds.length > 0 ||
      staleDeletedSlideIds.length > 0,
  };
}

/**
 * Returns a presentation/export-safe clone of `deck` where slides whose cited
 * mindmap sources were updated or deleted no longer present un-reverified
 * conclusions as `"source"` facts (downgrading `headlineEpistemic` and
 * `GroundedText.epistemic` from `"source"` to `"synthesis"` and noting the
 * stale source in `speakerNotes.caveatsAndSources`). Does not mutate `deck`.
 */
export function guardStalePitchSlidesForDelivery(
  deck: PitchDeckV2,
  sheet: MindmapSheet,
): PitchDeckV2 {
  const staleness = computeDeckSlideStaleness(deck, sheet);
  const evidenceNeedsReview = computeDeckEvidenceReviewNeeds(deck, sheet);
  const hasAnyStale = staleness.some((status) => status !== "fresh") || evidenceNeedsReview.some(Boolean);
  if (!hasAnyStale) return deck;

  const downgradeGrounded = <T extends { epistemic: "source" | "synthesis" | "placeholder" }>(gt: T): T =>
    gt.epistemic === "source" ? { ...gt, epistemic: "synthesis" } : gt;

  return {
    ...deck,
    slides: deck.slides.map((slide, index) => {
      const st = staleness[index];
      if (st !== "updated" && st !== "deleted" && !evidenceNeedsReview[index]) return slide;
      const warningKey = st === "fresh" ? "evidence:review-required" : "source:stale";
      const caveat =
        st === "deleted"
          ? "Source topic removed since slide generation — re-verify claims before presenting as confirmed fact."
          : st === "updated"
            ? "Source topic updated since slide generation — re-verify claims before presenting as confirmed fact."
            : "Source evidence is missing, unbound or changed. Recompiling slides does not review citations; check the current claims and original quotations.";
      const nextCaveats = slide.speakerNotes.caveatsAndSources.includes(caveat)
        ? slide.speakerNotes.caveatsAndSources
        : [...slide.speakerNotes.caveatsAndSources, caveat].slice(0, 10);

      return {
        ...slide,
        groundingWarnings: limitPitchGroundingWarnings([
          { key: warningKey, message: caveat },
          ...(slide.groundingWarnings ?? []).filter((warning) => warning.key !== warningKey),
        ]),
        headlineEpistemic: slide.headlineEpistemic === "source" ? "synthesis" : slide.headlineEpistemic,
        blocks: slide.blocks.map((block) => {
          switch (block.kind) {
            case "cards":
              return { ...block, items: block.items.map((it) => ({ ...it, body: downgradeGrounded(it.body) })) };
            case "table":
              return {
                ...block,
                rows: block.rows.map((r) => ({ ...r, cells: r.cells.map(downgradeGrounded) })),
              };
            case "timeline":
              return { ...block, items: block.items.map((it) => ({ ...it, detail: downgradeGrounded(it.detail) })) };
            case "callout":
              return { ...block, content: downgradeGrounded(block.content) };
            case "bullets":
              return {
                ...block,
                items: block.items.map((it) => (it.detail ? { ...it, detail: downgradeGrounded(it.detail) } : it)),
              };
            case "subtree-diagram":
              return block.caption ? { ...block, caption: downgradeGrounded(block.caption) } : block;
            case "quote":
              return block.implication ? { ...block, implication: downgradeGrounded(block.implication) } : block;
            case "visual-media":
              return block.caption ? { ...block, caption: downgradeGrounded(block.caption) } : block;
            case "quadrant":
              return {
                ...block,
                items: block.items.map((it) => ({ ...it, rationale: downgradeGrounded(it.rationale) })),
              };
          }
        }),
        ...(slide.footerTakeaway ? { footerTakeaway: downgradeGrounded(slide.footerTakeaway) } : {}),
        speakerNotes: {
          ...slide.speakerNotes,
          caveatsAndSources: nextCaveats,
        },
      };
    }),
  };
}

function hasEmpiricalNumbers(text: string): boolean {
  return /\b\d+(?:\.\d+)?\s?(?:%|x|k|m|b|ms|s|usd|eur|cny|万|亿)\b|[$¥€£]\s?\d/i.test(text);
}

interface ParsedMetricValue {
  numericValue: number;
  /** Canonical unit bucket for strict comparability ("" for unitless, "%" for percent, "USD" for $, "ms", etc.) */
  unitBucket: string;
  displayUnit?: string;
  formattedValue: string;
  delta?: string;
}

const CURRENCY_MAP: Record<string, { bucket: string; display: string }> = {
  $: { bucket: "USD", display: "$" },
  "¥": { bucket: "CNY", display: "¥" },
  "€": { bucket: "EUR", display: "€" },
  "£": { bucket: "GBP", display: "£" },
  usd: { bucket: "USD", display: "USD" },
  cny: { bucket: "CNY", display: "CNY" },
  rmb: { bucket: "CNY", display: "RMB" },
  eur: { bucket: "EUR", display: "EUR" },
  gbp: { bucket: "GBP", display: "GBP" },
};

const MAGNITUDE_MULTIPLIERS: Record<string, number> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
  "万": 10_000,
  "亿": 100_000_000,
};

/** A strictly matched decimal token must not silently underflow into a claimed zero. */
function parseFiniteMetricNumber(token: string): number | null {
  const value = Number(token.replace(/,/g, ""));
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(token))) return null;
  return value;
}

/**
 * Parses a strictly formatted numeric/metric string (e.g. "$1.2M", "45%", "120ms",
 * "8.5/10", "92", "3.4x") into a finite number and canonical unit bucket.
 * Returns null for ranges, dates, prose, or ambiguous strings.
 */
function parseStructuredMetricValue(raw: string, kind?: TopicPropertyKind): ParsedMetricValue | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject ISO dates or slash dates like 2026-07-20 or 2026/07/20
  if (/^\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?$/.test(trimmed)) return null;
  // Reject ranges like "10-20%" or "2 to 3 weeks"
  if (/\d\s*[-–~]\s*\d/.test(trimmed)) return null;

  // Optional parenthesized delta e.g. "45% (+8%)" or "120ms (-30ms)"
  let core = trimmed;
  let delta: string | undefined;
  const deltaMatch = trimmed.match(/^(.+?)\s*\(([+-]\d+(?:\.\d+)?[^\s)]{0,12})\)$/);
  if (deltaMatch) {
    core = deltaMatch[1].trim();
    delta = deltaMatch[2].trim();
  }

  // Score ratio e.g. "8.5/10" or "92/100"
  const scoreMatch = core.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
  if (scoreMatch) {
    const num = parseFiniteMetricNumber(scoreMatch[1]);
    const denom = parseFiniteMetricNumber(scoreMatch[2]);
    if (num === null || denom === null || denom <= 0) return null;
    return {
      numericValue: num,
      unitBucket: `/${denom}`,
      displayUnit: `/${denom}`,
      formattedValue: core,
      delta,
    };
  }

  // Leading currency symbol + number + optional magnitude + optional suffix (e.g. "$1.2M", "$20/mo")
  const currencyPrefixMatch = core.match(
    /^([$¥€£])\s*(-?\d{1,3}(?:,\d{3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*([kmbKMB万亿])?(?:\/(mo|yr|day|user|seat|月|年))?$/,
  );
  if (currencyPrefixMatch) {
    const sym = currencyPrefixMatch[1];
    const baseNum = parseFiniteMetricNumber(currencyPrefixMatch[2]);
    if (baseNum === null) return null;
    const mag = currencyPrefixMatch[3]?.toLowerCase() ?? "";
    const per = currencyPrefixMatch[4]?.toLowerCase() ?? "";
    const mult = mag ? (MAGNITUDE_MULTIPLIERS[mag] ?? 1) : 1;
    const numericValue = baseNum * mult;
    if (!Number.isFinite(numericValue)) return null;
    const cur = CURRENCY_MAP[sym];
    const bucket = per ? `${cur.bucket}/${per}` : cur.bucket;
    const displayUnit = per ? `${cur.display}/${per}` : cur.display;
    return {
      numericValue,
      unitBucket: bucket,
      displayUnit,
      formattedValue: core,
      delta,
    };
  }

  // Number + optional magnitude + optional unit suffix (e.g. "45%", "200ms", "3.2x", "1200 USD", "9.5")
  // Prefer a complete unit before consuming a magnitude: "ms" means milliseconds, not million seconds.
  const suffixMatch = core.match(
    /^([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*([kmbKMB万亿])??\s*(%|ms|s|sec|min|h|hr|hrs|days?|weeks?|wks?|months?|yrs?|x|pts?|usd|cny|rmb|eur|gbp|req\/s|rps|qps|mb|gb|tb|kb|px)?$/i,
  );
  if (suffixMatch) {
    const baseNum = parseFiniteMetricNumber(suffixMatch[1]);
    if (baseNum === null) return null;
    const magRaw = suffixMatch[2] ?? "";
    const unitRaw = (suffixMatch[3] ?? "").trim();

    // Prevent bare "m" from being parsed as meters vs millions inconsistently when unitless unless kind hints numeric
    const unitLower = unitRaw.toLowerCase();
    const magLower = magRaw.toLowerCase();
    const mult = magLower ? (MAGNITUDE_MULTIPLIERS[magLower] ?? 1) : 1;
    const numericValue = baseNum * mult;
    if (!Number.isFinite(numericValue)) return null;

    if (!unitLower && !magRaw && kind !== "number" && kind !== "score") {
      // Bare number in a text property without explicit numeric kind or unit is still accepted if strictly numeric
      return {
        numericValue: baseNum,
        unitBucket: "",
        formattedValue: core,
        delta,
      };
    }

    let unitBucket = "";
    let displayUnit: string | undefined;
    if (unitLower) {
      if (unitLower in CURRENCY_MAP) {
        unitBucket = CURRENCY_MAP[unitLower].bucket;
        displayUnit = CURRENCY_MAP[unitLower].display;
      } else if (unitLower === "sec" || unitLower === "s") {
        unitBucket = "s";
        displayUnit = "s";
      } else if (unitLower === "hr" || unitLower === "hrs" || unitLower === "h") {
        unitBucket = "h";
        displayUnit = "h";
      } else if (unitLower === "day" || unitLower === "days") {
        unitBucket = "days";
        displayUnit = "days";
      } else if (unitLower === "week" || unitLower === "weeks" || unitLower === "wk" || unitLower === "wks") {
        unitBucket = "weeks";
        displayUnit = "weeks";
      } else if (unitLower === "month" || unitLower === "months") {
        unitBucket = "months";
        displayUnit = "months";
      } else if (unitLower === "yr" || unitLower === "yrs") {
        unitBucket = "yrs";
        displayUnit = "yrs";
      } else if (unitLower === "pt" || unitLower === "pts") {
        unitBucket = "pts";
        displayUnit = "pts";
      } else if (unitLower === "rps" || unitLower === "req/s") {
        unitBucket = "req/s";
        displayUnit = "req/s";
      } else {
        unitBucket = unitLower;
        displayUnit = unitRaw;
      }
    }

    return {
      numericValue,
      unitBucket,
      displayUnit,
      formattedValue: core,
      delta,
    };
  }

  return null;
}

const SYNTHETIC_ROUTER_GOAL_RE =
  /^(?:Strategy\s*&\s*ideation|Decision\s+comparison\s*&\s*trade-?offs|Execution\s+roadmap\s*&\s*milestones|Root-cause\s+postmortem|System\s+architecture\s+breakdown|Knowledge\s*&\s*study\s+map|Meeting\s+notes\s*&\s*SOP|Organization\s*&\s*ownership|Faithful\s+source\s+synthesis)\s+for\s+["“]|^围绕「[^」]+」构建(?:决策对比与权衡|阶段排期与落地计划|故障\/因果根因复盘|系统架构与模块拆解|知识学习与体系梳理|策略发散与头脑风暴|会议纪要与标准流程\s*SOP|组织架构与职责分工|原文资料忠实萃取)\s*$/i;

const SYNTHETIC_ROUTER_CRITERION_RE =
  /^(?:Scenario|Layout|Depth|场景框架|导图结构|颗粒度)\s*[:：]/i;

const VISUAL_GUIDE_CONTENT_RE =
  /导览|指南|教程|科普|赏析|艺术|画作|作品|名画|画家|图谱|睡莲|麦垛|博物馆|美术馆|展览|历史|攻略|入门|路线|学习|课程|读书|笔记|人物|建筑|影评|书评|旅行|游记|guide|tour|gallery|museum|exhibition|masterpiece|art|paint|history|explainer|study|course|handbook|travel|itinerary|culture/i;

/**
 * Detects auto-generated Stage-1 Intent Router boilerplate (e.g.
 * `Strategy & ideation for "莫奈经典作品"`) persisted in `sheet.intent.goal` so
 * Pitch slides never surface internal AI router labels as presentation copy.
 */
export function isSyntheticRouterGoal(goal: string | undefined): boolean {
  const trimmed = goal?.trim();
  if (!trimmed) return false;
  return SYNTHETIC_ROUTER_GOAL_RE.test(trimmed);
}

/**
 * Detects internal AI router configuration assumptions persisted into
 * `sheet.intent.criteria` (e.g. `Scenario: Strategy & ideation`,
 * `Layout: mindmap`, `Depth: Standard balanced (3–4 levels)`).
 */
export function isSyntheticRouterCriterion(criterion: string | undefined): boolean {
  const trimmed = criterion?.trim();
  if (!trimmed) return false;
  return SYNTHETIC_ROUTER_CRITERION_RE.test(trimmed);
}

/** Returns only substantive, user-authored intent criteria (filtering internal router assumptions). */
export function filterMeaningfulIntentCriteria(criteria: readonly string[] | undefined): string[] {
  if (!criteria?.length) return [];
  return criteria.map((c) => c.trim()).filter((c) => c.length > 0 && !isSyntheticRouterCriterion(c));
}

/** Returns `goal` only when it carries substantive user intent rather than auto-generated router boilerplate. */
export function getMeaningfulIntentGoal(goal: string | undefined): string | undefined {
  const trimmed = goal?.trim();
  if (!trimmed || isSyntheticRouterGoal(trimmed)) return undefined;
  return trimmed;
}

const NON_KPI_CATALOG_PROPERTY_KEY_RE =
  /^(?:年代|年份|时期|时间|馆藏|收藏|博物馆|美术馆|数量|幅数|件数|编号|序号|页码|版本|尺寸|画幅|系列|组画|year|date|era|period|museum|collection|count|number|index|page|edition|size|series)|(?:馆藏|数量|幅数|件数|组画|张数|集数|章节|页数)$/i;

/**
 * Extracts grounded KPI candidates from a MindmapSheet (numeric/score properties
 * + deterministic task completion/progress rollups).
 */
export function extractKpiCandidates(sheet: MindmapSheet): PitchKpiCandidate[] {
  const candidates: PitchKpiCandidate[] = [];
  const seen = new Set<string>();

  const walk = (topic: MindmapTopic, branchId: string, depth: number) => {
    const title = richTextToPlainText(topic.title).trim() || topic.id;
    for (const prop of topic.properties ?? []) {
      const parsed = parseStructuredMetricValue(prop.value, prop.kind);
      if (!parsed) continue;
      // Require explicit number/score kind OR explicit unit (%, $, ms, x, /10, etc.) so plain IDs/years aren't treated as KPIs
      const hasExplicitUnit = parsed.unitBucket.length > 0;
      if (prop.kind !== "number" && prop.kind !== "score" && !hasExplicitUnit) continue;
      // Skip bare unitless catalog/inventory counts (e.g. museum holding counts or painting series counts)
      if (!hasExplicitUnit && NON_KPI_CATALOG_PROPERTY_KEY_RE.test(prop.key.trim())) continue;

      const dedupeKey = `${topic.id}:${prop.key}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      candidates.push({
        id: `kpi-${candidates.length + 1}`,
        label: depth === 0 ? prop.key : `${title} · ${prop.key}`,
        value: parsed.formattedValue,
        numericValue: parsed.numericValue,
        unit: parsed.displayUnit,
        delta: parsed.delta,
        sample: topic.subtitle,
        branchId,
        topicId: topic.id,
        sourceRefs: [{ topicId: topic.id, field: "property" }],
      });
    }

    // Also inspect branch-level task rollups
    if (depth === 1) {
      let branchTasks = 0;
      let branchDone = 0;
      let progressSum = 0;
      let progressCount = 0;
      const taskTopicIds: string[] = [];
      const walkTasks = (t: MindmapTopic) => {
        if (t.task) {
          branchTasks += 1;
          if (t.task.status === "done") branchDone += 1;
          if (typeof t.task.progress === "number") {
            progressSum += t.task.progress;
            progressCount += 1;
          }
          taskTopicIds.push(t.id);
        }
        for (const c of t.children) walkTasks(c);
      };
      walkTasks(topic);

      if (branchTasks >= 2) {
        const pct =
          progressCount > 0
            ? Math.round(progressSum / progressCount)
            : Math.round((branchDone / branchTasks) * 100);
        candidates.push({
          id: `kpi-${candidates.length + 1}`,
          label: `${title} Completion`,
          value: `${pct}%`,
          numericValue: pct,
          unit: "%",
          sample: `${branchDone}/${branchTasks} tasks done`,
          branchId: topic.id,
          topicId: topic.id,
          sourceRefs: taskTopicIds.slice(0, 6).map((id) => ({ topicId: id, field: "task" })),
        });
      }
    }

    for (const child of topic.children) {
      walk(child, depth === 0 ? child.id : branchId, depth + 1);
    }
  };

  walk(sheet.rootTopic, sheet.rootTopic.id, 0);
  return candidates.slice(0, 24);
}

/**
 * Strict unit/dimension comparability gate for chart generation.
 * ONLY emits a chart candidate when >= 2 sibling topics share a numeric property key
 * with consistent canonical units and finite numeric values. NEVER mixes incompatible
 * units (e.g. `200ms`, `45%`, `$1200`) into a single chart.
 */
export function extractComparableChartCandidates(sheet: MindmapSheet): PitchChartCandidate[] {
  const charts: PitchChartCandidate[] = [];

  const inspectParent = (parent: MindmapTopic, branchId: string, depth: number) => {
    if (parent.children.length >= 2) {
      const parentTitle = richTextToPlainText(parent.title).trim() || parent.id;

      // Group child numeric values by property key
      const byKey = new Map<
        string,
        Array<{
          topicId: string;
          label: string;
          parsed: ParsedMetricValue;
        }>
      >();
      const disqualifiedKeys = new Set<string>();

      for (const child of parent.children) {
        const childTitle = richTextToPlainText(child.title).trim() || child.id;
        for (const prop of child.properties ?? []) {
          const parsed = parseStructuredMetricValue(prop.value, prop.kind);
          if (!parsed) {
            // If a sibling carries a non-numeric value for this key, disqualify if incompatible
            if (prop.value.trim().length > 0 && !/^(?:tbd|n\/a|-|—)$/i.test(prop.value.trim())) {
              disqualifiedKeys.add(prop.key);
            }
            continue;
          }
          const list = byKey.get(prop.key) ?? [];
          list.push({ topicId: child.id, label: childTitle, parsed });
          byKey.set(prop.key, list);
        }
      }

      // Filter keys with >= 2 siblings AND strictly 1 consistent unitBucket
      const validKeysByUnit = new Map<
        string,
        Array<{
          key: string;
          displayUnit?: string;
          entries: Array<{ topicId: string; label: string; parsed: ParsedMetricValue }>;
        }>
      >();

      for (const [key, entries] of byKey) {
        if (disqualifiedKeys.has(key) || entries.length < 2) continue;
        const unitBuckets = new Set(entries.map((e) => e.parsed.unitBucket));
        // STRICT GATE: reject mixed units on the same dimension (e.g. "200ms" vs "45%" vs "$1200")
        if (unitBuckets.size !== 1) continue;
        const bucket = entries[0].parsed.unitBucket;
        const displayUnit = entries.find((e) => e.parsed.displayUnit)?.parsed.displayUnit;
        const group = validKeysByUnit.get(bucket) ?? [];
        group.push({ key, displayUnit, entries });
        validKeysByUnit.set(bucket, group);
      }

      // Build at most 1 best chart candidate per parent (picking the unit group with most data points)
      let bestUnitGroup:
        | Array<{
            key: string;
            displayUnit?: string;
            entries: Array<{ topicId: string; label: string; parsed: ParsedMetricValue }>;
          }>
        | undefined;
      let bestScore = 0;

      for (const [, group] of validKeysByUnit) {
        const score = group.reduce((acc, g) => acc + g.entries.length, 0);
        if (score > bestScore) {
          bestScore = score;
          bestUnitGroup = group;
        }
      }

      if (bestUnitGroup && bestUnitGroup.length > 0) {
        // Common ordered categories across siblings that appear in at least one valid series
        const orderedSiblings = parent.children.filter((child) =>
          bestUnitGroup!.some((g) => g.entries.some((e) => e.topicId === child.id)),
        );
        // Keep only series that have values for every ordered category (zero fabricated zeros!)
        const completeSeries = bestUnitGroup.filter((g) =>
          orderedSiblings.every((sib) => g.entries.some((e) => e.topicId === sib.id)),
        );

        const activeSeries = completeSeries.length > 0 ? completeSeries.slice(0, 3) : [bestUnitGroup[0]];
        const finalSiblings =
          completeSeries.length > 0
            ? orderedSiblings
            : parent.children.filter((c) => activeSeries[0].entries.some((e) => e.topicId === c.id));

        if (finalSiblings.length >= 2) {
          const categories = finalSiblings
            .slice(0, 8)
            .map((c) => richTextToPlainText(c.title).trim() || c.id);
          const categoryIds = finalSiblings.slice(0, 8).map((c) => c.id);

          const series: SlideChartSeries[] = activeSeries.map((g) => ({
            name: g.key,
            values: categoryIds.map((id) => {
              const found = g.entries.find((e) => e.topicId === id)!;
              // Keep source precision; delivery formatters decide how to label the value.
              return found.parsed.numericValue;
            }),
          }));

          const displayUnit = activeSeries[0].displayUnit;
          const isTemporal = categories.every((c) =>
            /^(?:Q[1-4]|20\d{2}|M\d{1,2}|W\d{1,2}|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{1,2}月)/i.test(
              c,
            ),
          );
          const allPositivePctSum100 =
            series.length === 1 &&
            displayUnit === "%" &&
            series[0].values.every((v) => v > 0) &&
            Math.abs(series[0].values.reduce((a, b) => a + b, 0) - 100) <= 2;

          const chartType: PitchChartCandidate["chartType"] = isTemporal
            ? "line"
            : allPositivePctSum100 && categories.length <= 5
              ? "doughnut"
              : categories.length >= 5
                ? "bar"
                : "col";

          charts.push({
            id: `chart-${charts.length + 1}`,
            parentId: parent.id,
            parentTitle,
            branchId,
            chartType,
            title:
              series.length === 1
                ? `${parentTitle}: ${series[0].name}`
                : `${parentTitle}: ${series.map((s) => s.name).join(" vs. ")}`,
            unit: displayUnit,
            categories,
            series,
            sampleNote: `Grounded across ${categories.length} topics (${series.map((s) => s.name).join(", ")}${displayUnit ? `, unit: ${displayUnit}` : ""})`,
            sourceRefs: categoryIds.map((id) => ({ topicId: id, field: "property" })),
          });
        }
      }
    }

    for (const child of parent.children) {
      inspectParent(child, depth === 0 ? child.id : branchId, depth + 1);
    }
  };

  inspectParent(sheet.rootTopic, sheet.rootTopic.id, 0);
  return charts.slice(0, 12);
}

/**
 * Strict 2×2 Quadrant eligibility extractor.
 * ONLY emits a quadrant candidate when:
 *  (a) sibling topics share >= 2 comparable numeric/score properties (strictly 2 numeric axes), OR
 *  (b) a branch has `structure === "matrix"` with explicit named axes (via properties/edgeLabel/subtitle `X vs Y` / `X / Y`).
 * NEVER triggers merely because a branch has 4 children!
 */
export function extractQuadrantCandidates(sheet: MindmapSheet): PitchQuadrantCandidate[] {
  const candidates: PitchQuadrantCandidate[] = [];

  const inspectParent = (parent: MindmapTopic, branchId: string, depth: number) => {
    const parentTitle = richTextToPlainText(parent.title).trim() || parent.id;

    if (parent.children.length >= 2) {
      // Path A: Sibling topics share 2 comparable numeric/score properties (consistent unit per axis)
      const numericAxisMap = new Map<
        string,
        Array<{ topic: MindmapTopic; label: string; parsed: ParsedMetricValue }>
      >();

      for (const child of parent.children) {
        const label = richTextToPlainText(child.title).trim() || child.id;
        for (const prop of child.properties ?? []) {
          const parsed = parseStructuredMetricValue(prop.value, prop.kind);
          if (!parsed) continue;
          // Require numeric/score kind OR explicit unit so arbitrary strings don't form axes
          if (prop.kind !== "number" && prop.kind !== "score" && !parsed.unitBucket) continue;
          const list = numericAxisMap.get(prop.key) ?? [];
          list.push({ topic: child, label, parsed });
          numericAxisMap.set(prop.key, list);
        }
      }

      const validAxes = Array.from(numericAxisMap.entries())
        .filter(([, entries]) => {
          if (entries.length < 2) return false;
          const buckets = new Set(entries.map((e) => e.parsed.unitBucket));
          return buckets.size === 1;
        })
        .sort((a, b) => b[1].length - a[1].length);

      if (validAxes.length >= 2) {
        const [xKey, xEntries] = validAxes[0];
        const [yKey, yEntries] = validAxes[1];
        const xById = new Map(xEntries.map((e) => [e.topic.id, e]));
        const yById = new Map(yEntries.map((e) => [e.topic.id, e]));

        const paired = parent.children
          .filter((c) => xById.has(c.id) && yById.has(c.id))
          .slice(0, 12);

        if (paired.length >= 2) {
          const xs = paired.map((c) => xById.get(c.id)!.parsed.numericValue);
          const ys = paired.map((c) => yById.get(c.id)!.parsed.numericValue);
          const xMid = (Math.min(...xs) + Math.max(...xs)) / 2;
          const yMid = (Math.min(...ys) + Math.max(...ys)) / 2;

          const items: PitchQuadrantCandidateItem[] = paired.map((c) => {
            const xEntry = xById.get(c.id)!;
            const yEntry = yById.get(c.id)!;
            const highX = xEntry.parsed.numericValue >= xMid;
            const highY = yEntry.parsed.numericValue >= yMid;
            const quadrant: QuadrantPosition =
              highX && highY ? "q1" : !highX && highY ? "q2" : !highX && !highY ? "q3" : "q4";
            return {
              topicId: c.id,
              label: xEntry.label,
              quadrant,
              xValue: xEntry.parsed.numericValue,
              yValue: yEntry.parsed.numericValue,
              rationale: `${xKey}: ${xEntry.parsed.formattedValue}, ${yKey}: ${yEntry.parsed.formattedValue}`,
              sourceRefs: [{ topicId: c.id, field: "property" }],
            };
          });

          candidates.push({
            id: `quadrant-${candidates.length + 1}`,
            parentId: parent.id,
            parentTitle,
            branchId,
            xAxis: [`Low ${xKey}`, `High ${xKey}`],
            yAxis: [`Low ${yKey}`, `High ${yKey}`],
            quadrantLabels: [
              `High ${xKey} · High ${yKey}`,
              `Low ${xKey} · High ${yKey}`,
              `Low ${xKey} · Low ${yKey}`,
              `High ${xKey} · Low ${yKey}`,
            ],
            items,
            sourceRefs: paired.map((c) => ({ topicId: c.id, field: "property" })),
          });
        }
      } else if (parent.structure === "matrix" && parent.children.length === 4) {
        // Path B: Explicit `matrix` structure WITH explicit axis metadata on parent (subtitle or properties xAxis/yAxis)
        const xAxisProp = parent.properties?.find((p) => /^x[-_\s]?axis$/i.test(p.key));
        const yAxisProp = parent.properties?.find((p) => /^y[-_\s]?axis$/i.test(p.key));
        const subtitleAxisMatch = parent.subtitle?.match(
          /^\s*([^/:|]+?)\s*(?:vs\.?|×|x|\/)\s*([^/:|]+?)\s*$/i,
        );

        let xAxis: [string, string] | null = null;
        let yAxis: [string, string] | null = null;

        if (xAxisProp && yAxisProp) {
          const splitPair = (raw: string): [string, string] => {
            const parts = raw.split(/\s*(?:->|→|\/|\||vs\.?|-)\s*/i).filter(Boolean);
            return parts.length >= 2 ? [parts[0], parts[1]] : [`Low ${raw}`, `High ${raw}`];
          };
          xAxis = splitPair(xAxisProp.value);
          yAxis = splitPair(yAxisProp.value);
        } else if (subtitleAxisMatch) {
          const xName = subtitleAxisMatch[1].trim();
          const yName = subtitleAxisMatch[2].trim();
          xAxis = [`Low ${xName}`, `High ${xName}`];
          yAxis = [`Low ${yName}`, `High ${yName}`];
        }

        if (xAxis && yAxis) {
          const positions: QuadrantPosition[] = ["q1", "q2", "q3", "q4"];
          const qLabels = parent.children.map((c) => richTextToPlainText(c.title).trim() || c.id) as [
            string,
            string,
            string,
            string,
          ];
          const items: PitchQuadrantCandidateItem[] = [];
          parent.children.forEach((quadTopic, idx) => {
            const qPos = positions[idx];
            if (quadTopic.children.length > 0) {
              for (const leaf of quadTopic.children.slice(0, 3)) {
                const leafTitle = richTextToPlainText(leaf.title).trim() || leaf.id;
                items.push({
                  topicId: leaf.id,
                  label: leafTitle,
                  quadrant: qPos,
                  rationale: leaf.subtitle || qLabels[idx],
                  sourceRefs: [{ topicId: leaf.id, field: "title" }],
                });
              }
            } else {
              items.push({
                topicId: quadTopic.id,
                label: qLabels[idx],
                quadrant: qPos,
                rationale: quadTopic.subtitle || qLabels[idx],
                sourceRefs: [{ topicId: quadTopic.id, field: "title" }],
              });
            }
          });

          if (items.length >= 2) {
            candidates.push({
              id: `quadrant-${candidates.length + 1}`,
              parentId: parent.id,
              parentTitle,
              branchId,
              xAxis,
              yAxis,
              quadrantLabels: qLabels,
              items: items.slice(0, 12),
              sourceRefs: [
                { topicId: parent.id, field: xAxisProp ? "property" : "subtitle" },
                ...items.slice(0, 8).map((i) => ({ topicId: i.topicId, field: "title" as const })),
              ],
            });
          }
        }
      }
    }

    for (const child of parent.children) {
      inspectParent(child, depth === 0 ? child.id : branchId, depth + 1);
    }
  };

  inspectParent(sheet.rootTopic, sheet.rootTopic.id, 0);
  return candidates.slice(0, 6);
}

/**
 * Stage 0 deterministic signal extractor. Inspects the full MindmapSheet
 * (topology, structures, intent, summaries, boundaries, relationships,
 * comparable properties, task rollups, callouts, labels, citations, images,
 * and content gaps) in 0ms offline.
 */
export function extractPitchSignals(doc: MindmapDocument, sheetId?: string): PitchSignalDigest {
  const sheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const allTopics = new Map<string, MindmapTopic>();
  const titleById = new Map<string, string>();

  const topicHashes = computePitchTopicHashes(sheet);
  const topicBriefs: PitchTopicBrief[] = [];
  const callouts: PitchCalloutSignal[] = [];
  const labels: Record<string, number> = {};
  const citations: PitchCitationSignal[] = [];
  const verbatimQuotes: PitchVerbatimQuoteSignal[] = [];
  const equations: PitchEquationSignal[] = [];
  const images: PitchImageSignal[] = [];
  const comparableProperties: PitchComparablePropertyGroup[] = [];

  const taskByStatus: Record<MindmapTaskStatus, number> = {
    todo: 0,
    in_progress: 0,
    done: 0,
    blocked: 0,
  };
  const taskByPriority: Record<1 | 2 | 3 | 4, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const blockedItems: PitchTaskMilestone[] = [];
  const datedMilestones: PitchTaskMilestone[] = [];
  let progressSum = 0;
  let progressCount = 0;

  let nodeCount = 0;
  let maxDepth = 0;
  let notesCount = 0;
  let propertiesCount = 0;
  let citationsCount = 0;
  let tasksCount = 0;
  let anyEmpiricalMetric = false;

  interface BranchAccumulator {
    topic: MindmapTopic;
    title: string;
    noteClean?: string;
    calloutText?: string;
    subtreeIds: Set<string>;
    subtreeSize: number;
    leafCount: number;
    maxDepth: number;
    noteWordCount: number;
    descendantImageCount: number;
    labels: Set<string>;
    propertyKeys: Set<string>;
    numericPropertyCount: number;
    taskCount: number;
    blockedTaskCount: number;
    datedTaskCount: number;
    citationCount: number;
  }

  const branchAccumulators = new Map<string, BranchAccumulator>();
  for (const branch of sheet.rootTopic.children) {
    branchAccumulators.set(branch.id, {
      topic: branch,
      title: branch.id,
      subtreeIds: new Set<string>(),
      subtreeSize: 0,
      leafCount: 0,
      maxDepth: 1,
      noteWordCount: 0,
      descendantImageCount: 0,
      labels: new Set<string>(),
      propertyKeys: new Set<string>(),
      numericPropertyCount: 0,
      taskCount: 0,
      blockedTaskCount: 0,
      datedTaskCount: 0,
      citationCount: 0,
    });
  }

  const indexExtraSubtree = (topic: MindmapTopic) => {
    allTopics.set(topic.id, topic);
    titleById.set(topic.id, richTextToPlainText(topic.title).trim() || topic.id);
    for (const c of topic.children) indexExtraSubtree(c);
  };

  const inspectTopic = (
    topic: MindmapTopic,
    parentId: string | null,
    branchId: string,
    depth: number,
  ) => {
    nodeCount += 1;
    if (depth > maxDepth) maxDepth = depth;
    allTopics.set(topic.id, topic);

    const title = richTextToPlainText(topic.title).trim() || topic.id;
    titleById.set(topic.id, title);
    const hash = topicHashes[topic.id];

    const noteRaw = topic.note?.text.trim() ?? "";
    const noteClean = noteRaw ? stripPitchMarkdownNoise(noteRaw) : "";
    if (noteClean) {
      notesCount += 1;
      if (hasEmpiricalNumbers(noteClean)) anyEmpiricalMetric = true;
    }
    if (hasEmpiricalNumbers(title) || (topic.subtitle && hasEmpiricalNumbers(topic.subtitle))) {
      anyEmpiricalMetric = true;
    }

    const calloutText = topic.callout ? richTextToPlainText(topic.callout.title).trim() : undefined;
    if (topic.callout && calloutText) {
      callouts.push({
        topicId: topic.id,
        topicTitle: title,
        branchId,
        calloutId: topic.callout.id,
        text: calloutText,
      });
    }

    if (topic.labels?.length) {
      for (const lbl of topic.labels) {
        const clean = lbl.trim();
        if (clean) labels[clean] = (labels[clean] ?? 0) + 1;
      }
    }

    if (topic.properties?.length) {
      propertiesCount += topic.properties.length;
      for (const prop of topic.properties) {
        if (prop.kind === "number" || prop.kind === "score" || hasEmpiricalNumbers(prop.value)) {
          anyEmpiricalMetric = true;
        }
      }
    }

    if (topic.task) {
      tasksCount += 1;
      taskByStatus[topic.task.status] += 1;
      if (topic.task.priority) taskByPriority[topic.task.priority] += 1;
      if (typeof topic.task.progress === "number") {
        progressSum += topic.task.progress;
        progressCount += 1;
      }
      const item: PitchTaskMilestone = {
        topicId: topic.id,
        title,
        branchId,
        status: topic.task.status,
        priority: topic.task.priority,
        owner: topic.task.owner,
        startDate: topic.task.startDate,
        dueDate: topic.task.dueDate,
        progress: topic.task.progress,
      };
      if (topic.task.status === "blocked") blockedItems.push(item);
      if (topic.task.dueDate || topic.task.startDate) datedMilestones.push(item);
    }

    const topicCitations = topic.provenance?.citations ?? [];
    if (topicCitations.length > 0) {
      citationsCount += topicCitations.length;
      for (const c of topicCitations) {
        citations.push({
          topicId: topic.id,
          topicTitle: title,
          citationId: c.id,
          sourceName: c.sourceName,
          sourceKind: c.sourceKind,
          locator: c.locator,
          quote: c.quote,
          url: c.url,
        });
        if (c.quote && hasEmpiricalNumbers(c.quote)) anyEmpiricalMetric = true;
        const cleanQuote = c.quote?.trim() ?? "";
        if (cleanQuote.length >= 12) {
          verbatimQuotes.push({
            topicId: topic.id,
            topicTitle: title,
            branchId,
            citationId: c.id,
            verbatim: cleanQuote.slice(0, 600),
            attribution: c.sourceName,
            locator: c.locator,
            url: c.url,
          });
        }
      }
    }

    if (topic.equation?.latex.trim()) {
      equations.push({
        topicId: topic.id,
        topicTitle: title,
        branchId,
        latex: topic.equation.latex.trim().slice(0, 600),
      });
    }

    const hasValidImage = Boolean(topic.image && doc.assets[topic.image.resourceId]);
    if (topic.image && hasValidImage) {
      const asset = doc.assets[topic.image.resourceId];
      images.push({
        topicId: topic.id,
        topicTitle: title,
        branchId,
        depth,
        resourceId: topic.image.resourceId,
        width: topic.image.width,
        height: topic.image.height,
        hasExternalUrl: Boolean(asset.externalUrl),
        sourceUrl: asset.sourceUrl,
        alt: asset.alt,
      });
    }

    // Single-pass per-branch rollup (avoids re-walking subtrees or re-stripping markdown)
    const branchAcc = depth >= 1 ? branchAccumulators.get(branchId) : undefined;
    if (branchAcc) {
      if (depth === 1) {
        branchAcc.title = title;
        branchAcc.noteClean = noteClean || undefined;
        branchAcc.calloutText = calloutText || undefined;
      }
      branchAcc.subtreeIds.add(topic.id);
      branchAcc.subtreeSize += 1;
      if (depth > branchAcc.maxDepth) branchAcc.maxDepth = depth;
      if (topic.children.length === 0) branchAcc.leafCount += 1;
      if (noteClean) branchAcc.noteWordCount += countWordsOrChars(noteClean);
      if (depth > 1 && hasValidImage) branchAcc.descendantImageCount += 1;
      for (const lbl of topic.labels ?? []) branchAcc.labels.add(lbl);
      for (const prop of topic.properties ?? []) {
        branchAcc.propertyKeys.add(prop.key);
        if (prop.kind === "number" || prop.kind === "score") branchAcc.numericPropertyCount += 1;
      }
      if (topic.task) {
        branchAcc.taskCount += 1;
        if (topic.task.status === "blocked") branchAcc.blockedTaskCount += 1;
        if (topic.task.dueDate || topic.task.startDate) branchAcc.datedTaskCount += 1;
      }
      branchAcc.citationCount += topicCitations.length;
    }

    topicBriefs.push({
      topicId: topic.id,
      parentId,
      branchId,
      depth,
      title,
      subtitle: topic.subtitle,
      edgeLabel: topic.edgeLabel,
      structure: topic.structure,
      labels: topic.labels,
      calloutText,
      noteExcerpt: noteClean ? noteClean.slice(0, 320) : undefined,
      properties: topic.properties,
      task: topic.task
        ? {
            status: topic.task.status,
            priority: topic.task.priority,
            owner: topic.task.owner,
            startDate: topic.task.startDate,
            dueDate: topic.task.dueDate,
            progress: topic.task.progress,
          }
        : undefined,
      citationCount: topicCitations.length,
      hasImage: hasValidImage,
      imageResourceId: hasValidImage && topic.image ? topic.image.resourceId : undefined,
      contentHash: hash,
    });

    // Sibling comparability check for structured properties
    if (topic.children.length >= 2) {
      const keyCounts = new Map<string, number>();
      const keyKinds: Record<string, TopicPropertyKind> = {};
      for (const child of topic.children) {
        const seenKeys = new Set<string>();
        for (const prop of child.properties ?? []) {
          if (seenKeys.has(prop.key)) continue;
          seenKeys.add(prop.key);
          keyCounts.set(prop.key, (keyCounts.get(prop.key) ?? 0) + 1);
          if (prop.kind && !keyKinds[prop.key]) keyKinds[prop.key] = prop.kind;
        }
      }
      const sharedKeys = Array.from(keyCounts.entries())
        .filter(([, count]) => count >= 2)
        .map(([k]) => k);
      if (sharedKeys.length >= 2) {
        const rows = topic.children
          .filter((child) => (child.properties?.length ?? 0) > 0)
          .map((child) => {
            const values: Record<string, string> = {};
            for (const key of sharedKeys) {
              const found = child.properties?.find((p) => p.key === key);
              if (found) values[key] = found.value;
            }
            return {
              topicId: child.id,
              title: richTextToPlainText(child.title).trim() || child.id,
              values,
            };
          });
        if (rows.length >= 2) {
          comparableProperties.push({
            parentId: topic.id,
            parentTitle: title,
            keys: sharedKeys,
            keyKinds,
            rows,
          });
        }
      }
    }

    for (const child of topic.children) {
      const nextBranch = depth === 0 ? child.id : branchId;
      inspectTopic(child, topic.id, nextBranch, depth + 1);
    }
  };

  inspectTopic(sheet.rootTopic, null, sheet.rootTopic.id, 0);

  // Index floating & summary subtrees for relationship/summary lookup.
  for (const ft of sheet.floatingTopics) {
    indexExtraSubtree(ft);
  }
  for (const sum of sheet.summaries) {
    indexExtraSubtree(sum.topic);
  }

  // Sort dated milestones chronologically
  datedMilestones.sort((a, b) => {
    const da = a.dueDate ?? a.startDate ?? "9999-99-99";
    const db = b.dueDate ?? b.startDate ?? "9999-99-99";
    return da.localeCompare(db);
  });

  // Summaries
  const summaries: PitchSummarySignal[] = sheet.summaries.map((sum) => {
    const parent = allTopics.get(sum.parentId);
    const covered = parent
      ? parent.children.slice(sum.startIndex, sum.endIndex + 1)
      : [];
    return {
      id: sum.id,
      parentId: sum.parentId,
      coveredTopicIds: covered.map((t) => t.id),
      coveredTitles: covered.map((t) => richTextToPlainText(t.title).trim() || t.id),
      summaryTopicId: sum.topic.id,
      text: richTextToPlainText(sum.topic.title).trim(),
      childrenTexts: sum.topic.children
        .map((c) => richTextToPlainText(c.title).trim())
        .filter(Boolean),
    };
  });

  // Boundaries
  const boundaries: PitchBoundarySignal[] = sheet.boundaries.map((bnd) => {
    let coveredTopicIds: string[] = [];
    if (bnd.target.kind === "subtree") {
      coveredTopicIds = [bnd.target.topicId];
    } else {
      const parent = allTopics.get(bnd.target.parentId);
      if (parent) {
        coveredTopicIds = parent.children
          .slice(bnd.target.startIndex, bnd.target.endIndex + 1)
          .map((c) => c.id);
      }
    }
    return {
      id: bnd.id,
      title: bnd.title,
      shape: bnd.shape,
      coveredTopicIds,
    };
  });

  // Relationships
  const relationships: PitchRelationshipSignal[] = sheet.relationships.map((rel) => ({
    id: rel.id,
    fromId: rel.fromId,
    fromTitle: titleById.get(rel.fromId) ?? rel.fromId,
    toId: rel.toId,
    toTitle: titleById.get(rel.toId) ?? rel.toId,
    semanticKind: rel.semanticKind ?? "relates",
    title: rel.title,
  }));

  // Finalize per-branch rollups from single-pass accumulators
  const branches: PitchBranchSignal[] = sheet.rootTopic.children.map((branch) => {
    const acc = branchAccumulators.get(branch.id)!;
    const subtreeIds = acc.subtreeIds;

    const relCount = relationships.filter(
      (r) => subtreeIds.has(r.fromId) || subtreeIds.has(r.toId),
    ).length;

    const branchSummaries = summaries
      .filter(
        (s) =>
          s.parentId === branch.id ||
          s.coveredTopicIds.some((id) => subtreeIds.has(id)),
      )
      .map((s) => s.text)
      .filter(Boolean);

    const branchBoundaries = boundaries
      .filter((b) => b.coveredTopicIds.some((id) => subtreeIds.has(id)))
      .map((b) => b.title)
      .filter((v): v is string => Boolean(v));

    return {
      topicId: branch.id,
      title: acc.title,
      subtitle: branch.subtitle,
      structure: branch.structure,
      subtreeSize: acc.subtreeSize,
      directChildCount: branch.children.length,
      leafCount: acc.leafCount,
      maxDepth: acc.maxDepth,
      hasNote: Boolean(acc.noteClean),
      noteWordCount: acc.noteWordCount,
      noteExcerpt: acc.noteClean ? acc.noteClean.slice(0, 240) : undefined,
      hasImage: Boolean(branch.image && doc.assets[branch.image.resourceId]),
      imageResourceId: branch.image && doc.assets[branch.image.resourceId] ? branch.image.resourceId : undefined,
      descendantImageCount: acc.descendantImageCount,
      hasCallout: Boolean(acc.calloutText),
      calloutText: acc.calloutText,
      labels: Array.from(acc.labels),
      propertyKeys: Array.from(acc.propertyKeys),
      numericPropertyCount: acc.numericPropertyCount,
      taskCount: acc.taskCount,
      blockedTaskCount: acc.blockedTaskCount,
      datedTaskCount: acc.datedTaskCount,
      citationCount: acc.citationCount,
      relationshipCount: relCount,
      summaryTexts: branchSummaries,
      boundaryTitles: branchBoundaries,
      contentHash: topicHashes[branch.id],
    };
  });

  // Imbalance ratio & signal density classification
  const branchSizes = branches.map((b) => b.subtreeSize);
  const maxBranchSize = branchSizes.length > 0 ? Math.max(...branchSizes) : 1;
  const minBranchSize = branchSizes.length > 0 ? Math.min(...branchSizes) : 1;
  const imbalanceRatio =
    branchSizes.length >= 2 ? Number((maxBranchSize / Math.max(1, minBranchSize)).toFixed(2)) : 1;

  const richMetadataScore =
    notesCount * 2 +
    propertiesCount +
    citationsCount * 2 +
    tasksCount +
    summaries.length * 2 +
    relationships.length;

  let signalDensity: SignalDensity;
  if (nodeCount < 15 && richMetadataScore <= 1) {
    signalDensity = "sparse";
  } else if (nodeCount >= 24 || richMetadataScore >= 8) {
    signalDensity = "rich";
  } else {
    signalDensity = "moderate";
  }

  // Gap detection
  const gaps: PitchGapSignal[] = [];

  for (const b of branches) {
    if (b.subtreeSize === 1 && !b.hasNote && b.propertyKeys.length === 0 && b.taskCount === 0) {
      gaps.push({
        kind: "thin_branch",
        severity: "info",
        topicIds: [b.topicId],
        summary: `Branch "${b.title}" has no subtopics, notes, or attributes yet.`,
        promptHint: `Add 2-3 concrete points or key evidence for "${b.title}", or merge it into an overview slide.`,
      });
    }
  }

  if (blockedItems.length > 0) {
    gaps.push({
      kind: "blocked_work",
      severity: "warn",
      topicIds: blockedItems.map((i) => i.topicId),
      summary: `${blockedItems.length} blocked task(s): ${blockedItems.slice(0, 3).map((i) => i.title).join(", ")}.`,
      promptHint: "Clarify root cause, owner, and unblocking plan before execution review.",
    });
  }

  const conflicts = relationships.filter((r) => r.semanticKind === "contradicts");
  if (conflicts.length > 0) {
    gaps.push({
      kind: "unresolved_conflict",
      severity: "warn",
      topicIds: Array.from(new Set(conflicts.flatMap((c) => [c.fromId, c.toId]))),
      summary: `${conflicts.length} explicit conflict/trade-off relationship(s): ${conflicts
        .slice(0, 2)
        .map((c) => `${c.fromTitle} <-> ${c.toTitle}`)
        .join("; ")}.`,
      promptHint: "Frame an explicit decision trade-off and alignment recommendation.",
    });
  }

  const metricNamedBranch = branches.find((b) =>
    /metric|kpi|roi|target|revenue|cost|budget|指标|数据|目标|成本|收益/i.test(b.title),
  );
  const rootTitleText = richTextToPlainText(sheet.rootTopic.title).trim() || sheet.title;
  const meaningfulIntentGoal = getMeaningfulIntentGoal(sheet.intent?.goal);
  const combinedGuideText = `${rootTitleText} ${sheet.rootTopic.subtitle ?? ""} ${sheet.intent?.scenario ?? ""} ${meaningfulIntentGoal ?? ""} ${branches.slice(0, 6).map((b) => b.title).join(" ")}`;
  const isVisualCuratorialOrGuideMap =
    tasksCount === 0 &&
    !metricNamedBranch &&
    (sheet.intent?.scenario === "teaching_explainer" ||
      VISUAL_GUIDE_CONTENT_RE.test(combinedGuideText) ||
      (images.length >= 3 && propertiesCount > 0));

  if (!anyEmpiricalMetric && (metricNamedBranch || (nodeCount >= 6 && !isVisualCuratorialOrGuideMap))) {
    gaps.push({
      kind: "missing_metrics",
      severity: "info",
      topicIds: metricNamedBranch ? [metricNamedBranch.topicId] : [sheet.rootTopic.id],
      summary: metricNamedBranch
        ? `Branch "${metricNamedBranch.title}" lacks baseline or target numerical metrics.`
        : "No quantitative metrics or baseline figures found in the mindmap.",
      promptHint: "Optionally supply baseline/target KPIs or keep qualitative framing with explicit TBD placeholders.",
    });
  }

  const kpiCandidates = extractKpiCandidates(sheet);
  const chartCandidates = extractComparableChartCandidates(sheet);
  const quadrantCandidates = extractQuadrantCandidates(sheet);

  return {
    sheetId: sheet.id,
    sheetTitle: sheet.title,
    rootTopicId: sheet.rootTopic.id,
    rootTitle: richTextToPlainText(sheet.rootTopic.title).trim() || sheet.title,
    rootSubtitle: sheet.rootTopic.subtitle,
    structure: sheet.structure,
    intent: sheet.intent,
    topology: {
      nodeCount,
      maxDepth,
      branchCount: branches.length,
      floatingCount: sheet.floatingTopics.length,
      imbalanceRatio,
      signalDensity,
      notesCount,
      propertiesCount,
      citationsCount,
      tasksCount,
    },
    branches,
    summaries,
    boundaries,
    relationships,
    comparableProperties,
    kpiCandidates,
    chartCandidates,
    quadrantCandidates,
    verbatimQuotes,
    equations,
    tasks: {
      total: tasksCount,
      byStatus: taskByStatus,
      byPriority: taskByPriority,
      blockedItems,
      datedMilestones,
      averageProgress: progressCount > 0 ? Math.round(progressSum / progressCount) : undefined,
    },
    callouts,
    labels,
    citations,
    images,
    gaps,
    topicHashes,
    topicBriefs,
  };
}

/**
 * Serializes a PitchSignalDigest into a compact, LLM-friendly structured text
 * payload strictly bounded by `maxChars` (default 16,000 chars) for Worker AI prompts.
 */
export function serializePitchSignalDigest(
  digest: PitchSignalDigest,
  maxChars = 16_000,
): string {
  const lines: string[] = [];
  const push = (line: string) => {
    if (line.length > 0) lines.push(line);
  };

  push(
    `# MINDMAP SIGNAL DIGEST: ${digest.rootTitle}${digest.rootSubtitle ? ` — ${digest.rootSubtitle}` : ""}`,
  );
  push(
    `sheetId=${digest.sheetId} structure=${digest.structure} nodes=${digest.topology.nodeCount} depth=${digest.topology.maxDepth} branches=${digest.topology.branchCount} density=${digest.topology.signalDensity} imbalance=${digest.topology.imbalanceRatio}`,
  );

  if (digest.intent) {
    const cleanGoal = getMeaningfulIntentGoal(digest.intent.goal);
    const cleanCriteria = filterMeaningfulIntentCriteria(digest.intent.criteria);
    const intentParts = [
      cleanGoal ? `goal="${cleanGoal}"` : "",
      digest.intent.scenario ? `scenario=${digest.intent.scenario}` : "",
      digest.intent.audience ? `audience="${digest.intent.audience}"` : "",
      digest.intent.tone ? `tone=${digest.intent.tone}` : "",
      digest.intent.constraints?.length ? `constraints=[${digest.intent.constraints.join("; ")}]` : "",
      cleanCriteria.length ? `criteria=[${cleanCriteria.join("; ")}]` : "",
    ].filter(Boolean);
    if (intentParts.length > 0) {
      push(`INTENT: ${intentParts.join(" | ")}`);
    }
  }

  if (digest.summaries.length > 0) {
    push("\n## SUMMARIES (high-priority conclusion seeds)");
    for (const s of digest.summaries.slice(0, 8)) {
      push(`- [${s.summaryTopicId}] "${s.text}" covering [${s.coveredTitles.join(", ")}]`);
    }
  }

  if (digest.relationships.length > 0) {
    push("\n## RELATIONSHIPS");
    for (const r of digest.relationships.slice(0, 16)) {
      push(
        `- [${r.id}] ${r.fromId}("${r.fromTitle}") --${r.semanticKind}${r.title ? `:${r.title}` : ""}--> ${r.toId}("${r.toTitle}")`,
      );
    }
  }

  if (digest.tasks.total > 0) {
    const st = digest.tasks.byStatus;
    push(
      `\n## TASK ROLLUP: total=${digest.tasks.total} done=${st.done} in_progress=${st.in_progress} todo=${st.todo} blocked=${st.blocked}${digest.tasks.averageProgress !== undefined ? ` avgProgress=${digest.tasks.averageProgress}%` : ""}`,
    );
    for (const b of digest.tasks.blockedItems.slice(0, 6)) {
      push(
        `- BLOCKED [${b.topicId}] "${b.title}"${b.priority ? ` P${b.priority}` : ""}${b.owner ? ` @${b.owner}` : ""}${b.dueDate ? ` due:${b.dueDate}` : ""}`,
      );
    }
    for (const m of digest.tasks.datedMilestones.slice(0, 8)) {
      push(
        `- MILESTONE [${m.topicId}] "${m.title}" status=${m.status}${m.startDate ? ` start:${m.startDate}` : ""}${m.dueDate ? ` due:${m.dueDate}` : ""}${m.owner ? ` @${m.owner}` : ""}`,
      );
    }
  }

  if (digest.comparableProperties.length > 0) {
    push("\n## COMPARABLE PROPERTY TABLES");
    for (const g of digest.comparableProperties.slice(0, 4)) {
      push(`Table under [${g.parentId}] "${g.parentTitle}" | cols=[${g.keys.join(", ")}]`);
      for (const row of g.rows.slice(0, 8)) {
        const vals = g.keys.map((k) => `${k}=${row.values[k] ?? "TBD"}`).join(", ");
        push(`  * [${row.topicId}] "${row.title}": ${vals}`);
      }
    }
  }

  if (digest.kpiCandidates.length > 0) {
    push("\n## KPI CANDIDATES (grounded metrics)");
    for (const kpi of digest.kpiCandidates.slice(0, 8)) {
      push(
        `- [${kpi.topicId}] ${kpi.label}: ${kpi.value}${kpi.delta ? ` (${kpi.delta})` : ""}${kpi.sample ? ` — ${kpi.sample}` : ""}`,
      );
    }
  }

  if (digest.chartCandidates.length > 0) {
    push("\n## VERIFIED CHART CANDIDATES (comparable units)");
    for (const ch of digest.chartCandidates.slice(0, 4)) {
      const seriesSummary = ch.series.map((s) => `${s.name}=[${s.values.join(",")}]`).join("; ");
      push(
        `- [${ch.parentId}] ${ch.chartType} "${ch.title}" unit=${ch.unit ?? "none"} cats=[${ch.categories.join(", ")}] ${seriesSummary}`,
      );
    }
  }

  if (digest.quadrantCandidates.length > 0) {
    push("\n## EXPLICIT 2x2 QUADRANT CANDIDATES");
    for (const q of digest.quadrantCandidates.slice(0, 3)) {
      push(
        `- [${q.parentId}] "${q.parentTitle}" X=[${q.xAxis[0]} -> ${q.xAxis[1]}] Y=[${q.yAxis[0]} -> ${q.yAxis[1]}] items=${q.items.length}`,
      );
    }
  }

  if (digest.verbatimQuotes.length > 0) {
    push("\n## VERBATIM QUOTES (evidence-quote eligible)");
    for (const q of digest.verbatimQuotes.slice(0, 6)) {
      push(
        `- [${q.citationId}] on ${q.topicId}: "${q.verbatim.slice(0, 180)}" — ${q.attribution}${q.locator ? ` (${q.locator})` : ""}`,
      );
    }
  }

  if (digest.images.length > 0) {
    push("\n## VISUAL ASSETS (existing mindmap images — reuse resourceId in visual-media or card.imageResourceId)");
    const seenRes = new Set<string>();
    for (const img of digest.images.slice(0, 16)) {
      const dupTag = seenRes.has(img.resourceId) ? " [duplicate-asset]" : "";
      seenRes.add(img.resourceId);
      const extras = [
        img.alt ? `alt="${img.alt.slice(0, 120)}"` : "",
        img.sourceUrl ? `src="${img.sourceUrl}"` : "",
      ].filter(Boolean).join(" ");
      push(
        `- resourceId="${img.resourceId}" topicId="${img.topicId}" title="${img.topicTitle}" branchId="${img.branchId}" size=${img.width}x${img.height}${extras ? ` ${extras}` : ""}${dupTag}`,
      );
    }
  }
  if (digest.citations.length > 0) {
    push("\n## CITATIONS");
    for (const c of digest.citations.slice(0, 12)) {
      push(
        `- [${c.citationId}] on ${c.topicId}("${c.topicTitle}"): ${c.sourceName}${c.locator ? ` (${c.locator})` : ""}${c.quote ? ` — "${c.quote.slice(0, 180)}"` : ""}`,
      );
    }
  }

  if (digest.gaps.length > 0) {
    push("\n## DETECTED GAPS");
    for (const g of digest.gaps.slice(0, 10)) {
      push(`- (${g.kind}/${g.severity}) ${g.summary}`);
    }
  }

  push("\n## BRANCHES & OUTLINE");
  const briefByParent = new Map<string, PitchTopicBrief[]>();
  for (const b of digest.topicBriefs) {
    if (!b.parentId) continue;
    const list = briefByParent.get(b.parentId) ?? [];
    list.push(b);
    briefByParent.set(b.parentId, list);
  }

  const renderTopicLine = (brief: PitchTopicBrief, indent: number) => {
    const pad = "  ".repeat(indent);
    const meta: string[] = [];
    if (brief.subtitle) meta.push(`sub="${brief.subtitle}"`);
    if (brief.structure) meta.push(`struct=${brief.structure}`);
    if (brief.edgeLabel) meta.push(`edge="${brief.edgeLabel}"`);
    if (brief.calloutText) meta.push(`callout="${brief.calloutText}"`);
    if (brief.task) {
      meta.push(
        `task=${brief.task.status}${brief.task.priority ? `/P${brief.task.priority}` : ""}${brief.task.owner ? `/@${brief.task.owner}` : ""}${brief.task.dueDate ? `/due:${brief.task.dueDate}` : ""}`,
      );
    }
    if (brief.properties?.length) {
      meta.push(`props={${brief.properties.map((p) => `${p.key}:${p.value}`).join("; ")}}`);
    }
    if (brief.labels?.length) meta.push(`tags=[${brief.labels.join(",")}]`);
    if (brief.noteExcerpt) meta.push(`note="${brief.noteExcerpt.slice(0, 160)}"`);
    if (brief.hasImage) meta.push(brief.imageResourceId ? `img=${brief.imageResourceId}` : "hasImage");
    if (brief.citationCount > 0) meta.push(`cites=${brief.citationCount}`);
    push(`${pad}- [${brief.topicId}] ${brief.title}${meta.length > 0 ? ` (${meta.join(" | ")})` : ""}`);
  };

  const walkOutline = (parentId: string, indent: number) => {
    const children = briefByParent.get(parentId) ?? [];
    for (const child of children) {
      renderTopicLine(child, indent);
      if (indent < 3) walkOutline(child.topicId, indent + 1);
    }
  };
  walkOutline(digest.rootTopicId, 0);

  const joined = lines.join("\n");
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, Math.max(0, maxChars - 18))}\n...[truncated]`;
}
