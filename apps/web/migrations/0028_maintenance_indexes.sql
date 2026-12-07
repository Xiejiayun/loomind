-- Phase 2 maintenance & cron GC partial indexes to eliminate full-table scans.
-- Strictly additive & idempotent.

CREATE INDEX IF NOT EXISTS idx_mindmaps_deleted_at
  ON mindmaps (deleted_at ASC)
  WHERE deleted_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mindmaps_unindexed_active
  ON mindmaps (updated_at DESC)
  WHERE deleted_at IS NULL AND text_index_hash IS NULL;

CREATE INDEX IF NOT EXISTS idx_mindmaps_legacy_doc_active
  ON mindmaps (updated_at DESC)
  WHERE deleted_at IS NULL AND substr(document, 1, 5) != 'blob:';

CREATE INDEX IF NOT EXISTS idx_mindmap_presence_updated_at
  ON mindmap_presence (updated_at ASC);

CREATE INDEX IF NOT EXISTS idx_share_invites_revoked_at
  ON share_invites (revoked_at ASC)
  WHERE revoked_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_direct_invites_responded
  ON direct_invites (responded_at ASC)
  WHERE status != 'pending';
