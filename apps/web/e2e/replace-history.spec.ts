import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1100, height: 800 }, isMobile: false, hasTouch: false });

async function checkUndoSteps(page: Page, all: boolean) {
  await useLocalFixtures(page);
  const root = createTopic("root", "Alpha plan", { children: [createTopic("branch", "Alpha branch")] });
  const document = createDocument([createSheet("sheet", "Review", root)]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.clock.setFixedTime(new Date("2026-01-01T00:00:00Z"));
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const expectTitles = async (prefix: string) => {
    await expect(canvas.locator('[data-topic-id="root"]')).toContainText(`${prefix} plan`);
    await expect(canvas.locator('[data-topic-id="branch"]')).toContainText(`${all ? prefix : "Alpha"} branch`);
  };
  await expectTitles("Alpha");
  await page.keyboard.press("Control+h");
  const search = page.getByRole("search", { name: "Find and replace" });
  for (const [query, replacement] of [["Alpha", "Beta"], ["Beta", "Gamma"]]) {
    await search.getByPlaceholder(/Find in titles/).fill(query);
    await search.getByPlaceholder(/Replace with/).fill(replacement);
    await search.getByTitle(all ? "Replace all matches in sheet" : "Replace in current topic").click();
    await expectTitles(replacement);
  }
  await page.keyboard.press("Escape");
  const undo = page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true });
  await undo.click();
  await expectTitles("Beta");
  await undo.click();
  await expectTitles("Alpha");
  await expect(undo).toBeDisabled();
}

test("each Replace All has a separate undo step even when the clock does not advance", async ({ page }) => {
  await checkUndoSteps(page, true);
});

test("repeated replacements on the same topic also undo separately at a fixed time", async ({ page }) => {
  await checkUndoSteps(page, false);
});
