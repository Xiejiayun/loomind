import { expect } from "@playwright/test";
import { sameDocument, type MindmapDocument } from "@mindmap/core/model";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { LIVE_HEADER } from "../src/drafts/shared.js";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";

test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1400, height: 1000 } });

test("an existing map publishes its first source metadata only after a cloud checkpoint is acknowledged", async ({ cloud, context }) => {
  test.setTimeout(75_000);
  const owner = "source-publication";
  const page = await cloud.openPage(context, owner);
  await page.addInitScript(() => {
    const packets: string[] = [];
    Object.assign(window, { sourcePublicationPackets: packets });
    const original = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (message: unknown) {
      const packet = message as { kind?: string; updateB64?: string };
      if (this.name.startsWith("loomind-collab:") && packet?.kind === "update" && packet.updateB64) packets.push(packet.updateB64);
      return original.call(this, message);
    };
  });
  await page.route("**/api/ai/config?*", (route) => route.fulfill({ json: {
    tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture",
    dailyLimit: 100, remainingToday: 100, requiresLogin: false,
  } }));
  const aiRequests: string[] = [];
  await page.route("**/api/ai/stream", (route) => { aiRequests.push(route.request().url()); return route.abort(); });
  await page.goto(`${cloud.origin}/app`);
  await page.locator("#lm-home-prompt").fill("Planning\n- Review approval\n- Prepare delivery");
  const created = page.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await page.getByRole("button", { name: "Create from Outline", exact: true }).click();
  expect((await created).status()).toBe(200);
  const topic = (title: string) => page.getByRole("application").getByRole("treeitem").filter({ has: page.getByText(title, { exact: true }) });
  await expect(topic("Planning")).toBeVisible();
  const mapId = new URL(page.url()).pathname.split("/").at(-1)!;
  const api = `${cloud.origin}/api/mindmaps/${mapId}`;
  const read = async () => (await page.request.get(api, { headers: { "X-Loomind-Owner": owner, [LIVE_HEADER]: "1" } })).json() as Promise<{
    revision: number; document: MindmapDocument; checkpoint: { snapshot: string };
  }>;
  await expect.poll(async () => typeof (await read()).checkpoint?.snapshot).toBe("string");
  const baseline = await read();
  expect(baseline.document.sheets[0].sourceTask).toBeUndefined();
  const brief = page.getByRole("dialog", { name: "Deliver decision brief", exact: true });
  await page.getByRole("button", { name: "Deliver decision brief", exact: true }).click();
  await expect(brief.locator("pre")).toContainText(`**Saved revision**: ${baseline.revision}`);
  await page.keyboard.press("Escape");
  await expect(brief).toBeHidden();
  await page.evaluate(() => { (window as unknown as { sourcePublicationPackets: string[] }).sourcePublicationPackets.length = 0; });
  const postedUpdates: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url() === `${api}/collab`) {
      const update = request.postDataJSON().updateB64 as string | undefined;
      if (update) postedUpdates.push(update);
    }
  });
  let denySaves = true;
  let deniedSaves = 0;
  await page.route(api, (route) => {
    const request = route.request();
    if (request.method() === "PUT" && (parseRequestJson(request) as { sheets?: Array<{ sourceTask?: unknown }> } | null)?.sheets?.some((sheet) => sheet.sourceTask) && denySaves) {
      deniedSaves += 1;
      return route.fulfill({ status: 503, json: { error: "The source checkpoint cannot be saved yet." } });
    }
    return route.continue();
  });
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  if (!await chat.isVisible()) await page.getByRole("button", { name: "AI Chat", exact: true }).click();
  await chat.getByRole("button", { name: "Start or replace a source task", exact: true }).click();
  const sources = page.getByRole("dialog", { name: "Set decision sources", exact: true });
  await sources.getByRole("textbox", { name: "What decision are you making?", exact: true }).fill("Can we launch on Friday?");
  await sources.getByRole("textbox", { name: "Source name", exact: true }).fill("Approval notes");
  await sources.getByRole("textbox", { name: "Paste original text", exact: true }).fill("Security approval is required before Friday.");
  await sources.getByRole("button", { name: "Preview and select quotations" }).click();
  await sources.getByRole("button", { name: "Save source task", exact: true }).click();
  await expect(sources).toBeHidden();
  await expect.poll(() => deniedSaves).toBeGreaterThan(0);
  // The attempted checkpoint is later than the normal delta debounce: neither
  // transport may expose new metadata while the persisted JSON is still ordinary.
  expect(postedUpdates).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { sourcePublicationPackets: string[] }).sourcePublicationPackets)).toEqual([]);
  expect((await read()).document.sheets[0].sourceTask).toBeUndefined();
  await page.getByRole("button", { name: "Deliver decision brief", exact: true }).click();
  await expect(brief.locator("pre")).not.toContainText("**Saved revision**:");
  await page.keyboard.press("Escape");
  await expect(brief).toBeHidden();

  await topic("Planning").dblclick();
  const title = page.locator(".ProseMirror[contenteditable=true]");
  await title.fill("Planning after sources");
  await title.press("Enter");
  await expect(topic("Planning after sources")).toBeVisible();
  const failuresBeforeEdit = deniedSaves;
  await expect.poll(() => deniedSaves).toBeGreaterThan(failuresBeforeEdit);
  expect(postedUpdates).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { sourcePublicationPackets: string[] }).sourcePublicationPackets)).toEqual([]);

  denySaves = false;
  const acknowledged = page.waitForResponse((response) => response.url() === api && response.request().method() === "PUT" && response.ok());
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect((await acknowledged).status()).toBe(200);
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as { sourcePublicationPackets: string[] }).sourcePublicationPackets)).length).toBeGreaterThan(0);
  const saved = await read();
  expect(saved.revision).toBeGreaterThan(baseline.revision);
  expect(saved.document.sheets[0].sourceTask).toBeDefined();
  const packets = await page.evaluate(() => (window as unknown as { sourcePublicationPackets: string[] }).sourcePublicationPackets);
  const published = LoroSyncAdapter.fromSnapshot(new Uint8Array(Buffer.from(packets[0], "base64")));
  expect(sameDocument(published.getDocument(), saved.document)).toBe(true);
  await page.getByRole("button", { name: "Deliver decision brief", exact: true }).click();
  await expect(brief.locator("pre")).toContainText(`**Saved revision**: ${saved.revision}`);
  expect(aiRequests).toEqual([]);
});
