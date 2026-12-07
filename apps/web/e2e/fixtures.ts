import { expect, type Locator, type Page } from "@playwright/test";

export async function openFileDialog(page: Page, action: "Import" | "Export") {
  await page.getByRole("button", { name: action, exact: true }).click();
  return page.getByRole("dialog", { name: action + " map", exact: true });
}

export async function confirmImport(dialog: Locator, locale: "en" | "zh" = "en") {
  const label = locale === "zh" ? "确认替换并导入" : "Confirm & Import";
  await dialog.getByRole("button", { name: label, exact: true }).click();
}

export async function useLocalFixtures(page: Page, signedIn = false) {
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "" }));
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      return route.fulfill({ json: { user: signedIn ? { id: "mobile-test", email: "mobile@example.test" } : null, expiresAt: null } });
    }
    if (["/api/workspaces", "/api/workspaces/order", "/api/mindmaps", "/api/invites/inbox"].includes(url.pathname)) return route.fulfill({ json: [] });
    if (url.pathname === "/api/ai/config") {
      if (!signedIn) {
        return route.fulfill({ status: 401, json: { code: "AUTH_REQUIRED", error: "Please sign in to your Loomind account to use AI." } });
      }
      const tier = url.searchParams.get("tier");
      if (tier && tier !== "pro") {
        return route.fulfill({ status: 400, json: { code: "INVALID_TIER", error: "Only the signed-in Pro AI tier is supported." } });
      }
      return route.fulfill({ json: { tier: "pro", available: true, isMock: true, providerLabel: "Test fixture", modelLabel: "Test fixture", dailyLimit: 100, remainingToday: 100, requiresLogin: false } });
    }
    return route.fulfill({ status: 503, json: { error: "Offline fixture: cloud services are unavailable" } });
  });
}

export async function openBlankEditor(page: Page) {
  await useLocalFixtures(page, true);
  await page.goto("/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
}
