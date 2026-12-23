import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic, type MindmapTopic } from "@mindmap/core/model";
import { useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1100, height: 800 } });

const href = { kind: "topic", target: "result", label: "Open reference" } as const;

function foldedReference(depth: number) {
  let branch = createTopic("result", "Linked result");
  for (let level = 0; level < depth; level++) {
    branch = createTopic(`step-${level}`, `Research milestone ${level}`, { children: [branch] });
  }
  return createTopic("notes", "Research notes", { collapsed: true, children: [branch] });
}

async function openSandbox(page: Page, root: MindmapTopic) {
  await useLocalFixtures(page);
  const draft = createDocument([createSheet("plan", "Plan", root)]);
  await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), draft);
  await page.goto("/sandbox");
  return page.getByRole("application");
}

async function followReference(page: Page) {
  const canvas = page.getByRole("application");
  const target = canvas.locator('[data-topic-id="result"]');
  const link = canvas.getByRole("button", { name: href.label });
  await expect(link).toBeVisible();
  await expect(target).toHaveCount(0);
  await link.click();
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(target).toBeInViewport({ ratio: 0.99 });
}

for (const inside of [true, false]) {
  test(`a link ${inside ? "inside" : "outside"} the drilled branch reveals the folded target without opening unrelated branches`, async ({ page }) => {
    const source = createTopic("source", "Source", {
      href, children: [inside ? foldedReference(10) : createTopic("aside", "Aside")],
    });
    const root = createTopic("root", "Plan", { children: [
      source,
      ...(inside ? [] : [foldedReference(0)]),
      createTopic("other", "Other", { collapsed: true, children: [createTopic("extra", "Keep folded")] }),
    ] });
    const canvas = await openSandbox(page, root);
    const back = canvas.getByRole("button", { name: "Back to full map" });
    await canvas.locator('[data-topic-id="source"]').click();
    await page.keyboard.press("F6");
    await expect(back).toBeVisible();
    await followReference(page);
    await expect(back).toHaveCount(inside ? 1 : 0);
    await expect(canvas.locator('[data-topic-id="extra"]')).toHaveCount(0);
  });
}

test("a topic link keeps the current camera when the target is already visible", async ({ page }) => {
  const canvas = await openSandbox(page, createTopic("root", "Plan", {
    href, children: [createTopic("result", "Nearby")],
  }));
  const target = canvas.locator('[data-topic-id="result"]');
  await expect(target).toBeInViewport({ ratio: 0.99 });
  const before = await target.boundingBox();
  await canvas.getByRole("button", { name: href.label }).click();
  await expect(target).toHaveAttribute("aria-selected", "true");
  expect(await target.boundingBox()).toEqual(before);
});

test("a read-only topic link reveals a distant destination after switching sheets without writing", async ({ page }) => {
  const id = crypto.randomUUID();
  const document = createDocument([
    createSheet("cover", "Cover", createTopic("intro", "Introduction", { href })),
    createSheet("research", "Research", createTopic("root", "Research", { children: [foldedReference(22)] })),
  ]);
  await useWorkspaceFixtures(page, {
    maps: [{ id, title: "Research", access: "viewer", workspaceId: null, updatedAt: "2026-01-01T00:00:00Z" }],
  });
  const methods: string[] = [];
  await page.route(`**/api/mindmaps/${id}`, route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { revision: 1, document } });
  });
  await page.goto(`/app/mindmaps/${id}`);
  await followReference(page);
  await expect(page.getByRole("tab", { selected: true })).toHaveText("Research");
  expect(methods).toEqual(["GET"]);
});
