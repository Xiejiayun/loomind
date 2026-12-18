import { expect, test } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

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

test.describe("journal template on desktop", () => {
  test.use({ viewport: { width: 1600, height: 900 }, isMobile: false, hasTouch: false });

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
