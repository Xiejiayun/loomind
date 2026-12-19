import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

const desktop = { ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } };
test.use(desktop);
test.describe.configure({ timeout: 90_000 });

function topic(page: Page, title: string) {
  return page.getByRole("application").getByRole("treeitem").filter({ hasText: title });
}

test("two editors see live presence, presenter spotlight, follow mode, real-time @mention comment jump, and mid-session permission downgrade", async ({
  browser,
  context,
  cloud,
}) => {
  const owner = await cloud.openPage(context, "collab-owner");
  await owner.goto(`${cloud.origin}/app`);
  await owner.locator("#lm-home-prompt").fill("Product Launch\n- Pricing Strategy\n- Go To Market");
  const created = owner.waitForResponse(
    (response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()),
  );
  await owner.getByRole("button", { name: "Create from Outline" }).click();
  expect((await created).status()).toBe(200);
  await expect(topic(owner, "Pricing Strategy")).toBeVisible();

  const mapId = new URL(owner.url()).pathname.split("/").at(-1)!;

  // Owner invites collaborator as Editor via direct email invite
  await owner.getByRole("button", { name: "Share", exact: true }).click();
  const sharing = owner.getByRole("dialog", { name: "Share Mind Map" });
  await sharing.getByRole("button", { name: /^Can edit/i }).click();
  await sharing.getByLabel("Invite by account email").fill("collab-peer@example.test");
  const delivery = owner.waitForResponse((response) =>
    response.url() === `${cloud.origin}/api/shares/direct` && response.request().method() === "POST");
  await sharing.getByRole("button", { name: "Send Invite" }).click();
  expect(await (await delivery).json()).toMatchObject({ email: "collab-peer@example.test", emailDelivery: "in_app_only" });
  await expect(sharing.getByRole("status")).toContainText("In-app invitation queued for collab-peer@example.test");
  await sharing.getByRole("button", { name: "Close" }).click();

  const peerCtx = await browser.newContext(desktop);
  try {
    // Peer opens Notification Inbox in sidebar and accepts the invite inline
    const peer = await cloud.openPage(peerCtx, "collab-peer");
    await peer.goto(`${cloud.origin}/app`);
    await peer.getByRole("button", { name: /Notifications/i }).click();
    const inbox = peer.getByRole("dialog", { name: /Notifications/i });
    await expect(inbox.getByText("Product Launch")).toBeVisible({ timeout: 15_000 });
    await inbox.getByRole("button", { name: "Accept" }).click();
    await expect(topic(peer, "Pricing Strategy")).toBeVisible({ timeout: 15_000 });

    // 1. Live Presence + Presenter Spotlight + Follow Mode
    await owner.getByRole("button", { name: "Present to Team" }).click({ timeout: 15_000 });
    await expect(owner.getByText(/You are presenting your viewport/i)).toBeVisible();
    await expect(peer.getByText(/collab-owner is presenting/i)).toBeVisible({ timeout: 15_000 });
    await peer.getByRole("button", { name: "Follow", exact: true }).click();
    await expect(peer.getByText(/Following collab-owner/i)).toBeVisible();
    await owner.getByRole("button", { name: "Stop presenting" }).first().click();
    await peer.getByRole("button", { name: "Stop following" }).click();

    // 2. Real-time Node Comments with @mention autocomplete & live update WITHOUT manual refresh
    await owner.getByRole("button", { name: /Node comments/i }).click();
    const ownerComments = owner.getByRole("dialog", { name: "Node comments" });
    await expect(ownerComments).toBeVisible();

    await topic(peer, "Pricing Strategy").click();
    await peer.getByRole("button", { name: /Node comments/i }).click();
    const peerComments = peer.getByRole("dialog", { name: "Node comments" });
    const composer = peerComments.getByRole("textbox", { name: "New comment" });
    await composer.fill("Please review ");
    await composer.type("@collab-ow");
    const mentionList = peerComments.getByTestId("mention-autocomplete");
    await expect(mentionList).toBeVisible({ timeout: 10_000 });
    await peer.clock.install();
    await peer.clock.pauseAt(await peer.evaluate(() => Date.now() + 1_000));
    await composer.press("Enter");
    await composer.pressSequentially("before ");
    await peer.clock.runFor(32);
    await peer.clock.resume();
    await composer.pressSequentially("launch.");
    await expect(composer).toHaveValue("Please review @collab-owner@example.test before launch.");
    await peerComments.getByRole("button", { name: "Start discussion" }).click();
    await expect(peerComments.getByText(/collab-owner@example\.test/)).toBeVisible();

    // Owner's ALREADY-OPEN dialog updates automatically without clicking Refresh!
    await expect(ownerComments.getByText(/before launch\./)).toBeVisible({ timeout: 15_000 });
    await ownerComments.getByRole("button", { name: "Close" }).click();

    // Owner opens Notification Inbox and jumps directly to the mentioned thread
    await owner.goto(`${cloud.origin}/app`);
    await owner.getByRole("button", { name: /Notifications/i }).click();
    const ownerInbox = owner.getByRole("dialog", { name: /Notifications/i });
    const mentionEntry = ownerInbox.locator('[data-notification-kind="mention"]').first();
    await expect(mentionEntry).toBeVisible({ timeout: 15_000 });
    await mentionEntry.getByRole("button").click();
    await expect(owner).toHaveURL(new RegExp(`/app/mindmaps/${mapId}`), { timeout: 15_000 });
    await expect(owner.getByRole("dialog", { name: "Node comments" }).getByText(/before launch\./)).toBeVisible({
      timeout: 15_000,
    });
    await owner.getByRole("dialog", { name: "Node comments" }).getByRole("button", { name: "Close" }).click();
    await peerComments.getByRole("button", { name: "Close" }).click();

    // 3. Mid-session permission downgrade (Editor -> Viewer) shows banner & preserves local backup actions
    await owner.getByRole("button", { name: "Share", exact: true }).click();
    const roleSelect = sharing.getByRole("combobox", { name: /Change role for collab-peer@example\.test/i });
    await roleSelect.selectOption("viewer");
    await expect(roleSelect).toHaveValue("viewer");
    await sharing.getByRole("button", { name: "Close" }).click();

    const banner = peer.getByTestId("permission-change-banner");
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner.getByRole("button", { name: "Export local JSON backup" })).toBeVisible();
    await expect(banner.getByRole("button", { name: "Save as new map" })).toBeVisible();
  } finally {
    await peerCtx.close();
  }
});

test("workspace ownership transfer, map duplication, activity feed, and version history author attribution", async ({
  browser,
  context,
  cloud,
}) => {
  const owner = await cloud.openPage(context, "ws-owner");
  await owner.goto(`${cloud.origin}/app`);

  // Create team workspace
  await owner.getByRole("button", { name: "New workspace" }).first().click();
  const createSpace = owner.getByRole("dialog", { name: "New Workspace" });
  await createSpace.getByLabel("Workspace name").fill("Strategy Team");
  await createSpace.getByRole("button", { name: "Create Workspace" }).click();
  await expect(owner.getByRole("heading", { level: 1, name: /Strategy Team/ })).toBeVisible({ timeout: 15_000 });
  const workspaceUrl = owner.url();

  // Create a map inside the workspace
  await owner.goto(`${cloud.origin}/app`);
  await owner.locator("#lm-home-prompt").fill("Q4 Roadmap\n- Core Engine\n- Collab UX");
  await owner.getByLabel("Save to space").selectOption({ label: "Strategy Team" });
  const created = owner.waitForResponse(
    (response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()),
  );
  await owner.getByRole("button", { name: "Create from Outline" }).click();
  expect((await created).status()).toBe(200);
  await expect(topic(owner, "Collab UX")).toBeVisible();

  // Version History shows human-readable author email
  await owner.getByRole("button", { name: "History", exact: true }).click();
  const history = owner.getByRole("dialog", { name: /Version History/i });
  await expect(history.getByText(/ws-owner@example\.test/).first()).toBeVisible({ timeout: 15_000 });
  await history.getByRole("button", { name: "Close" }).click();

  // Duplicate map from workspace library into Personal space
  await owner.goto(workspaceUrl);
  const copySelect = owner.getByLabel("Copy Q4 Roadmap to workspace");
  await copySelect.selectOption("personal");
  await expect(topic(owner, "Collab UX")).toBeVisible({ timeout: 15_000 });

  // Open Team Activity dialog on workspace header
  await owner.goto(workspaceUrl);
  await owner.getByRole("button", { name: "Activity" }).click();
  const activity = owner.getByRole("dialog", { name: "Team Activity" });
  await expect(activity).toBeVisible();
  await activity.getByRole("button", { name: "Close" }).click();

  // Invite editor & transfer workspace ownership
  await owner.getByRole("button", { name: "Share", exact: true }).click();
  const shareSpace = owner.getByRole("dialog", { name: "Share Workspace" });
  await shareSpace.getByRole("button", { name: /^Can edit/i }).click();
  await shareSpace.getByLabel("Invite by account email").fill("next-owner@example.test");
  await shareSpace.getByRole("button", { name: "Send Invite" }).click();
  await shareSpace.getByRole("button", { name: "Close" }).click();

  const nextCtx = await browser.newContext(desktop);
  try {
    const nextOwner = await cloud.openPage(nextCtx, "next-owner");
    await nextOwner.goto(`${cloud.origin}/app/shared`);
    await nextOwner.locator(".lm-inbox-card").getByRole("button", { name: "Accept" }).click();
    await expect(nextOwner.getByRole("heading", { level: 1, name: /Strategy Team/ })).toBeVisible({ timeout: 15_000 });

    await owner.getByRole("button", { name: "Share", exact: true }).click();
    await expect(shareSpace.getByText("next-owner@example.test")).toBeVisible({ timeout: 15_000 });
    await shareSpace.getByRole("button", { name: "Transfer ownership" }).click();
    const confirmTransfer = owner.getByRole("dialog", { name: "Transfer Workspace Ownership" });
    await confirmTransfer.getByRole("button", { name: "Transfer ownership" }).click();
    await expect(confirmTransfer).toBeHidden({ timeout: 15_000 });

    // Previous owner is now a joined editor (Share & Delete workspace buttons replaced by Leave workspace)
    await expect(owner.getByRole("button", { name: "Leave workspace", exact: true })).toBeVisible({ timeout: 15_000 });
    await nextOwner.reload();
    await expect(nextOwner.getByRole("button", { name: "Share", exact: true })).toBeVisible({ timeout: 15_000 });
  } finally {
    await nextCtx.close();
  }
});
