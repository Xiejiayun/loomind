import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

async function openTopicSearch(page: Page) {
  await useLocalFixtures(page);
  const root = createTopic("budget", "Budget", { children: [createTopic("item", "Target topic")] });
  const draft = createDocument([createSheet("sheet", "Review", root)]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), draft);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  await canvas.locator('[data-topic-id="budget"]').focus();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: /Global command palette/ });
  const search = palette.getByRole("combobox");
  await expect(search).toBeFocused();
  const option = palette.getByRole("option", { name: "Target topic", exact: true });
  return { canvas, palette, search, option, target: canvas.locator('[data-topic-id="item"]') };
}

test("Enter selects the topic search result without inserting a sibling until the next Enter", async ({ page }) => {
  const { canvas, palette, search, option, target } = await openTopicSearch(page);
  await search.press("ArrowDown");
  await expect(option).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(palette).toBeHidden();
  await expect(canvas.getByRole("treeitem")).toHaveCount(2);
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(canvas.getByRole("treeitem")).toHaveCount(3);
  await expect(canvas.locator(".ProseMirror[contenteditable=true]")).toBeFocused();
});

for (const next of ["F2", "toolbar"]) {
  test(`a topic search jump does not steal focus back from ${next}`, async ({ page }) => {
    const { palette, option, target } = await openTopicSearch(page);
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await option.click();
    await expect(palette).toBeHidden();
    await expect(target).toHaveAttribute("aria-selected", "true");
    const field = target.locator(".ProseMirror[contenteditable=true]");
    const outside = page.getByRole("button", { name: "Export", exact: true });
    if (next === "F2") {
      await page.keyboard.press("F2");
      await expect(field).toBeFocused();
      await page.keyboard.insertText(" pending");
    } else {
      await outside.focus();
      await expect(outside).toBeFocused();
    }
    await page.clock.runFor(80);
    await expect(next === "F2" ? field : outside).toBeFocused();
    if (next === "F2") {
      await expect(field).toHaveText("Target topic pending");
      await field.press("Escape");
      await expect(target).toHaveText("Target topic");
    }
  });
}
