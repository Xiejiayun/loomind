import type {
  PitchChartCandidate,
  PitchSignalDigest,
  SlideChartSeries,
  SlideSourceRef,
  VisualMediaSlideBlock,
} from "@loomind/core";

export type PitchChartSourceMatch =
  | { matched: true; sourceTopicIds: string[] }
  | {
    matched: false;
    reason: "invalid-structure" | "no-structured-source" | "unsupported-source"
      | "unsupported-attribution" | "association-mismatch" | "ambiguous-source";
  };

type ChartData = { categories: string[]; series: SlideChartSeries[]; unit?: string };
type ChartDataInput = Partial<ChartData>;
type Mappings = { count: number; categories?: number[] };

const CHART_TYPES = new Set(["bar", "col", "line", "doughnut"]);
// Match the canonical extractor's bounds; caller-supplied digests must not cause
// an unbounded permutation search. The wider persisted chart schema is unchanged.
const MAX_SOURCE_CATEGORIES = 8;
const MAX_SOURCE_SERIES = 3;
const MAX_SOURCE_CANDIDATES = 12;

export function arePitchChartValuesEqual(left: number, right: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (left === right) return true;
  const tolerance = Number.EPSILON * 4 * Math.max(Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= tolerance;
}

const trimmed = (value: string | undefined): string => value?.trim() ?? "";

function hasCompleteData(input: ChartDataInput, maxCategories: number, maxSeries: number): input is ChartData {
  if (!Array.isArray(input.categories) || input.categories.length < 2 || input.categories.length > maxCategories
    || !Array.isArray(input.series) || input.series.length < 1 || input.series.length > maxSeries
    || (input.unit !== undefined && typeof input.unit !== "string")) return false;
  for (const category of input.categories) {
    if (typeof category !== "string" || !category.trim()) return false;
  }
  for (const series of input.series) {
    if (!series || typeof series.name !== "string" || !series.name.trim()
      || !Array.isArray(series.values) || series.values.length !== input.categories.length) return false;
    for (const value of series.values) {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;
    }
  }
  return true;
}

function hasReferenceShape(ref: SlideSourceRef): boolean {
  return Boolean(ref && typeof ref.topicId === "string" && ref.topicId.trim()
    && (ref.citationId === undefined || (typeof ref.citationId === "string" && ref.citationId.trim()))
    && (ref.locator === undefined || (typeof ref.locator === "string" && (ref.locator === "" || ref.locator.trim()))));
}

function isDataField(field: SlideSourceRef["field"]): boolean {
  return field === undefined || field === "property";
}

function hasSourceHash(topicId: string, digest: PitchSignalDigest): boolean {
  return typeof topicId === "string" && Boolean(topicId.trim())
    && Object.hasOwn(digest.topicHashes, topicId)
    && typeof digest.topicHashes[topicId] === "string" && Boolean(digest.topicHashes[topicId].trim());
}

function isSupportedCandidate(candidate: PitchChartCandidate, digest: PitchSignalDigest): boolean {
  if (!candidate || !hasCompleteData(candidate, MAX_SOURCE_CATEGORIES, MAX_SOURCE_SERIES)
    || !hasSourceHash(candidate.parentId, digest)
    || !Array.isArray(candidate.sourceRefs) || candidate.sourceRefs.length !== candidate.categories.length) return false;
  const ids = new Set<string>();
  for (const ref of candidate.sourceRefs) {
    if (!hasReferenceShape(ref) || !isDataField(ref.field) || !hasSourceHash(ref.topicId, digest)
      || ref.topicId === candidate.parentId || ids.has(ref.topicId)) return false;
    ids.add(ref.topicId);
  }
  return true;
}

/** Raw caption attribution constrains the tuple source, before normal ref pruning. */
function eligibleCategories(refs: SlideSourceRef[], candidate: PitchChartCandidate): boolean[] | null {
  if (refs.length === 0) return candidate.categories.map(() => true);
  let parentSelected = false;
  const covered = new Set<string>();
  for (const ref of refs) {
    if (!hasReferenceShape(ref) || (!isDataField(ref.field) && ref.field !== "title")) return null;
    const isParent = ref.topicId === candidate.parentId;
    const source = candidate.sourceRefs.find((entry) => entry.topicId === ref.topicId);
    if (!isParent && !source) return null;
    // A real citation somewhere in the document does not establish this tuple.
    // Point title refs may supply context, but only the structured property ref
    // can establish a citation/locator-qualified numeric attribution.
    if (ref.citationId || ref.locator) {
      if (!source || !isDataField(ref.field)
        || (ref.citationId ?? "") !== (source.citationId ?? "")
        || (ref.locator ?? "") !== (source.locator ?? "")) return null;
    }
    if (isParent) parentSelected = true;
    else if (isDataField(ref.field)) covered.add(ref.topicId);
  }
  return candidate.sourceRefs.map((ref) => parentSelected || covered.has(ref.topicId));
}

function findMappings(chart: ChartData, candidate: PitchChartCandidate, eligible: boolean[]): Mappings {
  if (trimmed(chart.unit) !== trimmed(candidate.unit)
    || chart.categories.length > candidate.categories.length || chart.series.length > candidate.series.length) return { count: 0 };

  // An unchanged complete source copy preserves even repeated display names.
  // Subsets/reorders instead need a unique joint series-and-category mapping.
  const exactOrder = chart.categories.length === candidate.categories.length
    && chart.series.length === candidate.series.length
    && chart.categories.every((name, index) => trimmed(name) === trimmed(candidate.categories[index]) && eligible[index])
    && chart.series.every((series, index) => trimmed(series.name) === trimmed(candidate.series[index].name)
      && series.values.every((value, row) => arePitchChartValuesEqual(value, candidate.series[index].values[row])));
  if (exactOrder) return { count: 1, categories: chart.categories.map((_, index) => index) };

  const seriesEdges = chart.series.map((series) => candidate.series.flatMap((source, index) =>
    trimmed(series.name) === trimmed(source.name) ? [index] : []));
  if (seriesEdges.some((edges) => edges.length === 0)) return { count: 0 };
  const result: Mappings = { count: 0 };
  const seriesMapping: number[] = [];

  const visitCategories = () => {
    const edges = chart.categories.map((name, row) => candidate.categories.flatMap((sourceName, index) =>
      eligible[index] && trimmed(name) === trimmed(sourceName)
        && chart.series.every((series, column) => arePitchChartValuesEqual(
          series.values[row], candidate.series[seriesMapping[column]].values[index],
        )) ? [index] : []));
    if (edges.some((options) => options.length === 0)) return;
    const rowOrder = edges.map((_, index) => index).sort((a, b) => edges[a].length - edges[b].length);
    const mapping: number[] = [];
    const visit = (depth: number, used: number) => {
      if (result.count >= 2) return;
      if (depth === rowOrder.length) {
        result.count += 1;
        result.categories ??= [...mapping];
        return;
      }
      const row = rowOrder[depth];
      for (const index of edges[row]) {
        if (used & (1 << index)) continue;
        mapping[row] = index;
        visit(depth + 1, used | (1 << index));
        if (result.count >= 2) return;
      }
    };
    visit(0, 0);
  };
  const visitSeries = (depth: number, used: number) => {
    if (result.count >= 2) return;
    if (depth === seriesEdges.length) {
      visitCategories();
      return;
    }
    for (const index of seriesEdges[depth]) {
      if (used & (1 << index)) continue;
      seriesMapping[depth] = index;
      visitSeries(depth + 1, used | (1 << index));
      if (result.count >= 2) return;
    }
  };
  visitSeries(0, 0);
  return result;
}

function candidateIdentity(candidate: PitchChartCandidate): string {
  // Presentation metadata and generated IDs do not create a second source.
  return JSON.stringify([
    candidate.parentId, trimmed(candidate.unit), candidate.categories.map(trimmed),
    candidate.series.map((series) => [trimmed(series.name), series.values]),
    candidate.sourceRefs.map((ref) => [ref.topicId, ref.field ?? "property", ref.citationId ?? "", ref.locator ?? ""]),
  ]);
}

export function matchPitchChartSource(block: VisualMediaSlideBlock, digest: PitchSignalDigest): PitchChartSourceMatch {
  if (block.kind !== "visual-media" || block.mediaKind !== "chart" || !CHART_TYPES.has(block.chartType ?? "")
    || !hasCompleteData(block, 16, 6)) return { matched: false, reason: "invalid-structure" };
  const candidates = digest.chartCandidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return { matched: false, reason: "no-structured-source" };
  if (candidates.length > MAX_SOURCE_CANDIDATES || !digest.topicHashes || typeof digest.topicHashes !== "object") {
    return { matched: false, reason: "unsupported-source" };
  }
  const refs = block.caption?.sourceRefs ?? [];
  if (!Array.isArray(refs) || refs.length > 16) return { matched: false, reason: "unsupported-attribution" };

  let supported = false;
  let attributionFailed = false;
  let sourceTopicIds: string[] | undefined;
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!isSupportedCandidate(candidate, digest)) continue;
    supported = true;
    const identity = candidateIdentity(candidate);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const eligible = eligibleCategories(refs, candidate);
    if (!eligible) {
      attributionFailed = true;
      continue;
    }
    const mappings = findMappings(block, candidate, eligible);
    if (mappings.count > 1) return { matched: false, reason: "ambiguous-source" };
    if (mappings.count === 0) {
      if (refs.length > 0 && findMappings(block, candidate, candidate.categories.map(() => true)).count > 0) {
        attributionFailed = true;
      }
      continue;
    }
    if (sourceTopicIds) return { matched: false, reason: "ambiguous-source" };
    sourceTopicIds = [candidate.parentId, ...mappings.categories!.map((index) => candidate.sourceRefs[index].topicId)];
  }
  if (sourceTopicIds) return { matched: true, sourceTopicIds: [...new Set(sourceTopicIds)] };
  return {
    matched: false,
    reason: !supported ? "unsupported-source" : attributionFailed ? "unsupported-attribution" : "association-mismatch",
  };
}
