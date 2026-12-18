import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet } from "@mindmap/core/model";
import { openFileDialog, useLocalFixtures } from "./fixtures.js";

async function openStudio(page: Page) {
  const more = page.getByRole("button", { name: "More actions", exact: true });
  if (await more.isVisible()) await more.click();
  await page.getByRole("button", { name: "Theme studio", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Theme studio", exact: true });
  await expect(dialog.locator(".lm-studio-viewport img")).toBeVisible();
  return dialog;
}

const sandboxDraft = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null"));

test("theme previews load and the journal illustration switch survives a sandbox reload", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const format = page.getByRole("button", { name: "Format", exact: true });
  await format.click();
  const gallery = page.getByRole("group", { name: "Theme presets" });
  const presets = gallery.getByRole("button");
  await expect(presets).toHaveCount(6);
  await expect.poll(() => gallery.locator("img").evaluateAll(images =>
    images.filter(image => image instanceof HTMLImageElement && image.naturalWidth > 0).length,
  )).toBe(6);
  const journal = gallery.getByRole("button", { name: "Illustrated Journal" });
  await journal.click();
  await expect(journal).toHaveAttribute("aria-pressed", "true");
  const toggle = page.getByRole("switch", { name: "Show theme illustrations" });
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeInViewport();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null")?.theme?.showIllustrations,
  )).toBe(false);
  await page.reload();
  await format.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await page.getByRole("button", { name: "Close format panel" }).click();
  await expect(page.locator('[data-theme-illustration="sketchbook"]')).toBeVisible();
});

test("one illustrated preset supports mixed artwork, non-destructive preview and independent palette changes", async ({ page }, testInfo) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await page.getByRole("button", { name: "Templates", exact: true }).click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByRole("listitem")).toHaveCount(18);
  await expect(picker.locator(".lm-thumb-image")).toHaveCount(18);
  await picker.getByRole("searchbox").fill("Deep Space");
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await picker.getByRole("button", { name: /A Night of Stargazing/ }).click();
  await expect(page.locator('[data-theme-illustration="saturn"]')).toBeVisible();
  const before = await sandboxDraft(page);
  const dialog = await openStudio(page);
  const presets = dialog.getByRole("group", { name: "Theme presets" });
  await expect(presets.getByRole("button")).toHaveCount(7);
  await expect(presets.getByRole("button", { name: /Illustrated Journal/ })).toHaveCount(1);
  await dialog.getByRole("tab", { name: "Artwork" }).click();
  const artwork = dialog.getByRole("group", { name: "Artwork", exact: true });
  await expect(artwork.getByRole("button")).toHaveCount(36);
  await expect.poll(() => artwork.locator("img").evaluateAll(images => images.every(image =>
    image instanceof HTMLImageElement && image.naturalWidth > 0,
  ))).toBe(true);
  await dialog.locator('[data-art-topic="night-sky-0"]').tap();
  const selector = dialog.getByRole("combobox", { name: "Topic to illustrate" });
  await expect(selector).toHaveValue("night-sky-0");
  await expect(dialog.getByRole("button", { name: /Auto · Checklist/ })).toHaveAttribute("aria-pressed", "true");
  const search = artwork.getByRole("searchbox");
  await search.fill("no-such-artwork");
  await expect(artwork.getByRole("status")).toHaveText("No matching results");
  await search.fill("早餐");
  await expect(artwork.getByRole("button")).toHaveCount(1);
  const coffee = artwork.getByRole("button", { name: "Coffee", exact: true });
  await coffee.click();
  await search.clear();
  await expect(artwork.getByRole("button")).toHaveCount(36);
  await expect(coffee).toHaveAttribute("aria-pressed", "true");
  const apply = dialog.getByRole("button", { name: "Apply theme" });
  await dialog.getByRole("button", { name: "Original" }).click();
  await expect(apply).toBeDisabled();
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(apply).toBeDisabled();
  await expect(coffee).toHaveAttribute("aria-pressed", "false");
  await coffee.click();
  await dialog.getByRole("button", { name: "Next topic" }).click();
  await dialog.getByRole("button", { name: "No art" }).click();
  await dialog.getByRole("tab", { name: "Customize" }).click();
  await dialog.getByRole("button", { name: "Alpine Mist", exact: true }).click();
  await expect(apply).toBeInViewport();
  expect(await sandboxDraft(page)).toEqual(before);
  await apply.click();
  await expect(page.locator('[data-theme-illustration="coffee"]')).toHaveCount(1);
  await expect(page.locator('[data-theme-illustration="moon"]')).toHaveCount(0);
  await expect(page.locator('[data-theme-illustration="saturn"]')).toHaveCount(1);
  await expect.poll(async () => (await sandboxDraft(page))?.theme.paletteId).toBe("alpine-mist");
  await page.reload();
  await expect(page.locator('[data-theme-illustration="coffee"]')).toBeVisible();
  await expect(page.locator('[data-theme-illustration="moon"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Format", exact: true }).click();
  const journal = page.getByRole("group", { name: "Theme presets" }).getByRole("button", { name: "Illustrated Journal" });
  await expect(journal).toHaveAttribute("aria-pressed", "true");
  await expect(journal).toHaveAttribute("title", /Alpine Mist/);
  await page.getByRole("button", { name: "Close format panel" }).click();
  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Vector SVG/ }).click();
  const output = testInfo.outputPath("mixed-art.svg");
  await (await downloading).saveAs(output);
  const svg = await readFile(output, "utf8");
  expect(svg.match(/<use href="#theme-art-/g)).toHaveLength(6);
  expect(svg).toContain('id="theme-paper"');
  await page.keyboard.press("Escape");
  await openStudio(page);
  await dialog.getByRole("tab", { name: "Artwork" }).click();
  await selector.selectOption("night-sky-0");
  await dialog.getByRole("button", { name: /Auto · Checklist/ }).click();
  await apply.click();
  await expect(page.locator('[data-theme-illustration="checklist"]')).toHaveCount(1);
  await expect.poll(async () => (await sandboxDraft(page))?.sheets[0].rootTopic.children[0].illustrationId).toBeUndefined();
});

test.describe("journal template on desktop", () => {
  test.use({ viewport: { width: 1600, height: 900 }, isMobile: false, hasTouch: false });

  test("saves only the theme, cancels cleanly and undoes a multi-sheet mix plus artwork in one step", async ({ page }) => {
    const original = createDocument([createSheet("left", "Planning"), createSheet("right", "Research")]);
    await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), original);
    await useLocalFixtures(page);
    await page.goto("/sandbox");
    await expect(page.getByRole("application")).toBeVisible();
    const dialog = await openStudio(page);
    await dialog.getByRole("tab", { name: "Artwork" }).click();
    await dialog.getByRole("button", { name: /Use Illustrated Journal/ }).click();
    await expect(dialog.getByText("Illustrated Journal · Workspace", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Rocket", exact: true }).click();
    await dialog.getByRole("tab", { name: "Customize" }).click();
    await dialog.getByLabel("Canvas color").fill("#112233");
    await dialog.getByLabel("Branch color 1", { exact: true }).fill("#aabbcc");
    await dialog.getByRole("button", { name: "Save on this device" }).click();
    await expect(dialog.getByRole("button", { name: "Remove from saved" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await sandboxDraft(page)).toEqual(original);
    await openStudio(page);
    await dialog.getByRole("button", { name: "Saved", exact: true }).click();
    await dialog.getByRole("button", { name: /Illustrated Journal/ }).click();
    await dialog.getByRole("tab", { name: "Artwork" }).click();
    await expect(dialog.getByRole("button", { name: "Rocket", exact: true })).toHaveAttribute("aria-pressed", "false");
    await dialog.getByRole("button", { name: "Rocket", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "Apply to all sheets" }).check();
    await dialog.getByRole("button", { name: "Apply theme" }).click();
    await expect.poll(async () => (await sandboxDraft(page)).theme.canvasColor).toBe("#112233FF");
    const result = await sandboxDraft(page);
    expect(result.theme.branchColors[0]).toBe("#AABBCCFF");
    expect(result.sheets[0].rootTopic.illustrationId).toBe("rocket");
    expect(result.sheets[1]).toEqual(original.sheets[1]);
    await page.keyboard.press("Control+z");
    await expect.poll(() => sandboxDraft(page)).toEqual(original);
    await expect(page.locator("img[data-theme-illustration]")).toHaveCount(0);
  });

  test("a command-palette preset can be undone without replacing the template", async ({ page }) => {
    await useLocalFixtures(page);
    await page.goto("/sandbox");
    await page.getByRole("button", { name: "Templates", exact: true }).click();
    await page.getByRole("listitem").filter({ hasText: "My Year in Moments" }).click();
    const art = page.locator("img[data-theme-illustration]");
    await expect(art).toHaveCount(7);
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("Organic Map");
    await page.getByRole("option", { name: /^Organic Map · Workspace/ }).click();
    await expect(art).toHaveCount(0);
    await expect(page.getByRole("application").getByText("这一年的小事", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Control+z");
    await expect(art).toHaveCount(7);
    await expect.poll(() => art.evaluateAll(images => images.every(image =>
      image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
    ))).toBe(true);
  });
});
