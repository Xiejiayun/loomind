import { readFile } from "node:fs/promises";
import { expect, type Response } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

test.use(cloudBrowser);

for (const [chunk, recovery] of [["index", "reload"], ["vendor-icons", "new tab"]] as const) {
  test(`startup guidance survives a failed ${chunk} script and clears on ${recovery}`, async ({ cloud, context }) => {
    const page = await cloud.openPage(context);
    const target = `${cloud.origin}/sandbox?from=bookmark#section`;
    const script = `${cloud.origin}/assets/${chunk}-*.js`;
    let navigations = 0;
    context.on("request", (request) => {
      if (request.resourceType() === "document") navigations++;
    });
    await page.route(script, (route) => route.fulfill({ status: 503, contentType: "text/javascript", body: "" }));
    const [failed] = await Promise.all([page.waitForResponse(script), page.goto(target)]);
    expect(failed.status()).toBe(503);
    const hint = page.getByRole("status").getByText(/check your connection and reload this page/i);
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("same address in a new tab");
    await expect(hint).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("application")).toHaveCount(0);
    expect(navigations).toBe(1);

    await page.unroute(script);
    const recovered = recovery === "reload" ? page : await cloud.openPage(context);
    const [restored] = await Promise.all([
      recovered.waitForResponse(script),
      recovered === page ? page.reload() : recovered.goto(page.url()),
    ]);
    expect(restored.status()).toBe(200);
    await expect(recovered.getByRole("application")).toBeVisible();
    await expect(recovered.locator(".lm-startup")).toHaveCount(0);
    await expect(recovered).toHaveURL(target);
    expect(navigations).toBe(2);
  });
}

test("a cold editor loads the built styles from the local Worker without a recovery reload", async ({ cloud, context }) => {
  const page = await cloud.openPage(context);
  const target = `${cloud.origin}/sandbox`;
  const styles: Response[] = [];
  let documentRequests = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document" && request.url() === target) documentRequests++;
  });
  page.on("response", (response) => {
    if (response.request().resourceType() === "stylesheet" && response.url().startsWith(`${cloud.origin}/assets/`)) {
      styles.push(response);
    }
  });

  await page.goto(target);
  await expect(page.getByRole("application")).toBeVisible();
  expect(documentRequests).toBe(1);
  expect(styles.length).toBeGreaterThan(0);
  for (const style of styles) {
    expect(style.status()).toBe(200);
    expect(style.headers()["content-type"]).toContain("text/css");
    const { pathname } = new URL(style.url());
    const asset = new URL(`../dist${pathname}`, import.meta.url);
    expect((await style.body()).equals(await readFile(asset)), style.url()).toBe(true);
  }
});

test("losing connectivity during an editor preload keeps the open canvas usable", async ({ cloud, context }) => {
  const page = await cloud.openPage(context);
  let navigations = 0;
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
  });
  await page.addInitScript(() => {
    window.addEventListener("vite:preloadError", () => {
      document.documentElement.dataset.preloadOnline = String(navigator.onLine);
    }, { once: true });
  });
  await page.route(`${cloud.origin}/assets/TopicEditor-*.js`, async route => {
    await context.setOffline(true);
    await route.abort("internetdisconnected");
  }, { times: 1 });

  try {
    await page.goto(`${cloud.origin}/sandbox`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("data-preload-online", "false");
    await expect(page.getByRole("application")).toBeVisible();
    await page.getByRole("button", { name: "Reset canvas", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Reset Sandbox Canvas" })).toBeVisible();
    expect(navigations).toBe(1);
  } finally {
    await context.setOffline(false);
  }
});
