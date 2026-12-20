import { expect, test } from "@playwright/test";
import { useEditableMapFixture } from "./editable-map-fixture.js";
import { useWorkspaceFixtures } from "./fixtures.js";

test("writing in the workspace does not depend on editor assets and opening a map loads them in parallel", async ({ page }) => {
  await useWorkspaceFixtures(page);
  await page.clock.install();
  const requests: string[] = [];
  const errors: string[] = [];
  const navigations: string[] = [];
  const releaseStyles = Promise.withResolvers<void>();
  let opening = false;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.isNavigationRequest()) navigations.push(new URL(request.url()).pathname);
  });
  await page.route(/\/assets\/(?:EditorWorkspace-.*\.js|MindmapEditor-.*\.css|loro-adapter-.*\.js|loro_wasm_bg-.*\.wasm)$/, async route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (!opening) return route.abort("failed");
    if (path.endsWith(".css")) await releaseStyles.promise;
    return route.continue();
  });

  const draft = "Launch plan\n  - Confirm scope";
  const prompt = page.locator("#lm-home-prompt");
  await page.goto("/app", { waitUntil: "domcontentloaded" });
  await prompt.fill(draft);
  await page.clock.runFor(3000);
  await expect(prompt).toHaveValue(draft);
  expect(requests).toEqual([]);
  try {
    opening = true;
    await page.getByRole("button", { name: "Create from Outline", exact: true }).click();
    await expect.poll(() => requests).toEqual(expect.arrayContaining([
      expect.stringMatching(/\.css$/), expect.stringMatching(/\.wasm$/),
    ]));
  } finally {
    releaseStyles.resolve();
  }
  await expect(page.getByRole("application").getByText("Confirm scope", { exact: true }).first()).toBeVisible();
  expect(navigations).toEqual(["/app"]);
  expect(errors).toEqual([]);
});

test("a failed stylesheet on a requested map still recovers with one reload", async ({ page }) => {
  const map = await useEditableMapFixture(page, "Open after retry");
  const navigations: string[] = [];
  page.on("request", request => {
    if (request.isNavigationRequest()) navigations.push(new URL(request.url()).pathname);
  });
  await page.route("**/assets/MindmapEditor-*.css", route => route.abort("failed"), { times: 1 });
  const path = `/app/mindmaps/${map.id}`;
  await page.goto(path, { waitUntil: "commit" });
  await expect(page.getByRole("application").getByText(map.title, { exact: true }).first()).toBeVisible();
  expect(navigations).toEqual([path, path]);
});

test("a failed collaboration runtime still opens the document with a local editing notice", async ({ page }) => {
  const map = await useEditableMapFixture(page, "Local editing after a failed download");
  await page.route("**/assets/loro_wasm_bg-*.wasm", route => route.abort("failed"));
  await map.open();
  await expect(page.getByRole("status").filter({ hasText: "Live collaboration is unavailable" })).toBeVisible();
});
