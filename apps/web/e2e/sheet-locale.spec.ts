import { expect, test } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

test("new sheet branches use the current language without translating saved sheets", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const expectSheet = async (title: string, branch: string) => {
    await expect(canvas.getByRole("treeitem")).toHaveCount(4);
    await expect(canvas.getByText(title, { exact: true })).toBeVisible();
    for (const index of [1, 2, 3]) {
      await expect(canvas.getByText(`${branch} ${index}`, { exact: true })).toBeVisible();
    }
  };
  await page.getByTitle("New sheet").click();
  await expectSheet("Sheet 2", "Subtopic");
  await page.evaluate(() => localStorage.setItem("loomind-locale", "de"));
  await page.reload();
  await page.getByTitle("Neues Blatt").click();
  await expectSheet("Blatt 3", "Unterthema");
  await page.getByRole("tab").filter({ hasText: "Sheet 2" }).click();
  await expectSheet("Sheet 2", "Subtopic");
});
