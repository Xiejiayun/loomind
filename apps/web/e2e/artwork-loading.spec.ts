import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createDocument, createRichText, createSheet, createTopic, DEFAULT_THEME_CONFIG } from "@mindmap/core/model";
import { confirmImport, openFileDialog, useLocalFixtures } from "./fixtures.js";

const artworkAsset = "**/assets/artwork-*";
const illustratedSheet = createSheet("art", "Illustrations", createTopic("root", "Robot", {
  illustrationId: "fluent-panda", children: [createTopic("child", "Artificial intelligence")],
}), { theme: { skeletonId: "illustrated-journal" } });

test("a text map can be edited and saved without requesting the illustration library", async ({ page }) => {
  await useLocalFixtures(page);
  const requests: string[] = [];
  await page.route(artworkAsset, route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
  const canvas = page.getByRole("application");
  const root = canvas.getByRole("treeitem", { name: /^Central Topic/ });
  await expect(root).toBeVisible();
  await root.press("F2");
  const editor = canvas.locator(".ProseMirror[contenteditable=true]");
  await expect(editor).toBeFocused();
  await editor.fill("No artwork needed");
  await expect(editor).toHaveText("No artwork needed");
  await editor.press("Enter");
  await expect(canvas.getByRole("treeitem", { name: /^No artwork needed/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("loomind:sandbox-draft:v1"))).toContain("No artwork needed");
  expect(requests).toEqual([]);
});

test("an illustrated sheet retries a failed load in place and exports both explicit and automatic vectors", async ({ page }, testInfo) => {
  await useLocalFixtures(page);
  const doc = createDocument([illustratedSheet]);
  await page.addInitScript(draft => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(draft)), doc);
  let requests = 0;
  await page.route(artworkAsset, route => ++requests === 1
    ? route.fulfill({ status: 503, body: "Artwork unavailable fixture" })
    : route.continue());
  let navigations = 0;
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations++; });
  await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
  const error = page.getByRole("alert").filter({ hasText: "Artwork" });
  await expect(error).toBeVisible();
  const canvas = page.getByRole("application");
  await expect(canvas.getByRole("treeitem", { name: /^Robot/ })).toBeVisible();
  await expect(canvas.locator("[data-theme-illustration]")).toHaveCount(0);
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  const pitch = page.getByRole("dialog", { name: "Pitch Mode" });
  await expect(pitch.getByRole("button", { name: "Retry" })).toBeVisible();
  await pitch.getByRole("button", { name: "Close" }).click();
  await expect(pitch).toHaveCount(0);
  const exporting = await openFileDialog(page, "Export");
  for (const label of [/Vector SVG/, /Vector PDF/, /PNG 1×/, /PNG 2×/, /PNG 3×/, /Pitch Slides/]) {
    await expect(exporting.getByRole("button", { name: label })).toBeDisabled();
  }
  const backup = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Loomind full backup/ }).click();
  const saved = testInfo.outputPath("illustrated.loomind.json");
  await (await backup).saveAs(saved);
  expect(JSON.parse(await readFile(saved, "utf8")).sheets[0]).toMatchObject({ ...illustratedSheet });
  await exporting.getByRole("button", { name: "Retry" }).click();
  await expect(exporting.getByRole("button", { name: /Vector SVG/ })).toBeEnabled();
  for (const id of ["fluent-panda", "fluent-robot"]) {
    await expect(page.locator(`[data-theme-illustration="${id}"]`)).toBeVisible();
  }
  const download = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Vector SVG/ }).click();
  const output = testInfo.outputPath("illustrated.svg");
  await (await download).saveAs(output);
  const svg = await readFile(output, "utf8");
  expect(svg.match(/<use href="#theme-art-/g)).toHaveLength(2);
  expect(svg).toContain("Fluent Emoji Flat");
  expect(requests).toBe(2);
  expect(navigations).toBe(1);
});

test("slow artwork does not interrupt a text edit or overwrite saved illustration choices", async ({ page }) => {
  await useLocalFixtures(page);
  const doc = createDocument([illustratedSheet]);
  await page.addInitScript(draft => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(draft)), doc);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route(artworkAsset, async route => { await delayed; await route.continue(); });
  const canvas = page.getByRole("application");
  const editor = canvas.locator(".ProseMirror[contenteditable=true]");
  try {
    await page.goto("/sandbox", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("status").filter({ hasText: "Artwork" })).toBeVisible();
    await canvas.getByRole("treeitem", { name: /^Robot/ }).press("F2");
    await expect(editor).toBeFocused();
    await editor.fill("Pending title");
    await expect(editor).toHaveText("Pending title");
  } finally { release(); }
  await expect(canvas.locator('[data-theme-illustration="fluent-robot"]')).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("Pending title");
  await editor.press("Enter");
  await expect(canvas.getByRole("treeitem", { name: /^Pending title/ })).toBeVisible();
  await expect(canvas.locator('[data-theme-illustration="fluent-panda"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null")?.sheets[0])).toMatchObject({
    theme: illustratedSheet.theme, rootTopic: { title: createRichText("Pending title"), illustrationId: "fluent-panda" },
  });
});

test("the template gallery shares one artwork request and recovers failed thumbnails on reopening", async ({ page }) => {
  await useLocalFixtures(page);
  let requests = 0;
  await page.route(artworkAsset, route => ++requests === 1 ? route.abort() : route.continue());
  await page.goto("/sandbox");
  const templates = page.getByRole("button", { name: "Templates", exact: true });
  const picker = page.getByRole("dialog");
  await templates.click();
  const journal = picker.getByRole("button", { name: /A Night of Stargazing/ });
  await expect(journal.locator(".lm-thumb-status")).toHaveText("Preview unavailable");
  await expect(picker.locator(".lm-thumb-image").first()).toBeVisible();
  expect(requests).toBe(1);
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  await templates.click();
  await expect(picker.locator(".lm-thumb-image")).toHaveCount(18);
  await journal.click();
  await expect(page.locator('[data-theme-illustration="saturn"]')).toBeVisible();
  expect(requests).toBe(2);
});

test("a read-only sheet with illustrations disabled only loads the library on switching to an illustrated sheet", async ({ page }) => {
  await useLocalFixtures(page);
  const hidden = createSheet("plain", "Plain", createTopic("plain-root", "Plain text"), { theme: { showIllustrations: false } });
  const doc = createDocument([hidden, illustratedSheet], { ...DEFAULT_THEME_CONFIG, skeletonId: "illustrated-journal" });
  const id = "b".repeat(32);
  await page.route(`**/api/public-maps/${id}`, route => route.fulfill({ json: { document: doc, revision: 1 } }));
  let requests = 0;
  await page.route(artworkAsset, route => { requests++; return route.continue(); });
  await page.goto(`/view/${id}#artwork-fixture`);
  const canvas = page.getByRole("application");
  await expect(canvas.getByRole("treeitem", { name: /^Plain text/ })).toBeVisible();
  expect(requests).toBe(0);
  await page.locator("footer").getByText("Illustrations", { exact: true }).click();
  await expect(canvas.locator('[data-theme-illustration="fluent-panda"]')).toBeVisible();
  await expect(canvas.locator('[data-theme-illustration="fluent-robot"]')).toBeVisible();
  await expect(canvas.getByRole("button", { name: /Change illustration/ })).toHaveCount(0);
  expect(requests).toBe(1);
});

test("offline artwork preview can be canceled or retried without committing an unseen theme", async ({ page, context }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("button", { name: "Theme studio", exact: true }).click();
  const studio = page.getByRole("dialog", { name: "Theme studio" });
  const preview = studio.locator(".lm-studio-viewport img");
  await expect(preview).toBeVisible();
  const journal = studio.getByRole("button", { name: /Soft Illustration/ });
  const apply = studio.getByRole("button", { name: "Apply theme" });
  await context.setOffline(true);
  try {
    await journal.click();
    const error = studio.getByRole("alert").filter({ hasText: "Artwork" });
    await expect(error).toBeVisible();
    await expect(apply).toBeDisabled();
    await studio.getByRole("tab", { name: "Artwork" }).click();
    await expect(studio.getByRole("tabpanel", { name: "Artwork" }).getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(studio.getByRole("alert")).toHaveCount(1);
    await expect(apply).toBeDisabled();
    await studio.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("application")).toBeVisible();
    await expect(page.locator("[data-theme-illustration]")).toHaveCount(0);
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("button", { name: "Theme studio", exact: true }).click();
    await journal.click();
    await expect(error).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
  await studio.getByRole("button", { name: "Retry" }).click();
  await expect(preview).toBeVisible();
  await apply.click();
  await expect(page.locator('[data-theme-illustration="sketchbook"]')).toBeVisible();
});

test("an imported backup waits for verified artwork and rejects an invalid response without losing the map", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const importing = await openFileDialog(page, "Import");
  const document = createDocument([illustratedSheet]);
  await importing.locator("input[type=file]").setInputFiles({
    name: "artwork.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(document)),
  });
  await page.route(artworkAsset, route => route.fulfill({ json: { catalog: {}, blocks: [] } }), { times: 1 });
  await confirmImport(importing);
  await expect(importing).toHaveCount(0);
  const error = page.getByRole("alert").filter({ hasText: "Artwork" });
  await expect(error).toBeVisible();
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(page.locator('[data-theme-illustration="fluent-panda"]')).toBeVisible();
  await expect(page.locator('[data-theme-illustration="fluent-robot"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null")?.sheets[0].rootTopic)).toEqual(illustratedSheet.rootTopic);
});
