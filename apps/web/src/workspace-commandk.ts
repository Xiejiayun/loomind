import { LOCALE_LIST, type Locale } from "@mindmap/core/i18n";
import type { MindmapSummary } from "./drafts/shared.js";
import { isSharedWorkspace, PERSONAL, SHARED, spacePath, type WorkspaceSummary } from "./workspace-groups.js";

export type WorkspaceCommandGroup = "ai" | "maps" | "actions" | "knowledge";

export interface KnowledgeHit {
  mapId: string;
  mapTitle: string;
  sheetId: string;
  topicId: string;
  title: string;
  snippet: string;
}

export interface WorkspaceCommandItem {
  id: string;
  group: WorkspaceCommandGroup;
  kind: "ai" | "map" | "new-map" | "import-file" | "templates" | "theme" | "locale" | "space" | "knowledge";
  label: string;
  meta?: string;
  accent?: boolean;
  mapId?: string;
  sheetId?: string;
  topicId?: string;
  spaceId?: string;
  targetLocale?: Locale;
  prompt?: string;
}

export interface WorkspaceCommandInput {
  query: string;
  intlLocale: string;
  maps: MindmapSummary[];
  workspaces: WorkspaceSummary[];
  showShared?: boolean;
  knowledgeHits?: KnowledgeHit[];
  labels: {
    myMaps: string;
    sharedMaps: string;
    createWithAi: (prompt: string) => string;
    newMap: string;
    importFile?: string;
    browseTemplates?: string;
    toggleTheme: string;
    toggleLang: string;
    switchToLang?: (nativeName: string) => string;
    currentLocale?: Locale;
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

  const localeItems: WorkspaceCommandItem[] = input.labels.switchToLang
    ? LOCALE_LIST.filter((meta) => meta.code !== input.labels.currentLocale).map((meta) => ({
        id: `action:locale:${meta.code}`,
        group: "actions",
        kind: "locale",
        label: input.labels.switchToLang!(meta.nativeName),
        meta: meta.englishName !== meta.nativeName ? meta.englishName : undefined,
        targetLocale: meta.code,
      }))
    : [{ id: "action:locale", group: "actions", kind: "locale", label: input.labels.toggleLang }];

  const showShared = input.showShared ?? true;

  const actionItems: WorkspaceCommandItem[] = [
    { id: "action:new-map", group: "actions", kind: "new-map", label: input.labels.newMap },
    ...(input.labels.importFile ? [{ id: "action:import-file", group: "actions" as const, kind: "import-file" as const, label: input.labels.importFile }] : []),
    ...(input.labels.browseTemplates ? [{ id: "action:templates", group: "actions" as const, kind: "templates" as const, label: input.labels.browseTemplates }] : []),
    { id: "action:theme", group: "actions", kind: "theme", label: input.labels.toggleTheme },
    ...localeItems,
    { id: `space:${PERSONAL}`, group: "actions", kind: "space", label: input.labels.openCollection(input.labels.myMaps), spaceId: PERSONAL },
    ...(showShared
      ? [{ id: `space:${SHARED}`, group: "actions" as const, kind: "space" as const, label: input.labels.openCollection(input.labels.sharedMaps), spaceId: SHARED }]
      : []),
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

  for (const hit of input.knowledgeHits ?? []) {
    items.push({
      id: `knowledge:${hit.mapId}:${hit.sheetId}:${hit.topicId}`,
      group: "knowledge",
      kind: "knowledge",
      label: hit.title,
      meta: hit.mapTitle,
      mapId: hit.mapId,
      sheetId: hit.sheetId,
      topicId: hit.topicId,
    });
  }

  return items;
}

export function clampCommandIndex(index: number, count: number): number {
  if (count <= 0) return -1;
  if (!Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.trunc(index), count - 1);
}

export function commandOptionDomId(itemId: string): string {
  return `lm-cmdk-opt-${itemId}`;
}

export function commandTargetPath(item: Pick<WorkspaceCommandItem, "kind" | "mapId" | "topicId" | "spaceId">): string | null {
  if (item.kind === "knowledge" && item.mapId && item.topicId) {
    return `/app/mindmaps/${item.mapId}?topic=${encodeURIComponent(item.topicId)}`;
  }
  if (item.kind === "map" && item.mapId) {
    return `/app/mindmaps/${item.mapId}`;
  }
  if (item.kind === "new-map") {
    return "/app";
  }
  if (item.kind === "space" && item.spaceId) {
    return spacePath(item.spaceId);
  }
  return null;
}

export function stepCommandIndex(
  current: number,
  key: string,
  count: number,
): number | null {
  if (count <= 0) return null;
  const safeCurrent = clampCommandIndex(current, count);
  if (key === "ArrowDown") return (safeCurrent + 1) % count;
  if (key === "ArrowUp") return (safeCurrent - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
