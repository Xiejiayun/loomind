import { expect, test } from "@playwright/test";
import { expectTappableMap, useLocalFixtures } from "./fixtures.js";

test("the selected topic toolbar leaves nearby branches tappable on narrow phones", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const toolbar = canvas.getByRole("toolbar", { name: "More topic actions" });
  const root = canvas.getByRole("treeitem", { level: 1 });
  const idea = canvas.getByRole("treeitem", { name: /^Core idea,/ });
  const goals = canvas.getByRole("treeitem", { name: /^Goals,/ });
  await expect(root).toHaveAttribute("aria-selected", "true");
  await expect(idea).toBeVisible();
  await expect(goals).toBeVisible();
  const topicCount = await canvas.getByRole("treeitem").count();
  for (const width of [320, 375, 390, 414]) {
    await page.setViewportSize({ width, height: 640 });
    await expect(toolbar).toBeInViewport({ ratio: 1 });
    await expectTappableMap(canvas, topicCount);
    await idea.tap();
    await expect(idea).toHaveAttribute("aria-selected", "true");
    await expectTappableMap(canvas, topicCount);
    await goals.tap();
    await expect(goals).toHaveAttribute("aria-selected", "true");
    await root.tap();
    await expect(root).toHaveAttribute("aria-selected", "true");
  }
  const more = toolbar.getByRole("button", { name: "More topic actions" });
  await more.tap();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: /Insert Subtopic/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await more.press("Enter");
  await expect(menu).toBeVisible();
});
