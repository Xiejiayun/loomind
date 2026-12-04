import { describe, expect, it } from "vitest";
import type { MindmapSummary } from "../src/drafts/shared.js";
import { buildWorkspaceGroups, isSharedWorkspace, PERSONAL, SHARED, spaceFromPath, spacePath, type WorkspaceSummary } from "../src/workspace-groups.js";

const space = (name: string, role: WorkspaceSummary["role"], memberCount?: number): WorkspaceSummary => ({
  id: crypto.randomUUID(),
  name,
  role,
  createdAt: "",
  ...(memberCount !== undefined ? { memberCount } : {}),
});
const map = (title: string, access: MindmapSummary["access"], workspaceId: string | null = null): MindmapSummary => ({ id: crypto.randomUUID(), title, access, workspaceId, updatedAt: "" });

describe("workspace navigation", () => {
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
    expect(groups.library.map((group) => group.id)).toEqual([PERSONAL, SHARED]);
    expect(groups.workspaces.map((group) => group.id)).toEqual([second.id, own.id, first.id, added.id]);
    for (const id of groups.byId.keys()) expect(spaceFromPath(spacePath(id))).toBe(id);
  });
});
