ALTER TABLE mindmaps ADD COLUMN public_expires_at TEXT;
ALTER TABLE mindmaps ADD COLUMN public_password_hash TEXT;
ALTER TABLE mindmaps ADD COLUMN public_hide_notes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mindmaps ADD COLUMN public_pinned_revision INTEGER;
