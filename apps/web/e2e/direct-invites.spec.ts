import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";
import { useLocalFixtures } from "./fixtures.js";

const desktop = { ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } };
test.use(desktop);

function topic(page: Page, title: string) {
  return page.getByRole("application").getByRole("treeitem").filter({ hasText: title });
}

test("owner invites a teammate by account email; teammate accepts directly from in-app inbox without a link", async ({ browser, context, cloud }) => {
  test.setTimeout(90_000);
  const author = await cloud.openPage(context, "direct-author");
  await author.goto(`${cloud.origin}/app`);
  await author.locator("#lm-home-prompt").fill("Launch Plan\n  - Milestone A");
  const created = author.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await author.getByRole("button", { name: "Create from Outline" }).click();
  expect((await created).status()).toBe(200);
  await expect(topic(author, "Milestone A")).toBeVisible();

  const sharing = author.getByRole("dialog", { name: "Share Mind Map" });
  await author.getByRole("button", { name: "Share", exact: true }).click();
  await sharing.getByRole("button", { name: /^Can edit/i }).click();
  await sharing.getByLabel("Invite by account email").fill("teammate@example.test");
  const delivery = author.waitForResponse((response) =>
    response.url() === `${cloud.origin}/api/shares/direct` && response.request().method() === "POST");
  await sharing.getByRole("button", { name: "Send Invite" }).click();
  expect(await (await delivery).json()).toMatchObject({ email: "teammate@example.test", emailDelivery: "in_app_only" });
  await expect(sharing.getByRole("status")).toContainText("In-app invitation queued for teammate@example.test");
  await expect(sharing.getByText(/PENDING INVITES \/ 1/)).toBeVisible();
  await expect(sharing.locator(".lm-share-member-name", { hasText: "teammate@example.test" })).toBeVisible();

  // Also send an invite to a second user who will decline it
  await sharing.getByRole("button", { name: /^Can view/i }).click();
  await sharing.getByLabel("Invite by account email").fill("decliner@example.test");
  await sharing.getByRole("button", { name: "Send Invite" }).click();
  await expect(sharing.getByRole("status")).toContainText("In-app invitation queued for decliner@example.test");
  await expect(sharing.getByText(/PENDING INVITES \/ 2/)).toBeVisible();
  await sharing.getByRole("button", { name: "Close" }).click();

  const teammateCtx = await browser.newContext(desktop);
  const declinerCtx = await browser.newContext(desktop);
  try {
    // Teammate signs in and accepts directly from in-app inbox (no invite URL needed!)
    const teammate = await cloud.openPage(teammateCtx, "teammate");
    const notifications = teammate.waitForResponse("**/api/notifications?limit=40");
    await teammate.goto(`${cloud.origin}/app`);
    expect(await (await notifications).json()).toMatchObject({ pendingInvites: 1, unreadCount: 1 });
    await expect(teammate.getByTestId("notifications-unread-badge")).toHaveText("1");
    await expect(teammate.getByRole("status").filter({ hasText: "You have 1 pending invitation" })).toBeVisible();
    await teammate.getByRole("link", { name: "View invitations" }).click();
    await expect(teammate.getByRole("heading", { name: "Pending Invitations (1)" })).toBeVisible();
    const inviteCard = teammate.locator(".lm-inbox-card");
    await expect(inviteCard).toContainText("Launch Plan");
    await expect(inviteCard).toContainText("From direct-author@example.test");
    await expect(inviteCard).toContainText("Can edit");
    await inviteCard.getByRole("button", { name: "Accept" }).click();
    await expect(topic(teammate, "Milestone A")).toBeVisible({ timeout: 15_000 });
    await expect(teammate.getByRole("button", { name: "Format", exact: true })).toBeVisible();
    await expect(teammate.getByRole("button", { name: /Notifications/ })).toHaveCount(2);
    await expect(teammate.getByTestId("notifications-unread-badge")).toHaveCount(0);

    // Decliner signs in, declines the invitation, and sees no shared maps
    const decliner = await cloud.openPage(declinerCtx, "decliner");
    await decliner.goto(`${cloud.origin}/app/shared`);
    await expect(decliner.getByRole("heading", { name: "Pending Invitations (1)" })).toBeVisible();
    await decliner.locator(".lm-inbox-card").getByRole("button", { name: "Decline" }).click();
    await expect(decliner.getByRole("heading", { name: "Pending Invitations" })).toHaveCount(0);
    await expect(decliner.getByText("No shared maps yet")).toBeVisible();
    await expect(decliner.getByTestId("notifications-unread-badge")).toHaveCount(0);

    // Author reopens Share dialog: teammate is now in MEMBERS, and PENDING INVITES is cleared
    await author.getByRole("button", { name: "Share", exact: true }).click();
    await expect(sharing.getByText(/MEMBERS \/ 1/)).toBeVisible();
    await expect(sharing.getByText("teammate@example.test")).toBeVisible();
    await expect(sharing.getByText(/PENDING INVITES/)).toHaveCount(0);
  } finally {
    await teammateCtx.close();
    await declinerCtx.close();
  }
});

function invitation(name: string) {
  return {
    id: crypto.randomUUID(), type: "mindmap", resourceId: crypto.randomUUID(), name, role: "viewer",
    inviterEmail: "owner@example.test", createdAt: "2026-12-01T08:00:00.000Z", expiresAt: "2030-01-01T00:00:00.000Z",
  };
}

function mention(id: number) {
  return {
    id: `mention:${id}`, kind: "mention", mapId: crypto.randomUUID(), mapTitle: "Notes", threadId: id,
    author: "peer@example.test", excerpt: "Review this", createdAt: "2026-12-02T08:00:00.000Z", read: false,
  };
}

function notificationPage(invites: ReturnType<typeof invitation>[]) {
  return {
    unreadMentions: 1, unreadReviews: 0, pendingInvites: invites.length, unreadCount: invites.length + 1,
    items: [
      ...invites.map(invite => ({
        id: `invite:${invite.id}`, kind: "invite", inviteId: invite.id, resourceType: invite.type, resourceId: invite.resourceId,
        inviteRole: invite.role, mapId: invite.resourceId, mapTitle: invite.name, author: invite.inviterEmail,
        excerpt: invite.name, createdAt: invite.createdAt, read: false,
      })),
      mention(1),
    ],
  };
}

test("late focus reads keep new invitations without restoring a confirmed decline", async ({ page }) => {
  const original = invitation("Original plan");
  const incoming = invitation("New invitation");
  const badge = page.getByTestId("notifications-unread-badge");
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:00Z"));
  await useLocalFixtures(page, true);
  await page.route("**/api/workspace/bootstrap", route => route.fulfill({
    json: { maps: [], workspaces: [], order: [], inboxInvites: [original] },
  }));
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route("**/api/notifications?limit=40", async route => {
    if (++reads === 1) return route.fulfill({ json: notificationPage([original]) });
    await delayed;
    return route.fulfill({ json: notificationPage([incoming, original]) });
  });
  await page.route("**/api/invites/inbox", async route => {
    await delayed;
    return route.fulfill({ json: [incoming, original] });
  });
  await page.route(`**/api/invites/inbox/${original.id}/decline`, route => route.fulfill({ json: { declined: true } }));
  await page.goto("/app/shared");
  const cards = page.locator(".lm-inbox-card");
  await expect(cards).toContainText(original.name);
  await expect(badge).toHaveText("2");
  try {
    await page.clock.setFixedTime(new Date("2026-12-20T12:00:16Z"));
    const requests = [page.waitForRequest("**/api/invites/inbox"), page.waitForRequest("**/api/notifications?limit=40")];
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await Promise.all(requests);
    await cards.getByRole("button", { name: "Decline" }).click();
    await expect(page.getByText("No shared maps yet")).toBeVisible();
    await expect(badge).toHaveText("1");
  } finally { release(); }
  await expect(cards.filter({ hasText: incoming.name })).toBeVisible();
  await expect(cards).toHaveCount(1);
  await expect(badge).toHaveText("2");

  const renewed = { ...invitation("Renewed plan"), resourceId: original.resourceId };
  await page.route("**/api/invites/inbox", route => route.fulfill({ json: [renewed, incoming] }));
  await page.route("**/api/notifications?limit=40", route => route.fulfill({ json: notificationPage([renewed, incoming]) }));
  await page.clock.setFixedTime(new Date("2026-12-20T12:00:32Z"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(cards.filter({ hasText: renewed.name })).toBeVisible();
  await expect(cards).toHaveCount(2);
  await expect(badge).toHaveText("3");
});

test("a decision outside the visible notification page refreshes global counts", async ({ page }) => {
  const original = invitation("Original plan");
  const incoming = invitation("New invitation");
  await useLocalFixtures(page, true);
  await page.route("**/api/workspace/bootstrap", route => route.fulfill({
    json: { maps: [], workspaces: [], order: [], inboxInvites: [original, incoming] },
  }));
  const items = Array.from({ length: 40 }, (_, index) => mention(index + 1));
  let pendingInvites = 2;
  await page.route("**/api/notifications?limit=40", route => route.fulfill({
    json: { items, unreadMentions: items.length, unreadReviews: 0, pendingInvites, unreadCount: items.length + pendingInvites },
  }));
  await page.route(`**/api/invites/inbox/${original.id}/decline`, route => {
    pendingInvites = 1;
    return route.fulfill({ json: { declined: true } });
  });
  await page.goto("/app/shared");
  const badge = page.getByTestId("notifications-unread-badge");
  await expect(badge).toHaveText("42");
  const cards = page.locator(".lm-inbox-card");
  await cards.filter({ hasText: original.name }).getByRole("button", { name: "Decline" }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText(incoming.name);
  await expect(badge).toHaveText("41");
});

test("a decision in Notifications survives a late bootstrap but a failed decision can be retried", async ({ page }) => {
  const original = invitation("Original plan");
  const incoming = invitation("New invitation");
  const invites = [original, incoming];
  await useLocalFixtures(page, true);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/workspace/bootstrap", async route => {
    await delayed;
    return route.fulfill({ json: { maps: [], workspaces: [], order: [], inboxInvites: invites } });
  });
  await page.route("**/api/notifications?limit=40", route => route.fulfill({ json: notificationPage(invites) }));
  let attempts = 0;
  await page.route(`**/api/invites/inbox/${original.id}/decline`, route => ++attempts === 1
    ? route.fulfill({ status: 503, json: { error: "Please retry decline" } })
    : route.fulfill({ json: { declined: true } }));
  const badge = page.getByTestId("notifications-unread-badge");
  try {
    await page.goto("/app/shared");
    await expect(badge).toHaveText("3");
    await page.getByRole("button", { name: /Notifications/ }).click();
    const dialog = page.getByRole("dialog", { name: /Notifications/ });
    const originalRow = dialog.getByRole("listitem").filter({ hasText: original.name });
    const decline = originalRow.getByRole("button", { name: "Decline" });
    await decline.click();
    await expect(dialog.getByRole("alert")).toContainText("Please retry decline");
    await expect(badge).toHaveText("3");
    await decline.click();
    await expect(originalRow).toHaveCount(0);
    await expect(dialog.getByText("Review this")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
  } finally { release(); }
  const cards = page.locator(".lm-inbox-card");
  await expect(cards.filter({ hasText: incoming.name })).toBeVisible();
  await expect(cards).toHaveCount(1);
  await expect(badge).toHaveText("2");
  expect(attempts).toBe(2);
});
