import { expect } from "@playwright/test";
import { MindmapDocumentSchema } from "@mindmap/core/model";
import { cloudBrowser, test } from "./cloud-worker.js";

test.use(cloudBrowser);

test("replaces an unfinished pasted preview and cancels it when the source panel closes", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "paste-cancel-author");
  await page.goto(`${cloud.origin}/app`);
  const open = async () => {
    await page.getByRole("button", { name: "Add attachments" }).click();
    await page.getByRole("button", { name: "Paste text", exact: true }).click();
  };
  await open();
  const source = page.getByRole("region", { name: "Paste text", exact: true });
  const input = source.getByRole("textbox", { name: "Source text", exact: true });
  const attach = source.getByRole("button", { name: "Add to composer", exact: true });
  await input.fill("Discarded 😀 text. ".repeat(20_000));
  await input.fill("Latest source 😀");
  await expect(attach).toBeEnabled();
  await expect(source.locator("details")).toHaveCount(1);
  await source.locator("summary").click();
  await expect(source.locator("details[open] p")).toHaveText("Latest source 😀");
  await input.fill("Cancelled text. ".repeat(20_000));
  await source.getByRole("button", { name: "Cancel", exact: true }).click();
  await open();
  await expect(input).toHaveValue("");
  await expect(attach).toBeDisabled();
  await expect(source.locator("details")).toHaveCount(0);
  await input.fill("Kept source");
  await attach.click();
  await expect(page.getByRole("button", { name: "Preview Kept source", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: /Preview (Cancelled|Discarded|Latest)/ })).toHaveCount(0);
});

test("keeps long Unicode source lines contained and renders preview text only while expanded", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "source-line-author");
  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Add attachments" }).click();
  await page.getByRole("button", { name: "Paste text", exact: true }).click();
  const source = page.getByRole("region", { name: "Paste text", exact: true });
  const input = source.getByRole("textbox", { name: "Source text", exact: true });
  const first = `${"源😀𠮷".repeat(4096)}\nThe source's explicit second line.`;
  const passages = [first, ...Array.from({ length: 20 }, (_, index) => `Paragraph ${index + 2}.`)];
  const text = passages.join("\n\n");
  await input.fill(text);
  await expect(input).toHaveValue(text);
  await expect(source.getByRole("button", { name: "Add to composer", exact: true })).toBeEnabled();
  await expect(source.locator("details")).toHaveCount(20);
  await expect(source.locator("details p")).toHaveCount(0);
  expect(await input.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const firstPreview = source.locator("details").first();
  await firstPreview.locator("summary").click();
  await expect(firstPreview.locator("p")).toHaveText(first);
  expect(await firstPreview.locator("p").evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await firstPreview.locator("summary").click();
  await expect(firstPreview.locator("p")).toHaveCount(0);
  await firstPreview.evaluate((element) => {
    const details = element as HTMLDetailsElement;
    details.open = true; details.open = false;
  });
  await expect(firstPreview).toHaveJSProperty("open", false);
  await expect(firstPreview.locator("p")).toHaveCount(0);
  await firstPreview.evaluate((element) => {
    const details = element as HTMLDetailsElement;
    details.open = true; details.open = false; details.open = true;
  });
  await expect(firstPreview.locator("p")).toHaveText(first);
  await source.getByRole("button", { name: "Last page", exact: true }).click();
  await expect(source.locator("details")).toHaveCount(1);
  await expect(source.locator("details p")).toHaveCount(0);
  await source.locator("summary").click();
  await expect(source.locator("details p")).toHaveText(passages[20]);
  await source.getByRole("button", { name: "First page", exact: true }).click();
  await expect(source.locator("details")).toHaveCount(20);
  await expect(source.locator("details p")).toHaveCount(0);
  await source.locator("summary").first().click();
  await expect(source.locator("details p")).toHaveText(first);
});

test("paginates a large pasted source and saves every passage from the last preview page", async ({ context, cloud }) => {
  test.setTimeout(60_000);
  const page = await cloud.openPage(context, "large-paste-author");
  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Add attachments" }).click();
  await page.getByRole("button", { name: "Paste text", exact: true }).click();
  const source = page.getByRole("region", { name: "Paste text", exact: true });
  const quotes = Array.from({ length: 101 }, (_, i) => `- Section ${i + 1} ${"完整原文😀𠮷 ".repeat(35)}Tail ${i + 1}`);
  await source.getByLabel("Source text", { exact: true }).fill(quotes.join("\n\n"));
  await source.getByLabel("Source title", { exact: true }).fill("Research");
  const attach = source.getByRole("button", { name: "Add to composer", exact: true });
  await expect(attach).toBeEnabled();
  await expect(source.locator("details")).toHaveCount(20);
  await source.getByRole("button", { name: "Last page", exact: true }).click();
  await expect(source.getByRole("status")).toHaveText("101–101 of 101 passages");
  await expect(source.locator("details")).toHaveCount(1);
  await source.locator("summary").click();
  await expect(source.locator("details[open] p")).toHaveText(quotes[100]);
  await source.getByLabel("Original link (optional)").fill("https://example.test/research");
  await expect(source.locator("details[open] p")).toHaveText(quotes[100]);
  await attach.click();
  await page.getByRole("button", { name: "Preview Research", exact: true }).click();
  await expect(page.locator("details")).toHaveCount(20);
  await page.getByRole("button", { name: "Last page", exact: true }).click();
  await expect(page.locator("details")).toHaveCount(1);
  const saving = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await page.getByRole("button", { name: "Create map", exact: true }).click();
  const saved = await saving;
  expect(saved.status()).toBe(200);
  const stored = await page.request.get(saved.url(), { headers: { "X-Loomind-Owner": "large-paste-author" } });
  expect(stored.status()).toBe(200);
  const doc = MindmapDocumentSchema.parse((await stored.json()).document);
  expect(doc.sheets[0].rootTopic.children.map((topic) => topic.note?.text)).toEqual(quotes.map((quote, i) =>
    `Research · Line ${i * 2 + 1} · https://example.test/research\n\n${quote}`));
});
