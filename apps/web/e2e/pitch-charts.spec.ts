import { writeFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { PitchDeckV2Schema, type MindmapDocument, type PitchSlideV2 } from "@mindmap/core";
import {
  chartBackup, chartFixture, chartThemes, expectChartGeometry, expectChartLabelBounds, expectCompleteChartDescription, expectNativeChartData,
  importChartFixture, inspectChartExport, readChartGeometry, showChartSlide, sourceChart,
  type ChartSource,
} from "./pitch-chart-helpers.js";

test.setTimeout(120_000);

async function checkCompleteData(page: Page, slide: PitchSlideV2, mode: "studio" | "present") {
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const mobile = (page.viewportSize()?.width ?? 1280) < 600;
  const notesButton = pitch.getByRole("button", { name: mode === "studio" ? "Speaker Notes" : "Notes (N)", exact: true });
  if (mobile) await notesButton.tap(); else { await notesButton.focus(); await notesButton.press("Enter"); }
  const data = pitch.locator('[data-pitch-chart-data="true"]:visible');
  await expect(data).toHaveCount(1); await expect(data).toHaveAccessibleName("Chart data");
  const disclosure = data.locator("details"); const summary = disclosure.locator("summary");
  await summary.scrollIntoViewIfNeeded();
  if (mobile) await summary.tap(); else { await summary.focus(); await summary.press("Enter"); }
  await expect(disclosure).toHaveAttribute("open", "");
  const content = data.locator("pre"); await expect(content).toBeVisible();
  const description = await content.innerText(); const source = sourceChart(slide);
  expectCompleteChartDescription(description, source);
  for (const series of source.series) {
    expect(description).toContain(series.name);
    for (const value of series.values) expect(description).toContain(String(value));
  }
  for (const category of source.categories) expect(description).toContain(category);
  if (source.unit) expect(description).toContain(source.unit);
  if (source.sampleNote) expect(description).toContain(source.sampleNote);
  if (slide.slideId === "chart-i01") expect(description).toMatch(/missing/i);
  if (slide.slideId === "chart-i02") expect(description).toMatch(/unassigned|extra|additional value/i);
  expect(await data.locator('textarea,input,[contenteditable="true"]').count(), "Complete data is read-only").toBe(0);
  const dimensions = await content.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, viewport: window.innerWidth, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, font: Number.parseFloat(getComputedStyle(element).fontSize) };
  });
  expect(dimensions.left).toBeGreaterThanOrEqual(-.75); expect(dimensions.right).toBeLessThanOrEqual(dimensions.viewport + .75);
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
  expect(dimensions.font, "Complete data has normal CSS text size").toBeGreaterThanOrEqual(14);
  await summary.scrollIntoViewIfNeeded();
  if (mobile) await summary.tap(); else { await summary.focus(); await summary.press("Enter"); await expect(summary).toBeFocused(); }
  await expect(disclosure).not.toHaveAttribute("open", "");
  if (mode === "present") {
    await pitch.getByRole("button", { name: "Close notes", exact: true }).filter({ visible: true }).click();
    if (!mobile) await expect(notesButton).toBeFocused();
  } else {
    await notesButton.click();
  }
  await expect(data).toHaveCount(0);
  return { description, dimensions };
}

test("duplicate chart IDs keep only current Notes data across Studio and Present navigation", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "chromium-desktop", "One real React reconciliation path covers repeated source IDs.");
  const doc = await chartFixture("semantics", "editorial-porcelain");
  const template = doc.sheets[0].pitchDeck!.slides.find(slide => slide.slideId === "chart-s01")!;
  const definitions = [
    { ids: ["same", "same"], labels: ["ALPHA-A", "ALPHA-B"], values: [11, 22] },
    { ids: ["other", "same"], labels: ["BRAVO-A", "BRAVO-B"], values: [33, 44] },
    { ids: ["same"], labels: ["CHARLIE-ONLY"], values: [55] },
  ];
  doc.sheets[0].pitchDeck!.intent!.targetSlideCount = 3;
  doc.sheets[0].pitchDeck!.slides = definitions.map((definition, index) => ({
    ...structuredClone(template), slideId: `chart-repeated-${index}`, headline: `Synthetic Notes page ${index + 1}`,
    blocks: definition.labels.map((label, item) => ({ kind: "visual-media", id: definition.ids[item], mediaKind: "chart", chartType: "col",
      categories: [label], series: [{ name: `Series-${label}`, values: [definition.values[item]] }], sampleNote: "Synthetic repeated-ID chart data." })),
  }));
  await writeFile(testInfo.outputPath("synthetic-repeated-ids.loomind.json"), JSON.stringify(doc, null, 2));
  const consoleMessages: string[] = []; const errors: string[] = [];
  page.on("console", message => { if (["warning", "error"].includes(message.type())) consoleMessages.push(message.text()); });
  page.on("pageerror", error => errors.push(error.message));
  const before = await importChartFixture(page, doc, testInfo);
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const observations = [];
  for (const mode of ["studio", "present"] as const) {
    await showChartSlide(page, 0, doc.sheets[0].pitchDeck!.slides[0].slideId);
    if (mode === "present") await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
    const notesButton = pitch.getByRole("button", { name: mode === "studio" ? "Speaker Notes" : "Notes (N)", exact: true });
    await notesButton.click();
    for (const [index, slide] of doc.sheets[0].pitchDeck!.slides.entries()) {
      if (index) { await pitch.focus(); await page.keyboard.press("ArrowRight"); }
      await expect(page.locator(".mindmap-pitch-slide [data-pitch-slide-id]")).toHaveAttribute("data-pitch-slide-id", slide.slideId);
      const data = pitch.locator('[data-pitch-chart-data="true"]:visible'); const entries = data.locator("details");
      await expect(data).toHaveCount(1); await expect(entries).toHaveCount(slide.blocks.length);
      for (const [item, block] of slide.blocks.entries()) expectCompleteChartDescription(await entries.nth(item).locator("pre").textContent() ?? "", block as ChartSource);
      const text = await data.textContent() ?? "";
      for (const label of definitions.filter((_, n) => n !== index).flatMap(definition => definition.labels)) expect(text, "No previous or next page data remains in current Notes").not.toContain(label);
      const summary = entries.first().locator("summary"); await summary.scrollIntoViewIfNeeded();
      if (await entries.first().getAttribute("open") === null) { await summary.focus(); await summary.press("Enter"); }
      await expect(entries.first()).toHaveAttribute("open", "");
      observations.push({ mode, slideId: slide.slideId, entries: await entries.count(), text });
    }
    if (mode === "present") {
      await pitch.getByRole("button", { name: "Close notes", exact: true }).filter({ visible: true }).click();
      await pitch.getByRole("button", { name: "Back to Studio", exact: true }).click();
    } else await notesButton.click();
  }
  await preserveAfter(page, before, testInfo);
  await writeFile(testInfo.outputPath("repeated-id-notes-results.json"), JSON.stringify({ observations, consoleMessages, errors }, null, 2));
  expect(errors).toEqual([]);
});

async function measure(page: Page, slide: PitchSlideV2, index: number, mode: "studio" | "present", testInfo: TestInfo, screenshot: boolean) {
  await showChartSlide(page, index, slide.slideId);
  const geometry = await readChartGeometry(page);
  const stateName = `${slide.slideId}-${mode}`;
  await writeFile(testInfo.outputPath(`${stateName}-geometry.json`), JSON.stringify(geometry, null, 2));
  if (screenshot) await page.screenshot({ path: testInfo.outputPath(`${stateName}.png`) });
  expectChartGeometry(geometry, slide); expectChartLabelBounds(geometry);
  const completeData = await checkCompleteData(page, slide, mode);
  return { stateName, geometry, completeData };
}

async function preserveAfter(page: Page, before: MindmapDocument, testInfo: TestInfo) {
  await page.getByRole("dialog", { name: "Pitch Mode", exact: true }).getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  expect(await chartBackup(page, testInfo, "after-chart-data-and-export")).toEqual(before);
}

for (const theme of chartThemes) {
  test(`chart scientific ${theme} preserves signed small and large native values`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-desktop", "Actual Office scientific format coverage uses one deterministic browser export path.");
    const doc = await chartFixture("semantics", theme);
    const template = doc.sheets[0].pitchDeck!.slides.find(slide => slide.slideId === "chart-s01")!;
    const definitions = [
      { slideId: "chart-f01", chartType: "bar" as const, unit: "ms", values: [-2e-8, 0, 1e-8], headline: "Small signed scientific values remain exact" },
      { slideId: "chart-f02", chartType: "col" as const, unit: "$", values: [-1e9, 0, 1.5e9], headline: "Large signed scientific values remain exact" },
      { slideId: "chart-f03", chartType: "bar" as const, unit: "ms", values: [-2.12345e-8, 0, 1.12345e-8], headline: "High precision signed scientific values remain exact" },
      { slideId: "chart-f04", chartType: "bar" as const, unit: "ms", values: [-0.00002, 0, 0.00001], headline: "Small decimal tick labels remain separated" },
      { slideId: "chart-f05", chartType: "bar" as const, unit: "ms", values: [-4e307, 0, 3e307], headline: "Large finite scientific domains remain readable" },
    ];
    // This deliberately authored regression does not request slide generation.
    delete doc.sheets[0].pitchDeck!.intent!.targetSlideCount;
    doc.sheets[0].pitchDeck!.slides = definitions.map(definition => ({
      ...structuredClone(template), slideId: definition.slideId, headline: definition.headline,
      blocks: template.blocks.map(block => block.kind === "visual-media" && block.mediaKind === "chart" ? {
        ...block, chartType: definition.chartType, unit: definition.unit, categories: ["Negative", "Zero", "Positive"],
        series: [{ name: "Synthetic signed scientific values", values: definition.values }],
        sampleNote: "Synthetic scientific format and native label-width regression.",
      } : structuredClone(block)),
    }));
    await writeFile(testInfo.outputPath("synthetic-scientific.loomind.json"), JSON.stringify(doc, null, 2));
    const validation = PitchDeckV2Schema.safeParse(doc.sheets[0].pitchDeck);
    await writeFile(testInfo.outputPath("synthetic-schema-validation.json"), JSON.stringify({ success: validation.success, issues: validation.error?.issues }, null, 2));
    expect(validation.success, JSON.stringify(validation.error?.issues)).toBe(true);
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const before = await importChartFixture(page, doc, testInfo); const results = [];
    const slides = doc.sheets[0].pitchDeck!.slides;
    for (const [index, slide] of slides.entries()) results.push(await measure(page, slide, index, "studio", testInfo, true));
    const exported = await inspectChartExport(page, testInfo, `SYNTHETIC-chart-scientific-${theme}`);
    await writeFile(testInfo.outputPath("native-archive.json"), JSON.stringify(exported, null, 2));
    expectNativeChartData(exported, slides);
    await preserveAfter(page, before, testInfo);
    await writeFile(testInfo.outputPath("browser-state-results.json"), JSON.stringify({ theme, results, errors }, null, 2));
    expect(errors).toEqual([]);
  });

  test(`chart line boundaries ${theme} keep single and paired long categories bounded`, async ({ page }, testInfo) => {
    test.skip((page.viewportSize()?.width ?? 1280) < 600, "Both desktop engines cover the canonical line endpoint geometry.");
    const doc = await chartFixture("boundaries", theme); const slides = doc.sheets[0].pitchDeck!.slides;
    const before = await importChartFixture(page, doc, testInfo); const results = [];
    for (const [index, slide] of slides.entries()) results.push(await measure(page, slide, index, "studio", testInfo, true));
    await preserveAfter(page, before, testInfo);
    await writeFile(testInfo.outputPath("browser-state-results.json"), JSON.stringify({ theme, results }, null, 2));
  });

  test(`chart semantics ${theme} preserve exact SVG and native numbers`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-desktop", "Full numeric/native matrix uses the deterministic desktop Chromium project.");
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const doc = await chartFixture("semantics", theme); const slides = doc.sheets[0].pitchDeck!.slides;
    const before = await importChartFixture(page, doc, testInfo); const results = [];
    for (const [index, slide] of slides.entries()) results.push(await measure(page, slide, index, "studio", testInfo, ["chart-d01", "chart-d05", "chart-i01"].includes(slide.slideId)));
    const exported = await inspectChartExport(page, testInfo, `SYNTHETIC-chart-semantics-${theme}`);
    await writeFile(testInfo.outputPath("native-archive.json"), JSON.stringify(exported, null, 2));
    expectNativeChartData(exported, slides);
    await preserveAfter(page, before, testInfo);
    await writeFile(testInfo.outputPath("browser-state-results.json"), JSON.stringify({ theme, results, errors }, null, 2));
    expect(errors).toEqual([]);
  });

  test(`chart density ${theme} keeps every series accessible in Studio and Present`, async ({ page }, testInfo) => {
    const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
    const doc = await chartFixture("density", theme); const slides = doc.sheets[0].pitchDeck!.slides;
    const before = await importChartFixture(page, doc, testInfo); const results = [];
    const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
    for (const mode of ["studio", "present"] as const) {
      if (mode === "present") await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
      for (const [index, slide] of slides.entries()) {
        const screenshot = (testInfo.project.name === "chromium-320" && mode === "studio") ||
          (testInfo.project.name === "webkit-desktop" && mode === "present") ||
          (slide.slideId === "chart-t02" && ((testInfo.project.name === "chromium-desktop" && mode === "studio") || (testInfo.project.name === "webkit-390" && mode === "present")));
        results.push(await measure(page, slide, index, mode, testInfo, screenshot));
      }
      if (mode === "present") await pitch.getByRole("button", { name: "Back to Studio", exact: true }).click();
    }
    if (testInfo.project.name === "chromium-desktop") {
      const exported = await inspectChartExport(page, testInfo, `SYNTHETIC-chart-density-${theme}`);
      await writeFile(testInfo.outputPath("native-archive.json"), JSON.stringify(exported, null, 2));
      expectNativeChartData(exported, slides);
    }
    await preserveAfter(page, before, testInfo);
    await writeFile(testInfo.outputPath("browser-state-results.json"), JSON.stringify({ theme, results, errors }, null, 2));
    expect(errors).toEqual([]);
  });

  test(`chart status ${theme} stays explicit and readable on mobile`, async ({ page }, testInfo) => {
    test.skip((page.viewportSize()?.width ?? 1280) > 600, "Narrow status paths complement desktop semantic coverage.");
    const doc = await chartFixture("semantics", theme); const slides = doc.sheets[0].pitchDeck!.slides;
    const before = await importChartFixture(page, doc, testInfo); const results = [];
    const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
    for (const mode of ["studio", "present"] as const) {
      if (mode === "present") await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
      for (const [index, slide] of slides.entries()) if (["chart-d01", "chart-d05", "chart-i01"].includes(slide.slideId)) {
        results.push(await measure(page, slide, index, mode, testInfo, testInfo.project.name === "webkit-390" && mode === "present"));
      }
      if (mode === "present") await pitch.getByRole("button", { name: "Back to Studio", exact: true }).click();
    }
    await preserveAfter(page, before, testInfo);
    await writeFile(testInfo.outputPath("browser-state-results.json"), JSON.stringify({ theme, results }, null, 2));
  });
}
