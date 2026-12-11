import { randomUUID } from "node:crypto";
import { createDocument, createSheet, createTopic, collectAllTopics, richTextToPlainText, validateDocumentInvariants, type MindmapDocument } from "@mindmap/core/model";
import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";
import { applyProgressiveMediaEnrichment } from "../worker/ai-providers.js";
import { AiGenerationError } from "../worker/ai-lifecycle.js";
import type { SearchSource } from "../worker/ai-search.js";
import monetReplay from "../test/fixtures/monet-image-replay.json" with { type: "json" };

test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1600, height: 1100 } });

// Original sanitized incident nodes/candidates run through the real Worker matcher.
// Image bytes alone are controlled raster fixtures; browser decoding and D1 persistence are real.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
// The real WikiArt candidate uses image/jpg; keep that header with valid JPEG bytes.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzyiiivnD8sP/Z", "base64");
const images = monetReplay.images;
const imageFixture = (url: string | null) => url === images[5].imageUrl
  ? { contentType: "image/jpg", body: jpeg }
  : { contentType: "image/png", body: png };
type ReplayNode = { title: string; children: ReplayNode[]; image?: { url: string; sourceUrl?: string; alt?: string } };
const nodeAtPath = (root: ReplayNode, path: string) => path.split("-").slice(1).reduce((node, part) => node.children[Number(part)], root);
const assignments = Object.entries(monetReplay.expectedAssignments).map(([path, name]) => ({
  path, title: nodeAtPath(monetReplay.map, path).title, imageUrl: images.find((image) => image.title === name)!.imageUrl,
}));

async function blockExternalImages(page: Page) {
  const urls = new Set(images.map((image) => image.imageUrl));
  await page.route((url) => urls.has(url.href), (route) => route.abort("failed"));
}

async function setupGeneration(page: Page) {
  const events: Array<[string, unknown]> = [
    ["step", { id: "media-search", phase: "search", status: "done", title: "Found 7 images", images }],
    ["map_patch", { partial: { root: monetReplay.map } }],
  ];
  const controller = new AbortController();
  const originalFetch = globalThis.fetch;
  let matcherCalls = 0;
  try {
    // Intercept only this replay's network calls; cloud harness traffic retains its original fetch.
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "image-matcher.test") {
        matcherCalls++;
        expect(events.some(([event, data]) => event === "map_patch" &&
          assignments.every(({ path }) => Boolean(nodeAtPath((data as { partial: { root: ReplayNode } }).partial.root, path).image)))).toBe(true);
        controller.abort(new AiGenerationError("UPSTREAM_TIMEOUT", "Fixture semantic matcher timeout"));
        throw controller.signal.reason;
      }
      if (["www.nga.gov", "publications.artic.edu", "www.musee-orangerie.fr"].includes(url.hostname)) {
        return new Response(null, { status: 503 });
      }
      return originalFetch(input, init);
    };
    const result = await applyProgressiveMediaEnrichment({
      PRO_LLM_BASE_URL: "https://image-matcher.test/v1", PRO_LLM_API_KEY: "fixture",
      PRO_LLM_MODEL: "fixture", PRO_LLM_API_MODE: "responses",
    } as Env, {
      tier: "pro", intent: "generate_map", prompt: "Monet artworks", targetTopicId: "root", locale: "en",
      searchImages: images, searchResults: monetReplay.sources as SearchSource[],
    }, { root: monetReplay.map }, (event, data) => events.push([event, structuredClone(data)]), controller.signal);
    expect(matcherCalls).toBe(1);
    expect(result.attachedCount).toBe(3);
    expect(events).toContainEqual(["step", expect.objectContaining({ id: "media-enrich", status: "done", count: 3,
      title: "Found 7 images · assigned 3 · pending 4", detail: expect.stringContaining("timed out") })]);
    events.push(["map_patch", { partial: result.enrichedMap }], ["done", { summary: "Artwork map ready", appliedCount: 1 }]);
  } finally { globalThis.fetch = originalFetch; }
  await blockExternalImages(page);
  await page.route("**/api/ai/config?*", (route) => route.fulfill({ json: {
    tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture",
    dailyLimit: 100, remainingToday: 100, requiresLogin: false,
  } }));
  await page.route("**/api/ai/stream", (route) => route.fulfill({ contentType: "text/event-stream",
    body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("") }));
}

async function generate(page: Page) {
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  if (!await chat.isVisible()) await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
  await chat.getByRole("textbox").fill("Draw Monet artworks");
  await chat.getByRole("button", { name: "Regenerate entire map…" }).click();
  await page.getByRole("dialog", { name: "Regenerate entire map" }).getByRole("button", { name: "Regenerate", exact: true }).click();
  return chat;
}

async function expectSavedImages(page: Page) {
  for (const { title, imageUrl } of assignments) {
    const image = page.getByRole("application").getByRole("treeitem", { name: new RegExp(`^${title},`) }).locator("img");
    await expect(image).toHaveAttribute("src", imageUrl === images[5].imageUrl
      ? /^data:image\/(?:jpeg|webp);base64,/ : /^data:image\/png;base64,/);
    await expect(image).toHaveJSProperty("naturalWidth", 1);
    await expect(image).toBeVisible();
  }
  await expect(page.getByRole("application").getByRole("treeitem")).toHaveCount(16);
}

test("three matched images decode, persist to D1, and reopen without their external hosts", async ({ cloud, context, browser }) => {
  test.setTimeout(60_000);
  const owner = "image-author", id = randomUUID();
  const page = await cloud.openPage(context, owner);
  const api = `${cloud.origin}/api/mindmaps/${id}`;
  const headers = { "X-Loomind-Owner": owner, Origin: cloud.origin };
  expect((await page.request.put(api, { headers: { ...headers, "If-Match": '"0"' }, data: createDocument([
    createSheet("sheet", "Monet", createTopic("root", "Monet")),
  ]) })).ok()).toBe(true);
  await setupGeneration(page);
  let downloads = 0;
  await page.route("**/api/assets/proxy?*", async (route) => {
    downloads++;
    await route.fulfill(imageFixture(new URL(route.request().url()).searchParams.get("url")));
  });
  await page.goto(`${cloud.origin}/app/mindmaps/${id}`);
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  const chat = await generate(page);
  await expect(chat.getByText("3 attached images saved", { exact: true }).last()).toBeVisible();
  await expectSavedImages(page);
  let saved!: MindmapDocument;
  await expect.poll(async () => {
    saved = (await (await page.request.get(api, { headers })).json()).document as MindmapDocument;
    return Object.values(saved.assets).filter((asset) => asset.dataBase64).length;
  }).toBe(3);
  expect(validateDocumentInvariants(saved)).toEqual([]);
  expect(downloads).toBe(3);
  for (const { title, imageUrl } of assignments) {
    const topic = [...collectAllTopics(saved.sheets[0]).values()].find((topic) => richTextToPlainText(topic.title) === title)!;
    const asset = saved.assets[topic.image!.resourceId];
    expect(asset.externalUrl).toBe(imageUrl);
    expect(asset.alt).toBeTruthy();
    expect(monetReplay.sources.map((source) => source.url)).toContain(asset.sourceUrl);
    if (imageUrl === images[5].imageUrl) {
      expect(["image/jpeg", "image/webp"]).toContain(asset.mimeType);
      expect(asset.dataBase64).toBeTruthy();
    } else expect(asset.dataBase64).toBe(png.toString("base64"));
  }
  const freshContext = await browser.newContext({ ...cloudBrowser, viewport: { width: 1600, height: 1100 } });
  try {
    const fresh = await cloud.openPage(freshContext, owner);
    await blockExternalImages(fresh);
    await fresh.route("**/api/assets/proxy?*", (route) => route.abort("failed"));
    await fresh.goto(`${cloud.origin}/app/mindmaps/${id}`);
    await expectSavedImages(fresh);
  } finally { await freshContext.close(); }
});

test("corrupt image bytes show a failure and retry only the uncached image", async ({ cloud, context }) => {
  test.setTimeout(60_000);
  const owner = "image-retry", id = randomUUID();
  const page = await cloud.openPage(context, owner);
  const api = `${cloud.origin}/api/mindmaps/${id}`;
  expect((await page.request.put(api, { headers: { "X-Loomind-Owner": owner, Origin: cloud.origin, "If-Match": '"0"' }, data: createDocument([
    createSheet("sheet", "Monet", createTopic("root", "Monet")),
  ]) })).ok()).toBe(true);
  await setupGeneration(page);
  let downloads = 0;
  let corrupt = true;
  await page.route("**/api/assets/proxy?*", (route) => {
    downloads++;
    const url = new URL(route.request().url()).searchParams.get("url");
    const failed = corrupt && url === images[1].imageUrl;
    return route.fulfill(failed ? { contentType: "image/png", body: Buffer.from("not an image") } : imageFixture(url));
  });
  await page.goto(`${cloud.origin}/app/mindmaps/${id}`);
  const chat = await generate(page);
  await expect(chat.getByText("2 attached images saved; 1 failed to download or decode", { exact: true }).last()).toBeVisible();
  expect(downloads).toBe(3);
  corrupt = false;
  await chat.getByRole("button", { name: "Retry saving images", exact: true }).click();
  await expect(chat.getByText("3 attached images saved", { exact: true }).last()).toBeVisible();
  await expectSavedImages(page);
  expect(downloads).toBe(4);
  await expect(chat.getByRole("button", { name: "Retry saving images", exact: true })).toHaveCount(0);
});
