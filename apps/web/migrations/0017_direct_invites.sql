CREATE TABLE direct_invites (
  id TEXT NOT NULL PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('workspace', 'mindmap')),
  resource_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  inviter_subject TEXT NOT NULL,
  inviter_email TEXT NOT NULL,
  invitee_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'revoked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at INTEGER NOT NULL,
  responded_at INTEGER
) WITHOUT ROWID;

CREATE INDEX direct_invites_inbox ON direct_invites (invitee_email, status, expires_at DESC);
CREATE INDEX direct_invites_resource ON direct_invites (type, resource_id, status, created_at DESC);
