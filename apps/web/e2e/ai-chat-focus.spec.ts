import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

test.use(cloudBrowser);

async function openWithDelayedChat(page: Page, origin: string, beforeChat?: () => Promise<void>) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chunk = "**/assets/AiChatPanel-*.js";
  const release = Promise.withResolvers<void>();
  await page.route(chunk, async route => {
    await release.promise;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest(chunk);
    await page.goto(`${origin}/app`);
    await page.locator("#lm-home-prompt").fill("Architecture\n- Original branch\n  - Detail");
    await page.getByRole("button", { name: "Create from Outline" }).click();
    await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
    await requested;
    await beforeChat?.();
  } finally {
    release.resolve();
  }
  const composer = page.getByRole("complementary", { name: "AI Chat Assistant" }).getByRole("textbox");
  await expect(composer).toBeVisible();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return composer;
}

for (const mode of ["plain", "rich"]) {
  test(`late AI chat leaves typing in the ${mode} topic editor`, async ({ cloud, context }) => {
    const page = await cloud.openPage(context, "returning-author");
    const richEditor = Promise.withResolvers<void>();
    if (mode === "plain") {
      await page.route("**/assets/TopicEditor-*.js", async route => {
        await richEditor.promise;
        await route.continue();
      });
    }
    const canvas = page.getByRole("application");
    const topics = canvas.getByRole("treeitem");
    const field = mode === "plain" ? canvas.getByRole("textbox", { name: "Plain text only" }) : canvas.locator(".ProseMirror[contenteditable=true]");
    try {
      const composer = await openWithDelayedChat(page, cloud.origin, async () => {
        await topics.filter({ hasText: "Original branch" }).click();
        await page.keyboard.press("U");
        await expect(field).toBeFocused();
        if (mode === "plain") await expect(field).toHaveValue("U");
        else await expect(field).toHaveText("U");
      });
      await page.keyboard.insertText("nsynced branch");
      await expect(composer).toHaveValue("");
      await expect(field).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(topics.filter({ hasText: "Unsynced branch" })).toBeFocused();
    } finally {
      richEditor.resolve();
    }
  });
}

test("late AI chat preserves keyboard focus on a selected topic", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "returning-author");
  const topic = page.getByRole("application").getByRole("treeitem").filter({ hasText: "Original branch" });
  await openWithDelayedChat(page, cloud.origin, async () => {
    await topic.click();
    await expect(topic).toBeFocused();
  });
  await expect(topic).toBeFocused();
});

test("AI chat focuses the composer on idle load and explicit reopen", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "returning-author");
  const composer = await openWithDelayedChat(page, cloud.origin);
  await expect(composer).toBeFocused();
  await page.keyboard.press("Control+j");
  await expect(composer).toBeHidden();
  const canvas = page.getByRole("application");
  await canvas.getByRole("treeitem").filter({ hasText: "Original branch" }).dblclick();
  await expect(canvas.locator(".ProseMirror[contenteditable=true]")).toBeFocused();
  await page.keyboard.press("Control+j");
  await expect(composer).toBeFocused();
  const toggle = page.getByTitle("Toggle AI Chat Panel (⌘J)");
  await toggle.click();
  await expect(composer).toBeHidden();
  await toggle.click();
  await expect(composer).toBeFocused();
});
