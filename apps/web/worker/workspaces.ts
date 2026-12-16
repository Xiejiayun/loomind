import { MAP_ID, OWNER_HEADER, type MindmapSummary } from "../src/drafts/shared.js";
import { PERSONAL, SHARED, type WorkspaceSummary } from "../src/workspace-groups.js";
import { recordActivity } from "./activity.js";
import type { DbClient } from "./db-session.js";
import { packDocument, unpackDocument, writeDocumentStorage } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { syncKnowledgeIndex } from "./knowledge.js";
import { MAP_PAGE_SIZE, mapPage } from "./map-pages.js";
import { resolveEmailForSubject } from "./notifications.js";
import { accessibleMindmapSummarySql, accessibleMindmapsListSql, database, mindmapPermission, visibleMindmap, workspaceRole, type Access } from "./permissions.js";
import { invalidatePublicLinkKv } from "./public-links.js";
import { workspaceTemplates } from "./workspace-templates.js";

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

const VISIBLE_WORKSPACES_SQL = `
  SELECT w.id, w.name, w.created_at AS createdAt,
    CASE WHEN w.owner = ? THEN 'owner' ELSE wm.role END AS role,
    (SELECT COUNT(*) FROM workspace_members wm2 WHERE wm2.workspace_id = w.id) AS memberCount
  FROM workspaces w
  LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.subject = ?
  WHERE w.owner = ? OR w.id IN (SELECT workspace_id FROM workspace_members WHERE subject = ?)
  ORDER BY w.created_at DESC, w.id
`;

const PENDING_INBOX_INVITES_SQL = `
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
`;

async function readWorkspaceName(request: Request): Promise<string> {
  const input = await readJson(request, 1024, "工作空间名称过长。");
  const name = input && typeof input === "object" && !Array.isArray(input) && "name" in input && typeof input.name === "string"
    ? input.name.trim() : "";
  // eslint-disable-next-line no-control-regex
  if (!name || [...name].length > 80 || new TextEncoder().encode(name).length > 240 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new HttpError(400, "工作空间名称须为 1 至 80 个字符。");
  }
  return name;
}

async function visibleWorkspaces(db: DbClient, subject: string) {
  const rows = await db.prepare(VISIBLE_WORKSPACES_SQL).bind(subject, subject, subject, subject).all<WorkspaceSummary>();
  return rows.results;
}

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named/i.test(msg);
}

type RawBootstrapMap = Omit<MindmapSummary, "shared"> & { workspaceId: string | null; access: Access; shared?: number | boolean };
type RawInboxInvite = {
  id: string;
  type: "workspace" | "mindmap";
  resourceId: string;
  role: "viewer" | "editor";
  inviterEmail: string;
  createdAt: string;
  expiresAt: number;
  name: string;
};

export async function handleMindmapSummary(request: Request, env: Env, subject: string | undefined, id: string) {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");
  const row = await database(env).prepare(accessibleMindmapSummarySql).bind(subject, id).first<RawBootstrapMap>();
  if (!row) throw new HttpError(404, "导图不存在或无权访问。");
  return json({ ...row, shared: Boolean(row.shared) });
}

export async function handleWorkspaceBootstrap(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  const db = database(env);
  const normalizedEmail = email?.trim().toLowerCase() ?? "";

  const statements: D1PreparedStatement[] = [
    db.prepare(accessibleMindmapsListSql).bind(subject, MAP_PAGE_SIZE + 1),
    db.prepare(VISIBLE_WORKSPACES_SQL).bind(subject, subject, subject, subject),
    db.prepare("SELECT space_order FROM workspace_sidebar_orders WHERE subject = ?").bind(subject),
    ...(normalizedEmail ? [db.prepare(PENDING_INBOX_INVITES_SQL).bind(normalizedEmail, Date.now())] : []),
  ];
  const results = await db.batch(statements);

  const { items: rawMaps, nextCursor: nextMapsCursor } = mapPage(results[0].results as RawBootstrapMap[], "updatedAt", MAP_PAGE_SIZE);
  const maps: MindmapSummary[] = rawMaps.map((row) => ({
    id: row.id,
    title: row.title,
    revision: row.revision,
    updatedAt: row.updatedAt,
    workspaceId: row.workspaceId,
    access: row.access,
    shared: Boolean(row.shared),
  }));
  const workspaces = (results[1].results as WorkspaceSummary[]) ?? [];
  const orderRow = (results[2].results as Array<{ space_order?: string }>)?.[0];
  let order: string[] = [];
  if (orderRow?.space_order) {
    try {
      const parsed = JSON.parse(orderRow.space_order);
      if (Array.isArray(parsed)) order = parsed as string[];
    } catch {
      order = [];
    }
  }
  const rawInvites = normalizedEmail ? ((results[3]?.results as RawInboxInvite[]) ?? []) : [];
  const inboxInvites = rawInvites.map((row) => ({
    ...row,
    expiresAt: new Date(row.expiresAt).toISOString(),
  }));

  return json({ maps, nextMapsCursor, workspaces, order, inboxInvites });
}

/**
 * Duplicate / Copy an accessible mindmap into Personal or a target Workspace
 * (`POST /api/mindmaps/:id/duplicate`). Safely copies content-addressed blobs or legacy blocks
 * and immediately indexes the duplicated map.
 */
export async function handleDuplicateMindmap(
  request: Request,
  env: Env,
  subject: string | undefined,
  email: string | undefined,
  mapId: string,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  requireOrigin(request, env);
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  let body: Record<string, unknown> = {};
  if (request.headers.get("content-type")?.includes("application/json")) {
    const parsed = await readJson(request, 2048, "请求过大。");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  }

  let targetWorkspaceId: string | null | undefined;
  if ("workspaceId" in body) {
    if (body.workspaceId === null || body.workspaceId === "" || body.workspaceId === PERSONAL) {
      targetWorkspaceId = null;
    } else if (typeof body.workspaceId === "string" && MAP_ID.test(body.workspaceId)) {
      targetWorkspaceId = body.workspaceId;
    } else {
      throw new HttpError(400, "工作空间 ID 无效。");
    }
  }

  const permit = await mindmapPermission(db, subject, mapId);
  if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");

  const resolvedWorkspaceId = targetWorkspaceId !== undefined ? targetWorkspaceId : permit.workspaceId;
  if (resolvedWorkspaceId !== null) {
    const wsRole = await workspaceRole(db, subject, resolvedWorkspaceId);
    if (wsRole !== "owner" && wsRole !== "editor") {
      throw new HttpError(403, "没有向该工作空间添加导图的权限。");
    }
  }

  const source = await visibleMindmap(db, subject, mapId);
  if (!source) throw new HttpError(404, "导图不存在或无权访问。");
  const titleRow = await db.prepare("SELECT title FROM mindmaps WHERE id = ? AND deleted_at IS NULL")
    .bind(mapId).first<{ title: string }>();
  const sourceTitle = titleRow?.title ?? "Untitled";
  const requestedTitle = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : "";
  const copyTitle = requestedTitle || `${sourceTitle} (Copy)`.slice(0, 120);

  const doc = await unpackDocument(env, db, mapId, source.document);
  const packed = await packDocument(env, JSON.stringify(doc), copyTitle, doc);
  const newId = crypto.randomUUID();
  const saveToken = crypto.randomUUID();
  const normalizedEmail = email?.trim().toLowerCase() ?? null;

  const writeCopy = (withEmailCol: boolean) => db.batch([
    db.prepare(`
      INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token, workspace_id, content_bytes)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
    `).bind(newId, subject, packed.indexTitle, packed.stored, saveToken, saveToken, resolvedWorkspaceId, packed.bytes),
    ...writeDocumentStorage(db, newId, saveToken, 1, packed),
    withEmailCol
      ? db.prepare(`
          INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email)
          VALUES (?, 1, ?, ?, ?, ?)
        `).bind(newId, packed.indexTitle, packed.stored, subject, normalizedEmail)
      : db.prepare(`
          INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
          VALUES (?, 1, ?, ?, ?)
        `).bind(newId, packed.indexTitle, packed.stored, subject),
  ]);

  try {
    await writeCopy(true);
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    await writeCopy(false);
  }

  await Promise.all([
    syncKnowledgeIndex(db, newId, doc, { revision: 1, saveToken }).catch(() => console.warn(JSON.stringify({ event: "knowledge_index_pending" }))),
    recordActivity(db, {
      workspaceId: resolvedWorkspaceId,
      mindmapId: newId,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: "map_copied",
      targetName: packed.indexTitle,
      detail: { sourceMapId: mapId, sourceTitle, targetWorkspaceId: resolvedWorkspaceId },
    }),
  ]);

  return json({ id: newId, title: packed.indexTitle, workspaceId: resolvedWorkspaceId, revision: 1 }, 201);
}

export async function handleWorkspace(
  request: Request,
  env: Env,
  subject: string | undefined,
  path: string,
  email?: string,
): Promise<Response> {
  if (!subject) throw new HttpError(401, "请先登录后访问工作空间。");
  const db = database(env);
  const normalizedEmail = email?.trim().toLowerCase() ?? null;
  const templateRoute = /^\/api\/workspaces\/([^/]+)\/templates(?:\/([^/]+)(?:\/(copies))?)?$/.exec(path);
  if (templateRoute) {
    return workspaceTemplates(request, env, db, subject, templateRoute[1], templateRoute[2], templateRoute[3], normalizedEmail ?? undefined);
  }
  if (path === "/api/workspaces/order") {
    if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
    if (request.method === "GET") {
      const saved = await db.prepare("SELECT space_order FROM workspace_sidebar_orders WHERE subject = ?").bind(subject).first<string>("space_order");
      return json(saved ? JSON.parse(saved) : []);
    }
    if (request.method !== "PUT") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, PUT" });
    requireOrigin(request, env);
    const order = await readJson(request, 64 * 1024, "工作区排序过长。");
    if (!Array.isArray(order) || order.includes(PERSONAL) !== order.includes(SHARED) || new Set(order).size !== order.length ||
        !order.every((id) => typeof id === "string" && (id === PERSONAL || id === SHARED || MAP_ID.test(id)))) {
      throw new HttpError(400, "工作区排序无效。");
    }
    const allowed = new Set([PERSONAL, SHARED, ...(await visibleWorkspaces(db, subject)).map((space) => space.id)]);
    if (order.some((id) => !allowed.has(id))) throw new HttpError(409, "工作区列表已更改，请刷新后重试。");
    await db.prepare(`INSERT INTO workspace_sidebar_orders (subject, space_order) VALUES (?, ?)
      ON CONFLICT(subject) DO UPDATE SET space_order = excluded.space_order`).bind(subject, JSON.stringify(order)).run();
    return json(order);
  }
  if (path === "/api/workspaces") {
    if (request.method === "GET") return json(await visibleWorkspaces(db, subject));
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, POST" });
    requireOrigin(request, env);
    const name = await readWorkspaceName(request);
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
    const validKey = idempotencyKey && IDEMPOTENCY_KEY_RE.test(idempotencyKey) ? idempotencyKey : null;
    const nowMs = Date.now();
    const id = crypto.randomUUID();
    const createdAt = new Date(nowMs).toISOString();
    const payload: WorkspaceSummary = { id, name, role: "owner", createdAt, memberCount: 0 };
    if (validKey) {
      const payloadJson = JSON.stringify(payload);
      // Atomically claim the idempotency key first inside a single D1 batch so concurrent retries
      // with the same key can never create duplicate workspaces.
      const [, claimed, , existing] = await db.batch([
        db.prepare(
          "DELETE FROM idempotency_keys WHERE owner = ? AND route = 'POST /api/workspaces' AND key = ? AND expires_at_ms <= ?",
        ).bind(subject, validKey, nowMs),
        db.prepare(`
          INSERT INTO idempotency_keys (owner, route, key, status_code, response_json, expires_at_ms)
          VALUES (?, 'POST /api/workspaces', ?, 201, ?, ?)
          ON CONFLICT(owner, route, key) DO NOTHING
        `).bind(subject, validKey, payloadJson, nowMs + IDEMPOTENCY_TTL_MS),
        db.prepare(`
          INSERT INTO workspaces (id, owner, name, created_at)
          SELECT ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM idempotency_keys
            WHERE owner = ? AND route = 'POST /api/workspaces' AND key = ? AND response_json = ?
          )
        `).bind(id, subject, name, createdAt, subject, validKey, payloadJson),
        db.prepare(`
          SELECT status_code AS statusCode, response_json AS responseJson
          FROM idempotency_keys
          WHERE owner = ? AND route = 'POST /api/workspaces' AND key = ?
        `).bind(subject, validKey),
      ]);
      if (!Number(claimed.meta.changes ?? 0)) {
        const prior = existing.results[0] as { statusCode: number; responseJson: string } | undefined;
        if (prior) return json(JSON.parse(prior.responseJson), prior.statusCode);
      }
    } else {
      await db.prepare("INSERT INTO workspaces (id, owner, name, created_at) VALUES (?, ?, ?, ?)")
        .bind(id, subject, name, createdAt).run();
    }
    await recordActivity(db, {
      workspaceId: id,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: "workspace_created",
      targetName: name,
    });
    return json(payload, 201);
  }

  const transferMatch = /^\/api\/workspaces\/([^/]+)\/transfer-ownership$/.exec(path);
  if (transferMatch) {
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
    requireOrigin(request, env);
    const workspaceId = transferMatch[1];
    if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");
    const input = await readJson(request, 2048, "请求过大。");
    const rawNewOwner = input && typeof input === "object" && !Array.isArray(input) && "newOwnerSubject" in input
      ? input.newOwnerSubject
      : null;
    const newOwnerSubject = typeof rawNewOwner === "string" ? rawNewOwner.trim() : "";
    if (!newOwnerSubject || newOwnerSubject.length > 255) throw new HttpError(400, "成员标识无效。");
    if (newOwnerSubject === subject) throw new HttpError(400, "不能将工作空间所有权转让给自己。");

    const [wsRow, targetMember] = await Promise.all([
      db.prepare("SELECT id, owner, name FROM workspaces WHERE id = ?").bind(workspaceId)
        .first<{ id: string; owner: string; name: string }>(),
      db.prepare("SELECT subject, email, role FROM workspace_members WHERE workspace_id = ? AND subject = ?")
        .bind(workspaceId, newOwnerSubject)
        .first<{ subject: string; email: string | null; role: "editor" | "viewer" }>(),
    ]);
    if (!wsRow || wsRow.owner !== subject) throw new HttpError(403, "只有工作空间所有者可以转让所有权。");
    if (!targetMember) throw new HttpError(404, "目标账号不是该工作空间成员。");

    const prevOwnerEmail = normalizedEmail ?? (await resolveEmailForSubject(db, subject, subject, normalizedEmail ?? undefined));
    // Atomically transfer ownership in a single D1 batch:
    // 1. Update workspaces.owner (CAS guarded on current owner)
    // 2. Remove new owner from workspace_members
    // 3. Add previous owner as 'editor' in workspace_members so they retain continuity
    // 4. Re-attribute active workspace invites to the new owner so pending links/invites remain valid
    const [updated] = await db.batch([
      db.prepare("UPDATE workspaces SET owner = ? WHERE id = ? AND owner = ?").bind(newOwnerSubject, workspaceId, subject),
      db.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND subject = ? AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)")
        .bind(workspaceId, newOwnerSubject, workspaceId, newOwnerSubject),
      db.prepare(`
        INSERT INTO workspace_members (workspace_id, subject, role, email)
        SELECT ?, ?, 'editor', ? WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)
        ON CONFLICT(workspace_id, subject) DO UPDATE SET role = 'editor', email = COALESCE(excluded.email, workspace_members.email)
      `).bind(workspaceId, subject, prevOwnerEmail, workspaceId, newOwnerSubject),
      db.prepare("UPDATE share_invites SET created_by = ? WHERE type = 'workspace' AND resource_id = ? AND created_by = ? AND revoked_at IS NULL")
        .bind(newOwnerSubject, workspaceId, subject),
      db.prepare("UPDATE direct_invites SET inviter_subject = ? WHERE type = 'workspace' AND resource_id = ? AND inviter_subject = ? AND status = 'pending'")
        .bind(newOwnerSubject, workspaceId, subject),
    ]);
    if (!updated.meta.changes) throw new HttpError(409, "工作空间所有权已变更，请刷新后重试。");

    const newOwnerEmail = targetMember.email?.trim().toLowerCase() ?? null;
    await recordActivity(db, {
      workspaceId,
      actorSub: subject,
      actorEmail: prevOwnerEmail,
      action: "ownership_transferred",
      targetName: wsRow.name,
      detail: {
        previousOwnerSubject: subject,
        previousOwnerEmail: prevOwnerEmail,
        newOwnerSubject,
        newOwnerEmail,
      },
    });
    return json({
      transferred: true,
      workspaceId,
      newOwnerSubject,
      newOwnerEmail,
    });
  }

  const singleSpace = /^\/api\/workspaces\/([^/]+)$/.exec(path);
  if (singleSpace) {
    if (request.method !== "PATCH" && request.method !== "DELETE") {
      return json({ error: "请求方法不支持。" }, 405, [], { Allow: "PATCH, DELETE" });
    }
    requireOrigin(request, env);
    const workspaceId = singleSpace[1];
    if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");
    if (request.method === "PATCH") {
      const name = await readWorkspaceName(request);
      const result = await db.prepare("UPDATE workspaces SET name = ? WHERE id = ? AND owner = ?")
        .bind(name, workspaceId, subject).run();
      if (!result.meta.changes) throw new HttpError(404, "工作空间不存在或无权修改。");
      await recordActivity(db, {
        workspaceId,
        actorSub: subject,
        actorEmail: normalizedEmail,
        action: "workspace_renamed",
        targetName: name,
      });
      return json({ id: workspaceId, name });
    }
    const trashOwnedMaps = new URL(request.url).searchParams.get("trashOwnedMaps") === "true";
    const runDeleteBatch = (includeActivity: boolean) => db.batch([
      ...(trashOwnedMaps ? [
        db.prepare(`UPDATE mindmaps SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), deleted_by = ?
          WHERE workspace_id = ? AND owner = ? AND deleted_at IS NULL
            AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)
          RETURNING id`).bind(subject, workspaceId, subject, workspaceId, subject),
      ] : []),
      db.prepare(`DELETE FROM content_blob_refs WHERE ref_kind = 'template' AND resource_id IN (
        SELECT id FROM workspace_templates WHERE workspace_id = ?
      ) AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)`).bind(workspaceId, workspaceId, subject),
      db.prepare(`DELETE FROM mindmap_presence WHERE mindmap_id IN (
        SELECT id FROM mindmaps WHERE workspace_id = ?
      ) AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)`).bind(workspaceId, workspaceId, subject),
      db.prepare(`UPDATE mindmaps SET workspace_id = NULL WHERE workspace_id = ?
        AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)`).bind(workspaceId, workspaceId, subject),
      db.prepare("DELETE FROM share_invites WHERE type = 'workspace' AND resource_id = ? AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)").bind(workspaceId, workspaceId, subject),
      db.prepare("DELETE FROM direct_invites WHERE type = 'workspace' AND resource_id = ? AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)").bind(workspaceId, workspaceId, subject),
      ...(includeActivity ? [
        db.prepare("DELETE FROM workspace_activity WHERE workspace_id = ? AND EXISTS (SELECT 1 FROM workspaces WHERE id = ? AND owner = ?)").bind(workspaceId, workspaceId, subject),
      ] : []),
      db.prepare("DELETE FROM workspaces WHERE id = ? AND owner = ?").bind(workspaceId, subject),
    ]);
    let results: D1Result[];
    try {
      results = await runDeleteBatch(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/no such table:\s*workspace_activity/i.test(msg)) throw err;
      results = await runDeleteBatch(false);
    }
    if (!results[results.length - 1].meta.changes) throw new HttpError(404, "工作空间不存在或无权删除。");
    if (trashOwnedMaps) {
      const trashedRows = (results[0].results as Array<{ id: string }>) ?? [];
      if (trashedRows.length > 0) {
        await Promise.all(trashedRows.map((r) => invalidatePublicLinkKv(env, r.id)));
      }
      return json({ deleted: true, trashedOwnedMaps: trashedRows.length });
    }
    return json({ deleted: true });
  }

  const leaveMatch = /^\/api\/workspaces\/([^/]+)\/leave$/.exec(path);
  if (leaveMatch) {
    if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
    requireOrigin(request, env);
    const workspaceId = leaveMatch[1];
    if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");
    const [left] = await db.batch([
      db.prepare("DELETE FROM workspace_members WHERE workspace_id = ? AND subject = ?").bind(workspaceId, subject),
      db.prepare(`DELETE FROM mindmap_presence WHERE actor = ? AND mindmap_id IN (
        SELECT id FROM mindmaps WHERE workspace_id = ?
      )`).bind(subject, workspaceId),
    ]);
    if (!left.meta.changes) throw new HttpError(404, "未加入该工作空间或你是所有者。");
    await recordActivity(db, {
      workspaceId,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: "member_left",
      targetName: normalizedEmail ?? subject,
    });
    return json({ left: true });
  }

  const match = /^\/api\/workspaces\/([^/]+)\/mindmaps$/.exec(path);
  if (!match) return json({ error: "接口不存在。" }, 404);
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  requireOrigin(request, env);
  const workspaceId = match[1];
  const input = await readJson(request, 2048, "请求过大。");
  const mindmapId = input && typeof input === "object" && !Array.isArray(input) && "mindmapId" in input ? input.mindmapId : null;
  if (typeof mindmapId !== "string" || !MAP_ID.test(mindmapId)) throw new HttpError(400, "导图 ID 无效。");
  if (workspaceId === PERSONAL) {
    const prev = await db.prepare("SELECT title, workspace_id AS workspaceId FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL")
      .bind(mindmapId, subject).first<{ title: string; workspaceId: string | null }>();
    const [moved] = await db.batch([
      db.prepare(`UPDATE mindmaps SET workspace_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND owner = ? AND deleted_at IS NULL`).bind(mindmapId, subject),
      db.prepare(`DELETE FROM mindmap_presence WHERE mindmap_id = ? AND actor != ?
        AND actor NOT IN (SELECT subject FROM mindmap_members WHERE mindmap_id = ?)
        AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL)`).bind(mindmapId, subject, mindmapId, mindmapId, subject),
    ]);
    if (!moved.meta.changes) throw new HttpError(404, "导图不存在或无权移动。");
    await recordActivity(db, {
      workspaceId: prev?.workspaceId ?? null,
      mindmapId,
      actorSub: subject,
      actorEmail: normalizedEmail,
      action: "map_moved",
      targetName: prev?.title ?? mindmapId,
      detail: { toWorkspaceId: null },
    });
    return json({ id: mindmapId, workspaceId: null });
  }
  if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");
  const role = await workspaceRole(db, subject, workspaceId);
  if (role !== "owner" && role !== "editor") throw new HttpError(403, "没有向该工作空间添加导图的权限。");
  const prevMap = await db.prepare("SELECT title FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL")
    .bind(mindmapId, subject).first<{ title: string }>();
  const result = await db.prepare(`
    UPDATE mindmaps SET workspace_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ? AND owner = ? AND deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM workspaces w
      LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.subject = ?
      WHERE w.id = ? AND (w.owner = ? OR wm.role = 'editor')
    )
  `).bind(workspaceId, mindmapId, subject, subject, workspaceId, subject).run();
  if (!result.meta.changes) throw new HttpError(404, "导图不存在或无权移动。");
  await recordActivity(db, {
    workspaceId,
    mindmapId,
    actorSub: subject,
    actorEmail: normalizedEmail,
    action: "map_moved",
    targetName: prevMap?.title ?? mindmapId,
    detail: { toWorkspaceId: workspaceId },
  });
  return json({ id: mindmapId, workspaceId });
}
