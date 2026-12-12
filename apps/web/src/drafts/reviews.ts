import type { MapAccess } from "./shared.js";

export const REVIEW_BODY_LIMIT = 2000;

export interface ReviewMessage {
  id: number;
  author: string;
  createdAt: string;
  editedAt?: string | null;
  body: string;
  mentions?: string[];
  canEdit?: boolean;
  canDelete?: boolean;
}

export interface ReviewThread extends ReviewMessage {
  sheetId: string;
  topicId: string;
  topicTitle: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  replyCount?: number;
}

interface ReviewAccess {
  access: MapAccess;
  viewersCanComment: boolean;
  nextCursor: number | null;
  openCount?: number;
  unreadCount?: number;
  latestReviewId?: number;
  reviewRevision?: number;
}

export interface ReviewList extends ReviewAccess {
  threads: ReviewThread[];
}

export interface ReviewDetail extends ReviewAccess {
  thread: ReviewThread;
  replies: ReviewMessage[];
}
