import { MAP_ID, type MapAccess, type MindmapSummary } from "./drafts/shared.js";

export const PERSONAL = "personal";
export const SHARED = "shared";

export interface WorkspaceSummary { id: string; name: string; role: MapAccess; createdAt: string; memberCount?: number }
export interface WorkspaceGroup {
  id: string;
  name: string;
  workspace?: WorkspaceSummary;
  maps: MindmapSummary[];
  partial?: boolean;
}

export function isSharedWorkspace(space: WorkspaceSummary) {
  return space.role !== "owner" || (space.memberCount ?? 0) > 0;
}

export function spacePath(id: string) {
  return id === PERSONAL || id === SHARED ? `/app/${id}` : `/app/workspaces/${id}`;
}

export function spaceFromPath(path: string) {
  if (path === spacePath(PERSONAL)) return PERSONAL;
  if (path === spacePath(SHARED)) return SHARED;
  const id = /^\/app\/workspaces\/([^/]+)$/.exec(path)?.[1];
  return id && MAP_ID.test(id) ? id : null;
}

export function orderedGroups(groups: WorkspaceGroup[], order: string[]) {
  const remaining = new Map(groups.map((group) => [group.id, group]));
  const result: WorkspaceGroup[] = [];
  for (const id of order) {
    const group = remaining.get(id);
    if (group) { result.push(group); remaining.delete(id); }
  }
  return [...result, ...remaining.values()];
}

export function mapGroupId(map: MindmapSummary, groups: ReadonlyMap<string, WorkspaceGroup>) {
  return map.workspaceId && groups.has(map.workspaceId) ? map.workspaceId : map.access === "owner" ? PERSONAL : SHARED;
}

export interface BuildWorkspaceGroupsOptions {
  pendingInviteCount?: number;
  pageId?: string | null;
  showShared?: boolean;
  partial?: boolean;
}

export function sortMapsByUpdatedAt(items: readonly MindmapSummary[]) {
  return [...items].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export type WorkspaceEntry = MindmapSummary & { cached?: boolean };

export function mergeMapPage(
  current: readonly WorkspaceEntry[], atRequest: readonly WorkspaceEntry[], page: readonly MindmapSummary[], append: boolean,
) {
  const before = new Map(atRequest.map((item) => [item.id, item]));
  const latest = new Map(current.map((item) => [item.id, item]));
  const merged = new Map<string, WorkspaceEntry>();
  for (const item of current) {
    if (append || before.get(item.id) !== item || item.localOnly) merged.set(item.id, item);
    else if (item.hasPendingDraft) merged.set(item.id, { ...item, cached: true });
  }
  for (const remote of page) {
    const item = latest.get(remote.id);
    if (before.get(remote.id) !== item) continue;
    if (item?.localOnly || (append && item && !item.cached && (item.revision ?? 0) > (remote.revision ?? 0))) continue;
    merged.set(remote.id, item?.hasPendingDraft ? { ...remote, hasPendingDraft: true } : remote);
  }
  return sortMapsByUpdatedAt(Array.from(merged.values()));
}

export function recentVisibleMaps(maps: readonly MindmapSummary[], limit = 6) {
  return sortMapsByUpdatedAt(maps).slice(0, limit);
}

export function shouldShowSharedGroup(sharedMapCount: number, pendingInviteCount: number, pageId?: string | null) {
  return sharedMapCount > 0 || pendingInviteCount > 0 || pageId === SHARED;
}

export function resolveHomeViewAllPath(
  groups: Pick<ReturnType<typeof buildWorkspaceGroups>, "personal" | "shared" | "workspaces">,
) {
  if (groups.personal.maps.length > 0) return spacePath(PERSONAL);
  const firstWorkspace = groups.workspaces.find((group) => group.maps.length > 0);
  if (firstWorkspace) return spacePath(firstWorkspace.id);
  if (groups.shared.maps.length > 0) return spacePath(SHARED);
  return spacePath(PERSONAL);
}

export function buildWorkspaceGroups(
  workspaces: WorkspaceSummary[],
  maps: MindmapSummary[],
  order: string[],
  personalName: string,
  sharedName: string,
  options?: BuildWorkspaceGroupsOptions,
) {
  const personal: WorkspaceGroup = { id: PERSONAL, name: personalName, maps: [] };
  const shared: WorkspaceGroup = { id: SHARED, name: sharedName, maps: [] };
  const spaceGroups: WorkspaceGroup[] = workspaces.map((workspace) => ({ id: workspace.id, name: workspace.name, workspace, maps: [] }));
  const byId = new Map<string, WorkspaceGroup>([
    [PERSONAL, personal],
    [SHARED, shared],
    ...spaceGroups.map((group): [string, WorkspaceGroup] => [group.id, group]),
  ]);
  if (options?.partial) for (const group of byId.values()) group.partial = true;
  for (const map of maps) byId.get(mapGroupId(map, byId))!.maps.push(map);
  const showShared = options?.showShared ?? (options?.partial || shouldShowSharedGroup(shared.maps.length, options?.pendingInviteCount ?? 0, options?.pageId));
  return {
    library: showShared ? [personal, shared] : [personal],
    workspaces: orderedGroups(spaceGroups, order),
    personal,
    shared,
    showShared,
    byId,
  };
}
