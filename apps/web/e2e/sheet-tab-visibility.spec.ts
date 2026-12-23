import { expect, test } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

test("the selected sheet stays in the mobile tab strip when adding, reopening and switching", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const sheets = page.getByRole("tablist", { name: "Sheets" });
  const activeTab = sheets.getByRole("tab", { selected: true });
  const expectSelection = async (title: string) => {
    await expect(activeTab).toHaveText(title);
    await expect(activeTab).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollX)).toBe(0);
  };
  await page.getByTitle("New sheet").tap();
  await expectSelection("Sheet 2");
  await page.reload();
  await expectSelection("Sheet 2");
  await page.getByTitle("New sheet").tap();
  await expectSelection("Sheet 3");
  const first = sheets.getByRole("tab").first();
  await first.locator("span").tap();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(first.locator("span")).toBeInViewport({ ratio: 1 });
});
