import { expect, test } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

test("a late file preserves edits, removal, and the remaining passage budget", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.addInitScript(() => {
    const readText = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === "later.md") {
        await new Promise<void>((resolve) => window.addEventListener("finish-read", () => resolve(), { once: true }));
      }
      return readText.call(this);
    };
  });
  await page.goto("/app");
  await page.getByRole("button", { name: "Decision sources", exact: true }).click();
  const panel = page.locator(".lm-source-panel");
  const files = panel.locator("input[type=file]");
  const add = panel.getByRole("button", { name: "Add named source" });
  await add.click();
  await add.click();
  const names = panel.getByRole("textbox", { name: "Source name", exact: true });
  await names.first().fill("Remove this source");
  const upload = (name: string, text: string) => files.setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await upload("later.md", "Later one\n\nLater two");
  await expect(page.locator(".lm-composer-submit")).toBeDisabled();
  await names.nth(1).fill("Edited in place");
  await panel.getByRole("textbox", { name: "Paste original text" }).nth(1).fill("Retained text");
  await panel.getByRole("button", { name: "Remove source" }).first().click();
  await upload("earlier.txt", Array.from({ length: 22 }, (_, index) => `paragraph ${index}`).join("\n\n"));
  await expect(names.nth(1)).toHaveValue("earlier.txt");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-read")));
  await expect(names).toHaveCount(3);
  await expect(names.first()).toHaveValue("Edited in place");
  await expect(panel.getByRole("textbox", { name: "Paste original text" }).first()).toHaveValue("Retained text");
  await expect(names.nth(2)).toHaveValue("later.md");
  await expect(panel.getByText("1 / 2 passages selected", { exact: true })).toBeVisible();
  await expect(panel.getByText("24 / 24 passages total", { exact: true })).toBeVisible();
  await expect(page.locator(".lm-composer-submit")).toBeEnabled();
  await upload("retry.txt", "a".repeat(100_001));
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(names).toHaveCount(3);
  await upload("retry.txt", "Shorter file");
  await expect(names.nth(3)).toHaveValue("retry.txt");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await add.click();
  await expect(names).toHaveCount(5);
  await expect(add).toBeDisabled();
});
