import { expect, test, type Page } from "@playwright/test";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { documentFromTopic } from "../src/outline.js";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

async function setLibrary(page: Page, maps: Array<{ id: string; title: string }>) {
  await useLocalFixtures(page, true);
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: { maps, workspaces: [], order: [], inboxInvites: [] },
  }));
}

test("opens a map outside bootstrap with the resolved role, retries transient failure and respects revocation", async ({ page }) => {
  const id = crypto.randomUUID();
  const title = "Older shared roadmap";
  const summary = { id, title, access: "viewer", updatedAt: "2020-01-01", revision: 1, workspaceId: null, shared: true };
  await setLibrary(page, []);
  let status = 503;
  let reads = 0;
  await page.route(`**/api/mindmaps/${id}/summary`, (route) => route.fulfill({ status, json: status === 200 ? summary : { error: "Unavailable" } }));
  await page.route(`**/api/mindmaps/${id}`, (route) => {
    reads += 1;
    return route.fulfill({ json: { revision: 1, document: documentFromTopic(title) } });
  });
  await page.goto(`/app/mindmaps/${id}`);
  await expect(page.getByRole("alert")).toContainText("Unable to load cloud maps");
  expect(reads).toBe(0);
  status = 200;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("application").getByText(title, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  expect(reads).toBeGreaterThan(0);
  const previousReads = reads;
  status = 404;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Mind map not found" })).toBeVisible();
  await expect(page.getByRole("application")).toHaveCount(0);
  expect(reads).toBe(previousReads);
});

test("a delayed summary cannot open the old route after switching maps", async ({ page }) => {
  const delayed = crypto.randomUUID();
  const current = { id: crypto.randomUUID(), title: "Newer plan", access: "viewer", workspaceId: null, updatedAt: "2026-01-01" };
  await setLibrary(page, [current]);
  let finish!: () => void;
  const hold = new Promise<void>((resolve) => { finish = resolve; });
  const pattern = `**/api/mindmaps/${delayed}/summary`;
  await page.route(pattern, async (route) => {
    await hold;
    await route.fulfill({ json: { ...current, id: delayed, title: "Should not open" } });
  });
  await page.route(`**/api/mindmaps/${current.id}`, (route) => route.fulfill({ json: { revision: 1, document: documentFromTopic(current.title) } }));
  const request = page.waitForRequest(pattern);
  await page.goto(`/app/mindmaps/${delayed}`);
  await request;
  await page.getByRole("button", { name: "Toggle mind maps in Shared maps" }).click();
  const response = page.waitForResponse(pattern);
  await page.getByRole("complementary").getByRole("link", { name: current.title }).click();
  finish();
  await response;
  await expect(page).toHaveURL(`/app/mindmaps/${current.id}`);
  await expect(page.getByRole("application").getByText(current.title, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Should not open")).toHaveCount(0);
});

test("a cold editor waits for its document and can retry without exposing an editable sample", async ({ page }) => {
  const id = crypto.randomUUID();
  const title = "Shared design notes";
  const summary = { id, title, access: "editor", updatedAt: "2026-01-01", revision: 3, workspaceId: null };
  await setLibrary(page, [summary]);
  const document = documentFromTopic(title);
  const snapshot = new LoroSyncAdapter(document).exportSnapshot();
  const checkpoint = { room: crypto.randomUUID(), cursor: 0, snapshot: Buffer.from(snapshot).toString("base64") };
  const pending = Promise.withResolvers<void>();
  const url = `**/api/mindmaps/${id}`;
  const writes: string[] = [];
  let announcedSheetId: string | undefined;
  let offline = true;
  await page.route((target) => target.pathname === `/api/mindmaps/${id}/collab`, async (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      return route.fulfill({ json: { revision: summary.revision, latestSeq: checkpoint.cursor, updates: [], peers: [] } });
    }
    const frame = request.method() === "POST" ? request.postDataJSON() : null;
    if (!frame || frame.updateB64) writes.push(`${request.method()} /collab`);
    await route.fulfill({ json: { seq: 0, peers: [] } });
    if (frame?.viewport) announcedSheetId = frame.viewport.sheetId;
  });
  await page.route(url, async (route) => {
    if (route.request().method() !== "GET") writes.push(route.request().method());
    if (offline) {
      await pending.promise;
      return route.fulfill({ status: 503, json: { error: "Offline" } });
    }
    return route.fulfill({ json: { revision: 3, document, checkpoint } });
  });
  const request = page.waitForRequest(url);
  await page.goto(`/app/mindmaps/${id}`);
  await request;
  try {
    await expect(page.getByText("Opening mind map…", { exact: true })).toBeVisible();
    await expect(page.getByRole("application")).toHaveCount(0);
  } finally {
    pending.resolve();
  }
  await expect(page.getByRole("alert")).toHaveText("This mind map is currently unavailable.");
  await expect(page.getByRole("application")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Back to workspace" })).toHaveAttribute("href", "/app");
  offline = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("application").getByText(title, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Format", exact: true })).toBeVisible();
  await expect.poll(() => announcedSheetId).toBe(document.activeSheetId);
  expect(writes).toEqual([]);
});

test("a failed local read cannot start editing an unchecked cloud copy", async ({ page }) => {
  const id = crypto.randomUUID();
  const cloudMap = { id, title: "Cloud copy", access: "owner", updatedAt: "2026-01-01", workspaceId: null, revision: 1 };
  await setLibrary(page, [cloudMap]);
  await page.route("**/empty-fixture", (route) => route.fulfill({ contentType: "text/html", body: "Storage fixture" }));
  await page.goto("/empty-fixture");
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const future = indexedDB.open("loomind-db", 4);
    future.onsuccess = () => { future.result.close(); resolve(); };
    future.onerror = () => reject(future.error);
  }));
  const document = documentFromTopic("Cloud copy");
  const snapshot = new LoroSyncAdapter(document).exportSnapshot();
  const checkpoint = { room: crypto.randomUUID(), cursor: 0, snapshot: Buffer.from(snapshot).toString("base64") };
  let reads = 0;
  await page.route(`**/api/mindmaps/${id}`, (route) => {
    reads += 1;
    return route.fulfill({ json: { revision: 1, document, checkpoint } });
  });
  await page.goto(`/app/mindmaps/${id}`);
  await expect(page.getByRole("alert")).toContainText("Unable to load local maps");
  expect(reads).toBe(0);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const removeFixture = indexedDB.deleteDatabase("loomind-db");
    removeFixture.onsuccess = () => resolve();
    removeFixture.onerror = () => reject(removeFixture.error);
  }));
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("application").getByText("Cloud copy", { exact: true }).first()).toBeVisible();
});

test("a blocked IndexedDB upgrade offers retry and opens the unuploaded draft once the old tab closes", async ({ context, page }) => {
  const id = crypto.randomUUID();
  const document = documentFromTopic("Offline whiteboard");
  const blocker = await context.newPage();
  await blocker.route("**/old-tab", (route) => route.fulfill({ contentType: "text/html", body: "Old tab" }));
  await blocker.goto("/old-tab");
  await blocker.evaluate(({ id, document }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("loomind-db", 2);
    request.onupgradeneeded = () => request.result.createObjectStore("docs");
    request.onsuccess = () => {
      Object.assign(window, { oldConnection: request.result });
      const tx = request.result.transaction("docs", "readwrite");
      tx.objectStore("docs").put({ revision: 0, dirty: true, document }, `google:mobile-test:${id}`);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  }), { id, document });
  await setLibrary(page, []);
  await page.goto(`/app/mindmaps/${id}`);
  await expect(page.getByRole("alert")).toContainText("Close other Loomind tabs");
  await expect(page.getByRole("application")).toHaveCount(0);
  await blocker.close();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("application").getByText("Offline whiteboard", { exact: true }).first()).toBeVisible();
});
