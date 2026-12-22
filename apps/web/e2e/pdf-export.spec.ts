import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { createDocument, createTopic, type MindmapDocument } from "@mindmap/core/model";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

const standardFontDataUrl = fileURLToPath(new URL("./standard_fonts/", import.meta.resolve("pdfjs-dist/package.json"))).replaceAll("\\", "/");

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

async function readExport(dialog: Locator, testInfo: TestInfo, filename: string) {
  const downloading = dialog.page().waitForEvent("download");
  await dialog.getByRole("button", { name: /Vector PDF/ }).click();
  const path = testInfo.outputPath(filename);
  await (await downloading).saveAs(path);
  await testInfo.attach(filename, { path, contentType: "application/pdf" });
  const bytes = await readFile(path);
  const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, standardFontDataUrl });
  try {
    const pdf = await loading.promise;
    expect(pdf.numPages).toBe(1);
    const content = await (await pdf.getPage(1)).getTextContent();
    return { bytes, items: content.items.filter((item) => "str" in item) };
  } finally { await loading.destroy(); }
}

async function expectChineseExport(dialog: Locator, testInfo: TestInfo, filename: string) {
  const { bytes, items } = await readExport(dialog, testInfo, filename);
  const text = items.map(item => item.str).join("");
  for (const phrase of ["中文导图 PDF 2026", "中文常规：需求与验收。", "副标题（测试）", "繁體中文：計畫與預算", "中文批注", "中文概要", "中文关系", "English branch 123"]) {
    expect(text).toContain(phrase);
  }
  const chineseFonts = new Set(items.filter(item => /中文/.test(item.str)).map(item => item.fontName));
  expect(chineseFonts.size).toBe(2);
  expect(bytes.toString("latin1")).toContain("/FontFile2");
}

test("embeds regular and bold Chinese text in a searchable vector PDF", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const fontRequests: string[] = [];
  page.on("request", (request) => { if (/NotoSansSC-.*\.ttf/.test(request.url())) fontRequests.push(request.url()); });
  const dialog = await openDocument(page, chineseDocument());
  expect(fontRequests).toEqual([]);
  await expectChineseExport(dialog, testInfo, "chinese.pdf");
  expect(fontRequests).toHaveLength(2);
  await expectChineseExport(dialog, testInfo, "chinese-cached.pdf");
  expect(fontRequests).toHaveLength(2);
});

test("reports a font download failure and allows PDF export to be retried", async ({ page }, testInfo) => {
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
  await expectChineseExport(dialog, testInfo, "chinese-retry.pdf");
  expect(downloads).toBe(1);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("exports an ASCII-only map without downloading Chinese fonts", async ({ page }, testInfo) => {
  const doc = createDocument();
  doc.sheets[0].rootTopic = createTopic("root", "English only", { children: [createTopic("child", "Branch 123")] });
  const fonts: string[] = [];
  page.on("request", (request) => { if (/NotoSansSC-.*\.ttf/.test(request.url())) fonts.push(request.url()); });
  const dialog = await openDocument(page, doc);
  const { bytes, items } = await readExport(dialog, testInfo, "english.pdf");
  expect(fonts).toEqual([]);
  expect(bytes.toString("latin1")).not.toContain("/FontFile2");
  const text = items.map(item => item.str).join(" ");
  expect(text).toContain("English only");
  expect(text).toContain("Branch 123");
});
