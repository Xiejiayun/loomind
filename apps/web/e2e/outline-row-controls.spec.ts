import { expect, test } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

for (const name of ["Outline", "Fullscreen Outline"]) {
  test.describe(name, () => {
    test.beforeEach(async ({ page }) => {
      await useLocalFixtures(page);
      const field = createTopic("field", "Field notes", {
        note: { format: "markdown", text: "Keep this note" },
        children: [createTopic("grand", "Follow up")],
      });
      const root = createTopic("root", "Research", { children: [field, createTopic("visit", "Visit")] });
      const document = createDocument([createSheet("sheet", "Research", root)]);
      await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
      await page.goto("/sandbox");
      if (name === "Fullscreen Outline") await page.getByTitle("Fullscreen outline", { exact: true }).click();
      await expect(page.getByRole("tree", { name, exact: true })).toBeVisible();
    });

    test("keys on a note button do not delete the branch or cut the canvas selection", async ({ page }) => {
      const tree = page.getByRole("tree", { name, exact: true });
      const field = tree.locator('[data-outline-topic-id="field"]');
      await tree.getByText("Visit", { exact: true }).click();
      const note = field.getByRole("button", { name: "Toggle / edit note" });
      await note.focus();
      await page.keyboard.press("Delete");
      await page.keyboard.press("Backspace");
      await expect(note).toBeFocused();
      await note.dispatchEvent("cut", { bubbles: true, cancelable: true });
      await tree.locator('[data-outline-topic-id="root"]').press("Delete");
      await expect(tree.getByRole("treeitem")).toHaveCount(4);
      await expect(tree.getByText("Follow up", { exact: true })).toBeVisible();
      await expect(tree.getByText("Visit", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true })).toBeDisabled();
    });

    test("Enter activates the focused control and Tab reaches the visible add button", async ({ page }) => {
      const tree = page.getByRole("tree", { name, exact: true });
      const field = tree.locator('[data-outline-topic-id="field"]');
      const note = field.getByRole("button", { name: "Toggle / edit note" });
      await note.press("Enter");
      await expect(note).toHaveAttribute("aria-expanded", "true");
      await expect(tree.locator("textarea")).toHaveValue("Keep this note");
      await note.press("Tab");
      const add = field.getByRole("button", { name: "Add subtopic" });
      await expect(add).toBeFocused();
      await expect(add).toHaveCSS("opacity", "1");
      await page.keyboard.press("Enter");
      await expect(tree.getByRole("treeitem")).toHaveCount(5);
      const created = tree.getByRole("treeitem").filter({ has: page.getByRole("textbox") });
      await expect(created).toHaveAttribute("aria-level", "3");
      await expect(created.getByRole("textbox")).toBeFocused();
    });

    test("outline row navigation and editing run once without moving focus to the canvas", async ({ page }) => {
      const tree = page.getByRole("tree", { name, exact: true });
      const visit = tree.locator('[data-outline-topic-id="visit"]');
      const grand = tree.locator('[data-outline-topic-id="grand"]');
      await grand.click();
      await grand.press("ArrowDown");
      await expect(visit).toBeFocused();
      await expect(visit).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Tab");
      await expect(visit).toHaveAttribute("aria-level", "3");
      await expect(tree.getByRole("treeitem")).toHaveCount(4);
      await visit.press("Shift+Tab");
      await expect(visit).toHaveAttribute("aria-level", "2");
      await visit.press("Enter");
      await expect(tree.getByRole("treeitem")).toHaveCount(5);
      const newRow = tree.getByRole("treeitem").last();
      const input = newRow.getByRole("textbox");
      await expect(input).toBeFocused();
      await input.fill("Draft!");
      await input.press("Backspace");
      await expect(input).toHaveValue("Draft");
      await page.keyboard.press("Enter");
      await expect(newRow).toContainText("Draft");
      await newRow.press("Delete");
      await expect(visit).toBeFocused();
      await expect(tree.getByRole("treeitem")).toHaveCount(4);
    });
  });
}
