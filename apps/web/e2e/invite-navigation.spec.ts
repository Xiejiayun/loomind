import { expect, test, type Page } from "@playwright/test";
import { useWorkspaceFixtures } from "./fixtures.js";

async function holdInvitationResponse(page: Page) {
  await useWorkspaceFixtures(page);
  const target = { type: "mindmap", id: crypto.randomUUID() };
  const acceptance = Promise.withResolvers<void>();
  await page.route("**/api/invites/preview", (route) => route.fulfill({
    json: { ...target, role: "editor", name: "Roadmap", expiresAt: "2030-01-01" },
  }));
  await page.route("**/api/invites/accept", async (route) => {
    await acceptance.promise;
    await route.fulfill({ json: target });
  });
  await page.goto("/invite#test-invite");
  const accepting = page.waitForRequest("**/api/invites/accept");
  await page.getByRole("button", { name: "Accept invite" }).click();
  await accepting;
  return async () => {
    const accepted = page.waitForResponse("**/api/invites/accept");
    acceptance.resolve();
    await (await accepted).finished();
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  };
}

test("a late invitation response does not replace the workspace the user returned to", async ({ page }) => {
  const finish = await holdInvitationResponse(page);
  await page.getByRole("link", { name: "Loomind Home" }).click();
  const prompt = page.locator("#lm-home-prompt");
  await prompt.fill("Unrelated plan");
  await finish();
  await expect(page).toHaveURL("/app");
  await expect(prompt).toHaveValue("Unrelated plan");
});

test("switching accounts resets the invite and ignores the previous account's acceptance", async ({ page }) => {
  const finish = await holdInvitationResponse(page);
  await page.route("**/api/auth/session", (route) => route.fulfill({
    json: { user: { id: "second", email: "second@example.test" }, expiresAt: null },
  }));
  const refreshed = page.waitForResponse("**/api/auth/session");
  await page.evaluate(() => {
    const channel = new BroadcastChannel("loomind-auth");
    channel.postMessage("changed");
    channel.close();
  });
  await refreshed;
  const accept = page.getByRole("button", { name: "Accept invite" });
  await expect(accept).toBeEnabled();
  await finish();
  await expect(page).toHaveURL("/invite#test-invite");
  await expect(accept).toBeEnabled();
});
