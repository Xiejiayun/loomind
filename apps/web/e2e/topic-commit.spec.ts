import { expect, test } from "@playwright/test";
import { createDocument, createRichText, createSheet, createTopic } from "@mindmap/core/model";
import { openBlankEditor, useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1100, height: 800 }, isMobile: false, hasTouch: false });

test("Enter saves exactly the typed paragraphs, Shift+Enter adds a line, and Escape discards an edit", async ({ page }) => {
  await openBlankEditor(page);
  const topic = page.getByRole("application").getByRole("treeitem").first();
  const field = page.locator(".ProseMirror[contenteditable=true]");
  const paragraphs = field.locator(":scope > p");
  const expectedText = ["First observation", "保留第二行"];

  await topic.dblclick();
  await expect(field).toBeFocused();
  await field.press("ControlOrMeta+a");
  await field.press("Backspace");
  await expect(field).toHaveText("");
  await page.keyboard.insertText(expectedText[0]);
  await field.press("Shift+Enter");
  await page.keyboard.insertText(expectedText[1]);
  await field.press("Enter");
  await expect(field).toHaveCount(0);

  await topic.dblclick();
  await expect(paragraphs).toHaveText(expectedText);
  await field.press("ControlOrMeta+a");
  await page.keyboard.insertText("Discarded draft");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await topic.dblclick();
  await expect(paragraphs).toHaveText(expectedText);
});

test("sandbox reload saves the focused rich title but not an edit canceled with Escape", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const topic = page.getByRole("application").getByRole("treeitem").first();
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  await topic.dblclick();
  await expect(field).toBeFocused();
  await field.fill("Keep this live title");
  await field.press("ControlOrMeta+a");
  await field.press("ControlOrMeta+b");
  await expect(field.locator("strong")).toHaveText("Keep this live title");
  await expect(field).toBeFocused();
  await page.reload();
  await expect(topic.locator("strong")).toHaveText("Keep this live title");

  await topic.dblclick();
  await expect(field).toBeFocused();
  await field.fill("Discard this edit");
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  await page.reload();
  await expect(topic.locator("strong")).toHaveText("Keep this live title");
});

test("sandbox reload commits the focused outline, sheet and callout fields", async ({ page }) => {
  await useLocalFixtures(page);
  const root = createTopic("root", "Report", {
    note: { format: "markdown", text: "Original note" },
    callout: { id: "callout", title: createRichText("Original callout") },
  });
  const draft = createDocument([createSheet("sheet", "Research", root)]);
  await page.addInitScript(doc => {
    const key = "loomind:sandbox-draft:v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(doc));
  }, draft);
  await page.goto("/sandbox");
  const row = page.locator('[data-outline-topic-id="root"]');
  await row.getByText("Report", { exact: true }).dblclick();
  await row.getByRole("textbox").fill("Field report");
  await page.reload();
  await expect(row).toContainText("Field report");

  const toggleNote = row.getByRole("button", { name: "Toggle / edit note" });
  const note = page.getByRole("tree", { name: "Outline", exact: true }).locator("textarea");
  await toggleNote.click();
  await note.fill("Field observation");
  await page.reload();
  await toggleNote.click();
  await expect(note).toHaveValue("Field observation");

  const sheet = page.getByRole("tab", { selected: true });
  await sheet.dblclick();
  await sheet.getByRole("textbox").fill("Fieldwork");
  await page.reload();
  await expect(sheet).toHaveText("Fieldwork");

  const callout = page.getByTitle("Double-click to edit callout");
  await callout.dblclick();
  await callout.getByRole("textbox").fill("Needs follow-up");
  await page.reload();
  await expect(callout).toContainText("Needs follow-up");
  await expect(row).toContainText("Field report");
});

for (const action of ["reload", "leave"]) {
  test(`canceling a pending editor preload lets the browser ${action} without a recovery reload`, async ({ page }) => {
    await useLocalFixtures(page);
    const documents: string[] = [];
    page.on("request", request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        documents.push(new URL(request.url()).pathname);
      }
    });
    const release = Promise.withResolvers<void>();
    const chunk = "**/assets/TopicEditor-*.js";
    await page.route(chunk, async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      const preload = page.waitForRequest(chunk);
      await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
      await preload;
      if (action === "reload") await page.reload();
      else await page.goto("/");
    } finally {
      release.resolve();
    }
    const destination = action === "reload" ? "/sandbox" : "/";
    await expect(page).toHaveURL(destination);
    expect(documents).toEqual(["/sandbox", destination]);
    expect(await page.evaluate(() => sessionStorage.getItem("loomind:chunk-reload-at"))).toBeNull();
  });
}

test("an unavailable rich editor still allows offline edits without discarding formatting", async ({ page, context }) => {
  const draft = createDocument();
  draft.sheets[0].rootTopic.title.content[0].content = [
    { type: "text", text: "Keep", marks: [{ type: "bold" }] },
    { type: "text", text: " draft" },
  ];
  await useLocalFixtures(page);
  await page.addInitScript(doc => {
    if (!localStorage.getItem("loomind:sandbox-draft:v1")) localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc));
  }, draft);
  let navigations = 0;
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame() && new URL(frame.url()).pathname === "/sandbox") navigations++;
  });
  await page.route("**/assets/TopicEditor-*.js", route => route.fulfill({ status: 503, body: "Rich editor outage fixture" }));
  const outage = page.waitForResponse(response => /\/assets\/TopicEditor-.*\.js$/.test(response.url()));
  await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
  expect((await outage).status()).toBe(503);
  await expect.poll(() => navigations).toBe(2);
  const topic = page.getByRole("application").getByRole("treeitem").first();
  await expect(topic).toContainText("Keep draft");
  const field = topic.getByRole("textbox", { name: "Plain text only" });
  await context.setOffline(true);
  try {
    await topic.dblclick();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("Keep draft");
    await field.fill("Canceled");
    await field.press("Escape");
    await expect(topic).toContainText("Keep draft");
    await expect(topic).toBeFocused();
    await topic.press("F2");
    await expect(field).toBeFocused();
    await page.keyboard.insertText(" A");
    await field.press("Shift+Enter");
    await page.keyboard.insertText("备注😀");
    await field.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true });
    await expect(field).toHaveValue("Keep draft A\n备注😀");
    await field.press("Enter");
    await expect(field).toHaveCount(0);
    await expect(topic.locator("strong")).toHaveText("Keep");
    await expect(topic).toContainText("Keep draft A");
    await expect(topic).toContainText("备注😀");
    await expect(topic).toBeFocused();
    await page.keyboard.press("F");
    await expect(field).toHaveValue("F");
    await page.keyboard.type("inal");
    const outside = page.getByRole("button", { name: "Reset canvas", exact: true });
    await outside.focus();
    await expect(topic).toContainText("Final");
    await expect(outside).toBeFocused();
    expect(navigations).toBe(2);
  } finally {
    await context.setOffline(false);
  }
  await topic.dblclick();
  await expect(field).toBeFocused();
  await field.fill("Still typing before reload");
  await page.reload();
  await expect(topic).toContainText("Still typing before reload");
});
