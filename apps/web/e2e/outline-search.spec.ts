import { expect, test } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await useLocalFixtures(page);
  const root = createTopic("root", "Travel", {
    children: [createTopic("hotel", "Hotel"), createTopic("train", "Train")],
  });
  const document = createDocument([createSheet("sheet", "Journey", root)]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.goto("/sandbox");
  await page.getByTitle("Fullscreen outline", { exact: true }).click();
  await expect(page.getByRole("tree", { name: "Fullscreen Outline" })).toBeVisible();
});

test("Find selects the fullscreen outline filter without leaving a hidden canvas search", async ({ page }) => {
  const filter = page.getByPlaceholder("Filter topics or notes…");
  await filter.fill("Hotel");
  await page.locator('[data-outline-topic-id="hotel"]').focus();
  await page.keyboard.press("Control+f");
  await expect(filter).toBeFocused();
  await page.keyboard.type("Train");
  await expect(filter).toHaveValue("Train");
  await expect(page.locator('[data-outline-topic-id="hotel"]')).toHaveCount(0);
  await expect(page.locator('[data-outline-topic-id="train"]')).toBeVisible();
  await page.getByRole("button", { name: "Back to map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
  await expect(page.getByRole("search")).toHaveCount(0);
});

test("Replace commits a focused outline edit before opening the canvas tool", async ({ page }) => {
  const row = page.locator('[data-outline-topic-id="hotel"]');
  await row.getByText("Hotel", { exact: true }).dblclick();
  const title = row.getByRole("textbox");
  await title.fill("Hotel booking");
  await title.press("Control+h");
  const search = page.getByRole("search", { name: "Find and replace" });
  const find = search.getByPlaceholder(/Find in titles/);
  await expect(find).toBeFocused();
  await find.fill("booking");
  await search.getByPlaceholder(/Replace with/).fill("receipt");
  await search.getByTitle("Replace in current topic").click();
  const hotel = page.getByRole("application").locator('[data-topic-id="hotel"]');
  await expect(hotel).toContainText("Hotel receipt");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  await expect(hotel).toContainText("Hotel booking");
});

test("the command palette opens visible Find & Replace from the fullscreen outline", async ({ page }) => {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Find & Replace/).click();
  await expect(dialog).toBeHidden();
  const search = page.getByRole("search", { name: "Find and replace" });
  await expect(search.getByPlaceholder(/Find in titles/)).toBeFocused();
  await expect(search.getByPlaceholder(/Replace with/)).toBeVisible();
});
