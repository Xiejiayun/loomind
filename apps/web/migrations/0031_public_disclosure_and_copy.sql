ALTER TABLE mindmaps ADD COLUMN public_citation_disclosure TEXT;
ALTER TABLE mindmaps ADD COLUMN public_allow_copy INTEGER NOT NULL DEFAULT 0;
