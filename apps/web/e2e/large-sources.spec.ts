import { chromium, expect } from "@playwright/test";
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

test("cancels queued and in-flight rows, ignores late reads, and cancels on composer unmount", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "cancel-import-author");
  await page.goto(`${cloud.origin}/app`);
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await page.evaluate(() => {
    const probe = { started: [] as string[], release: {} as Record<string, () => void> };
    Object.assign(window, { sourceReadProbe: probe });
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      probe.started.push(this.name);
      const bytes = await original.call(this);
      if (this.name !== "keep.txt") await new Promise<void>((resolve) => { probe.release[this.name] = resolve; });
      return bytes;
    };
  });
  const input = page.getByLabel("Choose files or images", { exact: true });
  await input.setInputFiles([
    { name: "running.txt", mimeType: "text/plain", buffer: Buffer.from("Removed while reading") },
    { name: "queued.txt", mimeType: "text/plain", buffer: Buffer.from("Removed before reading") },
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Waiting to read…" })).toBeVisible();
  await page.waitForFunction(() => !!(window as unknown as { sourceReadProbe: { release: Record<string, () => void> } }).sourceReadProbe.release["running.txt"]);
  await page.getByRole("button", { name: "Remove queued.txt" }).click();
  await page.getByRole("button", { name: "Remove running.txt" }).click();
  await input.setInputFiles({ name: "keep.txt", mimeType: "text/plain", buffer: Buffer.from("Keep the complete source.") });
  await expect(page.getByRole("button", { name: "Preview keep.txt" })).toBeEnabled();
  await page.evaluate(() => (window as unknown as { sourceReadProbe: { release: Record<string, () => void> } }).sourceReadProbe.release["running.txt"]());
  expect(await page.evaluate(() => (window as unknown as { sourceReadProbe: { started: string[] } }).sourceReadProbe.started)).toEqual(["running.txt", "keep.txt"]);
  await expect(page.getByRole("button", { name: /Remove (running|queued)\.txt/ })).toHaveCount(0);

  await input.setInputFiles({ name: "unmounted.txt", mimeType: "text/plain", buffer: Buffer.from("Do not restore this row") });
  await page.waitForFunction(() => !!(window as unknown as { sourceReadProbe: { release: Record<string, () => void> } }).sourceReadProbe.release["unmounted.txt"]);
  await page.evaluate(() => { history.pushState(null, "", "/app/library"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.locator("#lm-home-prompt")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { sourceReadProbe: { release: Record<string, () => void> } }).sourceReadProbe.release["unmounted.txt"]());
  await page.evaluate(() => { history.pushState(null, "", "/app"); dispatchEvent(new PopStateEvent("popstate")); });
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove .*\.txt$/ })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeEnabled();
});

test("reads and saves an actual 101-page PDF with progress and a bounded last-page preview", async ({ browser, browserName, context, cloud }) => {
  test.setTimeout(90_000);
  const printer = browserName === "chromium" ? browser : await chromium.launch();
  const printContext = await printer.newContext();
  let bytes: Buffer;
  try {
    const document = await printContext.newPage();
    await document.setContent(`<style>@page{size:A4;margin:20mm}section{break-after:page}section:last-child{break-after:auto}</style>${Array.from({ length: 101 }, (_, i) =>
      `<section><p>Section ${i + 1}. ${"The original evidence remains intact. ".repeat(10)}End ${i + 1}.</p></section>`).join("")}`);
    bytes = await document.pdf({ preferCSSPageSize: true });
  } finally { await printContext.close(); if (printer !== browser) await printer.close(); }
  const page = await cloud.openPage(context, "large-pdf-author");
  await page.goto(`${cloud.origin}/app`);
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await page.evaluate(() => {
    const statuses: string[] = [];
    Object.assign(window, { pdfStatuses: statuses });
    new MutationObserver(() => {
      for (const status of document.querySelectorAll(".lm-attachment-list [role=status]")) {
        if (status.textContent?.startsWith("Reading PDF")) statuses.push(status.textContent);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await page.getByLabel("Choose files or images", { exact: true }).setInputFiles({ name: "complete.pdf", mimeType: "application/pdf", buffer: bytes });
  await expect(page.getByRole("status").filter({ hasText: /^101 pages$/ })).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => (window as unknown as { pdfStatuses: string[] }).pdfStatuses.some((status) => /Reading PDF… [1-9]\d?\/101 pages/.test(status)))).toBe(true);
  await page.getByRole("button", { name: "Preview complete.pdf" }).click();
  await expect(page.locator("details")).toHaveCount(20);
  await page.getByRole("button", { name: "Last page", exact: true }).click();
  await expect(page.locator("details")).toHaveCount(1);
  await expect(page.locator("summary")).toContainText("Page 101");
  await page.locator("summary").click();
  await expect(page.locator("details[open] p")).toContainText("End 101.");
  const saving = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await page.getByRole("button", { name: "Create map", exact: true }).click();
  const saved = await saving;
  expect(saved.status()).toBe(200);
  const stored = await page.request.get(saved.url(), { headers: { "X-Loomind-Owner": "large-pdf-author" } });
  expect(stored.status()).toBe(200);
  const doc = MindmapDocumentSchema.parse((await stored.json()).document);
  const notes = doc.sheets[0].rootTopic.children.map((topic) => topic.note?.text);
  expect(notes).toHaveLength(101);
  notes.forEach((note, i) => {
    expect(note).toContain(`Section ${i + 1}.`);
    expect(note).toContain(`End ${i + 1}.`);
  });
  expect(JSON.stringify(doc)).not.toMatch(/"page"\s*:/);
});
