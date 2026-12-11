import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck, createDocument, createSheet, createTopic, extractPitchSignals,
  type PitchChartCandidate, type PitchSignalDigest, type SlideSourceRef, type VisualMediaSlideBlock,
} from "@loomind/core";
import { arePitchChartValuesEqual, matchPitchChartSource } from "../src/pitch/chart-grounding.js";

function fixture(seriesCount = 2) {
  const doc = createDocument([createSheet("s", "Measurements", createTopic("root", "Measurements", {
    children: [
      createTopic("comparison", "Sensor comparison", {
        children: ["a", "b", "c"].map((id, index) => createTopic(id, `Sensor ${id.toUpperCase()}`, {
          properties: ([
            { key: "Latency", value: `${120 * (index + 1)}ms`, kind: "number" },
            { key: "Jitter", value: `${12 * (index + 1)}ms`, kind: "number" },
          ] as const).slice(0, seriesCount),
        })),
      }),
      createTopic("context", "Unrelated source", { note: { format: "markdown", text: "Other context." } }),
    ],
  }))]);
  const digest = extractPitchSignals(doc, "s");
  const candidate = digest.chartCandidates[0];
  if (!candidate) throw new Error("Expected a structured source candidate");
  const chart = fromCandidate(candidate);
  return { doc, digest, candidate, chart };
}

function fromCandidate(candidate: PitchChartCandidate): VisualMediaSlideBlock {
  return {
    kind: "visual-media", id: "chart", mediaKind: "chart", chartType: "bar",
    categories: [...candidate.categories], series: structuredClone(candidate.series), unit: candidate.unit,
    caption: { text: "Source measurements", epistemic: "source", sourceRefs: structuredClone(candidate.sourceRefs) },
  };
}

function select(candidate: PitchChartCandidate, rows: number[], columns = candidate.series.map((_, i) => i)): VisualMediaSlideBlock {
  return {
    ...fromCandidate(candidate), categories: rows.map((row) => candidate.categories[row]),
    series: columns.map((column) => ({
      name: candidate.series[column].name, values: rows.map((row) => candidate.series[column].values[row]),
    })),
  };
}

function withRefs(chart: VisualMediaSlideBlock, refs: SlideSourceRef[]): VisualMediaSlideBlock {
  return { ...chart, caption: { text: "Source measurements", epistemic: "source", sourceRefs: refs } };
}

function customSource(changes: Partial<PitchChartCandidate>) {
  const { digest, candidate } = fixture();
  Object.assign(candidate, changes);
  return { digest, candidate, chart: fromCandidate(candidate) };
}

const accepted = (ids = ["comparison", "a", "b", "c"]) => ({ matched: true, sourceTopicIds: ids });
const rejected = (reason = "association-mismatch") => ({ matched: false, reason });

describe("structured chart source associations", () => {
  it("accepts the real smart compiler chart without mutating its source or content", () => {
    // Two numeric properties deliberately qualify for a quadrant in the offline
    // compiler. One property exercises its actual chart path; other tests use
    // the extracted two-series candidate to exercise the wider chart contract.
    const { doc, digest } = fixture(1);
    const chart = compileSmartPitchDeck(doc, { locale: "en" }).slides.flatMap((slide) => slide.blocks)
      .find((block): block is VisualMediaSlideBlock => block.kind === "visual-media" && block.mediaKind === "chart");
    if (!chart) throw new Error("Expected a compiled source chart");
    const before = structuredClone({ chart, digest });
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
    expect({ chart, digest }).toEqual(before);
  });

  it("permits caption-free source charts while deriving their actual dependencies", () => {
    const { chart, digest } = fixture();
    delete chart.caption;
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
  });

  it.each(["bar", "col", "line", "doughnut"] as const)("allows the %s delivery choice for unchanged source data", (chartType) => {
    const { chart, digest } = fixture();
    chart.chartType = chartType;
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
  });

  it("accepts a category subset/reorder and series subset/reorder as one coherent dataset", () => {
    const { candidate, digest } = fixture();
    expect(matchPitchChartSource(select(candidate, [2, 0], [1, 0]), digest)).toEqual(accepted(["comparison", "c", "a"]));
    expect(matchPitchChartSource(select(candidate, [2, 0], [1]), digest)).toEqual(accepted(["comparison", "c", "a"]));
  });

  it.each([
    ["values swapped under unchanged labels", (chart: VisualMediaSlideBlock) => { chart.series![0].values = [240, 120, 360]; }],
    ["value borrowed from topology", (chart: VisualMediaSlideBlock, digest: PitchSignalDigest) => { chart.series![0].values[0] = digest.topology.nodeCount; }],
    ["invented category", (chart: VisualMediaSlideBlock) => { chart.categories![0] = "Invented sensor"; }],
    ["renamed series", (chart: VisualMediaSlideBlock) => { chart.series![0].name = "Duration"; }],
    ["different case", (chart: VisualMediaSlideBlock) => { chart.categories![0] = "sensor a"; }],
    ["translated label", (chart: VisualMediaSlideBlock) => { chart.categories![0] = "传感器 A"; }],
    ["only one series reordered", (chart: VisualMediaSlideBlock) => {
      chart.categories = ["Sensor C", "Sensor B", "Sensor A"];
      chart.series![0].values.reverse();
    }],
  ] as const)("rejects %s even when individual numbers exist", (_label, change) => {
    const { chart, digest } = fixture();
    change(chart, digest);
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected());
  });

  it.each([undefined, "%", "s", "MS", "milliseconds"])("does not convert or infer unit %s", (unit) => {
    const { chart, digest } = fixture();
    chart.unit = unit;
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected());
  });

  it("only trims outer label/unit whitespace and preserves the supplied output", () => {
    const { chart, digest } = fixture();
    chart.categories = chart.categories!.map((name) => ` ${name} `);
    chart.series = chart.series!.map((series) => ({ ...series, name: ` ${series.name} ` }));
    chart.unit = " ms ";
    const before = structuredClone(chart);
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
    expect(chart).toEqual(before);
    const noUnit = customSource({ unit: undefined });
    noUnit.chart.unit = " ";
    expect(matchPitchChartSource(noUnit.chart, noUnit.digest)).toEqual(accepted());
  });

  it("keeps literal percentages, tiny signed values and floating point noise distinct", () => {
    const percent = customSource({ unit: "%", series: [{ name: "Rate", values: [45, 0.45, 0] }] });
    expect(matchPitchChartSource(percent.chart, percent.digest)).toEqual(accepted());
    percent.chart.series![0].values[1] = 45;
    expect(matchPitchChartSource(percent.chart, percent.digest)).toEqual(rejected());
    const tiny = customSource({ series: [{ name: "Difference", values: [-1e-8, 0, 0.3] }] });
    tiny.chart.series![0].values[2] = 0.1 + 0.2;
    expect(matchPitchChartSource(tiny.chart, tiny.digest)).toEqual(accepted());
    tiny.chart.series![0].values[0] = -9e-8;
    expect(matchPitchChartSource(tiny.chart, tiny.digest)).toEqual(rejected());
  });

  it("cannot splice points from separate candidates into one source chart", () => {
    const { chart, digest, candidate } = fixture();
    const other = structuredClone(candidate);
    other.series[0].values[0] = 121;
    other.series[0].values[1] = 241;
    digest.chartCandidates.push(other);
    chart.series![0].values[0] = 121;
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected());
  });

  it("requires structured evidence rather than corpus co-occurrence", () => {
    const { chart, digest } = fixture();
    digest.chartCandidates = [];
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("no-structured-source"));
  });
});

describe("raw chart caption attribution", () => {
  it.each([undefined, "property", "title"] as const)("supports candidate parent selectors with field %s", (field) => {
    const { digest, candidate } = fixture();
    expect(matchPitchChartSource(withRefs(select(candidate, [2, 0]), [{ topicId: "comparison", field }]), digest))
      .toEqual(accepted(["comparison", "c", "a"]));
  });

  it.each([undefined, "property"] as const)("supports selected point coverage with field %s", (field) => {
    const { digest, candidate } = fixture();
    expect(matchPitchChartSource(withRefs(select(candidate, [2, 0]), [{ topicId: "a", field }, { topicId: "c", field }]), digest))
      .toEqual(accepted(["comparison", "c", "a"]));
  });

  it("permits broader original point refs and same-candidate title context", () => {
    const { digest, candidate } = fixture();
    const chart = select(candidate, [2, 0]);
    chart.caption!.sourceRefs.push({ topicId: "b", field: "title" });
    const before = structuredClone(chart.caption);
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted(["comparison", "c", "a"]));
    expect(chart.caption).toEqual(before);
  });

  it.each([
    [{ topicId: "a", field: "property" }],
    [{ topicId: "a", field: "title" }, { topicId: "c", field: "title" }],
    [{ topicId: "ghost", field: "property" }],
    [{ topicId: "comparison" }, { topicId: "context" }],
    [{ topicId: "comparison", field: "note" }],
    [{ topicId: "comparison" }, { topicId: "a", field: "citation" }],
  ] satisfies SlideSourceRef[][])("rejects incomplete or conflicting explicit scope %j", (...refs) => {
    const { digest, candidate } = fixture();
    expect(matchPitchChartSource(withRefs(select(candidate, [2, 0]), refs), digest)).toEqual(rejected("unsupported-attribution"));
  });

  it("allows a parent selector to supplement partial point coverage", () => {
    const { digest, candidate } = fixture();
    const chart = withRefs(select(candidate, [2, 0]), [{ topicId: "a", field: "property" }, { topicId: "comparison", field: "title" }]);
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted(["comparison", "c", "a"]));
  });

  it.each([
    { topicId: "a", field: "property", citationId: "unknown" },
    { topicId: "a", field: "property", locator: "p.12" },
    { topicId: "comparison", citationId: "some-real-citation" },
  ] satisfies SlideSourceRef[])("does not ignore citation or locator qualifiers: %j", (ref) => {
    const { digest, chart } = fixture();
    chart.caption!.sourceRefs[0] = ref;
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
  });

  it("accepts exact structured property qualifiers, without treating title refs as property claims", () => {
    const { digest, candidate } = fixture();
    candidate.sourceRefs[0] = { topicId: "a", field: "property", citationId: "citation-a", locator: "p.12" };
    const chart = fromCandidate(candidate);
    chart.caption!.sourceRefs[0] = { topicId: "a", citationId: "citation-a", locator: "p.12" };
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
    chart.caption!.sourceRefs[0].citationId = " citation-a ";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
    chart.caption!.sourceRefs[0].citationId = "citation-a";
    chart.caption!.sourceRefs[0].locator = " p.12 ";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
    chart.caption!.sourceRefs[0].locator = "p.21";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
    chart.caption!.sourceRefs[0].locator = "p.12";
    chart.caption!.sourceRefs[0].field = "title";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
  });

  it("only treats an empty optional locator as absent", () => {
    const { chart, digest } = fixture();
    chart.caption!.sourceRefs[0].locator = "";
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
    chart.caption!.sourceRefs[0].locator = " ";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
    delete chart.caption!.sourceRefs[0].locator;
    chart.caption!.sourceRefs[0].citationId = "";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
    chart.caption!.sourceRefs[0].citationId = " ";
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-attribution"));
  });
});

describe("duplicate source labels and candidate ambiguity", () => {
  it("preserves exact full-order copies with repeated labels and series names", () => {
    const { chart, digest } = customSource({
      categories: ["Repeated", "Repeated", "Other"],
      series: [{ name: "Measure", values: [10, 10, 30] }, { name: "Measure", values: [10, 10, 30] }],
    });
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
  });

  it("uses complete row vectors to resolve duplicate categories", () => {
    const { candidate, digest } = customSource({
      categories: ["Repeated", "Repeated", "Other"],
      series: [{ name: "First", values: [10, 10, 30] }, { name: "Second", values: [1, 2, 3] }],
    });
    expect(matchPitchChartSource(select(candidate, [1, 2]), digest)).toEqual(accepted(["comparison", "b", "c"]));
    expect(matchPitchChartSource(select(candidate, [1, 2], [0]), digest)).toEqual(rejected("ambiguous-source"));
  });

  it("rejects repeated reuse of one source category or one source series", () => {
    const { candidate, digest } = fixture();
    expect(matchPitchChartSource(select(candidate, [0, 0]), digest)).toEqual(rejected());
    expect(matchPitchChartSource(select(candidate, [0, 1], [0, 0]), digest)).toEqual(rejected());
  });

  it("allows an explicit point scope to disambiguate otherwise identical rows", () => {
    const { candidate, digest } = customSource({
      categories: ["Repeated", "Repeated", "Other"], series: [{ name: "Measure", values: [10, 10, 30] }],
    });
    const chart = select(candidate, [0, 2]);
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("ambiguous-source"));
    expect(matchPitchChartSource(withRefs(chart, [{ topicId: "a" }, { topicId: "c" }]), digest))
      .toEqual(accepted(["comparison", "a", "c"]));
  });

  it("counts joint series-and-category mappings instead of accepting the first series assignment", () => {
    const { candidate, digest } = customSource({
      categories: ["Repeated", "Repeated", "Other"],
      series: [{ name: "Measure", values: [1, 2, 3] }, { name: "Measure", values: [2, 1, 3] }],
    });
    const chart = select(candidate, [0, 2], [0]);
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("ambiguous-source"));
    expect(matchPitchChartSource(withRefs(chart, [{ topicId: "a" }, { topicId: "c" }]), digest))
      .toEqual(accepted(["comparison", "a", "c"]));
  });

  it("accepts uniquely identified same-name series after category and series reordering", () => {
    const { candidate, digest } = customSource({
      series: [{ name: "Measure", values: [1, 2, 3] }, { name: "Measure", values: [4, 5, 6] }],
    });
    expect(matchPitchChartSource(select(candidate, [2, 0], [1, 0]), digest)).toEqual(accepted(["comparison", "c", "a"]));
  });

  it("rejects distinct matching sources unless caption scope selects one", () => {
    const { candidate, digest, chart } = fixture();
    digest.chartCandidates.push({ ...structuredClone(candidate), id: "another", parentId: "root" });
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("ambiguous-source"));
    expect(matchPitchChartSource(withRefs(chart, [{ topicId: "comparison" }]), digest)).toEqual(accepted());
  });

  it("deduplicates equivalent source candidates with different presentation metadata", () => {
    const { candidate, digest, chart } = fixture();
    digest.chartCandidates.push({ ...structuredClone(candidate), id: "another", chartType: "line", title: "Another presentation" });
    expect(matchPitchChartSource(chart, digest)).toEqual(accepted());
  });

  it("does not collapse distinct qualifier provenance while deduplicating candidates", () => {
    const { candidate, digest, chart } = fixture();
    candidate.sourceRefs[0].citationId = "citation-a";
    const other = structuredClone(candidate);
    other.sourceRefs[0].citationId = " citation-a ";
    digest.chartCandidates.push(other);
    delete chart.caption;
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("ambiguous-source"));
  });
});

describe("chart source boundaries", () => {
  it.each([
    { categories: ["Only one"] },
    { categories: [" ", "Sensor B", "Sensor C"] },
    { series: [] },
    { series: [{ name: "Latency", values: [120, 240] }] },
    { series: [{ name: " ", values: [120, 240, 360] }] },
    { series: [{ name: "Latency", values: [120, Number.NaN, 360] }] },
    { series: [{ name: "Latency", values: [120, Number.POSITIVE_INFINITY, 360] }] },
    { chartType: undefined },
  ] satisfies Partial<VisualMediaSlideBlock>[])("rejects incomplete chart structure %j", (change) => {
    const { chart, digest } = fixture();
    expect(matchPitchChartSource({ ...chart, ...change }, digest)).toEqual(rejected("invalid-structure"));
  });

  it.each([
    ["missing parent hash", (candidate: PitchChartCandidate, digest: PitchSignalDigest) => { delete digest.topicHashes[candidate.parentId]; }],
    ["missing point hash", (_candidate: PitchChartCandidate, digest: PitchSignalDigest) => { delete digest.topicHashes.a; }],
    ["misaligned provenance", (candidate: PitchChartCandidate) => { candidate.sourceRefs.pop(); }],
    ["repeated topic identity", (candidate: PitchChartCandidate) => { candidate.sourceRefs[1] = candidate.sourceRefs[0]; }],
    ["parent used as point", (candidate: PitchChartCandidate) => { candidate.sourceRefs[0].topicId = candidate.parentId; }],
    ["non-property source field", (candidate: PitchChartCandidate) => { candidate.sourceRefs[0].field = "note"; }],
    ["incomplete source series", (candidate: PitchChartCandidate) => { candidate.series[0].values.pop(); }],
    ["non-finite source", (candidate: PitchChartCandidate) => { candidate.series[0].values[0] = Infinity; }],
    ["more than three source series", (candidate: PitchChartCandidate) => { candidate.series = Array.from({ length: 4 }, () => candidate.series[0]); }],
    ["more than eight source categories", (candidate: PitchChartCandidate) => { candidate.categories = Array.from({ length: 9 }, () => "Point"); }],
  ] as const)("fails closed for %s", (_label, change) => {
    const { chart, candidate, digest } = fixture();
    change(candidate, digest);
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-source"));
  });

  it("does not search beyond the canonical candidate limit", () => {
    const { chart, candidate, digest } = fixture();
    digest.chartCandidates = Array.from({ length: 13 }, () => structuredClone(candidate));
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected("unsupported-source"));
  });

  it("keeps wider schema-valid charts structurally valid but unsupported by smaller sources", () => {
    const { chart, digest } = fixture();
    chart.categories = Array.from({ length: 9 }, (_, i) => `Category ${i}`);
    chart.series = [{ name: "Latency", values: Array.from({ length: 9 }, (_, i) => i) }];
    expect(matchPitchChartSource(chart, digest)).toEqual(rejected());
  });

  it("shares a finite, scale-relative numeric comparison", () => {
    expect(arePitchChartValuesEqual(0.1 + 0.2, 0.3)).toBe(true);
    expect(arePitchChartValuesEqual(-1e-8, -9e-8)).toBe(false);
    expect(arePitchChartValuesEqual(0, 1e-20)).toBe(false);
    expect(arePitchChartValuesEqual(-0, 0)).toBe(true);
    expect(arePitchChartValuesEqual(4e307, -4e307)).toBe(false);
    expect(arePitchChartValuesEqual(Infinity, Infinity)).toBe(false);
    expect(arePitchChartValuesEqual(NaN, NaN)).toBe(false);
  });
});
