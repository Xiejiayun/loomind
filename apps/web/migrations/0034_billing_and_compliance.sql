-- Additive billing & webhook idempotency schema (safe for zero-downtime live rollout).
ALTER TABLE account_entitlements ADD COLUMN stripe_customer_id TEXT;
ALTER TABLE account_entitlements ADD COLUMN stripe_subscription_id TEXT;
ALTER TABLE account_entitlements ADD COLUMN current_period_end TEXT;

CREATE INDEX IF NOT EXISTS idx_account_entitlements_stripe_customer
  ON account_entitlements (stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_account_entitlements_stripe_sub
  ON account_entitlements (stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS billing_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_webhook_events_expires
  ON billing_webhook_events (expires_ms);
