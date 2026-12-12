-- Strictly additive & backward-compatible migration for team collaboration activity feed,
-- revision author emails, presence email attribution, and comment editing timestamps.

-- 1. Workspace & mindmap team activity audit log.
CREATE TABLE IF NOT EXISTS workspace_activity (
  id TEXT NOT NULL PRIMARY KEY,
  workspace_id TEXT,
  mindmap_id TEXT,
  actor_sub TEXT NOT NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_name TEXT,
  detail_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_workspace_activity_workspace_created
  ON workspace_activity (workspace_id, created_at DESC, id DESC)
  WHERE workspace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workspace_activity_mindmap_created
  ON workspace_activity (mindmap_id, created_at DESC, id DESC)
  WHERE mindmap_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workspace_activity_created
  ON workspace_activity (created_at DESC);

-- 2. Human-readable revision author email (nullable for backwards compatibility with legacy rows).
ALTER TABLE mindmap_revisions ADD COLUMN saved_by_email TEXT;

-- 3. Authenticated collaborator email on live presence rows.
ALTER TABLE mindmap_presence ADD COLUMN email TEXT;

-- 4. Comment edit timestamps for real-time comment edit lifecycle & live change detection.
ALTER TABLE mindmap_review_threads ADD COLUMN edited_at TEXT;
ALTER TABLE mindmap_review_replies ADD COLUMN edited_at TEXT;

-- 5. Fast lookup of user emails across known subjects for owner/author attribution fallback.
CREATE INDEX IF NOT EXISTS idx_workspace_members_subject_email
  ON workspace_members (subject, email)
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mindmap_members_subject_email
  ON mindmap_members (subject, email)
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mindmap_presence_actor_email
  ON mindmap_presence (actor, email)
  WHERE email IS NOT NULL;
