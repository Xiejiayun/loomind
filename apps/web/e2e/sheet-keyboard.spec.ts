import { expect, test } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1100, height: 800 }, isMobile: false, hasTouch: false });

test.beforeEach(async ({ page }) => {
  await useLocalFixtures(page);
  const draft = createDocument([
    createSheet("backlog", "Backlog", createTopic("roadmap", "Roadmap", {
      children: [createTopic("story", "Selected branch")],
    })),
    createSheet("review", "Review", createTopic("feedback", "Feedback")),
  ]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), draft);
  await page.goto("/sandbox");
  await page.getByRole("application").getByRole("treeitem").filter({ hasText: "Selected branch" }).click();
});

test("sheet tabs do not send deletion, clipboard, typing or Tab to the selected topic", async ({ page }) => {
  const topics = page.getByRole("application").getByRole("treeitem");
  const branch = topics.filter({ hasText: "Selected branch" });
  const tab = page.getByRole("tablist", { name: "Sheets" }).getByRole("tab", { selected: true });
  await expect(branch).toHaveAttribute("aria-selected", "true");
  await tab.focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await expect(branch).toBeVisible();
  for (const type of ["copy", "cut", "paste"]) {
    expect(await tab.evaluate((target, eventType) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "Not a new branch");
      return target.dispatchEvent(new ClipboardEvent(eventType, { bubbles: true, cancelable: true, clipboardData }));
    }, type)).toBe(true);
  }
  await page.keyboard.press("A");
  await expect(tab).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(tab).not.toBeFocused();
  await expect(topics).toHaveCount(2);
  await expect(branch).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".ProseMirror[contenteditable=true]")).toHaveCount(0);
  await branch.focus();
  await page.keyboard.press("Delete");
  await expect(topics).toHaveCount(1);
});

test("sheet navigation, rename and removal keep keyboard focus on the active tab", async ({ page }) => {
  const sheets = page.getByRole("tablist", { name: "Sheets" });
  const tabs = sheets.getByRole("tab");
  const first = tabs.first();
  const second = tabs.nth(1);
  await first.focus();
  await page.keyboard.press("ArrowRight");
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(second).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(first).toBeFocused();
  await page.keyboard.press("F2");
  const input = first.getByRole("textbox");
  await input.fill("Do not keep");
  await input.press("Escape");
  await expect(first).toHaveText("Backlog");
  await expect(first).toBeFocused();
  await page.keyboard.press("F2");
  await input.fill("Next steps");
  await input.press("Enter");
  await expect(first).toHaveText("Next steps");
  await expect(first).toBeFocused();
  await sheets.getByRole("button", { name: "Delete sheet Next steps" }).press("Enter");
  await expect(tabs).toHaveCount(1);
  await expect(first).toHaveText("Review");
  await expect(first).toBeFocused();
  await expect(page.getByRole("application").getByRole("treeitem")).toHaveText("Feedback");
});
