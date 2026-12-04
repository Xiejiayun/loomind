import type { MindmapSummary } from "./drafts/shared.js";
import { isSharedWorkspace, PERSONAL, SHARED, type WorkspaceSummary } from "./workspace-groups.js";

export type WorkspaceCommandGroup = "ai" | "maps" | "actions";

export interface WorkspaceCommandItem {
  id: string;
  group: WorkspaceCommandGroup;
  kind: "ai" | "map" | "new-map" | "theme" | "locale" | "space";
  label: string;
  meta?: string;
  accent?: boolean;
  mapId?: string;
  spaceId?: string;
  prompt?: string;
}

export interface WorkspaceCommandInput {
  query: string;
  intlLocale: string;
  maps: MindmapSummary[];
  workspaces: WorkspaceSummary[];
  labels: {
    myMaps: string;
    sharedMaps: string;
    createWithAi: (prompt: string) => string;
    newMap: string;
    toggleTheme: string;
    toggleLang: string;
    openCollection: (name: string) => string;
    switchSpace: (name: string) => string;
    readOnly: string;
    canEdit: string;
    workspaceSharedMeta: string;
  };
  formatTime: (updatedAt: string) => string;
}

export function buildWorkspaceCommandItems(input: WorkspaceCommandInput): WorkspaceCommandItem[] {
  const trimmed = input.query.trim();
  const q = trimmed.toLocaleLowerCase(input.intlLocale);
  const items: WorkspaceCommandItem[] = [];

  if (trimmed) {
    items.push({
      id: "ai-create",
      group: "ai",
      kind: "ai",
      label: input.labels.createWithAi(trimmed),
      accent: true,
      prompt: trimmed,
    });
  }

  const matchedMaps = (
    q ? input.maps.filter((m) => m.title.toLocaleLowerCase(input.intlLocale).includes(q)) : input.maps
  ).slice(0, 6);
  for (const m of matchedMaps) {
    items.push({
      id: `map:${m.id}`,
      group: "maps",
      kind: "map",
      label: m.title,
      meta: input.formatTime(m.updatedAt),
      mapId: m.id,
    });
  }

  const actionItems: WorkspaceCommandItem[] = [
    { id: "action:new-map", group: "actions", kind: "new-map", label: input.labels.newMap },
    { id: "action:theme", group: "actions", kind: "theme", label: input.labels.toggleTheme },
    { id: "action:locale", group: "actions", kind: "locale", label: input.labels.toggleLang },
    { id: `space:${PERSONAL}`, group: "actions", kind: "space", label: input.labels.openCollection(input.labels.myMaps), spaceId: PERSONAL },
    { id: `space:${SHARED}`, group: "actions", kind: "space", label: input.labels.openCollection(input.labels.sharedMaps), spaceId: SHARED },
    ...input.workspaces.map<WorkspaceCommandItem>((ws) => ({
      id: `space:${ws.id}`,
      group: "actions",
      kind: "space",
      label: input.labels.switchSpace(ws.name),
      meta: ws.role === "viewer"
        ? input.labels.readOnly
        : ws.role === "editor"
          ? input.labels.canEdit
          : isSharedWorkspace(ws)
            ? input.labels.workspaceSharedMeta
            : undefined,
      spaceId: ws.id,
    })),
  ];

  for (const item of actionItems) {
    if (!q || item.label.toLocaleLowerCase(input.intlLocale).includes(q)) {
      items.push(item);
    }
  }

  return items;
}

export function stepCommandIndex(
  current: number,
  key: string,
  count: number,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return (current + 1) % count;
  if (key === "ArrowUp") return (current - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
