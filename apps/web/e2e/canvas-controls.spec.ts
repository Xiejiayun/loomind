import { expect, test } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1100, height: 800 }, isMobile: false, hasTouch: false });

test.beforeEach(async ({ page }) => {
  await useLocalFixtures(page);
  const document = createDocument([createSheet("sheet", "Plan", createTopic("root", "Plan", {
    children: [
      createTopic("selected", "Keep this branch", { children: [createTopic("leaf", "Keep this child")] }),
      createTopic("task", "Task", {
        task: { status: "todo" },
        href: { kind: "url", target: "https://example.com", label: "Guide" },
      }),
    ],
  }))]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.goto("/sandbox");
  const branch = page.getByRole("application").locator('[data-topic-id="selected"]');
  await branch.click();
  await expect(branch).toHaveAttribute("aria-selected", "true");
});

test("deletion only applies when the topic itself owns keyboard focus", async ({ page }) => {
  const canvas = page.getByRole("application");
  const branch = canvas.locator('[data-topic-id="selected"]');
  const task = canvas.getByRole("checkbox");
  await task.focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+Delete");
  await expect(task).toBeFocused();
  await expect(branch).toHaveAttribute("aria-selected", "true");
  await expect(canvas.getByRole("treeitem")).toHaveCount(4);
  await branch.press("Delete");
  await expect(canvas.getByRole("treeitem")).toHaveCount(2);
});

test("task and link clipboard events do not read or cut the selected branch", async ({ page }) => {
  const canvas = page.getByRole("application");
  for (const control of [canvas.getByRole("checkbox"), canvas.getByRole("link", { name: "Guide" })]) {
    await control.focus();
    for (const type of ["cut", "copy", "paste"]) {
      expect(await control.evaluate((target, eventType) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "Not a new topic");
        return target.dispatchEvent(new ClipboardEvent(eventType, { bubbles: true, cancelable: true, clipboardData }));
      }, type)).toBe(true);
    }
  }
  await expect(canvas.locator('[data-topic-id="selected"]')).toHaveAttribute("aria-selected", "true");
  await expect(canvas.getByRole("treeitem")).toHaveCount(4);
});

test("Space and Enter operate a task without collapsing or extending another branch", async ({ page }) => {
  const canvas = page.getByRole("application");
  const task = canvas.getByRole("checkbox");
  await task.press("Space");
  await expect(task).toBeChecked();
  await expect(canvas.locator('[data-topic-id="leaf"]')).toBeVisible();
  await task.press("Control+z");
  await expect(task).not.toBeChecked();
  await task.press("Enter");
  await expect(task).toBeChecked();
  await expect(canvas.getByRole("treeitem")).toHaveCount(4);
  await expect(canvas.locator('[data-topic-id="selected"]')).toHaveAttribute("aria-selected", "true");
});

test("typing and tabbing from a topic link do not edit or insert topics", async ({ page }) => {
  const canvas = page.getByRole("application");
  const link = canvas.getByRole("link", { name: "Guide" });
  await link.focus();
  await page.keyboard.press("A");
  await page.keyboard.press("F2");
  await expect(link).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(link).not.toBeFocused();
  await expect(canvas.getByRole("treeitem")).toHaveCount(4);
  await expect(canvas.locator('[data-topic-id="selected"]')).toContainText("Keep this branch");
  await expect(canvas.locator("[contenteditable=true]")).toHaveCount(0);
});
