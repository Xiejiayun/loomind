import { expect, test, type Page } from "@playwright/test";
import type { MindmapStructure } from "@mindmap/core";
import { useLocalFixtures } from "./fixtures.js";

const cases = [
  {
    structure: "timeline",
    prompt: "Map Monet's artistic evolution",
    title: "Monet: artistic evolution",
    children: [
      { title: "1866 Early works", children: [{ title: "Women in the Garden" }] },
      { title: "1872 Impressionism", children: [{ title: "Impression, Sunrise" }] },
      { title: "1890 Series", children: [{ title: "Haystacks" }] },
      { title: "1914 Water Lilies", children: [{ title: "Large decorations" }] },
    ],
  },
  {
    structure: "treeTable",
    prompt: "Compare Monet masterpieces by year and motif",
    title: "Monet masterpieces",
    children: [
      { title: "Impression, Sunrise", properties: [{ key: "Year", value: "1872" }, { key: "Motif", value: "Harbor" }] },
      { title: "Haystacks", properties: [{ key: "Year", value: "1890–1891" }, { key: "Motif", value: "Harvest" }] },
      { title: "Rouen Cathedral", properties: [{ key: "Year", value: "1892–1894" }, { key: "Motif", value: "Facade" }] },
    ],
  },
  {
    structure: "brace",
    prompt: "Break down the elements of a painting",
    title: "Elements of a painting",
    children: [
      { title: "Color", children: [{ title: "Warm and cool hues" }] },
      { title: "Light", children: [{ title: "Highlights and shadows" }] },
      { title: "Composition", children: [{ title: "Focal point" }] },
    ],
  },
] as const;

test.use({ isMobile: false, hasTouch: false, viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await useLocalFixtures(page, true);
});

async function savedStructure(page: Page, title: string) {
  return page.evaluate((mapTitle) => new Promise<string | null>((resolve, reject) => {
    const open = indexedDB.open("loomind-db", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const read = db.transaction("docs", "readonly").objectStore("docs").getAll();
      read.onerror = () => { db.close(); reject(read.error); };
      read.onsuccess = () => {
        const draft = read.result.find((row) => row.kind === "draft" && row.document?.sheets?.[0]?.title === mapTitle);
        db.close();
        resolve(draft?.document.sheets[0].structure ?? null);
      };
    };
  }), title);
}

async function generateFixture(page: Page, fixture: typeof cases[number], prompt: string = fixture.prompt, modelStructure: MindmapStructure = fixture.structure) {
  await page.route("**/api/ai/stream", (route) => {
    const request = route.request().postDataJSON();
    expect(request).toMatchObject({ intent: "generate_map", prompt });
    expect(request.userIntentHints?.structure).toBeUndefined();
    const spec = {
      topic: fixture.title,
      goalSummary: "Organize the supplied topic",
      inputKind: "topic_seed",
      goalArchetype: "knowledge_study",
      recommendedStructure: "mindmap",
      granularity: "standard",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "none",
      constraints: {},
      ambiguity: { score: 0.1, assumptions: [] },
    };
    // The automatic router's generic suggestion must not lock the final layout.
    // This fixture tests applying and saving the model's choice, not live inference.
    const events = [
      ["intent_spec", { spec }],
      ["map_patch", { partial: { title: fixture.title, root: { title: fixture.title } } }],
      ["map_patch", { partial: { title: fixture.title, recommendedStructure: modelStructure, root: { title: fixture.title, children: fixture.children } } }],
      ["done", { summary: "Layout fixture complete", appliedCount: fixture.children.length + 1 }],
    ];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("") });
  });

  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill(prompt);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await expect(chat.getByText("Layout fixture complete", { exact: true }).first()).toBeVisible();
  await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
  await expect(chat).toBeHidden();
  const canvas = page.getByRole("application");
  await expect(canvas.getByRole("treeitem", { name: fixture.title + ", level 1" })).toBeVisible();
  return canvas;
}

async function assertRenderedLayout(page: Page, structure: MindmapStructure, branchCount: number) {
  const canvas = page.getByRole("application");
  const branches = canvas.locator('[role="treeitem"][aria-level="2"]');
  await expect(branches).toHaveCount(branchCount);
  if (structure === "treeTable") {
    await expect(canvas.locator('[data-layer="tree-table"]')).toBeVisible();
    await expect(canvas.locator('[data-table-header]').filter({ hasText: "Year" })).toHaveCount(1);
    await expect(canvas.locator('[data-table-header]').filter({ hasText: "Motif" })).toHaveCount(1);
    await expect(canvas.locator('[data-table-cell]')).toHaveCount(branchCount * 2);
  } else {
    await expect(canvas.locator('[data-layer="tree-table"]')).toHaveCount(0);
    await expect.poll(() => canvas.evaluate((element, expected) => {
      const root = element.querySelector('[aria-level="1"]')!.getBoundingClientRect();
      const rows = [...element.querySelectorAll('[aria-level="2"]')].map((node) => node.getBoundingClientRect());
      if (expected === "timeline") return rows.every((box, index) => index === 0 || box.x > rows[index - 1].x);
      return rows.every((box) => box.left > root.right);
    }, structure)).toBe(true);
  }
  // Distinct topic cards stay legible in the chosen layout, with no overlapping boxes.
  await expect.poll(() => canvas.locator('[role="treeitem"]').evaluateAll((nodes) => {
    const boxes = nodes.map((node) => node.getBoundingClientRect());
    return boxes.some((a, i) => boxes.slice(i + 1).some((b) =>
      a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1));
  })).toBe(false);
}

for (const fixture of cases) {
  test(`automatic generation applies and saves ${fixture.structure} based on the generated content`, async ({ page }, testInfo) => {
    const canvas = await generateFixture(page, fixture);
    await assertRenderedLayout(page, fixture.structure, fixture.children.length);
    await expect.poll(() => savedStructure(page, fixture.title)).toBe(fixture.structure);
    const screenshot = testInfo.outputPath(`${fixture.structure}.png`);
    await canvas.screenshot({ path: screenshot, animations: "disabled" });
    await testInfo.attach(`${fixture.structure} canvas`, { path: screenshot, contentType: "image/png" });
  });
}

test("an explicit timeline request survives a conflicting generic model recommendation", async ({ page }) => {
  const fixture = cases[0];
  await generateFixture(page, fixture, "Use a timeline to show Monet's artistic evolution", "mindmap");
  await assertRenderedLayout(page, "timeline", fixture.children.length);
  await expect.poll(() => savedStructure(page, fixture.title)).toBe("timeline");
});
