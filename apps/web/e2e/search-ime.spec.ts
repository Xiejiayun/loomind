import { expect, test, type Locator } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await expect(page.getByRole("application")).toBeVisible();
});

for (const signal of ["isComposing", "keyCode 229"]) {
  const cancelCandidate = async (field: Locator) => {
    await field.fill("预算");
    const notIntercepted = await field.evaluate((element, composing) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape", code: "Escape", bubbles: true, cancelable: true,
        isComposing: composing, keyCode: composing ? 27 : 229,
      });
      return element.dispatchEvent(event);
    }, signal === "isComposing");
    expect(notIntercepted).toBe(true);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("预算");
  };

  test(`IME Escape (${signal}) leaves both find and replace inputs open`, async ({ page }) => {
    await page.keyboard.press("Control+h");
    const bar = page.getByRole("search", { name: "Find and replace" });
    const query = bar.getByPlaceholder(/Find in titles/);
    await expect(query).toBeFocused();
    await cancelCandidate(query);
    await cancelCandidate(bar.getByPlaceholder("Replace with…"));
    await page.keyboard.press("Escape");
    await expect(bar).toBeHidden();
  });

  test(`IME Escape (${signal}) keeps the command search and its draft`, async ({ page }) => {
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Global command palette and topic search" });
    const search = dialog.getByRole("combobox");
    await expect(search).toBeFocused();
    await cancelCandidate(search);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
}
