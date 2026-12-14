import { applyMigrations } from "./fixtures/migrations.js";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createRichText, getTemplate } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import worker from "../worker/auth.js";
import { gunzipBytes, pruneOrphanContentBlobs } from "../worker/content-storage.js";
import { DB_BOOKMARK_HEADER } from "../worker/db-session.js";
import { unpackDocumentSheets } from "../worker/document-storage.js";
import { syncKnowledgeIndex } from "../worker/knowledge.js";
import { runMaintenance } from "../worker/maintenance.js";
import { accessibleMindmapsListSql } from "../worker/permissions.js";
import { LIVE_HEADER, OWNER_HEADER } from "../src/drafts/shared.js";

const origin = "https://loomind-r2.test";
const client = "r2-test.apps.googleusercontent.com";
const tokenKey = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(tokenKey.publicKey), alg: "RS256", kid: "r2-fixture" };

let platform: PlatformProxy<Env>;
let env: Env;

async function req(path: string, method = "GET", cookie = "", body?: unknown, headers?: Record<string, string>, customEnv = env) {
  return worker.fetch(new Request(`${origin}/api/${path}`, {
    method,
    headers: {
      Origin: origin,
      Cookie: cookie,
      ...(body !== undefined && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), customEnv);
}

async function login(sub: string): Promise<string> {
  const ch = await req("auth/challenge", "POST");
  expect(ch.status).toBe(200);
  const { nonce } = await ch.json() as { nonce: string };
  const chCookie = ch.headers.getSetCookie()[0].split(";")[0];
  const now = Math.floor(Date.now() / 1000);
  const credential = await new SignJWT({
    nonce, sub, email: `${sub}@example.test`, email_verified: true,
    aud: client, iss: "https://accounts.google.com", iat: now, exp: now + 300,
  }).setProtectedHeader({ alg: "RS256", kid: "r2-fixture" }).sign(tokenKey.privateKey);
  const res = await req("auth/google", "POST", chCookie, { credential, turnstileToken: crypto.randomUUID() });
  expect(res.status).toBe(200);
  return res.headers.getSetCookie()[0].split(";")[0];
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler-r2.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  await applyMigrations(platform.env.DB);
  env = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: client,
    TURNSTILE_SITE_KEY: "test-site",
    TURNSTILE_SECRET: "test-secret",
    SESSION_SECRET: "test-only-r2-session-secret-32-bytes-minimum",
    AI_ALLOW_MOCK: "true",
    AI_PRO_DAILY_LIMIT: "10",
  };
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [publicKey] });
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: "loomind-r2.test", action: "google_login" });
    }
    const host = new URL(input instanceof Request ? input.url : url).hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") return realFetch(input, init);
    throw new Error(`Unexpected outbound fetch: ${url}`);
  });
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await platform?.dispose();
});

describe("R2 compressed content-addressed storage, KV public links & D1 Read Replication", () => {
  it("stores gzip-compressed documents and live checkpoints in R2 with 69-byte D1 pointers, deduplicates zero-copy, and sweeps R2 on delete", async () => {
    const owner = "r2-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].title = "R2 Compressed Architecture";
    doc.sheets[0].rootTopic.title = createRichText("R2 Compressed Architecture");
    doc.sheets[0].rootTopic.note = { format: "markdown", text: "Compressed payload block. ".repeat(60_000) };
    const rawBytes = new TextEncoder().encode(JSON.stringify(doc)).byteLength;
    expect(rawBytes).toBeGreaterThan(1_400_000);

    const adapter = new LoroSyncAdapter(doc);
    const room = crypto.randomUUID();
    const cp = { room, cursor: 0, snapshot: Buffer.from(adapter.exportSnapshot()).toString("base64") };

    const put = await req(
      `mindmaps/${mapId}`,
      "PUT",
      cookie,
      { ...doc, checkpoint: cp },
      { [OWNER_HEADER]: owner, "If-Match": '"0"', [LIVE_HEADER]: "1" },
    );
    expect(put.status).toBe(200);
    // D1 Read Replication session bookmark is emitted on write responses.
    const bookmark = put.headers.get(DB_BOOKMARK_HEADER);
    expect(typeof bookmark).toBe("string");

    // `mindmaps.document` holds only a 69-byte "blob:<sha256>" pointer; D1 content_blobs.payload is NULL.
    const mapRow = await env.DB.prepare(
      "SELECT document, content_bytes AS contentBytes, live_room AS liveRoom, live_checkpoint_sha AS liveSha FROM mindmaps WHERE id = ?",
    ).bind(mapId).first<{ document: string; contentBytes: number; liveRoom: string; liveSha: string }>();
    expect(mapRow?.document).toMatch(/^blob:[0-9a-f]{64}$/);
    expect(mapRow?.contentBytes).toBe(rawBytes);
    expect(mapRow?.liveRoom).toBe(room);
    expect(mapRow?.liveSha).toMatch(/^[0-9a-f]{64}$/);

    const docSha = mapRow!.document.slice(5);
    const blobMeta = await env.DB.prepare(
      "SELECT encoding, storage_backend AS backend, byte_size AS byteSize, raw_bytes AS rawBytes, r2_key AS r2Key, payload FROM content_blobs WHERE sha256 = ?",
    ).bind(docSha).first<{ encoding: string; backend: string; byteSize: number; rawBytes: number; r2Key: string; payload: unknown }>();
    expect(blobMeta?.backend).toBe("r2");
    expect(blobMeta?.encoding).toBe("gzip");
    expect(blobMeta?.payload).toBeNull();
    expect(blobMeta!.byteSize).toBeLessThan(rawBytes / 20); // > 20x compression on repetitive text!
    expect(await env.CONTENT_BUCKET!.head(blobMeta!.r2Key)).not.toBeNull();

    // Checkpoint is stored as compressed binary in R2; legacy mindmap_live_parts has 0 rows.
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_live_parts WHERE mindmap_id = ?").bind(mapId).first<number>("count")).toBe(0);

    // Round-trip live read with D1 bookmark header returns exact document & checkpoint.
    const read = await req(`mindmaps/${mapId}`, "GET", cookie, undefined, {
      [OWNER_HEADER]: owner,
      [LIVE_HEADER]: "1",
      ...(bookmark ? { [DB_BOOKMARK_HEADER]: bookmark } : {}),
    });
    expect(read.status).toBe(200);
    const payload = await read.json() as { revision: number; document: typeof doc; checkpoint: typeof cp };
    expect(payload.revision).toBe(1);
    expect(payload.document).toEqual(doc);
    expect(payload.checkpoint).toEqual(cp);

    // Saving a team template reuses the exact same R2 blob zero-copy (1 content_blobs row, 3 refs).
    const wsRes = await req("workspaces", "POST", cookie, { name: "R2 Team" });
    const { id: wsId } = await wsRes.json() as { id: string };
    expect((await req(`workspaces/${wsId}/mindmaps`, "POST", cookie, { mindmapId: mapId })).status).toBe(200);
    const tplRes = await req(`workspaces/${wsId}/templates`, "POST", cookie, { mindmapId: mapId });
    expect(tplRes.status).toBe(201);
    const { id: tplId } = await tplRes.json() as { id: string };

    // Deleting the original mindmap preserves the R2 blob while the template still references it.
    expect((await req(`mindmaps/${mapId}`, "DELETE", cookie, undefined, { [OWNER_HEADER]: owner })).status).toBe(200);
    expect(await env.CONTENT_BUCKET!.head(blobMeta!.r2Key)).not.toBeNull();

    // Deleting the template drops the final ref; hot request path defers R2 deletion to scheduled GC
    // (avoiding a concurrent upload/delete race on shared content-addressed R2 keys).
    expect((await req(`workspaces/${wsId}/templates/${tplId}`, "DELETE", cookie)).status).toBe(200);
    expect(await env.CONTENT_BUCKET!.head(blobMeta!.r2Key)).not.toBeNull();

    // Scheduled maintenance GC sweeps unreferenced R2 objects cleanly once eligible.
    await pruneOrphanContentBlobs(env, env.DB, { minAgeMs: 0, limit: 10, includeR2: true });
    expect(await env.CONTENT_BUCKET!.head(blobMeta!.r2Key)).toBeNull();
  });

  it("serves public links from KV + R2 with zero D1 queries and revokes instantaneously", async () => {
    const owner = "kv-pub-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText("Edge-Only Public Brief");
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(200);

    const pub = await req(`mindmaps/${mapId}/public-link`, "PUT", cookie, { password: "edge-password-2026" });
    expect(pub.status).toBe(200);
    const { token } = await pub.json() as { token: string };

    // Verify password stored using PBKDF2-SHA256 (100,000 iterations), not legacy SHA-256.
    const pwRow = await env.DB.prepare("SELECT public_password_hash AS hash FROM mindmaps WHERE id = ?")
      .bind(mapId).first<{ hash: string }>();
    expect(pwRow?.hash).toMatch(/^pbkdf2_sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);

    // Replace DB with a throwing stub to PROVE public-maps read executes 0 D1 queries when KV + R2 hit!
    const throwingDb = new Proxy({} as D1Database, {
      get() {
        throw new Error("D1 must not be queried on KV + R2 edge hit");
      },
    });
    const edgeOnlyEnv: Env = { ...env, DB: throwingDb };

    const denied = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${token}` }, edgeOnlyEnv);
    expect(denied.status).toBe(401);

    const ok = await req(`public-maps/${mapId}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "X-Loomind-Share-Password": "edge-password-2026",
    }, edgeOnlyEnv);
    expect(ok.status).toBe(200);
    const body = await ok.json() as { revision: number; document: typeof doc };
    expect(body.revision).toBe(1);
    expect(body.document.sheets[0].rootTopic.title).toEqual(doc.sheets[0].rootTopic.title);

    // Revoking public link deletes KV key immediately -> next read returns 404.
    expect((await req(`mindmaps/${mapId}/public-link`, "DELETE", cookie)).status).toBe(200);
    expect((await req(`public-maps/${mapId}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "X-Loomind-Share-Password": "edge-password-2026",
    })).status).toBe(404);
  });

  it.each([false, true])("does not purge a map restored after the scan (trashed again: %s)", async (trashAgain) => {
    const owner = "purge-race-" + Number(trashAgain);
    const cookie = await login(owner);
    const headers = { [OWNER_HEADER]: owner };
    const mapId = crypto.randomUUID();
    const route = `mindmaps/${mapId}`;
    const local = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText(owner);
    expect((await req(route, "PUT", cookie, doc, { ...headers, "If-Match": '"0"' }, local)).status).toBe(200);
    await env.DB.batch([
      env.DB.prepare("UPDATE mindmaps SET deleted_at = '2020-01-01' WHERE id = ?").bind(mapId),
      env.DB.prepare("INSERT INTO mindmap_topic_embeddings VALUES (?, 'sheet', 'topic', 'hash', 'test', 1, '[1]', '2020')").bind(mapId),
      env.DB.prepare("INSERT INTO mindmap_cross_links (source_map_id, source_sheet_id, source_topic_id, source_title, target_map_id, target_topic_id) VALUES (?, 'sheet', 'topic', 'title', ?, 'topic')").bind(mapId, mapId),
    ]);
    let restored = false;
    const db = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") return async (statements: D1PreparedStatement[]) => {
          if (!restored) {
            restored = true;
            expect((await req(route + "/restore", "POST", cookie, {}, headers, local)).status).toBe(200);
            if (trashAgain) expect((await req(route + "?trash=true", "DELETE", cookie, undefined, headers, local)).status).toBe(200);
          }
          return target.batch(statements);
        };
        return key === "prepare" ? target.prepare.bind(target) : Reflect.get(target, key);
      },
    });
    const report = await runMaintenance({ ...local, DB: db });
    expect(restored).toBe(true);
    expect(report.purgedTrashMaps).toBe(0);
    if (trashAgain) expect((await req(route + "/restore", "POST", cookie, {}, headers, local)).status).toBe(200);
    await pruneOrphanContentBlobs(local, env.DB, { minAgeMs: 0 });
    expect(await env.DB.prepare(`SELECT
      (SELECT count(*) FROM mindmap_revisions WHERE mindmap_id = ?1) AS revisions,
      (SELECT count(*) FROM content_blob_refs WHERE resource_id = ?1) AS refs,
      (SELECT count(*) FROM mindmap_topic_embeddings WHERE mindmap_id = ?1) AS embeddings,
      (SELECT count(*) FROM mindmap_cross_links WHERE target_map_id = ?1) AS links`).bind(mapId).first())
      .toEqual({ revisions: 1, refs: 2, embeddings: 1, links: 1 });
    expect(await (await req(route, "GET", cookie, undefined, headers, local)).json()).toMatchObject({ revision: 1, document: doc });
  });

  it("rolls back failed purges, claims an expired map once and leaves same-id template references alone", async () => {
    const owner = "purge-rollback";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();
    const local = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, getTemplate("blank-organic").create(), {
      [OWNER_HEADER]: owner, "If-Match": '"0"',
    }, local)).status).toBe(200);
    await env.DB.batch([
      env.DB.prepare("UPDATE mindmaps SET deleted_at = '2020-01-01' WHERE id = ?").bind(mapId),
      env.DB.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
        SELECT resource_id, 'template', 'head', sha256 FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'mindmap'`).bind(mapId),
    ]);
    await env.DB.prepare("CREATE TRIGGER fail_purge BEFORE DELETE ON mindmaps BEGIN SELECT RAISE(ABORT, 'fixture purge failure'); END").run();
    try {
      await expect(runMaintenance(local)).rejects.toThrow(/fixture purge failure/);
      expect(await env.DB.prepare("SELECT count(*) AS total FROM content_blob_refs WHERE resource_id = ?").bind(mapId).first("total")).toBe(3);
      expect(await env.DB.prepare("SELECT count(*) AS total FROM mindmap_revisions WHERE mindmap_id = ?").bind(mapId).first("total")).toBe(1);
    } finally {
      await env.DB.prepare("DROP TRIGGER fail_purge").run();
    }
    const reports = await Promise.all([runMaintenance(local), runMaintenance(local)]);
    expect(reports.map((report) => report.purgedTrashMaps).sort()).toEqual([0, 1]);
    expect((await env.DB.prepare("SELECT ref_kind FROM content_blob_refs WHERE resource_id = ?").bind(mapId).all()).results)
      .toEqual([{ ref_kind: "template" }]);
  });

  it("runs scheduled maintenance: D1->R2 offloading, legacy migration, FTS reconciliation, daily R2 backup, and TTL GC", async () => {
    const owner = "maint-owner";
    const cookie = await login(owner);
    const nowMs = Date.now();
    const oldIso = new Date(nowMs - 45 * 24 * 60 * 60 * 1000).toISOString();
    const oldMs = nowMs - 45 * 24 * 60 * 60 * 1000;
    const oldQuotaDay = new Date(nowMs - 120 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const currentMonthDay = new Date(nowMs).toISOString().slice(0, 8) + "01";
    const today = new Date(nowMs).toISOString().slice(0, 10);

    // Seed: (1) a D1-stored blob to offload, (2) a legacy inline unindexed active map, (3) an expired >30d Trash map,
    // (4) old + active quota rows, expired invites, revoked tokens, stale presence, expired idempotency keys.
    const d1OnlyEnv: Env = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    const d1MapId = crypto.randomUUID();
    const d1Doc = getTemplate("blank-organic").create();
    d1Doc.sheets[0].rootTopic.title = createRichText("Offload Candidate");
    expect((await req(`mindmaps/${d1MapId}`, "PUT", cookie, d1Doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' }, d1OnlyEnv)).status).toBe(200);
    const d1Sha = (await env.DB.prepare("SELECT document FROM mindmaps WHERE id = ?").bind(d1MapId).first<string>("document"))!.slice(5);
    expect(await env.DB.prepare("SELECT storage_backend FROM content_blobs WHERE sha256 = ?").bind(d1Sha).first<string>("storage_backend")).toBe("d1");

    const legacyMapId = crypto.randomUUID();
    const legacyDoc = getTemplate("blank-organic").create();
    legacyDoc.sheets[0].rootTopic.title = createRichText("Legacy Unindexed Atlas");
    await env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, 'Legacy Unindexed Atlas', 1, ?)")
      .bind(legacyMapId, owner, JSON.stringify(legacyDoc)).run();

    const expiredTrashId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, deleted_at, deleted_by) VALUES (?, ?, 'Old Trash', 1, ?, ?, ?)")
      .bind(expiredTrashId, owner, JSON.stringify(legacyDoc), oldIso, owner).run();

    const oldPitchOutlineMinute = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
    const freshPitchOutlineMinute = new Date(nowMs - 60 * 1000).toISOString().slice(0, 16);

    await env.DB.batch([
      env.DB.prepare("INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('sub:old', ?, 'pro', 5)").bind(oldQuotaDay),
      env.DB.prepare("INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('pitch_outline:u1', ?, 'pro', 4)").bind(oldPitchOutlineMinute),
      env.DB.prepare("INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('pitch_outline:u1', ?, 'pro', 1)").bind(freshPitchOutlineMinute),
      env.DB.prepare("INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('search:tavily', ?, 'pro', 12)").bind(currentMonthDay),
      env.DB.prepare("INSERT OR REPLACE INTO ai_usage_daily (bucket_key, day_utc, tier, request_count) VALUES ('sub:active', ?, 'pro', 3)").bind(today),
      env.DB.prepare("INSERT INTO share_invites (id, token_hash, type, resource_id, role, created_by, expires_at) VALUES (?, ?, 'mindmap', ?, 'viewer', ?, ?)")
        .bind(crypto.randomUUID(), "a".repeat(64), d1MapId, owner, oldMs),
      env.DB.prepare("INSERT INTO api_tokens (id, user_sub, name, token_hash, prefix, revoked_at) VALUES (?, ?, 'Old', ?, 'lm_pat_old', ?)")
        .bind(crypto.randomUUID(), owner, "b".repeat(64), oldIso),
      env.DB.prepare("INSERT INTO idempotency_keys (owner, route, key, status_code, response_json, expires_at_ms) VALUES (?, 'POST /api/workspaces', 'old-key', 201, '{}', ?)")
        .bind(owner, oldMs),
      env.DB.prepare("INSERT INTO mindmap_presence (mindmap_id, peer_id, actor, display_name, color, updated_at) VALUES (?, 'stale-peer', ?, 'Stale', '#000000', ?)")
        .bind(d1MapId, owner, oldMs),
    ]);

    const report = await runMaintenance(env, { nowMs });
    expect(report.purgedTrashMaps).toBe(1);
    expect(report.prunedShareInvites).toBeGreaterThanOrEqual(1);
    expect(report.prunedApiTokens).toBeGreaterThanOrEqual(1);
    expect(report.prunedQuotaRows).toBeGreaterThanOrEqual(1);
    expect(report.prunedIdempotencyKeys).toBeGreaterThanOrEqual(1);
    expect(report.prunedStalePresence).toBeGreaterThanOrEqual(1);
    expect(report.offloadedD1BlobsToR2).toBeGreaterThanOrEqual(1);
    expect(report.migratedLegacyMaps).toBeGreaterThanOrEqual(1);
    expect(report.reconciledKnowledgeMaps).toBeGreaterThanOrEqual(1);
    expect(report.backupKey).toBe(`backups/daily/${today}/metadata.ndjson.gz`);

    // Verify D1 blob offloaded cleanly to R2 with payload cleared.
    const offloaded = await env.DB.prepare("SELECT storage_backend AS backend, payload FROM content_blobs WHERE sha256 = ?")
      .bind(d1Sha).first<{ backend: string; payload: unknown }>();
    expect(offloaded).toEqual({ backend: "r2", payload: null });

    // Verify legacy inline map migrated to blob pointer AND reconciled into FTS5 search.
    const migratedDoc = await env.DB.prepare("SELECT document FROM mindmaps WHERE id = ?").bind(legacyMapId).first<string>("document");
    expect(migratedDoc).toMatch(/^blob:[0-9a-f]{64}$/);
    const found = await (await req("knowledge/search?q=Unindexed", "GET", cookie, undefined, { [OWNER_HEADER]: owner })).json() as { results: Array<{ mapId: string }> };
    expect(found.results.some((r) => r.mapId === legacyMapId)).toBe(true);

    // Verify current-month Tavily, today's Pro quota, and fresh pitch_outline minute row were preserved,
    // while stale >1d pitch_outline minute row was pruned!
    expect(await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'search:tavily' AND day_utc = ?").bind(currentMonthDay).first<number>("request_count")).toBe(12);
    expect(await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'sub:active' AND day_utc = ?").bind(today).first<number>("request_count")).toBe(3);
    expect(await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'pitch_outline:u1' AND day_utc = ?").bind(oldPitchOutlineMinute).first<number>("request_count")).toBeNull();
    expect(await env.DB.prepare("SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'pitch_outline:u1' AND day_utc = ?").bind(freshPitchOutlineMinute).first<number>("request_count")).toBe(1);

    // Verify daily backup object exists in R2 and decompresses cleanly to NDJSON.
    const backupObj = await env.CONTENT_BUCKET!.get(report.backupKey!);
    expect(backupObj).not.toBeNull();
    const ndjson = new TextDecoder().decode(await gunzipBytes(new Uint8Array(await backupObj!.arrayBuffer())));
    expect(ndjson).toContain("loomind-logical-backup-v1");
    expect(ndjson).toContain(d1MapId);
  });
});

describe("EXPLAIN QUERY PLAN regressions & all reliability/security fixes", () => {
  it("uses covering/partial indexes on hot queries and O(K) index search on topic deletion", async () => {
    const planOf = async (sql: string, ...binds: unknown[]) => {
      const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...binds).all<{ detail: string }>();
      return results.map((r) => r.detail).join(" | ");
    };

    const deleteTopicsPlan = await planOf("DELETE FROM mindmap_topic_index WHERE mindmap_id = ?", "map-1");
    expect(deleteTopicsPlan).toMatch(/SEARCH mindmap_topic_index USING/);
    expect(deleteTopicsPlan).not.toMatch(/SCAN mindmap_topic_index/);

    const listMapsPlan = await planOf(accessibleMindmapsListSql, "user-1", 500);
    expect(listMapsPlan).toContain("idx_mindmaps_owner_active");
    expect(listMapsPlan).toContain("idx_mindmaps_workspace_active");
    expect(listMapsPlan).toContain("mindmap_members_subject");

    const revListPlan = await planOf(
      "SELECT revision, title, saved_by, created_at, milestone_name, is_milestone FROM mindmap_revisions WHERE mindmap_id = ? ORDER BY revision DESC LIMIT 20",
      "map-1",
    );
    expect(revListPlan).toContain("USING COVERING INDEX idx_mindmap_revisions_meta");

    const openReviewPlan = await planOf(
      "SELECT COUNT(*) FROM mindmap_review_threads WHERE mindmap_id = ? AND resolved_at IS NULL",
      "map-1",
    );
    expect(openReviewPlan).toContain("idx_mindmap_review_threads_open");

    const unreadReviewPlan = await planOf(
      "SELECT COUNT(*) FROM mindmap_review_threads WHERE mindmap_id = ? AND created_at > ? AND author != ?",
      "map-1", "2026-01-01T00:00:00.000Z", "a@example.test",
    );
    expect(unreadReviewPlan).toContain("idx_mindmap_review_threads_unread");

    const presenceActorPlan = await planOf("DELETE FROM mindmap_presence WHERE actor = ?", "user-1");
    expect(presenceActorPlan).toContain("idx_mindmap_presence_actor");

    // Verify 0028 maintenance partial indexes prevent full table scans during scheduled GC.
    const trashGcPlan = await planOf("SELECT id FROM mindmaps WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT 200", "2026-01-01T00:00:00.000Z");
    expect(trashGcPlan).toContain("idx_mindmaps_deleted_at");

    const unindexedPlan = await planOf("SELECT id FROM mindmaps WHERE deleted_at IS NULL AND text_index_hash IS NULL ORDER BY updated_at DESC LIMIT 50");
    expect(unindexedPlan).toContain("idx_mindmaps_unindexed_active");
    const pendingPlan = await planOf("SELECT id FROM mindmaps WHERE deleted_at IS NULL AND (text_index_revision <> revision OR text_index_hash IS NULL) ORDER BY text_index_attempted_at, updated_at, id LIMIT 20");
    expect(pendingPlan).toContain("idx_mindmaps_pending_index");

    const legacyDocPlan = await planOf("SELECT id FROM mindmaps WHERE deleted_at IS NULL AND substr(document, 1, 5) != 'blob:' ORDER BY updated_at DESC LIMIT 50");
    expect(legacyDocPlan).toContain("idx_mindmaps_legacy_doc_active");

    const presenceGcPlan = await planOf("DELETE FROM mindmap_presence WHERE updated_at < ?", "2026-01-01T00:00:00.000Z");
    expect(presenceGcPlan).toContain("idx_mindmap_presence_updated_at");

    const revokedInvitesPlan = await planOf("DELETE FROM share_invites WHERE revoked_at IS NOT NULL AND revoked_at < ?", "2026-01-01T00:00:00.000Z");
    expect(revokedInvitesPlan).toContain("idx_share_invites_revoked_at");

    const respondedDirectPlan = await planOf("DELETE FROM direct_invites WHERE status != 'pending' AND responded_at IS NOT NULL AND responded_at < ?", "2026-01-01T00:00:00.000Z");
    expect(respondedDirectPlan).toContain("idx_direct_invites_responded");
  });

  it("blocks trashed maps from workspace moves/templates, protects pinned revisions, and skips unchanged FTS5 syncs", async () => {
    const owner = "rel-owner";
    const cookie = await login(owner);
    const headers = { [OWNER_HEADER]: owner };
    const ws = await (await req("workspaces", "POST", cookie, { name: "Rel Space" }, { "Idempotency-Key": "ws-idem-1" })).json() as { id: string };
    // Idempotency-Key retry returns the exact same workspace without creating a duplicate.
    const wsRetry = await (await req("workspaces", "POST", cookie, { name: "Rel Space" }, { "Idempotency-Key": "ws-idem-1" })).json() as { id: string };
    expect(wsRetry.id).toBe(ws.id);

    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    doc.sheets[0].rootTopic.title = createRichText("Pinned Baseline Alpha");
    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { ...headers, "If-Match": '"0"', "X-Loomind-Workspace": ws.id })).status).toBe(200);

    // Syncing knowledge index again with unchanged text short-circuits (0 writes).
    const saveToken = await env.DB.prepare("SELECT save_token FROM mindmaps WHERE id = ?").bind(mapId).first<string>("save_token");
    const secondSync = await syncKnowledgeIndex(env.DB, mapId, doc, { revision: 1, saveToken });
    expect(secondSync.skipped).toBe(true);

    // Pin public link to revision 1, then push 23 more non-milestone revisions -> rev 1 MUST NOT be evicted!
    const pubRes = await req(`mindmaps/${mapId}/public-link`, "PUT", cookie, { pinnedRevision: 1 });
    expect(pubRes.status).toBe(200);
    const { token: pubToken } = await pubRes.json() as { token: string };

    for (let rev = 1; rev <= 23; rev += 1) {
      const next = structuredClone(doc);
      next.sheets[0].rootTopic.title = createRichText(`Draft Version ${rev + 1}`);
      expect((await req(`mindmaps/${mapId}`, "PUT", cookie, next, { ...headers, "If-Match": `"${rev}"` })).status).toBe(200);
    }
    const pinnedRead = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${pubToken}` });
    expect(pinnedRead.status).toBe(200);
    expect(await pinnedRead.json()).toMatchObject({ revision: 1 });

    // If a pinned revision is missing out-of-band, never silently leak the live draft -> return 404.
    await env.DB.prepare("DELETE FROM mindmap_revisions WHERE mindmap_id = ? AND revision = 1").bind(mapId).run();
    await env.PUBLIC_LINKS_KV!.delete(`pub:${mapId}`);
    expect((await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${pubToken}` })).status).toBe(404);

    // Trash map: moving to another workspace or saving as team template MUST return 404.
    expect((await req(`mindmaps/${mapId}?trash=true`, "DELETE", cookie, undefined, headers)).status).toBe(200);
    expect((await req("workspaces/personal/mindmaps", "POST", cookie, { mindmapId: mapId })).status).toBe(404);
    expect((await req(`workspaces/${ws.id}/templates`, "POST", cookie, { mindmapId: mapId })).status).toBe(404);

    // Restore as copy indexes the new copy immediately for search.
    const copyRes = await req(`mindmaps/${mapId}/restore`, "POST", cookie, { asCopy: true }, headers);
    expect(copyRes.status).toBe(201);
    const { id: copyId } = await copyRes.json() as { id: string };
    const foundCopy = await (await req("knowledge/search?q=Draft", "GET", cookie, undefined, headers)).json() as { results: Array<{ mapId: string }> };
    expect(foundCopy.results.some((r) => r.mapId === copyId)).toBe(true);

    // Legacy single-round SHA-256 public link password hash remains backward-compatible.
    const legacySalt = "legacysalt1234";
    const legacyHashBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${legacySalt}:old-pass`));
    const legacyHash = `${legacySalt}:${Array.from(new Uint8Array(legacyHashBuf), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    const legacyPub = await (await req(`mindmaps/${copyId}/public-link`, "PUT", cookie)).json() as { token: string };
    await env.DB.prepare("UPDATE mindmaps SET public_password_hash = ? WHERE id = ?").bind(legacyHash, copyId).run();
    await env.PUBLIC_LINKS_KV!.delete(`pub:${copyId}`);
    expect((await req(`public-maps/${copyId}`, "GET", "", undefined, { Authorization: `Bearer ${legacyPub.token}`, "X-Loomind-Share-Password": "old-pass" })).status).toBe(200);

    // Relational @mentions table populated on review creation.
    const mentionRes = await req(`mindmaps/${copyId}/comments`, "POST", cookie, {
      sheetId: doc.activeSheetId,
      topicId: doc.sheets[0].rootTopic.id,
      body: "Check this @reviewer@example.test",
    }, headers);
    expect(mentionRes.status).toBe(201);
    const mentionRow = await env.DB.prepare("SELECT mentioned_email AS email FROM mindmap_review_mentions WHERE mindmap_id = ?")
      .bind(copyId).first<{ email: string }>();
    expect(mentionRow?.email).toBe("reviewer@example.test");

    // Legacy mindmap_document_blocks incremental sheet extraction remains intact.
    const legacyChunkMap = crypto.randomUUID();
    const rawChunkDoc = JSON.stringify(doc);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, 'Chunked', 1, '[\"d1\",\"d2\"]')").bind(legacyChunkMap, owner),
      env.DB.prepare("INSERT INTO mindmap_document_blocks (mindmap_id, digest, content) VALUES (?, 'd1', ?)").bind(legacyChunkMap, rawChunkDoc),
    ]);
    // Deliberately omit d2: unpackDocumentSheets extracts sheets from d1 without failing on missing trailing block d2.
    const sheets = await unpackDocumentSheets(env, env.DB, legacyChunkMap, '["d1","d2"]');
    expect(sheets).toHaveLength(1);
    expect(sheets[0].id).toBe(doc.activeSheetId);
  }, 20_000);

  it("throttles api_tokens last_used_at writes, prunes Agent API revisions, and enforces account_entitlements", async () => {
    const owner = "ent-owner";
    const cookie = await login(owner);
    const tokRes = await req("tokens", "POST", cookie, { name: "Agent Test", scope: "maps:write" });
    const { id: tokId, token: apiTok } = await tokRes.json() as { id: string; token: string };
    const bearer = { Authorization: `Bearer ${apiTok}` };

    // First API call stamps last_used_at; immediate second call within 5 min is throttled (no rewrite).
    expect((await req("v1/maps", "GET", "", undefined, bearer)).status).toBe(200);
    const firstStamp = await env.DB.prepare("SELECT last_used_at FROM api_tokens WHERE id = ?").bind(tokId).first<string>("last_used_at");
    expect(firstStamp).toBeTruthy();
    await new Promise((r) => setTimeout(r, 25));
    expect((await req("v1/maps", "GET", "", undefined, bearer)).status).toBe(200);
    const secondStamp = await env.DB.prepare("SELECT last_used_at FROM api_tokens WHERE id = ?").bind(tokId).first<string>("last_used_at");
    expect(secondStamp).toBe(firstStamp);

    // Agent API commands prune > 20 revisions instead of leaking unbounded history.
    const agtMap = await (await req("v1/maps", "POST", "", { title: "Agent Prune" }, bearer)).json() as { id: string };
    for (let i = 0; i < 22; i += 1) {
      expect((await req(`v1/maps/${agtMap.id}/commands`, "POST", "", { ops: [{ kind: "setTitle", targetTopicId: "root", title: `Agt ${i}` }] }, bearer)).status).toBe(200);
    }
    const agtRevCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_revisions WHERE mindmap_id = ?").bind(agtMap.id).first<number>("count");
    expect(agtRevCount).toBe(20);

    // Disabling MCP in account_entitlements immediately blocks /api/v1/* with 403.
    await env.DB.prepare("INSERT OR REPLACE INTO account_entitlements (user_sub, plan_tier, status, ai_daily_limit, mcp_enabled) VALUES (?, 'free', 'active', 1, 0)")
      .bind(owner).run();
    expect((await req("v1/maps", "GET", "", undefined, bearer)).status).toBe(403);

    // Custom ai_daily_limit = 1 in account_entitlements is enforced by /api/ai/config & /api/ai/stream.
    const cfg = await (await req("ai/config", "GET", cookie)).json() as { dailyLimit: number; remainingToday: number };
    expect(cfg.dailyLimit).toBe(1);
    const firstAi = await req("ai/stream", "POST", cookie, { tier: "pro", intent: "chat", prompt: "Hi", targetTopicId: "root" });
    expect(firstAi.status).toBe(200);
    await firstAi.text();
    const secondAi = await req("ai/stream", "POST", cookie, { tier: "pro", intent: "chat", prompt: "Hi again", targetTopicId: "root" });
    expect(secondAi.status).toBe(429);

    // Canceled plan status blocks AI with 403 PLAN_SUSPENDED.
    await env.DB.prepare("UPDATE account_entitlements SET status = 'canceled' WHERE user_sub = ?").bind(owner).run();
    const suspendedAi = await req("ai/stream", "POST", cookie, { tier: "pro", intent: "chat", prompt: "Hi", targetTopicId: "root" });
    expect(suspendedAi.status).toBe(403);
    expect(await suspendedAi.json()).toMatchObject({ code: "PLAN_SUSPENDED" });
  }, 20_000);
});

describe("keyset map and trash pages", () => {
  it("continues the bootstrap page across ties and rechecks current access on every request", async () => {
    const owner = "pages-owner", cookie = await login(owner);
    const headers = { [OWNER_HEADER]: owner };
    const identifier = (number: number) => number.toString(16).padStart(32, "0");
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(num) AS (VALUES (1) UNION ALL SELECT num + 1 FROM seq WHERE num < 502)
        INSERT INTO mindmaps (id, owner, title, revision, document, updated_at)
        SELECT printf('%032x', num), CASE WHEN num = 502 THEN 'shared-pages' ELSE ? END, 'Tied', 1, '{}', '2026-12-01T01:00:00.000Z' FROM seq`).bind(owner),
      env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, ?, 'viewer')").bind(identifier(502), owner),
    ]);
    const bootstrap = await (await req("workspace/bootstrap", "GET", cookie, undefined, headers)).json() as { maps: { id: string }[]; nextMapsCursor: string };
    const list = await req("mindmaps", "GET", cookie, undefined, headers);
    expect(await list.json()).toEqual(bootstrap.maps);
    expect(bootstrap.maps).toHaveLength(500);
    expect(bootstrap.maps.at(-1)?.id).toBe(identifier(500));
    expect(bootstrap.nextMapsCursor).toBeTruthy();
    expect(list.headers.get("X-Loomind-Next-Cursor")).toBe(bootstrap.nextMapsCursor);
    const more = () => req(`mindmaps?cursor=${encodeURIComponent(bootstrap.nextMapsCursor)}`, "GET", cookie, undefined, headers);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM mindmaps WHERE id = ?").bind(identifier(500)),
      env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, updated_at) VALUES (?, ?, 'New', 1, '{}', '2026-12-02')").bind(crypto.randomUUID(), owner),
    ]);
    const last = await more();
    expect(await last.json()).toMatchObject([{ id: identifier(501), access: "owner" }, { id: identifier(502), access: "viewer" }]);
    expect(last.headers.get("X-Loomind-Next-Cursor")).toBeNull();
    await env.DB.prepare("DELETE FROM mindmap_members WHERE mindmap_id = ?").bind(identifier(502)).run();
    expect(await (await more()).json()).toMatchObject([{ id: identifier(501) }]);
    expect((await req("mindmaps?cursor=invalid", "GET", cookie, undefined, headers)).status).toBe(400);
    expect((await req(`mindmaps/trash?cursor=${encodeURIComponent(bootstrap.nextMapsCursor)}`, "GET", cookie, undefined, headers)).status).toBe(400);
  });

  it("keeps unrelated template content on the legacy single-map delete path", async () => {
    const owner = "single-owner", id = crypto.randomUUID(), cookie = await login(owner);
    const digest = "f".repeat(64);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, 'Single', 4, '{}')").bind(id, owner),
      env.DB.prepare("INSERT INTO content_blobs (sha256, byte_size, raw_bytes) VALUES (?, 0, 0)").bind(digest),
      env.DB.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
        VALUES (?1, 'template', 'head', ?2), (?1, 'mindmap', 'head', ?2)`).bind(id, digest),
      env.DB.prepare(`INSERT INTO mindmap_topic_embeddings (mindmap_id, sheet_id, topic_id, content_hash, model, dims, vector_json)
        VALUES (?, 'sheet', 'root', 'hash', 'test', 1, '[0]')`).bind(id),
    ]);
    expect((await req(`mindmaps/${id}`, "DELETE", cookie, undefined, { [OWNER_HEADER]: owner })).status).toBe(200);
    expect((await env.DB.prepare("SELECT ref_kind FROM content_blob_refs WHERE resource_id = ?").bind(id).all()).results).toEqual([{ ref_kind: "template" }]);
    expect(await env.DB.prepare("SELECT 1 FROM mindmap_topic_embeddings WHERE mindmap_id = ?").bind(id).first()).toBeNull();
  });

  it("never purges unloaded, restored, re-trashed or other owners' maps", async () => {
    const owner = "trash-pages-owner", cookie = await login(owner);
    const headers = { [OWNER_HEADER]: owner };
    const date = "2026-12-10T01:00:00.000Z";
    const otherId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(`WITH RECURSIVE seq(num) AS (VALUES (1) UNION ALL SELECT num + 1 FROM seq WHERE num < 201)
        INSERT INTO mindmaps (id, owner, title, revision, document, deleted_at)
        SELECT lower(hex(randomblob(16))), ?, 'Tied', 4, '{}', ? FROM seq`).bind(owner, date),
      env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, deleted_at) VALUES (?, 'other-page-owner', 'Other', 4, '{}', ?)").bind(otherId, date),
    ]);
    const first = await req("mindmaps/trash", "GET", cookie, undefined, headers);
    const rows = await first.json() as {id: string; deletedAt: string; revision: number}[];
    expect(rows).toHaveLength(200);
    const cursor = first.headers.get("X-Loomind-Next-Cursor");
    expect(cursor).toBeTruthy();
    const last = await req(`mindmaps/trash?cursor=${encodeURIComponent(cursor!)}`, "GET", cookie, undefined, headers);
    const tail = await last.json() as { id: string }[];
    expect(tail).toHaveLength(1);
    expect(new Set([...rows, ...tail].map((row) => row.id)).size).toBe(201);
    expect(last.headers.get("X-Loomind-Next-Cursor")).toBeNull();
    expect((await req("mindmaps/trash", "DELETE", cookie, undefined, headers)).status).toBe(409);
    const purge = (items: unknown) => req("mindmaps/trash", "POST", cookie, { items }, headers);
    expect((await purge([])).status).toBe(400);
    expect((await purge([{ id: rows[0].id }])).status).toBe(400);
    expect((await purge([...rows, rows[0]])).status).toBe(400);
    expect((await purge([rows[0], rows[0]])).status).toBe(400);
    expect((await req("mindmaps/trash", "POST", cookie, { items: [rows[0]] }, { ...headers, Origin: "https://other.test" })).status).toBe(403);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
        SELECT id, revision, title, document, owner FROM mindmaps WHERE owner = ?`).bind(owner),
      env.DB.prepare(`INSERT INTO mindmap_topic_embeddings (mindmap_id, sheet_id, topic_id, content_hash, model, dims, vector_json)
        SELECT id, 'sheet', 'root', 'hash', 'test', 1, '[0]' FROM mindmaps WHERE owner = ?`).bind(owner),
      env.DB.prepare("INSERT INTO content_blobs (sha256, byte_size, raw_bytes) VALUES (?, 0, 0)").bind("e".repeat(64)),
      env.DB.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
        SELECT id, 'mindmap', 'head', ? FROM mindmaps WHERE owner = ?`).bind("e".repeat(64), owner),
      env.DB.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256) VALUES (?, 'template', 'head', ?)`).bind(rows[3].id, "e".repeat(64)),
      env.DB.prepare("UPDATE mindmaps SET deleted_at = NULL WHERE id = ?").bind(rows[0].id),
      env.DB.prepare("UPDATE mindmaps SET deleted_at = '2026-12-11' WHERE id = ?").bind(rows[1].id),
      env.DB.prepare("UPDATE mindmaps SET revision = 5 WHERE id = ?").bind(rows[2].id),
    ]);
    const response = await purge([...rows.slice(0, 4), { id: otherId, deletedAt: date, revision: 4 }]);
    expect(await response.json()).toEqual({ deleted: 1, ids: [rows[3].id] });
    const remaining = await env.DB.prepare("SELECT id FROM mindmaps WHERE owner IN (?, 'other-page-owner')").bind(owner).all<{ id: string }>();
    expect(remaining.results).toHaveLength(201);
    expect(remaining.results.map((row) => row.id)).toEqual(expect.arrayContaining([otherId, tail[0].id, rows[0].id, rows[1].id, rows[2].id]));
    const children = (id: string) => env.DB.prepare(`SELECT
      (SELECT count(*) FROM mindmap_revisions WHERE mindmap_id = ?1) AS revisions,
      (SELECT count(*) FROM mindmap_topic_embeddings WHERE mindmap_id = ?1) AS embeddings,
      (SELECT ref_kind FROM content_blob_refs WHERE resource_id = ?1) AS ref`).bind(id).first();
    for (const row of rows.slice(0, 3)) expect(await children(row.id)).toEqual({ revisions: 1, embeddings: 1, ref: "mindmap" });
    expect(await children(rows[3].id)).toEqual({ revisions: 0, embeddings: 0, ref: "template" });
    const restored = { id: rows[0].id, revision: 4, deletedAt: date };
    const current = await (await req("mindmaps/trash", "GET", cookie, undefined, headers)).json() as typeof rows;
    expect(current).toHaveLength(199);
    expect(await (await purge([...current, restored])).json()).toMatchObject({ deleted: 199 });
    expect(await children(restored.id)).toEqual({ revisions: 1, embeddings: 1, ref: "mindmap" });
  });
});
