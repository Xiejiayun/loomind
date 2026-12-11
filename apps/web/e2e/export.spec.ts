import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { strFromU8, unzipSync } from "fflate";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

test("offers a lower PNG scale when the bitmap budget is exceeded", async ({ page }) => {
  await openBlankEditor(page);
  const dialog = await openFileDialog(page, "Export");
  await page.evaluate(() => {
    const original = DOMParser.prototype.parseFromString;
    DOMParser.prototype.parseFromString = function (...args) {
      const doc = original.apply(this, args);
      // Inject an oversized SVG response once; no large bitmap is allocated.
      if (args[1] === "image/svg+xml") {
        doc.documentElement.setAttribute("width", "4097");
        doc.documentElement.setAttribute("height", "4096");
        DOMParser.prototype.parseFromString = original;
      }
      return doc;
    };
  });
  await dialog.getByRole("button", { name: /HD Image/ }).click();
  await expect(dialog.getByRole("alert")).toHaveText("The image is too large at this scale. Try PNG 1×, SVG, or PDF.");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Standard Image/ }).click();
  expect((await download).suggestedFilename()).toMatch(/@1x\.png$/);
  await expect(dialog.getByRole("status")).toHaveText("Your file is ready. The download has started.");
});

test("reports PNG encoding failure, prevents concurrent exports, and allows a real download on retry", async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  const downloads: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await openBlankEditor(page);
  const dialog = await openFileDialog(page, "Export");
  await page.evaluate(() => {
    const probe = { release: null as (() => void) | null, created: [] as string[], revoked: [] as string[] };
    Object.assign(window, { exportProbe: probe });
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = (blob) => {
      const url = originalCreate(blob);
      if (blob instanceof Blob && blob.type.startsWith("image/svg+xml")) probe.created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url) => { probe.revoked.push(url); originalRevoke(url); };
    const originalEncode = HTMLCanvasElement.prototype.toBlob;
    let first = true;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      if (first) { first = false; probe.release = () => callback(null); return; }
      originalEncode.call(this, callback, type, quality);
    };
  });
  const png = dialog.getByRole("button", { name: /HD Image/ });
  await png.click();
  await expect(dialog.getByRole("status")).toHaveText("Preparing your file…");
  for (const button of await dialog.locator("fieldset button").all()) await expect(button).toBeDisabled();
  // Wait until the encoder has registered its callback, then release the controlled failure.
  await page.waitForFunction(() => typeof (window as unknown as { exportProbe: { release: (() => void) | null } }).exportProbe.release === "function");
  await page.evaluate(() => (window as unknown as { exportProbe: { release: () => void } }).exportProbe.release());
  await expect(dialog.getByRole("alert")).toHaveText("Export failed. Please try again or choose another format.");
  await expect(png).toBeEnabled();
  expect(downloads).toEqual([]);
  expect(await page.evaluate(() => {
    const probe = (window as unknown as { exportProbe: { created: string[]; revoked: string[] } }).exportProbe;
    return probe.created.every((url) => probe.revoked.includes(url));
  })).toBe(true);

  const downloading = page.waitForEvent("download");
  await png.click();
  const file = await downloading;
  const output = testInfo.outputPath("retry.png");
  await file.saveAs(output);
  expect([...((await readFile(output)).subarray(0, 8))]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  await expect(dialog.getByRole("status")).toHaveText("Your file is ready. The download has started.");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(downloads).toHaveLength(1);
  expect(pageErrors).toEqual([]);
});

test("exports all 13 sections in Pitch v2 wide PPTX with bounded geometry and Pitch Studio navigation", async ({ page }, testInfo) => {
  // This fixture asserts the light presentation palette, independent of the app default.
  await page.addInitScript(() => localStorage.setItem("loomind-ui-theme", "light"));
  const root = createTopic("root", "Quarterly review", {
    // A real blocker requires the closing action page; neutral sections alone do not.
    task: { status: "blocked" },
    children: Array.from({ length: 13 }, (_, i) => createTopic(`section-${i}`, `Section ${i + 1}`, {
      children: [createTopic(`detail-${i}`, `Detail ${i + 1}`)],
    })),
  });
  const doc = createDocument([
    createSheet("other", "Other sheet"),
    createSheet("review", "Quarterly review", root),
  ]);
  doc.activeSheetId = "review";
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({ name: "review.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  const dialog = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Pitch Slides/ }).click();
  await expect(page.getByRole("alertdialog", { name: "Pre-Export Verification Check" })).toBeVisible();
  await page.getByRole("button", { name: "Export .pptx Anyway", exact: true }).click();
  const file = await downloading;
  // Linux WebKit normalizes spaces in download names; both retain the active sheet title.
  expect(["Quarterly review.pptx", "Quarterly_review.pptx"]).toContain(file.suggestedFilename());
  const output = testInfo.outputPath(file.suggestedFilename());
  await file.saveAs(output);
  const archive = unzipSync(await readFile(output));
  const xml = Object.entries(archive).filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort(([a], [b]) => Number(a.match(/slide(\d+)/)![1]) - Number(b.match(/slide(\d+)/)![1]))
    .map(([, bytes]) => strFromU8(bytes));
  const deck = await page.evaluate(({ presentation, slides }) => {
    const parser = new DOMParser();
    const size = parser.parseFromString(presentation, "text/xml").getElementsByTagName("p:sldSz")[0];
    return {
      width: Number(size.getAttribute("cx")), height: Number(size.getAttribute("cy")),
      slides: slides.map((source) => {
        const slide = parser.parseFromString(source, "text/xml");
        return {
          texts: Array.from(slide.getElementsByTagName("a:t"), (node) => node.textContent ?? ""),
          background: slide.getElementsByTagName("p:bg")[0]?.getElementsByTagName("a:srgbClr")[0]?.getAttribute("val"),
          shapes: Array.from(slide.getElementsByTagName("p:sp"), (shape) => {
            const offset = shape.getElementsByTagName("a:off")[0];
            const extent = shape.getElementsByTagName("a:ext")[0];
            return {
              x: Number(offset?.getAttribute("x") ?? 0), y: Number(offset?.getAttribute("y") ?? 0),
              width: Number(extent?.getAttribute("cx") ?? 0), height: Number(extent?.getAttribute("cy") ?? 0),
            };
          }),
        };
      }),
    };
  }, { presentation: strFromU8(archive["ppt/presentation.xml"]), slides: xml });
  // Pitch v2 wide 13.333 × 7.5 in stage (12192000 × 6858000 EMU):
  // hero-cover + executive-thesis + 13 sections + section-divider + risk-action-plan = 17 slides
  expect(deck.width).toBe(12192000);
  expect(deck.height).toBe(6858000);
  expect(deck.slides).toHaveLength(17);
  expect(deck.slides.every((slide) => slide.background === "FAF9F6" || slide.background === "161828")).toBe(true);
  const allText = deck.slides.map((s) => s.texts.join(" ")).join("\n");
  for (let i = 1; i <= 13; i += 1) {
    expect(allText).toContain(`Section ${i}`);
  }
  expect(deck.slides[0].texts.join(" ")).toContain("Quarterly review");
  expect(deck.slides[deck.slides.length - 1].texts.join(" ")).toContain("DECISIONS & NEXT STEPS");
  for (const slide of deck.slides) for (const shape of slide.shapes) {
    expect(shape.x).toBeGreaterThanOrEqual(0);
    expect(shape.y).toBeGreaterThanOrEqual(0);
    expect(shape.x + shape.width).toBeLessThanOrEqual(deck.width);
    expect(shape.y + shape.height).toBeLessThanOrEqual(deck.height);
  }

  await dialog.getByRole("button", { name: "Close dialog" }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const stage = page.locator(".mindmap-pitch-slide");
  await expect(stage.locator("[data-pitch-archetype='hero-cover']")).toBeVisible();
  await expect(pitch).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(stage.locator("[data-pitch-archetype='executive-thesis']")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByText("Section 1").first()).toBeVisible();
  await expect(page.getByText("Detail 1").first()).toBeVisible();

  await page.evaluate(() => {
    const original = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      if (blob instanceof Blob && blob.type.includes("presentationml")) {
        URL.createObjectURL = original;
        throw new Error("Controlled PowerPoint download failure");
      }
      return original(blob);
    };
  });
  const exportPptx = page.getByRole("button", { name: "Export .pptx", exact: true });
  await exportPptx.click();
  await page.getByRole("button", { name: "Export .pptx Anyway", exact: true }).click();
  await expect(pitch.getByRole("alert")).toHaveText("Export failed. Please try again or choose another format.");
  await expect(exportPptx).toBeEnabled();
  const retry = page.waitForEvent("download");
  await exportPptx.click();
  await page.getByRole("button", { name: "Export .pptx Anyway", exact: true }).click();
  expect((await retry).suggestedFilename()).toBe(file.suggestedFilename());
  await expect(pitch.getByRole("alert")).toHaveCount(0);
  await expect(pitch.getByRole("status").filter({ hasText: "Your file is ready." })).toHaveText("Your file is ready. The download has started.");
});
