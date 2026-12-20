import { readFile } from "node:fs/promises";
import { expect, type Response } from "@playwright/test";
import { cloudBrowser, test } from "./cloud-worker.js";

test.use(cloudBrowser);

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
