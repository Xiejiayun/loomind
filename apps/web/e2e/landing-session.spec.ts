import { expect, test, type Page } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";

const landingTitle = "Weave scattered thoughts into quiet clarity.";

async function holdSession(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let observed!: () => void;
  const requested = new Promise<void>((resolve) => { observed = resolve; });
  await page.route("**/api/auth/session", async (route) => {
    observed();
    await gate;
    await route.fallback();
  });
  return { requested, release };
}

test("the public homepage stays interactive while the session request is pending", async ({ page }) => {
  await useLocalFixtures(page);
  const session = await holdSession(page);
  await page.goto("/");
  await session.requested;

  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  await expect(page.getByText("Loading Loomind…", { exact: true })).toHaveCount(0);
  const header = page.locator(".lm-site-header");
  await expect(header.getByRole("link", { name: "Try Free AI" })).toHaveAttribute("href", "/try");
  await header.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(page.locator(".lm-theme")).toHaveAttribute("data-theme", "light");

  const resolved = page.waitForResponse("**/api/auth/session");
  session.release();
  await resolved;
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
});

test("a failed session check keeps the homepage visible and can be retried", async ({ page }) => {
  await useLocalFixtures(page);
  let failed = false;
  let release!: () => void;
  const retryGate = new Promise<void>((resolve) => { release = resolve; });
  let observed!: () => void;
  const retried = new Promise<void>((resolve) => { observed = resolve; });
  await page.route("**/api/auth/session", async (route) => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 503, json: { error: "Session fixture unavailable" } });
      return;
    }
    observed();
    await retryGate;
    await route.fallback();
  });
  await page.goto("/");

  const notice = page.getByRole("alert");
  await expect(notice).toContainText("Unable to verify sign-in status right now.");
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  await notice.getByRole("button", { name: "Retry" }).click();
  await retried;
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  await expect(page.getByText("Loading Loomind…", { exact: true })).toHaveCount(0);

  release();
  await expect(notice).toHaveCount(0);
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
});

for (const path of ["/", "/login"]) {
  test(`a resolved signed-in session redirects ${path} to the workspace`, async ({ page }) => {
    await useLocalFixtures(page, true);
    const session = await holdSession(page);
    await page.goto(path);
    await session.requested;
    if (path === "/") await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
    else await expect(page.getByText("Loading Loomind…", { exact: true })).toBeVisible();
    await expect(page.locator("#lm-home-prompt")).toHaveCount(0);

    session.release();
    await expect(page).toHaveURL("/app");
    await expect(page.locator("#lm-home-prompt")).toBeVisible();
    await expect(page.getByRole("heading", { name: landingTitle })).toHaveCount(0);
  });
}

for (const path of ["/app", "/app/mindmaps/b20d682c-988a-48e2-8278-01796ed4faab?view=outline"]) {
  test(`the protected route ${path} waits for the session and preserves its sign-in destination`, async ({ page }) => {
    await useLocalFixtures(page);
    const session = await holdSession(page);
    const workspaceRequests: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/(mindmaps|workspaces)(?:[/?]|$)/.test(request.url())) workspaceRequests.push(request.url());
    });
    await page.goto(path);
    await session.requested;
    await expect(page.getByText("Loading Loomind…", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: landingTitle })).toHaveCount(0);
    await expect(page.locator("#lm-home-prompt")).toHaveCount(0);
    await expect(page.getByRole("application")).toHaveCount(0);
    await expect(page).toHaveURL(path);

    session.release();
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
    await expect(page.getByRole("heading", { name: "Sign in to keep thinking." })).toBeVisible();
    expect(workspaceRequests).toEqual([]);
  });
}
