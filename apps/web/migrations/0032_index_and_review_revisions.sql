ALTER TABLE mindmaps ADD COLUMN text_index_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mindmaps ADD COLUMN text_index_attempted_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mindmaps ADD COLUMN review_revision INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_mindmaps_pending_index
  ON mindmaps (text_index_attempted_at, updated_at, id)
  WHERE deleted_at IS NULL AND (text_index_revision <> revision OR text_index_hash IS NULL);

CREATE TRIGGER review_threads_insert AFTER INSERT ON mindmap_review_threads BEGIN
  UPDATE mindmaps SET review_revision = review_revision + 1
  WHERE id = NEW.mindmap_id;
END;

CREATE TRIGGER review_threads_update AFTER UPDATE ON mindmap_review_threads BEGIN
  UPDATE mindmaps SET review_revision = review_revision + 1
  WHERE id = NEW.mindmap_id;
END;

CREATE TRIGGER review_threads_delete AFTER DELETE ON mindmap_review_threads BEGIN
  UPDATE mindmaps SET review_revision = review_revision + 1
  WHERE id = OLD.mindmap_id;
END;

CREATE TRIGGER review_replies_insert AFTER INSERT ON mindmap_review_replies BEGIN
  UPDATE mindmaps SET review_revision = review_revision + 1
  WHERE id = (SELECT mindmap_id FROM mindmap_review_threads WHERE id = NEW.thread_id);
END;

CREATE TRIGGER review_replies_update AFTER UPDATE ON mindmap_review_replies BEGIN
  UPDATE mindmaps SET review_revision = review_revision + 1
  WHERE id = (SELECT mindmap_id FROM mindmap_review_threads WHERE id = NEW.thread_id);
END;

CREATE TRIGGER review_replies_delete AFTER DELETE ON mindmap_review_replies BEGIN
  UPDATE mindmaps SET review_revision = review_revision + 1
  WHERE id = (SELECT mindmap_id FROM mindmap_review_threads WHERE id = OLD.thread_id);
END;
