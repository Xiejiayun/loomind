import { expect, type Page } from "@playwright/test";
import { getTemplate, getTemplateInfo, richTextToPlainText, TEMPLATES } from "@mindmap/core";
import { MindmapDocumentSchema } from "@mindmap/core/model";
import { cloudBrowser, test } from "./cloud-worker.js";

test.use(cloudBrowser);

async function saveNewMap(page: Page, create: () => Promise<void>) {
  const saved = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()) && Array.isArray(response.request().postDataJSON().sheets));
  await create();
  const response = await saved;
  expect(response.status()).toBe(200);
  const snapshot = await page.request.get(response.url(), { headers: { "X-Loomind-Owner": "planner" } });
  expect(snapshot.status()).toBe(200);
  return MindmapDocumentSchema.parse((await snapshot.json()).document);
}

test("both creation pages save distinct blank maps to the selected workspace without sample branches or AI", async ({ context, cloud }) => {
  const page = await cloud.openPage(context, "planner");
  const space = await page.request.post(cloud.origin + "/api/workspaces", { headers: { Origin: cloud.origin }, data: { name: "Planning team" } });
  expect(space.status()).toBe(201);
  const { id: workspace } = await space.json();
  const generations: string[] = [];
  page.on("request", (request) => { if (request.url().endsWith("/api/ai/stream")) generations.push(request.url()); });
  const mapIds: string[] = [];
  for (const route of ["/app", "/app/create"]) {
    await page.goto(cloud.origin + route);
    if (route === "/app") {
      await page.getByRole("combobox", { name: "Save to space" }).selectOption(workspace);
    } else {
      await page.locator(".lm-template-grid").getByRole("button", { name: /Decision Evaluation/ }).click();
      await page.getByLabel("Save to", { exact: true }).selectOption(workspace);
      await expect(page.getByRole("button", { name: "Create from Template" })).toBeVisible();
    }
    const saved = await saveNewMap(page, () => page.getByRole("button", { name: "Create blank map", exact: true }).click());
    expect(saved.sheets).toHaveLength(1);
    expect(saved.sheets[0].structure).toBe(route === "/app" ? getTemplate("blank-organic").structure : "brace");
    expect(saved.sheets[0].rootTopic.children).toEqual([]);
    expect(richTextToPlainText(saved.sheets[0].rootTopic.title)).toBe("Untitled Mind Map");
    mapIds.push(new URL(page.url()).pathname.split("/").at(-1)!);
    await page.reload();
    await expect(page.getByRole("application").getByRole("treeitem")).toHaveCount(1);
  }
  expect(new Set(mapIds).size).toBe(2);
  const listing = await page.request.get(cloud.origin + "/api/mindmaps", { headers: { "X-Loomind-Owner": "planner" } });
  expect(listing.status()).toBe(200);
  expect(await listing.json()).toEqual(expect.arrayContaining(mapIds.map((id) => expect.objectContaining({ id, workspaceId: workspace }))));
  expect(generations).toEqual([]);
});

test("the full template catalog applies layouts to user content or creates a separate copy of the sample", async ({ browser, browserName, cloud }) => {
  test.setTimeout(90_000);
  const locale = browserName === "webkit" ? "zh" : "en";
  const context = await browser.newContext({ ...cloudBrowser, locale, viewport: { width: locale === "zh" ? 390 : 1280, height: 844 } });
  try {
    const page = await cloud.openPage(context, "planner");
    const aiRequests: string[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/ai/stream")) aiRequests.push(request.method()); });
    await page.goto(`${cloud.origin}/app`);
    await expect(page.getByRole("combobox", { name: locale === "en" ? "Layout template" : "布局模板" })).toHaveCount(0);
    await page.locator("#lm-home-prompt").fill("Design review\n  - Verify user research");
    const own = await saveNewMap(page, () => page.getByRole("button", { name: locale === "en" ? "Create from Outline" : "从大纲创建" }).click());
    expect(own.sheets[0].structure).toBe(getTemplate("blank-organic").structure);
    expect(own.sheets[0].rootTopic.children.map((topic) => richTextToPlainText(topic.title))).toEqual(["Verify user research"]);
    const ownUrl = page.url();
    await page.goto(`${cloud.origin}/app/create?mode=outline`);
    const cards = page.locator(".lm-template-grid").getByRole("button");
    await expect(cards).toHaveCount(TEMPLATES.length);
    const example = getTemplate("reading-notes");
    await cards.filter({ hasText: getTemplateInfo(example.id, locale).name }).click();
    await expect(page.locator(".lm-structure-preview")).toContainText("锚定效应");
    const createSample = page.getByRole("button", { name: locale === "en" ? "Create from Template" : "从模板创建" });
    await page.locator("#lm-outline-input").fill("No branches yet");
    await expect(createSample).toHaveCount(0);
    await expect(page.getByRole("button", { name: locale === "en" ? "Create Map" : "创建导图", exact: true })).toBeDisabled();
    const ideaTab = page.getByRole("tab", { name: locale === "en" ? "Start with an Idea" : "从想法开始" });
    const outlineTab = page.getByRole("tab", { name: locale === "en" ? "Import Outline" : "导入已有大纲" });
    await ideaTab.click();
    await expect(createSample).toBeEnabled();
    await outlineTab.click();
    await expect(page.locator("#lm-outline-input")).toHaveValue("No branches yet");
    await expect(createSample).toHaveCount(0);
    await ideaTab.click();
    const copied = await saveNewMap(page, () => createSample.click());
    expect(copied).toEqual(example.create());
    expect(page.url()).not.toBe(ownUrl);
    const reader = await cloud.openPage(await browser.newContext({ ...cloudBrowser, locale }), "planner");
    try {
      await reader.goto(page.url());
      await expect(reader.getByRole("treeitem").filter({ hasText: "锚定效应" })).toBeVisible();
      await reader.goto(ownUrl);
      await expect(reader.getByRole("treeitem").filter({ hasText: "Verify user research" })).toBeVisible();
    } finally { await reader.context().close(); }
    expect(aiRequests).toEqual([]);
  } finally { await context.close(); }
});
