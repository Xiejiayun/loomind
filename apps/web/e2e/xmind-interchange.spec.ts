import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, webkit, type Locator, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { createDocument, createSheet, createTopic, type MindmapDocument } from "@mindmap/core/model";
import { nativeSheet } from "../../../packages/core/test/fixtures/xmind-appearance.js";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";
import { confirmImport, openFileDialog } from "./fixtures.js";

const desktop = { ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } };
const workbookFixture = fileURLToPath(new URL("./fixtures/xmind-generator-image.xmind", import.meta.url));
test.use(desktop);

async function workbookFile(path: string) {
  return { name: basename(path), mimeType: "application/zip", buffer: await readFile(path) };
}

function readBranchSides(tree: Locator) {
  return tree.getByRole("treeitem").evaluateAll(nodes => {
    const root = nodes.find(node => node.getAttribute("aria-level") === "1")?.getBoundingClientRect();
    if (!root || !root.width || !root.height) return null;
    const branches = nodes.filter(node => node.getAttribute("aria-level") === "2").map(node => {
      const { x, y } = node.getBoundingClientRect(); return { id: node.getAttribute("data-topic-id"), x, y };
    }).sort((first, second) => first.y - second.y);
    return { left: branches.filter(node => node.x < root.x).map(node => node.id), right: branches.filter(node => node.x > root.x).map(node => node.id) };
  });
}

async function openSavedMap(page: Page, origin: string, subject: string, document: MindmapDocument) {
  const mapId = randomUUID();
  const api = `${origin}/api/mindmaps/${mapId}`;
  const headers = { "X-Loomind-Owner": subject, Origin: origin };
  const saved = await page.request.put(api, { data: document, headers: { ...headers, "If-Match": '"0"' } });
  expect(saved.status()).toBe(200);
  await page.goto(`${origin}/app/mindmaps/${mapId}`);
  return { api, headers };
}

test("opens the topics and embedded picture from a workbook produced by Xmind's generator", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "xmind-importer");
  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
  const dialog = await openFileDialog(page, "Import");
  const choosing = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Choose file" }).click();
  await (await choosing).setFiles(await workbookFile(workbookFixture));
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();
  const canvas = page.getByRole("application");
  for (const title of ["Partner workbook", "Imported from Xmind"]) await expect(canvas.getByText(title, { exact: true }).first()).toBeVisible();
  await expect(canvas.locator("[data-topic-id] img").first()).toHaveJSProperty("naturalWidth", 32);
});

test.describe("XMind workspace import", () => {
  test.use({ locale: "zh-CN" });
  test("imports a workbook into a new blank map and persists it to cloud", async ({ context, cloud }) => {
    const page = await cloud.openPage(context, "workbook-owner");
    await page.goto(cloud.origin + "/app");
    await page.getByRole("button", { name: "新建空白导图", exact: true }).click();
    const canvas = page.getByRole("application");
    await expect(canvas.getByRole("treeitem")).toContainText("未命名导图");
    await page.getByRole("button", { name: "导入", exact: true }).click();
    const importing = page.getByRole("dialog", { name: "导入导图" });
    const saved = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()) && JSON.stringify((parseRequestJson(response.request()) as { sheets?: unknown[] } | null)?.sheets ?? []).includes("Partner workbook"));
    await importing.locator("input[type=file]").setInputFiles(await workbookFile(workbookFixture));
    await confirmImport(importing, "zh");
    await expect(importing).toBeHidden();
    expect((await saved).status()).toBe(200);
    await page.reload();
    await expect(page.getByRole("button", { name: "已同步", exact: true })).toBeVisible();
    await expect(canvas.getByText("Imported from Xmind", { exact: true }).first()).toBeVisible();
  });
});

test("renders native sheet styles and clockwise branches after import, save and reload", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "designer");
  const { api } = await openSavedMap(page, cloud.origin, "designer", createDocument());
  const synced = page.getByRole("button", { name: "Synced", exact: true });
  await expect(synced).toBeVisible();
  const dialog = await openFileDialog(page, "Import");
  const sheets = [nativeSheet("typeset", false), nativeSheet("handwriting", true)];
  const saved = page.waitForResponse((response) => response.url() === api && response.request().method() === "PUT" && (parseRequestJson(response.request()) as { sheets?: Array<{ id?: string }> } | null)?.sheets?.[0]?.id === "typeset");
  await dialog.locator("input[type=file]").setInputFiles({ name: "styles.xmind", mimeType: "application/zip",
    buffer: Buffer.from(zipSync({ "content.json": strToU8(JSON.stringify(sheets)) })) });
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();
  expect((await saved).status()).toBe(200);
  await page.reload();
  // Binding the live checkpoint replaces the editor initially shown from the local cache.
  await expect(synced).toBeVisible();
  const canvas = page.getByRole("application");
  for (const [index, sheet] of sheets.entries()) {
    if (index) await page.getByText(sheet.title, { exact: true }).click();
    await expect(canvas).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(canvas).toHaveCSS("background-image", "none");
    const tree = canvas.getByRole("tree", { name: sheet.title, exact: true });
    const title = tree.getByRole("treeitem", { level: 1 }).getByText(sheet.rootTopic.title, { exact: true });
    await expect(title).toBeVisible();
    await expect(title).toHaveCSS("font-family", index ? /NeverMind Hand.*cursive/ : /Arvo.*serif/);
    await expect.poll(() => title.evaluate((element) => {
      const text = element.getBoundingClientRect();
      const card = element.closest('[role="treeitem"]')?.getBoundingClientRect();
      return !!card && card.width > 0 && card.height > 0 && text.width > 0 && text.height > 0 &&
        text.left >= card.left && text.right <= card.right + 1;
    }), { message: `${sheet.title}: the title must fit inside the root topic` }).toBe(true);
    const main = tree.locator(`[role="treeitem"][data-topic-id="${sheet.id}-0"] [data-topic-card]`);
    await expect(main).toHaveCSS("background-color", index ? "rgb(249, 66, 58)" : "rgba(0, 0, 0, 0)");
    await expect(main).toHaveCSS("background-image", index ? /repeating-linear-gradient/ : "none");
    const edges = canvas.locator(index ? 'svg path[fill="rgb(249, 66, 58)"]' : 'svg path[stroke="rgb(249, 66, 58)"][d*=" L "]');
    await expect(edges.first()).toBeVisible();
    const labels = sheet.rootTopic.children.attached.map((topic) => topic.id);
    const split = index ? 4 : 3;
    await expect.poll(() => readBranchSides(tree)).toEqual({ right: labels.slice(0, split), left: labels.slice(split).reverse() });
  }
});

test("AI chat applies an agreed left/right arrangement to an imported XMind workbook", async ({ context, cloud }) => {
  test.setTimeout(60_000);
  const page = await cloud.openPage(context, "branch-editor");
  const { api, headers } = await openSavedMap(page, cloud.origin, "branch-editor", createDocument());
  const synced = page.getByRole("button", { name: "Synced", exact: true });
  await expect(synced).toBeVisible();
  const dialog = await openFileDialog(page, "Import");
  const branches = Array.from({ length: 10 }, (_, index) => ({ id: `b${index + 1}`, title: `Main Topic ${index + 1}`,
    children: { attached: [{ id: `leaf${index + 1}`, title: `Original child ${index + 1}` }] } }));
  const workbook = [{ id: "imported", title: "Workbook", rootTopic: { id: "central", title: "Central Topic",
    structureClass: "org.xmind.ui.map.unbalanced", extensions: [{ provider: "org.xmind.ui.map.unbalanced", content: [{ name: "right-number", content: "8" }] }],
    children: { attached: branches } } }];
  const imported = page.waitForResponse(response => response.url() === api && response.request().method() === "PUT" && (parseRequestJson(response.request()) as { sheets?: Array<{ id?: string }> } | null)?.sheets?.[0]?.id === "imported");
  await dialog.locator("input[type=file]").setInputFiles({ name: "branches.xmind", mimeType: "application/zip",
    buffer: Buffer.from(zipSync({ "content.json": strToU8(JSON.stringify(workbook)) })) });
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();
  expect((await imported).status()).toBe(200);
  const tree = page.getByRole("application").getByRole("tree", { name: "Workbook", exact: true });
  const original = { left: ["b10", "b9"], right: branches.slice(0, 8).map(branch => branch.id) };
  await expect.poll(() => readBranchSides(tree)).toEqual(original);
  async function readStoredDocument() {
    const response = await page.request.get(api, { headers });
    expect(response.status()).toBe(200);
    return (await response.json()).document as MindmapDocument;
  }
  const initial = await readStoredDocument();

  const requested = { left: ["b1", "b3", "b6", "b8", "b9"], right: ["b2", "b4", "b5", "b7", "b10"] };
  const proposal = "建议左侧放 Main Topic 1、3、6、8、9，右侧放 2、4、5、7、10。";
  await page.route("**/api/ai/stream", route => {
    const apply = route.request().postDataJSON().prompt === "你帮我调整一下";
    const ops = [{ kind: "arrangeRootBranches", targetTopicId: "central", ...requested }];
    return route.fulfill({ contentType: "text/event-stream", body:
      (apply ? `event: commands\ndata: ${JSON.stringify({ ops })}\n\n` : "") +
      `event: done\ndata: ${JSON.stringify({ summary: apply ? "已调整左右分支" : proposal, appliedCount: apply ? 1 : 0 })}\n\n` });
  });
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  if (!await chat.isVisible()) await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
  await chat.getByRole("textbox").fill("左右两边不均衡，按一级分支名字怎么排？");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText(proposal, { exact: true })).toBeVisible();
  const request = page.waitForRequest("**/api/ai/stream");
  await chat.getByRole("textbox").fill("你帮我调整一下");
  await chat.getByRole("button", { name: "Send" }).click();
  const body = (await request).postDataJSON();
  expect(body).toMatchObject({ intent: "chat", context: { direction: "bilateral", branchOrder: "clockwise" } });
  expect(body.context.outline.children[9]).toMatchObject({ id: "b10", side: "left", subtreeSize: 2 });
  expect(body.history).toContainEqual(expect.objectContaining({ role: "assistant", content: proposal }));
  await expect(chat.getByText("Pending proposals (1)", { exact: true })).toBeVisible();
  expect(await readBranchSides(tree)).toEqual(original);
  expect(await readStoredDocument()).toEqual(initial);
  const saved = page.waitForResponse(response => response.url() === api && response.request().method() === "PUT" &&
    (parseRequestJson(response.request()) as MindmapDocument | null)?.sheets?.[0]?.rootTopic?.children?.[0]?.id === "b2");
  await chat.getByRole("button", { name: "Accept proposal", exact: true }).click();
  await expect.poll(() => readBranchSides(tree)).toEqual(requested);
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(synced).toBeVisible();
  await expect.poll(() => readBranchSides(tree)).toEqual(requested);
  await expect(tree.getByRole("treeitem", { level: 3 })).toHaveCount(10);
  const stored = (await readStoredDocument()).sheets[0].rootTopic.children;
  expect(stored.map((branch) => branch.id)).toEqual([...requested.right, ...[...requested.left].reverse()]);
  for (const branch of stored) {
    const before = initial.sheets[0].rootTopic.children.find((node) => node.id === branch.id);
    expect(branch.children).toEqual(before?.children);
  }
});

test("transfers both sheets, editable rich titles, equation source and identical image bytes to another browser", async ({ browserName, context, cloud }, testInfo) => {
  test.setTimeout(60_000);
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="blue"/></svg>');
  const root = createTopic("rich", "Field report", {
    image: { resourceId: "photo", width: 20, height: 20, pos: "top" }, equation: { latex: "x^2" },
  });
  root.title.content[0].content![0].marks = [{ type: "bold" }];
  const original = createDocument([createSheet("one", "Notes"), createSheet("two", "Report", root)]);
  original.activeSheetId = "two";
  original.assets.photo = { resourceId: "photo", mimeType: "image/svg+xml", width: 20, height: 20,
    sha256: createHash("sha256").update(bytes).digest("hex"), dataBase64: bytes.toString("base64") };
  const writer = await cloud.openPage(context, "author");
  await openSavedMap(writer, cloud.origin, "author", original);
  await expect(writer.getByRole("application").getByText("Field report", { exact: true }).first()).toBeVisible();
  const files = await openFileDialog(writer, "Export");
  const downloading = writer.waitForEvent("download");
  await files.getByRole("button", { name: /XMind Workbook/ }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.xmind$/);
  const path = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(path);

  const other = await (browserName === "chromium" ? webkit : chromium).launch();
  try {
    const reader = await cloud.openPage(await other.newContext(desktop), "reviewer");
    const { api, headers } = await openSavedMap(reader, cloud.origin, "reviewer", createDocument());
    await expect(reader.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
    const importing = await openFileDialog(reader, "Import");
    const persisted = reader.waitForResponse((response) => response.url() === api && response.request().method() === "PUT" && Boolean((parseRequestJson(response.request()) as { assets?: { photo?: unknown } } | null)?.assets?.photo));
    await importing.locator("input[type=file]").setInputFiles(await workbookFile(path));
    await confirmImport(importing);
    await expect(importing).toBeHidden();
    expect((await persisted).status()).toBe(200);
    const topic = reader.getByRole("application").locator('[data-topic-id="rich"]').filter({ hasText: "Field report" }).last();
    await expect(topic.locator("strong")).toHaveText("Field report");
    await expect(topic.locator(".katex")).toBeVisible();
    await expect(topic.locator("img")).toHaveJSProperty("naturalWidth", 20);
    const saved = await reader.request.get(api, { headers });
    expect(saved.status()).toBe(200);
    const restored = (await saved.json()).document;
    expect(restored.sheets).toEqual(original.sheets);
    expect(restored.activeSheetId).toBe("two");
    expect(restored.assets).toEqual(original.assets);
  } finally { await other.close(); }
});
