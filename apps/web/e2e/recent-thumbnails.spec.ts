import { randomUUID } from "node:crypto";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { expect, type Locator } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";
import { openAccountSettings, useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

test.use(cloudBrowser);

const title = "GitHub Copilot CLI 整体架构";
const branches = ["产品边界", "终端入口与会话上下文", "代理编排与模型服务", "工具执行与权限边界", "配置与扩展", "端到端示例", "故障诊断"];

async function artwork(card: Locator) {
  return card.locator("img.lm-thumb-image").evaluate(async (image: HTMLImageElement) => {
    const [source] = await Promise.all([fetch(image.src).then((response) => response.text()), image.decode()]);
    const svg = new DOMParser().parseFromString(source, "image/svg+xml");
    return {
      labels: [...svg.querySelectorAll("text")].map((label) => label.textContent),
      paths: [...svg.querySelectorAll("path")].map((path) => [path.getAttribute("d"), path.getAttribute("stroke") ?? path.getAttribute("fill")]),
      images: [...svg.querySelectorAll("image")].map((node) => node.getAttribute("href")),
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
  const card = page.locator(".lm-recent-card").filter({ has: page.locator(`a[href="/app/mindmaps/${id}"]`) });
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
  const appearance = (await openAccountSettings(page)).getByRole("combobox", { name: "Appearance" });
  await appearance.selectOption("light");
  await expect(card.locator("img")).not.toHaveCSS("background-color", "rgb(14, 16, 21)");
  expect((await artwork(card)).paths).not.toEqual(preview.paths);
  await appearance.selectOption("dark");
  await page.keyboard.press("Escape");
  let snapshotFetchesOnReload = 0;
  const onRequest = (req: { url: () => string; method: () => string }) => {
    if (req.url() === api && req.method() === "GET") snapshotFetchesOnReload += 1;
  };
  page.on("request", onRequest);
  let releaseBootstrap!: () => void;
  const waiting = new Promise<void>((resolve) => { releaseBootstrap = resolve; });
  await page.route("**/api/workspace/bootstrap", async (route) => {
    await waiting;
    await route.continue();
  }, { times: 1 });
  const bootstrap = page.waitForResponse("**/api/workspace/bootstrap");
  await page.reload();
  try {
    await expect(card.locator(".lm-recent-card-meta > span")).toHaveText("Local only");
    await expect(async () => expect(await artwork(card)).toEqual(preview)).toPass({ timeout: 5000 });
    expect(snapshotFetchesOnReload).toBe(0);
  } finally { releaseBootstrap(); }
  expect((await bootstrap).ok()).toBe(true);
  await expect(card.locator(".lm-recent-card-meta > span")).not.toHaveText("Local only");
  await expect(async () => expect(await artwork(card)).toEqual(preview)).toPass({ timeout: 5000 });
  page.off("request", onRequest);
  expect(snapshotFetchesOnReload).toBe(0);
  await test.info().attach("recent-thumbnail", { body: await card.screenshot(), contentType: "image/png" });

  await card.locator("a").click();
  const canvas = page.getByRole("application");
  const edges = canvas.locator('[data-layer="tree-edges"] > path');
  await expect(edges).toHaveCount(13);
  expect(preview.paths).toEqual(await edges.evaluateAll((paths) => paths.map((path) =>
    [path.getAttribute("d"), path.getAttribute("stroke") ?? path.getAttribute("fill")])));
});

test("Recent follows the editor through an unsaved exit, a resumed edit and a cold reopen", async ({ cloud, context }) => {
  test.setTimeout(60_000);
  const page = await cloud.openPage(context, "returning-author");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${cloud.origin}/app`);
  await page.locator("#lm-home-prompt").fill("Architecture\n- Original branch\n  - Detail");
  await page.getByRole("button", { name: "Create from Outline" }).click();
  const synced = page.getByRole("button", { name: "Synced", exact: true });
  await expect(synced).toBeVisible();
  const mapPath = new URL(page.url()).pathname;
  const api = `${cloud.origin}${mapPath.replace("/app/", "/api/")}`;
  const card = page.locator(".lm-recent-card").filter({ has: page.locator(`a[href="${mapPath}"]`) });
  const home = page.locator('.lm-sidebar-nav a[href="/app"]');
  const topic = (text: string) => page.getByRole("application").getByRole("treeitem").filter({ hasText: text });
  async function rename(from: string, to: string) {
    await topic(from).click();
    await page.keyboard.press(to[0]);
    const field = page.locator(".ProseMirror[contenteditable=true]");
    await expect(field).toBeFocused();
    await expect(field).toHaveText(to[0]);
    await page.keyboard.insertText(to.slice(1));
    await expect(field).toHaveText(to);
    await field.press("Enter");
    await expect(topic(to)).toBeVisible();
  }

  await page.route(api, (route) => route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue());
  await rename("Original branch", "Unsynced branch");
  await home.click();
  await expect.poll(async () => (await artwork(card)).labels).toContain("Unsynced branch");
  await page.unroute(api);
  await card.locator("a").click();
  await expect(topic("Unsynced branch")).toBeVisible();
  await expect(synced).toBeVisible();
  await rename("Unsynced branch", "Final branch");
  await expect(topic("Detail")).toBeVisible();
  await topic("Final branch").click();
  await page.keyboard.press("Space");
  await expect(topic("Detail")).toHaveCount(0);
  await expect(synced).toBeVisible();
  await home.click();
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Architecture", "Final branch"]);
  await page.reload();
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Architecture", "Final branch"]);
  await card.locator("a").click();
  await expect(topic("Final branch")).toBeVisible();
  await expect(topic("Final branch")).toHaveAttribute("aria-expanded", "false");
  await expect(synced).toBeVisible();
});

test("Recent shows the editor's conflicting local branches until the user chooses the cloud version", async ({ cloud, context }) => {
  test.setTimeout(60_000);
  const owner = "conflicted-author", id = randomUUID();
  const page = await cloud.openPage(context, owner);
  await page.setViewportSize({ width: 1440, height: 900 });
  const saved = createDocument([createSheet("sheet", "Architecture", createTopic("root", "Architecture"))]);
  const api = `${cloud.origin}/api/mindmaps/${id}`;
  const headers = { "X-Loomind-Owner": owner, Origin: cloud.origin, "If-Match": '"0"' };
  expect((await page.request.put(api, { data: saved, headers })).ok()).toBe(true);
  await page.goto(`${cloud.origin}/app`);
  const card = page.locator(".lm-recent-card").filter({ has: page.locator(`a[href$="${id}"]`) });
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Architecture"]);
  const local = structuredClone(saved);
  local.sheets[0].rootTopic.children.push(createTopic("local-child", "Local branch"));
  await page.evaluate(({ owner, id, local }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("loomind-db");
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction("docs", "readwrite");
      tx.objectStore("docs").put({ schema: 2, kind: "draft", owner, mapId: id, writerId: "previous", localGen: 1,
        ackedGen: 0, baseRevision: 0, updatedAt: 1, access: "owner", document: local }, `v2:draft:${owner}:${id}:previous`);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
    open.onerror = () => reject(open.error);
  }), { owner, id, local });
  await page.reload();
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Architecture", "Local branch"]);
  await card.locator("a").click();
  const branch = page.getByRole("application").getByRole("treeitem").filter({ hasText: "Local branch" });
  await expect(branch).toBeVisible();
  await page.getByRole("button", { name: "Conflict", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Account & Sync" });
  await dialog.getByRole("button", { name: /Open cloud version/ }).click();
  const confirm = page.getByRole("dialog", { name: "Open Cloud Version" });
  await confirm.getByRole("button", { name: /Open cloud version/ }).click();
  await expect(confirm).not.toBeVisible();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  await expect(branch).toHaveCount(0);
  await page.locator('.lm-sidebar-nav a[href="/app"]').click();
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Architecture"]);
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
    const open = indexedDB.open("loomind-db");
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
  const maps = [pendingId, savedId, unavailableId].map((id) =>
    ({ id, title: "Map", workspaceId: null, access: "owner", revision: id === savedId ? 2 : 1, updatedAt: "2026-01-01" }));
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: { maps, workspaces: [], order: [], inboxInvites: [] },
  }));
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/mindmaps/${unavailableId}`, async (route) => {
    await waiting;
    await route.fulfill({ status: 503, json: { error: "Offline fixture" } });
  });
  await page.reload();
  const unavailable = page.locator(".lm-recent-card").filter({ has: page.locator(`a[href$="${unavailableId}"]`) }).locator(".lm-recent-thumb");
  await unavailable.scrollIntoViewIfNeeded();
  await expect(unavailable).toBeVisible();
  try {
    await expect(unavailable).toContainText("Loading preview");
    await expect(unavailable.locator("img,svg")).toHaveCount(0);
    expect((await artwork(page.locator(".lm-recent-card").filter({ has: page.locator(`a[href$="${pendingId}"]`) }))).labels).toContain("Only on this device");
    expect((await artwork(page.locator(".lm-recent-card").filter({ has: page.locator(`a[href$="${savedId}"]`) }))).labels).toContain("Saved branch");
  } finally { release(); }
  await expect(unavailable).toContainText("Preview unavailable");
  await expect(unavailable.locator("img,svg")).toHaveCount(0);
});

test("Recent reuses rendered revisions and releases URLs, while shared caches still require authorization", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const id = randomUUID(), workspaceId = randomUUID();
  await page.addInitScript((workspaceId) => {
    localStorage.setItem("loomind:space:mobile-test", workspaceId);
    const state = window as typeof window & { thumbnailBlobs: Map<string, Blob>; revokedThumbnails: Set<string> };
    state.thumbnailBlobs = new Map(); state.revokedThumbnails = new Set();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      if (blob instanceof Blob && blob.type.startsWith("image/svg+xml")) state.thumbnailBlobs.set(url, blob);
      return url;
    };
    URL.revokeObjectURL = (url) => { state.revokedThumbnails.add(url); revoke(url); };
  }, workspaceId);
  let revision = 1, allowed = true, snapshotReads = 0;
  let waitForPermission = Promise.resolve();
  let doc = createDocument([createSheet("sheet", "Shared", createTopic("root", "First revision"))]);
  await useWorkspaceFixtures(page, {
    workspaces: [{ id: workspaceId, name: "Shared project", role: "editor", createdAt: "2026-01-01" }],
    maps: [{ id, title: "Shared", workspaceId, access: "editor", updatedAt: "2026-01-01" }],
    order: [workspaceId],
  });
  await page.route(`**/api/mindmaps/${id}`, async (route) => {
    snapshotReads++;
    await waitForPermission;
    if (!allowed) return route.fulfill({ status: 403, json: { error: "Access revoked fixture" } });
    // WebKit cannot fulfill a mocked 304; the real Worker test above covers conditional responses.
    return route.fulfill({ json: { revision, document: doc } });
  });
  await page.goto("/app");
  const card = page.locator(".lm-home-recent .lm-recent-card").filter({ has: page.locator(`a[href$="${id}"]`) });
  const libraryCard = page.locator(".lm-library-card").filter({ has: page.locator(`a[href$="${id}"]`) });
  const source = (target: Locator) => target.locator("img").getAttribute("src");
  const viewAll = async () => {
    await page.locator(".lm-home-recent-head a").click();
    await expect(card).toHaveCount(0);
    await expect(libraryCard).toHaveCount(1);
  };
  const home = () => page.locator('.lm-sidebar-nav a[href="/app"]').click();
  const sameBlob = (first: string, second: string) => page.evaluate(({ first, second }) => {
    const state = window as typeof window & { thumbnailBlobs: Map<string, Blob> };
    return state.thumbnailBlobs.get(first) === state.thumbnailBlobs.get(second);
  }, { first, second });
  const isRevoked = (url: string) => page.evaluate((target) => (window as typeof window & { revokedThumbnails: Set<string> }).revokedThumbnails.has(target), url);
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["First revision"]);
  const first = (await source(card))!;
  await viewAll();
  await expect.poll(() => isRevoked(first)).toBe(true);
  await expect.poll(async () => (await artwork(libraryCard)).labels).toEqual(["First revision"]);
  const libraryFirst = (await source(libraryCard))!;
  expect(snapshotReads).toBe(2);
  expect(await sameBlob(first, libraryFirst)).toBe(true);
  await home();
  await expect.poll(() => isRevoked(libraryFirst)).toBe(true);
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["First revision"]);
  expect(snapshotReads).toBe(3);
  expect(await sameBlob(first, (await source(card))!)).toBe(true);
  const appearance = (await openAccountSettings(page)).getByRole("combobox", { name: "Appearance" });
  await appearance.selectOption("light");
  await expect(card.locator("img")).not.toHaveCSS("background-color", "rgb(14, 16, 21)");
  expect(await sameBlob(first, (await source(card))!)).toBe(false);
  await appearance.selectOption("dark");
  await page.keyboard.press("Escape");
  await expect.poll(() => source(card).then((url) => sameBlob(first, url!))).toBe(true);

  revision = 2;
  doc = createDocument([createSheet("sheet", "Shared", createTopic("root", "Second revision"))]);
  await viewAll();
  await expect.poll(async () => (await artwork(libraryCard)).labels).toEqual(["Second revision"]);
  const librarySecond = (await source(libraryCard))!;
  expect(await sameBlob(first, librarySecond)).toBe(false);
  await home();
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Second revision"]);
  expect(await sameBlob(librarySecond, (await source(card))!)).toBe(true);

  allowed = false;
  let releaseViewAll!: () => void;
  waitForPermission = new Promise((resolve) => { releaseViewAll = resolve; });
  await viewAll();
  try {
    await expect(libraryCard).toContainText("Loading preview");
    await expect(libraryCard.locator("img")).toHaveCount(0);
  } finally { releaseViewAll(); }
  await expect(libraryCard).toContainText("Preview unavailable");
  await expect(libraryCard.locator("img")).toHaveCount(0);

  let releaseHome!: () => void;
  waitForPermission = new Promise((resolve) => { releaseHome = resolve; });
  await home();
  try {
    await expect(card).toContainText("Loading preview");
    await expect(card.locator("img")).toHaveCount(0);
  } finally { releaseHome(); }
  await expect(card).toContainText("Preview unavailable");
  await expect(card.locator("img")).toHaveCount(0);
});

test("View all renders the Recent card grid format while keeping card navigation and map actions", async ({ cloud, context }) => {
  const owner = "library-card-owner";
  const page = await cloud.openPage(context, owner);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = randomUUID();
  const doc = createDocument([createSheet("sheet", "Q4 Roadmap", createTopic("root", "Q4 Roadmap", {
    children: [createTopic("branch", "Card grid")],
  }))]);
  const api = `${cloud.origin}/api/mindmaps/${id}`;
  const headers = { "X-Loomind-Owner": owner, Origin: cloud.origin, "If-Match": '"0"' };
  expect((await page.request.put(api, { data: doc, headers })).status()).toBe(200);
  await page.goto(`${cloud.origin}/app/personal`);

  const library = page.getByRole("region", { name: "Mind map library" });
  await expect(library.locator(".lm-space-row.is-selected")).toContainText("Personal");
  await expect(library.getByRole("link", { name: "Trash" })).not.toHaveAttribute("aria-current", "page");
  const grid = page.locator(".lm-recent-grid.lm-library-grid");
  await expect(grid).toBeVisible();
  const card = grid.locator(".lm-recent-card.lm-library-card");
  await expect(card).toHaveCount(1);
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["Q4 Roadmap", "Card grid"]);

  // Clicking a card action button should open Share without navigating into the mind map.
  await card.hover();
  await card.getByRole("button", { name: "Share Q4 Roadmap" }).click();
  const shareDialog = page.getByRole("dialog", { name: "Share Mind Map" });
  await expect(shareDialog).toBeVisible();
  await expect(page).toHaveURL(/\/app\/personal$/);
  await shareDialog.getByRole("button", { name: "Close" }).click();

  // Clicking the thumbnail area navigates into the mind map editor via the stretched card link.
  const thumb = await card.locator(".lm-recent-thumb").boundingBox();
  expect(thumb).not.toBeNull();
  await page.mouse.click(thumb!.x + thumb!.width / 2, thumb!.y + thumb!.height / 2);
  await expect(page).toHaveURL(`${cloud.origin}/app/mindmaps/${id}`);
  const canvas = page.getByRole("application");
  await expect(canvas.getByRole("treeitem", { name: /^Q4 Roadmap,/ })).toBeVisible();
  await expect(canvas.getByRole("treeitem", { name: /^Card grid,/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
});

test("Recent renders external-URL node images via HTML overlays instead of broken SVG image tags", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.setViewportSize({ width: 1280, height: 800 });
  const id = randomUUID();
  const validImageUrl = "https://images.example.test/nvidia-ceo.svg";
  const brokenImageUrl = "https://images.example.test/broken.png";
  const doc = createDocument([createSheet("sheet", "NVIDIA", createTopic("root", "黄仁勋与英伟达", {
    image: { resourceId: "img-valid", width: 200, height: 120, pos: "top" },
    children: [
      createTopic("branch-broken", "失效配图", {
        image: { resourceId: "img-broken", width: 200, height: 120, pos: "top" },
      }),
    ],
  }))]);
  doc.assets["img-valid"] = {
    resourceId: "img-valid",
    mimeType: "image/png",
    width: 200,
    height: 120,
    sha256: "a".repeat(64),
    dataBase64: "",
    externalUrl: validImageUrl,
  };
  doc.assets["img-broken"] = {
    resourceId: "img-broken",
    mimeType: "image/png",
    width: 200,
    height: 120,
    sha256: "b".repeat(64),
    dataBase64: "",
    externalUrl: brokenImageUrl,
  };

  await page.route(validImageUrl, (route) => route.fulfill({
    status: 200,
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120" fill="#16a34a"/></svg>',
  }));
  await page.route(brokenImageUrl, (route) => route.fulfill({ status: 404, body: "Not Found" }));
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: {
      maps: [{ id, title: "黄仁勋与英伟达", workspaceId: null, access: "owner", updatedAt: "2026-01-01T00:00:00Z" }],
      workspaces: [],
      order: [],
      inboxInvites: [],
    },
  }));
  await page.route("**/api/mindmaps", (route) => route.fulfill({ json: [
    { id, title: "黄仁勋与英伟达", workspaceId: null, access: "owner", updatedAt: "2026-01-01T00:00:00Z" },
  ] }));
  await page.route(`**/api/mindmaps/${id}`, (route) => route.fulfill({ json: { revision: 1, document: doc } }));

  await page.goto("/app");
  const card = page.locator(".lm-home-recent .lm-recent-card").filter({ has: page.locator(`a[href$="${id}"]`) });
  await expect.poll(async () => (await artwork(card)).labels).toEqual(["黄仁勋与英伟达", "失效配图"]);
  // SVG blob must not contain external image hrefs that browsers render as broken image icons.
  expect((await artwork(card)).images).toEqual([]);

  // Valid external image loads and displays in the overlay stage.
  const validOverlay = card.locator(`img.lm-thumb-node-image[src="${validImageUrl}"]`);
  await expect(validOverlay).toBeVisible();
  await expect.poll(() => validOverlay.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);

  // Broken external image hides itself gracefully via onError instead of showing a broken-image icon.
  const brokenOverlay = card.locator(`img.lm-thumb-node-image[src="${brokenImageUrl}"]`);
  await expect(brokenOverlay).toBeHidden();
});

test("an empty workspace accepts input before thumbnail artwork finishes loading", async ({ page }) => {
  await useWorkspaceFixtures(page);
  const artworkGate = Promise.withResolvers<void>();
  let artworkRequests = 0;
  await page.route("**/assets/artwork-*", async (route) => {
    artworkRequests++;
    await artworkGate.promise;
    await route.continue();
  });

  const prompt = page.locator("#lm-home-prompt");
  const picker = page.getByRole("dialog");
  try {
    await page.goto("/app", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
    await prompt.fill("Plan the launch");
    await expect(prompt).toHaveValue("Plan the launch");
    expect(artworkRequests).toBe(0);
    await page.getByRole("button", { name: "Templates", exact: true }).click();
    await expect.poll(() => artworkRequests).toBe(1);
    await expect(picker.locator(".lm-thumb-image").first()).toBeVisible();
  } finally {
    artworkGate.resolve();
  }
  await expect(picker.locator(".lm-thumb-image")).toHaveCount(18);
  expect(artworkRequests).toBe(1);
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  await expect(prompt).toHaveValue("Plan the launch");
});
