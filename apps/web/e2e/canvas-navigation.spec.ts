import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

async function openMap(page: Page, distantChild = false) {
  await useLocalFixtures(page);
  const child = createTopic("child", "First", distantChild ? { manualOffset: { dx: 3_000, dy: 0 } } : {});
  const root = createTopic("root", "Plan", { children: [child], collapsed: distantChild });
  const document = createDocument([createSheet("plan", "Plan", root)]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const start = canvas.locator('[data-topic-id="root"]');
  await start.focus();
  await expect(start).toHaveAttribute("aria-selected", "true");
  return { start, child: canvas.locator('[data-topic-id="child"]') };
}

for (const next of ["F2", "toolbar"]) {
  test(`arrow navigation does not take focus back from ${next} on the next frame`, async ({ page }) => {
    const { child } = await openMap(page);
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await page.keyboard.press("ArrowRight");
    await expect(child).toHaveAttribute("aria-selected", "true");
    const field = child.locator(".ProseMirror[contenteditable=true]");
    const outside = page.getByRole("button", { name: "Export", exact: true });
    if (next === "F2") {
      await page.keyboard.press("F2");
      await expect(field).toBeFocused();
      await page.keyboard.insertText(" provisional");
    } else {
      await outside.focus();
      await expect(outside).toBeFocused();
    }
    await page.clock.runFor(80);
    await expect(next === "F2" ? field : outside).toBeFocused();
    if (next === "F2") {
      await expect(field).toHaveText("First provisional");
      await field.press("Escape");
      await expect(field).toHaveCount(0);
      await expect(child).toHaveText("First");
    }
  });
}

test("arrow navigation mounts, reveals and focuses a culled destination in either direction", async ({ page }) => {
  const { start, child } = await openMap(page, true);
  await expect(start).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Space");
  await expect(start).toHaveAttribute("aria-expanded", "true");
  await expect(child).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(child).toBeFocused();
  await expect(child).toBeInViewport();
  await expect(start).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(start).toBeFocused();
  await expect(start).toBeInViewport();
  await expect(start).toHaveAttribute("aria-selected", "true");
});
