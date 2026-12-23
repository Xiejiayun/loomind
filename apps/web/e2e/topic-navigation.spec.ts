import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

function researchSheet() {
  return createSheet("research", "Research", createTopic("root", "Research", {
    children: [
      createTopic("other", "Other branch", { children: [createTopic("sibling", "Aside")] }),
      createTopic("notes", "Field notes", { collapsed: true, children: [
        createTopic("week", "Week one", { collapsed: true, children: [createTopic("result", "Hidden result")] }),
      ] }),
      createTopic("unrelated", "Unrelated", { collapsed: true, children: [createTopic("extra", "Still folded")] }),
    ],
  }));
}

async function openViewer(page: Page, deepLink = false) {
  const id = crypto.randomUUID();
  const sheets = [researchSheet()];
  if (deepLink) sheets.unshift(createSheet("cover", "Cover", createTopic("intro", "Introduction")));
  await useWorkspaceFixtures(page, {
    maps: [{ id, title: "Research", access: "viewer", workspaceId: null, updatedAt: "2026-01-01T00:00:00Z" }],
  });
  const methods: string[] = [];
  await page.route(`**/api/mindmaps/${id}`, route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { revision: 1, document: createDocument(sheets) } });
  });
  await page.goto(`/app/mindmaps/${id}${deepLink ? "?topic=result" : ""}`);
  await expect(page.getByRole("application")).toBeVisible();
  return methods;
}

async function expectResult(page: Page) {
  const canvas = page.getByRole("application");
  const result = canvas.locator('[data-topic-id="result"]');
  await expect(result).toHaveAttribute("aria-selected", "true");
  await expect(result).toBeInViewport();
  await expect(canvas.locator('[data-topic-id="extra"]')).toHaveCount(0);
  await expect.poll(async () => {
    const viewport = (await canvas.boundingBox())!;
    const topic = (await result.boundingBox())!;
    return Math.hypot(topic.x + topic.width / 2 - viewport.x - viewport.width / 2,
      topic.y + topic.height / 2 - viewport.y - viewport.height / 2);
  }).toBeLessThan(3);
  const screen = page.viewportSize()!;
  const viewport = (await canvas.boundingBox())!;
  const topic = (await result.boundingBox())!;
  expect(topic.x).toBeGreaterThanOrEqual(Math.max(0, viewport.x));
  expect(topic.y).toBeGreaterThanOrEqual(Math.max(0, viewport.y));
  expect(topic.x + topic.width).toBeLessThanOrEqual(Math.min(screen.width, viewport.x + viewport.width));
  expect(topic.y + topic.height).toBeLessThanOrEqual(Math.min(screen.height, viewport.y + viewport.height));
  return result;
}

async function openDrilledSandbox(page: Page) {
  await useLocalFixtures(page);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), createDocument([researchSheet()]));
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  await canvas.locator('[data-topic-id="other"]').click();
  await page.keyboard.press("F6");
  await expect(canvas.locator('[data-topic-id="root"]')).toHaveCount(0);
}

async function chooseFilteredRow(page: Page) {
  const query = page.getByPlaceholder("Filter topics or notes…");
  await query.fill("Hidden result");
  const row = page.locator('[data-outline-topic-id="result"]');
  await expect(row).toBeVisible();
  await expect(page.getByRole("application").locator('[data-topic-id="result"]')).toHaveCount(0);
  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(query).toHaveValue("Hidden result");
  const result = await expectResult(page);
  await expect(result).not.toBeFocused();
}

test("a filtered outline row reveals a folded result outside the drilled branch", async ({ page }) => {
  await openDrilledSandbox(page);
  await chooseFilteredRow(page);
  await expect(page.getByRole("button", { name: "Back to full map" })).toHaveCount(0);
});

test("a filtered outline row reveals a viewer result without writing", async ({ page }) => {
  const methods = await openViewer(page);
  await page.getByRole("button", { name: "Outline", exact: true }).click();
  await chooseFilteredRow(page);
  expect(methods).toEqual(["GET"]);
});

test("command search exits a different drilled branch and focuses the folded result", async ({ page }) => {
  await openDrilledSandbox(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").fill("Hidden result");
  await dialog.getByText("Hidden result", { exact: true }).click();
  await expect(dialog).toBeHidden();
  const result = await expectResult(page);
  await expect(result).toBeFocused();
});

test("find opens folded viewer results locally and leaves the search field focused", async ({ page }) => {
  const methods = await openViewer(page);
  await page.keyboard.press("Control+f");
  const field = page.getByRole("search").getByRole("textbox");
  await field.fill("Hidden result");
  await field.press("Enter");
  await expectResult(page);
  await expect(field).toBeFocused();
  expect(methods).toEqual(["GET"]);
});

test("a viewer deep link selects and centers the folded topic on another sheet", async ({ page }) => {
  const methods = await openViewer(page, true);
  await expect(page.getByRole("tab", { selected: true })).toHaveText("Research");
  await expectResult(page);
  expect(methods).toEqual(["GET"]);
});
