import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createDocument, createSheet, createTopic, type MindmapDocument } from "@mindmap/core/model";
import { expect, test, type Page } from "@playwright/test";
import { confirmImport, openBlankEditor, openFileDialog, useWorkspaceFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

const photo = {
  name: "photo.svg",
  mimeType: "image/svg+xml",
  buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="blue"/></svg>'),
};

function imageDocument() {
  return createDocument([createSheet("sheet", "Image notes", createTopic("root", "Image notes", {
    children: [createTopic("evidence", "Evidence", { children: [createTopic("detail", "Detail")] })],
  }))]);
}

function topic(page: Page, id: string) {
  return page.getByRole("application").locator(`[data-topic-id="${id}"]`);
}

async function openDocument(page: Page) {
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "images.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(imageDocument())),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  await expect(topic(page, "evidence")).toBeVisible();
}

async function upload(page: Page, id: string) {
  await topic(page, id).click();
  await page.locator('input[type="file"][accept*="image/png"]').setInputFiles(photo);
  await expect(topic(page, id).locator("img")).toHaveJSProperty("naturalWidth", 80);
}

test("the image menu removes an uploaded root image and supports undo and redo", async ({ page }) => {
  await openDocument(page);
  await upload(page, "evidence");
  await upload(page, "root");
  const root = topic(page, "root");
  const image = root.locator("img");
  const source = await image.getAttribute("src");
  await page.getByRole("toolbar", { name: "Canvas quick actions" }).getByRole("button", { name: "Insert", exact: true }).click();
  await page.getByRole("button", { name: "Delete Image", exact: true }).click();
  await expect(image).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete Image", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(root).toContainText("Image notes");
  await expect(topic(page, "evidence").locator("img")).toBeVisible();
  await expect(topic(page, "detail")).toBeVisible();

  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  await expect(image).toHaveAttribute("src", source!);
  await expect(image).toHaveJSProperty("naturalWidth", 80);
  await page.getByRole("button", { name: "Redo (Ctrl+Shift+Z)", exact: true }).click();
  await expect(image).toHaveCount(0);
  await expect(topic(page, "evidence").locator("img")).toBeVisible();
});

test("the topic context menu deletes only its image and exports the change without unused assets", async ({ page }) => {
  await openDocument(page);
  await upload(page, "evidence");
  await topic(page, "root").click();
  await topic(page, "evidence").click({ button: "right" });
  const menu = page.getByRole("menu");
  const deleteImage = menu.getByRole("menuitem", { name: "Delete Image", exact: true });
  await deleteImage.click();
  await expect(topic(page, "evidence").locator("img")).toHaveCount(0);
  await expect(topic(page, "evidence")).toContainText("Evidence");
  await expect(topic(page, "detail")).toBeVisible();
  await topic(page, "evidence").click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(deleteImage).toHaveCount(0);
  await topic(page, "root").click();

  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Loomind full backup/ }).click();
  const document = JSON.parse(await readFile((await (await downloading).path())!, "utf8")) as MindmapDocument;
  expect(document.sheets[0].rootTopic).toEqual(imageDocument().sheets[0].rootTopic);
  expect(document.assets).toEqual({});
});

test("read-only maps keep their images and expose no image deletion controls", async ({ page }) => {
  const id = "b20d682c-988a-48e2-8278-01796ed4faab";
  const document = imageDocument();
  document.sheets[0].rootTopic.image = { resourceId: "photo", width: 80, height: 60, pos: "top" };
  document.assets.photo = {
    resourceId: "photo", mimeType: "image/svg+xml", width: 80, height: 60,
    sha256: createHash("sha256").update(photo.buffer).digest("hex"), dataBase64: photo.buffer.toString("base64"),
  };
  await useWorkspaceFixtures(page, {
    maps: [{ id, title: "Image notes", access: "viewer", workspaceId: null, updatedAt: "2026-01-01T00:00:00Z" }],
  });
  await page.route(`**/api/mindmaps/${id}`, (route) => route.fulfill({ json: { revision: 1, document } }));
  await page.goto(`/app/mindmaps/${id}`);
  const root = topic(page, "root");
  await expect(root.locator("img")).toBeVisible();
  await root.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Copy (Ctrl+C)", exact: true })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Delete Image", exact: true })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Canvas quick actions" })).toHaveCount(0);
  await root.click();
  await page.keyboard.press("Delete");
  await expect(root.locator("img")).toHaveJSProperty("naturalWidth", 80);
});
