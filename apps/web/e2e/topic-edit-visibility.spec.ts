import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { confirmImport, openBlankEditor, openFileDialog, useLocalFixtures } from "./fixtures.js";

function planDocument(structure: "mindmap" | "timeline") {
  const first = createTopic("first", "First");
  const branch = structure === "timeline"
    ? createTopic("phase", "Step 2", { children: [createTopic("step", "Step 1", { children: [first] })] })
    : first;
  const root = createTopic("root", "Plan", { children: [branch] });
  return createDocument([createSheet("plan", "Plan", root, { structure })]);
}

async function openMap(page: Page, structure: "mindmap" | "timeline" = "mindmap") {
  await useLocalFixtures(page);
  await page.addInitScript(doc => {
    const key = "loomind:sandbox-draft:v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(doc));
  }, planDocument(structure));
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const dock = page.getByRole("toolbar", { name: "Canvas quick actions" });
  const field = canvas.locator(".ProseMirror[contenteditable=true]");
  const camera = () => canvas.locator(".mindmap-world").evaluate(world => {
    const matrix = new DOMMatrix(getComputedStyle(world).transform);
    return { left: matrix.e, top: matrix.f, zoom: matrix.a };
  });
  await expect(canvas.locator('[data-topic-id="first"]')).toBeInViewport();
  return { canvas, dock, field, camera };
}

test("a child inserted at the right edge is fully visible for typing without a zoom change", async ({ page }) => {
  const { canvas, dock, field, camera } = await openMap(page);
  await canvas.locator('[data-topic-id="first"]').tap();
  const before = await camera();
  await dock.getByTitle("Insert Subtopic (Tab)").tap();
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  expect((await camera()).zoom).toBe(before.zoom);
  await field.fill("Visible");
  await field.press("Enter");
  await expect(canvas.getByRole("treeitem", { selected: true })).toContainText("Visible");
});

test("double-clicking a topic action never inserts a floating topic", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { canvas, field } = await openMap(page);
  const first = canvas.locator('[data-topic-id="first"]');
  await first.click();
  const toolbar = canvas.getByRole("toolbar", { name: "More topic actions" });
  await toolbar.getByRole("button", { name: "Toggle task status" }).dblclick();
  await expect(first.getByRole("checkbox")).toBeChecked();
  await expect(canvas.getByRole("treeitem")).toHaveCount(2);
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(field).toHaveCount(0);
});

async function completeTaskAtSamePoint(page: Page, count: number) {
  const canvas = page.getByRole("application");
  const first = canvas.locator('[data-topic-id="first"]');
  await first.tap();
  await expect(first).toHaveAttribute("aria-selected", "true");
  const toolbar = canvas.getByRole("toolbar", { name: "More topic actions" });
  const toggle = toolbar.getByRole("button", { name: "Toggle task status" });
  const bounds = (await toggle.boundingBox())!;
  const tapTask = () => page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await tapTask();
  await expect(first.getByRole("checkbox")).toHaveAttribute("aria-checked", "false");
  await tapTask();
  await expect(canvas.getByRole("treeitem")).toHaveCount(count);
  await expect(first.getByRole("checkbox")).toBeChecked();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(canvas.locator(".ProseMirror[contenteditable=true]")).toHaveCount(0);
  return first;
}

for (const { structure, width, height, count } of [
  { structure: "mindmap", width: 1024, height: 840, count: 2 },
  { structure: "timeline", width: 1440, height: 900, count: 4 },
] as const) {
  test(`two taps at the same point enable and complete a task in a ${structure}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { canvas } = await openMap(page, structure);
    const first = await completeTaskAtSamePoint(page, count);
    await page.reload();
    await expect(first.getByRole("checkbox")).toBeChecked();
    await expect(canvas.getByRole("treeitem")).toHaveCount(count);
  });
}

test("a workspace timeline keeps the task under the finger with AI actions visible", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBlankEditor(page);
  const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles({
    name: "timeline.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(planDocument("timeline"))),
  });
  await confirmImport(dialog);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "AI quick actions" })).toBeVisible();
  await completeTaskAtSamePoint(page, 4);
});

test("editing a floating topic just above the dock keeps its text clear of the dock", async ({ page }) => {
  const { dock, field } = await openMap(page);
  const bounds = (await dock.boundingBox())!;
  await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y - 6);
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  const title = (await field.boundingBox())!;
  expect(title.y + title.height).toBeLessThanOrEqual(bounds.y);
});

test("editing an already visible topic leaves the camera in place", async ({ page }) => {
  const { canvas, field, camera } = await openMap(page);
  const root = canvas.locator('[data-topic-id="root"]');
  await root.click();
  const before = await camera();
  await page.keyboard.press("F2");
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport({ ratio: 1 });
  expect(await camera()).toEqual(before);
  await field.press("Escape");
  await expect(root).toBeFocused();
  expect(await camera()).toEqual(before);
});
