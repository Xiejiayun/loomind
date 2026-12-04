DROP TABLE IF EXISTS mindmap_media_refs;
DROP TABLE IF EXISTS mindmap_media_chunks;
DROP TABLE IF EXISTS mindmap_media_blobs;
ALTER TABLE account_entitlements DROP COLUMN storage_limit_bytes;
DELETE FROM ai_usage_daily WHERE bucket_key LIKE 'voice:%';
