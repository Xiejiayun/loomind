CREATE TABLE content_r2_cleanup (
  r2_key TEXT NOT NULL PRIMARY KEY,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  phase TEXT NOT NULL CHECK (phase IN ('uploading', 'ready', 'deleting')),
  due_ms INTEGER NOT NULL,
  claim TEXT
) WITHOUT ROWID;

CREATE INDEX idx_content_r2_due ON content_r2_cleanup (due_ms, r2_key);
CREATE INDEX idx_content_r2_claim ON content_r2_cleanup (claim) WHERE claim IS NOT NULL;

CREATE TRIGGER content_r2_publish AFTER INSERT ON content_blobs
WHEN NEW.storage_backend = 'r2' BEGIN
  SELECT RAISE(ABORT, 'R2 upload is not ready')
  WHERE NOT EXISTS (SELECT 1 FROM content_r2_cleanup
    WHERE r2_key = NEW.r2_key AND sha256 = NEW.sha256 AND phase = 'ready');
  DELETE FROM content_r2_cleanup WHERE r2_key = NEW.r2_key;
END;

CREATE TRIGGER content_r2_offload AFTER UPDATE OF storage_backend, r2_key ON content_blobs
WHEN NEW.storage_backend = 'r2' AND (OLD.storage_backend <> 'r2' OR NEW.r2_key IS NOT OLD.r2_key) BEGIN
  SELECT RAISE(ABORT, 'R2 upload is not ready')
  WHERE NOT EXISTS (SELECT 1 FROM content_r2_cleanup
    WHERE r2_key = NEW.r2_key AND sha256 = NEW.sha256 AND phase = 'ready');
  DELETE FROM content_r2_cleanup WHERE r2_key = NEW.r2_key;
END;

CREATE TRIGGER content_r2_retire AFTER DELETE ON content_blobs
WHEN OLD.storage_backend = 'r2' OR OLD.r2_key IS NOT NULL BEGIN
  INSERT INTO content_r2_cleanup (r2_key, sha256, phase, due_ms)
  VALUES (COALESCE(OLD.r2_key, 'blobs/' || substr(OLD.sha256, 1, 2) || '/' || OLD.sha256), OLD.sha256, 'deleting', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

CREATE TRIGGER content_r2_replace AFTER UPDATE OF storage_backend, r2_key ON content_blobs
WHEN OLD.storage_backend = 'r2' AND (NEW.storage_backend <> 'r2' OR NEW.r2_key IS NOT OLD.r2_key) BEGIN
  INSERT INTO content_r2_cleanup (r2_key, sha256, phase, due_ms)
  VALUES (COALESCE(OLD.r2_key, 'blobs/' || substr(OLD.sha256, 1, 2) || '/' || OLD.sha256), OLD.sha256, 'deleting', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
