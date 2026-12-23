import { expect, test, type Page } from "@playwright/test";
import { createDocument, createRichText, createSheet, createTopic } from "@mindmap/core/model";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { DB_NAME, STORE_NAME, type V2DraftRecord } from "../src/persistence.js";
import { useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

function canLeave(page: Page) {
  return page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
}

async function openWorkspace(page: Page) {
  await useWorkspaceFixtures(page);
  await page.goto("/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  const topic = page.getByRole("application").getByRole("treeitem").first();
  await expect(topic).toBeVisible();
  return topic;
}

test("canceling a workspace reload preserves the in-progress title and lets the user finish it", async ({ page }) => {
  const topic = await openWorkspace(page);
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  await topic.dblclick();
  await expect(field).toBeFocused();
  expect(await canLeave(page)).toBe(true);
  await field.fill("Keep this edit");
  const dialogs: string[] = [];
  page.on("dialog", async dialog => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.evaluate(() => window.location.reload());
  await expect.poll(() => dialogs).toEqual(["beforeunload"]);
  await expect(field).toHaveText("Keep this edit");
  await field.press("End");
  await page.keyboard.insertText(" and finish");
  await field.press("Enter");
  await expect(topic).toContainText("Keep this edit and finish");
  await expect.poll(() => page.evaluate(({ database, store }) => new Promise<string | undefined>((resolve, reject) => {
    const open = indexedDB.open(database);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction(store).objectStore(store).getAll();
      db.close();
      read.onerror = () => reject(read.error);
      read.onsuccess = () => {
        const draft = read.result.find((row: V2DraftRecord) => row.kind === "draft" && row.mapId === location.pathname.split("/").at(-1));
        resolve(draft?.document.sheets[0].rootTopic.title.content[0].content?.[0].text);
      };
    };
  }), { database: DB_NAME, store: STORE_NAME })).toBe("Keep this edit and finish");
  await expect.poll(() => canLeave(page)).toBe(true);
  await page.reload();
  await expect(topic).toContainText("Keep this edit and finish");
  expect(dialogs).toEqual(["beforeunload"]);
});

test("format-only and type-to-edit changes are guarded, but reverting and Escape release the guard", async ({ page }) => {
  const topic = await openWorkspace(page);
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  await topic.dblclick();
  await expect(field).toBeFocused();
  await field.press("ControlOrMeta+a");
  await field.press("ControlOrMeta+b");
  await expect(field.locator("strong")).toBeVisible();
  expect(await canLeave(page)).toBe(false);
  await field.press("ControlOrMeta+b");
  await expect.poll(() => canLeave(page)).toBe(true);
  await field.press("Escape");
  await expect(topic).toBeFocused();
  await page.keyboard.press("x");
  await expect(field).toHaveText("x");
  expect(await canLeave(page)).toBe(false);
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  expect(await canLeave(page)).toBe(true);
  await page.keyboard.press("Control+f");
  await page.getByRole("search").getByPlaceholder(/Find in titles/).fill("not a document edit");
  expect(await canLeave(page)).toBe(true);
});

test("offline plain-text title protection ends when the original value is restored", async ({ page, context }) => {
  await page.route("**/assets/TopicEditor-*.js", async route => {
    await context.setOffline(true);
    await route.abort("internetdisconnected");
  });
  const topic = await openWorkspace(page);
  await topic.dblclick();
  const field = topic.getByRole("textbox", { name: "Plain text only" });
  await expect(field).toBeFocused();
  const original = await field.inputValue();
  expect(await canLeave(page)).toBe(true);
  await field.fill("Offline title");
  expect(await canLeave(page)).toBe(false);
  await field.fill(original);
  expect(await canLeave(page)).toBe(true);
});

test("the sandbox keeps its own exit behavior without opting in to workspace warnings", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const topic = page.getByRole("application").getByRole("treeitem").first();
  await topic.dblclick();
  const field = topic.locator(".ProseMirror[contenteditable=true]");
  await expect(field).toBeFocused();
  await field.fill("Local change");
  expect(await canLeave(page)).toBe(true);
});

test("workspace outline, sheet and callout drafts warn only while changed", async ({ page }) => {
  const id = crypto.randomUUID();
  const root = createTopic("root", "Report", { callout: { id: "callout", title: createRichText("Follow up") } });
  const document = createDocument([createSheet("sheet", "Research", root)]);
  const snapshot = new LoroSyncAdapter(document).exportSnapshot();
  const checkpoint = { room: crypto.randomUUID(), cursor: 0, snapshot: Buffer.from(snapshot).toString("base64") };
  await useWorkspaceFixtures(page, { maps: [{ id, title: "Report", access: "owner", revision: 1, workspaceId: null, updatedAt: "2026-01-01" }] });
  await page.route(`**/api/mindmaps/${id}`, route => route.fulfill({ json: { revision: 1, document, checkpoint } }));
  await page.goto(`/app/mindmaps/${id}`);
  const sheet = page.getByRole("tab", { selected: true });
  const callout = page.getByTitle("Double-click to edit callout");
  for (const control of [sheet, callout]) {
    await control.dblclick();
    const input = control.getByRole("textbox");
    await expect(input).toBeFocused();
    expect(await canLeave(page)).toBe(true);
    await input.fill("In progress");
    expect(await canLeave(page)).toBe(false);
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    expect(await canLeave(page)).toBe(true);
  }
  await page.getByRole("button", { name: "Outline", exact: true }).click();
  const row = page.locator('[data-outline-topic-id="root"]');
  await row.getByText("Report", { exact: true }).dblclick();
  const title = row.getByRole("textbox");
  await title.fill("Field report");
  expect(await canLeave(page)).toBe(false);
  await title.press("Escape");
  await expect(title).toHaveCount(0);
  expect(await canLeave(page)).toBe(true);
  await row.getByRole("button", { name: "Toggle / edit note" }).click();
  const note = page.getByRole("tree", { name: "Outline", exact: true }).locator("textarea");
  await note.fill("Pending note");
  expect(await canLeave(page)).toBe(false);
  await note.fill("");
  expect(await canLeave(page)).toBe(true);
});
