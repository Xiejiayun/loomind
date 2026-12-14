import { expect, test } from "@playwright/test";
import { documentFromTopic } from "../src/outline.js";
import { useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

test("deletes mind maps from home recent cards, sidebar, editor toolbar, and purges them in Trash", async ({ page }) => {
  await useLocalFixtures(page, true);
  const personalA = crypto.randomUUID();
  const personalB = crypto.randomUUID();
  const spaceId = crypto.randomUUID();
  const spaceMapId = crypto.randomUUID();

  const maps = new Map<string, { id: string; title: string; workspaceId: string | null; access: "owner"; revision: number; updatedAt: string; deletedAt?: string }>([
    [personalA, { id: personalA, title: "Home Map", workspaceId: null, access: "owner", revision: 1, updatedAt: "2026-12-06T12:00:00.000Z" }],
    [personalB, { id: personalB, title: "Sidebar Map", workspaceId: null, access: "owner", revision: 1, updatedAt: "2026-12-06T11:00:00.000Z" }],
    [spaceMapId, { id: spaceMapId, title: "Editor Map", workspaceId: spaceId, access: "owner", revision: 1, updatedAt: "2026-12-06T10:00:00.000Z" }],
  ]);

  const docs = new Map<string, ReturnType<typeof documentFromTopic>>([
    [personalA, documentFromTopic("Home Map")],
    [personalB, documentFromTopic("Sidebar Map")],
    [spaceMapId, documentFromTopic("Editor Map")],
  ]);

  const workspaces = [{ id: spaceId, name: "Product Space", role: "owner", memberCount: 0, createdAt: "2026-12-01T00:00:00.000Z" }];
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: workspaces }));
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: { maps: [...maps.values()].filter((map) => !map.deletedAt), workspaces, order: [spaceId], inboxInvites: [] },
  }));

  await page.route("**/api/mindmaps**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();

    if (url.pathname === "/api/mindmaps" && method === "GET") {
      return route.fulfill({ json: [...maps.values()].filter((m) => !m.deletedAt) });
    }
    if (url.pathname === "/api/mindmaps/trash" && method === "GET") {
      return route.fulfill({ json: [...maps.values()].filter((m) => Boolean(m.deletedAt)) });
    }
    if (url.pathname === "/api/mindmaps/trash" && method === "POST") {
      const { items } = req.postDataJSON() as { items: { id: string; revision: number; deletedAt: string }[] };
      const ids: string[] = [];
      for (const item of items) {
        const map = maps.get(item.id);
        if (map?.deletedAt && map.deletedAt === item.deletedAt && map.revision === item.revision) {
          maps.delete(item.id);
          ids.push(item.id);
        }
      }
      return route.fulfill({ json: { deleted: ids.length, ids } });
    }

    const backlinksMatch = /^\/api\/mindmaps\/([^/]+)\/backlinks$/.exec(url.pathname);
    if (backlinksMatch) return route.fulfill({ json: { backlinks: [] } });
    const commentsMatch = /^\/api\/mindmaps\/([^/]+)\/comments$/.exec(url.pathname);
    if (commentsMatch) return route.fulfill({ json: { threads: [], viewersCanComment: false, unread: 0 } });
    const aiChatMatch = /^\/api\/mindmaps\/([^/]+)\/ai-chat$/.exec(url.pathname);
    if (aiChatMatch) return route.fulfill({ json: { messages: [] } });
    const collabMatch = /^\/api\/mindmaps\/([^/]+)\/collab$/.exec(url.pathname);
    if (collabMatch) return route.fulfill({ json: { updates: [], peers: [], cursor: 0 } });

    const singleMatch = /^\/api\/mindmaps\/([^/]+)$/.exec(url.pathname);
    if (singleMatch) {
      const id = singleMatch[1];
      const item = maps.get(id);
      if (method === "GET") {
        if (!item || item.deletedAt) return route.fulfill({ json: { revision: 0, document: null } });
        return route.fulfill({ json: { revision: item.revision, document: docs.get(id) } });
      }
      if (method === "DELETE") {
        if (!item) return route.fulfill({ status: 404, json: { error: "Not found" } });
        if (url.searchParams.get("trash") === "true") {
          item.deletedAt = "2026-12-07T00:00:00.000Z";
          return route.fulfill({ json: { deleted: true, trashed: true } });
        }
        maps.delete(id);
        return route.fulfill({ json: { deleted: true } });
      }
    }
    return route.fallback();
  });

  // 1. Delete from Home Recent card
  await page.goto("/app");
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Home Map" })).toBeVisible();
  await main.getByRole("listitem").filter({ hasText: "Home Map" }).hover();
  await main.getByRole("button", { name: "Delete Home Map" }).click();
  const mapDialog = page.getByRole("dialog", { name: "Delete Mind Map" });
  await expect(mapDialog).toBeVisible();
  await mapDialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(mapDialog).toBeHidden();
  await expect(main.getByRole("link", { name: "Home Map" })).toHaveCount(0);

  // 2. Delete from Left Sidebar (Personal expanded)
  const sidebar = page.locator("#lm-workspace-sidebar");
  await expect(sidebar.getByRole("link", { name: "Sidebar Map" })).toBeVisible();
  await sidebar.locator(".lm-space-map-row").filter({ hasText: "Sidebar Map" }).hover();
  await sidebar.getByRole("button", { name: "Delete Sidebar Map" }).click();
  await expect(mapDialog).toBeVisible();
  await mapDialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(sidebar.getByRole("link", { name: "Sidebar Map" })).toHaveCount(0);

  // 3. Open Editor Map, delete from Editor Top Bar -> smoothly returns to its workspace without 404
  await sidebar.getByRole("button", { name: "Toggle mind maps in Product Space" }).click();
  await sidebar.getByRole("link", { name: "Editor Map" }).click();
  await expect(page).toHaveURL(`/app/mindmaps/${spaceMapId}`);
  await expect(page.getByRole("application")).toBeVisible();
  const nav = page.locator(".lm-editor-navigation");
  await nav.getByRole("button", { name: "More actions" }).click();
  await nav.getByRole("menuitem", { name: "Delete Editor Map" }).click();
  await expect(mapDialog).toBeVisible();
  await mapDialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(page).toHaveURL(`/app/workspaces/${spaceId}`);
  await expect(page.getByRole("heading", { level: 1, name: /Product Space/ })).toBeVisible();
  await expect(page.getByText("Mind map not found")).toHaveCount(0);

  // 4. Open Trash -> permanently delete one, then Empty Trash for the rest
  await sidebar.getByRole("link", { name: "Trash" }).click();
  await expect(page).toHaveURL("/app/trash");
  await expect(main.getByRole("listitem")).toHaveCount(3);
  await main.getByRole("listitem").filter({ hasText: "Home Map" }).getByRole("button", { name: "Delete forever" }).click();
  const permDialog = page.getByRole("dialog", { name: "Delete Permanently" });
  await expect(permDialog).toBeVisible();
  await permDialog.getByRole("button", { name: "Delete forever" }).click();
  await expect(main.getByRole("listitem")).toHaveCount(2);

  await main.getByRole("button", { name: "Empty trash" }).click();
  const emptyDialog = page.getByRole("dialog", { name: "Empty Trash" });
  await expect(emptyDialog).toBeVisible();
  await emptyDialog.getByRole("button", { name: "Empty trash" }).click();
  await expect(main.getByText("Trash is empty")).toBeVisible();
});

test("deletes owned workspaces (with optional trashOwnedMaps) and leaves joined workspaces from the sidebar", async ({ page }) => {
  await useLocalFixtures(page, true);
  const ownedKeepId = crypto.randomUUID();
  const ownedTrashId = crypto.randomUUID();
  const joinedId = crypto.randomUUID();
  const mapInKeep = crypto.randomUUID();
  const mapInTrash = crypto.randomUUID();
  const mapInJoined = crypto.randomUUID();

  const deleteRequests: Array<{ id: string; trashOwnedMaps: boolean }> = [];
  const leaveRequests: string[] = [];

  const workspaces = [
    { id: ownedKeepId, name: "Keep Maps Space", role: "owner", memberCount: 0, createdAt: "2026-12-03T00:00:00.000Z" },
    { id: ownedTrashId, name: "Trash Maps Space", role: "owner", memberCount: 0, createdAt: "2026-12-02T00:00:00.000Z" },
    { id: joinedId, name: "Joined Space", role: "editor", memberCount: 3, createdAt: "2026-12-01T00:00:00.000Z" },
  ];
  const maps = [
    { id: mapInKeep, title: "Kept Map", workspaceId: ownedKeepId, access: "owner", updatedAt: "2026-12-06T12:00:00.000Z" },
    { id: mapInTrash, title: "Trashed With Space", workspaceId: ownedTrashId, access: "owner", updatedAt: "2026-12-06T11:00:00.000Z" },
    { id: mapInJoined, title: "Team Map", workspaceId: joinedId, access: "editor", updatedAt: "2026-12-06T10:00:00.000Z" },
  ];
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: { maps, workspaces, order: workspaces.map((space) => space.id), inboxInvites: [] },
  }));
  await page.route("**/api/workspaces**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/workspaces" && req.method() === "GET") {
      return route.fulfill({ json: workspaces });
    }
    const delMatch = /^\/api\/workspaces\/([^/]+)$/.exec(url.pathname);
    if (delMatch && req.method() === "DELETE") {
      const trashOwnedMaps = url.searchParams.get("trashOwnedMaps") === "true";
      deleteRequests.push({ id: delMatch[1], trashOwnedMaps });
      return route.fulfill({ json: trashOwnedMaps ? { deleted: true, trashedOwnedMaps: 1 } : { deleted: true } });
    }
    const leaveMatch = /^\/api\/workspaces\/([^/]+)\/leave$/.exec(url.pathname);
    if (leaveMatch && req.method() === "POST") {
      leaveRequests.push(leaveMatch[1]);
      return route.fulfill({ json: { left: true } });
    }
    return route.fallback();
  });

  await page.route("**/api/mindmaps", (route) => route.fulfill({ json: maps }));

  await page.goto("/app");
  const sidebar = page.locator("#lm-workspace-sidebar");
  const workspacesSection = sidebar.getByRole("region", { name: "Select workspace" });

  // 1. Delete "Keep Maps Space" from sidebar without checking trashOwnedMaps -> stays on /app and moves map to Personal
  await workspacesSection.locator(".lm-space-row").filter({ hasText: "Keep Maps Space" }).hover();
  await workspacesSection.getByRole("button", { name: "Delete workspace: Keep Maps Space" }).click();
  const deleteSpaceDialog = page.getByRole("dialog", { name: "Delete Workspace" });
  await expect(deleteSpaceDialog).toBeVisible();
  await expect(deleteSpaceDialog.getByRole("checkbox")).not.toBeChecked();
  await deleteSpaceDialog.getByRole("button", { name: "Delete Workspace" }).click();
  await expect(deleteSpaceDialog).toBeHidden();
  await expect(page).toHaveURL("/app");
  expect(deleteRequests[0]).toEqual({ id: ownedKeepId, trashOwnedMaps: false });
  await expect(sidebar.getByRole("link", { name: "Kept Map" })).toBeVisible();

  // 2. Delete "Trash Maps Space" while viewing its space page with checkbox checked -> navigates to Personal & removes map
  await workspacesSection.getByRole("button", { name: "Toggle mind maps in Trash Maps Space" }).click();
  await workspacesSection.getByRole("link", { name: "Open space list" }).click();
  await expect(page).toHaveURL(`/app/workspaces/${ownedTrashId}`);
  await page.getByRole("main").getByRole("button", { name: "Delete workspace" }).click();
  await expect(deleteSpaceDialog).toBeVisible();
  await deleteSpaceDialog.getByRole("checkbox").check();
  await deleteSpaceDialog.getByRole("button", { name: "Delete Workspace" }).click();
  await expect(page).toHaveURL("/app/personal");
  expect(deleteRequests[1]).toEqual({ id: ownedTrashId, trashOwnedMaps: true });
  await expect(page.getByRole("main").getByRole("link", { name: "Kept Map" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Trashed With Space" })).toHaveCount(0);

  // 3. Leave "Joined Space" from sidebar -> removes workspace and its non-owner map
  await workspacesSection.locator(".lm-space-row").filter({ hasText: "Joined Space" }).hover();
  await workspacesSection.getByRole("button", { name: "Leave workspace: Joined Space" }).click();
  const leaveDialog = page.getByRole("dialog", { name: "Leave Workspace" });
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByRole("button", { name: "Leave Workspace" }).click();
  await expect(leaveDialog).toBeHidden();
  expect(leaveRequests).toEqual([joinedId]);
  await expect(workspacesSection.getByText("Joined Space")).toHaveCount(0);
});
