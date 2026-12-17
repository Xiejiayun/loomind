import { getLocale } from "@mindmap/core/i18n";
import { captureDbBookmark, dbBookmarkHeaders } from "./db-bookmark.js";
import { getWebMessages } from "./i18n.js";
import { OWNER_HEADER } from "./drafts/shared.js";
import type { MapAccess, MindmapSummary } from "./drafts/shared.js";
import type { ReviewDetail, ReviewList } from "./drafts/reviews.js";
import type { MindmapDocument } from "@mindmap/core/model";

import type { WorkspaceSummary } from "./workspace-groups.js";

export type { WorkspaceSummary } from "./workspace-groups.js";
export interface WorkspaceBootstrapResponse {
  maps: MindmapSummary[];
  nextMapsCursor?: string;
  workspaces: WorkspaceSummary[];
  order: string[];
  inboxInvites: InboxInvite[];
}
export interface ShareSummary { id: string; role: "editor" | "viewer"; expiresAt: string }
export interface CreatedShare extends ShareSummary { token: string }
export interface DirectShareSummary {
  id: string;
  type: "workspace" | "mindmap";
  resourceId: string;
  email: string;
  role: "editor" | "viewer";
  createdAt: string;
  expiresAt: string;
  emailDelivery?: "sent" | "queued" | "in_app_only";
}
export interface InboxInvite { id: string; type: "workspace" | "mindmap"; resourceId: string; name: string; role: "editor" | "viewer"; inviterEmail: string; createdAt: string; expiresAt: string }
export interface ShareMember { subject: string; email: string | null; role: "editor" | "viewer" }
export interface DirectoryMember {
  subject: string;
  email: string | null;
  role: MapAccess;
  isOwner: boolean;
  source?: "owner" | "mindmap" | "workspace";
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
export interface InvitePreview { type: "workspace" | "mindmap"; id: string; name: string; role: "editor" | "viewer"; expiresAt: string }

export class ApiError extends Error {
  readonly passwordRequired?: boolean;
  constructor(readonly status: number, message: string, options?: { passwordRequired?: boolean }) {
    super(message);
    this.passwordRequired = options?.passwordRequired;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders(), ...init?.headers },
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    captureDbBookmark(response);
  } catch {
    throw new ApiError(0, getWebMessages().errors.apiConnect);
  }
  const body = await response.json().catch(() => { throw new ApiError(502, getWebMessages().errors.apiParse); });
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof body?.error === "string" ? body.error : getWebMessages().errors.apiFailed,
      { passwordRequired: Boolean(body?.passwordRequired) },
    );
  }
  return body as T;
}

function send<T>(path: string, value: unknown, method = "POST", headers?: Record<string, string>) {
  return request<T>(path, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(value) });
}

export const getMindmapSummary = (owner: string, id: string) =>
  request<MindmapSummary>(`/api/mindmaps/${encodeURIComponent(id)}/summary`, { headers: { [OWNER_HEADER]: owner } });
export const bootstrapWorkspace = (owner: string) =>
  request<WorkspaceBootstrapResponse>("/api/workspace/bootstrap", { headers: { [OWNER_HEADER]: owner } });
export const listWorkspaces = () => request<WorkspaceSummary[]>("/api/workspaces");
export interface TeamTemplate { id: string; title: string; createdAt: string }
const templatesPath = (workspace: string) => `/api/workspaces/${encodeURIComponent(workspace)}/templates`;
export const listTeamTemplates = (workspace: string) => request<TeamTemplate[]>(templatesPath(workspace));
export const saveTeamTemplate = (workspace: string, mindmapId: string) => send<{ id: string }>(templatesPath(workspace), { mindmapId });
export const copyTeamTemplate = (workspace: string, template: string) =>
  send<{ id: string; title: string; workspaceId: string }>(`${templatesPath(workspace)}/${encodeURIComponent(template)}/copies`, {});
export const removeTeamTemplate = (workspace: string, template: string) =>
  request<{ deleted: boolean }>(`${templatesPath(workspace)}/${encodeURIComponent(template)}`, { method: "DELETE" });
export const getWorkspaceOrder = (owner: string) => request<string[]>("/api/workspaces/order", { headers: { [OWNER_HEADER]: owner } });
export const saveWorkspaceOrder = (owner: string, order: string[]) => request<string[]>("/api/workspaces/order", {
  method: "PUT", headers: { "Content-Type": "application/json", [OWNER_HEADER]: owner }, body: JSON.stringify(order),
});
export const createWorkspace = (name: string) => send<WorkspaceSummary>("/api/workspaces", { name });
export const renameWorkspace = (workspaceId: string, name: string) =>
  send<{ id: string; name: string }>(`/api/workspaces/${encodeURIComponent(workspaceId)}`, { name }, "PATCH");
export const deleteWorkspace = (workspaceId: string, options?: { trashOwnedMaps?: boolean }) =>
  request<{ deleted: boolean; trashedOwnedMaps?: number }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}${options?.trashOwnedMaps ? "?trashOwnedMaps=true" : ""}`,
    { method: "DELETE" },
  );
export const leaveWorkspace = (workspaceId: string) => send<{ left: boolean }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/leave`, {});
export const moveMindmap = (workspaceId: string, mindmapId: string) => send<{ workspaceId: string | null }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/mindmaps`, { mindmapId });
export const transferWorkspaceOwnership = (workspaceId: string, newOwnerSubject: string) =>
  send<{ transferred: boolean; workspaceId: string; newOwnerSubject: string; newOwnerEmail: string | null }>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/transfer-ownership`,
    { newOwnerSubject },
  );
export const duplicateMindmap = (
  owner: string,
  mapId: string,
  options?: { workspaceId?: string | null; title?: string },
) =>
  send<{ id: string; title: string; workspaceId: string | null; revision: number }>(
    `/api/mindmaps/${encodeURIComponent(mapId)}/duplicate`,
    options ?? {},
    "POST",
    { [OWNER_HEADER]: owner },
  );
export const listMindmapMembers = (mapId: string) =>
  request<DirectoryMember[]>(`/api/mindmaps/${encodeURIComponent(mapId)}/members`);
export const listWorkspaceMembers = (workspaceId: string) =>
  request<DirectoryMember[]>(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`);
export const listWorkspaceActivity = (workspaceId: string, limit?: number) =>
  request<ActivityItem[]>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/activity${limit ? `?limit=${limit}` : ""}`,
  );
export const listMindmapActivity = (mapId: string, limit?: number) =>
  request<ActivityItem[]>(
    `/api/mindmaps/${encodeURIComponent(mapId)}/activity${limit ? `?limit=${limit}` : ""}`,
  );
export const listNotifications = (options?: { limit?: number; unreadOnly?: boolean }) => {
  const params = new URLSearchParams();
  if (options?.limit) params.set("limit", String(options.limit));
  if (options?.unreadOnly) params.set("unreadOnly", "1");
  const q = params.toString();
  return request<NotificationInboxResponse>(q ? `/api/notifications?${q}` : "/api/notifications");
};
export const markNotificationsRead = (options?: { mapId?: string; all?: boolean }) =>
  send<{ read: boolean; updatedMaps: number }>("/api/notifications/read", options ?? { all: true });

export const createShare = (type: "workspace" | "mindmap", resourceId: string, role: "viewer" | "editor") =>
  send<CreatedShare>("/api/shares", { type, resourceId, role });
export const listShares = (type: "workspace" | "mindmap", resourceId: string) =>
  request<ShareSummary[]>(`/api/shares?type=${type}&resourceId=${encodeURIComponent(resourceId)}`);
export const revokeShare = (id: string) => request<{ revoked: boolean }>(`/api/shares/${encodeURIComponent(id)}`, { method: "DELETE" });
export const listDirectShares = (type: "workspace" | "mindmap", resourceId: string) =>
  request<DirectShareSummary[]>(`/api/shares/direct?type=${type}&resourceId=${encodeURIComponent(resourceId)}`);
export const createDirectShare = (type: "workspace" | "mindmap", resourceId: string, email: string, role: "viewer" | "editor") =>
  send<DirectShareSummary>("/api/shares/direct", { type, resourceId, email, role });
export const revokeDirectShare = (id: string) =>
  request<{ revoked: boolean }>(`/api/shares/direct/${encodeURIComponent(id)}`, { method: "DELETE" });
export const listShareMembers = (type: "workspace" | "mindmap", resourceId: string) =>
  request<ShareMember[]>(`/api/shares/members?type=${type}&resourceId=${encodeURIComponent(resourceId)}`);
export const updateShareMemberRole = (type: "workspace" | "mindmap", resourceId: string, subject: string, role: "viewer" | "editor") =>
  send<{ subject: string; role: "viewer" | "editor" }>("/api/shares/members", { type, resourceId, subject, role }, "PATCH");
export const removeShareMember = (type: "workspace" | "mindmap", resourceId: string, subject: string) =>
  send<{ removed: boolean }>("/api/shares/members", { type, resourceId, subject }, "DELETE");
export type PublicCitationDisclosure = "legacy" | "none" | "metadata" | "excerpts";
export interface PublicLinkControlsConfig {
  expiresAt: string | null;
  hasPassword: boolean;
  hideNotes: boolean;
  pinnedRevision: number | null;
  citations: PublicCitationDisclosure;
  allowCopy: boolean;
}
export interface PublicLinkState {
  token: string | null;
  controls?: PublicLinkControlsConfig;
}
export interface PublicLinkUpdatePayload {
  expiresAt?: string | null;
  password?: string | null;
  clearPassword?: boolean;
  hideNotes?: boolean;
  pinnedRevision?: number | null;
  citations?: PublicCitationDisclosure;
  allowCopy?: boolean;
}
export interface PublicDisclosurePreviewSummary {
  citations: PublicCitationDisclosure;
  hideNotes: boolean;
  allowCopy: boolean;
  pinnedRevision: number | null;
  revision: number;
  sheetCount: number;
  topicCount: number;
  noteCount: number;
  citationCount: number;
  quoteCount: number;
  assetCount: number;
  slideCount: number;
  strippedNotes: number;
  strippedCitations: number;
  strippedQuotes: number;
  strippedCrossMapLinks: number;
  strippedTaskOwners: number;
  strippedSourceTasks: number;
}

export const publicLink = (
  id: string,
  method: "GET" | "PUT" | "DELETE",
  controls?: PublicLinkUpdatePayload,
) => {
  const path = `/api/mindmaps/${encodeURIComponent(id)}/public-link${method === "GET" ? "?controls=1" : ""}`;
  if (method === "PUT" && controls) {
    return send<PublicLinkState>(path, controls, "PUT");
  }
  return request<PublicLinkState>(path, { method });
};

export const previewPublicLink = (
  id: string,
  options: { citations?: PublicCitationDisclosure; hideNotes?: boolean; allowCopy?: boolean; pinnedRevision?: number | null },
) =>
  send<{ summary: PublicDisclosurePreviewSummary; document?: MindmapDocument }>(
    `/api/mindmaps/${encodeURIComponent(id)}/public-link/preview`,
    options,
    "POST",
  );

export const copyPublicMap = (
  id: string,
  token: string,
  options?: { password?: string; title?: string },
) =>
  request<{ id: string; title: string; revision: number }>(`/api/public-maps/${encodeURIComponent(id)}/copy`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options?.password ? { "X-Loomind-Share-Password": options.password } : {}),
    },
    body: JSON.stringify(options?.title ? { title: options.title } : {}),
  });
export const previewInvite = (token: string) =>
  request<InvitePreview>("/api/invites/preview", { headers: { Authorization: `Bearer ${token}` } });
export const acceptInvite = (token: string) =>
  request<{ type: "workspace" | "mindmap"; id: string }>("/api/invites/accept", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
export const listInboxInvites = () => request<InboxInvite[]>("/api/invites/inbox");
export const acceptInboxInvite = (id: string) =>
  send<{ accepted: boolean; type: "workspace" | "mindmap"; id: string }>(`/api/invites/inbox/${encodeURIComponent(id)}/accept`, {});
export const declineInboxInvite = (id: string) =>
  send<{ declined: boolean }>(`/api/invites/inbox/${encodeURIComponent(id)}/decline`, {});
export const deleteAccount = (confirmEmail: string) =>
  send<{ deleted: boolean; deletedMaps: number; deletedWorkspaces: number }>(
    "/api/account",
    { confirmEmail },
    "DELETE",
  );

export function nodeReviewApi(owner: string, mapId: string) {
  const path = `/api/mindmaps/${encodeURIComponent(mapId)}/comments`;
  const headers = { [OWNER_HEADER]: owner };
  const page = (cursor?: number) => cursor ? `?cursor=${cursor}` : "";
  const write = <T>(url: string, method: "POST" | "PATCH", value: object) => request<T>(url, {
    method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(value),
  });
  return {
    list: (cursor?: number, status?: "all" | "open" | "resolved", sinceId?: number) => {
      const params = new URLSearchParams();
      if (cursor) params.set("cursor", String(cursor));
      if (status && status !== "all") params.set("status", status);
      if (sinceId !== undefined && sinceId >= 0) params.set("sinceId", String(sinceId));
      const q = params.toString();
      return request<ReviewList>(q ? `${path}?${q}` : path, { headers });
    },
    markRead: () => write<{ read: boolean }>(`${path}/read`, "POST", {}),
    detail: (id: number, cursor?: number) => request<ReviewDetail>(`${path}/${id}${page(cursor)}`, { headers }),
    create: (sheetId: string, topicId: string, body: string) => write<{ id: number }>(path, "POST", { sheetId, topicId, body }),
    reply: (id: number, body: string) => write<{ id: number }>(`${path}/${id}`, "POST", { body }),
    resolve: (id: number, resolved: boolean) => write<{ id: number }>(`${path}/${id}`, "PATCH", { resolved }),
    editThread: (id: number, body: string) =>
      write<{ id: number; body: string; editedAt: string; mentions: string[] }>(`${path}/${id}`, "PATCH", { body }),
    deleteThread: (id: number) => request<{ deleted: boolean; id: number }>(`${path}/${id}`, { method: "DELETE", headers }),
    editReply: (threadId: number, replyId: number, body: string) =>
      write<{ id: number; body: string; editedAt: string; mentions: string[] }>(
        `${path}/${threadId}/replies/${replyId}`,
        "PATCH",
        { body },
      ),
    deleteReply: (threadId: number, replyId: number) =>
      request<{ deleted: boolean; id: number }>(`${path}/${threadId}/replies/${replyId}`, { method: "DELETE", headers }),
    policy: (viewersCanComment: boolean) => write<{ viewersCanComment: boolean }>(path, "PATCH", { viewersCanComment }),
  };
}
