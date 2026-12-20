import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { createDocument, createTopic, type MindmapDocument } from "@mindmap/core/model";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

function chineseDocument() {
  const doc = createDocument();
  const sheet = doc.sheets[0];
  sheet.rootTopic = createTopic("root", "中文导图 PDF 2026", {
    style: { fontWeight: 700 },
    children: [
      createTopic("medium", "中文常规：需求与验收。", { style: { fontWeight: 500 }, subtitle: "副标题（测试）" }),
      createTopic("semibold", "繁體中文：計畫與預算", { style: { fontWeight: 600 } }),
      createTopic("latin", "English branch 123"),
    ],
    callout: { id: "callout", title: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "中文批注" }] }] } },
  });
  sheet.boundaries = [{ id: "boundary", target: { kind: "subtree", topicId: "medium" }, shape: "rounded", title: "中文概要" }];
  sheet.relationships = [{ id: "relation", fromId: "medium", toId: "semibold", title: "中文关系" }];
  return doc;
}

async function openDocument(page: Page, doc: MindmapDocument) {
  await openBlankEditor(page);
  const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles({ name: "pdf-test.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("application").getByText(doc.sheets[0].rootTopic.title.content![0].content![0].text!, { exact: true })).toBeVisible();
  return openFileDialog(page, "Export");
}

test("embeds regular and bold Chinese text in a searchable vector PDF", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const fontRequests: string[] = [];
  page.on("request", (request) => { if (/NotoSansSC-.*\.ttf/.test(request.url())) fontRequests.push(request.url()); });
  const dialog = await openDocument(page, chineseDocument());
  expect(fontRequests).toEqual([]);
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Vector PDF/ }).click();
  const download = await downloading;
  const path = testInfo.outputPath("chinese.pdf");
  await download.saveAs(path);
  const bytes = await readFile(path);
  await testInfo.attach("Chinese vector PDF", { path, contentType: "application/pdf" });
  const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  const pdf = await loading.promise;
  try {
    expect(pdf.numPages).toBe(1);
    const content = await (await pdf.getPage(1)).getTextContent();
    const text = content.items.map((item) => "str" in item ? item.str : "").join("");
    for (const phrase of ["中文导图 PDF 2026", "中文常规：需求与验收。", "副标题（测试）", "繁體中文：計畫與預算", "中文批注", "中文概要", "中文关系", "English branch 123"]) {
      expect(text).toContain(phrase);
    }
    const chineseFonts = new Set(content.items.filter((item) => "str" in item && /中文/.test(item.str)).map((item) => "fontName" in item ? item.fontName : ""));
    expect(chineseFonts.size).toBe(2);
    expect(bytes.toString("latin1")).toContain("/FontFile2");
  } finally { await loading.destroy(); }
  expect(fontRequests).toHaveLength(2);
  const again = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Vector PDF/ }).click();
  await again;
  expect(fontRequests).toHaveLength(2);
});

test("reports a font download failure and allows PDF export to be retried", async ({ page }) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const dialog = await openDocument(page, chineseDocument());
  await page.route("**/*NotoSansSC-*.ttf*", (route) => route.fulfill({ status: 503, body: "Font unavailable" }));
  let downloads = 0;
  page.on("download", () => downloads++);
  await dialog.getByRole("button", { name: /Vector PDF/ }).click();
  await expect(dialog.getByRole("alert")).toContainText("PDF export failed");
  expect(downloads).toBe(0);
  await page.unroute("**/*NotoSansSC-*.ttf*");
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Vector PDF/ }).click();
  await downloading;
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("exports an ASCII-only map without downloading Chinese fonts", async ({ page }) => {
  const doc = createDocument();
  doc.sheets[0].rootTopic = createTopic("root", "English only", { children: [createTopic("child", "Branch 123")] });
  const fonts: string[] = [];
  page.on("request", (request) => { if (/NotoSansSC-.*\.ttf/.test(request.url())) fonts.push(request.url()); });
  const dialog = await openDocument(page, doc);
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /Vector PDF/ }).click();
  const bytes = await readFile((await (await downloading).path())!);
  expect(fonts).toEqual([]);
  expect(bytes.toString("latin1")).not.toContain("/FontFile2");
  const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  const pdf = await loading.promise;
  try {
    const content = await (await pdf.getPage(1)).getTextContent();
    expect(content.items.map((item) => "str" in item ? item.str : "").join(" ")).toContain("English only");
  } finally { await loading.destroy(); }
});
