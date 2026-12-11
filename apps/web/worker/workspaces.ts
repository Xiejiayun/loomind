import { MAP_ID, OWNER_HEADER, type MindmapSummary } from "../src/drafts/shared.js";
import { PERSONAL, SHARED, type WorkspaceSummary } from "../src/workspace-groups.js";
import type { DbClient } from "./db-session.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { accessibleMindmapsListSql, database, workspaceRole, type Access } from "./permissions.js";
import { invalidatePublicLinkKv } from "./public-links.js";
import { workspaceTemplates } from "./workspace-templates.js";

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_BOOTSTRAP_MAPS = 500;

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
  LEFT JOIN workspaces w ON i.type = 'workspace' AND w.id = i.resource_id AND w.owner = i.inviter_subject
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
    db.prepare(accessibleMindmapsListSql).bind(subject, MAX_BOOTSTRAP_MAPS),
    db.prepare(VISIBLE_WORKSPACES_SQL).bind(subject, subject, subject, subject),
    db.prepare("SELECT space_order FROM workspace_sidebar_orders WHERE subject = ?").bind(subject),
    ...(normalizedEmail ? [db.prepare(PENDING_INBOX_INVITES_SQL).bind(normalizedEmail, Date.now())] : []),
  ];
  const results = await db.batch(statements);

  const rawMaps = (results[0].results as RawBootstrapMap[]) ?? [];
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

  return json({ maps, workspaces, order, inboxInvites });
}

export async function handleWorkspace(request: Request, env: Env, subject: string | undefined, path: string): Promise<Response> {
  if (!subject) throw new HttpError(401, "请先登录后访问工作空间。");
  const db = database(env);
  const templateRoute = /^\/api\/workspaces\/([^/]+)\/templates(?:\/([^/]+)(?:\/(copies))?)?$/.exec(path);
  if (templateRoute) return workspaceTemplates(request, env, db, subject, templateRoute[1], templateRoute[2], templateRoute[3]);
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
    return json(payload, 201);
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
      return json({ id: workspaceId, name });
    }
    const trashOwnedMaps = new URL(request.url).searchParams.get("trashOwnedMaps") === "true";
    const batch: D1PreparedStatement[] = [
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
      db.prepare("DELETE FROM share_invites WHERE type = 'workspace' AND resource_id = ? AND created_by = ?").bind(workspaceId, subject),
      db.prepare("DELETE FROM direct_invites WHERE type = 'workspace' AND resource_id = ? AND inviter_subject = ?").bind(workspaceId, subject),
      db.prepare("DELETE FROM workspaces WHERE id = ? AND owner = ?").bind(workspaceId, subject),
    ];
    const results = await db.batch(batch);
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
    const [moved] = await db.batch([
      db.prepare(`UPDATE mindmaps SET workspace_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND owner = ? AND deleted_at IS NULL`).bind(mindmapId, subject),
      db.prepare(`DELETE FROM mindmap_presence WHERE mindmap_id = ? AND actor != ?
        AND actor NOT IN (SELECT subject FROM mindmap_members WHERE mindmap_id = ?)
        AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ? AND deleted_at IS NULL)`).bind(mindmapId, subject, mindmapId, mindmapId, subject),
    ]);
    if (!moved.meta.changes) throw new HttpError(404, "导图不存在或无权移动。");
    return json({ id: mindmapId, workspaceId: null });
  }
  if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");
  const role = await workspaceRole(db, subject, workspaceId);
  if (role !== "owner" && role !== "editor") throw new HttpError(403, "没有向该工作空间添加导图的权限。");
  const result = await db.prepare(`
    UPDATE mindmaps SET workspace_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ? AND owner = ? AND deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM workspaces w
      LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.subject = ?
      WHERE w.id = ? AND (w.owner = ? OR wm.role = 'editor')
    )
  `).bind(workspaceId, mindmapId, subject, subject, workspaceId, subject).run();
  if (!result.meta.changes) throw new HttpError(404, "导图不存在或无权移动。");
  return json({ id: mindmapId, workspaceId });
}
