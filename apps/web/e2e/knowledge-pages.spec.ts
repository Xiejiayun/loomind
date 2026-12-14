import { expect, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { cloudBrowser, test } from "./cloud-worker.js";
import { documentFromTopic } from "../src/outline.js";
import { useLocalFixtures } from "./fixtures.js";

async function library(page: Page) {
  const map = { id: crypto.randomUUID(), title: "Source index", revision: 1, updatedAt: "2026-01-01", access: "owner", workspaceId: null };
  await useLocalFixtures(page, true);
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: { maps: [map], workspaces: [], order: [], inboxInvites: [] },
  }));
  await page.route(`**/api/mindmaps/${map.id}`, (route) => route.fulfill({ json: { revision: 1, document: documentFromTopic(map.title) } }));
  return map;
}

test("short queries offer older windows on zero hits and retry only the failed page", async ({ page }) => {
  const map = await library(page);
  const cursor = "older+~/:=&";
  const hit = { mapId: map.id, mapTitle: map.title, title: "测试尾部", sheetId: "sheet", topicId: "topic", snippet: "" };
  const coverage = { scope: "recent", mapsPerRequest: 60, topicsPerMap: 500 };
  const requests: Array<string | null> = [];
  await page.route("**/api/knowledge/search?*", (route) => {
    const request = route.request();
    const params = new URL(request.url()).searchParams;
    expect(request.headers()["x-loomind-owner"]).toBe("mobile-test");
    expect(params.get("q")).toBe("测试");
    requests.push(params.get("cursor"));
    if (!params.has("cursor")) return route.fulfill({ json: { results: [], coverage, nextCursor: cursor } });
    if (requests.length === 2) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { results: [hit, hit], coverage } });
  });
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Global command palette" });
  await palette.getByRole("combobox").fill("测试");
  await expect(palette.getByRole("status")).toContainText("60 maps");
  const more = palette.getByRole("button", { name: "More results" });
  await expect(more).toBeInViewport();
  await more.click();
  await palette.getByRole("button", { name: "Retry" }).click();
  await expect(palette.getByRole("option", { name: /测试尾部/ })).toHaveCount(1);
  await expect(more).toHaveCount(0);
  expect(requests).toEqual([null, cursor, cursor]);
  await palette.getByRole("combobox").press("End");
  await expect(palette.getByRole("option", { selected: true })).toContainText("测试尾部");
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("a new query invalidates both the previous hits and a late page", async ({ page }) => {
  const map = await library(page);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/knowledge/search?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const term = params.get("q");
    if (params.has("cursor")) await hold;
    return route.fulfill({ json: {
      results: [{ mapId: map.id, mapTitle: map.title, title: `${term} indexed`, sheetId: "sheet", topicId: "topic", snippet: "" }],
      coverage: { scope: "index", topicsPerMap: 500, maxResults: 50, truncated: term === "Beacon" }, nextCursor: term === "Atlas" && !params.has("cursor") ? "page-2" : undefined,
    } });
  });
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Global command palette" });
  const input = palette.getByRole("combobox");
  await input.fill("Atlas");
  await expect(palette.getByRole("option", { name: /Atlas indexed/ })).toBeVisible();
  const pending = page.waitForRequest("**/api/knowledge/search?*cursor=page-2");
  await palette.getByRole("button", { name: "More results" }).click();
  await pending;
  await input.fill("Beacon");
  await expect(palette.getByRole("option", { name: /Atlas indexed/ })).toHaveCount(0);
  await expect(palette.getByRole("option", { name: /Beacon indexed/ })).toBeVisible();
  release();
  await expect(palette.getByRole("status")).toContainText("500");
  await expect(palette.getByRole("status")).toContainText("Narrow your search");
  await expect(palette.getByRole("option", { name: /Atlas indexed/ })).toHaveCount(0);
  await expect(palette.getByRole("option", { name: /Beacon indexed/ })).toHaveCount(1);
});

test("backlinks expose the index bound and load a distinct second target of the same source topic", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const map = await library(page);
  const sourceMapId = crypto.randomUUID();
  const first = { sourceMapId, sourceMapTitle: "Other map", sourceSheetId: "sheet", sourceTopicId: "source", sourceTitle: "First reference", targetTopicId: "one" };
  const second = { ...first, sourceTitle: "Other reference", targetTopicId: "two" };
  await page.route(`**/api/mindmaps/${map.id}/backlinks*`, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    const coverage = { linksPerMap: 200 };
    if (!cursor) return route.fulfill({ json: { coverage, backlinks: [first], nextCursor: "older" } });
    expect(cursor).toBe("older");
    return route.fulfill({ json: { coverage, backlinks: [first, second] } });
  });
  await page.goto(`/app/mindmaps/${map.id}`);
  const toggle = page.getByRole("button", { name: "Backlinks", exact: true });
  await expect(toggle).toContainText("1+");
  await toggle.click();
  const links = page.getByRole("region", { name: "Backlinks" });
  await expect(links.getByRole("status")).toContainText("200");
  await links.getByRole("button", { name: "More results" }).click();
  await expect(links.getByRole("button", { name: /First reference/ })).toHaveCount(1);
  await expect(links.getByRole("button", { name: /Other reference/ })).toBeVisible();
  await expect(toggle).toHaveText("2");
  await expect(links.getByRole("button", { name: "More results" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(links).toHaveCount(0);
});

test.describe("indexed map navigation", () => {
  test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

  test("a local Worker save, paged short query and deep link select the ninth indexed topic", async ({ cloud, context }) => {
    const subject = "knowledge-owner";
    const page = await cloud.openPage(context, subject);
    const id = crypto.randomUUID();
    const children = Array.from({ length: 9 }, (_, index) => createTopic(`key-${index + 1}`, `线索 ${index + 1}`));
    const document = createDocument([createSheet("first", "First", createTopic("root", "Case notes", { children }))]);
    const saved = await context.request.put(`${cloud.origin}/api/mindmaps/${id}`, {
      data: document, headers: { "X-Loomind-Owner": subject, Origin: cloud.origin, "If-Match": '"0"' },
    });
    expect(saved.status()).toBe(200);
    await expect.poll(async () => {
      const result = await context.request.get(`${cloud.origin}/api/knowledge/search`, { params: { q: "线索", limit: 8 } });
      expect(result.status()).toBe(200);
      return (await result.json()).results.length;
    }).toBe(8);
    await page.goto(`${cloud.origin}/app`);
    await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Global command palette" });
    await palette.getByRole("combobox").fill("线索");
    await expect(palette.getByRole("option", { name: /线索 8/ })).toBeVisible();
    await expect(palette.getByRole("option", { name: /线索 9/ })).toHaveCount(0);
    await palette.getByRole("button", { name: "More results" }).click();
    await palette.getByRole("option", { name: /线索 9/ }).click();
    await expect(page).toHaveURL(`${cloud.origin}/app/mindmaps/${id}?topic=key-9`);
    const selected = page.getByRole("treeitem").filter({ has: page.getByText("线索 9", { exact: true }) });
    await expect(selected).toHaveAttribute("aria-selected", "true");
  });
});
