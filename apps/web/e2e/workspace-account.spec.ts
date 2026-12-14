import { expect } from "@playwright/test";
import { SUPPORTED_LOCALES } from "@mindmap/core/i18n";
import { cloudBrowser, test } from "./cloud-worker.js";
import { openAccountSettings, useWorkspaceFixtures } from "./fixtures.js";

test.use(cloudBrowser);

test("desktop separates map navigation from the account disclosure and keeps sign-out errors actionable", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await useWorkspaceFixtures(page);
  await page.route("**/api/mindmaps/trash*", route => route.fulfill({ json: [] }));
  await page.goto("/app");
  const sidebar = page.getByRole("complementary", { name: "Workspace sidebar" });
  const navigation = sidebar.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation.locator("a, button")).toHaveText([/Search/, /New/, /Notifications/]);
  const library = sidebar.getByRole("region", { name: "Mind map library" });
  const trash = library.getByRole("link", { name: "Trash", exact: true });
  await trash.click();
  await expect(page).toHaveURL(/\/app\/trash$/);
  await expect(trash).toHaveAttribute("aria-current", "page");
  await expect(library.locator(".lm-space-row.is-selected")).toHaveCount(0);

  const account = sidebar.getByRole("button", { name: /mobile Account settings$/ });
  await expect(account).toHaveAttribute("aria-expanded", "false");
  await account.press("Enter");
  const settings = sidebar.getByRole("region", { name: "Account settings" });
  await expect(settings.getByText("mobile@example.test")).toBeVisible();
  await expect(account).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(settings.getByRole("button", { name: "Close", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await expect(settings).toBeHidden();
  await account.click();
  await account.click();
  await expect(settings).toBeHidden();
  await account.click();
  await library.getByText("Maps", { exact: true }).click();
  await expect(settings).toBeHidden();

  await account.click();
  const signOut = settings.getByRole("button", { name: "Sign out" });
  await signOut.click();
  await expect(settings.getByRole("alert")).toHaveText("Offline fixture: cloud services are unavailable");
  await expect(signOut).toBeEnabled();
});

test("a short phone screen keeps all preferences reachable and remembers language and system appearance", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 360 });
  await page.emulateMedia({ colorScheme: "light" });
  await useWorkspaceFixtures(page);
  await page.goto("/app");
  await page.getByRole("button", { name: "Open sidebar" }).tap();
  const settings = await openAccountSettings(page);
  await expect(settings).toBeInViewport({ ratio: 1 });
  const signOut = settings.getByRole("button", { name: "Sign out" });
  await signOut.scrollIntoViewIfNeeded();
  await expect(signOut).toBeInViewport({ ratio: 1 });
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-ui-theme", "dark");
  await settings.getByRole("combobox", { name: "Appearance" }).selectOption("system");
  await expect(html).toHaveAttribute("data-ui-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(html).toHaveAttribute("data-ui-theme", "dark");
  const language = settings.getByRole("combobox", { name: "Language" });
  await expect(language.getByRole("option")).toHaveCount(SUPPORTED_LOCALES.length);
  await language.selectOption("zh");
  await expect(page.getByRole("region", { name: "账号设置" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "打开侧栏" }).tap();
  await page.getByRole("button", { name: /账号设置$/ }).tap();
  await expect(page.getByRole("combobox", { name: "外观" })).toHaveValue("system");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(html).toHaveAttribute("data-ui-theme", "light");
});

test("phone account details load on demand, respect journal consent and return focus outside the closed drawer", async ({ cloud, context }) => {
  const page = await cloud.openPage(context, "account-settings");
  const details: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/account/entitlements" || path === "/api/tokens") details.push(path);
  });
  await page.goto(`${cloud.origin}/app`);
  const opener = page.getByRole("button", { name: "Open sidebar", exact: true });
  const sidebar = page.locator("#lm-workspace-sidebar");
  await opener.tap();
  const settings = await openAccountSettings(page);
  const journal = settings.getByRole("button", { name: "Local task journal", exact: true });
  await expect(journal).toHaveAccessibleDescription("This device only Off");
  expect(details).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(sidebar.getByRole("button", { name: /Account settings$/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();

  for (const [action, title, content] of [
    ["Plan & Usage", "Plan & Quota Usage", "Daily AI Quota"],
    ["MCP / Agent", "Connect AI Agents via MCP", "No API tokens yet."],
    ["Local task journal", "Local task journal", "Record pilot events on this device"],
  ] as const) {
    await opener.tap();
    await openAccountSettings(page);
    await settings.getByRole("button", { name: action, exact: true }).tap();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog.getByText(content)).toBeVisible();
    await expect(sidebar).toBeHidden();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (action === "Local task journal") {
      const consent = dialog.getByRole("checkbox", { name: content });
      await expect(consent).toBeEnabled();
      await expect(consent).not.toBeChecked();
      await consent.tap();
      await expect(consent).toBeChecked();
      await expect(consent).toBeEnabled();
    }
    await dialog.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(opener).toBeFocused();
  }
  expect(details).toEqual(["/api/account/entitlements", "/api/tokens"]);
  await opener.tap();
  await openAccountSettings(page);
  await expect(journal).toHaveAccessibleDescription("This device only On");
});
