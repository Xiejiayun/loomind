import { MAP_ID } from "../src/drafts/shared.js";
import type { DbClient } from "./db-session.js";
import { HttpError, json } from "./http.js";
import { database, mindmapPermission, workspaceRole } from "./permissions.js";

export interface ActivityRecord {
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

export interface ActivityInput {
  workspaceId?: string | null;
  mindmapId?: string | null;
  actorSub: string;
  actorEmail?: string | null;
  action: string;
  targetName?: string | null;
  detail?: Record<string, unknown> | null;
}

const MAX_ACTIVITY_LIMIT = 100;
const DEFAULT_ACTIVITY_LIMIT = 50;

export function insertActivityStatement(db: DbClient, input: ActivityInput): D1PreparedStatement {
  const id = crypto.randomUUID();
  const detailJson = input.detail ? JSON.stringify(input.detail).slice(0, 2000) : null;
  const targetName = input.targetName ? input.targetName.trim().slice(0, 160) : null;
  const actorEmail = input.actorEmail ? input.actorEmail.trim().slice(0, 254) : null;
  return db.prepare(`
    INSERT INTO workspace_activity (id, workspace_id, mindmap_id, actor_sub, actor_email, action, target_name, detail_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id,
    input.workspaceId ?? null,
    input.mindmapId ?? null,
    input.actorSub,
    actorEmail,
    input.action,
    targetName,
    detailJson,
  );
}

/**
 * Best-effort activity log writer. Never fails the primary mutation if a pre-0030 test fixture
 * omits `workspace_activity` or if a transient error occurs.
 */
export async function recordActivity(db: DbClient, input: ActivityInput): Promise<void> {
  try {
    await insertActivityStatement(db, input).run();
  } catch {
    // Best-effort audit recording; never break primary user actions.
  }
}

function parseActivityRow(row: {
  id: string;
  workspaceId: string | null;
  mindmapId: string | null;
  actorSub: string;
  actorEmail: string | null;
  action: string;
  targetName: string | null;
  detailJson: string | null;
  createdAt: string;
}): ActivityRecord {
  let detail: Record<string, unknown> | null = null;
  if (row.detailJson) {
    try {
      const parsed = JSON.parse(row.detailJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        detail = parsed as Record<string, unknown>;
      }
    } catch {
      detail = null;
    }
  }
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    mindmapId: row.mindmapId,
    actorSub: row.actorSub,
    actorEmail: row.actorEmail,
    action: row.action,
    targetName: row.targetName,
    detail,
    createdAt: row.createdAt,
  };
}

function parseLimit(request: Request): number {
  const raw = new URL(request.url).searchParams.get("limit");
  if (!raw) return DEFAULT_ACTIVITY_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_ACTIVITY_LIMIT;
  return Math.min(parsed, MAX_ACTIVITY_LIMIT);
}

export async function handleWorkspaceActivity(
  request: Request,
  env: Env,
  subject: string | undefined,
  workspaceId: string,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "请先登录后访问工作空间。");
  if (!MAP_ID.test(workspaceId)) throw new HttpError(400, "工作空间 ID 无效。");
  const db = database(env);
  const role = await workspaceRole(db, subject, workspaceId);
  if (!role) throw new HttpError(404, "工作空间不存在或无权访问。");
  const limit = parseLimit(request);
  try {
    const { results } = await db.prepare(`
      SELECT id, workspace_id AS workspaceId, mindmap_id AS mindmapId,
        actor_sub AS actorSub, actor_email AS actorEmail, action,
        target_name AS targetName, detail_json AS detailJson, created_at AS createdAt
      FROM workspace_activity
      WHERE workspace_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).bind(workspaceId, limit).all<{
      id: string;
      workspaceId: string | null;
      mindmapId: string | null;
      actorSub: string;
      actorEmail: string | null;
      action: string;
      targetName: string | null;
      detailJson: string | null;
      createdAt: string;
    }>();
    return json(results.map(parseActivityRow));
  } catch {
    return json([]);
  }
}

export async function handleMindmapActivity(
  request: Request,
  env: Env,
  subject: string | undefined,
  mapId: string,
): Promise<Response> {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (!MAP_ID.test(mapId)) throw new HttpError(400, "导图 ID 无效。");
  const db = database(env);
  const permit = await mindmapPermission(db, subject, mapId);
  if (!permit?.access) throw new HttpError(404, "导图不存在或无权访问。");
  const limit = parseLimit(request);
  try {
    const { results } = await db.prepare(`
      SELECT id, workspace_id AS workspaceId, mindmap_id AS mindmapId,
        actor_sub AS actorSub, actor_email AS actorEmail, action,
        target_name AS targetName, detail_json AS detailJson, created_at AS createdAt
      FROM workspace_activity
      WHERE mindmap_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).bind(mapId, limit).all<{
      id: string;
      workspaceId: string | null;
      mindmapId: string | null;
      actorSub: string;
      actorEmail: string | null;
      action: string;
      targetName: string | null;
      detailJson: string | null;
      createdAt: string;
    }>();
    return json(results.map(parseActivityRow));
  } catch {
    return json([]);
  }
}
