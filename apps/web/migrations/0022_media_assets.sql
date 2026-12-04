CREATE TABLE IF NOT EXISTS mindmap_media_blobs (
  sha256 TEXT NOT NULL,
  owner_sub TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  byte_size INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (owner_sub, sha256)
);

CREATE TABLE IF NOT EXISTS mindmap_media_chunks (
  owner_sub TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  data_b64 TEXT NOT NULL,
  PRIMARY KEY (owner_sub, sha256, chunk_index)
);

CREATE TABLE IF NOT EXISTS mindmap_media_refs (
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  owner_sub TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (mindmap_id, sha256)
);
CREATE INDEX IF NOT EXISTS idx_media_refs_blob ON mindmap_media_refs (owner_sub, sha256);
