import { expect } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";
import { expectTappableMap } from "./fixtures.js";

test.use(cloudBrowser);

test("the sandbox half sheet leaves the map tappable after expanding and fitting", async ({ cloud, context }) => {
  const page = await cloud.openPage(context);
  await page.goto(`${cloud.origin}/sandbox`);
  const canvas = page.getByRole("application");
  const branch = canvas.getByRole("treeitem", { level: 2 }).first();
  const panel = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const save = panel.getByRole("button", { name: "Sign in to save & unlock AI" });
  await expect(branch).toBeVisible();
  const topicCount = await canvas.getByRole("treeitem").count();
  const height = (await canvas.boundingBox())!.height;
  await page.getByTitle("Toggle AI Chat Panel (⌘J)").tap();
  await expect(save).toBeInViewport({ ratio: 1 });
  await expectTappableMap(canvas, topicCount);
  await panel.getByRole("button", { name: "Full height" }).tap();
  await panel.getByRole("button", { name: "Half height (view canvas)" }).tap();
  await expectTappableMap(canvas, topicCount);
  await page.getByRole("button", { name: /^Fit to view/ }).tap();
  await expectTappableMap(canvas, topicCount);
  await branch.tap();
  await expect(branch).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("button", { name: "Close AI panel" }).tap();
  await expect.poll(async () => (await canvas.boundingBox())!.height).toBe(height);
  await expect(page.getByRole("toolbar", { name: "Canvas quick actions" })).toBeVisible();
  await expect(canvas.getByRole("button", { name: "More topic actions" })).toBeVisible();
  await page.setViewportSize({ width: 568, height: 320 });
  await page.getByTitle("Toggle AI Chat Panel (⌘J)").tap();
  await expectTappableMap(canvas, topicCount);
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.tap({ trial: true });
});

test("workspace chat and the map share the screen across phone rotations and desktop", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "preview-author");
  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Create blank map", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  const canvas = page.getByRole("application");
  const panel = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const draft = panel.getByRole("textbox");
  const root = canvas.getByRole("treeitem", { level: 1 });
  await expect(root).toBeVisible();
  const initialWidth = (await root.boundingBox())!.width;
  await page.getByRole("button", { name: /^Zoom out/ }).tap();
  await expect.poll(async () => (await root.boundingBox())!.width).toBeLessThan(initialWidth);
  const zoomedWidth = (await root.boundingBox())!.width;
  await page.getByTitle("Toggle AI Chat Panel (⌘J)").tap();
  await draft.fill("Keep my draft");
  await expectTappableMap(canvas, 1);
  expect((await root.boundingBox())!.width).toBeCloseTo(zoomedWidth, 1);
  await page.getByRole("button", { name: /^Fit to view/ }).tap();
  await page.setViewportSize({ width: 740, height: 360 });
  await expect(draft).toBeInViewport({ ratio: 1 });
  await expectTappableMap(canvas, 1);
  await root.tap();
  await page.setViewportSize({ width: 568, height: 320 });
  await expectTappableMap(canvas, 1);
  const send = panel.getByRole("button", { name: "Send", exact: true });
  await expect(draft).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });
  await send.tap({ trial: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(panel.getByRole("button", { name: "Full height" })).toBeHidden();
  await expect(page.getByRole("toolbar", { name: "Canvas quick actions" })).toBeVisible();
  const sidebar = (await panel.boundingBox())!;
  expect(sidebar.x + sidebar.width).toBeLessThanOrEqual((await canvas.boundingBox())!.x);
  await expectTappableMap(canvas, 1);
  await expect(draft).toHaveValue("Keep my draft");
});

test("short workspace canvases keep AI and all other actions reachable beside the dock", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "landscape-author");
  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Create blank map", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  const canvas = page.getByRole("application");
  const actions = canvas.getByRole("toolbar", { name: "More topic actions" }).getByRole("button");
  const dock = page.getByRole("toolbar", { name: "Canvas quick actions" }).getByRole("button");
  await expect(actions).toHaveCount(5);
  await expect(dock).toHaveCount(3);
  for (const width of [480, 640]) {
    await page.setViewportSize({ width, height: 320 });
    await expectTappableMap(canvas, 1);
    for (const button of await actions.or(dock).all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
      await button.tap({ trial: true });
    }
    await canvas.getByRole("button", { name: "AI quick actions" }).tap();
    await expect(page.getByRole("button", { name: "Expand", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("a preview makes space for the map without losing minimap navigation", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "preview-navigator");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Create blank map", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Synced", exact: true })).toBeVisible();
  const canvas = page.getByRole("application");
  const root = canvas.getByRole("treeitem", { level: 1 });
  const button = page.getByRole("button", { name: "Minimap" });
  const minimap = page.getByRole("img", { name: "Minimap" });
  await button.tap();
  await expect(minimap).toBeVisible();
  const bounds = (await minimap.boundingBox())!;
  const rootLeft = async () => (await root.boundingBox())!.x;
  const initial = await rootLeft();
  await minimap.tap({ position: { x: bounds.width * 0.56, y: bounds.height / 2 } });
  await expect.poll(rootLeft).toBeLessThan(initial);
  const navigated = await rootLeft();
  await page.getByTitle("Toggle AI Chat Panel (⌘J)").tap();
  const close = page.getByRole("button", { name: "Close AI panel" });
  await expect(close).toBeVisible();
  await expectTappableMap(canvas, 1);
  await expect(minimap).toBeHidden();
  await expect(button).toBeHidden();
  expect(await rootLeft()).toBeCloseTo(navigated, 1);
  await close.tap();
  await expect(minimap).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect.poll(rootLeft).toBeCloseTo(navigated, 1);
});

for (const action of ["keyboard", "command palette"]) {
  test(`a preview preserves the topic position and ${action} zoom`, async ({ cloud, context }) => {
    const page = await cloud.openPage(context);
    await page.goto(`${cloud.origin}/sandbox`);
    const root = page.getByRole("application").getByRole("treeitem", { level: 1 });
    await root.tap();
    const initial = (await root.boundingBox())!;
    if (action === "keyboard") {
      await page.keyboard.press("Control+=");
    } else {
      await page.keyboard.press("Control+k");
      await page.getByRole("option", { name: /^Zoom In/ }).tap();
    }
    await expect.poll(async () => (await root.boundingBox())!.width).toBeGreaterThan(initial.width);
    const zoomed = (await root.boundingBox())!;
    await page.getByTitle("Toggle AI Chat Panel (⌘J)").tap();
    const close = page.getByRole("button", { name: "Close AI panel" });
    await expect(close).toBeVisible();
    await root.tap({ trial: true });
    expect((await root.boundingBox())!.width).toBeCloseTo(zoomed.width, 1);
    await close.tap();
    await expect.poll(async () => (await root.boundingBox())!.y).toBeCloseTo(zoomed.y, 1);
  });
}
