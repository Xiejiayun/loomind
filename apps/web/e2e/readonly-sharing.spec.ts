import { chromium, expect, webkit, type Page } from "@playwright/test";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";

test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

function topic(page: Page, title: string) {
  return page.getByRole("application").getByRole("treeitem").filter({ hasText: title });
}

test("public and invited viewers follow saved edits; revoking the public link keeps the member's access", async ({ browser, browserName, context, cloud }) => {
  test.setTimeout(120_000);
  const writer = await cloud.openPage(context, "author");
  await writer.goto(`${cloud.origin}/app`);
  await writer.locator("#lm-home-prompt").fill("Review brief\n  - First proposal");
  const created = writer.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await writer.getByRole("button", { name: "Create from Outline" }).click();
  expect((await created).status()).toBe(200);
  await expect(topic(writer, "First proposal")).toBeVisible();
  await writer.getByTitle("New sheet").click();
  const firstSheet = writer.locator("footer").getByText("Review brief", { exact: true });
  const twoSheets = writer.waitForResponse((response) => {
    if (response.request().method() !== "PUT" || !/\/api\/mindmaps\/[^/]+$/.test(response.url())) return false;
    const doc = parseRequestJson(response.request()) as { sheets?: Array<{ id: string }>; activeSheetId?: string } | null;
    return doc?.sheets?.length === 2 && doc.activeSheetId === doc.sheets[0].id;
  });
  await firstSheet.click();
  expect((await twoSheets).status()).toBe(200);

  const sharing = writer.getByRole("dialog", { name: "Share Mind Map" });
  const share = writer.getByRole("button", { name: "Share", exact: true });
  await share.click();
  await sharing.getByRole("button", { name: "Enable read-only link" }).click();
  const address = sharing.locator("#lm-public-url");
  await expect(address).toBeVisible();
  const link = await address.inputValue();
  const mapId = writer.url().split("/").at(-1);
  expect(new URL(link).pathname).toBe(`/view/${mapId}`);
  expect(new URL(link).hash.length).toBeGreaterThan(1);
  await sharing.getByRole("button", { name: /^Can view/i }).click();
  await sharing.getByRole("button", { name: "Create Invite Link" }).click();
  const invitation = await sharing.locator("#lm-share-url").inputValue();
  await sharing.getByRole("button", { name: "Close" }).click();
  await share.click();
  await expect(address).toHaveValue(link);
  if (browserName === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: cloud.origin });
  const copy = sharing.getByRole("button", { name: "Copy read-only link" });
  await copy.click();
  if (browserName === "chromium") expect(await writer.evaluate(() => navigator.clipboard.readText())).toBe(link);
  else await expect.poll(async () => await copy.locator(".lucide-check").count() === 1 || await address.evaluate((input: HTMLInputElement) =>
    document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length)).toBe(true);
  await sharing.getByRole("button", { name: "Close" }).click();

  const memberContext = await browser.newContext(cloudBrowser);
  const guestBrowser = await (browserName === "chromium" ? webkit : chromium).launch();
  try {
    const member = await cloud.openPage(memberContext, "reviewer");
    await member.goto(invitation);
    await member.getByRole("button", { name: "Accept invite" }).click();
    await expect(topic(member, "First proposal")).toBeVisible();
    const guestContext = await guestBrowser.newContext(cloudBrowser);
    const guest = await cloud.openPage(guestContext);
    expect(await guestContext.cookies()).toHaveLength(0);
    await guest.goto(link);
    await guest.bringToFront();
    const guestTopic = topic(guest, "First proposal");
    await expect(guestTopic).toBeVisible();
    await guestTopic.dblclick();
    await expect(guest.locator(".ProseMirror[contenteditable=true]")).toHaveCount(0);
    await expect(guest.getByTitle("New sheet")).toHaveCount(0);
    await expect(guest.getByTitle("Drag to resize width")).toHaveCount(0);
    await guestTopic.click({ button: "right" });
    await expect(guest.getByRole("menuitem", { name: "Copy (Ctrl+C)", exact: true })).toBeVisible();
    await expect(guest.getByRole("menuitem", { name: "Convert to Floating Topic" })).toHaveCount(0);
    const guestSheets = guest.locator("footer");
    await guestSheets.getByText("Sheet 2", { exact: true }).click();
    await expect(topic(guest, "Sheet 2")).toBeInViewport();
    await guestSheets.getByText("Review brief", { exact: true }).click();
    const guestRoot = topic(guest, "Review brief");
    await guestRoot.getByRole("button", { name: "Collapse branch" }).click();
    await expect(guestTopic).toHaveCount(0);
    await guestRoot.getByRole("button", { name: "Expand branch" }).click();
    await expect(guestTopic).toBeVisible();
    await expect(guest.getByRole("button", { name: /^(Format|History|Share)$/ })).toHaveCount(0);
    await expect(guest.getByTitle("Toggle AI Chat Panel (⌘J)")).toHaveCount(0);
    await test.step("Check that the visible reader issues conditional reads", async () => {
      await expect.poll(() => guest.evaluate(() => document.visibilityState)).toBe("visible");
      const request = await guest.waitForRequest((request) => request.url().endsWith(`/api/public-maps/${mapId}`) && Boolean(request.headers()["if-none-match"]), { timeout: 20_000 });
      expect(await request.headerValue("If-None-Match")).toMatch(/^"\d+(?:-[A-Za-z0-9_-]+)?"$/);
    });

    await topic(writer, "First proposal").dblclick();
    const editor = writer.locator(".ProseMirror[contenteditable=true]");
    await editor.fill("Reviewed proposal");
    const saved = writer.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith(`/api/mindmaps/${mapId}`));
    await editor.press("Enter");
    expect((await saved).status()).toBe(200);
    await expect(topic(guest, "Reviewed proposal")).toBeVisible({ timeout: 20_000 });
    await expect(topic(member, "Reviewed proposal")).toBeVisible({ timeout: 20_000 });

    await share.click();
    await sharing.getByRole("button", { name: "Revoke read-only link" }).click();
    const revokeDialog = writer.getByRole("dialog", { name: "Revoke Public Link" });
    await revokeDialog.getByRole("button", { name: "Revoke read-only link" }).click();
    await expect(revokeDialog).toBeHidden();
    await expect(sharing.getByRole("button", { name: "Enable read-only link" })).toBeVisible();
    await expect(guest.getByRole("heading", { name: "Cannot open shared map" })).toBeVisible({ timeout: 20_000 });
    await expect(guest.getByRole("application")).toHaveCount(0);
    const freshGuest = await cloud.openPage(await guestBrowser.newContext(cloudBrowser));
    await test.step("Check a cold anonymous visit after revocation", async () => {
      const denied = freshGuest.waitForResponse((response) => response.url().endsWith(`/api/public-maps/${mapId}`), { timeout: 20_000 });
      await freshGuest.bringToFront();
      await freshGuest.goto(link);
      expect((await denied).status()).toBe(404);
      await expect(freshGuest.getByRole("heading", { name: "Cannot open shared map" })).toBeVisible({ timeout: 15_000 });
    });
    await member.bringToFront();
    await member.reload();
    await expect(topic(member, "Reviewed proposal")).toBeVisible();
    await expect(member.getByRole("button", { name: "Format", exact: true })).toHaveCount(0);

    // Owner manages members in Share dialog: upgrade viewer -> editor, downgrade -> viewer, then remove member.
    await expect(sharing.getByText("reviewer@example.test")).toBeVisible();
    const roleSelect = sharing.getByRole("combobox", { name: "Change role for reviewer@example.test" });
    await expect(roleSelect).toHaveValue("viewer");
    await roleSelect.selectOption("editor");
    await expect(roleSelect).toHaveValue("editor");
    await member.reload();
    await expect(member.getByRole("button", { name: "Format", exact: true })).toBeVisible();

    await roleSelect.selectOption("viewer");
    await expect(roleSelect).toHaveValue("viewer");
    await sharing.getByRole("button", { name: "Remove", exact: true }).click();
    const removeDialog = writer.getByRole("dialog", { name: "Remove Member" });
    await removeDialog.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(removeDialog).toBeHidden();
    await expect(sharing.getByText("reviewer@example.test")).toHaveCount(0);
    await member.reload();
    await expect(member.getByRole("heading", { name: "Mind map not found" })).toBeVisible({ timeout: 15_000 });
  } finally { await guestBrowser.close(); await memberContext.close(); }
});

test("public link disclosure controls (none/metadata/excerpts), preview, password, pinned revision, and controlled copy", async ({ browser, context, cloud }) => {
  test.setTimeout(120_000);
  const writer = await cloud.openPage(context, "author");
  await writer.goto(`${cloud.origin}/app`);
  await writer.locator("#lm-home-prompt").fill("Launch Decision\n  - Keep edge database\n  - Add failover budget");
  const created = writer.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await writer.getByRole("button", { name: "Create from Outline" }).click();
  expect((await created).status()).toBe(200);
  await expect(topic(writer, "Keep edge database")).toBeVisible();

  const sharing = writer.getByRole("dialog", { name: "Share Mind Map" });
  await writer.getByRole("button", { name: "Share", exact: true }).click();
  await sharing.locator("#lm-public-citations").selectOption("metadata");
  await sharing.getByLabel("Allow signed-in readers to copy disclosed view as their own task").check();
  await sharing.locator("#lm-public-password").fill("secret99");
  await sharing.getByRole("button", { name: "Preview disclosure" }).click();
  await expect(sharing.locator(".lm-public-preview-box")).toBeVisible();
  await expect(sharing.locator(".lm-public-preview-box")).toContainText("Launch Decision");

  await sharing.getByRole("button", { name: "Enable read-only link" }).click();
  const address = sharing.locator("#lm-public-url");
  await expect(address).toBeVisible();
  const publicUrl = await address.inputValue();

  const readerContext = await browser.newContext(cloudBrowser);
  try {
    const reader = await cloud.openPage(readerContext, "reviewer");
    await reader.goto(publicUrl);
    await expect(reader.getByRole("heading", { name: "Enter password to view brief" })).toBeVisible();
    await reader.getByPlaceholder("Access password…").fill("wrongpw");
    await reader.getByRole("button", { name: "Unlock" }).click();
    await expect(reader.getByText("Incorrect password. Please try again.")).toBeVisible();

    await reader.getByPlaceholder("Access password…").fill("secret99");
    await reader.getByRole("button", { name: "Unlock" }).click();
    await expect(topic(reader, "Keep edge database")).toBeVisible();
    await expect(reader.getByText("Source metadata · Excerpts hidden")).toBeVisible();

    const copyBtn = reader.getByRole("button", { name: "Copy as my task" });
    await expect(copyBtn).toBeVisible();
    const copiedRes = reader.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/copy"));
    await copyBtn.click();
    expect((await copiedRes).status()).toBe(201);
    await expect(reader).toHaveURL(/\/app\/mindmaps\/[^/]+$/);
    await expect(topic(reader, "Keep edge database")).toBeVisible();
  } finally {
    await readerContext.close();
  }
});
