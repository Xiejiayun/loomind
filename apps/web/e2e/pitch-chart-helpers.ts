import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type { MindmapDocument, PitchSlideV2, PresentationThemeId, VisualMediaSlideBlock } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

export type ChartSource = VisualMediaSlideBlock & Required<Pick<VisualMediaSlideBlock, "chartType" | "categories" | "series">>;
export type ChartFixtureKind = "semantics" | "density" | "boundaries";
export const chartThemes = ["editorial-porcelain", "midnight-tech"] as const;
const fixtureHashes = {
  semantics: "a6ff51d13c43836adbe27315a69b702bc531b0685a47e6fcc9c94a9bdae2a45e",
  density: "f7b173ee54fbe4e5c2900396b6b01199ca73f4543c15c7494572f0f71a71ed03",
  boundaries: "3a521b9fa322bdd07ada7fc0fa7077c631b8ec8865e58bb4bc30c568a4c1147f",
};

export async function chartFixture(kind: ChartFixtureKind, theme: PresentationThemeId) {
  const text = await readFile(new URL(`./fixtures/pitch-chart-${kind}.loomind.json`, import.meta.url), "utf8");
  // Git's Windows checkout may use CRLF; the immutable authored JSON uses LF.
  expect(createHash("sha256").update(text.replaceAll("\r\n", "\n")).digest("hex"), "Frozen chart source content").toBe(fixtureHashes[kind]);
  const doc = JSON.parse(text) as MindmapDocument;
  doc.sheets[0].pitchDeck!.theme.themeId = theme;
  return doc;
}

export function sourceChart(slide: PitchSlideV2): ChartSource {
  const block = slide.blocks.find(item => item.kind === "visual-media" && item.mediaKind === "chart");
  if (!block || block.kind !== "visual-media" || !block.chartType || !block.categories || !block.series) throw new Error(`Missing fixed chart ${slide.slideId}`);
  return block as ChartSource;
}

export function expectedChart(slide: PitchSlideV2) {
  const state = ["chart-i01", "chart-i02"].includes(slide.slideId) ? "incomplete"
    : ["chart-x01", "chart-x02"].includes(slide.slideId) ? "unavailable-range" : "ready";
  const fallback = ["chart-d05", "chart-d06", "chart-d07"].includes(slide.slideId);
  return { state, fallback, renderType: fallback ? "bar" : sourceChart(slide).chartType };
}

export function expectCompleteChartDescription(description: string, source: ChartSource) {
  const lines = description.split(/\r?\n/).map(line => line.trim());
  const categoryStarts = lines.flatMap((line, index) => /^Category \d+: /.test(line) ? [index] : []);
  expect(categoryStarts, "Complete category mapping, not just repeated numeric tokens").toHaveLength(source.categories.length);
  for (const [categoryIndex, category] of source.categories.entries()) {
    const start = categoryStarts[categoryIndex]; expect(lines[start]).toBe(`Category ${categoryIndex + 1}: ${category}`);
    for (const [seriesIndex, series] of source.series.entries()) {
      const value = series.values[categoryIndex];
      expect(lines[start + seriesIndex + 1], "Exact original series/category/value association")
        .toBe(`Series ${seriesIndex + 1} (${series.name}): ${value === undefined ? "Missing value" : String(value)}`);
    }
  }
  for (const [seriesIndex, series] of source.series.entries()) {
    const header = lines.indexOf(`Series ${seriesIndex + 1}: ${series.name}`);
    for (let index = source.categories.length; index < series.values.length; index++) {
      expect(header, "Extra values remain associated with their original series").toBeGreaterThanOrEqual(0);
      expect(lines[header + index - source.categories.length + 1]).toBe(`Additional value ${index + 1}: ${String(series.values[index])}`);
    }
  }
  if (source.unit) expect(lines).toContain(`Unit: ${source.unit}`);
  if (source.sampleNote) expect(lines).toContain(`Sample: ${source.sampleNote}`);
}

export async function chartBackup(page: Page, testInfo: TestInfo, name: string) {
  const viewport = page.viewportSize(); await page.setViewportSize({ width: 1280, height: 900 });
  const dialog = await openFileDialog(page, "Export"); const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Loomind full backup/ }).click();
  const path = testInfo.outputPath(`${name}.loomind.json`); await (await pending).saveAs(path);
  const doc = JSON.parse(await readFile(path, "utf8")) as MindmapDocument;
  await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
  if (viewport) await page.setViewportSize(viewport);
  return doc;
}

export async function importChartFixture(page: Page, doc: MindmapDocument, testInfo: TestInfo) {
  const viewport = page.viewportSize(); await page.setViewportSize({ width: 1280, height: 900 });
  await openBlankEditor(page); const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles({ name: "SYNTHETIC-chart-fidelity.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await confirmImport(dialog); await expect(dialog).toBeHidden();
  const before = await chartBackup(page, testInfo, "before-chart");
  expect(before.sheets[0].pitchDeck!.slides).toEqual(doc.sheets[0].pitchDeck!.slides);
  if (viewport) await page.setViewportSize(viewport);
  if ((viewport?.width ?? 1280) < 600) await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeVisible();
  return before;
}

export async function showChartSlide(page: Page, index: number, slideId: string) {
  await page.getByRole("dialog", { name: "Pitch Mode", exact: true }).focus();
  await page.keyboard.press("Home");
  for (let count = 0; count < index; count += 1) await page.keyboard.press("ArrowRight");
  const stage = page.locator(".mindmap-pitch-slide [data-pitch-slide-id]");
  await expect(stage).toHaveAttribute("data-pitch-slide-id", slideId);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  return stage;
}

export async function readChartGeometry(page: Page) {
  return page.locator(".mindmap-pitch-slide svg[data-chart-state]").evaluate(svg => {
    const number = (element: Element, attribute: string) => Number(element.getAttribute(attribute));
    const box = (value: DOMRect | SVGRect) => ({ x: value.x, y: value.y, width: value.width, height: value.height, right: value.x + value.width, bottom: value.y + value.height });
    const rect = (element: Element) => ({ x: number(element, "x"), y: number(element, "y"), width: number(element, "width"), height: number(element, "height") });
    const plot = svg.querySelector("[data-chart-plot]"); const zero = svg.querySelector("[data-chart-zero-baseline]");
    return { state: svg.getAttribute("data-chart-state"), requestedType: svg.getAttribute("data-chart-requested-type"), renderType: svg.getAttribute("data-chart-type"),
      notice: svg.getAttribute("data-chart-notice"), min: number(svg, "data-chart-axis-min"), max: number(svg, "data-chart-axis-max"),
      title: svg.querySelector("title")?.textContent, description: svg.querySelector("desc")?.textContent,
      screen: box(svg.getBoundingClientRect()), plot: plot ? rect(plot) : null,
      zero: zero ? { x1: number(zero, "x1"), y1: number(zero, "y1"), x2: number(zero, "x2"), y2: number(zero, "y2") } : null,
      emptyRing: svg.querySelectorAll("[data-chart-empty-ring]").length, total: svg.querySelector("[data-chart-total]")?.textContent,
      marks: [...svg.querySelectorAll("[data-chart-mark]")].map(element => ({ kind: element.getAttribute("data-chart-mark"), series: number(element, "data-chart-series-index"),
        category: number(element, "data-chart-category-index"), value: number(element, "data-chart-value"), ...rect(element),
        cx: number(element, "cx"), cy: number(element, "cy"), radius: number(element, "r"), path: element.getAttribute("d"), fill: getComputedStyle(element).fill })),
      lines: [...svg.querySelectorAll("[data-chart-line-series]")].map(element => ({ series: number(element, "data-chart-line-series"), points: element.getAttribute("points") })),
      labels: [...svg.querySelectorAll<SVGTextElement>("text")].map(element => {
        const bounds = element.getBBox(); const matrix = element.getScreenCTM();
        if (!matrix) throw new Error("Unrendered SVG label");
        const corners = [[bounds.x, bounds.y], [bounds.x + bounds.width, bounds.y], [bounds.x, bounds.y + bounds.height], [bounds.x + bounds.width, bounds.y + bounds.height]]
          .map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
        const left = Math.min(...corners.map(point => point.x)); const top = Math.min(...corners.map(point => point.y));
        const right = Math.max(...corners.map(point => point.x)); const bottom = Math.max(...corners.map(point => point.y));
        return { role: element.getAttribute("data-chart-label") ?? (element.hasAttribute("data-chart-status") ? "status" : "other"), text: element.textContent ?? "",
          box: { x: left, y: top, right, bottom }, local: box(bounds),
          screenFontPx: Number.parseFloat(getComputedStyle(element).fontSize) * Math.hypot(matrix.a, matrix.b), fill: getComputedStyle(element).fill };
      }),
    };
  });
}

// Compute circular-arc sweeps from the actual SVG path endpoints and flags.
// This does not read the renderer's fractional data attributes or import its scale.
function circularOuterFraction(path: string) {
  const tokens = path.match(/[a-df-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? [];
  let index = 0, x = 0, y = 0; const arcs: { radius: number; sweep: number }[] = [];
  while (index < tokens.length) {
    const command = tokens[index++];
    if (command === "M" || command === "L") { x = Number(tokens[index++]); y = Number(tokens[index++]); }
    else if (command === "A") {
      const rx = Number(tokens[index++]); const ry = Number(tokens[index++]); const rotation = Number(tokens[index++]);
      const large = Number(tokens[index++]); index++; const endX = Number(tokens[index++]); const endY = Number(tokens[index++]);
      expect(rx).toBe(ry); expect(rotation).toBe(0);
      const small = 2 * Math.asin(Math.min(1, Math.hypot(endX - x, endY - y) / (2 * rx)));
      arcs.push({ radius: rx, sweep: large ? 2 * Math.PI - small : small }); x = endX; y = endY;
    } else if (command !== "Z") throw new Error(`Unsupported circular chart path command ${command}`);
  }
  const outer = Math.max(...arcs.map(arc => arc.radius));
  return arcs.filter(arc => arc.radius === outer).reduce((sum, arc) => sum + arc.sweep, 0) / (2 * Math.PI);
}

export function expectChartGeometry(measured: Awaited<ReturnType<typeof readChartGeometry>>, slide: PitchSlideV2) {
  const source = sourceChart(slide); const expected = expectedChart(slide);
  expect(measured.state).toBe(expected.state); expect(measured.requestedType).toBe(source.chartType);
  expect(measured.title?.trim().length).toBeGreaterThan(0);
  expectCompleteChartDescription(measured.description ?? "", source);
  for (const series of source.series) {
    expect(measured.description).toContain(series.name);
    for (const value of series.values) expect(measured.description).toContain(String(value));
  }
  for (const category of source.categories) expect(measured.description).toContain(category);
  if (source.unit) expect(measured.description).toContain(source.unit);
  if (source.sampleNote) expect(measured.description).toContain(source.sampleNote);
  for (const label of measured.labels) expect(label.text).not.toMatch(/NaN|Infinity/);
  if (expected.state !== "ready") {
    expect(measured.marks).toHaveLength(0);
    expect(measured.labels.some(label => label.role === "status" && label.text.length > 0)).toBe(true);
    if (slide.slideId === "chart-i01") expect(measured.description).toMatch(/missing/i);
    if (slide.slideId === "chart-i02") expect(measured.description).toMatch(/unassigned|extra|additional value/i);
    return;
  }
  expect(measured.renderType).toBe(expected.renderType);
  if (expected.fallback) expect(measured.notice).toMatch(/doughnut/);
  else expect(measured.notice).toBeNull();
  for (const role of ["legend", "category"]) {
    const labels = measured.labels.filter(label => label.role === role).map(label => label.text);
    expect(new Set(labels).size, `Visible ${role} labels distinguish the frozen source items`).toBe(labels.length);
  }
  if (expected.renderType === "doughnut") {
    const values = source.series[0].values; const total = values.reduce((sum, value) => sum + value, 0);
    expect(measured.marks).toHaveLength(values.filter(value => value > 0).length);
    let fractions = 0;
    for (const [category, value] of values.entries()) {
      const mark = measured.marks.find(item => item.category === category);
      if (value === 0) { expect(mark).toBeUndefined(); continue; }
      expect(mark?.kind).toBe("slice"); expect(mark?.value).toBe(value);
      const fraction = circularOuterFraction(mark!.path!); fractions += fraction;
      expect(Math.abs(fraction - value / total), `${slide.slideId} category ${category} true arc`).toBeLessThan(1e-10);
    }
    if (total === 0) {
      expect(measured.emptyRing).toBe(1); expect(measured.total).toBe("0");
      expect(measured.labels.filter(label => label.role === "share"), "No percentage is implied for an all-zero total").toHaveLength(0);
    }
    else { expect(measured.emptyRing).toBe(0); expect(Math.abs(fractions - 1)).toBeLessThan(1e-9); }
  } else {
    expect(Number.isFinite(measured.min) && Number.isFinite(measured.max) && measured.max > measured.min).toBe(true);
    expect(measured.min).toBeLessThanOrEqual(Math.min(0, ...source.series.flatMap(series => series.values)));
    expect(measured.max).toBeGreaterThanOrEqual(Math.max(0, ...source.series.flatMap(series => series.values)));
    expect(measured.plot).not.toBeNull(); expect(measured.zero).not.toBeNull();
    const plot = measured.plot!; const span = measured.max - measured.min;
    const x = (value: number) => plot.x + (value - measured.min) / span * plot.width;
    const y = (value: number) => plot.y + plot.height - (value - measured.min) / span * plot.height;
    const near = (actual: number, target: number, context: string) => expect(Math.abs(actual - target), context).toBeLessThan(1e-8);
    near(expected.renderType === "bar" ? measured.zero!.x1 : measured.zero!.y1, expected.renderType === "bar" ? x(0) : y(0), "Zero baseline");
    expect(measured.marks).toHaveLength(source.categories.length * source.series.length);
    for (const [seriesIndex, series] of source.series.entries()) for (const [category, value] of series.values.entries()) {
      const mark = measured.marks.find(item => item.series === seriesIndex && item.category === category);
      expect(mark, `${slide.slideId} exact series/category association`).toBeDefined(); expect(mark!.value).toBe(value);
      if (expected.renderType === "bar") {
        near(mark!.width, Math.abs(x(value) - x(0)), "Proportional horizontal extent"); near(mark!.x, Math.min(x(0), x(value)), "Signed horizontal position");
        const band = plot.height / source.categories.length;
        expect(mark!.y).toBeGreaterThanOrEqual(plot.y + category * band - 1e-8);
        expect(mark!.y + mark!.height).toBeLessThanOrEqual(plot.y + (category + 1) * band + 1e-8);
        if (value === 0) expect(mark!.width).toBe(0); else expect(mark!.width).toBeGreaterThan(0);
      } else if (expected.renderType === "col") {
        near(mark!.height, Math.abs(y(value) - y(0)), "Proportional vertical extent"); near(mark!.y, Math.min(y(0), y(value)), "Signed vertical position");
        const band = plot.width / source.categories.length;
        expect(mark!.x).toBeGreaterThanOrEqual(plot.x + category * band - 1e-8);
        expect(mark!.x + mark!.width).toBeLessThanOrEqual(plot.x + (category + 1) * band + 1e-8);
        if (value === 0) expect(mark!.height).toBe(0); else expect(mark!.height).toBeGreaterThan(0);
      } else {
        near(mark!.cy, y(value), "Line point value");
        near(mark!.cx, plot.x + (source.categories.length === 1 ? .5 : category / (source.categories.length - 1)) * plot.width, "Line category position");
        expect(mark!.radius).toBeGreaterThan(0);
      }
    }
    if (expected.renderType === "line") for (const [seriesIndex, series] of source.series.entries()) {
      const points = measured.lines.find(line => line.series === seriesIndex)?.points?.trim().split(/\s+/).map(point => point.split(",").map(Number));
      expect(points).toHaveLength(series.values.length);
      for (const [index, value] of series.values.entries()) near(points![index][1], y(value), "Actual line segment endpoint");
    }
    const ticks = measured.labels.filter(label => label.role === "tick").map(label => label.text);
    expect(new Set(ticks).size, "Distinct finite tick labels").toBe(ticks.length);
  }
  if (["chart-b02", "chart-u01", "chart-d04"].includes(slide.slideId)) expect(measured.labels.map(label => label.text).join(" ")).toContain("0.001");
}

export function expectChartLabelBounds(measured: Awaited<ReturnType<typeof readChartGeometry>>) {
  const tolerance = .75;
  for (const label of measured.labels) {
    expect(label.box.x, `${label.role} ${label.text}: left`).toBeGreaterThanOrEqual(measured.screen.x - tolerance);
    expect(label.box.y, `${label.role} ${label.text}: top`).toBeGreaterThanOrEqual(measured.screen.y - tolerance);
    expect(label.box.right, `${label.role} ${label.text}: right`).toBeLessThanOrEqual(measured.screen.right + tolerance);
    expect(label.box.bottom, `${label.role} ${label.text}: bottom`).toBeLessThanOrEqual(measured.screen.bottom + tolerance);
  }
  for (const [index, label] of measured.labels.entries()) for (const other of measured.labels.slice(index + 1)) {
    const width = Math.min(label.box.right, other.box.right) - Math.max(label.box.x, other.box.x);
    const height = Math.min(label.box.bottom, other.box.bottom) - Math.max(label.box.y, other.box.y);
    expect(width > tolerance && height > tolerance, `Chart labels overlap: ${label.text} / ${other.text}`).toBe(false);
  }
}

export async function inspectChartExport(page: Page, testInfo: TestInfo, name: string) {
  const pending = page.waitForEvent("download");
  await page.getByRole("dialog", { name: "Pitch Mode", exact: true }).getByRole("button", { name: "Export .pptx", exact: true }).click();
  const confirmation = page.getByRole("button", { name: "Export .pptx Anyway", exact: true });
  // Valid decks download directly; incomplete source requires the visible warning.
  const directDownload = await Promise.race([pending, confirmation.waitFor({ state: "visible" }).then(() => null)]);
  if (!directDownload) await confirmation.click();
  const path = testInfo.outputPath(`${name}.pptx`); await (directDownload ?? await pending).saveAs(path);
  const bytes = await readFile(path); const archive = unzipSync(bytes);
  const xml = Object.fromEntries(Object.entries(archive).filter(([entry]) => /\.(xml|rels)$/.test(entry)).map(([entry, value]) => [entry, strFromU8(value)]));
  const workbooks = Object.fromEntries(Object.entries(archive).filter(([entry]) => entry.endsWith(".xlsx")).map(([entry, value]) => [entry,
    Object.fromEntries(Object.entries(unzipSync(value)).filter(([item]) => /\.(xml|rels)$/.test(item)).map(([item, content]) => [item, strFromU8(content)])),
  ]));
  const slides = await page.evaluate(({ xml: entries, workbooks: books }) => {
    const parse = (value: string) => new DOMParser().parseFromString(value, "application/xml");
    const elements = (node: Document | Element, name: string) => [...node.getElementsByTagNameNS("*", name)];
    const first = (node: Document | Element, name: string) => elements(node, name)[0];
    const direct = (node: Element, name: string) => [...node.children].find(child => child.localName === name);
    const text = (node: Document | Element, name: string) => first(node, name)?.textContent ?? "";
    const resolve = (base: string, target: string) => new URL(target, `https://archive.invalid/${base}`).pathname.slice(1);
    const relPath = (path: string) => path.replace(/([^/]+)$/, "_rels/$1.rels");
    const relationship = (path: string, id: string | null) => {
      const relationships = parse(entries[relPath(path)] ?? "<Relationships/>");
      const target = elements(relationships, "Relationship").find(item => item.getAttribute("Id") === id)?.getAttribute("Target");
      return target ? resolve(path, target) : undefined;
    };
    return Object.keys(entries).filter(entry => /^ppt\/slides\/slide\d+\.xml$/.test(entry))
      .sort((a, b) => Number(a.match(/slide(\d+)/)![1]) - Number(b.match(/slide(\d+)/)![1]))
      .map(path => {
        const slide = parse(entries[path]);
        const rels = parse(entries[relPath(path)] ?? "<Relationships/>");
        const noteTarget = elements(rels, "Relationship").find(item => item.getAttribute("Type")?.endsWith("/notesSlide"))?.getAttribute("Target");
        const notes = noteTarget ? parse(entries[resolve(path, noteTarget)]) : undefined;
        return { path, text: elements(slide, "t").map(item => item.textContent).join("\n"),
          notes: notes ? elements(notes, "t").map(item => item.textContent).join("\n") : "",
          charts: elements(slide, "chart").map(chartRef => {
            const chartPath = relationship(path, chartRef.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id"));
            if (!chartPath) throw new Error(`Unresolved chart relationship in ${path}`);
            const chart = parse(entries[chartPath]);
            const bookPath = relationship(chartPath, first(chart, "externalData")?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? null);
            if (!bookPath || !books[bookPath]) throw new Error(`Unresolved native workbook in ${chartPath}`);
            const book = books[bookPath];
            const shared = elements(parse(book["xl/sharedStrings.xml"] ?? "<sst/>"), "si").map(item => elements(item, "t").map(value => value.textContent).join(""));
            const workbookCells = Object.entries(book).filter(([name]) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).map(([sheet, contents]) => ({ sheet,
              cells: elements(parse(contents), "c").map(cell => {
                const raw = text(cell, "v"); const kind = cell.getAttribute("t");
                return { ref: cell.getAttribute("r"), kind: kind ?? "n", raw,
                  value: kind === "s" ? shared[Number(raw)] : kind === "inlineStr" ? elements(cell, "t").map(item => item.textContent).join("") : Number(raw) };
              }),
            }));
            const chartType = first(chart, "doughnutChart") ? "doughnut" : first(chart, "lineChart") ? "line" : first(chart, "barDir")?.getAttribute("val") === "bar" ? "bar" : "col";
            return { chartPath, bookPath, chartType, grouping: first(chart, "grouping")?.getAttribute("val"),
              series: elements(chart, "ser").map(series => ({ name: text(first(series, "tx"), "v"),
                categories: elements(first(series, "cat"), "pt").map(item => text(item, "v")),
                values: elements(first(series, "val"), "pt").map(item => Number(text(item, "v"))),
              })),
              dataFormats: elements(chart, "dLbls").flatMap(item => elements(item, "numFmt").map(format => format.getAttribute("formatCode"))),
              axisFormats: elements(chart, "valAx").flatMap(item => elements(item, "numFmt").map(format => format.getAttribute("formatCode"))),
              showPercent: elements(chart, "showPercent").map(item => item.getAttribute("val")),
              labelPolicies: elements(chart, "ser").map(series => {
                const labels = direct(series, "dLbls");
                const flags = (node: Element) => ({ showPercent: direct(node, "showPercent")?.getAttribute("val"),
                  showCatName: direct(node, "showCatName")?.getAttribute("val"), showValue: direct(node, "showVal")?.getAttribute("val") });
                return labels ? { defaults: flags(labels), overrides: [...labels.children].filter(child => child.localName === "dLbl").map(label => ({
                  index: Number(direct(label, "idx")?.getAttribute("val")), ...flags(label),
                })) } : null;
              }),
              workbookCells,
            };
          }),
        };
      });
  }, { xml, workbooks });
  return { path, sha256: createHash("sha256").update(bytes).digest("hex"), slides };
}

export function expectNativeChartData(exported: Awaited<ReturnType<typeof inspectChartExport>>, slides: PitchSlideV2[]) {
  expect(exported.slides).toHaveLength(slides.length);
  for (const [index, slide] of slides.entries()) {
    const source = sourceChart(slide); const expected = expectedChart(slide); const native = exported.slides[index];
    if (expected.state !== "ready") {
      expect(native.charts, `${slide.slideId} has no fabricated native chart`).toHaveLength(0);
      expect(native.text, `${slide.slideId} has visible status`).toMatch(expected.state === "incomplete" ? /incomplete|missing|mismatch/i : /range|unavailable|represent/i);
    } else if (slide.slideId === "chart-d01" && native.charts.length === 0) {
      expect(native.text).toMatch(/zero|no positive|0/i);
    } else {
      expect(native.charts, `${slide.slideId} remains a native chart`).toHaveLength(1);
      const chart = native.charts[0]; expect(chart.chartType).toBe(expected.renderType);
      expect(chart.series).toEqual(source.series.map(series => ({ ...series, categories: source.categories })));
      if (expected.fallback) { expect(chart.grouping).toBe("clustered"); expect(native.text).toMatch(/bar|negative|series/i); }
      const cells = chart.workbookCells[0].cells;
      for (const [seriesIndex, series] of source.series.entries()) {
        const column = String.fromCharCode(66 + seriesIndex);
        expect(cells.find(cell => cell.ref === `${column}1`)?.value).toBe(series.name);
        for (const [row, value] of series.values.entries()) {
          const cell = cells.find(item => item.ref === `${column}${row + 2}`);
          expect(cell?.kind, `${slide.slideId} numeric ${column}${row + 2}`).toBe("n");
          expect(cell?.value).toBe(value);
        }
      }
      for (const [row, category] of source.categories.entries()) expect(cells.find(cell => cell.ref === `A${row + 2}`)?.value).toBe(category);
      if (chart.chartType === "doughnut") {
        // PptxGenJS hardcodes parent showPercent/showCatName=1, then emits
        // per-category overrides. Verify the complete effective policy.
        expect(chart.labelPolicies).toHaveLength(source.series.length);
        for (const policy of chart.labelPolicies) {
          expect(policy).not.toBeNull();
          expect(policy!.overrides.map(label => label.index).sort((a, b) => a - b)).toEqual(source.categories.map((_, index) => index));
          for (const label of policy!.overrides) {
            expect(label.showPercent ?? policy!.defaults.showPercent).toBe("0");
            expect(label.showCatName ?? policy!.defaults.showCatName).toBe("0");
            expect(label.showValue ?? policy!.defaults.showValue).toBe("0");
          }
        }
      } else expect(chart.showPercent.every(value => value === "0"), "Native raw labels do not imply shares").toBe(true);
      expect(chart.dataFormats.length).toBeGreaterThan(0);
      if (source.unit === "%") {
        for (const format of [...chart.dataFormats, ...chart.axisFormats]) {
          expect(format, "Literal supplied percent format").toMatch(/"%"|\\%/);
          expect(format?.replace(/"[^"]*"/g, "").replace(/\\./g, "")).not.toContain("%");
        }
      }
    }
    for (const series of source.series) {
      expect(native.notes).toContain(series.name);
      for (const value of series.values) expect(native.notes).toContain(String(value));
    }
    for (const category of source.categories) expect(native.notes).toContain(category);
    if (source.unit) expect(native.notes).toContain(source.unit);
    if (source.sampleNote) expect(native.notes).toContain(source.sampleNote);
    expectCompleteChartDescription(native.notes, source);
  }
}
