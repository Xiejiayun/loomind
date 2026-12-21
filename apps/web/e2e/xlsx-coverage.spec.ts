import { expect } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { richTextToPlainText, type MindmapDocument } from "@mindmap/core/model";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";
import { openFileDialog } from "./fixtures.js";

test.use({ ...cloudBrowser, viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

function workbook() {
  const rows = Array.from({ length: 152 }, (_, index) => {
    const cells = Array.from("ABCDEFGHIJ", (column) =>
      `<c r="${column}${index + 1}" t="inlineStr"><is><t>${column}-${index}</t></is></c>`);
    return `<row r="${index + 1}">${cells.join("")}</row>`;
  });
  const buffer = Buffer.from(zipSync({
    "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="Plan" r:id="one"/><sheet name="Notes" r:id="two"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="one" Target="worksheets/sheet1.xml"/><Relationship Id="two" Target="worksheets/sheet2.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`),
    "xl/worksheets/sheet2.xml": strToU8('<worksheet><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>Single note</t></is></c></row></sheetData></worksheet>'),
  }));
  return { name: "limits.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer };
}

test("home warns before a partial workbook import and persists only the confirmed structure", async ({ context, cloud }) => {
  test.setTimeout(60_000);
  const page = await cloud.openPage(context, "xlsx-owner");
  const writes: MindmapDocument[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(request.url())) {
      writes.push(parseRequestJson(request) as MindmapDocument);
    }
  });
  await page.goto(cloud.origin + "/app");
  const input = page.locator('input[type=file][accept*=".xmind"]');
  const dialog = page.getByRole("dialog", { name: "limits.xlsx" });
  await input.setInputFiles(workbook());
  await expect(dialog).toContainText("rows 1–150");
  await expect(dialog).toContainText("J2");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(cloud.origin + "/app");
  expect(writes).toHaveLength(0);
  await input.setInputFiles(workbook());
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await dialog.getByRole("button", { name: "Import file", exact: true }).click();
  const upload = await saved;
  expect(upload.status()).toBe(200);
  expect(writes[0].sheets).toHaveLength(2);
  const [plan, notes] = writes[0].sheets;
  expect(plan.rootTopic.children).toHaveLength(150);
  expect(richTextToPlainText(plan.rootTopic.children[149].title)).toBe("A-150");
  expect(plan.rootTopic.children[0].properties?.at(-1)?.value).toBe("I-1");
  expect(richTextToPlainText(notes.rootTopic.children[0].title)).toBe("Single note");
  const mapId = new URL(upload.url()).pathname.split("/").at(-1);
  const expectImportedMap = async () => {
    await expect(page).toHaveURL(`${cloud.origin}/app/mindmaps/${mapId}`);
    await expect(page.getByRole("application", { name: "Plan mind map, 151 topics" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  };
  await expectImportedMap();
  await page.reload();
  await expectImportedMap();
  await page.getByRole("button", { name: "Outline", exact: true }).click();
  await page.getByPlaceholder("Filter topics or notes…").fill("A-150");
  await expect(page.locator("[data-outline-virtualized]").getByText("A-150", { exact: true })).toBeVisible();
  const response = await page.request.get(upload.url(), { headers: { "X-Loomind-Owner": "xlsx-owner" } });
  expect(response.status()).toBe(200);
  expect((await response.json()).document.sheets).toEqual(writes[0].sheets);
});

test("editor cannot confirm an empty sheet or a last-row header and can return to automatic mode", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "xlsx-preview");
  await page.goto(cloud.origin + "/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
  const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles(workbook());
  await dialog.getByLabel("Plan", { exact: true }).uncheck();
  const header = dialog.getByLabel("Header row");
  const submit = dialog.getByRole("button", { name: "Confirm & Import" });
  await expect(header).toHaveValue("");
  for (const row of ["1", "2", "3"]) {
    await header.fill(row);
    await expect(dialog).toContainText(`header row ${row}`);
    await expect(submit).toBeDisabled();
  }
  await header.fill("");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole("application").getByText("Single note", { exact: true }).first()).toBeVisible();
});
