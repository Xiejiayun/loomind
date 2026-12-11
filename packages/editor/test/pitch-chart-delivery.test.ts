import { inflateRawSync } from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, getPresentationTheme, PitchDeckV2Schema, projectPitchChart,
  type PitchChartInput, type PitchSlideV2 } from "@loomind/core";
import { PitchChart } from "../src/pitch/PitchChart.js";
import { ChartDataNotes } from "../src/pitch/ChartDataNotes.js";
import { chartTextWidth, describeChartForDelivery, fitChartName, getSlideChartData, wrapChartText } from "../src/pitch/chart-presentation.js";
import { resolveActivePitchDeck } from "../src/pitch/compiler.js";
import { exportPitchV2ToPptx } from "../src/pitch/pptx-export.js";

const theme = getPresentationTheme("editorial-porcelain");
const render = (input: PitchChartInput) => renderToStaticMarkup(React.createElement(PitchChart, { ...input, theme }));
const attr = (tag: string, name: string) => tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];
const marks = (html: string) => html.match(/<(?:rect|circle|path)\b[^>]*data-chart-mark="[^"]+"[^>]*>/g) ?? [];

function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Missing ZIP directory");
  let offset = view.getUint32(end + 16, true);
  const files = new Map<string, Uint8Array>();
  for (let count = 0; count < view.getUint16(end + 10, true); count++) {
    const method = view.getUint16(offset + 10, true), size = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true), extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(raw) : raw);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}
const xml = (archive: Map<string, Uint8Array>, name: string) => new TextDecoder().decode(archive.get(name));
const singleChart = (archive: Map<string, Uint8Array>) => {
  const names = [...archive.keys()].filter(name => /^ppt\/charts\/chart\d+\.xml$/.test(name));
  expect(names).toHaveLength(1);
  return xml(archive, names[0]);
};
function slide(input: PitchChartInput): PitchSlideV2 {
  return { slideId: "chart-slide", archetype: "split-insight-visual", variant: "chart-dominant", headline: "Chart fidelity", headlineEpistemic: "synthesis",
    blocks: [{ kind: "visual-media", id: "chart", mediaKind: "chart", ...input,
      categories: input.categories ? [...input.categories] : undefined,
      series: input.series?.map(item => ({ name: item.name, values: [...item.values] })) }],
    speakerNotes: { talkingPoints: ["Authored note stays unchanged."], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {} };
}
async function exported(input: PitchChartInput, withContext = false) {
  const rawSlide = slide(input);
  if (withContext) rawSlide.blocks.push({ kind: "callout", id: "context", tone: "warning", label: "Data context",
    content: { text: "Synthetic values for chart fidelity checks only.", epistemic: "synthesis", sourceRefs: [] } });
  return exportedSlides([rawSlide]);
}
async function exportedSlides(slides: PitchSlideV2[]) {
  const doc = createDocument([createSheet("sheet", "Chart fixture", createTopic("root", "Chart fixture"))]);
  const deck = resolveActivePitchDeck(doc, { locale: "en" }); deck.slides = slides;
  expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
  const original = JSON.stringify(deck);
  const archive = unzip(await exportPitchV2ToPptx(doc, deck, "chart.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" }) as Uint8Array);
  expect(JSON.stringify(deck)).toBe(original);
  return archive;
}
function nativeChartCaches(archive: Map<string, Uint8Array>) {
  return [...archive.keys()].filter(name => /^ppt\/charts\/chart\d+\.xml$/.test(name)).map(name => {
    const chart = xml(archive, name);
    const points = (field: string) => [...(chart.match(new RegExp(`<c:${field}>[\\s\\S]*?<\\/c:${field}>`))?.[0] ?? "")
      .matchAll(/<c:pt idx="\d+"><c:v>(.*?)<\/c:v><\/c:pt>/g)].map(match => match[1]);
    return { chart, name: points("tx")[0], categories: points("cat"), values: points("val").map(Number) };
  });
}

describe("Pitch chart delivery", () => {
  it("keeps doughnut zeros empty and discloses a signed multi-series projection without mutating data", () => {
    const zero: PitchChartInput = { chartType: "doughnut", categories: ["A", "B"], series: [{ name: "Total", values: [0, 0] }] };
    const html = render(zero);
    expect(marks(html)).toHaveLength(0);
    expect(html).toContain('data-chart-empty-ring="true"');
    expect(html).toMatch(/data-chart-total="true"[^>]*>0<\/text>/);
    expect(html).toContain("All values are zero");
    expect(html).not.toContain('data-chart-label="share"');
    expect(html).not.toContain("Share of total:");
    const mixed = { ...zero, series: [{ name: "One", values: [-2, 3] }, { name: "Two", values: [5, -1] }] };
    const original = JSON.stringify(mixed), output = render(mixed);
    expect(output).toContain('data-chart-type="bar"');
    expect(output).toContain("Negative values and multiple series shown as grouped bars");
    expect(marks(output).map(mark => Number(attr(mark, "data-chart-value")))).toEqual([-2, 5, 3, -1]);
    expect(output).toContain("Series 2 (Two): -1");
    expect(JSON.stringify(mixed)).toBe(original);
    const positiveTotal = render({ ...zero, series: [{ name: "One", values: [0, 2] }] });
    expect(marks(positiveTotal)).toHaveLength(1);
    expect([...positiveTotal.matchAll(/data-chart-label="share"/g)]).toHaveLength(2);
    expect(positiveTotal).toContain("Share of total: 0%");
    expect(positiveTotal).toContain("Share of total: 100%");
  });

  it.each(["bar", "col"] as const)("keeps exact zero and proportional tiny nonzero %s extents", chartType => {
    const html = render({ chartType, categories: ["Negative", "Positive", "Zero", "Tiny"], series: [{ name: "Value", values: [-1, 1, 0, 1e-20] }] });
    const output = marks(html), extent = chartType === "bar" ? "width" : "height";
    expect(output).toHaveLength(4);
    expect(Number(attr(output[2], extent))).toBe(0);
    expect(Number(attr(output[3], extent))).toBeGreaterThan(0);
    expect(Number(attr(output[3], extent)) / Number(attr(output[1], extent))).toBeCloseTo(1e-20, 30);
    const baseline = html.match(/<line\b[^>]*data-chart-zero-baseline="true"[^>]*>/)![0];
    if (chartType === "bar") expect(Number(attr(output[0]!, "x")) + Number(attr(output[0]!, "width"))).toBeCloseTo(Number(attr(baseline, "x1")), 8);
    else expect(Number(attr(output[1], "y")) + Number(attr(output[1], "height"))).toBeCloseTo(Number(attr(baseline, "y1")), 8);
  });

  it("does not invent missing or unsupported values and exposes their complete readable details", () => {
    for (const input of [
      { chartType: "bar" as const, categories: ["A", "B"], series: [{ name: "Partial", values: [9] }] },
      { chartType: "line" as const, categories: ["A"], series: [{ name: "Range", values: [1e308] }] },
    ]) {
      const output = render(input);
      expect(marks(output)).toHaveLength(0);
      expect(output).not.toContain('data-chart-type="bar"');
      expect(output).not.toContain("State:");
      expect(output).not.toContain("value-count");
      expect(output).not.toContain("value-range");
    }
    const partial: PitchChartInput = { chartType: "bar", categories: ["A", "B"], series: [{ name: "Partial", values: [9] }, { name: "Extra", values: [1, 2, 3] }] };
    const details = describeChartForDelivery(partial, projectPitchChart(partial), "en");
    expect(details).toContain("Series 1 (Partial): Missing value");
    expect(details).toContain("Additional value 3: 3");
    expect(details).toContain("Series 2: Extra");
    const chinese = describeChartForDelivery(partial, projectPitchChart(partial), "zh");
    expect(chinese).toContain("图表数据不完整");
    expect(chinese).toContain("分类 2: B");
    expect(chinese).not.toContain("Category");
  });

  it.each([1, 2, 3])("keeps %i long line category labels within their plot and separate", count => {
    const categories = Array.from({ length: count }, (_, index) => `${"Wide category name ".repeat(12)}${index + 1}`);
    const html = render({ chartType: "line", categories, series: [{ name: "Value", values: categories.map((_, index) => index + 1) }] });
    const plot = html.match(/<rect\b[^>]*data-chart-plot="true"[^>]*>/)![0];
    const left = Number(attr(plot, "x")), right = left + Number(attr(plot, "width"));
    const labels = [...html.matchAll(/(<text[^>]*data-chart-label="category"[^>]*>)(.*?)<\/text>/g)];
    expect(labels).toHaveLength(count);
    const boxes = labels.map(([, tag, text]) => {
      const x = Number(attr(tag, "x")), width = chartTextWidth(text, 12), anchor = attr(tag, "text-anchor");
      return { left: x - (anchor === "middle" ? width / 2 : anchor === "end" ? width : 0), right: x + (anchor === "middle" ? width / 2 : anchor === "end" ? 0 : width) };
    });
    for (const [index, box] of boxes.entries()) {
      expect(box.left).toBeGreaterThanOrEqual(left);
      expect(box.right).toBeLessThanOrEqual(right);
      if (index) expect(box.left - boxes[index - 1].right).toBeGreaterThanOrEqual(12);
      expect(html).toContain(categories[index]);
    }
    if (count === 1) expect(attr(labels[0][1], "text-anchor")).toBe("middle");
  });

  it("keeps dense groups separate and makes shortened common-prefix labels distinguishable", () => {
    const categories = Array.from({ length: 16 }, (_, index) => `A long shared category prefix with a unique ending ${index + 1}`);
    const series = Array.from({ length: 6 }, (_, index) => ({ name: `A long shared series prefix with a unique ending ${index + 1}`, values: categories.map((_, ci) => ci + index) }));
    const html = render({ chartType: "bar", categories, series, unit: "milligrams per sample collection" });
    expect(marks(html)).toHaveLength(96);
    const ordered = marks(html).map(tag => ({ y: Number(attr(tag, "y")), height: Number(attr(tag, "height")) }));
    for (let index = 1; index < ordered.length; index++) expect(ordered[index].y).toBeGreaterThanOrEqual(ordered[index - 1].y + ordered[index - 1].height);
    const categoryLabels = html.match(/<text[^>]*data-chart-label="category"[^>]*>/g)!;
    expect(categoryLabels.length).toBeGreaterThan(1);
    expect(categoryLabels.length).toBeLessThan(categories.length);
    // Mobile fallback fonts measured 19.1 SVG units high at this text size.
    for (let index = 1; index < categoryLabels.length; index++) {
      expect(Number(attr(categoryLabels[index], "y")) - Number(attr(categoryLabels[index - 1], "y"))).toBeGreaterThan(20);
    }
    const visibleLegend = [...html.matchAll(/<text[^>]*data-chart-label="legend"[^>]*>(.*?)<\/text>/g)].map(match => match[1]);
    expect(new Set(visibleLegend).size).toBe(6);
    for (const [index, label] of visibleLegend.entries()) expect(label).toContain(String(index + 1));
    expect(new Set(categories.map((name, index) => fitChartName(name, 70, 12, index))).size).toBe(16);
    const rawSlide = slide({ chartType: "bar", categories, series });
    const before = JSON.stringify(rawSlide);
    const sections = getSlideChartData(rawSlide, "en");
    const notes = renderToStaticMarkup(React.createElement(ChartDataNotes, { sections, locale: "en" }));
    expect(notes).toContain('aria-label="Chart data"');
    expect(notes).toContain("text-sm");
    for (const [ci, category] of categories.entries()) {
      expect(sections[0].description).toContain(`Category ${ci + 1}: ${category}`);
      for (const [si, item] of series.entries()) expect(sections[0].description).toContain(`Series ${si + 1} (${item.name}): ${item.values[ci]}`);
    }
    expect(sections[0].description.length).toBeGreaterThan(2400);
    expect(JSON.stringify(rawSlide)).toBe(before);
  });

  it("keeps independent chart disclosures for schema-valid duplicate block IDs", () => {
    const sections = [{ blockId: "same", description: "First chart: 11" }, { blockId: "same", description: "Second chart: 22" }];
    const output = ChartDataNotes({ sections, locale: "en" })!;
    const disclosures = React.Children.toArray(output.props.children).filter(React.isValidElement);
    expect(disclosures).toHaveLength(2);
    expect(new Set(disclosures.map(item => item.key)).size).toBe(2);
    const html = renderToStaticMarkup(output);
    for (const section of sections) expect(html).toContain(section.description);
  });

  it("wraps chart status at English word boundaries within the native label budget", () => {
    const status = "Chart data is incomplete: Category and value counts differ";
    const width = 494.88;
    const lines = wrapChartText(status, width, 14, 3);
    expect(lines).toHaveLength(2);
    expect(lines.join(" ")).toBe(status);
    expect(lines[1]).toBe("differ");
    for (const line of lines) expect(chartTextWidth(line, 14)).toBeLessThanOrEqual(width);
  });

  it.each(["ABCDEFGHIJKLMNOPQRSTUVWXYZ", "数据不完整请检查全部类别与数值", "👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦"])("keeps grapheme fallback for unspaced chart text %s", text => {
    const lines = wrapChartText(text, 60, 12, 6);
    expect(lines.join("")).toBe(text);
    for (const line of lines) expect(chartTextWidth(line, 12)).toBeLessThanOrEqual(60);
    const capped = wrapChartText(text.repeat(5), 60, 12, 2);
    expect(capped).toHaveLength(2);
    expect(capped[1].endsWith("…")).toBe(true);
    for (const line of capped) expect(chartTextWidth(line, 12)).toBeLessThanOrEqual(60);
  });

  it("exports signed grouped native data, complete workbook cells and literal percent formats", async () => {
    const archive = await exported({ chartType: "doughnut", categories: ["Original A", "Original B"],
      series: [{ name: "Actual", values: [-0.45, 45] }, { name: "Comparison", values: [0.001, 12] }], unit: "%" });
    const chart = singleChart(archive);
    expect(chart).toContain('<c:barDir val="bar"/>');
    expect(chart).toContain('<c:grouping val="clustered"/>');
    expect(chart).toContain('<c:orientation val="maxMin"/>');
    expect(chart).toContain('<c:tickLblPos val="none"/>');
    expect(chart).toContain('<c:manualLayout>');
    expect(chart).not.toContain('<c:showPercent val="1"/>');
    expect(chart).toContain('&quot;%&quot;');
    expect(chart).toContain('formatCode="0.000&quot;%&quot;;-0.000&quot;%&quot;;0&quot;%&quot;"');
    for (const [, code] of chart.matchAll(/<c:numFmt\b[^>]*formatCode="([^"]*)"/g)) expect(code).not.toContain("#");
    for (const number of [-0.45, 45, 0.001, 12]) expect(chart).toContain(`<c:v>${number}</c:v>`);
    for (const name of ["Original A", "Original B", "Actual", "Comparison"]) expect(chart).toContain(name);
    const workbookEntry = [...archive].find(([name]) => name.startsWith("ppt/embeddings/") && name.endsWith(".xlsx"))!;
    const workbook = unzip(workbookEntry[1]);
    const cells = [...workbook].filter(([name]) => /xl\/worksheets\/sheet\d+\.xml/.test(name)).map(([, bytes]) => new TextDecoder().decode(bytes)).join("\n");
    for (const number of [-0.45, 45, 0.001, 12]) expect(cells).toContain(`<v>${number}</v>`);
    const notes = xml(archive, "ppt/notesSlides/notesSlide1.xml");
    expect(notes).toContain("Authored note stays unchanged.");
    expect(notes).toContain("Negative values and multiple series shown as grouped bars");
    expect(notes).toContain("Series 2 (Comparison): 0.001");
    expect(xml(archive, "ppt/slides/slide1.xml")).toContain("Chart type: Doughnut");
  });

  it("keeps independent native chart data and Notes for repeated block IDs", async () => {
    const inputs: PitchChartInput[] = [
      { chartType: "bar", categories: ["First A", "First B"], series: [{ name: "First series", values: [11, 12] }], unit: "%" },
      { chartType: "col", categories: ["Second A", "Second B"], series: [{ name: "Second series", values: [21, 22] }], unit: "ms" },
    ];
    const rawSlide = slide(inputs[0]);
    rawSlide.blocks.push(slide(inputs[1]).blocks[0]);
    const archive = await exportedSlides([rawSlide]);
    const charts = nativeChartCaches(archive);
    expect(charts).toHaveLength(2);
    for (const [index, input] of inputs.entries()) {
      expect(charts[index]).toMatchObject({ name: input.series![0].name, categories: input.categories, values: input.series![0].values });
      expect(charts[index].chart).toContain(`&quot;${input.unit}&quot;`);
      expect(charts[index].chart).not.toContain(`&quot;${inputs[1 - index].unit}&quot;`);
    }
    const notes = xml(archive, "ppt/notesSlides/notesSlide1.xml");
    for (const [index, input] of inputs.entries()) {
      expect(notes).toContain(`Chart data ${index + 1}`);
      expect(notes).toContain(`Unit: ${input.unit}`);
      for (const [categoryIndex, category] of input.categories!.entries()) {
        expect(notes).toContain(`Category ${categoryIndex + 1}: ${category}`);
        expect(notes).toContain(`Series 1 (${input.series![0].name}): ${input.series![0].values[categoryIndex]}`);
      }
    }
  });

  it("pairs repeated slide IDs with their own native chart and Notes before filtering hidden slides", async () => {
    const inputs: PitchChartInput[] = [
      { chartType: "bar", categories: ["Hidden category"], series: [{ name: "Hidden series", values: [99] }], unit: "hidden-unit" },
      { chartType: "bar", categories: ["Visible first"], series: [{ name: "First series", values: [11] }], unit: "%" },
      { chartType: "col", categories: ["Visible second"], series: [{ name: "Second series", values: [22] }], unit: "ms" },
    ];
    const slides = inputs.map(input => slide(input));
    slides[0].hidden = true;
    const archive = await exportedSlides(slides);
    const charts = nativeChartCaches(archive);
    expect(charts).toHaveLength(2);
    for (const [index, input] of inputs.slice(1).entries()) {
      expect(charts[index]).toMatchObject({ name: input.series![0].name, categories: input.categories, values: input.series![0].values });
      expect(charts[index].chart).toContain(`&quot;${input.unit}&quot;`);
      const notes = xml(archive, `ppt/notesSlides/notesSlide${index + 1}.xml`);
      expect(notes).toContain(`Category 1: ${input.categories![0]}`);
      expect(notes).toContain(`Series 1 (${input.series![0].name}): ${input.series![0].values[0]}`);
      for (const other of inputs.filter(item => item !== input)) {
        expect(notes).not.toContain(other.categories![0]);
        expect(notes).not.toContain(other.series![0].name);
      }
    }
  });

  it("keeps all-zero native data real and does not create numeric charts for unsupported ranges", async () => {
    const zero = await exported({ chartType: "doughnut", categories: ["A", "B"], series: [{ name: "Zero", values: [0, 0] }] });
    const zeroChart = singleChart(zero);
    expect(zeroChart).toContain('<c:doughnutChart>');
    // pptxgenjs 3.x hardcodes inherited donut defaults; every point must
    // explicitly override them, which is the effective OOXML label state.
    const pointLabels = [...zeroChart.matchAll(/<c:dLbl>.*?<\/c:dLbl>/gs)].map(match => match[0]);
    expect(pointLabels).toHaveLength(2);
    for (const point of pointLabels) {
      expect(point).toContain('<c:showPercent val="0"/>');
      expect(point).toContain('<c:showCatName val="0"/>');
      expect(point).toContain('<c:showVal val="0"/>');
    }
    expect([...zeroChart.match(/<c:numCache>.*?<\/c:numCache>/s)![0].matchAll(/<c:v>(.*?)<\/c:v>/g)].map(match => match[1])).toEqual(["0", "0"]);
    expect(xml(zero, "ppt/slides/slide1.xml")).toContain("All values are zero");
    for (const values of [[1e308], [Number.MIN_VALUE]]) {
      const invalid = await exported({ chartType: "bar", categories: ["Exact source"], series: [{ name: "Range", values }] });
      expect([...invalid.keys()].filter(name => name.startsWith("ppt/charts/") && !name.endsWith("/"))).toEqual([]);
      expect([...invalid.keys()].filter(name => name.startsWith("ppt/embeddings/") && !name.endsWith("/"))).toEqual([]);
      expect(xml(invalid, "ppt/notesSlides/notesSlide1.xml")).toContain(String(values[0]));
      expect(xml(invalid, "ppt/slides/slide1.xml")).toContain("Values exceed the supported chart range");
    }
  });

  it("keeps high-precision native data in Notes when its direct labels cannot fit", async () => {
    const values = [-2.12345e-8, 0, 1.12345e-8];
    const archive = await exported({ chartType: "bar", categories: ["Negative", "Zero", "Positive"], series: [{ name: "Precise", values }], unit: "ms" }, true);
    const chart = singleChart(archive);
    expect(chart).not.toContain('<c:showVal val="1"/>');
    expect(chart).toContain('0.00000E+00');
    for (const number of values) {
      expect(chart).toContain(`<c:v>${number}</c:v>`);
      expect(xml(archive, "ppt/notesSlides/notesSlide1.xml")).toContain(String(number));
    }
    expect(xml(archive, "ppt/slides/slide1.xml")).toContain("Full data in Notes");
  });

  it("retains ordinary currency and single-category native values", async () => {
    for (const input of [
      { chartType: "bar" as const, categories: ["A", "B", "C"], series: [{ name: "Currency", values: [-12.5, 0, 24.125] }], unit: "$" },
      { chartType: "line" as const, categories: ["Only"], series: [{ name: "Single", values: [0.001] }], unit: "ms" },
    ]) expect(singleChart(await exported(input, true))).toContain('<c:showVal val="1"/>');
  });

  it("reserves native grouped-row height even when the point count permits direct labels", async () => {
    const categories = ["A", "B", "C", "D", "E", "F"];
    const archive = await exported({ chartType: "bar", categories, series: [{ name: "First", values: [1, 2, 3, 4, 5, 6] }, { name: "Second", values: [2, 3, 4, 5, 6, 7] }] }, true);
    const chart = singleChart(archive);
    expect(chart).not.toContain('<c:showVal val="1"/>');
    expect([...chart.matchAll(/<c:numCache>/g)]).toHaveLength(2);
  });

  it("reduces crowded horizontal native tick density while retaining its signed domain and unit", async () => {
    const input: PitchChartInput = { chartType: "bar", categories: ["Negative", "Zero", "Positive"], series: [{ name: "Precise ticks", values: [-0.00002, 0, 0.00001] }], unit: "ms" };
    const projection = projectPitchChart(input);
    if (projection.status !== "ready" || !projection.domain) throw new Error("Expected a finite domain");
    const chart = singleChart(await exported(input, true));
    expect(chart).toContain(`<c:min val="${projection.domain.min}"/>`);
    expect(chart).toContain(`<c:max val="${projection.domain.max}"/>`);
    const major = Number(chart.match(/<c:majorUnit val="([^"]+)"/)![1]);
    expect(major).toBeGreaterThan(projection.domain.majorUnit);
    expect(major / projection.domain.majorUnit).toBeCloseTo(Math.round(major / projection.domain.majorUnit), 12);
    expect(chart).toContain('&quot;ms&quot;');
  });

  it("keeps native tick spacing finite for supported large signed values", async () => {
    const values = [-4e307, 3e307];
    const input: PitchChartInput = { chartType: "bar", categories: ["Negative", "Positive"], series: [{ name: "Large finite values", values }], unit: "ms" };
    const projection = projectPitchChart(input);
    if (projection.status !== "ready" || !projection.domain) throw new Error("Expected a supported large domain");
    const chart = singleChart(await exported(input, true));
    for (const number of values) expect(chart).toContain(`<c:v>${number}</c:v>`);
    expect(chart).toContain(`<c:min val="${projection.domain.min}"/>`);
    expect(chart).toContain(`<c:max val="${projection.domain.max}"/>`);
    const major = Number(chart.match(/<c:majorUnit val="([^"]+)"/)![1]);
    expect(Number.isFinite(major)).toBe(true);
    expect(major).toBeGreaterThan(projection.domain.majorUnit);
    expect(major / projection.domain.majorUnit).toBeCloseTo(Math.round(major / projection.domain.majorUnit), 12);
  });
});
