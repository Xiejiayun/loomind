import { expect, test, type Locator, type Page } from "@playwright/test";
import { NEXT_MAPS_HEADER, OWNER_HEADER } from "../src/drafts/shared.js";
import { useLocalFixtures } from "./fixtures.js";

const date = "2026-12-01T08:00:00.123Z";
function summary(title: string) {
  return { id: crypto.randomUUID(), title, workspaceId: null, access: "owner", revision: 3, updatedAt: date };
}

async function bootstrap(page: Page, maps: ReturnType<typeof summary>[], nextMapsCursor?: string) {
  await useLocalFixtures(page, true);
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: { maps, workspaces: [], order: [], inboxInvites: [], nextMapsCursor },
  }));
}

async function expectNoticeFits(notice: Locator, action: Locator) {
  const layout = await notice.evaluate((element) => {
    const main = element.closest("main")!;
    const menu = Array.from(main.querySelectorAll(".lm-floating-sidebar-btn"))
      .find((button) => button.getClientRects().length)?.getBoundingClientRect();
    if (!menu) throw new Error("Missing floating sidebar control");
    const box = element.getBoundingClientRect();
    return {
      overlap: box.top < menu.bottom && box.bottom > menu.top ? Math.max(0, menu.right - box.left) : 0,
      overflow: main.scrollWidth - main.clientWidth,
      clipped: element.scrollWidth - element.clientWidth,
    };
  });
  expect(layout).toEqual({ overlap: 0, overflow: 0, clipped: 0 });
  await expect(action).toBeInViewport({ ratio: 1 });
}

for (const layout of ["mobile", "collapsed desktop"] as const) {
  test.describe(`workspace notices on ${layout}`, () => {
    test.beforeEach(async ({ page }) => {
      if (layout === "collapsed desktop") await page.setViewportSize({ width: 768, height: 720 });
      await useLocalFixtures(page, true);
    });

    async function showHome(page: Page) {
      await page.goto("/app");
      if (layout === "collapsed desktop") {
        await page.locator(".lm-sidebar-collapse-btn").click();
        await expect.poll(() => page.getByRole("main").evaluate((main) => main.getBoundingClientRect().left)).toBe(0);
      }
      return page.getByRole("main");
    }

    for (const long of [false, true]) {
      test(`keeps a ${long ? "long unbroken" : "short"} error readable and dismissible`, async ({ page }) => {
        const error = long ? `Offline-${"X".repeat(135)}` : "Unavailable workspace fixture";
        await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({ status: 503, json: { error } }));
        const main = await showHome(page);
        const alert = main.getByRole("alert");
        const close = alert.getByRole("button", { name: "Close", exact: true });
        await expect(alert).toContainText(error);
        await expectNoticeFits(alert, close);
        if (long) {
          const scrolled = await main.evaluate((area) => {
            area.scrollTop = 24;
            return area.scrollTop;
          });
          expect(scrolled).toBeGreaterThan(0);
          await expectNoticeFits(alert, close);
        }
        await close.click();
        await expect(alert).toHaveCount(0);
      });
    }

    test("keeps a localized invitation and its destination accessible", async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem("loomind-locale", "fr"));
      const invite = {
        id: crypto.randomUUID(), type: "mindmap", resourceId: crypto.randomUUID(), name: "Roadmap",
        role: "viewer", inviterEmail: "owner@example.test", createdAt: date, expiresAt: "2030-01-01T00:00:00Z",
      };
      await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
        json: { maps: [], workspaces: [], order: [], inboxInvites: [invite] },
      }));
      const main = await showHome(page);
      const banner = main.getByRole("status").filter({ hasText: "Vous avez 1 invitation en attente" });
      const link = banner.getByRole("link", { name: "Voir les invitations" });
      await expect(banner).toBeVisible();
      await expectNoticeFits(banner, link);
      await link.click();
      await expect(page).toHaveURL(/\/app\/shared$/);
      await expect(main.getByText(invite.name, { exact: true })).toBeVisible();
    });
  });
}

test("keeps an empty shared page discoverable, retries and deduplicates pages, then refreshes", async ({ page }) => {
  const mine = summary("Recent personal map");
  const older = { ...summary("Older shared map"), access: "viewer" };
  const added = { ...summary("Newly shared"), access: "viewer" };
  const cursor = `updatedAt~${mine.id}~${date}`;
  await bootstrap(page, [mine], cursor);
  let attempts = 0;
  await page.route("**/api/mindmaps?cursor=*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("cursor")).toBe(cursor);
    expect(route.request().headers()[OWNER_HEADER.toLowerCase()]).toBe("mobile-test");
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, json: { error: "Next page temporarily unavailable" } });
    return route.fulfill({ json: [mine, older] });
  });
  await page.route("**/api/mindmaps", (route) => route.fulfill({ json: [mine, added] }));
  await page.goto("/app/shared");
  const main = page.getByRole("main");
  const more = main.getByRole("button", { name: "Load more maps" });
  await expect(more).toBeVisible();
  await expect(main.locator(".lm-library-empty")).toHaveCount(0);
  await more.click();
  await expect(main.getByRole("alert")).toContainText("Next page temporarily unavailable");
  await more.click();
  await expect(main.getByRole("link", { name: older.title })).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(more).toHaveCount(0);
  await page.getByRole("button", { name: "Open sidebar" }).click();
  await page.getByRole("button", { name: "Toggle mind maps in Personal" }).click();
  await expect(page.locator(`#lm-workspace-sidebar a[href$="${mine.id}"]`)).toHaveCount(1);
  await page.getByRole("button", { name: "Close sidebar", exact: true }).first().click();
  expect(attempts).toBe(2);
  await main.getByRole("button", { name: "Refresh list" }).click();
  await expect(main.getByRole("link", { name: added.title })).toBeVisible();
  await expect(main.getByRole("link", { name: older.title })).toHaveCount(0);
});

test("Trash does not treat a failed page as empty or purge maps missing from the confirmed snapshot", async ({ page }) => {
  await bootstrap(page, []);
  let trash = Array.from({ length: 201 }, (_, index) => ({ ...summary(`Trash item ${index + 1}`), deletedAt: date }));
  const cursor = `deletedAt~${trash[199].id}~${date}`;
  const reTrashed = trash[0].id;
  let fail = true;
  const batches: number[] = [];
  await page.route("**/api/mindmaps/trash*", (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const { items } = request.postDataJSON() as { items: { id: string; revision: number; deletedAt: string }[] };
      batches.push(items.length);
      const ids = trash.filter((row) => items.some((item) => item.id === row.id && item.deletedAt === row.deletedAt && item.revision === row.revision)).map((row) => row.id);
      trash = trash.filter((row) => !ids.includes(row.id));
      return route.fulfill({ json: { ids, deleted: ids.length } });
    }
    expect(request.method()).toBe("GET");
    if (fail) {
      fail = false;
      return route.fulfill({ status: 503, json: { error: "Cannot load trash" } });
    }
    const next = new URL(request.url()).searchParams.get("cursor");
    if (next) {
      expect(next).toBe(cursor);
      return route.fulfill({ json: trash.slice(200) });
    }
    return route.fulfill({ json: trash.slice(0, 200), headers: trash.length > 200 ? { [NEXT_MAPS_HEADER]: cursor } : {} });
  });
  await page.goto("/app/trash");
  const main = page.getByRole("main");
  await expect(main.getByRole("alert")).toContainText("Cannot load trash");
  await expect(main.getByText("Trash is empty")).toHaveCount(0);
  await main.getByRole("button", { name: "Retry" }).click();
  const empty = main.getByRole("button", { name: "Empty trash" });
  await expect(main.getByRole("listitem")).toHaveCount(200);
  await expect(empty).toBeDisabled();
  await main.getByRole("button", { name: "Load more maps" }).click();
  await expect(main.getByRole("listitem")).toHaveCount(201);
  await empty.click();
  const dialog = page.getByRole("dialog", { name: "Empty Trash" });
  await expect(dialog).toContainText("201");
  trash[0].deletedAt = "2026-12-02T08:00:00.123Z";
  trash.push({ ...summary("Added elsewhere"), deletedAt: date });
  await dialog.getByRole("button", { name: "Empty trash" }).click();
  await expect(main.getByRole("alert")).toContainText("Trash changed");
  expect(batches).toEqual([200]);
  await expect(main.getByRole("listitem")).toHaveCount(3);
  expect(trash[0].id).toBe(reTrashed);
  await expect(main.getByText("Added elsewhere")).toBeVisible();
  await empty.click();
  await expect(dialog).toContainText("3 mind maps");
  await dialog.getByRole("button", { name: "Empty trash" }).click();
  await expect(main.getByText("Trash is empty")).toBeVisible();
  expect(batches).toEqual([200, 3]);
});

test("after a failed second batch, retry only offers maps still in Trash", async ({ page }) => {
  await bootstrap(page, []);
  let trash = Array.from({ length: 201 }, (_, index) => ({ ...summary(`Deleted ${index + 1}`), deletedAt: date }));
  const lastId = trash[200].id;
  const batches: string[][] = [];
  await page.route("**/api/mindmaps/trash*", (route) => {
    const request = route.request();
    if (request.method() === "GET") {
      if (new URL(request.url()).searchParams.has("cursor")) return route.fulfill({ json: trash.slice(200) });
      return route.fulfill({ json: trash.slice(0, 200), headers: trash.length > 200 ? { [NEXT_MAPS_HEADER]: "second" } : {} });
    }
    expect(request.method()).toBe("POST");
    const ids = (request.postDataJSON().items as { id: string }[]).map((item) => item.id);
    batches.push(ids);
    if (batches.length === 2) return route.fulfill({ status: 503, json: { error: "Second batch unavailable" } });
    trash = trash.filter((item) => !ids.includes(item.id));
    return route.fulfill({ json: { deleted: ids.length, ids } });
  });
  await page.goto("/app/trash");
  const main = page.getByRole("main");
  const empty = main.getByRole("button", { name: "Empty trash" });
  const confirm = page.getByRole("dialog", { name: "Empty Trash" }).getByRole("button", { name: "Empty trash" });
  await main.getByRole("button", { name: "Load more maps" }).click();
  await empty.click();
  await confirm.click();
  await expect(main.getByRole("alert")).toContainText("Second batch unavailable");
  await expect(main.getByRole("listitem")).toHaveCount(1);
  await expect(main.getByText("Deleted 201", { exact: true })).toBeVisible();
  await empty.click();
  await confirm.click();
  await expect(main.getByText("Trash is empty")).toBeVisible();
  expect(batches[0]).toHaveLength(200);
  expect(batches.slice(1)).toEqual([[lastId], [lastId]]);
});

test("leaving a list invalidates its delayed next page", async ({ page }) => {
  await bootstrap(page, [summary("First page")], "second");
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const pattern = "**/api/mindmaps?cursor=second";
  await page.route(pattern, async (route) => {
    await hold;
    await route.fulfill({ json: [summary("Stale second page")] });
  });
  await page.goto("/app/personal");
  const main = page.getByRole("main");
  const more = main.getByRole("button", { name: "Load more maps" });
  const pending = page.waitForRequest(pattern);
  await more.click();
  await pending;
  await main.getByRole("link", { name: /new mind map/i }).click();
  await expect(page).toHaveURL("/app");
  const arriving = page.waitForResponse(pattern);
  release();
  await arriving;
  await page.goBack();
  await expect(more).toBeEnabled();
  await expect(main.getByText("Stale second page")).toHaveCount(0);
});
