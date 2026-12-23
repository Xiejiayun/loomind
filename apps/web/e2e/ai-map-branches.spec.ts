import { randomUUID } from "node:crypto";
import { createDocument, createSheet, createTopic, validateDocumentInvariants } from "@mindmap/core/model";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

const rootTitle = "GitHub Copilot CLI 整体架构";
const titles = ["产品边界", "终端入口与会话上下文", "代理编排与模型服务", "工具执行与权限边界", "配置与扩展", "端到端示例"];
const branches = titles.map((title) => ({ title, children: [{ title: `${title}说明` }] }));
test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1600, height: 1100 } });

async function checkCanvas(page: Page) {
  const canvas = page.getByRole("application");
  await expect(canvas.getByRole("treeitem")).toHaveCount(1 + titles.length * 2);
  for (const title of [rootTitle, ...branches.flatMap((branch) => [branch.title, branch.children[0].title])]) {
    await expect(canvas.getByRole("treeitem", { name: new RegExp(`^${title},`) })).toBeVisible();
  }
  await expect(canvas.locator('[data-layer="tree-edges"] > path')).toHaveCount(titles.length * 2);
  await expect.poll(() => canvas.evaluate((element) => {
    const root = element.querySelector('[aria-level="1"]')!.getBoundingClientRect();
    return [...element.querySelectorAll('[aria-level="2"]')].filter((card) => card.getBoundingClientRect().right <= root.left + 1).length;
  })).toBe(3);
}

async function seedOldWriterDraft(page: Page, mapId: string) {
  return page.evaluate((id) => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("loomind-db");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("docs", "readwrite");
      let changed = 0;
      const scan = tx.objectStore("docs").openCursor();
      scan.onsuccess = () => {
        const row = scan.result;
        if (!row) return;
        const draft = row.value;
        if (draft.kind === "draft" && draft.mapId === id && draft.history) {
          delete draft.history;
          delete draft.fingerprint;
          const root = draft.document.sheets[0].rootTopic;
          root.children = root.children.flatMap((child: unknown) => [child, structuredClone(child)]);
          row.update(draft);
          changed++;
        }
        row.continue();
      };
      tx.oncomplete = () => { db.close(); resolve(changed); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), mapId);
}

const cases = {
  regenerate: "regenerating a saved bilateral map replaces its branches and lines, including after reopening",
  pending: "reopening a pending AI map keeps acknowledged branch identities when its collaboration frames replay",
  legacy: "a pre-fix JSON draft with duplicated branches reopens against its original published updates",
};

test("edits a saved single-topic map in place even without any conversation history", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "map-author");
  const mapId = randomUUID();
  const api = `${cloud.origin}/api/mindmaps/${mapId}`;
  const headers = { "X-Loomind-Owner": "map-author", Origin: cloud.origin };
  const root = createTopic("existing-root", "Study", { note: { format: "markdown", text: "My field notes" } });
  const doc = createDocument([createSheet("sheet", "Study", root)]);
  expect((await page.request.put(api, { data: doc, headers: { ...headers, "If-Match": '"0"' } })).ok()).toBe(true);
  await page.route("**/api/ai/config?tier=pro", route => route.fulfill({ json: {
    tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture", dailyLimit: 100, remainingToday: 100, requiresLogin: false,
  } }));
  await page.route("**/api/ai/stream", route => route.fulfill({ contentType: "text/event-stream", body:
    'event: commands\ndata: {"ops":[{"kind":"setTitle","targetTopicId":"existing-root","title":"Research"}]}\n\n' +
    'event: done\ndata: {"summary":"Renamed the topic","appliedCount":1}\n\n' }));
  await page.goto(`${cloud.origin}/app/mindmaps/${mapId}`);
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  if (!await chat.isVisible()) await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
  await expect(chat.getByText(/Web search runs|The AI searches the web/)).toBeVisible();
  const prompt = "Rename this topic to Research";
  await chat.getByRole("textbox").fill(prompt);
  await chat.getByRole("button", { name: "Regenerate entire map…" }).click();
  const confirmDialog = page.getByRole("dialog", { name: "Regenerate entire map" });
  await confirmDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirmDialog).toBeHidden();
  await expect(chat.getByRole("textbox")).toHaveValue(prompt);
  const request = page.waitForRequest("**/api/ai/stream");
  const saved = page.waitForResponse(response => response.url() === api && response.request().method() === "PUT" && response.ok());
  await chat.getByRole("button", { name: "Send" }).click();
  const body = (await request).postDataJSON();
  expect(body).toMatchObject({ intent: "chat", context: { outline: { id: root.id, title: "Study", note: "My field notes" } } });
  expect(body.history).toBeUndefined();
  await saved;
  const { document } = await (await page.request.get(api, { headers })).json();
  expect(document.sheets[0].rootTopic).toEqual(createTopic(root.id, "Research", { note: root.note }));
});

test("pending chat history blocks regeneration without reporting lost sources or consuming the prompt", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "map-author");
  const mapId = randomUUID();
  const api = `${cloud.origin}/api/mindmaps/${mapId}`;
  const headers = { "X-Loomind-Owner": "map-author", Origin: cloud.origin, "If-Match": '"0"' };
  const document = createDocument([createSheet("sheet", "Study", createTopic("root", "Original"))]);
  expect((await page.request.put(api, { data: document, headers })).ok()).toBe(true);
  const history = Promise.withResolvers<void>();
  const loading = page.waitForRequest(api + "/ai-chat");
  await page.route(api + "/ai-chat", async route => {
    if (route.request().method() === "GET") await history.promise;
    await route.continue();
  });
  const requests: unknown[] = [];
  await page.route("**/api/ai/stream", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ contentType: "text/event-stream", body:
      'event: map_patch\ndata: {"partial":{"root":{"title":"Revised"}}}\n\n' +
      'event: done\ndata: {"summary":"Regeneration finished","appliedCount":1}\n\n' });
  });
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const regenerate = chat.getByRole("button", { name: "Regenerate entire map…" });
  const input = chat.getByRole("textbox");
  const prompt = "Draw this map again";
  const missing = chat.getByRole("alert").filter({ hasText: "The selected originals could not be restored" });
  try {
    await page.goto(`${cloud.origin}/app/mindmaps/${mapId}`);
    await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
    if (!await chat.isVisible()) await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
    await loading;
    await input.fill(prompt);
    await expect(chat.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await input.press("Enter");
    await expect(regenerate).toBeDisabled();
    await expect(missing).toHaveCount(0);
    await expect(input).toHaveValue(prompt);
    expect(requests).toEqual([]);
  } finally {
    history.resolve();
  }
  await expect(regenerate).toBeEnabled();
  await expect(missing).toHaveCount(0);
  await expect(input).toHaveValue(prompt);
  await regenerate.click();
  await page.getByRole("dialog", { name: "Regenerate entire map" }).getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect(chat.getByText("Regeneration finished", { exact: true }).first()).toBeVisible();
  expect(requests).toMatchObject([{ intent: "generate_map", prompt }]);
  await expect(page.getByRole("application").getByRole("treeitem", { name: /^Revised,/ })).toBeVisible();
});

for (const [mode, description] of Object.entries(cases)) test(description, async ({ cloud, context, browser }) => {
  test.setTimeout(60_000);
  const recover = mode !== "regenerate";
  const page = await cloud.openPage(context, "map-author");
  const mapId = randomUUID();
  const url = `${cloud.origin}/app/mindmaps/${mapId}`;
  const api = `${cloud.origin}/api/mindmaps/${mapId}`;
  const headers = { "X-Loomind-Owner": "map-author", Origin: cloud.origin };
  const original = createDocument([createSheet("sheet", "Architecture", createTopic("root", rootTitle, {
    children: recover ? [] : titles.map((title, index) => createTopic(`old-${index}`, title)),
  }))]);
  const createHeaders: Record<string, string> = { ...headers, "If-Match": '"0"' };
  if (recover) {
    const workspace = await page.request.post(`${cloud.origin}/api/workspaces`, { headers, data: { name: "Collaboration replay" } });
    expect(workspace.status()).toBe(201);
    createHeaders["X-Loomind-Workspace"] = (await workspace.json()).id;
  }
  expect((await page.request.put(api, { data: original, headers: createHeaders })).status()).toBe(200);
  await page.route("**/api/ai/stream", (route) => {
    expect(route.request().postDataJSON().intent).toBe("generate_map");
    const events = [branches.slice(0, 2), branches, branches].map((children) =>
      `event: map_patch\ndata: ${JSON.stringify({ partial: { root: { title: rootTitle, children } } })}\n\n`);
    return route.fulfill({ contentType: "text/event-stream", body: events.join("") + 'event: done\ndata: {"summary":"Fixture complete","appliedCount":1}\n\n' });
  });
  await page.goto(url);
  const synced = page.getByRole("button", { name: "Synced", exact: true });
  await expect(synced).toBeVisible();
  let hold = recover;
  await page.route(api, (route) => hold && route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue());
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  if (!await chat.isVisible()) await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
  await chat.getByRole("textbox").fill("Draw this map again");
  const pendingWrite = recover ? page.waitForRequest((req) => req.url() === api && req.method() === "PUT") : undefined;
  const published = recover ? page.waitForResponse((response) => response.url() === api + "/collab" && response.request().method() === "POST"
    && !!response.request().postDataJSON().updateB64 && response.ok()) : undefined;
  await chat.getByRole("button", { name: "Regenerate entire map…" }).click();
  const regenerateDialog = page.getByRole("dialog", { name: "Regenerate entire map" });
  await regenerateDialog.getByRole("button", { name: "Regenerate", exact: true }).click();
  await expect(regenerateDialog).toBeHidden();
  await expect(chat.getByText("Fixture complete", { exact: true }).first()).toBeVisible();
  await checkCanvas(page);
  if (recover) {
    await Promise.all([pendingWrite, published]);
    const baseline = await (await page.request.get(api, { headers: { ...headers, "X-Loomind-Checkpoint": "1" } })).json();
    expect(baseline.document.sheets[0].rootTopic.children).toHaveLength(0);
    const replica = LoroSyncAdapter.fromSnapshot(Buffer.from(baseline.checkpoint.snapshot, "base64"));
    let cursor = baseline.checkpoint.cursor;
    await expect.poll(async () => {
      const reply = await page.request.get(`${api}/collab?since=${cursor}`, { headers: { ...headers, "X-Loomind-Room": baseline.checkpoint.room } });
      for (const entry of (await reply.json()).updates) {
        expect(replica.importUpdates(Buffer.from(entry.updateB64, "base64"))).toBe(true);
        cursor = entry.seq;
      }
      return replica.getDocument().sheets[0].rootTopic.children.flatMap((child) => child.children).length;
    }, { timeout: 12_000 }).toBe(titles.length);
    if (mode === "legacy") expect(await seedOldWriterDraft(page, mapId)).toBeGreaterThan(0);
    hold = false;
    const caughtUp = page.waitForRequest((req) => req.url().startsWith(api + "/collab?since=") && Number(new URL(req.url()).searchParams.get("since")) > 0);
    const replay = page.waitForResponse((response) => response.url().startsWith(api + "/collab?since=") && response.ok());
    await page.reload();
    expect((await (await replay).json()).updates.length).toBeGreaterThan(0);
    await caughtUp;
    await checkCanvas(page);
  }
  await expect(synced).toBeVisible();
  const { document } = await (await page.request.get(api, { headers })).json();
  expect(validateDocumentInvariants(document)).toEqual([]);
  expect(document.sheets[0].rootTopic.children).toHaveLength(titles.length);
  expect(document.sheets[0].rootTopic.children.map((topic: { id: string }) => topic.id)).not.toContain("old-0");
  const freshContext = await browser.newContext({ ...cloudBrowser, viewport: { width: 1600, height: 1100 } });
  try {
    const fresh = await cloud.openPage(freshContext, "map-author");
    await fresh.goto(url);
    await expect(fresh.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
    await checkCanvas(fresh);
  } finally { await freshContext.close(); }
});

test("reopening a generated map with its old creation draft shows the saved branches without a new revision", async ({ cloud, context }) => {
  test.setTimeout(60_000);
  const owner = "creation-author", prompt = "Analyze the architecture";
  const page = await cloud.openPage(context, owner);
  const firstSave = Promise.withResolvers<void>();
  await page.route("**/api/ai/stream", async (route) => {
    await firstSave.promise;
    // This regression checks bilateral mind-map edges, independently of prompt layout inference.
    const partial = { recommendedStructure: "mindmap", root: { title: rootTitle, children: branches } };
    await route.fulfill({ contentType: "text/event-stream", body: `event: map_patch\ndata: ${JSON.stringify({ partial })}\n\nevent: done\ndata: {"summary":"Fixture complete","appliedCount":1}\n\n` });
  });
  await page.goto(`${cloud.origin}/app`);
  await page.locator("#lm-home-prompt").fill(prompt);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const synced = page.getByRole("button", { name: "Synced", exact: true });
  await expect(synced).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  const api = `${cloud.origin}/api/mindmaps/${id}`, headers = { "X-Loomind-Owner": owner };
  const first = await page.request.get(`${api}/revisions/1`, { headers });
  expect(first.ok()).toBe(true);
  const { document: seed } = await first.json();
  expect(seed.sheets[0].rootTopic.children).toHaveLength(0);
  firstSave.resolve();
  await checkCanvas(page);
  await expect(synced).toBeVisible();
  const saved = await (await page.request.get(api, { headers })).json();
  expect(saved.revision).toBeGreaterThan(1);

  await page.evaluate(({ owner, id, seed }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("loomind-db");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("docs", "readwrite");
      tx.objectStore("docs").put({ schema: 2, kind: "draft", owner, mapId: id, writerId: "before-handoff", localGen: 1,
        ackedGen: 0, baseRevision: 0, updatedAt: 1, access: "owner", document: seed }, `v2:draft:${owner}:${id}:before-handoff`);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), { owner, id, seed });
  await page.reload();
  await expect(synced).toBeVisible();
  await checkCanvas(page);
  expect(await (await page.request.get(api, { headers })).json()).toEqual(saved);
});
