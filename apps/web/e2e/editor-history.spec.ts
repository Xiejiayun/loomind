import { expect } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";
import { useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

for (const surface of ["sandbox", "workspace"]) {
  test(`${surface} preserves the focused title through Back and Forward but not a canceled edit`, async ({ page }) => {
    const home = surface === "sandbox" ? "/" : "/app";
    if (surface === "sandbox") await useLocalFixtures(page);
    else await useWorkspaceFixtures(page);
    await page.goto(home);
    if (surface === "sandbox") await page.locator('a[href="/sandbox"]:visible').first().click();
    else await page.getByRole("button", { name: "Create blank map", exact: true }).click();

    const canvas = page.getByRole("application");
    const topic = canvas.getByRole("treeitem").first();
    await expect(topic).toBeVisible();
    const mapUrl = page.url();
    const field = topic.locator(".ProseMirror[contenteditable=true]");
    const title = `Keep this ${surface} title`;
    const reopen = async () => {
      await page.goBack();
      await expect(page).toHaveURL(home);
      await expect(canvas).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL(mapUrl);
      await expect(topic.locator("[data-topic-title] strong")).toHaveText(title);
    };

    await topic.dblclick();
    await expect(field).toBeFocused();
    await field.fill(title);
    await field.selectText();
    await topic.getByRole("button", { name: "Bold", exact: true }).click();
    await expect(field.locator("strong")).toHaveText(title);
    await expect(field).toBeFocused();
    await reopen();

    await topic.dblclick();
    await expect(field).toBeFocused();
    await field.fill("Discarded edit");
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await reopen();
  });
}

test("hash navigation keeps a sheet rename active until Back leaves the sandbox", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/");
  await page.locator('a[href="/sandbox"]:visible').first().click();
  const sheet = page.getByRole("tablist", { name: "Sheets" }).getByRole("tab", { selected: true });
  await sheet.dblclick();
  const name = sheet.getByRole("textbox");
  await name.fill("Planning");
  await page.evaluate(() => { location.hash = "section"; });
  await expect(page).toHaveURL("/sandbox#section");
  await expect(name).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL("/sandbox");
  await expect(name).toBeFocused();
  await name.fill("Planning draft");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(sheet).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL("/sandbox");
  await expect(sheet).toHaveText("Planning draft");
});

test.describe("synced workspace", () => {
  test.use({ ...cloudBrowser, viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

  test("an outline note still in focus on Back reaches the Worker after Forward", async ({ cloud, context }) => {
    const owner = "history-editor";
    const page = await cloud.openPage(context, owner);
    const home = `${cloud.origin}/app`;
    await page.goto(home);
    await page.getByRole("button", { name: "Create blank map", exact: true }).click();
    const synced = page.getByRole("button", { name: "Synced", exact: true });
    await expect(synced).toBeVisible();
    const mapUrl = page.url();
    const outline = page.getByRole("tree", { name: "Outline", exact: true });
    const openNote = async () => {
      await page.getByRole("button", { name: "Outline", exact: true }).click();
      await outline.getByRole("button", { name: "Toggle / edit note" }).click();
    };
    await openNote();
    const note = outline.locator("textarea");
    const text = "Field notes before leaving";
    await note.fill(text);
    await expect(note).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(home);
    await expect(page.getByRole("application")).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(mapUrl);
    await openNote();
    await expect(note).toHaveValue(text);
    await expect(synced).toBeVisible();
    const response = await page.request.get(mapUrl.replace("/app/", "/api/"), { headers: { "X-Loomind-Owner": owner } });
    expect(response.status()).toBe(200);
    expect((await response.json()).document.sheets[0].rootTopic.note.text).toBe(text);
  });
});
