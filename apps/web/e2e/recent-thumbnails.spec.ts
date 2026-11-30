import { randomUUID } from "node:crypto";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { expect, type Locator } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";
import { useLocalFixtures } from "./fixtures.js";

test.use(cloudBrowser);

const title = "GitHub Copilot CLI 整体架构";
const branches = ["产品边界", "终端入口与会话上下文", "代理编排与模型服务", "工具执行与权限边界", "配置与扩展", "端到端示例", "故障诊断"];

async function artwork(card: Locator) {
  return card.locator("img").evaluate(async (image: HTMLImageElement) => {
    const [source] = await Promise.all([fetch(image.src).then((response) => response.text()), image.decode()]);
    const svg = new DOMParser().parseFromString(source, "image/svg+xml");
    return {
      labels: [...svg.querySelectorAll("text")].map((label) => label.textContent),
      paths: [...svg.querySelectorAll("path")].map((path) => [path.getAttribute("d"), path.getAttribute("stroke") ?? path.getAttribute("fill")]),
    };
  });
}

test("Recent revalidates a root-only cache and draws the same active-sheet branches as the editor", async ({ cloud, context }) => {
  test.setTimeout(60_000);
  const owner = "thumbnail-author";
  const page = await cloud.openPage(context, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = randomUUID(), api = `${cloud.origin}/api/mindmaps/${id}`;
  const headers = { "X-Loomind-Owner": owner, Origin: cloud.origin };
  const doc = createDocument([createSheet("outline", "Outline", createTopic("seed", "Original seed"))]);
  expect((await page.request.put(api, { data: doc, headers: { ...headers, "If-Match": '"0"' } })).ok()).toBe(true);
  await page.goto(`${cloud.origin}/app`);
  const card = page.locator(`.lm-recent-card[href="/app/mindmaps/${id}"]`);
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Original seed"]);

  const root = createTopic("root", title, { subtitle: "从命令行请求到执行结果", children: branches.map((name, index) =>
    createTopic(`branch-${index}`, name, { direction: index % 2 ? "left" : "right", collapsed: index === 6,
      children: [createTopic(`leaf-${index}`, `${name}详解`, { subtitle: "区分使用场景、输入和输出，了解每一步如何与其他模块配合。" })] })) });
  doc.sheets.push(createSheet("architecture", title, root, { floatingTopics: [createTopic("floating", "旁注", { floatingPos: { x: 90, y: -240 } })] }));
  doc.activeSheetId = "architecture";
  expect((await page.request.put(api, { data: doc, headers: { ...headers, "If-Match": '"1"' } })).ok()).toBe(true);
  const refresh = page.waitForResponse((response) => response.url() === api && response.request().headers()["if-none-match"] === '"1"');
  await page.reload();
  expect((await refresh).status()).toBe(200);
  await expect(async () => expect((await artwork(card)).labels).toContain(title)).toPass({ timeout: 5000 });
  const preview = await artwork(card);
  expect(preview.labels).toEqual(expect.arrayContaining([...branches, "端到端示例详解", "旁注", root.subtitle]));
  expect(preview.labels).not.toContain("Original seed");
  expect(preview.labels).not.toContain("故障诊断详解");
  await expect(card.locator("img")).toHaveCSS("background-color", "rgb(14, 16, 21)");
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(card.locator("img")).not.toHaveCSS("background-color", "rgb(14, 16, 21)");
  expect((await artwork(card)).paths).not.toEqual(preview.paths);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const unchanged = page.waitForResponse((response) => response.url() === api && response.status() === 304);
  await page.reload();
  await unchanged;
  expect(await artwork(card)).toEqual(preview);
  await test.info().attach("recent-thumbnail", { body: await card.screenshot(), contentType: "image/png" });

  await card.click();
  const canvas = page.getByRole("application");
  const edges = canvas.locator('[data-layer="tree-edges"] > path');
  await expect(edges).toHaveCount(13);
  expect(preview.paths).toEqual(await edges.evaluateAll((paths) => paths.map((path) =>
    [path.getAttribute("d"), path.getAttribute("stroke") ?? path.getAttribute("fill")])));
});

test("Recent shows pending local work and an honest placeholder for unavailable documents", async ({ page }) => {
  await useLocalFixtures(page, true);
  const pendingId = randomUUID(), savedId = randomUUID(), unavailableId = randomUUID();
  const pending = createDocument([createSheet("sheet", "Local draft", createTopic("root", "Not yet synced", {
    children: [createTopic("child", "Only on this device")],
  }))]);
  await page.goto("/app");
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  const saved = createDocument([createSheet("sheet", "Saved map", createTopic("root", "Initial title", { children: [createTopic("branch", "Saved branch")] }))]);
  await page.evaluate(({ pendingId, pending, savedId, saved }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("loomind-db", 1);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("docs", "readwrite");
      const store = tx.objectStore("docs");
      store.put({ document: pending, revision: 1, dirty: true, access: "owner" }, `google:mobile-test:${pendingId}`);
      const scope = { schema: 2, owner: "mobile-test", mapId: savedId, access: "owner" };
      store.put({ ...scope, kind: "synced", document: saved, revision: 2, updatedAt: 2 }, `v2:synced:mobile-test:${savedId}`);
      const seed = structuredClone(saved);
      seed.sheets[0].rootTopic.children = [];
      store.put({ ...scope, kind: "draft", document: seed, baseRevision: 0, localGen: 1, ackedGen: 0, writerId: "seed", updatedAt: 1 }, `v2:draft:mobile-test:${savedId}:seed`);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }), { pendingId, pending, savedId, saved });
  await page.route("**/api/mindmaps", (route) => route.fulfill({ json: [pendingId, savedId, unavailableId].map((id) =>
    ({ id, title: "Map", workspaceId: null, access: "owner", updatedAt: "2026-01-01" })) }));
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/mindmaps/${unavailableId}`, async (route) => {
    await waiting;
    await route.fulfill({ status: 503, json: { error: "Offline fixture" } });
  });
  await page.reload();
  const unavailable = page.locator(`.lm-recent-card[href$="${unavailableId}"]`);
  try {
    await expect(unavailable).toContainText("Loading preview");
    await expect(unavailable.locator("img,svg")).toHaveCount(0);
    expect((await artwork(page.locator(`.lm-recent-card[href$="${pendingId}"]`))).labels).toContain("Only on this device");
    expect((await artwork(page.locator(`.lm-recent-card[href$="${savedId}"]`))).labels).toContain("Saved branch");
  } finally { release(); }
  await expect(unavailable).toContainText("Preview unavailable");
  await expect(unavailable.locator("img,svg")).toHaveCount(0);
});
