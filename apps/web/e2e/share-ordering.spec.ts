import { expect, type Page } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

async function createMap(owner: Page, origin: string) {
  await owner.goto(`${origin}/app`);
  await owner.locator("#lm-home-prompt").fill("Planning\n- Research\n- Delivery");
  const created = owner.waitForResponse(response => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await owner.getByRole("button", { name: "Create from Outline" }).click();
  const map = await created;
  expect(map.status()).toBe(200);
  const topic = owner.getByRole("application").getByRole("treeitem").filter({ hasText: "Research" });
  await expect(topic).toBeVisible();
  const sharing = owner.getByRole("dialog", { name: "Share Mind Map" });
  const open = owner.getByRole("button", { name: "Share", exact: true });
  return { map, topic, sharing, open };
}

for (const kind of ["link", "direct"] as const) {
  test(`a late share list cannot erase a new ${kind} invite or stop the owner's live edits`, async ({ context, cloud }) => {
    const owner = await cloud.openPage(context, "author");
    const { map, topic, sharing, open } = await createMap(owner, cloud.origin);
    const listPath = kind === "link" ? "/api/shares" : "/api/shares/direct";
    const snapshot = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const isList = (url: URL) => url.pathname === listPath && url.searchParams.has("resourceId");
    await owner.route(isList, async route => {
      const response = await route.fetch();
      expect(await response.json()).toEqual([]);
      snapshot.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });

    const heading = sharing.getByText(kind === "link" ? "ACTIVE LINKS / 1" : "PENDING INVITES / 1");
    const delayedList = owner.waitForResponse(response => isList(new URL(response.url())));
    try {
      await open.click();
      await snapshot.promise;
      if (kind === "link") {
        await sharing.getByRole("button", { name: "Create Invite Link" }).click();
        await expect(sharing.locator("#lm-share-url")).toBeVisible();
      } else {
        await sharing.getByLabel("Invite by account email").fill("teammate@example.test");
        await sharing.getByRole("button", { name: "Send Invite" }).click();
        await expect(sharing.getByRole("status")).toContainText("teammate@example.test");
      }
      await expect(heading).toBeVisible();
    } finally {
      release.resolve();
    }
    await (await delayedList).finished();
    await sharing.getByRole("button", { name: /^Can view/ }).click();
    await expect.soft(heading).toBeVisible();
    await expect.soft(sharing.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(1);
    await sharing.getByRole("button", { name: "Close" }).click();

    const delta = owner.waitForResponse(response => response.url() === `${map.url()}/collab` &&
      response.request().method() === "POST" && !!response.request().postDataJSON().updateB64, { timeout: 12_000 });
    await topic.dblclick();
    const field = owner.locator(".ProseMirror[contenteditable=true]");
    await field.fill("Online evidence");
    await field.press("Enter");
    expect((await delta).status()).toBe(200);
  });
}

test("a list that already includes a new link does not duplicate it when creation finishes", async ({ context, cloud }) => {
  const owner = await cloud.openPage(context, "author");
  const { sharing, open } = await createMap(owner, cloud.origin);
  const stored = Promise.withResolvers<string>();
  const acknowledge = Promise.withResolvers<void>();
  await owner.route("**/api/shares?*", async route => {
    const id = await stored.promise;
    const response = await route.fetch();
    expect(await response.json()).toEqual([expect.objectContaining({ id })]);
    await route.fulfill({ response });
  });
  await owner.route("**/api/shares", async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    stored.resolve((await response.json()).id);
    await acknowledge.promise;
    await route.fulfill({ response });
  });
  try {
    await open.click();
    await sharing.getByRole("button", { name: "Create Invite Link" }).click();
    await expect(sharing.getByText("ACTIVE LINKS / 1")).toBeVisible();
  } finally {
    acknowledge.resolve();
  }
  await expect(sharing.locator("#lm-share-url")).toBeVisible();
  await expect(sharing.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(1);
});

test("a late list keeps an existing email invite without restoring a revoked link", async ({ context, cloud }) => {
  const owner = await cloud.openPage(context, "author");
  const { sharing, open } = await createMap(owner, cloud.origin);
  await open.click();
  await sharing.getByLabel("Invite by account email").fill("teammate@example.test");
  await sharing.getByRole("button", { name: "Send Invite" }).click();
  await expect(sharing.getByRole("status")).toContainText("teammate@example.test");
  await sharing.getByRole("button", { name: "Close" }).click();
  await expect(sharing).toBeHidden();

  const read = Promise.withResolvers<void>();
  const snapshot = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await owner.route("**/api/shares?*", async route => {
    await read.promise;
    const response = await route.fetch();
    expect(await response.json()).toHaveLength(1);
    snapshot.resolve();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await open.click();
    await sharing.getByRole("button", { name: "Create Invite Link" }).click();
    await expect(sharing.locator("#lm-share-url")).toBeVisible();
    read.resolve();
    await snapshot.promise;
    await sharing.getByRole("button", { name: "Revoke", exact: true }).click();
    const confirm = owner.getByRole("dialog", { name: "Revoke Invite Link" });
    await confirm.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(sharing.locator("#lm-share-url")).toBeHidden();
  } finally {
    release.resolve();
  }
  await expect(sharing.getByText("PENDING INVITES / 1")).toBeVisible();
  await expect(sharing.getByText(/ACTIVE LINKS/)).toHaveCount(0);
  await expect(sharing.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(1);
});
