import { expect, type Page } from "@playwright/test";
import { getTemplate, richTextToPlainText } from "@mindmap/core";
import { MindmapDocumentSchema } from "@mindmap/core/model";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";

test.use(cloudBrowser);

async function saveNewMap(page: Page, create: () => Promise<void>) {
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()) && Array.isArray((parseRequestJson(response.request()) as { sheets?: unknown[] } | null)?.sheets));
  await create();
  const response = await saved;
  expect(response.status()).toBe(200);
  const snapshot = await page.request.get(response.url(), { headers: { "X-Loomind-Owner": "planner" } });
  expect(snapshot.status()).toBe(200);
  return MindmapDocumentSchema.parse((await snapshot.json()).document);
}

test("home creation saves blank maps to the selected workspace without AI and retires /app/create", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "planner");
  const space = await page.request.post(cloud.origin + "/api/workspaces", { headers: { Origin: cloud.origin }, data: { name: "Planning team" } });
  expect(space.status()).toBe(201);
  const { id: workspace } = await space.json();
  const generations: string[] = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/ai/stream")) generations.push(request.url()); });

  await page.goto(`${cloud.origin}/app/create?workspace=${workspace}`);
  await expect(page).toHaveURL(`${cloud.origin}/app`);
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await expect(page.getByRole("link", { name: /Browse templates|浏览模板/ })).toHaveCount(0);

  await page.getByRole("combobox", { name: "Save to space" }).selectOption(workspace);
  const saved = await saveNewMap(page, () => page.getByRole("button", { name: "Create blank map", exact: true }).click());
  expect(saved.sheets).toHaveLength(1);
  expect(saved.sheets[0].structure).toBe(getTemplate("blank-organic").structure);
  expect(saved.sheets[0].rootTopic.children).toEqual([]);
  expect(richTextToPlainText(saved.sheets[0].rootTopic.title)).toBe("Untitled Mind Map");
  const mapId = new URL(page.url()).pathname.split("/").at(-1)!;
  await page.reload();
  await expect(page.getByRole("application").getByRole("treeitem")).toHaveCount(1);

  const listing = await page.request.get(cloud.origin + "/api/mindmaps", { headers: { "X-Loomind-Owner": "planner" } });
  expect(listing.status()).toBe(200);
  expect(await listing.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: mapId, workspaceId: workspace })]));
  expect(generations).toEqual([]);
});

test("outline creation on /app preserves user content without template picker and legacy /app/create redirects", async ({ browser, browserName, cloud }) => {
  test.setTimeout(90_000);
  const locale = browserName === "webkit" ? "zh" : "en";
  const context = await browser.newContext({ ...cloudBrowser, locale, viewport: { width: locale === "zh" ? 390 : 1280, height: 844 } });
  try {
    const page = await cloud.openPage(context, "planner");
    const aiRequests: string[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/ai/stream")) aiRequests.push(request.method()); });
    await page.goto(`${cloud.origin}/app/create?mode=outline`);
    await expect(page).toHaveURL(`${cloud.origin}/app`);
    await expect(page.getByRole("combobox", { name: locale === "en" ? "Layout template" : "布局模板" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: locale === "en" ? "Browse templates" : "浏览模板" })).toHaveCount(0);
    await page.locator("#lm-home-prompt").fill("Design review\n  - Verify user research");
    const own = await saveNewMap(page, () => page.getByRole("button", { name: locale === "en" ? "Create from Outline" : "从大纲创建" }).click());
    expect(own.sheets[0].structure).toBe(getTemplate("blank-organic").structure);
    expect(own.sheets[0].rootTopic.children.map((topic) => richTextToPlainText(topic.title))).toEqual(["Verify user research"]);
    const ownUrl = page.url();
    const reader = await cloud.openPage(await browser.newContext({ ...cloudBrowser, locale }), "planner");
    try {
      await reader.goto(ownUrl);
      await expect(reader.getByRole("treeitem").filter({ hasText: "Verify user research" })).toBeVisible();
    } finally { await reader.context().close(); }
    expect(aiRequests).toEqual([]);
  } finally { await context.close(); }
});
