import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { MindmapDocumentSchema, type MindmapDocument } from "@mindmap/core/model";
import { expect, type Page, type Response } from "@playwright/test";
import { cloudBrowser, parseRequestJson, test as cloudTest, withPeerBrowser } from "./cloud-worker.js";

const test = cloudTest.extend<{
  disconnectOnPreload: boolean;
  team: { author: Page; reviewer: Page; mapApi: string; reopen(): Promise<Page> };
}>({
  disconnectOnPreload: false,
  team: async ({ browserName, context, cloud, disconnectOnPreload }, use) => {
    const author = await cloud.openPage(context, "author");
    await author.goto(`${cloud.origin}/app`);
    await author.locator("#lm-home-prompt").fill("Planning\n- Research\n- Delivery");
    const created = author.waitForResponse((response) => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
    await author.getByRole("button", { name: "Create from Outline" }).click();
    expect((await created).status()).toBe(200);
    await expect(topic(author, "Research")).toBeVisible();
    const mapUrl = author.url();
    const mapApi = `${cloud.origin}/api/mindmaps/${mapUrl.split("/").at(-1)}`;
    await author.getByRole("button", { name: "Share", exact: true }).click();
    const sharing = author.getByRole("dialog", { name: "Share Mind Map" });
    await sharing.getByRole("button", { name: /^Can edit/i }).click();
    await sharing.getByRole("button", { name: "Create Invite Link" }).click();
    const invite = await sharing.locator("#lm-share-url").inputValue();
    await sharing.getByRole("button", { name: "Close" }).click();

    await withPeerBrowser(browserName, async (otherBrowser) => {
      const reviewer = await cloud.openPage(await otherBrowser.newContext(cloudBrowser), "reviewer");
      if (disconnectOnPreload) {
        await reviewer.route(`${cloud.origin}/assets/TopicEditor-*.js`, async route => {
          await reviewer.context().setOffline(true);
          await route.abort("internetdisconnected");
        }, { times: 1 });
      }
      await reviewer.goto(invite);
      await reviewer.getByRole("button", { name: "Accept invite" }).click();
      await expect(topic(reviewer, "Delivery")).toBeVisible();
      await use({ author, reviewer, mapApi, async reopen() {
        const fresh = await cloud.openPage(await otherBrowser.newContext(cloudBrowser), "reviewer");
        await fresh.goto(mapUrl);
        return fresh;
      } });
    });
  },
});

test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });
test.describe.configure({ timeout: 75_000 });

function topic(page: Page, title: string) {
  return page.getByRole("application").getByRole("treeitem").filter({ hasText: title });
}

async function expectBranchConnectors(page: Page, attached: boolean) {
  const pairs = attached ? [["Planning", "Research"], ["Research", "Delivery"]] : [["Research", "Delivery"]];
  const paths = page.locator('[data-layer="tree-edges"] > path');
  await expect(paths).toHaveCount(pairs.length, { timeout: 12_000 });
  for (const [from, to] of pairs) {
    await expect.poll(async () => {
      const ends = await paths.evaluateAll((elements) => elements.map((element) => {
        const path = element as SVGPathElement;
        const length = path.getTotalLength();
        const screenPoint = (distance: number) => {
          const point = path.getPointAtLength(distance).matrixTransform(path.getScreenCTM()!);
          return { x: point.x, y: point.y };
        };
        // A filled ribbon returns to its source; its tip is halfway around the outline.
        return [screenPoint(0), screenPoint(path.getAttribute("fill") === "none" ? length : length / 2)];
      }));
      const boxes = await Promise.all([topic(page, from).boundingBox(), topic(page, to).boundingBox()]);
      return ends.some((points) => points.every(({ x, y }, index) => {
        const box = boxes[index];
        return box && x >= box.x - 3 && x <= box.x + box.width + 3 && y >= box.y - 3 && y <= box.y + box.height + 3;
      }));
    }, { message: `SVG endpoints should meet ${from} and ${to}` }).toBe(true);
  }
}

async function rename(page: Page, from: string, to: string) {
  await topic(page, from).dblclick();
  const field = page.locator(".ProseMirror[contenteditable=true]");
  await field.fill(to);
  await field.press("Enter");
}

function postedDelta(response: Response) {
  return response.request().method() === "POST" && response.url().endsWith("/collab") && !!response.request().postDataJSON().updateB64;
}

function savedMap(page: Page, mapApi: string, title: string) {
  return page.waitForResponse((response) => response.url() === mapApi && response.request().method() === "PUT" && response.ok()
    && JSON.stringify((parseRequestJson(response.request()) as { sheets?: unknown[] } | null)?.sheets ?? []).includes(title));
}

async function holdSaves(page: Page, mapApi: string) {
  let held = true;
  await page.route(mapApi, (route) => held && route.request().method() === "PUT" && route.request().headers()["x-loomind-checkpoint"] !== "seed"
    ? route.abort("internetdisconnected") : route.continue());
  return () => { held = false; };
}

test("two independent editors see each other's unsaved changes and reopen the merged map", async ({ team: { author, reviewer, mapApi, reopen } }) => {
  const resume = await holdSaves(author, mapApi);
  await holdSaves(reviewer, mapApi);
  const [authorPost, reviewerPost] = await Promise.all([
    author.waitForResponse(postedDelta), reviewer.waitForResponse(postedDelta),
    rename(author, "Research", "Evidence"), rename(reviewer, "Delivery", "Decision"),
  ]);
  expect([authorPost.status(), reviewerPost.status()]).toEqual([200, 200]);
  for (const editor of [author, reviewer]) {
    await expect(topic(editor, "Evidence")).toHaveCount(1, { timeout: 12_000 });
    await expect(topic(editor, "Decision")).toHaveCount(1, { timeout: 12_000 });
  }
  resume();
  await Promise.all([savedMap(author, mapApi, "Decision"), author.evaluate(() => window.dispatchEvent(new Event("online")))]);
  const fresh = await reopen();
  await expect(topic(fresh, "Decision")).toBeVisible();
  await expect(topic(fresh, "Evidence")).toBeVisible();
});

test("blank-canvas dragging keeps the parent; only explicit detachment removes its connector", async ({ team: { author, reviewer, reopen } }) => {
  const branch = topic(author, "Research");
  const canvas = author.getByRole("application");
  await topic(author, "Delivery").dragTo(branch);
  await expect(topic(author, "Delivery")).toHaveAttribute("aria-level", "3");
  await author.getByRole("button", { name: /^Zoom out/ }).click();
  await branch.click();
  const bounds = (await canvas.boundingBox())!;
  const start = (await branch.boundingBox())!;
  const grab = { x: 12, y: 10 };
  const drop = { x: Math.round(bounds.x + bounds.width * 0.4), y: Math.round(bounds.y + bounds.height * 0.73) };
  const atDrop = async () => {
    const box = (await branch.boundingBox())!;
    return Math.hypot(box.x + grab.x - drop.x, box.y + grab.y - drop.y);
  };
  const worldPosition = (page: Page) => topic(page, "Research").evaluate((card) => {
    const matrix = new DOMMatrixReadOnly(card.parentElement!.style.transform);
    return { x: matrix.e, y: matrix.f };
  });

  await author.mouse.move(start.x + grab.x, start.y + grab.y);
  await author.mouse.down();
  await author.mouse.move(drop.x, drop.y, { steps: 6 });
  await expect.poll(atDrop).toBeLessThan(2);
  await expectBranchConnectors(author, true);
  await author.mouse.up();
  await expect.poll(atDrop).toBeLessThan(2);
  const placed = await worldPosition(author);
  for (const editor of [reviewer, await reopen()]) {
    await expect.poll(async () => {
      const { x, y } = await worldPosition(editor);
      return Math.hypot(x - placed.x, y - placed.y);
    }, { timeout: 12_000 }).toBeLessThanOrEqual(4);
    await expectBranchConnectors(editor, true);
  }

  await branch.click({ button: "right" });
  await author.getByRole("menuitem", { name: "Convert to Floating Topic" }).click();
  for (const editor of [author, reviewer]) {
    await expect(topic(editor, "Research")).toHaveCount(1);
    await expectBranchConnectors(editor, false);
  }
  const next = { x: Math.round(bounds.width * 0.60), y: Math.round(bounds.height * 0.69) };
  await branch.dragTo(canvas, { sourcePosition: grab, targetPosition: next });
  await expect.poll(async () => {
    const box = (await branch.boundingBox())!;
    return Math.hypot(box.x + grab.x - bounds.x - next.x, box.y + grab.y - bounds.y - next.y);
  }).toBeLessThan(2);
  await expectBranchConnectors(author, false);
  await branch.dragTo(topic(author, "Planning"));
  for (const editor of [author, reviewer]) {
    await expect(topic(editor, "Delivery")).toHaveAttribute("aria-level", "3");
    await expectBranchConnectors(editor, true);
  }
  await author.keyboard.down("Alt");
  try { await topic(author, "Delivery").dragTo(topic(author, "Planning")); }
  finally { await author.keyboard.up("Alt"); }
  await expect(topic(author, "Delivery")).toHaveAttribute("aria-level", "3");
  await expectBranchConnectors(author, true);
});

test("a late editor retries unacknowledged frames without another edit and syncs in both directions", async ({ team: { author, reviewer, mapApi, reopen } }) => {
  await Promise.all([savedMap(author, mapApi, "Baseline"), rename(author, "Research", "Baseline")]);
  await reviewer.close();
  const late = await reopen();
  await expect(topic(late, "Baseline")).toBeVisible();
  await Promise.all([holdSaves(late, mapApi), holdSaves(author, mapApi)]);
  let interrupted = "";
  await late.route(`${mapApi}/collab`, (route) => {
    const frame = route.request().method() === "POST" && route.request().postDataJSON().updateB64;
    if (frame && !interrupted) { interrupted = frame; return route.fulfill({ status: 503, body: "Temporary test outage" }); }
    return route.continue();
  });
  const retry = late.waitForResponse((res) => postedDelta(res) && res.ok() && res.request().postDataJSON().updateB64 === interrupted);
  await Promise.all([late.waitForResponse((res) => postedDelta(res) && res.status() === 503), rename(late, "Delivery", "First draft")]);
  await rename(late, "First draft", "Second draft");
  await retry;
  await expect(topic(author, "Second draft")).toBeVisible({ timeout: 12_000 });
  await rename(author, "Baseline", "Follow-up");
  await expect(topic(late, "Follow-up")).toBeVisible({ timeout: 12_000 });
});

for (const cached of [true, false]) {
  test.describe(cached ? "cached rich editor" : "interrupted editor preload", () => {
    test.use({ disconnectOnPreload: !cached });

    test("offline edits survive reconnect after the server's saved delta log is pruned", async ({ team: { author, reviewer, mapApi, reopen }, cloud }) => {
      const richEditor = reviewer.locator(".ProseMirror[contenteditable=true]");
      const delivery = topic(reviewer, "Delivery");
      if (cached) {
        await delivery.dblclick();
        await expect(richEditor).toBeFocused();
        await richEditor.press("Escape");
        await expect(richEditor).toHaveCount(0);
        await reviewer.context().setOffline(true);
      }
      await expect.poll(() => reviewer.evaluate(() => navigator.onLine)).toBe(false);
      await delivery.dblclick();
      const field = cached ? richEditor : reviewer.getByRole("textbox", { name: "Plain text only", exact: true });
      await expect(field).toBeFocused();
      if (!cached) await expect(reviewer.getByRole("status").filter({ hasText: "Plain text only" })).toBeVisible();
      await field.fill("Offline decision");
      await field.press("Enter");
      await expect(topic(reviewer, "Offline decision")).toBeVisible();
      await Promise.all([savedMap(author, mapApi, "Online evidence"), rename(author, "Research", "Online evidence")]);
      expect(await cloud.pruneUpdates(mapApi.split("/").at(-1)!)).toBeGreaterThan(0);
      const combined = savedMap(reviewer, mapApi, "Online evidence");
      await reviewer.context().setOffline(false);
      await expect(topic(reviewer, "Online evidence")).toBeVisible({ timeout: 12_000 });
      await expect(topic(author, "Offline decision")).toBeVisible({ timeout: 12_000 });
      await combined;
      const fresh = await reopen();
      await expect(topic(fresh, "Offline decision")).toBeVisible();
      await expect(topic(fresh, "Online evidence")).toBeVisible();
    });
  });
}

async function imageFixture(page: Page, large: boolean, seed = 0x7ced3761) {
  return page.evaluate(({ large, seed }) => {
    const canvas = document.createElement("canvas");
    canvas.width = large ? 768 : 288; canvas.height = large ? 576 : 216;
    const context = canvas.getContext("2d")!;
    const pixels = context.createImageData(canvas.width, canvas.height);
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      pixels.data.set([seed & 255, (seed >>> 8) & 255, (seed >>> 16) & 255, 255], offset);
    }
    context.putImageData(pixels, 0, 0);
    return canvas.toDataURL("image/png").split(",")[1];
  }, { large, seed });
}

test("two editors converge on a multi-photo cloud map above 1 MiB and cold readers recover its full history", async ({ team: { author, reviewer, mapApi, reopen } }) => {
  test.setTimeout(120_000);
  await reviewer.close();
  const titles = ["Planning", "Research", "Delivery"];
  let baseline: MindmapDocument | undefined;
  let revision = 0;
  for (const [index, title] of titles.entries()) {
    await author.getByTitle(/^Fit to view/i).click();
    await topic(author, title).click();
    const png = await imageFixture(author, true, index + 1);
    const [saved] = await Promise.all([
      author.waitForResponse((response) => response.url() === mapApi && response.request().method() === "PUT" && Object.keys((parseRequestJson(response.request()) as { assets?: Record<string, unknown> } | null)?.assets ?? {}).length === index + 1),
      author.locator('input[type="file"][accept*="image/png"]').setInputFiles({ name: `photo-${index}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64") }),
    ]);
    expect(saved.status()).toBe(200);
    baseline = MindmapDocumentSchema.parse(parseRequestJson(saved.request()));
    revision = (await saved.json()).revision;
  }
  expect(Buffer.byteLength(JSON.stringify(baseline))).toBeGreaterThan(1024 * 1024);
  const digests = Object.values(baseline!.assets).map((asset) => asset.sha256).sort();
  expect(new Set(digests).size).toBe(3);
  async function checkPhotos(page: Page, names: string[]) {
    await page.getByTitle(/^Fit to view/i).click();
    const actual: string[] = [];
    for (const title of names) {
      const image = topic(page, title).locator('img[src^="data:image/"]');
      await expect(image).toHaveJSProperty("naturalWidth", 768);
      actual.push(createHash("sha256").update(Buffer.from((await image.getAttribute("src"))!.split(",")[1], "base64")).digest("hex"));
    }
    expect(actual.sort()).toEqual(digests);
  }
  const late = await reopen();
  await checkPhotos(late, titles);
  const resume = await holdSaves(author, mapApi);
  await holdSaves(late, mapApi);
  await author.getByTitle(/^Fit to view/i).click();
  await Promise.all([rename(author, "Research", "Field evidence"), rename(late, "Delivery", "Approved decision")]);
  for (const peer of [author, late]) {
    await expect(topic(peer, "Field evidence")).toHaveCount(1, { timeout: 15_000 });
    await expect(topic(peer, "Approved decision")).toHaveCount(1, { timeout: 15_000 });
  }
  resume();
  const [saved] = await Promise.all([savedMap(author, mapApi, "Approved decision"), author.evaluate(() => window.dispatchEvent(new Event("online")))]);
  expect((await saved.json()).revision).toBeGreaterThan(revision);
  const cold = await reopen();
  await checkPhotos(cold, ["Planning", "Field evidence", "Approved decision"]);
  await cold.getByRole("button", { name: "History", exact: true }).click();
  const history = cold.getByRole("dialog", { name: /Version History/i });
  await history.getByRole("option").filter({ has: cold.getByText(`v${revision}`, { exact: true }) }).click();
  await expect(history.locator(".lm-history-meta strong")).toContainText(`v${revision} ·`);
  const [download] = await Promise.all([cold.waitForEvent("download"), history.getByRole("button", { name: /Download JSON/i }).click()]);
  expect(JSON.parse(await readFile((await download.path())!, "utf8"))).toEqual(baseline);
});

test("concurrent photos on different topics survive both live canvases and a cold reopen", async ({ team: { author, reviewer, mapApi, reopen } }) => {
  const resume = await holdSaves(author, mapApi);
  await holdSaves(reviewer, mapApi);
  async function attach(page: Page, title: string, seed: number) {
    const png = await imageFixture(page, false, seed);
    await topic(page, title).click();
    await page.locator('input[type="file"][accept*="image/png"]').setInputFiles({ name: `${seed}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  }
  const [first, second] = await Promise.all([author.waitForResponse(postedDelta), reviewer.waitForResponse(postedDelta),
    attach(author, "Research", 21), attach(reviewer, "Delivery", 42)]);
  expect([first.status(), second.status()]).toEqual([200, 200]);
  const images = [[author, "Research"], [reviewer, "Delivery"]] as const;
  for (const [source, title] of images) {
    const image = (page: Page) => topic(page, title).locator('img[src^="data:image/"]');
    const src = await image(source).getAttribute("src");
    await expect(image(source === author ? reviewer : author)).toHaveAttribute("src", src!, { timeout: 12_000 });
  }
  resume();
  const [saved] = await Promise.all([savedMap(author, mapApi, "Delivery"), author.evaluate(() => window.dispatchEvent(new Event("online")))]);
  expect(Object.keys((parseRequestJson(saved.request()) as { assets?: Record<string, unknown> }).assets ?? {})).toHaveLength(2);
  const fresh = await reopen();
  for (const [source, title] of images) {
    const src = await topic(source, title).locator('img[src^="data:image/"]').getAttribute("src");
    await expect(topic(fresh, title).locator('img[src^="data:image/"]')).toHaveAttribute("src", src!);
  }
});

test("an unsynced editor can save a new cloud map without changing the original", async ({ team: { author, reviewer, mapApi } }) => {
  await author.route(mapApi, (route) => route.request().method() === "PUT" && route.request().headers()["x-loomind-checkpoint"] !== "seed"
    ? route.fulfill({ status: 413, json: { error: "Test checkpoint size limit" } }) : route.continue());
  await author.route(`${mapApi}/collab`, (route) => route.request().method() === "POST" && route.request().postDataJSON().updateB64
    ? route.abort("internetdisconnected") : route.continue());
  await rename(author, "Research", "Recovered copy");
  await author.getByRole("button", { name: "Unsynced", exact: true }).click();
  const saved = author.waitForResponse((response) => response.url() !== mapApi && /\/api\/mindmaps\/[^/]+$/.test(response.url())
    && response.request().method() === "PUT" && response.ok() && JSON.stringify(parseRequestJson(response.request())).includes("Recovered copy"));
  await author.getByRole("button", { name: "Save as new map" }).click();
  const copy = await saved;
  const options = { headers: { "X-Loomind-Owner": "author" } };
  expect(JSON.stringify((await (await author.request.get(copy.url(), options)).json()).document)).toContain("Recovered copy");
  const original = JSON.stringify((await (await author.request.get(mapApi, options)).json()).document);
  expect(original).toContain("Research");
  expect(original).not.toContain("Recovered copy");
  const outside = await reviewer.request.get(copy.url(), { headers: { "X-Loomind-Owner": "reviewer" } });
  expect(await outside.json()).toEqual({ revision: 0, document: null });
});

test("an image reaches the open peer through deltas as well as a fresh browser through the saved map", async ({ team: { author, reviewer, mapApi, reopen } }) => {
  const large = process.env.LOOMIND_E2E_LARGE_FRAME === "1";
  const png = await imageFixture(author, large);
  await reviewer.route(mapApi, (route) => route.request().method() === "GET" ? route.abort("internetdisconnected") : route.continue());
  await topic(author, "Research").click();
  const [delta, saved] = await Promise.all([
    author.waitForResponse((response) => postedDelta(response) && response.request().postDataJSON().updateB64.length > (large ? 192 : 16) * 1024),
    author.waitForResponse((response) => response.url() === mapApi && response.request().method() === "PUT" && Object.keys((parseRequestJson(response.request()) as { assets?: Record<string, unknown> } | null)?.assets ?? {}).length > 0),
    author.locator('input[type="file"][accept*="image/png"]').setInputFiles({ name: "noise-fixture.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }),
  ]);
  const deltaBytes = Buffer.from(delta.request().postDataJSON().updateB64, "base64").length;
  expect(saved.status()).toBe(200);
  expect(delta.status(), `CRDT: ${deltaBytes} bytes, HTTP ${delta.status()}; document: ${saved.request().postDataBuffer()?.length} bytes, HTTP ${saved.status()}`).toBe(200);
  const image = (page: Page) => topic(page, "Research").locator('img[src^="data:image/"]');
  await expect(image(reviewer)).toBeVisible({ timeout: 12_000 });
  const source = await image(author).getAttribute("src");
  expect(await image(reviewer).getAttribute("src")).toBe(source);
  const fresh = await reopen();
  await expect(image(fresh)).toBeVisible();
  expect(await image(fresh).getAttribute("src")).toBe(source);
});

test("a rejected large image frame recovers from a saved checkpoint without losing the peer's edit", async ({ team: { author, reviewer, mapApi, reopen } }) => {
  const png = await imageFixture(author, true);
  const resume = await holdSaves(reviewer, mapApi);
  await reviewer.route(`${mapApi}/collab`, (route) => route.request().method() === "POST" && route.request().postDataJSON().updateB64
    ? route.abort("internetdisconnected") : route.continue());
  await rename(reviewer, "Delivery", "Unsaved review");
  await author.route(`${mapApi}/collab`, (route) => route.request().method() === "POST" && route.request().postDataJSON().updateB64?.length > 192 * 1024
    ? route.fulfill({ status: 413, body: "Test transport limit" }) : route.continue());
  await topic(author, "Research").click();
  const [rejected, saved] = await Promise.all([
    author.waitForResponse((res) => postedDelta(res) && res.status() === 413),
    savedMap(author, mapApi, "Research"),
    author.locator('input[type="file"][accept*="image/png"]').setInputFiles({ name: "large.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }),
  ]);
  expect(rejected.request().postDataJSON().updateB64.length).toBeGreaterThan(192 * 1024);
  expect(Object.keys((parseRequestJson(saved.request()) as { assets?: Record<string, unknown> }).assets ?? {})).not.toHaveLength(0);
  const image = (page: Page) => topic(page, "Research").locator('img[src^="data:image/"]');
  await expect(image(reviewer)).toBeVisible({ timeout: 15_000 });
  await expect(topic(reviewer, "Unsaved review")).toBeVisible();
  resume();
  await Promise.all([savedMap(reviewer, mapApi, "Unsaved review"), reviewer.evaluate(() => window.dispatchEvent(new Event("online")))]);
  const fresh = await reopen();
  await expect(topic(fresh, "Unsaved review")).toBeVisible();
  await expect(image(fresh)).toHaveAttribute("src", (await image(author).getAttribute("src"))!);
});
