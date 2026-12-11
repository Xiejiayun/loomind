import { MAP_ID, type MapAccess, type MindmapSummary } from "./drafts/shared.js";

export const PERSONAL = "personal";
export const SHARED = "shared";

export interface WorkspaceSummary { id: string; name: string; role: MapAccess; createdAt: string; memberCount?: number }
export interface WorkspaceGroup {
  id: string;
  name: string;
  workspace?: WorkspaceSummary;
  maps: MindmapSummary[];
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
}

export function sortMapsByUpdatedAt(items: readonly MindmapSummary[]) {
  return [...items].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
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
  for (const map of maps) byId.get(mapGroupId(map, byId))!.maps.push(map);
  const showShared = options?.showShared ?? shouldShowSharedGroup(shared.maps.length, options?.pendingInviteCount ?? 0, options?.pageId);
  return {
    library: showShared ? [personal, shared] : [personal],
    workspaces: orderedGroups(spaceGroups, order),
    personal,
    shared,
    showShared,
    byId,
  };
}
