import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic, DEFAULT_THEME_CONFIG, THEME_ILLUSTRATION_IDS } from "@mindmap/core/model";
import { openFileDialog, useLocalFixtures } from "./fixtures.js";

async function openStudio(page: Page) {
  const more = page.getByRole("button", { name: "More actions", exact: true });
  if (await more.isVisible()) await more.click();
  await page.getByRole("button", { name: "Theme studio", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Theme studio", exact: true });
  await expect(dialog.locator(".lm-studio-viewport img")).toBeVisible();
  return dialog;
}

const sandboxDraft = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null"));

test("theme previews load and the journal illustration switch survives a sandbox reload", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const format = page.getByRole("button", { name: "Format", exact: true });
  await format.click();
  const gallery = page.getByRole("group", { name: "Theme presets" });
  const presets = gallery.getByRole("button");
  await expect(presets).toHaveCount(6);
  await expect.poll(() => gallery.locator("img").evaluateAll(images =>
    images.filter(image => image instanceof HTMLImageElement && image.naturalWidth > 0).length,
  )).toBe(6);
  const journal = gallery.getByRole("button", { name: "Soft Illustration" });
  await journal.click();
  await expect(journal).toHaveAttribute("aria-pressed", "true");
  const toggle = page.getByRole("switch", { name: "Show theme illustrations" });
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeInViewport();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null")?.theme?.showIllustrations,
  )).toBe(false);
  await page.reload();
  await format.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await page.getByRole("button", { name: "Close format panel" }).click();
  await expect(page.locator('[data-theme-illustration="sketchbook"]')).toBeVisible();
});

test("one illustrated preset supports mixed artwork, non-destructive preview and independent palette changes", async ({ page }, testInfo) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await page.getByRole("button", { name: "Templates", exact: true }).click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByRole("listitem")).toHaveCount(18);
  await expect(picker.locator(".lm-thumb-image")).toHaveCount(18);
  await picker.getByRole("searchbox").fill("Deep Space");
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await picker.getByRole("button", { name: /A Night of Stargazing/ }).click();
  await expect(page.locator('[data-theme-illustration="saturn"]')).toBeVisible();
  const before = await sandboxDraft(page);
  const dialog = await openStudio(page);
  const presets = dialog.getByRole("group", { name: "Theme presets" });
  await expect(presets.getByRole("button")).toHaveCount(7);
  await expect(presets.getByRole("button", { name: /Soft Illustration/ })).toHaveCount(1);
  await dialog.getByRole("tab", { name: "Artwork" }).click();
  const artwork = dialog.getByRole("group", { name: "Artwork", exact: true });
  await expect(artwork.locator(".lm-art-search span")).toHaveText(String(THEME_ILLUSTRATION_IDS.length));
  await expect(artwork.locator("button[aria-pressed]")).toHaveCount(48);
  await expect.poll(() => artwork.locator("img").evaluateAll(images => images.every(image =>
    image instanceof HTMLImageElement && image.naturalWidth > 0,
  ))).toBe(true);
  await dialog.locator('[data-art-topic="night-sky-0"]').tap();
  const selector = dialog.getByRole("combobox", { name: "Topic to illustrate" });
  await expect(selector).toHaveValue("night-sky-0");
  await expect(dialog.getByRole("button", { name: /Auto · Checklist/ })).toHaveAttribute("aria-pressed", "true");
  const search = artwork.getByRole("searchbox");
  await search.fill("no-such-artwork");
  await expect(artwork.getByRole("status")).toHaveText("No matching results");
  await search.fill("早餐");
  await expect(artwork.getByRole("button").first()).toHaveText("Coffee");
  await expect(artwork.getByRole("button", { name: "Waffle", exact: true })).toHaveCount(1);
  const coffee = artwork.getByRole("button", { name: "Coffee", exact: true });
  await coffee.click();
  await search.clear();
  await expect(artwork.locator("button[aria-pressed]")).toHaveCount(48);
  await expect(coffee).toHaveAttribute("aria-pressed", "true");
  const apply = dialog.getByRole("button", { name: "Apply theme" });
  await dialog.getByRole("button", { name: "Original" }).click();
  await expect(apply).toBeDisabled();
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(apply).toBeDisabled();
  await expect(coffee).toHaveAttribute("aria-pressed", "false");
  await coffee.click();
  await dialog.getByRole("button", { name: "Next topic" }).click();
  await dialog.getByRole("button", { name: "No art" }).click();
  await dialog.getByRole("tab", { name: "Customize" }).click();
  await dialog.getByRole("button", { name: "Alpine Mist", exact: true }).click();
  await expect(apply).toBeInViewport();
  expect(await sandboxDraft(page)).toEqual(before);
  await apply.click();
  await expect(page.locator('[data-theme-illustration="coffee"]')).toHaveCount(1);
  await expect(page.locator('[data-theme-illustration="moon"]')).toHaveCount(0);
  await expect(page.locator('[data-theme-illustration="saturn"]')).toHaveCount(1);
  await expect.poll(async () => (await sandboxDraft(page))?.theme.paletteId).toBe("alpine-mist");
  await page.reload();
  await expect(page.locator('[data-theme-illustration="coffee"]')).toBeVisible();
  await expect(page.locator('[data-theme-illustration="moon"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Format", exact: true }).click();
  const journal = page.getByRole("group", { name: "Theme presets" }).getByRole("button", { name: "Soft Illustration" });
  await expect(journal).toHaveAttribute("aria-pressed", "true");
  await expect(journal).toHaveAttribute("title", /Alpine Mist/);
  await page.getByRole("button", { name: "Close format panel" }).click();
  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Vector SVG/ }).click();
  const output = testInfo.outputPath("mixed-art.svg");
  await (await downloading).saveAs(output);
  const svg = await readFile(output, "utf8");
  expect(svg.match(/<use href="#theme-art-/g)).toHaveLength(6);
  expect(svg).toContain('id="theme-paper"');
  await page.keyboard.press("Escape");
  await openStudio(page);
  await dialog.getByRole("tab", { name: "Artwork" }).click();
  await selector.selectOption("night-sky-0");
  await dialog.getByRole("button", { name: /Auto · Checklist/ }).click();
  await apply.click();
  await expect(page.locator('[data-theme-illustration="checklist"]')).toHaveCount(1);
  await expect.poll(async () => (await sandboxDraft(page))?.sheets[0].rootTopic.children[0].illustrationId).toBeUndefined();
});

test("switches an existing training map to relevant art and edits only the tapped illustration", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 860 });
  const titles = ["每周课表", "四周有氧进阶", "全身力量动作", "冬季天气预案", "周末复盘与调档"];
  const root = createTopic("root", "冬季四周体能训练", { children: titles.map((title, index) => createTopic(`branch-${index}`, title)) });
  const doc = createDocument([createSheet("training", "Training", root)]);
  await page.addInitScript(draft => {
    if (!localStorage.getItem("loomind:sandbox-draft:v1")) localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(draft));
  }, doc);
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const dialog = await openStudio(page);
  const selector = dialog.getByRole("combobox", { name: "Topic to illustrate" });
  const apply = dialog.getByRole("button", { name: "Apply theme" });
  await dialog.getByRole("button", { name: /Soft Illustration/ }).click();
  await dialog.locator('[data-art-topic="branch-3"]').tap();
  await expect(selector).toHaveValue("branch-3");
  await expect(dialog.getByRole("button", { name: /Auto · Cloud with snow/ })).toHaveAttribute("aria-pressed", "true");
  await apply.click();
  const ids = ["fluent-person-lifting-weights", "calendar", "fluent-person-running", "fluent-flexed-biceps", "fluent-cloud-with-snow", "chart"];
  const topics = [root, ...root.children];
  for (const [index, id] of ids.entries()) {
    await expect(page.locator(`[data-topic-id="${topics[index].id}"] [data-theme-illustration="${id}"]`)).toBeVisible();
  }
  const openCardio = page.getByRole("button", { name: /Change illustration · 四周有氧进阶/ });
  await openCardio.tap();
  await expect(selector).toHaveValue("branch-1");
  const shoe = dialog.getByRole("button", { name: "Running shoe", exact: true });
  await expect(shoe).toBeInViewport();
  await shoe.click();
  await expect(shoe).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(openCardio.locator("img")).toHaveAttribute("data-theme-illustration", "fluent-person-running");
  await openCardio.press("Space");
  await expect(selector).toHaveValue("branch-1");
  await shoe.click();
  await apply.click();
  await expect.poll(async () => (await sandboxDraft(page))?.sheets[0].rootTopic.children[1].illustrationId).toBe("fluent-running-shoe");
  await page.reload();
  await expect(openCardio.locator("img")).toHaveAttribute("data-theme-illustration", "fluent-running-shoe");
  await expect(page.locator('[data-theme-illustration="fluent-flexed-biceps"]')).toBeVisible();
  await openCardio.press("Enter");
  await dialog.getByRole("button", { name: /Auto · Person running/ }).click();
  await apply.click();
  await expect(openCardio.locator("img")).toHaveAttribute("data-theme-illustration", "fluent-person-running");
  await expect(page.getByRole("application").getByRole("treeitem")).toHaveCount(6);
});

test("matches streamed journal hints and topic titles in a single generation request", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await useLocalFixtures(page, true);
  const title = "What makes us unique";
  const prompt = "Create an illustrated journal about how we inherit traits";
  let requests = 0;
  await page.route("**/api/ai/stream", route => {
    requests++;
    expect(route.request().postDataJSON()).toMatchObject({ intent: "generate_map", prompt });
    const root = { title, illustrationHint: "🧬" };
    const children = [
      { title: "Who studies it", illustrationHint: "👩🏽‍🔬", children: [{ title: "Lab protocols", illustrationHint: "🧪" }] },
      { title: "Data security" },
      { title: "Cognition", illustrationHint: "☕" },
    ];
    const events = [
      ["map_patch", { partial: { title, root } }],
      ["map_patch", { partial: { title, recommendedSkeleton: "illustrated-journal", root: { ...root, children } } }],
      ["done", { summary: "Journal fixture complete", appliedCount: 5 }],
    ];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("") });
  });
  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill(prompt);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Journal fixture complete", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("treeitem", { name: `${title}, level 1, 3 subtopics`, exact: true })).toBeVisible();
  await expect(page.locator("[data-theme-illustration]")).toHaveCount(4);
  for (const id of ["fluent-dna", "fluent-scientist", "fluent-shield", "fluent-brain"]) {
    await expect(page.locator(`[data-theme-illustration="${id}"]`)).toBeVisible();
  }
  expect(requests).toBe(1);
});

test("browses the local vector collection by category, searches in another language and restores the generated choice", async ({ page }) => {
  const root = createTopic("root", "世代相传", { illustrationHint: "fluent-dna", children: [createTopic("child", "人工智能学习计划")] });
  const doc = createDocument([createSheet("sheet", "Science", root)], { ...DEFAULT_THEME_CONFIG, skeletonId: "illustrated-journal" });
  await page.addInitScript(draft => {
    if (!localStorage.getItem("loomind:sandbox-draft:v1")) localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(draft));
  }, doc);
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await expect(page.locator('[data-theme-illustration="fluent-dna"]')).toBeVisible();
  await expect(page.locator('[data-theme-illustration="fluent-robot"]')).toBeVisible();
  const dialog = await openStudio(page);
  const art = dialog.getByRole("group", { name: "Artwork", exact: true });
  await dialog.getByRole("tab", { name: "Artwork" }).click();
  const category = art.getByRole("combobox", { name: "Artwork category" });
  await category.selectOption("animals-nature");
  await expect(art.locator("img")).toHaveCount(48);
  await art.getByRole("button", { name: /Show more/ }).click();
  await expect(art.locator("img")).toHaveCount(96);
  await art.getByRole("searchbox").fill("熊猫");
  await art.getByRole("button", { name: "Panda", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply theme" }).click();
  await expect.poll(async () => (await sandboxDraft(page)).sheets[0].rootTopic.illustrationId).toBe("fluent-panda");
  await page.reload();
  await expect(page.locator('[data-theme-illustration="fluent-panda"]')).toBeVisible();
  await page.locator('[data-theme-illustration="fluent-panda"]').tap();
  await expect(dialog.getByRole("tab", { name: "Artwork" })).toHaveAttribute("aria-selected", "true");
  await expect(art.getByRole("button", { name: "Panda", exact: true })).toHaveAttribute("aria-pressed", "true");
  await art.getByRole("searchbox").fill("🧬");
  await expect(art.getByRole("button")).toHaveCount(1);
  await expect(art.getByRole("button")).toHaveText("DNA");
  await dialog.getByRole("button", { name: "Auto · DNA" }).click();
  await dialog.getByRole("button", { name: "Apply theme" }).click();
  await expect(page.locator('[data-theme-illustration="fluent-dna"]')).toBeVisible();
  await expect.poll(async () => (await sandboxDraft(page)).sheets[0].rootTopic.illustrationId).toBeUndefined();
  await page.getByRole("button", { name: /Change illustration · 世代相传/ }).tap();
  await dialog.getByRole("button", { name: "No art" }).click();
  await dialog.getByRole("button", { name: "Apply theme" }).click();
  await expect(page.locator('[data-theme-illustration="fluent-dna"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Format", exact: true }).click();
  await page.getByRole("button", { name: "Artwork", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "No art" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Auto · DNA" }).click();
  await dialog.getByRole("button", { name: "Apply theme" }).click();
  await expect(page.locator('[data-theme-illustration="fluent-dna"]')).toBeVisible();
});

test.describe("journal template on desktop", () => {
  test.use({ viewport: { width: 1600, height: 900 }, isMobile: false, hasTouch: false });

  test("Chinese template search accepts both style names and the artwork tab uses the new one", async ({ page }) => {
    await useLocalFixtures(page);
    await page.addInitScript(() => localStorage.setItem("loomind-locale", "zh"));
    await page.goto("/sandbox");
    await page.getByRole("button", { name: "模板", exact: true }).click();
    const picker = page.getByRole("dialog");
    for (const query of ["轻彩插画", "插画手账"]) {
      await picker.getByRole("searchbox").fill(query);
      await expect(picker.getByRole("listitem")).toHaveCount(3);
      await expect(picker.getByText(/^轻彩插画 · /)).toHaveCount(3);
    }
    await expect(picker.getByRole("button", { name: /我的年度手账/ })).toBeVisible();
    await picker.getByRole("button", { name: "关闭", exact: true }).click();
    await page.getByRole("button", { name: "主题工坊", exact: true }).click();
    const studio = page.getByRole("dialog", { name: "主题工坊" });
    await studio.getByRole("tab", { name: "插画库" }).click();
    await studio.getByRole("button", { name: "启用轻彩插画，保留当前配色" }).click();
    await expect(studio.getByText("轻彩插画 · 工作区", { exact: true })).toBeVisible();
  });

  test("saves only the theme, cancels cleanly and undoes a multi-sheet mix plus artwork in one step", async ({ page }) => {
    const original = createDocument([createSheet("left", "Planning"), createSheet("right", "Research")]);
    await page.addInitScript(doc => localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(doc)), original);
    await useLocalFixtures(page);
    await page.goto("/sandbox");
    await expect(page.getByRole("application")).toBeVisible();
    const dialog = await openStudio(page);
    await dialog.getByRole("tab", { name: "Artwork" }).click();
    await dialog.getByRole("button", { name: /Use Soft Illustration/ }).click();
    await expect(dialog.getByText("Soft Illustration · Workspace", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Rocket", exact: true }).click();
    await dialog.getByRole("tab", { name: "Customize" }).click();
    await dialog.getByLabel("Canvas color").fill("#112233");
    await dialog.getByLabel("Branch color 1", { exact: true }).fill("#aabbcc");
    await dialog.getByRole("button", { name: "Save on this device" }).click();
    await expect(dialog.getByRole("button", { name: "Remove from saved" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await sandboxDraft(page)).toEqual(original);
    await openStudio(page);
    await dialog.getByRole("button", { name: "Saved", exact: true }).click();
    await dialog.getByRole("button", { name: /Soft Illustration/ }).click();
    await dialog.getByRole("tab", { name: "Artwork" }).click();
    await expect(dialog.getByRole("button", { name: "Rocket", exact: true })).toHaveAttribute("aria-pressed", "false");
    await dialog.getByRole("button", { name: "Rocket", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "Apply to all sheets" }).check();
    await dialog.getByRole("button", { name: "Apply theme" }).click();
    await expect.poll(async () => (await sandboxDraft(page)).theme.canvasColor).toBe("#112233FF");
    const result = await sandboxDraft(page);
    expect(result.theme.branchColors[0]).toBe("#AABBCCFF");
    expect(result.sheets[0].rootTopic.illustrationId).toBe("rocket");
    expect(result.sheets[1]).toEqual(original.sheets[1]);
    await page.keyboard.press("Control+z");
    await expect.poll(() => sandboxDraft(page)).toEqual(original);
    await expect(page.locator("img[data-theme-illustration]")).toHaveCount(0);
  });

  test("a command-palette preset can be undone without replacing the template", async ({ page }) => {
    await useLocalFixtures(page);
    await page.goto("/sandbox");
    await page.getByRole("button", { name: "Templates", exact: true }).click();
    await page.getByRole("listitem").filter({ hasText: "My Year in Moments" }).click();
    const art = page.locator("img[data-theme-illustration]");
    await expect(art).toHaveCount(7);
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox").fill("Illustrated Journal");
    await expect(page.getByRole("option", { name: /^Soft Illustration · / })).toBeVisible();
    await page.getByRole("combobox").fill("Organic Map");
    await page.getByRole("option", { name: /^Organic Map · Workspace/ }).click();
    await expect(art).toHaveCount(0);
    await expect(page.getByRole("application").getByText("这一年的小事", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("Control+z");
    await expect(art).toHaveCount(7);
    await expect.poll(() => art.evaluateAll(images => images.every(image =>
      image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
    ))).toBe(true);
  });
});

test("the sandbox localizes a fresh template without translating the current map", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  const root = canvas.getByRole("treeitem", { name: /^Central Topic/ });
  await expect(root).toBeVisible();
  await expect(canvas.getByRole("treeitem", { name: /^Key insights/ })).toBeVisible();
  await page.getByRole("button", { name: "Switch language" }).click();
  await page.getByRole("menuitemradio", { name: /简体中文/ }).click();
  await expect(root).toBeVisible();
  await page.getByRole("button", { name: "重置画布", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "重置画布", exact: true }).click();
  await expect(canvas.getByRole("treeitem", { name: /^中心主题/ })).toBeVisible();
  await expect(canvas.getByRole("treeitem", { name: /^关键洞察/ })).toBeVisible();
});
