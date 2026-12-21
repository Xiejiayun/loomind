import { expect, test, type Page } from "@playwright/test";
import { createDocument, createTopic } from "@mindmap/core/model";
import { useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

async function openPalette(page: Page) {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: /Global command palette/ });
  await expect(dialog.getByRole("combobox")).toBeFocused();
  return dialog;
}

for (const dismiss of ["Escape", "Control+k"]) {
  test(`${dismiss} returns to the home draft and preserves its caret`, async ({ page }) => {
    await useWorkspaceFixtures(page);
    await page.goto("/app");
    const prompt = page.locator("#lm-home-prompt");
    await prompt.fill("Project plan");
    await prompt.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(8, 8));
    const dialog = await openPalette(page);
    await page.keyboard.press(dismiss);
    await expect(dialog).toBeHidden();
    await expect(prompt).toBeFocused();
    await page.keyboard.type("launch ");
    await expect(prompt).toHaveValue("Project launch plan");
  });

  test(`${dismiss} returns to the keyboard-focused canvas topic for editing`, async ({ page }) => {
    await useLocalFixtures(page);
    await page.goto("/sandbox");
    const topic = page.getByRole("application").getByRole("treeitem").first();
    await topic.focus();
    await expect(topic).toBeFocused();
    const dialog = await openPalette(page);
    await page.keyboard.press(dismiss);
    await expect(dialog).toBeHidden();
    await expect(topic).toBeFocused();
    await page.keyboard.press("F2");
    await expect(topic.locator(".ProseMirror[contenteditable=true]")).toBeFocused();
  });
}

test("closing workspace search respects focus already handed to another control", async ({ page }) => {
  await useWorkspaceFixtures(page);
  await page.goto("/app");
  await page.locator("#lm-home-prompt").focus();
  const dialog = await openPalette(page);
  const opener = page.getByRole("button", { name: "Open sidebar" });
  await opener.focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("a palette opened from the mobile drawer returns to the visible opener on first use and reuse", async ({ page }) => {
  await useWorkspaceFixtures(page);
  await page.goto("/app");
  const opener = page.getByRole("button", { name: "Open sidebar" });
  const drawer = page.locator("#lm-workspace-sidebar");
  const palette = page.getByRole("dialog", { name: "Global command palette" });
  for (let attempt = 0; attempt < 2; attempt++) {
    await opener.tap();
    await drawer.getByRole("button", { name: /Search/ }).tap();
    await expect(palette.getByRole("combobox")).toBeFocused();
    await expect(drawer).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(opener).toBeFocused();
  }
});

test("a topic jump and Find keep focus at their destinations instead of returning to the opener", async ({ page }) => {
  await useLocalFixtures(page);
  const document = createDocument();
  document.sheets[0].rootTopic.children = [createTopic("agenda", "Meeting agenda")];
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), document);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  await canvas.getByRole("treeitem").first().focus();
  const commands = await openPalette(page);
  const first = commands.getByRole("option").first();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+j");
  await expect(commands.getByRole("option", { name: "Meeting agenda" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+p");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await commands.getByText("Meeting agenda", { exact: true }).click();
  await expect(commands).toBeHidden();
  await expect(canvas.locator('[data-topic-id="agenda"]')).toBeFocused();
  const reopened = await openPalette(page);
  await reopened.getByText(/Find & Replace/).click();
  await expect(reopened).toBeHidden();
  await expect(page.getByRole("search").getByPlaceholder(/Find in titles/)).toBeFocused();
});
