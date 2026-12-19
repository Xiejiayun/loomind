import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createDocument } from "@loomind/core/model";
import { getLocale, isSupportedLocale } from "@loomind/core/i18n";
import { LoroSyncAdapter } from "@loomind/core/loro";
import { AI_CONTENT_POLICY } from "@loomind/core/ai-content-policy";
import {
  collectPitchSlideGrounding, compileSmartPitchDeck, createSheet, createTopic, exportToXMind,
  extractPitchSignals, getIllustrationSuggestions, illustrationFromEmoji, importFromMarkdown, importFromXMind, JOURNAL_THEME,
  searchIllustrations, serializeToSvg,
} from "@loomind/core";
import { parseSseStream, verifyPitchSlide } from "@loomind/ai";
import { DomTextMeasurer } from "@loomind/editor/dom-measurer";
import { MAX_DISPLAY_WIDTH } from "@loomind/editor/image-utils";
import { preview } from "vite";

assert.ok(isSupportedLocale(getLocale()));
assert.ok(new LoroSyncAdapter(createDocument()).getDocument().sheets.length);
assert.ok(AI_CONTENT_POLICY.length);
assert.match(serializeToSvg(importFromXMind(exportToXMind(importFromMarkdown("# SDK smoke")))), /SDK smoke/);
assert.equal(searchIllustrations("基因")[0], "fluent-dna");
assert.equal(illustrationFromEmoji("🧬"), "fluent-dna");
const cardio = getIllustrationSuggestions(createTopic("branch", "四周有氧进阶"), 1);
assert.equal(cardio.suggested, "fluent-person-running");
assert.ok(cardio.related.includes("fluent-running-shoe"));
const journal = createDocument([createSheet("science", "Science", createTopic("root", "基因研究"))], JOURNAL_THEME);
assert.match(serializeToSvg(journal), /Fluent Emoji Flat/);
assert.match(readFileSync(new URL("../ARTWORK-NOTICES.txt", import.meta.resolve("@loomind/core")), "utf8"), /Microsoft Corporation/);
assert.equal(typeof DomTextMeasurer, "function");
assert.ok(MAX_DISPLAY_WIDTH > 0);
const stream = new Response('event: message_delta\ndata: {"delta":"hello"}\n\n').body;
const events = [];
for await (const event of parseSseStream(stream)) events.push(event);
assert.deepEqual(events, [{ event: "message_delta", data: { delta: "hello" } }]);

// Exercise the compiled core/AI boundary from the actual installed tarballs.
const chartDoc = createDocument([createSheet("sensors", "Sensor measurements", createTopic("root", "Sensor measurements", {
  children: [createTopic("comparison", "Sensor comparison", { children: [120, 240].map((value, index) =>
    createTopic(`sensor-${index}`, `Sensor ${index + 1}`, {
      properties: [{ key: "Latency", value: `${value}ms`, kind: "number" }],
    })),
  })],
}))]);
const isChart = block => block.kind === "visual-media" && block.mediaKind === "chart";
const chartSlide = compileSmartPitchDeck(chartDoc, { locale: "en" }).slides.find(slide => slide.blocks.some(isChart));
assert.ok(chartSlide, "The installed compiler must emit a chart for comparable sensor measurements");
const chartDigest = extractPitchSignals(chartDoc, "sensors");
assert.deepEqual(verifyPitchSlide(chartSlide, chartDigest).slide.blocks, chartSlide.blocks);
const swappedChart = structuredClone(chartSlide);
swappedChart.blocks.find(isChart).series[0].values.reverse();
const quarantinedChart = verifyPitchSlide(swappedChart, chartDigest);
assert.ok(quarantinedChart.issues.some(issue => issue.code === "chart_gate_repaired"));
assert.ok(!quarantinedChart.slide.blocks.some(isChart));
assert.ok(collectPitchSlideGrounding(quarantinedChart.slide).warnings.some(warning =>
  warning.message.includes("Chart source association is unverified.")));

const { chromium, expect } = createRequire(import.meta.url)(process.argv[2]);
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
try {
  const browser = await chromium.launch();
  const diagnostics = process.env.LOOMIND_BROWSER_DIAGNOSTICS;
  let page;
  try {
    page = await browser.newPage();
    if (diagnostics) await page.context().tracing.start({ screenshots: true, snapshots: true });
    await page.goto(server.resolvedUrls.local[0]);
    const canvas = page.getByRole("application");
    await expect(canvas).toHaveCSS("contain", "layout paint");
    await expect(canvas).toHaveCSS("position", "relative");
    const exportBtn = page.getByRole("button", { name: "导出", exact: true });
    const exportBtnPadLeft = await exportBtn.evaluate((el) => parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).paddingLeft));
    assert.ok(exportBtnPadLeft >= 8, `Expected Tailwind utility padding on toolbar button (>=8px), got ${exportBtnPadLeft}px`);
    await canvas.getByRole("treeitem").filter({ hasText: "需求" }).dblclick();
    const editor = page.locator(".ProseMirror[contenteditable=true]");
    await editor.fill("已验证");
    await editor.press("Enter");
    await expect(page.getByLabel("Markdown")).toContainText("已验证");
    // Load the lazily distributed source editor through the installed SDK.
    await page.getByRole("button", { name: "演说", exact: true }).click();
    const fullContent = page.locator('[data-pitch-action="full-content"]');
    await fullContent.click();
    const sourcePanel = page.locator("[data-pitch-source-editor]");
    await expect(sourcePanel).toHaveCSS("position", "fixed");
    const headline = sourcePanel.locator('[data-pitch-source-path="headline"] textarea');
    const headlineSize = await headline.evaluate(el => parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).fontSize));
    assert.ok(headlineSize >= 14, `Expected readable installed source-editor text, got ${headlineSize}px`);
    await headline.fill("SDK 完整内容验证");
    await sourcePanel.locator('[data-pitch-source-action="save"]').click();
    await expect(sourcePanel).toHaveCount(0);
    await fullContent.click();
    await expect(headline).toHaveValue("SDK 完整内容验证");
    await sourcePanel.locator('[data-pitch-source-action="cancel"]').click();
    await page.getByRole("button", { name: "全屏演示", exact: true }).filter({ hasText: "全屏演示" }).click();
    const presentReader = page.locator('[data-pitch-action="present-full-content"]');
    await presentReader.click();
    await expect(sourcePanel).toHaveAttribute("data-mode", "view");
    await expect(sourcePanel.locator('[data-pitch-source-path="headline"] [data-pitch-script-value]')).toHaveText("SDK 完整内容验证");
    await expect(sourcePanel.locator('input, textarea, [contenteditable=true], [data-pitch-source-action="save"]')).toHaveCount(0);
    await sourcePanel.locator('[data-pitch-source-action="cancel"]').click();
    await expect(presentReader).toBeFocused();
    await expect(page.locator('[data-pitch-mode="present"]')).toBeVisible();
    await page.getByRole("button", { name: "返回工坊", exact: true }).click();
    await page.keyboard.press("Escape");
    const fontRequests = [];
    page.on("request", (request) => { if (/NotoSansSC-.*\.ttf/.test(request.url())) fontRequests.push(request.url()); });
    await page.getByRole("button", { name: "导出", exact: true }).click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("dialog").getByRole("button", { name: /真矢量 PDF/ }).click();
    const download = await downloading;
    assert.match(readFileSync(await download.path(), "latin1"), /\/FontFile2/);
    assert.ok(fontRequests.length > 0, "The installed editor must serve the bundled Chinese font faces used by this map");
  } catch (error) {
    if (diagnostics && page) {
      mkdirSync(diagnostics, { recursive: true });
      await Promise.allSettled([
        page.screenshot({ path: join(diagnostics, "screenshot.png"), timeout: 5000 }),
        page.context().tracing.stop({ path: join(diagnostics, "trace.zip") }),
      ]);
    }
    throw error;
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
console.log("Packed SDK: Node entry points, AI stream, chart source associations, editor CSS, React edit callback, lazy Pitch source editor, presentation reader and Chinese PDF export passed.");
