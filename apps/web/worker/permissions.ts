import { HttpError } from "./http.js";

export type Access = "owner" | "editor" | "viewer";

export function database(env: Env): D1Database {
  if (!env.DB) throw new HttpError(503, "云存储尚未连接。");
  return env.DB;
}

export async function workspaceRole(db: D1Database, subject: string, id: string): Promise<Access | null> {
  const row = await db.prepare(`
    SELECT CASE WHEN w.owner = ? THEN 'owner' ELSE wm.role END AS role
    FROM workspaces w
    LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.subject = ?
    WHERE w.id = ?
  `).bind(subject, subject, id).first<{ role: Access | null }>();
  return row?.role ?? null;
}

export const mapPermissionSql = `
    SELECT m.owner, m.workspace_id AS workspaceId, m.viewers_can_comment AS viewersCanComment,
      CASE
        WHEN m.owner = ?1 THEN 'owner'
        WHEN w.owner = ?1 OR wm.role = 'editor' OR mm.role = 'editor' THEN 'editor'
        WHEN wm.role = 'viewer' OR mm.role = 'viewer' THEN 'viewer'
        ELSE NULL
      END AS access
    FROM mindmaps m
    LEFT JOIN workspaces w ON w.id = m.workspace_id
    LEFT JOIN workspace_members wm ON wm.workspace_id = m.workspace_id AND wm.subject = ?1
    LEFT JOIN mindmap_members mm ON mm.mindmap_id = m.id AND mm.subject = ?1
    WHERE m.id = ?2 AND m.deleted_at IS NULL`;

export async function mindmapPermission(db: D1Database, subject: string, id: string) {
  return db.prepare(mapPermissionSql).bind(subject, id)
    .first<{ owner: string; workspaceId: string | null; access: Access | null; viewersCanComment: number }>();
}

export async function canViewMindmap(db: D1Database, subject: string, id: string): Promise<boolean> {
  return (await db.prepare(`SELECT 1 FROM mindmaps m WHERE m.id = ? AND m.deleted_at IS NULL AND ${mapAccessSql()}`)
    .bind(id, subject, subject, subject, subject).first()) !== null;
}

export function mapAccessSql(write = false) {
  return `(m.deleted_at IS NULL AND (m.owner = ? OR EXISTS (
    SELECT 1 FROM workspaces w LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.subject = ?
    WHERE w.id = m.workspace_id AND (w.owner = ? OR ${write ? "wm.role = 'editor'" : "wm.role IS NOT NULL"})
  ) OR EXISTS (
    SELECT 1 FROM mindmap_members mm WHERE mm.mindmap_id = m.id AND mm.subject = ? ${write ? "AND mm.role = 'editor'" : ""}
  )))`;
}

export function visibleMindmapQuery(db: D1Database, subject: string, id: string, knownRevision = 0) {
  return db.prepare(`SELECT m.revision, CASE WHEN m.revision = ? THEN '' ELSE m.document END AS document
    FROM mindmaps m WHERE m.id = ? AND m.deleted_at IS NULL AND ${mapAccessSql()}`)
    .bind(knownRevision, id, subject, subject, subject, subject);
}

export function visibleMindmap(db: D1Database, subject: string, id: string, knownRevision = 0) {
  return visibleMindmapQuery(db, subject, id, knownRevision).first<{ revision: number; document: string }>();
}
