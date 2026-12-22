import { MAP_ID } from "../src/drafts/shared.js";
import type { DbClient } from "./db-session.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database, mindmapPermission, workspaceRole, type Access } from "./permissions.js";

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

export interface DirectoryMember {
  subject: string;
  email: string | null;
  role: Access;
  isOwner: boolean;
  source?: "owner" | "mindmap" | "workspace";
}

const DEFAULT_NOTIFICATION_LIMIT = 40;
const MAX_NOTIFICATION_LIMIT = 100;

function excerptOf(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

function parseLimit(request: Request): number {
  const raw = new URL(request.url).searchParams.get("limit");
  if (!raw) return DEFAULT_NOTIFICATION_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_NOTIFICATION_LIMIT;
  return Math.min(parsed, MAX_NOTIFICATION_LIMIT);
}

/**
 * Team Notification & Mention Inbox:
 * - GET /api/notifications?limit=40&unreadOnly=0|1
 * - POST /api/notifications/read  { mapId?: string, all?: boolean }
 */
export async function handleNotifications(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
  path: string,
): Promise<Response> {
  const normalizedEmail = email?.trim().toLowerCase() ?? "";
  if (!subject || !normalizedEmail) throw new HttpError(401, "请先登录后查看通知。");
  const db = database(env);

  if (path === "/api/notifications/read") {
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
    requireOrigin(request, env);
    let body: Record<string, unknown> = {};
    if (request.headers.get("content-type")?.includes("application/json")) {
      const parsed = await readJson(request, 2048, "请求过大。");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    }
    const mapId = typeof body.mapId === "string" && body.mapId.trim() ? body.mapId.trim() : null;
    const markAll = body.all === true || mapId === null;

    if (mapId !== null) {
      if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");
      const permit = await mindmapPermission(db, subject, mapId);
      if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");
      await db.prepare(`
        INSERT INTO mindmap_review_reads (mindmap_id, user_sub, last_read_at)
        VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(mindmap_id, user_sub) DO UPDATE SET last_read_at = excluded.last_read_at
      `).bind(mapId, subject).run();
      return json({ read: true, updatedMaps: 1 });
    }

    if (!markAll) return json({ read: true, updatedMaps: 0 });
    // Mark all currently accessible maps that have review threads or mentions as read in a single SQL statement.
    const result = await db.prepare(`
      WITH accessible_maps AS (
        SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
        UNION
        SELECT m.id FROM mindmaps m JOIN workspaces w ON w.id = m.workspace_id WHERE w.owner = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT m.id FROM workspace_members wm JOIN mindmaps m ON m.workspace_id = wm.workspace_id WHERE wm.subject = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT mm.mindmap_id AS id FROM mindmap_members mm JOIN mindmaps m ON m.id = mm.mindmap_id WHERE mm.subject = ?1 AND m.deleted_at IS NULL
      ),
      target_maps AS (
        SELECT DISTINCT t.mindmap_id AS id
        FROM mindmap_review_threads t
        JOIN accessible_maps a ON a.id = t.mindmap_id
        UNION
        SELECT DISTINCT mn.mindmap_id AS id
        FROM mindmap_review_mentions mn
        JOIN accessible_maps a ON a.id = mn.mindmap_id
        WHERE mn.mentioned_email = ?2
      )
      INSERT INTO mindmap_review_reads (mindmap_id, user_sub, last_read_at)
      SELECT id, ?1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM target_maps
      WHERE true
      ON CONFLICT(mindmap_id, user_sub) DO UPDATE SET last_read_at = excluded.last_read_at
    `).bind(subject, normalizedEmail).run();
    return json({ read: true, updatedMaps: Number(result.meta.changes ?? 0) });
  }

  if (path !== "/api/notifications") return json({ error: "接口不存在。" }, 404);
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });

  const limit = parseLimit(request);
  const unreadOnly = new URL(request.url).searchParams.get("unreadOnly") === "1";
  const nowMs = Date.now();

  const [mentionsRes, threadsRes, repliesRes, invitesRes, unreadStatsRes] = await db.batch([
    // 1. Direct @mentions on maps this user can currently access.
    db.prepare(`
      WITH accessible_maps AS (
        SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
        UNION
        SELECT m.id FROM mindmaps m JOIN workspaces w ON w.id = m.workspace_id WHERE w.owner = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT m.id FROM workspace_members wm JOIN mindmaps m ON m.workspace_id = wm.workspace_id WHERE wm.subject = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT mm.mindmap_id AS id FROM mindmap_members mm JOIN mindmaps m ON m.id = mm.mindmap_id WHERE mm.subject = ?1 AND m.deleted_at IS NULL
      )
      SELECT
        mn.source_type AS sourceType,
        mn.source_id AS sourceId,
        mn.mindmap_id AS mapId,
        m.title AS mapTitle,
        mn.thread_id AS threadId,
        t.sheet_id AS sheetId,
        t.topic_id AS topicId,
        t.topic_title AS topicTitle,
        CASE WHEN mn.source_type = 'reply' THEN r.author ELSE t.author END AS author,
        CASE WHEN mn.source_type = 'reply' THEN r.body ELSE t.body END AS body,
        CASE WHEN mn.source_type = 'reply' THEN r.created_at ELSE t.created_at END AS createdAt,
        CASE
          WHEN COALESCE(rd.last_read_at, '') >= CASE WHEN mn.source_type = 'reply' THEN r.created_at ELSE t.created_at END THEN 1
          ELSE 0
        END AS isRead
      FROM mindmap_review_mentions mn
      JOIN accessible_maps a ON a.id = mn.mindmap_id
      JOIN mindmaps m ON m.id = mn.mindmap_id
      JOIN mindmap_review_threads t ON t.id = mn.thread_id AND t.mindmap_id = mn.mindmap_id
      LEFT JOIN mindmap_review_replies r ON mn.source_type = 'reply' AND r.id = mn.source_id AND r.thread_id = mn.thread_id
      LEFT JOIN mindmap_review_reads rd ON rd.mindmap_id = mn.mindmap_id AND rd.user_sub = ?1
      WHERE mn.mentioned_email = ?2
        AND m.deleted_at IS NULL
        AND (mn.source_type = 'thread' OR r.id IS NOT NULL)
        AND lower(CASE WHEN mn.source_type = 'reply' THEN r.author ELSE t.author END) != ?2
        ${unreadOnly ? "AND COALESCE(rd.last_read_at, '') < CASE WHEN mn.source_type = 'reply' THEN r.created_at ELSE t.created_at END" : ""}
      ORDER BY isRead ASC, createdAt DESC
      LIMIT ?3
    `).bind(subject, normalizedEmail, limit),

    // 2. Recent review threads authored by teammates on accessible maps.
    db.prepare(`
      WITH accessible_maps AS (
        SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
        UNION
        SELECT m.id FROM mindmaps m JOIN workspaces w ON w.id = m.workspace_id WHERE w.owner = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT m.id FROM workspace_members wm JOIN mindmaps m ON m.workspace_id = wm.workspace_id WHERE wm.subject = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT mm.mindmap_id AS id FROM mindmap_members mm JOIN mindmaps m ON m.id = mm.mindmap_id WHERE mm.subject = ?1 AND m.deleted_at IS NULL
      )
      SELECT
        t.id AS threadId,
        t.mindmap_id AS mapId,
        m.title AS mapTitle,
        t.sheet_id AS sheetId,
        t.topic_id AS topicId,
        t.topic_title AS topicTitle,
        t.author,
        t.body,
        t.created_at AS createdAt,
        CASE WHEN COALESCE(rd.last_read_at, '') >= t.created_at THEN 1 ELSE 0 END AS isRead
      FROM mindmap_review_threads t
      JOIN accessible_maps a ON a.id = t.mindmap_id
      JOIN mindmaps m ON m.id = t.mindmap_id
      LEFT JOIN mindmap_review_reads rd ON rd.mindmap_id = t.mindmap_id AND rd.user_sub = ?1
      WHERE lower(t.author) != ?2
        ${unreadOnly ? "AND COALESCE(rd.last_read_at, '') < t.created_at" : ""}
        AND NOT EXISTS (
          SELECT 1 FROM mindmap_review_mentions mn
          WHERE mn.mentioned_email = ?2 AND mn.source_type = 'thread' AND mn.source_id = t.id
        )
      ORDER BY isRead ASC, t.created_at DESC, t.id DESC
      LIMIT ?3
    `).bind(subject, normalizedEmail, limit),

    // 3. Recent review replies authored by teammates on accessible maps.
    db.prepare(`
      WITH accessible_maps AS (
        SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
        UNION
        SELECT m.id FROM mindmaps m JOIN workspaces w ON w.id = m.workspace_id WHERE w.owner = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT m.id FROM workspace_members wm JOIN mindmaps m ON m.workspace_id = wm.workspace_id WHERE wm.subject = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT mm.mindmap_id AS id FROM mindmap_members mm JOIN mindmaps m ON m.id = mm.mindmap_id WHERE mm.subject = ?1 AND m.deleted_at IS NULL
      )
      SELECT
        r.id AS replyId,
        r.thread_id AS threadId,
        t.mindmap_id AS mapId,
        m.title AS mapTitle,
        t.sheet_id AS sheetId,
        t.topic_id AS topicId,
        t.topic_title AS topicTitle,
        r.author,
        r.body,
        r.created_at AS createdAt,
        CASE WHEN COALESCE(rd.last_read_at, '') >= r.created_at THEN 1 ELSE 0 END AS isRead
      FROM mindmap_review_replies r
      JOIN mindmap_review_threads t ON t.id = r.thread_id
      JOIN accessible_maps a ON a.id = t.mindmap_id
      JOIN mindmaps m ON m.id = t.mindmap_id
      LEFT JOIN mindmap_review_reads rd ON rd.mindmap_id = t.mindmap_id AND rd.user_sub = ?1
      WHERE lower(r.author) != ?2
        ${unreadOnly ? "AND COALESCE(rd.last_read_at, '') < r.created_at" : ""}
        AND NOT EXISTS (
          SELECT 1 FROM mindmap_review_mentions mn
          WHERE mn.mentioned_email = ?2 AND mn.source_type = 'reply' AND mn.source_id = r.id
        )
      ORDER BY isRead ASC, r.created_at DESC, r.id DESC
      LIMIT ?3
    `).bind(subject, normalizedEmail, limit),

    // 4. Pending direct invitations addressed to this user's verified email.
    db.prepare(`
      SELECT
        i.id,
        i.type,
        i.resource_id AS resourceId,
        i.role,
        i.inviter_email AS inviterEmail,
        i.created_at AS createdAt,
        COALESCE(w.name, m.title) AS name
      FROM direct_invites i
      LEFT JOIN workspaces w ON i.type = 'workspace' AND w.id = i.resource_id AND (
        w.owner = i.inviter_subject OR (
          i.role = 'viewer' AND EXISTS (
            SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.subject = i.inviter_subject AND wm.role = 'editor'
          )
        )
      )
      LEFT JOIN mindmaps m ON i.type = 'mindmap' AND m.id = i.resource_id AND m.owner = i.inviter_subject AND m.deleted_at IS NULL
      WHERE i.invitee_email = ? AND i.status = 'pending' AND i.expires_at > ?
        AND ((i.type = 'workspace' AND w.id IS NOT NULL) OR (i.type = 'mindmap' AND m.id IS NOT NULL))
      ORDER BY i.created_at DESC, i.id
      LIMIT ?
    `).bind(normalizedEmail, nowMs, limit),

    // 5. Accurate total unread counts across all accessible maps (unaffected by page LIMIT).
    db.prepare(`
      WITH accessible_maps AS (
        SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
        UNION
        SELECT m.id FROM mindmaps m JOIN workspaces w ON w.id = m.workspace_id WHERE w.owner = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT m.id FROM workspace_members wm JOIN mindmaps m ON m.workspace_id = wm.workspace_id WHERE wm.subject = ?1 AND m.deleted_at IS NULL
        UNION
        SELECT mm.mindmap_id AS id FROM mindmap_members mm JOIN mindmaps m ON m.id = mm.mindmap_id WHERE mm.subject = ?1 AND m.deleted_at IS NULL
      )
      SELECT
        (
          SELECT COUNT(*)
          FROM mindmap_review_mentions mn
          JOIN accessible_maps a ON a.id = mn.mindmap_id
          JOIN mindmap_review_threads t ON t.id = mn.thread_id AND t.mindmap_id = mn.mindmap_id
          LEFT JOIN mindmap_review_replies r ON mn.source_type = 'reply' AND r.id = mn.source_id AND r.thread_id = mn.thread_id
          LEFT JOIN mindmap_review_reads rd ON rd.mindmap_id = mn.mindmap_id AND rd.user_sub = ?1
          WHERE mn.mentioned_email = ?2
            AND (mn.source_type = 'thread' OR r.id IS NOT NULL)
            AND lower(CASE WHEN mn.source_type = 'reply' THEN r.author ELSE t.author END) != ?2
            AND COALESCE(rd.last_read_at, '') < CASE WHEN mn.source_type = 'reply' THEN r.created_at ELSE t.created_at END
        ) AS unreadMentions,
        (
          (
            SELECT COUNT(*)
            FROM mindmap_review_threads t
            JOIN accessible_maps a ON a.id = t.mindmap_id
            LEFT JOIN mindmap_review_reads rd ON rd.mindmap_id = t.mindmap_id AND rd.user_sub = ?1
            WHERE lower(t.author) != ?2
              AND COALESCE(rd.last_read_at, '') < t.created_at
              AND NOT EXISTS (
                SELECT 1 FROM mindmap_review_mentions mn
                WHERE mn.mentioned_email = ?2 AND mn.source_type = 'thread' AND mn.source_id = t.id
              )
          ) + (
            SELECT COUNT(*)
            FROM mindmap_review_replies r
            JOIN mindmap_review_threads t ON t.id = r.thread_id
            JOIN accessible_maps a ON a.id = t.mindmap_id
            LEFT JOIN mindmap_review_reads rd ON rd.mindmap_id = t.mindmap_id AND rd.user_sub = ?1
            WHERE lower(r.author) != ?2
              AND COALESCE(rd.last_read_at, '') < r.created_at
              AND NOT EXISTS (
                SELECT 1 FROM mindmap_review_mentions mn
                WHERE mn.mentioned_email = ?2 AND mn.source_type = 'reply' AND mn.source_id = r.id
              )
          )
        ) AS unreadReviews,
        (
          SELECT COUNT(*)
          FROM direct_invites i
          LEFT JOIN workspaces w ON i.type = 'workspace' AND w.id = i.resource_id AND (
            w.owner = i.inviter_subject OR (
              i.role = 'viewer' AND EXISTS (
                SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.subject = i.inviter_subject AND wm.role = 'editor'
              )
            )
          )
          LEFT JOIN mindmaps m ON i.type = 'mindmap' AND m.id = i.resource_id AND m.owner = i.inviter_subject AND m.deleted_at IS NULL
          WHERE i.invitee_email = ?2 AND i.status = 'pending' AND i.expires_at > ?3
            AND ((i.type = 'workspace' AND w.id IS NOT NULL) OR (i.type = 'mindmap' AND m.id IS NOT NULL))
        ) AS pendingInvites
    `).bind(subject, normalizedEmail, nowMs),
  ]);

  const items: NotificationItem[] = [];

  for (const row of mentionsRes.results as Array<{
    sourceType: "thread" | "reply";
    sourceId: number;
    mapId: string;
    mapTitle: string;
    threadId: number;
    sheetId: string;
    topicId: string;
    topicTitle: string;
    author: string;
    body: string;
    createdAt: string;
    isRead: number;
  }>) {
    const read = Boolean(row.isRead);
    if (unreadOnly && read) continue;
    items.push({
      id: `mention:${row.sourceType}:${row.sourceId}`,
      kind: "mention",
      mapId: row.mapId,
      mapTitle: row.mapTitle,
      threadId: row.threadId,
      sheetId: row.sheetId,
      topicId: row.topicId,
      topicTitle: row.topicTitle,
      author: row.author,
      excerpt: excerptOf(row.body),
      createdAt: row.createdAt,
      read,
    });
  }

  for (const row of threadsRes.results as Array<{
    threadId: number;
    mapId: string;
    mapTitle: string;
    sheetId: string;
    topicId: string;
    topicTitle: string;
    author: string;
    body: string;
    createdAt: string;
    isRead: number;
  }>) {
    const read = Boolean(row.isRead);
    if (unreadOnly && read) continue;
    items.push({
      id: `review:thread:${row.threadId}`,
      kind: "review",
      mapId: row.mapId,
      mapTitle: row.mapTitle,
      threadId: row.threadId,
      sheetId: row.sheetId,
      topicId: row.topicId,
      topicTitle: row.topicTitle,
      author: row.author,
      excerpt: excerptOf(row.body),
      createdAt: row.createdAt,
      read,
    });
  }

  for (const row of repliesRes.results as Array<{
    replyId: number;
    threadId: number;
    mapId: string;
    mapTitle: string;
    sheetId: string;
    topicId: string;
    topicTitle: string;
    author: string;
    body: string;
    createdAt: string;
    isRead: number;
  }>) {
    const read = Boolean(row.isRead);
    if (unreadOnly && read) continue;
    items.push({
      id: `review:reply:${row.replyId}`,
      kind: "review",
      mapId: row.mapId,
      mapTitle: row.mapTitle,
      threadId: row.threadId,
      sheetId: row.sheetId,
      topicId: row.topicId,
      topicTitle: row.topicTitle,
      author: row.author,
      excerpt: excerptOf(row.body),
      createdAt: row.createdAt,
      read,
    });
  }

  for (const row of invitesRes.results as Array<{
    id: string;
    type: "workspace" | "mindmap";
    resourceId: string;
    role: "editor" | "viewer";
    inviterEmail: string;
    createdAt: string;
    name: string;
  }>) {
    items.push({
      id: `invite:${row.id}`,
      kind: "invite",
      resourceType: row.type,
      resourceId: row.resourceId,
      ...(row.type === "mindmap" ? { mapId: row.resourceId, mapTitle: row.name } : { workspaceId: row.resourceId, workspaceName: row.name }),
      inviteId: row.id,
      inviteRole: row.role,
      author: row.inviterEmail,
      excerpt: row.name,
      createdAt: row.createdAt,
      read: false,
    });
  }

  items.sort((a, b) => (a.read !== b.read ? (a.read ? 1 : -1) : b.createdAt.localeCompare(a.createdAt)));
  const statsRow = (unreadStatsRes?.results as Array<{
    unreadMentions?: number;
    unreadReviews?: number;
    pendingInvites?: number;
  }> | undefined)?.[0];
  const unreadMentions = statsRow?.unreadMentions !== undefined
    ? Number(statsRow.unreadMentions)
    : items.filter((i) => i.kind === "mention" && !i.read).length;
  const unreadReviews = statsRow?.unreadReviews !== undefined
    ? Number(statsRow.unreadReviews)
    : items.filter((i) => i.kind === "review" && !i.read).length;
  const pendingInvites = statsRow?.pendingInvites !== undefined
    ? Number(statsRow.pendingInvites)
    : items.filter((i) => i.kind === "invite").length;
  const unreadCount = unreadMentions + unreadReviews + pendingInvites;

  return json({
    items: items.slice(0, limit),
    unreadCount,
    unreadMentions,
    unreadReviews,
    pendingInvites,
  });
}

/**
 * Best-effort lookup of a known email address for a subject across members, presence,
 * direct invites, api tokens, and activity logs (never exposes emails outside authorized directories).
 */
export async function resolveEmailForSubject(
  db: DbClient,
  subject: string,
  callerSubject?: string,
  callerEmail?: string,
): Promise<string | null> {
  if (callerSubject && callerEmail && subject === callerSubject) {
    return callerEmail.trim().toLowerCase();
  }
  const queries = [
    db.prepare("SELECT email FROM workspace_members WHERE subject = ? AND email IS NOT NULL LIMIT 1").bind(subject),
    db.prepare("SELECT email FROM mindmap_members WHERE subject = ? AND email IS NOT NULL LIMIT 1").bind(subject),
    db.prepare("SELECT inviter_email AS email FROM direct_invites WHERE inviter_subject = ? AND inviter_email IS NOT NULL LIMIT 1").bind(subject),
    db.prepare("SELECT user_email AS email FROM api_tokens WHERE user_sub = ? AND user_email != '' LIMIT 1").bind(subject),
  ];
  const results = await db.batch(queries);
  for (const res of results) {
    const row = res.results[0] as { email?: string | null } | undefined;
    if (row?.email && row.email.trim()) return row.email.trim().toLowerCase();
  }
  // Check 0030 columns gracefully
  try {
    const [p, a] = await db.batch([
      db.prepare("SELECT email FROM mindmap_presence WHERE actor = ? AND email IS NOT NULL LIMIT 1").bind(subject),
      db.prepare("SELECT actor_email AS email FROM workspace_activity WHERE actor_sub = ? AND actor_email IS NOT NULL LIMIT 1").bind(subject),
    ]);
    for (const res of [p, a]) {
      const row = res.results[0] as { email?: string | null } | undefined;
      if (row?.email && row.email.trim()) return row.email.trim().toLowerCase();
    }
  } catch {
    // Tolerate pre-0030 schema
  }
  return null;
}

const ROLE_PRIORITY: Record<Access, number> = { owner: 3, editor: 2, viewer: 1 };

/**
 * Collaborator Directory for a Mindmap (`GET /api/mindmaps/:id/members`):
 * Readable by ANY authorized member (owner, editor, or viewer) for @mention autocomplete,
 * presence badges, and team attribution.
 */
export async function handleMindmapDirectory(
  request: Request,
  env: Env,
  subject: string | undefined,
  callerEmail: string | undefined,
  mapId: string,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后查看协作者列表。");
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  const permit = await mindmapPermission(db, subject, mapId);
  if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");

  const [mapMembersRes, wsOwnerRes, wsMembersRes] = await db.batch([
    db.prepare("SELECT subject, email, role FROM mindmap_members WHERE mindmap_id = ?").bind(mapId),
    permit.workspaceId
      ? db.prepare("SELECT owner FROM workspaces WHERE id = ?").bind(permit.workspaceId)
      : db.prepare("SELECT NULL AS owner WHERE 0"),
    permit.workspaceId
      ? db.prepare("SELECT subject, email, role FROM workspace_members WHERE workspace_id = ?").bind(permit.workspaceId)
      : db.prepare("SELECT NULL AS subject, NULL AS email, NULL AS role WHERE 0"),
  ]);

  const bySubject = new Map<string, DirectoryMember>();
  const wsOwner = (wsOwnerRes.results[0] as { owner?: string | null } | undefined)?.owner;
  const hasDistinctWsOwner = Boolean(wsOwner && wsOwner !== permit.owner);
  const [ownerEmail, wsOwnerEmail] = await Promise.all([
    resolveEmailForSubject(db, permit.owner, subject, callerEmail),
    hasDistinctWsOwner ? resolveEmailForSubject(db, wsOwner!, subject, callerEmail) : Promise.resolve(null),
  ]);
  bySubject.set(permit.owner, {
    subject: permit.owner,
    email: ownerEmail,
    role: "owner",
    isOwner: true,
    source: "owner",
  });

  if (hasDistinctWsOwner && wsOwner) {
    bySubject.set(wsOwner, {
      subject: wsOwner,
      email: wsOwnerEmail,
      role: "editor",
      isOwner: false,
      source: "workspace",
    });
  }

  const upsert = (member: { subject: string; email: string | null; role: "editor" | "viewer" }, source: "mindmap" | "workspace") => {
    const existing = bySubject.get(member.subject);
    const email = member.email?.trim().toLowerCase() || (member.subject === subject && callerEmail ? callerEmail.trim().toLowerCase() : null);
    if (!existing) {
      bySubject.set(member.subject, {
        subject: member.subject,
        email,
        role: member.role,
        isOwner: false,
        source,
      });
      return;
    }
    if (ROLE_PRIORITY[member.role] > ROLE_PRIORITY[existing.role]) {
      existing.role = member.role;
    }
    if (!existing.email && email) existing.email = email;
  };

  for (const row of mapMembersRes.results as Array<{ subject: string; email: string | null; role: "editor" | "viewer" }>) {
    upsert(row, "mindmap");
  }
  for (const row of wsMembersRes.results as Array<{ subject: string; email: string | null; role: "editor" | "viewer" }>) {
    if (row.subject) upsert(row, "workspace");
  }

  const list = Array.from(bySubject.values()).sort((a, b) => {
    if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
    if (ROLE_PRIORITY[a.role] !== ROLE_PRIORITY[b.role]) return ROLE_PRIORITY[b.role] - ROLE_PRIORITY[a.role];
    return (a.email ?? a.subject).localeCompare(b.email ?? b.subject);
  });
  return json(list);
}

/**
 * Collaborator Directory for a Workspace (`GET /api/workspaces/:id/members`):
 * Readable by ANY authorized workspace member (owner, editor, or viewer).
 */
export async function handleWorkspaceDirectory(
  request: Request,
  env: Env,
  subject: string | undefined,
  callerEmail: string | undefined,
  workspaceId: string,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后查看协作者列表。");
  if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");

  const db = database(env);
  const role = await workspaceRole(db, subject, workspaceId);
  if (!role) throw new HttpError(404, "工作空间不存在或无权访问。");

  const [wsRes, membersRes] = await db.batch([
    db.prepare("SELECT owner FROM workspaces WHERE id = ?").bind(workspaceId),
    db.prepare("SELECT subject, email, role FROM workspace_members WHERE workspace_id = ? ORDER BY COALESCE(email, subject) ASC").bind(workspaceId),
  ]);
  const ownerSub = (wsRes.results[0] as { owner?: string } | undefined)?.owner;
  if (!ownerSub) throw new HttpError(404, "工作空间不存在或无权访问。");

  const ownerEmail = await resolveEmailForSubject(db, ownerSub, subject, callerEmail);
  const list: DirectoryMember[] = [
    {
      subject: ownerSub,
      email: ownerEmail,
      role: "owner",
      isOwner: true,
      source: "owner",
    },
  ];
  for (const row of membersRes.results as Array<{ subject: string; email: string | null; role: "editor" | "viewer" }>) {
    if (row.subject === ownerSub) continue;
    list.push({
      subject: row.subject,
      email: row.email?.trim().toLowerCase() || (row.subject === subject && callerEmail ? callerEmail.trim().toLowerCase() : null),
      role: row.role,
      isOwner: false,
      source: "workspace",
    });
  }
  return json(list);
}
