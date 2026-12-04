ALTER TABLE mindmaps ADD COLUMN deleted_at TEXT;
ALTER TABLE mindmaps ADD COLUMN deleted_by TEXT;
CREATE INDEX IF NOT EXISTS idx_mindmaps_deleted ON mindmaps (owner, deleted_at, updated_at DESC);

ALTER TABLE mindmap_revisions ADD COLUMN milestone_name TEXT;
ALTER TABLE mindmap_revisions ADD COLUMN is_milestone INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_mindmap_revisions_milestone ON mindmap_revisions (mindmap_id, is_milestone, revision DESC);
