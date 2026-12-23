import { expect, test, type Page } from "@playwright/test";
import { createDocument, createTopic } from "@mindmap/core/model";
import { confirmImport, openBlankEditor, openFileDialog, useLocalFixtures } from "./fixtures.js";

async function observeInitialCaret(page: Page) {
  await page.addInitScript(() => {
    const observations: { text: string; atEnd: boolean }[] = [];
    Object.assign(window, { initialCaretObservations: observations });
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (...args) {
      const result = focus.apply(this, args);
      if (this.matches(".ProseMirror[contenteditable=true]")) {
        // Observe the completed focus task before the browser can repair the caret
        // in a later animation frame or selectionchange event. Do not move it.
        queueMicrotask(() => {
          const selection = window.getSelection();
          if (document.activeElement !== this) return;
          if (!selection?.anchorNode || !this.contains(selection.anchorNode)) {
            observations.push({ text: this.textContent ?? "", atEnd: false });
            return;
          }
          const remaining = document.createRange();
          remaining.selectNodeContents(this);
          remaining.setStart(selection.anchorNode, selection.anchorOffset);
          observations.push({ text: this.textContent ?? "", atEnd: selection.isCollapsed && remaining.toString() === "" });
        });
      }
      return result;
    };
  });
}

test("a cold topic editor retains its first input when timers precede the next posted task", async ({ page }) => {
  await useLocalFixtures(page);
  const load = Promise.withResolvers<void>();
  await page.route("**/assets/TopicEditor-*.js", async route => {
    await load.promise;
    await route.continue();
  });
  const topic = page.getByRole("application").getByRole("treeitem").first();
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  try {
    await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
    await topic.click();
    await topic.press("F2");
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await page.evaluate(() => {
      const post = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (...args) {
        if (args[0] !== null || !document.activeElement?.matches(".ProseMirror[contenteditable=true]")) return Reflect.apply(post, this, args);
        MessagePort.prototype.postMessage = post;
        requestAnimationFrame(() => Reflect.apply(post, this, args));
      };
    });
  } finally {
    load.resolve();
  }
  await expect(field).toBeFocused();
  await page.keyboard.insertText(" Q3");
  await expect(field).toHaveText("Central Topic Q3");
  await page.clock.runFor(64);
  await expect(field).toBeFocused();
  await expect(field).toHaveText("Central Topic Q3");
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(topic).toContainText("Central Topic Q3");
});

test("composing Enter keeps editing and blur commits without stealing focus later", async ({ page }) => {
  const topic = await openTopic(page);
  const time = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: time.getTime() - 1_000 });
  await page.clock.pauseAt(time);
  await page.keyboard.press("F");
  await page.clock.runFor(1);
  const field = page.locator(".ProseMirror[contenteditable=true]");
  await expect(field).toBeFocused();
  // Explicit composition-event fixture: Enter must not commit an active IME.
  await field.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true });
  await expect(field).toBeFocused();
  await expect(field).toHaveText("F");
  await page.keyboard.type("inal branch");
  const outside = page.getByRole("button", { name: "Export", exact: true });
  await outside.focus();
  await expect(field).toHaveCount(0);
  // Advance the clock to deliver callbacks that an unmounted editor left behind.
  await page.clock.runFor(100);
  await expect(outside).toBeFocused();
  await expect(topic).toContainText("Final branch");
});

async function openTopic(page: Page) {
  await observeInitialCaret(page);
  await openBlankEditor(page);
  const doc = createDocument();
  doc.sheets[0].rootTopic.children = [createTopic("focus-target", "First paragraph")];
  doc.sheets[0].rootTopic.children[0].title.content.push({ type: "paragraph", content: [{ type: "text", text: "末尾😀" }] });
  const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles({ name: "focus.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();
  const topic = page.locator('[data-topic-id="focus-target"]');
  await topic.click();
  return topic;
}

for (const finish of ["Enter", "Escape"]) {
  test(`${finish} does not steal focus from the next edit or a toolbar control`, async ({ page }) => {
    const topic = await openTopic(page);
    await page.keyboard.press("F2");
    const field = page.locator(".ProseMirror[contenteditable=true]");
    await expect(field).toBeFocused();
    await page.clock.install();
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
    await field.fill("First edit");
    await field.press(finish);
    await expect(field).toHaveCount(0);
    await page.keyboard.press("F2");
    await expect(field).toBeFocused();
    await expect(field).toHaveText(finish === "Enter" ? "First edit" : "First paragraph末尾😀");
    await page.keyboard.insertText(" provisional");
    await page.clock.runFor(80);
    await expect(field).toBeFocused();
    await field.press(finish);
    await expect(field).toHaveCount(0);
    const outside = page.getByRole("button", { name: "Export", exact: true });
    await outside.focus();
    await page.clock.runFor(80);
    await expect(outside).toBeFocused();
    await expect(topic).toContainText(finish === "Enter" ? "First edit provisional" : "First paragraph末尾😀");
  });
}

for (const entry of ["printable", "F2"] as const) {
  test(`${entry} editing places the native caret at the end before more typing`, async ({ page }) => {
    const topic = await openTopic(page);
    await page.keyboard.press(entry === "printable" ? "F" : "F2");
    const field = page.locator(".ProseMirror[contenteditable=true]");
    await expect(field).toBeFocused();
    const initial = entry === "printable" ? "F" : "First paragraph末尾😀";
    await expect(field).toHaveText(initial);
    await expect.poll(() => page.evaluate(() => (window as typeof window & {
      initialCaretObservations: { text: string; atEnd: boolean }[];
    }).initialCaretObservations[0])).toEqual({ text: initial, atEnd: true });
    const suffix = entry === "printable" ? "inal branch" : " appended";
    await page.keyboard.type(suffix);
    await expect(field).toHaveText(initial + suffix);
    await field.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(topic).toContainText(initial + suffix);
  });
}
