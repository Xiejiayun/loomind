import { getLocale } from "@mindmap/core/i18n";
import type { PeerPresence } from "@mindmap/core";
import { ApiError } from "./api.js";
import { captureDbBookmark, dbBookmarkHeaders } from "./db-bookmark.js";
import type { CollabSession } from "./drafts/collab.js";
import type { ReviewDetail, ReviewList, ReviewMessage, ReviewThread } from "./drafts/reviews.js";
import { OWNER_HEADER, type MapAccess } from "./drafts/shared.js";
import { getWebMessages } from "./i18n.js";

export interface PeerViewport {
  x: number;
  y: number;
  scale: number;
  sheetId?: string;
}

export type ExtendedPeerPresence = PeerPresence & {
  email?: string;
  viewport?: PeerViewport;
  presenting?: boolean;
};

export interface CollabSyncMeta {
  myRole: MapAccess;
  reviewRevision: number;
  latestReviewId: number;
  openReviewCount: number;
  unreadReviewCount: number;
  latestDocRevision: number;
  viewersCanComment: boolean;
}

export interface CollabAccessChangeEvent {
  kind: "role_changed" | "revoked";
  previousRole?: MapAccess;
  nextRole: MapAccess | null;
  status?: number;
}

/**
 * Runtime-safe interface over CollabSession's extended multiplayer methods
 * (added in @collab-backend's branch) so UI code typechecks cleanly both
 * standalone and after branch integration.
 */
export interface ExtendedCollabSession extends CollabSession {
  setLocalViewport?: (viewport: PeerViewport | null) => void;
  setPresenting?: (presenting: boolean) => void;
  setAiBurstActive?: (active: boolean) => void;
  onSyncMeta?: (listener: (meta: CollabSyncMeta) => void) => () => void;
  onAccessChanged?: (listener: (event: CollabAccessChangeEvent) => void) => () => void;
  getLastSyncMeta?: () => CollabSyncMeta | null;
}

export type NotificationItemKind = "mention" | "review" | "invite";

export interface NotificationItem {
  id: string;
  kind: NotificationItemKind;
  mapId?: string;
  mapTitle?: string;
  workspaceId?: string;
  workspaceName?: string;
  resourceType?: "workspace" | "mindmap";
  resourceId?: string;
  inviteId?: string;
  inviteRole?: "editor" | "viewer";
  threadId?: number;
  sheetId?: string;
  topicId?: string;
  topicTitle?: string;
  author: string;
  excerpt: string;
  createdAt: string;
  read: boolean;
}

export interface NotificationInboxResponse {
  items: NotificationItem[];
  unreadCount: number;
  unreadMentions: number;
  unreadReviews: number;
  pendingInvites: number;
}

export interface DirectoryMember {
  subject: string;
  email: string | null;
  role: MapAccess;
  isOwner: boolean;
  source?: "owner" | "mindmap" | "workspace";
}

export interface ActivityItem {
  id: string;
  workspaceId: string | null;
  mindmapId: string | null;
  actorSub: string;
  actorEmail: string | null;
  action: string;
  targetName: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export type ExtendedReviewMessage = ReviewMessage & {
  editedAt?: string | null;
  canEdit?: boolean;
  canDelete?: boolean;
};

export type ExtendedReviewThread = ReviewThread & {
  editedAt?: string | null;
  canEdit?: boolean;
  canDelete?: boolean;
  replyCount?: number;
};

export interface ExtendedReviewList extends Omit<ReviewList, "threads"> {
  threads: ExtendedReviewThread[];
  latestReviewId?: number;
  reviewRevision?: number;
}

export interface ExtendedReviewDetail extends Omit<ReviewDetail, "thread" | "replies"> {
  thread: ExtendedReviewThread;
  replies: ExtendedReviewMessage[];
}

async function collabRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        "X-Loomind-Locale": getLocale(),
        ...dbBookmarkHeaders(),
        ...init?.headers,
      },
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    captureDbBookmark(response);
  } catch {
    throw new ApiError(0, getWebMessages().errors.apiConnect);
  }
  const body: unknown = await response.json().catch(() => {
    throw new ApiError(502, getWebMessages().errors.apiParse);
  });
  if (!response.ok) {
    const errMsg =
      typeof body === "object" && body !== null && "error" in body && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : getWebMessages().errors.apiFailed;
    throw new ApiError(response.status, errMsg);
  }
  return body as T;
}

function collabSend<T>(path: string, value: unknown, method = "POST", extraHeaders?: Record<string, string>) {
  return collabRequest<T>(path, {
    method,
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(value),
  });
}

export function listNotifications(options?: { limit?: number; unreadOnly?: boolean }) {
  const params = new URLSearchParams();
  if (options?.limit) params.set("limit", String(options.limit));
  if (options?.unreadOnly) params.set("unreadOnly", "1");
  const query = params.toString();
  return collabRequest<NotificationInboxResponse>(query ? `/api/notifications?${query}` : "/api/notifications");
}

export function markNotificationsRead(options?: { mapId?: string; all?: boolean }) {
  return collabSend<{ read: boolean; updatedMaps: number }>("/api/notifications/read", options ?? { all: true });
}

export function listMindmapMembers(mapId: string) {
  return collabRequest<DirectoryMember[]>(`/api/mindmaps/${encodeURIComponent(mapId)}/members`);
}

export function listWorkspaceMembers(workspaceId: string) {
  return collabRequest<DirectoryMember[]>(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`);
}

export function listWorkspaceActivity(workspaceId: string, limit = 50) {
  return collabRequest<ActivityItem[]>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/activity?limit=${encodeURIComponent(String(limit))}`,
  );
}

export function listMindmapActivity(mapId: string, limit = 50) {
  return collabRequest<ActivityItem[]>(
    `/api/mindmaps/${encodeURIComponent(mapId)}/activity?limit=${encodeURIComponent(String(limit))}`,
  );
}

export function transferWorkspaceOwnership(workspaceId: string, newOwnerSubject: string) {
  return collabSend<{
    transferred: boolean;
    workspaceId: string;
    newOwnerSubject: string;
    newOwnerEmail: string | null;
  }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/transfer-ownership`, { newOwnerSubject });
}

export function duplicateMindmap(
  owner: string,
  mapId: string,
  options?: { workspaceId?: string | null; title?: string },
) {
  return collabSend<{ id: string; title: string; workspaceId: string | null; revision: number }>(
    `/api/mindmaps/${encodeURIComponent(mapId)}/duplicate`,
    options ?? {},
    "POST",
    { [OWNER_HEADER]: owner },
  );
}

export function extendedReviewApi(owner: string, mapId: string) {
  const base = `/api/mindmaps/${encodeURIComponent(mapId)}/comments`;
  const headers = { [OWNER_HEADER]: owner };
  const write = <T>(url: string, method: "POST" | "PATCH" | "DELETE", value?: object) =>
    collabRequest<T>(url, {
      method,
      headers: {
        ...headers,
        ...(value !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(value !== undefined ? { body: JSON.stringify(value) } : {}),
    });

  return {
    list: (cursor?: number, status?: "all" | "open" | "resolved", sinceId?: number) => {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", String(cursor));
      if (status && status !== "all") params.set("status", status);
      if (sinceId) params.set("sinceId", String(sinceId));
      const q = params.toString();
      return collabRequest<ExtendedReviewList>(q ? `${base}?${q}` : base, { headers });
    },
    markRead: () => write<{ read: boolean }>(`${base}/read`, "POST", {}),
    detail: (id: number, cursor?: number) =>
      collabRequest<ExtendedReviewDetail>(`${base}/${id}${cursor ? `?cursor=${cursor}` : ""}`, { headers }),
    create: (sheetId: string, topicId: string, body: string) =>
      write<{ id: number }>(base, "POST", { sheetId, topicId, body }),
    reply: (id: number, body: string) => write<{ id: number }>(`${base}/${id}`, "POST", { body }),
    resolve: (id: number, resolved: boolean) => write<{ id: number }>(`${base}/${id}`, "PATCH", { resolved }),
    policy: (viewersCanComment: boolean) => write<{ viewersCanComment: boolean }>(base, "PATCH", { viewersCanComment }),
    editThread: (id: number, body: string) => write<{ id: number; body: string }>(`${base}/${id}`, "PATCH", { body }),
    deleteThread: (id: number) => write<{ deleted: boolean }>(`${base}/${id}`, "DELETE"),
    editReply: (threadId: number, replyId: number, body: string) =>
      write<{ id: number; body: string }>(`${base}/${threadId}/replies/${replyId}`, "PATCH", { body }),
    deleteReply: (threadId: number, replyId: number) =>
      write<{ deleted: boolean }>(`${base}/${threadId}/replies/${replyId}`, "DELETE"),
  };
}
