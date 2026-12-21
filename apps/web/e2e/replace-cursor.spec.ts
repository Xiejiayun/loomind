import { expect, test } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

test.beforeEach(async ({ page }) => {
  await useLocalFixtures(page);
  const root = createTopic("root", "Review", {
    children: [createTopic("first", "Draft one"), createTopic("second", "draft two"), createTopic("third", "Draft three")],
  });
  const document = createDocument([createSheet("sheet", "Review", root)]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.goto("/sandbox");
  await expect(page.getByRole("application").locator('[data-topic-id="third"]')).toBeVisible();
  await page.keyboard.press("Control+h");
  await page.getByRole("search").getByPlaceholder(/Find in titles/).fill("Draft");
});

test("replacing the final match wraps selection, counter and the next edit to the first topic", async ({ page }) => {
  const canvas = page.getByRole("application");
  const search = page.getByRole("search");
  await search.getByPlaceholder(/Find in titles/).press("Shift+Enter");
  await expect(search.getByText("3/3")).toBeVisible();
  const replace = search.getByTitle("Replace in current topic");
  await search.getByPlaceholder(/Replace with/).fill("Final");
  await replace.click();
  await expect(canvas.locator('[data-topic-id="third"]')).toContainText("Final three");
  await expect(canvas.locator('[data-topic-id="first"]')).toHaveAttribute("aria-selected", "true");
  await expect(search.getByText("1/2")).toBeVisible();
  await replace.click();
  await expect(canvas.locator('[data-topic-id="first"]')).toContainText("Final one");
  await expect(canvas.locator('[data-topic-id="second"]')).toContainText("draft two");
  await expect(search.getByText("1/1")).toBeVisible();
});

test("Enter advances even when the replacement itself still matches", async ({ page }) => {
  const canvas = page.getByRole("application");
  const search = page.getByRole("search");
  const replacement = search.getByPlaceholder(/Replace with/);
  await replacement.fill("Drafted");
  await replacement.press("Enter");
  await expect(canvas.locator('[data-topic-id="second"]')).toHaveAttribute("aria-selected", "true");
  await expect(search.getByText("2/3")).toBeVisible();
  await replacement.press("Enter");
  await expect(canvas.locator('[data-topic-id="first"]')).toContainText("Drafted one");
  await expect(canvas.locator('[data-topic-id="second"]')).toContainText("Drafted two");
  await expect(canvas.locator('[data-topic-id="third"]')).toHaveAttribute("aria-selected", "true");
  await expect(search.getByText("3/3")).toBeVisible();
});

test("filter changes keep a surviving target, and a new query starts at the first result", async ({ page }) => {
  const search = page.getByRole("search");
  const find = search.getByPlaceholder(/Find in titles/);
  await find.press("Shift+Enter");
  await search.getByTitle("Match case").click();
  await expect(search.getByText("2/2")).toBeVisible();
  await find.press("Enter");
  await expect(search.getByText("1/2")).toBeVisible();
  await find.press("Enter");
  await find.fill("Dra");
  await expect(search.getByText("1/2")).toBeVisible();
});
