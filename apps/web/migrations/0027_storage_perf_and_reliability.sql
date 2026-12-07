-- Phase 0 + Phase 1 database storage, indexing, FTS5, and reliability overhaul.
-- Strictly additive & backward-compatible with all existing production D1 rows.

-- 1. Unified content-addressed compressed blob storage (standard RowID table, payload last).
--    When R2 (env.CONTENT_BUCKET) is bound, payload is NULL and bytes live in R2 at r2_key.
--    Without R2, gzip-compressed bytes live in this RowID table, shrinking mindmaps/revisions/templates
--    rows from up to 1 MiB down to a 69-byte "blob:<sha256>" pointer (eliminating WITHOUT ROWID overflow pages).
CREATE TABLE IF NOT EXISTS content_blobs (
  sha256 TEXT NOT NULL PRIMARY KEY CHECK (length(sha256) = 64),
  encoding TEXT NOT NULL DEFAULT 'gzip' CHECK (encoding IN ('raw', 'gzip')),
  storage_backend TEXT NOT NULL DEFAULT 'd1' CHECK (storage_backend IN ('d1', 'r2')),
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  raw_bytes INTEGER NOT NULL CHECK (raw_bytes >= 0),
  r2_key TEXT,
  created_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  payload BLOB
);

CREATE INDEX IF NOT EXISTS idx_content_blobs_backend_created
  ON content_blobs (storage_backend, created_at_ms ASC);

CREATE TABLE IF NOT EXISTS content_blob_refs (
  resource_id TEXT NOT NULL,
  ref_kind TEXT NOT NULL CHECK (ref_kind IN ('mindmap', 'revision', 'template', 'checkpoint')),
  ref_key TEXT NOT NULL,
  sha256 TEXT NOT NULL REFERENCES content_blobs(sha256) ON DELETE CASCADE,
  PRIMARY KEY (resource_id, ref_kind, ref_key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_content_blob_refs_sha
  ON content_blob_refs (sha256);

-- 2. Metadata columns on mindmaps, CRDT updates, and topic index to eliminate hot-path joins/scans.
ALTER TABLE mindmaps ADD COLUMN content_bytes INTEGER;
ALTER TABLE mindmaps ADD COLUMN text_index_hash TEXT;
ALTER TABLE mindmaps ADD COLUMN live_room TEXT;
ALTER TABLE mindmaps ADD COLUMN live_cursor INTEGER;
ALTER TABLE mindmaps ADD COLUMN live_checkpoint_sha TEXT;

ALTER TABLE mindmap_crdt_updates ADD COLUMN byte_size INTEGER;

ALTER TABLE mindmap_topic_index ADD COLUMN content_hash TEXT;

-- Backfill live_room / live_cursor for any existing pre-migration live checkpoints.
UPDATE mindmaps
SET
  live_room = (
    SELECT part.room FROM mindmap_live_parts part
    WHERE part.mindmap_id = mindmaps.id AND part.part = 0
      AND part.token = mindmaps.checkpoint_token AND part.revision = mindmaps.revision
  ),
  live_cursor = (
    SELECT part.cursor FROM mindmap_live_parts part
    WHERE part.mindmap_id = mindmaps.id AND part.part = 0
      AND part.token = mindmaps.checkpoint_token AND part.revision = mindmaps.revision
  )
WHERE checkpoint_token IS NOT NULL AND live_room IS NULL;

-- 3. Replace standalone UNINDEXED FTS5 with External Content Trigram FTS5.
--    Eliminates O(N_global) full-database scans on every save/delete and enables fast CJK + English substring search.
DROP INDEX IF EXISTS idx_topic_index_map;
DROP TABLE IF EXISTS mindmap_topic_fts;

CREATE VIRTUAL TABLE mindmap_topic_fts USING fts5(
  title,
  body,
  content='mindmap_topic_index',
  content_rowid='id',
  tokenize='trigram'
);

INSERT INTO mindmap_topic_fts(mindmap_topic_fts) VALUES('rebuild');

CREATE TRIGGER mindmap_topic_index_ai AFTER INSERT ON mindmap_topic_index BEGIN
  INSERT INTO mindmap_topic_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;

CREATE TRIGGER mindmap_topic_index_ad AFTER DELETE ON mindmap_topic_index BEGIN
  INSERT INTO mindmap_topic_fts(mindmap_topic_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;

CREATE TRIGGER mindmap_topic_index_au AFTER UPDATE OF title, body ON mindmap_topic_index BEGIN
  INSERT INTO mindmap_topic_fts(mindmap_topic_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO mindmap_topic_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;

-- 4. Covering & partial indexes for hot list/review/member/GC paths.
DROP INDEX IF EXISTS mindmaps_owner_updated;
DROP INDEX IF EXISTS idx_mindmaps_deleted;
DROP INDEX IF EXISTS mindmaps_workspace_updated;

CREATE INDEX IF NOT EXISTS idx_mindmaps_owner_active
  ON mindmaps (owner, updated_at DESC, id, title, revision, workspace_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_mindmaps_owner_trashed
  ON mindmaps (owner, deleted_at DESC, id, title, revision, updated_at, workspace_id)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mindmaps_workspace_active
  ON mindmaps (workspace_id, updated_at DESC, id, title, revision, owner)
  WHERE workspace_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_mindmaps_public_grant
  ON mindmaps (id, public_view_grant)
  WHERE public_view_grant IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_mindmap_revisions_meta
  ON mindmap_revisions (mindmap_id, revision DESC, title, saved_by, created_at, is_milestone, milestone_name);

CREATE INDEX IF NOT EXISTS idx_mindmap_review_threads_open
  ON mindmap_review_threads (mindmap_id, id DESC)
  WHERE resolved_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_mindmap_review_threads_resolved
  ON mindmap_review_threads (mindmap_id, id DESC)
  WHERE resolved_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mindmap_review_threads_unread
  ON mindmap_review_threads (mindmap_id, created_at DESC, author);

CREATE INDEX IF NOT EXISTS idx_mindmap_presence_actor
  ON mindmap_presence (actor, mindmap_id);

CREATE INDEX IF NOT EXISTS idx_workspace_members_email
  ON workspace_members (workspace_id, lower(email))
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mindmap_members_email
  ON mindmap_members (mindmap_id, lower(email))
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_share_invites_expires
  ON share_invites (expires_at);

CREATE INDEX IF NOT EXISTS idx_direct_invites_expires
  ON direct_invites (expires_at);

CREATE INDEX IF NOT EXISTS idx_ai_usage_daily_day
  ON ai_usage_daily (day_utc);

CREATE INDEX IF NOT EXISTS idx_api_tokens_revoked
  ON api_tokens (revoked_at)
  WHERE revoked_at IS NOT NULL;

-- 5. Relational @mentions index table (replaces unindexable mentions_json scans).
CREATE TABLE IF NOT EXISTS mindmap_review_mentions (
  mentioned_email TEXT NOT NULL CHECK (mentioned_email = lower(mentioned_email)),
  source_type TEXT NOT NULL CHECK (source_type IN ('thread', 'reply')),
  source_id INTEGER NOT NULL CHECK (source_id > 0),
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  thread_id INTEGER NOT NULL REFERENCES mindmap_review_threads(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (mentioned_email, source_type, source_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_mindmap_review_mentions_inbox
  ON mindmap_review_mentions (mentioned_email, created_at DESC);

-- 6. Request idempotency table for safe client retries on mutating endpoints.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  owner TEXT NOT NULL,
  route TEXT NOT NULL,
  key TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  PRIMARY KEY (owner, route, key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires
  ON idempotency_keys (expires_at_ms);
