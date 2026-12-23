import { expect, test } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1100, height: 800 }, isMobile: false, hasTouch: false });

test("adding and switching sheets leaves one selected, keyboard-accessible root", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const selected = canvas.getByRole("treeitem", { selected: true });
  const tabs = page.getByRole("tablist", { name: "Sheets" }).getByRole("tab");
  await canvas.getByRole("treeitem").filter({ hasText: "Key insights" }).click();
  await page.getByTitle("New sheet").click();
  await expect(selected).toHaveText("Sheet 2");
  await expect(selected).toHaveAttribute("tabindex", "0");
  await selected.press("Tab");
  const field = canvas.locator(".ProseMirror[contenteditable=true]");
  await expect(field).toBeFocused();
  await field.fill("Second sheet only");
  await field.press("Enter");
  await expect(selected).toHaveText("Second sheet only");
  await tabs.first().click();
  await expect(selected).toHaveText("Central Topic");
  await expect(selected).toHaveAttribute("tabindex", "0");
  await expect(canvas.getByText("Second sheet only")).toHaveCount(0);
  await tabs.nth(1).click();
  await expect(selected).toHaveText("Sheet 2");
  await expect(canvas.getByText("Second sheet only")).toBeVisible();
});
