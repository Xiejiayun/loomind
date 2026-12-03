UPDATE direct_invites
SET status = 'revoked', responded_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE status = 'pending'
  AND id NOT IN (
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (
        PARTITION BY type, resource_id, invitee_email
        ORDER BY created_at DESC, id DESC
      ) AS rn
      FROM direct_invites
      WHERE status = 'pending'
    ) WHERE rn = 1
  );

CREATE UNIQUE INDEX IF NOT EXISTS direct_invites_pending_unique
  ON direct_invites (type, resource_id, invitee_email)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS direct_invites_inviter_pending
  ON direct_invites (inviter_subject, status, expires_at DESC);

DROP INDEX IF EXISTS mindmap_revisions_lookup;
