import type { DbClient } from "./db-session.js";
import { HttpError } from "./http.js";

export type Access = "owner" | "editor" | "viewer";

export function database(env: Env): DbClient {
  if (!env.DB) throw new HttpError(503, "云存储尚未连接。");
  return env.DB;
}

export async function workspaceRole(db: DbClient, subject: string, id: string): Promise<Access | null> {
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

const sharedMapFlagSql = `
    CASE
      WHEN m.workspace_id IS NOT NULL OR m.owner != ?1
        OR EXISTS (SELECT 1 FROM mindmap_members mm2 WHERE mm2.mindmap_id = m.id)
      THEN 1
      ELSE 0
    END AS shared`;

export const accessibleMindmapSummarySql = `
  WITH permission AS (${mapPermissionSql})
  SELECT m.id, m.title, m.revision, m.updated_at AS updatedAt, m.workspace_id AS workspaceId,
    permission.access, ${sharedMapFlagSql}
  FROM mindmaps m JOIN permission ON permission.access IS NOT NULL
  WHERE m.id = ?2
`;

export async function mindmapPermission(db: DbClient, subject: string, id: string) {
  return db.prepare(mapPermissionSql).bind(subject, id)
    .first<{ owner: string; workspaceId: string | null; access: Access | null; viewersCanComment: number }>();
}

export async function canViewMindmap(db: DbClient, subject: string, id: string): Promise<boolean> {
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

/**
 * SQL fragment returning active mindmap metadata visible to `?1`, using an index-driven UNION
 * across `idx_mindmaps_owner_active`, `idx_mindmaps_workspace_active`, and `mindmap_members_subject`
 * instead of an unindexable 3-way OR scan.
 */
export const accessibleMindmapIdsSql = `
  WITH candidate_ids AS (
    SELECT id FROM mindmaps WHERE owner = ?1 AND deleted_at IS NULL
    UNION
    SELECT m.id FROM mindmaps m
    JOIN workspaces w ON w.id = m.workspace_id
    WHERE w.owner = ?1 AND m.deleted_at IS NULL
    UNION
    SELECT m.id FROM workspace_members wm
    JOIN mindmaps m ON m.workspace_id = wm.workspace_id
    WHERE wm.subject = ?1 AND m.deleted_at IS NULL
    UNION
    SELECT mm.mindmap_id AS id FROM mindmap_members mm
    JOIN mindmaps m ON m.id = mm.mindmap_id
    WHERE mm.subject = ?1 AND m.deleted_at IS NULL
  )
`;

const accessibleMindmapsSql = (after: boolean) => `
  ${accessibleMindmapIdsSql}
  SELECT m.id, m.title, m.revision, m.updated_at AS updatedAt, m.workspace_id AS workspaceId,
    CASE
      WHEN m.owner = ?1 THEN 'owner'
      WHEN w.owner = ?1 OR wm.role = 'editor' OR mm.role = 'editor' THEN 'editor'
      ELSE 'viewer'
    END AS access,
    ${sharedMapFlagSql}
  FROM candidate_ids c
  JOIN mindmaps m ON m.id = c.id
  LEFT JOIN workspaces w ON w.id = m.workspace_id
  LEFT JOIN workspace_members wm ON wm.workspace_id = m.workspace_id AND wm.subject = ?1
  LEFT JOIN mindmap_members mm ON mm.mindmap_id = m.id AND mm.subject = ?1
  ${after ? "WHERE m.updated_at < ?3 OR (m.updated_at = ?3 AND m.id > ?4)" : ""}
  ORDER BY m.updated_at DESC, m.id
  LIMIT ?2
`;

export const accessibleMindmapsListSql = accessibleMindmapsSql(false);
export const nextAccessibleMindmapsListSql = accessibleMindmapsSql(true);

/**
 * Resolves the active live collaboration room bound to `m.revision`:
 * checks the O(1) `content_blob_refs` checkpoint binding first (eliminating `mindmap_live_parts`
 * joins for all compressed checkpoints) and falls back to legacy `mindmap_live_parts`.
 */
export const activeLiveRoomSql = `
  CASE
    WHEN m.live_room IS NOT NULL AND m.live_checkpoint_sha IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM content_blob_refs ref
        WHERE ref.resource_id = m.id AND ref.ref_kind = 'checkpoint'
          AND ref.ref_key = CAST(m.revision AS TEXT) AND ref.sha256 = m.live_checkpoint_sha
      )
      THEN m.live_room
    ELSE (
      SELECT part.room FROM mindmap_live_parts part
      WHERE part.mindmap_id = m.id AND part.part = 0
        AND part.token = m.checkpoint_token AND part.revision = m.revision
    )
  END
`;

export function visibleMindmapQuery(db: DbClient, subject: string, id: string, knownRevision = 0) {
  return db.prepare(`SELECT m.revision, CASE WHEN m.revision = ? THEN '' ELSE m.document END AS document
    FROM mindmaps m WHERE m.id = ? AND m.deleted_at IS NULL AND ${mapAccessSql()}`)
    .bind(knownRevision, id, subject, subject, subject, subject);
}

export function visibleLiveMindmapQuery(db: DbClient, subject: string, id: string) {
  return db.prepare(`
    SELECT m.revision, m.document,
      CASE
        WHEN m.live_room IS NOT NULL AND m.live_checkpoint_sha IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM content_blob_refs ref
            WHERE ref.resource_id = m.id AND ref.ref_kind = 'checkpoint'
              AND ref.ref_key = CAST(m.revision AS TEXT) AND ref.sha256 = m.live_checkpoint_sha
          )
          THEN m.live_room
        ELSE NULL
      END AS liveRoom,
      m.live_cursor AS liveCursor,
      CASE
        WHEN m.live_room IS NOT NULL AND m.live_checkpoint_sha IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM content_blob_refs ref
            WHERE ref.resource_id = m.id AND ref.ref_kind = 'checkpoint'
              AND ref.ref_key = CAST(m.revision AS TEXT) AND ref.sha256 = m.live_checkpoint_sha
          )
          THEN m.live_checkpoint_sha
        ELSE NULL
      END AS liveCheckpointSha
    FROM mindmaps m
    WHERE m.id = ? AND m.deleted_at IS NULL AND ${mapAccessSql()}
  `).bind(id, subject, subject, subject, subject);
}

export function visibleMindmap(db: DbClient, subject: string, id: string, knownRevision = 0) {
  return visibleMindmapQuery(db, subject, id, knownRevision).first<{ revision: number; document: string }>();
}

