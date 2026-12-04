CREATE TABLE IF NOT EXISTS mindmap_topic_index (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mindmap_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  sheet_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(mindmap_id, sheet_id, topic_id)
);
CREATE INDEX IF NOT EXISTS idx_topic_index_map ON mindmap_topic_index (mindmap_id);

CREATE VIRTUAL TABLE IF NOT EXISTS mindmap_topic_fts USING fts5(
  mindmap_id UNINDEXED,
  sheet_id UNINDEXED,
  topic_id UNINDEXED,
  title,
  body,
  tokenize='unicode61'
);

CREATE TABLE IF NOT EXISTS mindmap_cross_links (
  source_map_id TEXT NOT NULL REFERENCES mindmaps(id) ON DELETE CASCADE,
  source_sheet_id TEXT NOT NULL,
  source_topic_id TEXT NOT NULL,
  source_title TEXT NOT NULL DEFAULT '',
  target_map_id TEXT NOT NULL,
  target_topic_id TEXT NOT NULL,
  label TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (source_map_id, source_sheet_id, source_topic_id, target_map_id, target_topic_id)
);
CREATE INDEX IF NOT EXISTS idx_cross_links_target ON mindmap_cross_links (target_map_id, target_topic_id);
