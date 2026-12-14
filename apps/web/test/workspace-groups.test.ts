import { describe, expect, it } from "vitest";
import type { MindmapSummary } from "../src/drafts/shared.js";
import {
  buildWorkspaceGroups,
  isSharedWorkspace,
  mergeMapPage,
  PERSONAL,
  recentVisibleMaps,
  resolveHomeViewAllPath,
  SHARED,
  shouldShowSharedGroup,
  spaceFromPath,
  spacePath,
  type WorkspaceSummary,
} from "../src/workspace-groups.js";

const space = (name: string, role: WorkspaceSummary["role"], memberCount?: number): WorkspaceSummary => ({
  id: crypto.randomUUID(),
  name,
  role,
  createdAt: "",
  ...(memberCount !== undefined ? { memberCount } : {}),
});
const map = (
  title: string,
  access: MindmapSummary["access"],
  workspaceId: string | null = null,
  updatedAt = "",
): MindmapSummary => ({ id: crypto.randomUUID(), title, access, workspaceId, updatedAt });

describe("workspace navigation", () => {
  it("merges once by id and never resurrects a deleted entry or overwrites an edit made during a request", () => {
    const first = map("First", "owner"), second = map("Second", "owner"), third = map("Third", "editor");
    const edited = { ...second, title: "Local edit" };
    const prior = [first, second];
    const merged = mergeMapPage([edited], prior, [first, second, third, third], true);
    expect(merged).toEqual([edited, third]);
    const newer = { ...third, revision: 4 };
    expect(mergeMapPage([newer], [newer], [{ ...third, revision: 3 }], true)).toEqual([newer]);
  });

  it("restarts paging without losing pending drafts or granting cached access to a missing cloud map", () => {
    const local = { ...map("New", "owner"), localOnly: true };
    const pending = { ...map("Unsent", "editor"), hasPendingDraft: true };
    const old = map("No longer shared", "viewer");
    const current = [local, pending, old];
    const reset = mergeMapPage(current, current, [], false);
    expect(reset).toEqual([local, { ...pending, cached: true }]);
    const match = { ...pending, access: "viewer" as const, revision: 4 };
    expect(mergeMapPage(reset, reset, [match], true)).toEqual([local, match]);
  });

  it("keeps unrepresented groups discoverable until the final page", () => {
    const saved = space("Saved", "owner");
    const groups = buildWorkspaceGroups([saved], [map("One", "owner")], [], "My maps", "Shared", { partial: true });
    expect(groups.showShared).toBe(true);
    expect(groups.library.map((group) => group.id)).toEqual([PERSONAL, SHARED]);
    expect(groups.shared.partial).toBe(true);
    expect(groups.workspaces[0].partial).toBe(true);
    expect(buildWorkspaceGroups([saved], [], [], "My maps", "Shared").showShared).toBe(false);
  });

  it("keeps owned and joined workspaces flat while routing only direct shares to Shared maps", () => {
    const own = space("Work", "owner", 0), joined = space("Team", "editor", 2), external = crypto.randomUUID();
    const maps = [map("Mine", "owner"), map("From a friend", "viewer"), map("External", "editor", external),
      map("Mine without membership", "owner", external), map("Teammate's contribution", "editor", own.id), map("Mine in Team", "owner", joined.id)];
    const groups = buildWorkspaceGroups([joined, own], maps, [], "Personal", "Shared maps");
    expect(groups.library.map((group) => group.id)).toEqual([PERSONAL, SHARED]);
    expect(groups.workspaces.map((group) => group.id)).toEqual([joined.id, own.id]);
    expect(groups.byId.get(PERSONAL)?.maps).toEqual([maps[0], maps[3]]);
    expect(groups.shared.maps).toEqual([maps[1], maps[2]]);
    expect(groups.byId.get(own.id)?.maps).toEqual([maps[4]]);
    expect(groups.byId.get(joined.id)?.maps).toEqual([maps[5]]);
    expect(groups.byId.has(external)).toBe(false);
    expect(isSharedWorkspace(own)).toBe(false);
    expect(isSharedWorkspace(joined)).toBe(true);
    expect(isSharedWorkspace(space("Shared by me", "owner", 1))).toBe(true);
  });

  it("orders owned and joined workspaces together, ignores legacy personal/shared entries and appends newly accessible workspaces", () => {
    const own = space("Work", "owner"), added = space("New", "owner"), first = space("A", "viewer"), second = space("B", "editor");
    const order = [second.id, SHARED, PERSONAL, own.id, first.id, crypto.randomUUID(), own.id];
    const groups = buildWorkspaceGroups([added, first, own, second], [], order, "个人空间", "共享导图");
    expect(groups.library.map((group) => group.id)).toEqual([PERSONAL]);
    expect(groups.byId.has(SHARED)).toBe(true);
    expect(groups.workspaces.map((group) => group.id)).toEqual([second.id, own.id, first.id, added.id]);
    for (const id of groups.byId.keys()) expect(spaceFromPath(spacePath(id))).toBe(id);
  });

  it("demotes Shared maps from sidebar library unless shared maps, pending invites, or /app/shared is active", () => {
    expect(shouldShowSharedGroup(0, 0, null)).toBe(false);
    expect(shouldShowSharedGroup(0, 0, PERSONAL)).toBe(false);
    expect(shouldShowSharedGroup(1, 0, PERSONAL)).toBe(true);
    expect(shouldShowSharedGroup(0, 2, null)).toBe(true);
    expect(shouldShowSharedGroup(0, 0, SHARED)).toBe(true);

    const hidden = buildWorkspaceGroups([], [map("Solo", "owner")], [], "Personal", "Shared maps", {
      pendingInviteCount: 0,
      pageId: null,
    });
    expect(hidden.showShared).toBe(false);
    expect(hidden.library.map((group) => group.id)).toEqual([PERSONAL]);
    expect(hidden.byId.get(SHARED)).toEqual({ id: SHARED, name: "Shared maps", maps: [] });

    const withInvites = buildWorkspaceGroups([], [], [], "Personal", "Shared maps", {
      pendingInviteCount: 1,
      pageId: null,
    });
    expect(withInvites.showShared).toBe(true);
    expect(withInvites.library.map((group) => group.id)).toEqual([PERSONAL, SHARED]);

    const onSharedRoute = buildWorkspaceGroups([], [], [], "Personal", "Shared maps", {
      pendingInviteCount: 0,
      pageId: SHARED,
    });
    expect(onSharedRoute.showShared).toBe(true);
    expect(onSharedRoute.library.map((group) => group.id)).toEqual([PERSONAL, SHARED]);
  });

  it("aggregates top 6 recent maps across all visible spaces sorted by updatedAt descending", () => {
    const team = space("Team", "editor", 2);
    const allMaps = [
      map("Oldest", "owner", null, "2026-01-01T00:00:00Z"),
      map("Shared direct", "viewer", null, "2026-01-07T00:00:00Z"),
      map("Team newest", "editor", team.id, "2026-01-08T00:00:00Z"),
      map("Personal 4", "owner", null, "2026-01-04T00:00:00Z"),
      map("Team 6", "owner", team.id, "2026-01-06T00:00:00Z"),
      map("Personal 5", "owner", null, "2026-01-05T00:00:00Z"),
      map("Personal 3", "owner", null, "2026-01-03T00:00:00Z"),
      map("Local draft", "owner", null, ""),
    ];
    expect(recentVisibleMaps(allMaps).map((item) => item.title)).toEqual([
      "Team newest",
      "Shared direct",
      "Team 6",
      "Personal 5",
      "Personal 4",
      "Personal 3",
    ]);
  });

  it("resolves Home View all link to Personal when populated, otherwise first non-empty group, else Personal", () => {
    const emptyWs = space("Empty", "owner", 0);
    const activeWs = space("Active", "editor", 2);

    const personalHasMaps = buildWorkspaceGroups(
      [emptyWs, activeWs],
      [map("Personal map", "owner", null), map("Team map", "editor", activeWs.id)],
      [emptyWs.id, activeWs.id],
      "Personal",
      "Shared maps",
    );
    expect(resolveHomeViewAllPath(personalHasMaps)).toBe(spacePath(PERSONAL));

    const onlyWorkspaceHasMaps = buildWorkspaceGroups(
      [emptyWs, activeWs],
      [map("Team map", "editor", activeWs.id)],
      [emptyWs.id, activeWs.id],
      "Personal",
      "Shared maps",
    );
    expect(resolveHomeViewAllPath(onlyWorkspaceHasMaps)).toBe(spacePath(activeWs.id));

    const onlySharedHasMaps = buildWorkspaceGroups(
      [emptyWs],
      [map("Direct share", "viewer", null)],
      [emptyWs.id],
      "Personal",
      "Shared maps",
    );
    expect(resolveHomeViewAllPath(onlySharedHasMaps)).toBe(spacePath(SHARED));

    const allEmpty = buildWorkspaceGroups([emptyWs], [], [emptyWs.id], "Personal", "Shared maps");
    expect(resolveHomeViewAllPath(allEmpty)).toBe(spacePath(PERSONAL));
  });
});
