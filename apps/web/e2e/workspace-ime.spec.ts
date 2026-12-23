import { expect, test, type Locator } from "@playwright/test";
import { useWorkspaceFixtures } from "./fixtures.js";

type ImeKey = Pick<KeyboardEventInit, "key" | "keyCode" | "isComposing" | "ctrlKey" | "metaKey" | "shiftKey">;

async function expectImeKey(field: Locator, init: ImeKey) {
  const available = await field.evaluate((target, key) => target.dispatchEvent(new KeyboardEvent("keydown", {
    ...key, bubbles: true, cancelable: true,
  })), init);
  expect(available, `${init.key} must stay available to the IME`).toBe(true);
  await expect(field).toBeFocused();
}

test.beforeEach(async ({ page }) => {
  await useWorkspaceFixtures(page);
  await page.route("**/api/knowledge/search?*", route => route.fulfill({ json: { results: [] } }));
  await page.goto("/app");
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
});

for (const surface of ["home", "palette"]) {
  test(`${surface} waits for explicit confirmation after IME Enter before starting AI`, async ({ page }) => {
    const requests: string[] = [];
    await page.route("**/api/mindmaps/*/ai-chat", route => route.fulfill({ json: { messages: [] } }));
    await page.route("**/api/ai/stream", route => {
      requests.push(route.request().method());
      return route.fulfill({ contentType: "text/event-stream", body: 'event: done\ndata: {"summary":"Local fixture only","appliedCount":0}\n\n' });
    });
    const home = surface === "home";
    if (!home) await page.keyboard.press("Control+k");
    const field = home ? page.locator("#lm-home-prompt") : page.getByRole("dialog", { name: "Global command palette" }).getByRole("combobox");
    await field.fill("预算");
    if (!home) await expect(field).toHaveAttribute("aria-activedescendant", "lm-cmdk-opt-ai-create");
    await expectImeKey(field, { key: "Enter", keyCode: 229, ctrlKey: home });
    await expectImeKey(field, { key: "Enter", isComposing: true, metaKey: home });
    await expect(field).toHaveValue("预算");
    await expect(page).toHaveURL("/app");
    expect(requests).toEqual([]);

    const chatWrite = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/ai-chat"));
    await field.press(home ? "Control+Enter" : "Enter");
    await expect(page).toHaveURL(/\/app\/mindmaps\//);
    await expect(page.getByRole("application")).toBeVisible();
    expect((await chatWrite).request().postDataJSON().messages[0]).toMatchObject({ role: "user", content: "预算" });
    expect(requests).toEqual(["POST"]);
  });
}

test("IME navigation and cancellation leave the workspace search and its selected action intact", async ({ page }) => {
  const prompt = page.locator("#lm-home-prompt");
  await prompt.fill("草稿");
  await expectImeKey(prompt, { key: "k", isComposing: true, ctrlKey: true });
  await prompt.press("Control+k");
  const search = page.getByRole("dialog", { name: "Global command palette" }).getByRole("combobox");
  await search.fill("预算");
  await expectImeKey(search, { key: "ArrowDown", keyCode: 229 });
  await expectImeKey(search, { key: "Tab", shiftKey: true, isComposing: true });
  await expectImeKey(search, { key: "k", keyCode: 229, metaKey: true });
  await expectImeKey(search, { key: "Escape", isComposing: true });
  await expectImeKey(search, { key: "Escape", keyCode: 229 });
  await expect(search).toHaveValue("预算");
  await expect(search).toHaveAttribute("aria-activedescendant", "lm-cmdk-opt-ai-create");
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(prompt).toHaveValue("草稿");
});

test("the mobile drawer leaves Escape to the IME before accepting a normal Escape", async ({ page }) => {
  await page.getByRole("button", { name: "Open sidebar" }).tap();
  const drawer = page.locator("#lm-workspace-sidebar");
  const close = drawer.getByRole("button", { name: "Close sidebar" });
  await expect(close).toBeFocused();
  await expectImeKey(close, { key: "Escape", keyCode: 229 });
  await close.press("Escape");
  await expect(drawer).toBeHidden();
});
