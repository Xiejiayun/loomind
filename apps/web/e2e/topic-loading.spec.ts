import { expect, test, type Locator, type Page } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

async function duringEditorLoad(page: Page, edit: (topic: Locator) => Promise<void>) {
  await useLocalFixtures(page);
  const chunk = "**/assets/TopicEditor-*.js";
  const release = Promise.withResolvers<void>();
  await page.route(chunk, async route => {
    await release.promise;
    await route.continue();
  });
  const preload = page.waitForRequest(chunk);
  const topic = page.getByRole("application").getByRole("treeitem").first();
  try {
    await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
    await topic.click();
    await preload;
    await edit(topic);
  } finally {
    release.resolve();
  }
  await page.evaluate(async url => { await import(url); }, (await preload).url());
  return topic;
}

for (const { entry, key, title } of [
  { entry: "printable", key: "Enter", title: "Launch" },
  { entry: "F2", key: "Enter", title: "Central TopicLaunch" },
  { entry: "printable", key: "Escape", title: "Central Topic" },
]) {
  test(`${entry} accepts the whole title and handles ${key} before the rich editor loads`, async ({ page }) => {
    const topic = await duringEditorLoad(page, async target => {
      if (entry === "F2") await page.keyboard.press("F2");
      await page.keyboard.type("Launch");
      await page.keyboard.press(key);
      await expect(target).toBeFocused();
      await expect(target).toHaveText(title);
    });
    await expect(topic.locator("textarea, [contenteditable=true]")).toHaveCount(0);
    await expect(topic).toBeFocused();
    await topic.press("F2");
    const field = topic.locator(".ProseMirror[contenteditable=true]");
    await expect(field).toBeFocused();
    await expect(field).toHaveText(title);
  });
}

test("text inserted without a keydown survives loading and the next edit has rich text", async ({ page }) => {
  const topic = await duringEditorLoad(page, async target => {
    await target.press("F2");
    await page.keyboard.insertText(" Q3");
  });
  const field = topic.locator("textarea");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Central Topic Q3");
  await expect(topic.getByRole("status")).toHaveText("Plain text only");
  await expect(topic.getByRole("status")).not.toHaveAttribute("title");
  await page.keyboard.type(" goals");
  await field.press("Enter");
  await expect(topic).toBeFocused();
  await topic.press("F2");
  await expect(topic.locator(".ProseMirror[contenteditable=true]")).toHaveText("Central Topic Q3 goals");
});

test("loading the rich editor does not replace a field during composition", async ({ page }) => {
  const topic = await duringEditorLoad(page, async target => {
    await target.press("F2");
    const field = target.locator("textarea");
    await expect(field).toBeFocused();
    await field.dispatchEvent("compositionstart");
  });
  const field = topic.locator("textarea");
  await expect(field).toBeFocused();
  await field.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true });
  await expect(field).toBeFocused();
  await field.dispatchEvent("compositionend");
  await page.keyboard.insertText(" 计划");
  await field.press("Enter");
  await expect(topic).toHaveText("Central Topic 计划");
});

test("moving the caret while loading preserves the insertion point and blur commits", async ({ page }) => {
  const topic = await duringEditorLoad(page, async target => {
    await target.press("F2");
    await page.keyboard.press("ArrowLeft");
  });
  await expect(topic.locator("textarea")).toBeFocused();
  await page.keyboard.insertText("!");
  const outside = page.getByRole("button", { name: "Reset canvas", exact: true });
  await outside.focus();
  await expect(topic).toHaveText("Central Topi!c");
  await expect(outside).toBeFocused();
});

test("an untouched edit upgrades to rich text without dropping focus or showing an error", async ({ page }) => {
  const topic = await duringEditorLoad(page, async target => {
    await page.keyboard.press("L");
    await expect(target.locator("textarea")).toHaveValue("L");
    await expect(target.getByRole("status")).toHaveCount(0);
    await target.evaluate(element => {
      const observer = new MutationObserver(() => {
        if (!element.contains(document.activeElement)) element.dataset.focusGap = "true";
        if (element.querySelector(".ProseMirror[contenteditable=true]")) observer.disconnect();
      });
      observer.observe(element, { childList: true, subtree: true });
    });
  });
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  await expect(field).toBeFocused();
  expect(await topic.getAttribute("data-focus-gap")).toBeNull();
  await page.keyboard.type("aunch");
  await field.press("Enter");
  await expect(topic).toHaveText("Launch");
});
