import { REVIEW_BODY_LIMIT } from "./drafts/reviews.js";
import type { MapAccess } from "./drafts/shared.js";

export interface MentionQuery {
  start: number;
  end: number;
  query: string;
}

export interface MentionMemberLike {
  subject: string;
  email: string | null;
  role: MapAccess;
}

export function findActiveMention(text: string, caret: number): MentionQuery | null {
  const before = text.slice(0, caret);
  const match = /(?:^|[\s([{"'])@([^\s@]{0,64})$/.exec(before);
  if (!match) return null;
  const query = match[1];
  const start = caret - query.length - 1;
  return { start, end: caret, query };
}

export function applyMentionSelection(
  text: string,
  mention: MentionQuery,
  email: string,
  limit = REVIEW_BODY_LIMIT,
): { text: string; caret: number } {
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.end);
  const inserted = `@${email} `;
  const next = `${before}${inserted}${after}`.slice(0, limit);
  return { text: next, caret: Math.min(next.length, before.length + inserted.length) };
}

export function filterMentionCandidates<T extends MentionMemberLike>(
  members: readonly T[],
  query: string,
  limit = 6,
): T[] {
  const q = query.trim().toLowerCase();
  return members
    .filter((member) => {
      const email = member.email?.toLowerCase() ?? "";
      if (!email) return false;
      if (!q) return true;
      return email.includes(q) || email.split("@")[0].startsWith(q);
    })
    .slice(0, limit);
}

export function notificationTargetPath(item: {
  mapId?: string;
  topicId?: string;
  threadId?: number;
}): string | null {
  if (!item.mapId) return null;
  const params = new URLSearchParams();
  if (item.topicId) params.set("topic", item.topicId);
  if (item.threadId !== undefined) params.set("review", String(item.threadId));
  const q = params.toString();
  return `/app/mindmaps/${item.mapId}${q ? `?${q}` : ""}`;
}

export function resolveAuthorLabel(
  item: { savedByEmail?: string | null; savedBy?: string },
  fallback: string,
): string {
  const email = item.savedByEmail?.trim();
  if (email) return email;
  if (item.savedBy && item.savedBy.includes("@")) return item.savedBy;
  return fallback;
}
