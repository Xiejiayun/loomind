ALTER TABLE mindmap_presence ADD COLUMN viewport_json TEXT;
ALTER TABLE mindmap_presence ADD COLUMN presenting INTEGER NOT NULL DEFAULT 0;

ALTER TABLE mindmap_review_threads ADD COLUMN mentions_json TEXT;
ALTER TABLE mindmap_review_replies ADD COLUMN mentions_json TEXT;

CREATE TABLE IF NOT EXISTS mindmap_review_reads (
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  user_sub TEXT NOT NULL,
  last_read_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (mindmap_id, user_sub)
);
