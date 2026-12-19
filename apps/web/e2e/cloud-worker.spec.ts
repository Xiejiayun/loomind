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
