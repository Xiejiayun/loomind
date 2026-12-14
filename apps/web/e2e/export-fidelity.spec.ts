import { expect, test } from "@playwright/test";
import { openBlankEditor, openFileDialog } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

test("Pitch Slides stays under the pointer between preview and a single mouse download", async ({ page }) => {
  await openBlankEditor(page);
  const dialog = await openFileDialog(page, "Export");
  const slide = dialog.getByRole("button", { name: /Pitch Slides/ });
  await expect(slide).toBeInViewport();
  await dialog.getByRole("button", { name: /JSON/ }).first().hover();
  await expect(dialog.locator('[data-export-fidelity="json"]')).toBeVisible();
  const before = await slide.boundingBox();
  if (!before) throw new Error("No visible Pitch Slides control");
  const downloads: string[] = [];
  page.on("download", (file) => downloads.push(file.suggestedFilename()));
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await expect(dialog.locator('[data-export-fidelity="pptx"]')).toBeVisible();
  expect(await slide.boundingBox()).toEqual(before);
  const download = page.waitForEvent("download");
  await page.mouse.down();
  await page.mouse.up();
  expect((await download).suggestedFilename()).toMatch(/\.pptx$/);
  await expect(slide).toBeEnabled();
  expect(downloads).toHaveLength(1);
});

test.describe("small export dialog", () => {
  test.use({ hasTouch: true, deviceScaleFactor: 2 });
  test("narrow previews are reachable with keyboard and touch", async ({ page }) => {
    await openBlankEditor(page);
    const dialog = await openFileDialog(page, "Export");
    await page.setViewportSize({ width: 340, height: 576 });
    const markdown = dialog.getByRole("button", { name: /Markdown/ }).first();
    await markdown.focus();
    const region = dialog.locator('[data-export-fidelity="markdown"]');
    await expect(region).toBeVisible();
    await region.focus();
    await expect(region).toBeFocused();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: /XMind Workbook/ }).tap();
    expect((await download).suggestedFilename()).toMatch(/\.xmind$/);
  });
});
