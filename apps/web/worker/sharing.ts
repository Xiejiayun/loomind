import { MAP_ID } from "../src/drafts/shared.js";
import { recordActivity } from "./activity.js";
import type { DbClient } from "./db-session.js";
import { isInviteEmailConfigured, sendDirectInviteEmail, type InviteEmailDeliveryStatus } from "./email.js";
import { resolveRequestLocale } from "./error-i18n.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { database, workspaceRole } from "./permissions.js";

type ShareType = "workspace" | "mindmap";
type ShareRole = "viewer" | "editor";
type Invitation = {
  id: string;
  type: ShareType;
  resourceId: string;
  role: ShareRole;
  name: string;
  createdBy: string;
  expiresAt: number;
};

const invitationTtl = 7 * 24 * 60 * 60 * 1000;
const tokenPattern = /^[0-9a-f]{64}$/;
const emailPattern = /^[^\s@<>,"'\\]+@[^\s@<>,"'\\]+\.[^\s@<>,"'\\]{2,}$/;
const MAX_DIRECT_INVITES_PER_RESOURCE = 50;
const MAX_DIRECT_INVITES_PER_INVITER = 200;
const MAX_SHARE_INVITES_PER_RESOURCE = 20;
const MAX_SHARE_INVITES_PER_CREATOR = 100;
const noReferrer = { "Referrer-Policy": "no-referrer" };

function parseEmailAddress(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  // eslint-disable-next-line no-control-regex
  if (!normalized || normalized.length > 254 || /[\u0000-\u001f\u007f]/u.test(normalized) || !emailPattern.test(normalized)) {
    throw new HttpError(400, "请输入有效的邮箱地址。");
  }
  return normalized;
}

function parseResource(type: unknown, resourceId: unknown): { type: ShareType; resourceId: string } {
  if ((type !== "workspace" && type !== "mindmap") || typeof resourceId !== "string" || !MAP_ID.test(resourceId)) {
    throw new HttpError(400, "分享资源无效。");
  }
  return { type, resourceId };
}

async function requireResourceOwner(db: DbClient, type: ShareType, resourceId: string, subject: string) {
  const query = type === "workspace"
    ? "SELECT name FROM workspaces WHERE id = ? AND owner = ?"
    : "SELECT title AS name FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL";
  const resource = await db.prepare(query).bind(resourceId, subject).first<{ name: string }>();
  if (!resource) throw new HttpError(404, "资源不存在或无权分享。");
  return resource;
}

async function requireDirectInvitePermission(
  db: DbClient,
  type: ShareType,
  resourceId: string,
  subject: string,
  requestedRole: ShareRole,
): Promise<{ name: string; isOwner: boolean }> {
  if (type === "mindmap") {
    const resource = await requireResourceOwner(db, type, resourceId, subject);
    return { ...resource, isOwner: true };
  }
  const ws = await db.prepare("SELECT name, owner FROM workspaces WHERE id = ?")
    .bind(resourceId).first<{ name: string; owner: string }>();
  if (!ws) throw new HttpError(404, "资源不存在或无权分享。");
  if (ws.owner === subject) return { name: ws.name, isOwner: true };
  const role = await workspaceRole(db, subject, resourceId);
  // Workspace editors may invite read-only viewers, but ONLY owners can grant editor access (zero privilege escalation).
  if (role === "editor" && requestedRole === "viewer") {
    return { name: ws.name, isOwner: false };
  }
  if (role === "editor" && requestedRole === "editor") {
    throw new HttpError(403, "只有工作空间所有者可以邀请编辑者。");
  }
  throw new HttpError(404, "资源不存在或无权分享。");
}

async function tokenHash(token: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function activeInvitation(db: DbClient, token: string): Promise<Invitation> {
  if (!tokenPattern.test(token)) throw new HttpError(404, "邀请不存在或已过期。");
  const row = await db.prepare(`
    SELECT i.id, i.type, i.resource_id AS resourceId, i.role, i.created_by AS createdBy,
      i.expires_at AS expiresAt, COALESCE(w.name, m.title) AS name
    FROM share_invites i
    LEFT JOIN workspaces w ON i.type = 'workspace' AND w.id = i.resource_id AND w.owner = i.created_by
    LEFT JOIN mindmaps m ON i.type = 'mindmap' AND m.id = i.resource_id AND m.owner = i.created_by AND m.deleted_at IS NULL
    WHERE i.token_hash = ? AND i.revoked_at IS NULL AND i.expires_at > ?
      AND ((i.type = 'workspace' AND w.id IS NOT NULL) OR (i.type = 'mindmap' AND m.id IS NOT NULL))
  `).bind(await tokenHash(token), Date.now()).first<Invitation>();
  if (!row) throw new HttpError(404, "邀请不存在或已过期。");
  return row;
}

function parseMemberSubject(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 255) {
    throw new HttpError(400, "成员标识无效。");
  }
  return value.trim();
}

export async function handleShare(
  request: Request,
  env: Env,
  subject: string | undefined,
  inviterEmail: string | undefined,
  path: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  if (!subject) throw new HttpError(401, "请先登录后管理分享。");
  const db = database(env);
  if (path === "/api/shares/direct") {
    if (request.method === "GET") {
      const url = new URL(request.url);
      const { type, resourceId } = parseResource(url.searchParams.get("type"), url.searchParams.get("resourceId"));
      let isOwner = true;
      if (type === "workspace") {
        const role = await workspaceRole(db, subject, resourceId);
        if (role !== "owner" && role !== "editor") throw new HttpError(404, "资源不存在或无权分享。");
        isOwner = role === "owner";
      } else {
        await requireResourceOwner(db, type, resourceId, subject);
      }
      const rows = await db.prepare(
        isOwner
          ? `SELECT id, invitee_email AS email, role, created_at AS createdAt, expires_at AS expiresAt
             FROM direct_invites
             WHERE type = ? AND resource_id = ? AND status = 'pending' AND expires_at > ?
             ORDER BY created_at DESC, id`
          : `SELECT id, invitee_email AS email, role, created_at AS createdAt, expires_at AS expiresAt
             FROM direct_invites
             WHERE type = ? AND resource_id = ? AND inviter_subject = ? AND status = 'pending' AND expires_at > ?
             ORDER BY created_at DESC, id`,
      ).bind(...(isOwner ? [type, resourceId, Date.now()] : [type, resourceId, subject, Date.now()]))
        .all<{ id: string; email: string; role: ShareRole; createdAt: string; expiresAt: number }>();
      return json(rows.results.map((row) => ({ ...row, type, resourceId, expiresAt: new Date(row.expiresAt).toISOString() })));
    }
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST" });
    requireOrigin(request, env);
    const input = await readJson(request, 2048, "分享请求过大。");
    if (!input || typeof input !== "object" || Array.isArray(input) || !("type" in input) || !("resourceId" in input) || !("email" in input)) {
      throw new HttpError(400, "分享资源无效。");
    }
    const { type, resourceId } = parseResource(input.type, input.resourceId);
    if (!("role" in input) || (input.role !== "viewer" && input.role !== "editor")) throw new HttpError(400, "分享权限无效。");
    const inviteeEmail = parseEmailAddress(input.email);
    const normalizedInviter = inviterEmail?.trim().toLowerCase() ?? "";
    if (!normalizedInviter) throw new HttpError(401, "请先登录后管理分享。");
    if (inviteeEmail === normalizedInviter) throw new HttpError(400, "不能向自己发送邀请。");

    const perm = await requireDirectInvitePermission(db, type, resourceId, subject, input.role);
    const memberCheckSql = type === "workspace"
      ? "SELECT 1 FROM workspace_members WHERE workspace_id = ? AND lower(email) = ? LIMIT 1"
      : "SELECT 1 FROM mindmap_members WHERE mindmap_id = ? AND lower(email) = ? LIMIT 1";
    const authCheckSql = type === "workspace"
      ? (perm.isOwner
          ? "SELECT 1 FROM workspaces WHERE id = ? AND owner = ?"
          : "SELECT 1 FROM workspace_members WHERE workspace_id = ? AND subject = ? AND role = 'editor'")
      : "SELECT 1 FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL";

    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = now + invitationTtl;
    const updated = await db.prepare(`
      UPDATE direct_invites SET role = ?, inviter_email = ?, created_at = ?, expires_at = ?
      WHERE type = ? AND resource_id = ? AND inviter_subject = ? AND invitee_email = ? AND status = 'pending'
        AND EXISTS (${authCheckSql})
        AND NOT EXISTS (${memberCheckSql})
      RETURNING id
    `).bind(
      input.role, normalizedInviter, createdAt, expiresAt,
      type, resourceId, subject, inviteeEmail,
      resourceId, subject,
      resourceId, inviteeEmail,
    ).first<{ id: string }>();

    const dispatchEmail = async (): Promise<InviteEmailDeliveryStatus> => {
      if (!isInviteEmailConfigured(env)) return "in_app_only";
      const emailInput = {
        toEmail: inviteeEmail,
        inviterEmail: normalizedInviter,
        resourceType: type,
        resourceName: perm.name,
        role: input.role as ShareRole,
        origin: env.AUTH_ORIGIN,
        locale: resolveRequestLocale(request),
      };
      if (ctx) {
        ctx.waitUntil(sendDirectInviteEmail(env, emailInput).catch(() => false));
        return "queued";
      }
      const sent = await sendDirectInviteEmail(env, emailInput);
      return sent ? "sent" : "in_app_only";
    };

    if (updated) {
      const emailDelivery = await dispatchEmail();
      return json(
        { id: updated.id, type, resourceId, email: inviteeEmail, role: input.role, createdAt, expiresAt: new Date(expiresAt).toISOString(), emailDelivery },
        200,
      );
    }

    const id = crypto.randomUUID();
    const inserted = await db.prepare(`
      INSERT INTO direct_invites (id, type, resource_id, role, inviter_subject, inviter_email, invitee_email, status, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?
      WHERE EXISTS (${authCheckSql})
        AND NOT EXISTS (${memberCheckSql})
        AND (SELECT COUNT(*) FROM direct_invites WHERE type = ? AND resource_id = ? AND status = 'pending' AND expires_at > ?) < ?
        AND (SELECT COUNT(*) FROM direct_invites WHERE inviter_subject = ? AND status = 'pending' AND expires_at > ?) < ?
      ON CONFLICT(type, resource_id, invitee_email) WHERE status = 'pending' DO UPDATE SET
        role = excluded.role,
        inviter_email = excluded.inviter_email,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
      WHERE direct_invites.inviter_subject = excluded.inviter_subject
      RETURNING id
    `).bind(
      id, type, resourceId, input.role, subject, normalizedInviter, inviteeEmail, createdAt, expiresAt,
      resourceId, subject,
      resourceId, inviteeEmail,
      type, resourceId, now, MAX_DIRECT_INVITES_PER_RESOURCE,
      subject, now, MAX_DIRECT_INVITES_PER_INVITER,
    ).first<{ id: string }>();

    if (inserted) {
      const [, emailDelivery] = await Promise.all([
        recordActivity(db, {
          workspaceId: type === "workspace" ? resourceId : null,
          mindmapId: type === "mindmap" ? resourceId : null,
          actorSub: subject,
          actorEmail: normalizedInviter,
          action: "member_invited",
          targetName: inviteeEmail,
          detail: { role: input.role, resourceType: type },
        }),
        dispatchEmail(),
      ]);
      return json(
        { id: inserted.id, type, resourceId, email: inviteeEmail, role: input.role, createdAt, expiresAt: new Date(expiresAt).toISOString(), emailDelivery },
        inserted.id === id ? 201 : 200,
      );
    }

    await requireDirectInvitePermission(db, type, resourceId, subject, input.role);
    if (await db.prepare(memberCheckSql).bind(resourceId, inviteeEmail).first()) {
      throw new HttpError(409, "该账号已是成员，可直接在成员列表中调整权限。");
    }
    const [resourceCount, inviterCount] = await db.batch([
      db.prepare("SELECT COUNT(*) AS count FROM direct_invites WHERE type = ? AND resource_id = ? AND status = 'pending' AND expires_at > ?")
        .bind(type, resourceId, now),
      db.prepare("SELECT COUNT(*) AS count FROM direct_invites WHERE inviter_subject = ? AND status = 'pending' AND expires_at > ?")
        .bind(subject, now),
    ]);
    if (Number((resourceCount.results[0] as { count?: number } | undefined)?.count ?? 0) >= MAX_DIRECT_INVITES_PER_RESOURCE) {
      throw new HttpError(409, "该资源的待接受账号邀请已达上限，请先撤回旧邀请。");
    }
    if (Number((inviterCount.results[0] as { count?: number } | undefined)?.count ?? 0) >= MAX_DIRECT_INVITES_PER_INVITER) {
      throw new HttpError(429, "待接受的账号邀请数量过多，请稍后再试。");
    }
    throw new HttpError(409, "该资源的待接受账号邀请已达上限，请先撤回旧邀请。");
  }

  const directMatch = /^\/api\/shares\/direct\/([^/]+)$/.exec(path);
  if (directMatch) {
    if (request.method !== "DELETE") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "DELETE" });
    requireOrigin(request, env);
    if (!MAP_ID.test(directMatch[1])) throw new HttpError(400, "邀请 ID 无效。");
    const result = await db.prepare(`
      UPDATE direct_invites SET status = 'revoked', responded_at = ?
      WHERE id = ? AND status = 'pending' AND (
        (type = 'workspace' AND (
          EXISTS (SELECT 1 FROM workspaces WHERE id = resource_id AND owner = ?) OR
          (inviter_subject = ? AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = resource_id AND subject = ? AND role = 'editor'))
        )) OR
        (type = 'mindmap' AND inviter_subject = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = resource_id AND owner = ? AND deleted_at IS NULL))
      )
    `).bind(Date.now(), directMatch[1], subject, subject, subject, subject, subject).run();
    if (!result.meta.changes) throw new HttpError(404, "邀请不存在或无权撤销。");
    return json({ revoked: true });
  }

  if (path === "/api/shares/members") {
    if (!["GET", "PATCH", "DELETE"].includes(request.method)) {
      return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, PATCH, DELETE" });
    }
    if (request.method === "GET") {
      const url = new URL(request.url);
      const { type, resourceId } = parseResource(url.searchParams.get("type"), url.searchParams.get("resourceId"));
      await requireResourceOwner(db, type, resourceId, subject);
      const query = type === "workspace"
        ? "SELECT subject, email, role FROM workspace_members WHERE workspace_id = ? ORDER BY COALESCE(email, subject) ASC"
        : "SELECT subject, email, role FROM mindmap_members WHERE mindmap_id = ? ORDER BY COALESCE(email, subject) ASC";
      const rows = await db.prepare(query).bind(resourceId).all<{ subject: string; email: string | null; role: ShareRole }>();
      return json(rows.results);
    }
    requireOrigin(request, env);
    const input = await readJson(request, 2048, "成员管理请求过大。");
    if (!input || typeof input !== "object" || Array.isArray(input) || !("type" in input) || !("resourceId" in input) || !("subject" in input)) {
      throw new HttpError(400, "成员管理参数无效。");
    }
    const { type, resourceId } = parseResource(input.type, input.resourceId);
    const memberSubject = parseMemberSubject(input.subject);
    if (request.method === "PATCH") {
      if (!("role" in input) || (input.role !== "viewer" && input.role !== "editor")) {
        throw new HttpError(400, "成员权限无效。");
      }
      const updateQuery = type === "workspace"
        ? `UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND subject = ?
           AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?) RETURNING email`
        : `UPDATE mindmap_members SET role = ? WHERE mindmap_id = ? AND subject = ?
           AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL) RETURNING email`;
      const result = await db.prepare(updateQuery).bind(input.role, resourceId, memberSubject, resourceId, subject).first<{ email: string | null }>();
      if (!result) throw new HttpError(404, "成员不存在或无权修改权限。");
      await recordActivity(db, {
        workspaceId: type === "workspace" ? resourceId : null,
        mindmapId: type === "mindmap" ? resourceId : null,
        actorSub: subject,
        actorEmail: inviterEmail ?? null,
        action: "member_role_changed",
        targetName: result.email ?? memberSubject,
        detail: { memberSubject, role: input.role },
      });
      return json({ subject: memberSubject, role: input.role });
    }
    const batch = type === "workspace"
      ? [
          db.prepare(`DELETE FROM workspace_members WHERE workspace_id = ? AND subject = ?
            AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?) RETURNING email`).bind(resourceId, memberSubject, resourceId, subject),
          db.prepare(`DELETE FROM mindmap_presence WHERE actor = ? AND mindmap_id IN (
            SELECT id FROM mindmaps WHERE workspace_id = ?
          ) AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)`).bind(memberSubject, resourceId, resourceId, subject),
        ]
      : [
          db.prepare(`DELETE FROM mindmap_members WHERE mindmap_id = ? AND subject = ?
            AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL) RETURNING email`).bind(resourceId, memberSubject, resourceId, subject),
          db.prepare(`DELETE FROM mindmap_presence WHERE mindmap_id = ? AND actor = ?
            AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL)`).bind(resourceId, memberSubject, resourceId, subject),
        ];
    const [removed] = await db.batch(batch);
    if (!removed.meta.changes) throw new HttpError(404, "成员不存在或无权移除。");
    const removedEmail = (removed.results[0] as { email?: string | null } | undefined)?.email ?? null;
    await recordActivity(db, {
      workspaceId: type === "workspace" ? resourceId : null,
      mindmapId: type === "mindmap" ? resourceId : null,
      actorSub: subject,
      actorEmail: inviterEmail ?? null,
      action: "member_removed",
      targetName: removedEmail ?? memberSubject,
      detail: { memberSubject },
    });
    return json({ removed: true });
  }
  if (path === "/api/shares") {
    if (request.method === "GET") {
      const url = new URL(request.url);
      const { type, resourceId } = parseResource(url.searchParams.get("type"), url.searchParams.get("resourceId"));
      await requireResourceOwner(db, type, resourceId, subject);
      const rows = await db.prepare(`
        SELECT id, role, created_at AS createdAt, expires_at AS expiresAt
        FROM share_invites
        WHERE type = ? AND resource_id = ? AND created_by = ? AND revoked_at IS NULL AND expires_at > ?
        ORDER BY created_at DESC, id
      `).bind(type, resourceId, subject, Date.now())
        .all<{ id: string; role: ShareRole; createdAt: string; expiresAt: number }>();
      return json(rows.results.map((row) => ({ ...row, type, resourceId, expiresAt: new Date(row.expiresAt).toISOString() })));
    }
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST" });
    requireOrigin(request, env);
    const input = await readJson(request, 2048, "分享请求过大。");
    if (!input || typeof input !== "object" || Array.isArray(input) || !("type" in input) || !("resourceId" in input)) {
      throw new HttpError(400, "分享资源无效。");
    }
    const { type, resourceId } = parseResource(input.type, input.resourceId);
    if (!("role" in input) || (input.role !== "viewer" && input.role !== "editor")) throw new HttpError(400, "分享权限无效。");
    await requireResourceOwner(db, type, resourceId, subject);
    const id = crypto.randomUUID();
    const token = makeToken();
    const now = Date.now();
    const expiresAt = now + invitationTtl;
    const inserted = await db.prepare(`
      INSERT INTO share_invites (id, token_hash, type, resource_id, role, created_by, expires_at)
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM share_invites WHERE type = ? AND resource_id = ? AND revoked_at IS NULL AND expires_at > ?) < ?
        AND (SELECT COUNT(*) FROM share_invites WHERE created_by = ? AND revoked_at IS NULL AND expires_at > ?) < ?
    `).bind(
      id, await tokenHash(token), type, resourceId, input.role, subject, expiresAt,
      type, resourceId, now, MAX_SHARE_INVITES_PER_RESOURCE,
      subject, now, MAX_SHARE_INVITES_PER_CREATOR,
    ).run();
    if (!inserted.meta.changes) {
      const [resourceCount, creatorCount] = await db.batch([
        db.prepare("SELECT COUNT(*) AS count FROM share_invites WHERE type = ? AND resource_id = ? AND revoked_at IS NULL AND expires_at > ?")
          .bind(type, resourceId, now),
        db.prepare("SELECT COUNT(*) AS count FROM share_invites WHERE created_by = ? AND revoked_at IS NULL AND expires_at > ?")
          .bind(subject, now),
      ]);
      if (Number((resourceCount.results[0] as { count?: number } | undefined)?.count ?? 0) >= MAX_SHARE_INVITES_PER_RESOURCE) {
        throw new HttpError(409, "该资源的有效邀请链接已达上限，请先撤销旧链接。");
      }
      if (Number((creatorCount.results[0] as { count?: number } | undefined)?.count ?? 0) >= MAX_SHARE_INVITES_PER_CREATOR) {
        throw new HttpError(429, "有效邀请链接数量过多，请先撤销旧链接。");
      }
      throw new HttpError(409, "该资源的有效邀请链接已达上限，请先撤销旧链接。");
    }
    return json({ id, token, role: input.role, expiresAt: new Date(expiresAt).toISOString() }, 201);
  }

  const match = /^\/api\/shares\/([^/]+)$/.exec(path);
  if (!match) return json({ error: "接口不存在。" }, 404);
  if (request.method !== "DELETE") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "DELETE" });
  requireOrigin(request, env);
  if (!MAP_ID.test(match[1])) throw new HttpError(400, "邀请 ID 无效。");
  const result = await db.prepare(`
    UPDATE share_invites SET revoked_at = ?
    WHERE id = ? AND created_by = ? AND revoked_at IS NULL AND (
      (type = 'workspace' AND EXISTS (SELECT 1 FROM workspaces WHERE id = resource_id AND owner = ?)) OR
      (type = 'mindmap' AND EXISTS (SELECT 1 FROM mindmaps WHERE id = resource_id AND owner = ? AND deleted_at IS NULL))
    )
  `).bind(Date.now(), match[1], subject, subject, subject).run();
  if (!result.meta.changes) throw new HttpError(404, "邀请不存在或无权撤销。");
  return json({ revoked: true });
}

function bearerInviteToken(request: Request): string {
  const authorization = request.headers.get("Authorization") ?? "";
  if (!authorization.startsWith("Bearer ") || authorization.length > 256) {
    throw new HttpError(404, "邀请不存在或已过期。");
  }
  return authorization.slice(7).trim();
}

export async function handleInvite(request: Request, env: Env, subject: string | undefined, email: string | undefined, path: string): Promise<Response> {
  let accepting: boolean;
  let token: string;
  if (path === "/api/invites/preview") {
    accepting = false;
    if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
    token = bearerInviteToken(request);
  } else if (path === "/api/invites/accept") {
    accepting = true;
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
    if (!subject) throw new HttpError(401, "请先登录后接受邀请。");
    requireOrigin(request, env);
    token = bearerInviteToken(request);
  } else {
    // Legacy path-token compatibility for previously shared 7-day invite links.
    const match = /^\/api\/invites\/([^/]+)(\/accept)?$/.exec(path);
    if (!match) return json({ error: "接口不存在。" }, 404);
    accepting = Boolean(match[2]);
    const allowed = accepting ? "POST" : "GET";
    if (request.method !== allowed) return json({ error: "请求方法不支持。" }, 405, [], { Allow: allowed });
    if (accepting) {
      if (!subject) throw new HttpError(401, "请先登录后接受邀请。");
      requireOrigin(request, env);
    }
    token = match[1];
  }
  const db = database(env);
  const invite = await activeInvitation(db, token);
  if (!accepting) {
    return json({ type: invite.type, id: invite.resourceId, name: invite.name, role: invite.role,
      expiresAt: new Date(invite.expiresAt).toISOString() }, 200, [], noReferrer);
  }
  if (!subject) throw new HttpError(401, "请先登录后接受邀请。");
  if (invite.createdBy !== subject) {
    const query = invite.type === "workspace" ? `
      INSERT INTO workspace_members (workspace_id, subject, role, email)
      SELECT i.resource_id, ?, i.role, ? FROM share_invites i
      JOIN workspaces w ON w.id = i.resource_id AND w.owner = i.created_by
      WHERE i.id = ? AND i.token_hash = ? AND i.type = 'workspace'
        AND i.revoked_at IS NULL AND i.expires_at > ?
      ON CONFLICT(workspace_id, subject) DO UPDATE SET
        role = CASE WHEN workspace_members.role = 'editor' OR excluded.role = 'editor' THEN 'editor' ELSE 'viewer' END,
        email = COALESCE(excluded.email, workspace_members.email)
    ` : `
      INSERT INTO mindmap_members (mindmap_id, subject, role, email)
      SELECT i.resource_id, ?, i.role, ? FROM share_invites i
      JOIN mindmaps m ON m.id = i.resource_id AND m.owner = i.created_by AND m.deleted_at IS NULL
      WHERE i.id = ? AND i.token_hash = ? AND i.type = 'mindmap'
        AND i.revoked_at IS NULL AND i.expires_at > ?
      ON CONFLICT(mindmap_id, subject) DO UPDATE SET
        role = CASE WHEN mindmap_members.role = 'editor' OR excluded.role = 'editor' THEN 'editor' ELSE 'viewer' END,
        email = COALESCE(excluded.email, mindmap_members.email)
    `;
    const result = await db.prepare(query).bind(subject, email ?? null, invite.id, await tokenHash(token), Date.now()).run();
    if (!result.meta.changes) throw new HttpError(404, "邀请不存在或已过期。");
    await recordActivity(db, {
      workspaceId: invite.type === "workspace" ? invite.resourceId : null,
      mindmapId: invite.type === "mindmap" ? invite.resourceId : null,
      actorSub: subject,
      actorEmail: email ?? null,
      action: "member_joined",
      targetName: email ?? subject,
      detail: { role: invite.role, via: "share_link" },
    });
  }
  return json({ accepted: true, type: invite.type, id: invite.resourceId }, 200, [], noReferrer);
}

export async function handleInboxInvite(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
  path: string,
): Promise<Response> {
  const normalizedEmail = email?.trim().toLowerCase() ?? "";
  if (!subject || !normalizedEmail) throw new HttpError(401, "请先登录后查看邀请。");
  const db = database(env);

  if (path === "/api/invites/inbox") {
    if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
    const rows = await db.prepare(`
      SELECT i.id, i.type, i.resource_id AS resourceId, i.role, i.inviter_email AS inviterEmail,
        i.created_at AS createdAt, i.expires_at AS expiresAt, COALESCE(w.name, m.title) AS name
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
      LIMIT 50
    `).bind(normalizedEmail, Date.now()).all<{
      id: string;
      type: ShareType;
      resourceId: string;
      role: ShareRole;
      inviterEmail: string;
      createdAt: string;
      expiresAt: number;
      name: string;
    }>();
    return json(rows.results.map((row) => ({ ...row, expiresAt: new Date(row.expiresAt).toISOString() })));
  }

  const match = /^\/api\/invites\/inbox\/([^/]+)\/(accept|decline)$/.exec(path);
  if (!match) return json({ error: "接口不存在。" }, 404);
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  requireOrigin(request, env);
  const [, inviteId, action] = match;
  if (!MAP_ID.test(inviteId)) throw new HttpError(400, "邀请 ID 无效。");

  const now = Date.now();
  if (action === "decline") {
    const result = await db.prepare(`
      UPDATE direct_invites SET status = 'declined', responded_at = ?
      WHERE id = ? AND invitee_email = ? AND status = 'pending' AND expires_at > ?
    `).bind(now, inviteId, normalizedEmail, now).run();
    if (!result.meta.changes) throw new HttpError(404, "邀请不存在或已过期。");
    return json({ declined: true });
  }

  const invite = await db.prepare(`
    SELECT i.id, i.type, i.resource_id AS resourceId, i.role, i.inviter_subject AS inviterSubject,
      COALESCE(w.owner, m.owner) AS resourceOwner
    FROM direct_invites i
    LEFT JOIN workspaces w ON i.type = 'workspace' AND w.id = i.resource_id AND (
      w.owner = i.inviter_subject OR (
        i.role = 'viewer' AND EXISTS (
          SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.subject = i.inviter_subject AND wm.role = 'editor'
        )
      )
    )
    LEFT JOIN mindmaps m ON i.type = 'mindmap' AND m.id = i.resource_id AND m.owner = i.inviter_subject AND m.deleted_at IS NULL
    WHERE i.id = ? AND i.invitee_email = ? AND i.status = 'pending' AND i.expires_at > ?
      AND ((i.type = 'workspace' AND w.id IS NOT NULL) OR (i.type = 'mindmap' AND m.id IS NOT NULL))
  `).bind(inviteId, normalizedEmail, now).first<{
    id: string;
    type: ShareType;
    resourceId: string;
    role: ShareRole;
    inviterSubject: string;
    resourceOwner: string;
  }>();
  if (!invite) throw new HttpError(404, "邀请不存在或已过期。");

  const batch: D1PreparedStatement[] = [
    db.prepare(`
      UPDATE direct_invites SET status = 'accepted', responded_at = ?
      WHERE id = ? AND invitee_email = ? AND status = 'pending' AND expires_at > ? AND (
        (type = 'workspace' AND (
          EXISTS (SELECT 1 FROM workspaces WHERE id = resource_id AND owner = inviter_subject) OR
          (role = 'viewer' AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = resource_id AND subject = inviter_subject AND role = 'editor'))
        )) OR
        (type = 'mindmap' AND EXISTS (SELECT 1 FROM mindmaps WHERE id = resource_id AND owner = inviter_subject AND deleted_at IS NULL))
      )
    `).bind(now, invite.id, normalizedEmail, now),
  ];

  if (invite.resourceOwner !== subject) {
    const membershipSql = invite.type === "workspace" ? `
      INSERT INTO workspace_members (workspace_id, subject, role, email)
      SELECT i.resource_id, ?, i.role, ? FROM direct_invites i
      JOIN workspaces w ON w.id = i.resource_id AND (
        w.owner = i.inviter_subject OR (
          i.role = 'viewer' AND EXISTS (
            SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.subject = i.inviter_subject AND wm.role = 'editor'
          )
        )
      )
      WHERE i.id = ? AND i.invitee_email = ? AND i.status = 'accepted' AND i.responded_at = ?
      ON CONFLICT(workspace_id, subject) DO UPDATE SET
        role = CASE WHEN workspace_members.role = 'editor' OR excluded.role = 'editor' THEN 'editor' ELSE 'viewer' END,
        email = COALESCE(excluded.email, workspace_members.email)
    ` : `
      INSERT INTO mindmap_members (mindmap_id, subject, role, email)
      SELECT i.resource_id, ?, i.role, ? FROM direct_invites i
      JOIN mindmaps m ON m.id = i.resource_id AND m.owner = i.inviter_subject AND m.deleted_at IS NULL
      WHERE i.id = ? AND i.invitee_email = ? AND i.status = 'accepted' AND i.responded_at = ?
      ON CONFLICT(mindmap_id, subject) DO UPDATE SET
        role = CASE WHEN mindmap_members.role = 'editor' OR excluded.role = 'editor' THEN 'editor' ELSE 'viewer' END,
        email = COALESCE(excluded.email, mindmap_members.email)
    `;
    batch.push(db.prepare(membershipSql).bind(subject, email!.trim(), invite.id, normalizedEmail, now));
  }

  const results = await db.batch(batch);
  if (!results[0].meta.changes) throw new HttpError(404, "邀请不存在或已过期。");
  if (invite.resourceOwner !== subject) {
    await recordActivity(db, {
      workspaceId: invite.type === "workspace" ? invite.resourceId : null,
      mindmapId: invite.type === "mindmap" ? invite.resourceId : null,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: "member_joined",
      targetName: normalizedEmail,
      detail: { role: invite.role, via: "direct_invite" },
    });
  }
  return json({ accepted: true, type: invite.type, id: invite.resourceId });
}
