CREATE TABLE IF NOT EXISTS account_entitlements (
  user_sub TEXT PRIMARY KEY,
  plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'pro', 'team')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'past_due', 'canceled')),
  ai_daily_limit INTEGER NOT NULL DEFAULT 100,
  storage_limit_bytes INTEGER NOT NULL DEFAULT 536870912,
  mcp_enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
