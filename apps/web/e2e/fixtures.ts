import { expect, type Locator, type Page } from "@playwright/test";
import type { MindmapSummary } from "../src/drafts/shared.js";
import type { WorkspaceSummary } from "../src/workspace-groups.js";

export async function openAccountSettings(page: Page) {
  const sidebar = page.locator("#lm-workspace-sidebar");
  await sidebar.getByRole("button", { name: /Account settings$/ }).click();
  return sidebar.getByRole("region", { name: "Account settings", exact: true });
}

export async function openRecentMapFromSettings(page: Page, id: string) {
  await page.keyboard.press("Escape");
  const closeDrawer = page.locator("#lm-workspace-sidebar .lm-mobile-close");
  if (await closeDrawer.isVisible()) await closeDrawer.click();
  await page.locator(`.lm-recent-card a[href="/app/mindmaps/${id}"]`).click();
  await expect(page.getByRole("application")).toBeVisible();
}

export async function openFileDialog(page: Page, action: "Import" | "Export") {
  await page.getByRole("button", { name: action, exact: true }).click();
  return page.getByRole("dialog", { name: action + " map", exact: true });
}

export async function createEditorInviteLink(page: Page) {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const sharing = page.getByRole("dialog", { name: "Share Mind Map" });
  await sharing.getByRole("button", { name: /^Can edit/i }).click();
  await sharing.getByRole("button", { name: "Create Invite Link" }).click();
  const invite = await sharing.locator("#lm-share-url").inputValue();
  await sharing.getByRole("button", { name: "Close" }).click();
  return invite;
}

export async function confirmImport(dialog: Locator, locale: "en" | "zh" = "en") {
  const label = locale === "zh" ? "确认替换并导入" : "Confirm & Import";
  await dialog.getByRole("button", { name: label, exact: true }).click();
}

export async function expectTappableMap(canvas: Locator, expectedTopics: number) {
  const root = canvas.getByRole("treeitem", { level: 1 });
  await expect(root).toBeVisible();
  await expect.poll(() => root.evaluate(topic => {
    const box = topic.getBoundingClientRect();
    const view = topic.closest('[role="application"]')!.getBoundingClientRect();
    return Math.min(
      box.left - Math.max(0, view.left), Math.min(innerWidth, view.right) - box.right,
      box.top - Math.max(0, view.top), Math.min(innerHeight, view.bottom) - box.bottom,
    );
  })).toBeGreaterThanOrEqual(0);
  await expect.poll(() => canvas.getByRole("treeitem").evaluateAll(topics => ({
    count: topics.length,
    blocked: topics.filter(topic => {
      const box = topic.getBoundingClientRect();
      return !topic.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }).map(topic => topic.getAttribute("aria-label")),
  }))).toEqual({ count: expectedTopics, blocked: [] });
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

export async function useWorkspaceFixtures(page: Page, workspace: {
  maps?: MindmapSummary[];
  workspaces?: WorkspaceSummary[];
  order?: string[];
} = {}) {
  await useLocalFixtures(page, true);
  await page.route("**/api/workspace/bootstrap", route => route.fulfill({
    json: { maps: [], workspaces: [], order: [], inboxInvites: [], ...workspace },
  }));
}

export async function openBlankEditor(page: Page) {
  await useLocalFixtures(page, true);
  await page.goto("/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
}
