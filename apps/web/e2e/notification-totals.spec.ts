import { expect, test, type Page } from "@playwright/test";
import { useEditableMapFixture } from "./editable-map-fixture.js";
import { useWorkspaceFixtures } from "./fixtures.js";

const feedUrl = "**/api/notifications?limit=40";
const readUrl = "**/api/notifications/read";
const notification = { author: "teammate@example.test", createdAt: "2026-12-02T08:00:00Z", read: false };

async function openInbox(page: Page, total: number) {
  await page.goto("/app");
  await page.getByRole("button", { name: "Open sidebar" }).click();
  const sidebar = page.locator("#lm-workspace-sidebar");
  const badge = sidebar.getByTestId("notifications-unread-badge");
  await expect(badge).toHaveText(String(total));
  await sidebar.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.locator(".lm-notification-row")).toHaveCount(40);
  return badge;
}

for (const status of [200, 503]) {
  test(`opening a notification keeps global unread totals until the write is confirmed (${status})`, async ({ page }) => {
    const map = await useEditableMapFixture(page, "Planning");
    const sheet = map.document.sheets[0];
    const comments = `**/api/mindmaps/${map.id}/comments`;
    await page.route(`${comments}/1`, route => route.fulfill({ json: {
      access: "owner", viewersCanComment: true, nextCursor: null, replies: [],
      thread: {
        id: 1, author: notification.author, createdAt: notification.createdAt, body: "Feedback 0",
        sheetId: sheet.id, topicId: sheet.rootTopic.id, topicTitle: map.title, resolvedAt: null, resolvedBy: null,
      },
    } }));
    await page.route(`${comments}/read`, route => route.fulfill({
      status, json: status === 200 ? { read: true } : { error: "Discussion receipt failed" },
    }));
    const mentions = Array.from({ length: 47 }, (_, index) => ({
      ...notification, kind: "mention", id: `mention:${index}`, threadId: index + 1,
      mapId: index === 0 || index >= 45 ? map.id : crypto.randomUUID(), excerpt: `Feedback ${index}`,
    }));
    let acknowledged = false;
    await page.route(feedUrl, route => {
      const unread = mentions.filter(item => !acknowledged || item.mapId !== map.id);
      return route.fulfill({ json: {
        items: unread.slice(0, 40), unreadCount: unread.length, unreadMentions: unread.length, unreadReviews: 0, pendingInvites: 0,
      } });
    });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(readUrl, async route => {
      await pending;
      acknowledged = status === 200;
      await route.fulfill({ status, json: acknowledged ? { read: true, updatedMaps: 1 } : { error: "Receipt failed" } });
    });
    const badge = await openInbox(page, 47);
    const receipt = page.waitForResponse(readUrl);
    try {
      await page.getByRole("button", { name: /Feedback 0$/ }).click();
      await expect(page).toHaveURL(new RegExp(`/app/mindmaps/${map.id}`));
      await expect(page.getByRole("dialog", { name: "Node comments" }).getByText("Feedback 0", { exact: true })).toBeVisible();
      await expect(badge).toHaveText("47");
    } finally { release(); }
    const response = await receipt;
    expect(response.request().postDataJSON()).toEqual({ mapId: map.id });
    expect(response.status()).toBe(status);
    await expect(badge).toHaveText(status === 200 ? "44" : "47");
    if (status === 503) {
      await page.goBack();
      await page.getByRole("button", { name: "Open sidebar" }).click();
      await page.locator("#lm-workspace-sidebar").getByRole("button", { name: /^Notifications/ }).click();
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Receipt failed");
      await expect(page.locator(".lm-notification-row.is-unread")).toHaveCount(40);
    }
  });
}

test("Mark all read reaches reviews behind a page of invites and supersedes a delayed refresh", async ({ page }) => {
  await useWorkspaceFixtures(page);
  const items = Array.from({ length: 40 }, (_, index) => ({
    ...notification, kind: "invite", id: `invite:${index}`, excerpt: `Plan ${index}`,
    resourceType: "mindmap", resourceId: crypto.randomUUID(), inviteRole: "viewer",
  }));
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  let unreadReviews = 1;
  await page.route(feedUrl, async route => {
    const json = { items, pendingInvites: 40, unreadMentions: 0, unreadReviews, unreadCount: 40 + unreadReviews };
    const stale = ++reads === 2;
    if (stale) await delayed;
    await route.fulfill({ json, headers: { "x-test-stale": String(stale) } });
  });
  await page.route(readUrl, route => {
    unreadReviews = 0;
    return route.fulfill({ json: { read: true, updatedMaps: 1 } });
  });
  const badge = await openInbox(page, 41);
  const markAll = page.getByRole("button", { name: "Mark all read" });
  const refresh = page.waitForResponse(response => response.headers()["x-test-stale"] === "true");
  try {
    await expect.poll(() => reads).toBe(2);
    await expect(markAll).toBeVisible();
    const receipt = page.waitForResponse(readUrl);
    await markAll.click();
    expect((await receipt).request().postDataJSON()).toEqual({ all: true });
    await expect(badge).toHaveText("40");
  } finally { release(); }
  await (await refresh).finished();
  await expect(page.locator(".lm-notification-row.is-unread")).toHaveCount(40);
  await expect(markAll).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await expect(badge).toHaveText("40");
});
