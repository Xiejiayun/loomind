import { expect, test } from "@playwright/test";
import { useWorkspaceFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1100, height: 800 }, isMobile: false, hasTouch: false });

test("a committed workspace edit is protected until the offline draft is durable", async ({ page }) => {
  await useWorkspaceFixtures(page);
  await page.goto("/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  const topic = page.getByRole("application").getByRole("treeitem").first();
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await expect(topic).toBeVisible();
  expect(await canLeave()).toBe(true);
  await topic.dblclick();
  await expect(field).toBeFocused();
  await field.fill("Preserve this local edit");
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(topic).toContainText("Preserve this local edit");

  const dialogs: string[] = [];
  page.on("dialog", async dialog => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.evaluate(() => window.location.reload());
  await expect.poll(() => dialogs).toEqual(["beforeunload"]);
  await expect.poll(canLeave).toBe(true);
  await page.clock.resume();
  await page.reload();
  await expect(topic).toContainText("Preserve this local edit");
  expect(dialogs).toEqual(["beforeunload"]);
});
