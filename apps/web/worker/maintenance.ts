import { mapTitle } from "../src/drafts/shared.js";
import {
  pruneOrphanContentBlobs,
  stageR2Object,
  toUint8Array,
} from "./content-storage.js";
import { packDocument, unpackDocument, writeDocumentStorage } from "./document-storage.js";
import { syncKnowledgeIndex } from "./knowledge.js";
import { database } from "./permissions.js";
import { invalidatePublicLinkKv } from "./public-links.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const TRASH_RETENTION_DAYS = 30;
const INVITE_RETENTION_MS = 30 * DAY_MS;
const PRESENCE_STALE_MS = 60 * 60 * 1000;
const encoder = new TextEncoder();

export interface MaintenanceReport {
  purgedTrashMaps: number;
  prunedShareInvites: number;
  prunedDirectInvites: number;
  prunedApiTokens: number;
  prunedQuotaRows: number;
  prunedIdempotencyKeys: number;
  prunedStalePresence: number;
  prunedSearchCache: number;
  prunedWorkspaceActivity: number;
  deletedOrphanD1Blobs: number;
  deletedOrphanR2Blobs: number;
  failedR2Deletes: number;
  offloadedD1BlobsToR2: number;
  migratedLegacyMaps: number;
  reconciledKnowledgeMaps: number;
  failedKnowledgeMaps: number;
  pendingKnowledgeMaps: number;
  oldestPendingUpdate: string | null;
  backupKey: string | null;
}

/**
 * Bounded periodic maintenance job (wired to Cloudflare Cron Triggers).
 * Safe to run repeatedly and idempotently; every phase processes bounded batches so it stays
 * well within Cloudflare Workers CPU and D1 per-invocation limits.
 */
export async function runMaintenance(
  env: Env,
  options: { nowMs?: number; skipBackup?: boolean } = {},
): Promise<MaintenanceReport> {
  const db = database(env);
  const nowMs = options.nowMs ?? Date.now();
  const trashCutoffIso = new Date(nowMs - TRASH_RETENTION_DAYS * DAY_MS).toISOString();
  const inviteCutoffMs = nowMs - INVITE_RETENTION_MS;
  const revokedIsoCutoff = new Date(nowMs - INVITE_RETENTION_MS).toISOString();
  const quotaDayCutoff = new Date(nowMs - 90 * DAY_MS).toISOString().slice(0, 10);
  const presenceCutoffMs = nowMs - PRESENCE_STALE_MS;

  const report: MaintenanceReport = {
    purgedTrashMaps: 0,
    prunedShareInvites: 0,
    prunedDirectInvites: 0,
    prunedApiTokens: 0,
    prunedQuotaRows: 0,
    prunedIdempotencyKeys: 0,
    prunedStalePresence: 0,
    prunedSearchCache: 0,
    prunedWorkspaceActivity: 0,
    deletedOrphanD1Blobs: 0,
    deletedOrphanR2Blobs: 0,
    failedR2Deletes: 0,
    offloadedD1BlobsToR2: 0,
    migratedLegacyMaps: 0,
    reconciledKnowledgeMaps: 0,
    failedKnowledgeMaps: 0,
    pendingKnowledgeMaps: 0,
    oldestPendingUpdate: null,
    backupKey: null,
  };

  // 1. Purge expired soft-deleted Trash mindmaps (> 30 days) in bounded batches.
  const expiredTrash = await db.prepare(`
    SELECT id, deleted_at, revision FROM mindmaps
    WHERE deleted_at IS NOT NULL AND deleted_at < ?
    ORDER BY deleted_at ASC
    LIMIT 50
  `).bind(trashCutoffIso).all<{ id: string; deleted_at: string; revision: number }>();

  const expired = "id = ?1 AND deleted_at = ?2 AND revision = ?3 AND deleted_at < ?4";
  for (const row of expiredTrash.results) {
    const params = [row.id, row.deleted_at, row.revision, trashCutoffIso];
    const guarded = (sql: string) => db.prepare(`${sql} AND EXISTS (SELECT 1 FROM mindmaps WHERE ${expired})`).bind(...params);
    const runTrashPurge = (includeActivity: boolean) => db.batch([
      guarded("DELETE FROM mindmap_ai_messages WHERE mindmap_id = ?1"),
      guarded("DELETE FROM mindmap_crdt_updates WHERE mindmap_id = ?1"),
      guarded("DELETE FROM mindmap_presence WHERE mindmap_id = ?1"),
      guarded("DELETE FROM mindmap_revisions WHERE mindmap_id = ?1"),
      guarded("DELETE FROM share_invites WHERE type = 'mindmap' AND resource_id = ?1"),
      guarded("DELETE FROM direct_invites WHERE type = 'mindmap' AND resource_id = ?1"),
      guarded("DELETE FROM mindmap_topic_index WHERE mindmap_id = ?1"),
      guarded("DELETE FROM mindmap_topic_embeddings WHERE mindmap_id = ?1"),
      guarded("DELETE FROM mindmap_cross_links WHERE (source_map_id = ?1 OR target_map_id = ?1)"),
      ...(includeActivity ? [guarded("DELETE FROM workspace_activity WHERE mindmap_id = ?1")] : []),
      guarded("DELETE FROM content_blob_refs WHERE resource_id = ?1 AND ref_kind IN ('mindmap', 'revision', 'checkpoint')"),
      db.prepare(`DELETE FROM mindmaps WHERE ${expired} RETURNING id`).bind(...params),
    ]);
    let res: D1Result[];
    try {
      res = await runTrashPurge(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/no such table:\s*workspace_activity/i.test(msg)) throw err;
      res = await runTrashPurge(false);
    }
    if (res[res.length - 1].results.length) {
      report.purgedTrashMaps += 1;
      await invalidatePublicLinkKv(env, row.id);
    }
  }

  // 2. GC expired invites, revoked tokens, >90d historical quota rows, >1d per-minute rate-limit rows,
  //    expired idempotency keys, and stale presence. Separate OR branches so SQLite uses dedicated indexes.
  const rateLimitCutoff = new Date(nowMs - DAY_MS).toISOString().slice(0, 16);
  const gcResults = await db.batch([
    db.prepare("DELETE FROM share_invites WHERE expires_at < ?").bind(inviteCutoffMs),
    db.prepare("DELETE FROM share_invites WHERE revoked_at IS NOT NULL AND revoked_at < ?").bind(inviteCutoffMs),
    db.prepare("DELETE FROM direct_invites WHERE expires_at < ?").bind(inviteCutoffMs),
    db.prepare("DELETE FROM direct_invites WHERE status != 'pending' AND responded_at IS NOT NULL AND responded_at < ?").bind(inviteCutoffMs),
    db.prepare("DELETE FROM api_tokens WHERE revoked_at IS NOT NULL AND revoked_at < ?").bind(revokedIsoCutoff),
    db.prepare("DELETE FROM ai_usage_daily WHERE day_utc < ?").bind(quotaDayCutoff),
    db.prepare("DELETE FROM ai_usage_daily WHERE bucket_key LIKE 'pub_pw:%' AND day_utc < ?").bind(rateLimitCutoff),
    db.prepare("DELETE FROM ai_usage_daily WHERE bucket_key LIKE 'pitch_outline:%' AND day_utc < ?").bind(rateLimitCutoff),
    db.prepare("DELETE FROM ai_usage_daily WHERE bucket_key LIKE 'asset_proxy:%' AND day_utc < ?").bind(rateLimitCutoff),
    db.prepare("DELETE FROM idempotency_keys WHERE expires_at_ms <= ?").bind(nowMs),
    db.prepare("DELETE FROM mindmap_presence WHERE updated_at < ?").bind(presenceCutoffMs),
  ]);
  report.prunedShareInvites = Number(gcResults[0].meta.changes ?? 0) + Number(gcResults[1].meta.changes ?? 0);
  report.prunedDirectInvites = Number(gcResults[2].meta.changes ?? 0) + Number(gcResults[3].meta.changes ?? 0);
  report.prunedApiTokens = Number(gcResults[4].meta.changes ?? 0);
  report.prunedQuotaRows =
    Number(gcResults[5].meta.changes ?? 0) +
    Number(gcResults[6].meta.changes ?? 0) +
    Number(gcResults[7].meta.changes ?? 0) +
    Number(gcResults[8].meta.changes ?? 0);
  report.prunedIdempotencyKeys = Number(gcResults[9].meta.changes ?? 0);
  report.prunedStalePresence = Number(gcResults[10].meta.changes ?? 0);

  // Best-effort GC of expired D1 web search cache rows (0029) and >90d workspace_activity rows (0030).
  try {
    const searchCacheGc = await db.prepare("DELETE FROM ai_search_cache WHERE expires_at_ms <= ?").bind(nowMs).run();
    report.prunedSearchCache = Number(searchCacheGc.meta.changes ?? 0);
  } catch {
    // Tolerate fixtures running pre-0029 schema.
  }
  try {
    const activityCutoffIso = new Date(nowMs - 90 * DAY_MS).toISOString();
    const activityGc = await db.prepare("DELETE FROM workspace_activity WHERE created_at < ?").bind(activityCutoffIso).run();
    report.prunedWorkspaceActivity = Number(activityGc.meta.changes ?? 0);
  } catch {
    // Tolerate fixtures running pre-0030 schema.
  }
  try {
    await db.prepare("DELETE FROM billing_webhook_events WHERE expires_ms <= ?").bind(nowMs).run();
  } catch {
    // Tolerate fixtures running pre-0034 schema.
  }

  const orphans = await pruneOrphanContentBlobs(env, db, { minAgeMs: 5 * 60 * 1000, limit: 200 });
  report.deletedOrphanD1Blobs = orphans.deletedD1;
  report.deletedOrphanR2Blobs = orphans.deletedR2;
  report.failedR2Deletes = orphans.failedR2;

  // 4. When R2 (CONTENT_BUCKET) is bound, automatically offload existing D1-stored compressed blobs into R2
  //    to continuously reclaim D1 storage capacity with zero downtime.
  if (env.CONTENT_BUCKET) {
    const d1Blobs = await db.prepare(`
      SELECT sha256, encoding, raw_bytes AS rawBytes, created_at_ms AS createdAt, payload
      FROM content_blobs
      WHERE storage_backend = 'd1' AND payload IS NOT NULL
      ORDER BY created_at_ms ASC
      LIMIT 50
    `).all<{ sha256: string; encoding: "raw" | "gzip"; rawBytes: number; createdAt: number; payload: unknown }>();

    for (const row of d1Blobs.results) {
      const bytes = toUint8Array(row.payload);
      if (!bytes) continue;
      const key = await stageR2Object(db, env.CONTENT_BUCKET, row.sha256, bytes, row.encoding, row.rawBytes);
      const updated = await db.prepare(`
        UPDATE content_blobs SET storage_backend = 'r2', r2_key = ?, payload = NULL
        WHERE sha256 = ? AND storage_backend = 'd1' AND created_at_ms = ? AND encoding = ?
          AND byte_size = ? AND raw_bytes = ? AND payload IS NOT NULL
        RETURNING sha256
      `).bind(key, row.sha256, row.createdAt, row.encoding, bytes.byteLength, row.rawBytes).first();
      if (updated) report.offloadedD1BlobsToR2 += 1;
    }
  }

  // 5. Gradually migrate legacy inline/chunked mindmaps rows into 69-byte "blob:<sha256>" pointers
  //    so pre-migration maps also stop incurring WITHOUT ROWID overflow page scans.
  const legacyMaps = await db.prepare(`
    SELECT id, revision, document
    FROM mindmaps
    WHERE deleted_at IS NULL AND substr(document, 1, 5) != 'blob:'
    ORDER BY updated_at DESC
    LIMIT 20
  `).all<{ id: string; revision: number; document: string }>();

  for (const row of legacyMaps.results) {
    try {
      const doc = await unpackDocument(env, db, row.id, row.document);
      const packed = await packDocument(env, JSON.stringify(doc), mapTitle(doc), doc);
      if (!packed.blob) continue;
      const token = crypto.randomUUID();
      // CAS-guard `content_blobs` and `content_blob_refs` updates via `save_token` so a concurrent user save
      // can never have its newer `('mindmap', 'head')` or `asset:%` refs overwritten by a stale legacy migration.
      const [migrated] = await db.batch([
        db.prepare(`
          UPDATE mindmaps
          SET document = ?, content_bytes = COALESCE(content_bytes, ?), save_token = ?
          WHERE id = ? AND revision = ? AND substr(document, 1, 5) != 'blob:'
        `).bind(packed.stored, packed.bytes, token, row.id, row.revision),
        ...writeDocumentStorage(db, row.id, token, row.revision, packed),
      ]);
      if (Number(migrated.meta.changes ?? 0) > 0) {
        report.migratedLegacyMaps += 1;
      }
    } catch {
      // Skip corrupt legacy rows without halting maintenance.
    }
  }

  const unindexed = await db.prepare(`
    SELECT id, revision, save_token AS saveToken, document
    FROM mindmaps
    WHERE deleted_at IS NULL AND (text_index_revision <> revision OR text_index_hash IS NULL)
    ORDER BY text_index_attempted_at, updated_at, id
    LIMIT 20
  `).all<{ id: string; revision: number; saveToken: string | null; document: string }>();

  for (const row of unindexed.results) {
    try {
      const doc = await unpackDocument(env, db, row.id, row.document);
      const result = await syncKnowledgeIndex(db, row.id, doc, {
        revision: row.revision, saveToken: row.saveToken, force: true,
      });
      if (!result.skipped) report.reconciledKnowledgeMaps += 1;
    } catch {
      await db.prepare(`
        UPDATE mindmaps SET text_index_attempted_at = ?
        WHERE id = ? AND revision = ? AND save_token IS ? AND deleted_at IS NULL
          AND (text_index_revision <> revision OR text_index_hash IS NULL)
      `).bind(nowMs, row.id, row.revision, row.saveToken).run();
      report.failedKnowledgeMaps += 1;
    }
  }

  const backlog = await db.prepare(`
    SELECT COUNT(*) AS pending, MIN(updated_at) AS oldest FROM mindmaps
    WHERE deleted_at IS NULL AND (text_index_revision <> revision OR text_index_hash IS NULL)
  `).first<{ pending: number; oldest: string | null }>();
  if (backlog) {
    report.pendingKnowledgeMaps = backlog.pending;
    report.oldestPendingUpdate = backlog.oldest;
  }

  // 7. Write a daily compressed logical metadata backup to R2 using paginated streaming gzip
  //    (eliminates loading 65k rows into Worker RAM and avoids silent LIMIT truncation).
  if (env.CONTENT_BUCKET && !options.skipBackup) {
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const key = `backups/daily/${day}/metadata.ndjson.gz`;
    const PAGE_SIZE = 500;
    const MAX_PAGES_PER_TABLE = 100; // 50,000 rows/table safety cap to stay inside Cron CPU/subrequest budgets
    const capturedAt = new Date(nowMs).toISOString();

    type TablePageSpec = {
      name: string;
      firstPageSql: string;
      nextPageSql: string;
      cursorOf: (row: Record<string, unknown>) => unknown[];
    };

    const tables: TablePageSpec[] = [
      {
        name: "workspaces",
        firstPageSql: `SELECT id, owner, name, created_at FROM workspaces ORDER BY id ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT id, owner, name, created_at FROM workspaces WHERE id > ? ORDER BY id ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.id],
      },
      {
        name: "workspace_members",
        firstPageSql: `SELECT workspace_id, subject, role, email FROM workspace_members ORDER BY workspace_id ASC, subject ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT workspace_id, subject, role, email FROM workspace_members WHERE (workspace_id, subject) > (?, ?) ORDER BY workspace_id ASC, subject ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.workspace_id, r.subject],
      },
      {
        name: "mindmaps",
        firstPageSql: `SELECT id, owner, title, revision, document, updated_at, workspace_id, deleted_at, public_pinned_revision, content_bytes FROM mindmaps ORDER BY id ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT id, owner, title, revision, document, updated_at, workspace_id, deleted_at, public_pinned_revision, content_bytes FROM mindmaps WHERE id > ? ORDER BY id ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.id],
      },
      {
        name: "mindmap_members",
        firstPageSql: `SELECT mindmap_id, subject, role, email FROM mindmap_members ORDER BY mindmap_id ASC, subject ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT mindmap_id, subject, role, email FROM mindmap_members WHERE (mindmap_id, subject) > (?, ?) ORDER BY mindmap_id ASC, subject ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.mindmap_id, r.subject],
      },
      {
        name: "mindmap_revisions",
        firstPageSql: `SELECT mindmap_id, revision, title, document, saved_by, created_at, milestone_name, is_milestone FROM mindmap_revisions ORDER BY mindmap_id ASC, revision ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT mindmap_id, revision, title, document, saved_by, created_at, milestone_name, is_milestone FROM mindmap_revisions WHERE (mindmap_id, revision) > (?, ?) ORDER BY mindmap_id ASC, revision ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.mindmap_id, r.revision],
      },
      {
        name: "workspace_templates",
        firstPageSql: `SELECT id, workspace_id, title, document, created_at FROM workspace_templates ORDER BY id ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT id, workspace_id, title, document, created_at FROM workspace_templates WHERE id > ? ORDER BY id ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.id],
      },
      {
        name: "account_entitlements",
        firstPageSql: `SELECT user_sub, plan_tier, status, ai_daily_limit, mcp_enabled, updated_at FROM account_entitlements ORDER BY user_sub ASC LIMIT ${PAGE_SIZE}`,
        nextPageSql: `SELECT user_sub, plan_tier, status, ai_daily_limit, mcp_enabled, updated_at FROM account_entitlements WHERE user_sub > ? ORDER BY user_sub ASC LIMIT ${PAGE_SIZE}`,
        cursorOf: (r) => [r.user_sub],
      },
    ];

    const gzipStream = new CompressionStream("gzip");
    const writer = gzipStream.writable.getWriter();
    const readCompressed = new Response(gzipStream.readable).arrayBuffer();
    let totalRows = 0;
    let truncatedTables = 0;

    const writeLine = async (line: string) => {
      await writer.write(encoder.encode(`${line}\n`));
    };

    try {
      await writeLine(JSON.stringify({ meta: "loomind-logical-backup-v1", capturedAt }));
      for (const table of tables) {
        let cursor: unknown[] | null = null;
        for (let page = 0; page < MAX_PAGES_PER_TABLE; page += 1) {
          const stmt = cursor
            ? db.prepare(table.nextPageSql).bind(...cursor)
            : db.prepare(table.firstPageSql);
          const { results } = await stmt.all<Record<string, unknown>>();
          if (results.length === 0) break;
          let chunk = "";
          for (const record of results) {
            chunk += `${JSON.stringify({ table: table.name, row: record })}\n`;
          }
          await writer.write(encoder.encode(chunk));
          totalRows += results.length;
          if (results.length < PAGE_SIZE) break;
          cursor = table.cursorOf(results[results.length - 1]);
          if (page === MAX_PAGES_PER_TABLE - 1) {
            truncatedTables += 1;
          }
        }
      }
      await writeLine(JSON.stringify({ meta: "loomind-logical-backup-end", totalRows, truncatedTables }));
      await writer.close();
    } catch (err) {
      await writer.abort(err).catch(() => {});
      throw err;
    }

    const compressed = new Uint8Array(await readCompressed);
    await env.CONTENT_BUCKET.put(key, compressed, {
      httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
      customMetadata: { capturedAt, totalRows: String(totalRows), truncatedTables: String(truncatedTables) },
    });
    report.backupKey = key;
  }

  return report;
}
