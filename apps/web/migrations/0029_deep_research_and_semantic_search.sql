-- Deep Research, Multi-Model Council, and Semantic Knowledge Search tables.
-- Strictly additive & idempotent for zero-downtime Cloudflare D1 rollout.

-- 1. Persistent D1 cache for web search & page extraction (layers behind Edge Cache
--    to protect Azure Bing Grounding / Tavily free credits across isolates and PoPs).
CREATE TABLE IF NOT EXISTS ai_search_cache (
  cache_key TEXT NOT NULL PRIMARY KEY,
  provider TEXT NOT NULL,
  query TEXT NOT NULL,
  results_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_search_cache_expires
  ON ai_search_cache (expires_at_ms ASC);

-- 2. Optional dense topic embeddings (Azure OpenAI / Foundry text-embedding-3-small)
--    for hybrid BM25 + semantic cross-map retrieval and related past-notes discovery.
CREATE TABLE IF NOT EXISTS mindmap_topic_embeddings (
  mindmap_id TEXT NOT NULL,
  sheet_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vector_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (mindmap_id, sheet_id, topic_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_mindmap_topic_embeddings_map
  ON mindmap_topic_embeddings (mindmap_id);
