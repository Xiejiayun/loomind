import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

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
    await teammate.goto(`${cloud.origin}/app`);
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

    // Decliner signs in, declines the invitation, and sees no shared maps
    const decliner = await cloud.openPage(declinerCtx, "decliner");
    await decliner.goto(`${cloud.origin}/app/shared`);
    await expect(decliner.getByRole("heading", { name: "Pending Invitations (1)" })).toBeVisible();
    await decliner.locator(".lm-inbox-card").getByRole("button", { name: "Decline" }).click();
    await expect(decliner.getByRole("heading", { name: "Pending Invitations" })).toHaveCount(0);
    await expect(decliner.getByText("No shared maps yet")).toBeVisible();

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
