import "fake-indexeddb/auto";
import { gunzipSync, gzipSync } from "node:zlib";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createDocument, createRichText, createSheet, createTopic, getTemplate, type MindmapDocument } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import {
  cachedDocumentDigest,
  DB_NAME,
  DB_VERSION,
  listLocalMaps,
  listLocalMapsFromDocs,
  loadMapState,
  META_STORE_NAME,
  putSyncedCas,
  resetDbConnectionForTest,
  STORE_NAME,
  v2DraftKey,
  v2MigratedKey,
  v2SyncedKey,
} from "../src/persistence.js";
import { writeCloud } from "../src/drafts/cloud.js";
import { LiveDraft } from "../src/drafts/live-draft.js";
import { LIVE_HEADER, OWNER_HEADER } from "../src/drafts/shared.js";
import { HttpError, readJson } from "../worker/http.js";
import { handleDraft, handleRevisions } from "../worker/drafts.js";
import { prepareContentBlob } from "../worker/content-storage.js";
import { packDocument, unpackDocument, writeDocumentStorage } from "../worker/document-storage.js";
import { queryKnowledgeForSubject, syncKnowledgeIndex } from "../worker/knowledge.js";

function buildRichDocument(title: string, branchCount = 40): MindmapDocument {
  const children = Array.from({ length: branchCount }, (_, idx) =>
    createTopic(`topic-${idx}`, `${title} Branch ${idx}`, {
      subtitle: `Subheading ${idx}`,
      note: { format: "markdown", text: `Detailed analytical note for branch ${idx} in ${title}. `.repeat(6) },
      children: [
        createTopic(`leaf-${idx}-a`, `Detail ${idx}.A`),
        createTopic(`leaf-${idx}-b`, `Detail ${idx}.B`),
      ],
    }),
  );
  return createDocument([
    createSheet("sheet-1", title, createTopic("root", title, { children })),
  ]);
}

async function clearIdb(): Promise<void> {
  resetDbConnectionForTest();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

describe("IDB v3 map_meta startup speedup, migration, and WeakMap digest cache", () => {
  beforeEach(async () => {
    await clearIdb();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("migrates legacy v1/v2 docs store cleanly to v3 map_meta on first open without losing drafts, corrupt records, or migration markers", async () => {
    const owner = "migrator@example.test";
    const syncedId = crypto.randomUUID();
    const draftId = crypto.randomUUID();
    const migratedDraftId = crypto.randomUUID();
    const legacyId = crypto.randomUUID();
    const corruptId = crypto.randomUUID();

    const syncedDoc = buildRichDocument("Synced Map", 5);
    const draftDoc = buildRichDocument("Pending Draft Map", 5);
    const supersededDraftDoc = buildRichDocument("Superseded Draft Map", 5);
    const legacyDoc = buildRichDocument("Legacy Map", 5);

    // Seed a v1/v2-style database (version 1, only `docs` object store — no `map_meta` yet).
    const v1Db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const supersededKey = v2DraftKey(owner, migratedDraftId, "old-writer");
    const supersededFp = "0123456789abcdef";
    await new Promise<void>((resolve, reject) => {
      const tx = v1Db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put({
        schema: 2,
        kind: "synced",
        owner,
        mapId: syncedId,
        revision: 3,
        document: syncedDoc,
        workspaceId: null,
        access: "owner",
        updatedAt: 1000,
      }, v2SyncedKey(owner, syncedId));
      store.put({
        schema: 2,
        kind: "draft",
        owner,
        mapId: draftId,
        writerId: "writer-1",
        localGen: 2,
        ackedGen: 0,
        baseRevision: 1,
        document: draftDoc,
        fingerprint: "abcdef0123456789",
        workspaceId: null,
        access: "owner",
        updatedAt: 2000,
      }, v2DraftKey(owner, draftId, "writer-1"));
      store.put({
        schema: 2,
        kind: "draft",
        owner,
        mapId: migratedDraftId,
        writerId: "old-writer",
        localGen: 1,
        ackedGen: 0,
        baseRevision: 1,
        document: supersededDraftDoc,
        fingerprint: supersededFp,
        workspaceId: null,
        access: "owner",
        updatedAt: 1500,
      }, supersededKey);
      store.put({
        schema: 2,
        kind: "migrated",
        owner,
        mapId: migratedDraftId,
        sourceKey: supersededKey,
        sourceFingerprint: `1:${supersededFp}`,
        migratedAt: 1600,
      }, v2MigratedKey(owner, supersededKey, `1:${supersededFp}`));
      store.put({
        document: legacyDoc,
        revision: 1,
        dirty: true,
        workspaceId: null,
        access: "owner",
      }, `google:${owner}:${legacyId}`);
      store.put({
        schema: 2,
        kind: "synced",
        owner,
        mapId: corruptId,
        revision: 1,
        document: { broken: true },
        updatedAt: 900,
      }, v2SyncedKey(owner, corruptId));
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    v1Db.close();
    resetDbConnectionForTest();

    // First v3 open seamlessly creates `map_meta` and backfills valid non-migrated entries.
    const listed = await listLocalMaps(owner);
    expect(listed.map((m) => ({ id: m.id, title: m.title, hasPendingDraft: m.hasPendingDraft })).sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      { id: legacyId, title: "Legacy Map", hasPendingDraft: true },
      { id: draftId, title: "Pending Draft Map", hasPendingDraft: true },
      { id: syncedId, title: "Synced Map", hasPendingDraft: false },
    ]);

    // Original docs store retains corrupt record (quarantined cleanly on loadMapState) and migration receipt.
    const corruptState = await loadMapState(owner, corruptId);
    expect(corruptState.corrupts).toHaveLength(1);
    const migratedState = await loadMapState(owner, migratedDraftId);
    expect(migratedState.drafts).toEqual([]);

    // Confirm database version upgraded to v3 with `map_meta` store present.
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(upgraded.version).toBe(DB_VERSION);
    expect(upgraded.objectStoreNames.contains(META_STORE_NAME)).toBe(true);
    upgraded.close();
  });

  it("benchmarks 200-map workspace startup: v3 map_meta listLocalMaps is dramatically faster than full-docs deserialization (<15ms vs legacy scan)", async () => {
    const owner = "bench-owner";
    const mapCount = 200;
    const sampleDoc = buildRichDocument("Startup Benchmark Map", 45);

    // Seed 200 rich maps in a single transaction for fast test setup.
    await putSyncedCas(owner, crypto.randomUUID(), { revision: 1, document: sampleDoc });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_NAME, META_STORE_NAME], "readwrite");
      const docsStore = tx.objectStore(STORE_NAME);
      const metaStore = tx.objectStore(META_STORE_NAME);
      for (let i = 1; i < mapCount; i += 1) {
        const id = crypto.randomUUID();
        const title = `Workspace Map ${i}`;
        const doc: MindmapDocument = {
          ...sampleDoc,
          sheets: [{ ...sampleDoc.sheets[0], title }],
        };
        const syncedRec = {
          schema: 2 as const,
          kind: "synced" as const,
          owner,
          mapId: id,
          revision: 2,
          document: doc,
          workspaceId: null,
          access: "owner" as const,
          updatedAt: 1000 + i,
        };
        const sKey = v2SyncedKey(owner, id);
        docsStore.put(syncedRec, sKey);
        metaStore.put({
          schema: 3,
          kind: "synced",
          owner,
          mapId: id,
          title,
          workspaceId: null,
          access: "owner",
          hasPendingDraft: false,
          updatedAt: 1000 + i,
          sourceKey: sKey,
        }, `v3:meta:${encodeURIComponent(owner)}:synced:${encodeURIComponent(id)}`);
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();

    // Warm up once, then measure legacy v2 full-docs deserialization vs v3 map_meta scan.
    await listLocalMaps(owner);
    await listLocalMapsFromDocs(owner);

    const beforeStart = performance.now();
    const legacyMaps = await listLocalMapsFromDocs(owner);
    const beforeMs = performance.now() - beforeStart;

    const afterStart = performance.now();
    const fastMaps = await listLocalMaps(owner);
    const afterMs = performance.now() - afterStart;

    expect(fastMaps).toHaveLength(mapCount);
    expect(legacyMaps).toHaveLength(mapCount);
    expect(fastMaps.map((m) => `${m.id}:${m.title}`).sort()).toEqual(legacyMaps.map((m) => `${m.id}:${m.title}`).sort());
    // v3 metadata-only listing should be well under 15ms and orders of magnitude faster than full docs deserialization.
    expect(afterMs).toBeLessThan(15);
    expect(beforeMs / Math.max(afterMs, 0.01)).toBeGreaterThan(5);
    console.info(`[storage-perf] 200-map listLocalMaps: before=${beforeMs.toFixed(2)}ms -> after=${afterMs.toFixed(2)}ms (${(beforeMs / Math.max(afterMs, 0.01)).toFixed(1)}x speedup)`);
  });

  it("caches documentDigest in WeakMap so repeated digests on immutable snapshots are sub-millisecond", () => {
    const bigDoc = buildRichDocument("Digest Cache", 200);
    const t0 = performance.now();
    const first = cachedDocumentDigest(bigDoc);
    const coldMs = performance.now() - t0;

    const t1 = performance.now();
    let second = "";
    for (let i = 0; i < 100; i += 1) {
      second = cachedDocumentDigest(bigDoc);
    }
    const hotMs = performance.now() - t1;

    expect(second).toBe(first);
    expect(hotMs).toBeLessThan(Math.max(coldMs, 5));
    console.info(`[storage-perf] documentDigest WeakMap cache: cold=${coldMs.toFixed(3)}ms, 100x cached=${hotMs.toFixed(3)}ms`);
  });
});

describe("Gzip PUT compression, gzip bomb protection, and LiveDraft rev:0 skip", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("compresses >4 KiB writeCloud PUT payloads with Content-Encoding: gzip and decompresses cleanly in readJson", async () => {
    const largeDoc = buildRichDocument("Compressed Upload Map", 40);
    const rawJsonBytes = new TextEncoder().encode(JSON.stringify(largeDoc)).byteLength;
    expect(rawJsonBytes).toBeGreaterThan(4096);

    let wireBytes = 0;
    let contentEncoding: string | null = null;
    let parsedOnServer: unknown = null;

    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const req = new Request("https://loomind.test/api/mindmaps/11111111-1111-4111-8111-111111111111", init);
      contentEncoding = req.headers.get("Content-Encoding");
      wireBytes = (init?.body as Uint8Array).byteLength;
      parsedOnServer = await readJson(req, 4 * 1024 * 1024, "too large");
      return Response.json({ revision: 1 });
    }));

    const rev = await writeCloud("owner-1", "11111111-1111-4111-8111-111111111111", 0, largeDoc);
    expect(rev).toBe(1);
    expect(contentEncoding).toBe("gzip");
    expect(wireBytes).toBeLessThan(rawJsonBytes / 3);
    expect(parsedOnServer).toEqual(largeDoc);
    console.info(`[storage-perf] gzip PUT payload: raw=${rawJsonBytes}B -> wire=${wireBytes}B (${(rawJsonBytes / wireBytes).toFixed(1)}x smaller)`);
  });

  it("rejects gzip bombs exceeding decompressed byte limit with 413 without exhausting memory", async () => {
    // 512 KiB of highly compressible JSON compresses to ~1 KiB on the wire,
    // yet must be rejected with 413 when readJson limit is 64 KiB!
    const bombText = JSON.stringify({ data: "A".repeat(512 * 1024) });
    const compressedBomb = gzipSync(Buffer.from(bombText, "utf8"));
    expect(compressedBomb.byteLength).toBeLessThan(8 * 1024);

    const bombReq = new Request("https://loomind.test/api/test", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        "Content-Length": String(compressedBomb.byteLength),
      },
      body: new Uint8Array(compressedBomb),
    });

    await expect(readJson(bombReq, 64 * 1024, "Payload too large")).rejects.toMatchObject({
      status: 413,
      message: "Payload too large",
    });

    // Rejects invalid/corrupt gzip payloads with 400 and unsupported Content-Encoding with 415.
    const badGzipReq = new Request("https://loomind.test/api/test", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
    });
    await expect(readJson(badGzipReq, 64 * 1024, "too large")).rejects.toBeInstanceOf(HttpError);
    await expect(readJson(new Request("https://loomind.test/api/test", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "Content-Encoding": "br" },
      body: "{}",
    }), 64 * 1024, "too large")).rejects.toMatchObject({ status: 415 });
  });

  it("skips initial conditional GET on brand-new local rev:0 seed and emits sessionChanged hook on CollabSession lifecycle", async () => {
    const id = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const headers = new Headers(init.headers);
        const text = headers.get("Content-Encoding") === "gzip"
          ? gunzipSync(init.body as Uint8Array).toString("utf8")
          : String(init.body);
        const body = JSON.parse(text) as { checkpoint: { room: string } };
        return Response.json({ revision: 1, room: body.checkpoint.room });
      }
      return Response.json({ revision: 1, latestSeq: 0, updates: [], peers: [] });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const sessions: Array<unknown> = [];
    const live = new LiveDraft(LoroSyncAdapter, "owner", id, "Owner", {
      open: vi.fn(),
      peers: vi.fn(),
      refresh: vi.fn(),
      change: vi.fn(),
      sessionChanged: (session) => sessions.push(session),
    }, true);
    live.markNewLocalSeed(true);
    live.show(doc);

    // Conditional initial read for a brand-new local seed returns rev:0 without hitting network!
    const skipped = await live.read("owner", id, true);
    expect(skipped).toEqual({ revision: 0, document: null });
    expect(fetchSpy).not.toHaveBeenCalled();

    // First write publishes checkpoint and notifies sessionChanged deterministically.
    const rev = await live.write("owner", id, 0, doc);
    expect(rev).toBe(1);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toBe(live.session);

    live.close();
    expect(sessions).toHaveLength(2);
    expect(sessions[1]).toBeUndefined();
  });
});

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inTrigger = false;
  for (const rawLine of sql.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("--")) continue;
    current = current ? `${current}\n${rawLine}` : rawLine;
    if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) inTrigger = true;
    if (inTrigger) {
      if (/\bEND\s*;\s*$/i.test(line)) {
        statements.push(current.trim().replace(/;$/, ""));
        current = "";
        inTrigger = false;
      }
    } else if (line.endsWith(";")) {
      statements.push(current.trim().replace(/;$/, ""));
      current = "";
    }
  }
  if (current.trim()) statements.push(current.trim().replace(/;$/, ""));
  return statements;
}

describe("Worker storage optimizations (real local D1 + R2 + KV)", () => {
  const origin = "https://storage-perf.test";
  let platform: PlatformProxy<Env>;
  let env: Env;

  beforeAll(async () => {
    platform = await getPlatformProxy<Env>({
      configPath: fileURLToPath(new URL("./fixtures/wrangler-r2.jsonc", import.meta.url)),
      persist: false,
      remoteBindings: false,
    });
    const migrationsDir = new URL("../migrations/", import.meta.url);
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files) {
      const sql = await readFile(new URL(file, migrationsDir), "utf8");
      for (const stmt of splitSqlStatements(sql)) {
        await platform.env.DB.prepare(stmt).run();
      }
    }
    env = {
      ...platform.env,
      AUTH_ORIGIN: origin,
      SESSION_SECRET: "storage-perf-test-secret-minimum-32-bytes",
    };
  }, 30_000);

  afterAll(async () => {
    await platform?.dispose();
  });

  it("skips bucket.head() on freshly hashed R2 puts and skips syncPublicLinkKv when map has no active public_view_grant", async () => {
    let headCalls = 0;
    let putCalls = 0;
    const realBucket = env.CONTENT_BUCKET!;
    const wrappedBucket = {
      head: (key: string) => { headCalls += 1; return realBucket.head(key); },
      put: (...args: Parameters<R2Bucket["put"]>) => { putCalls += 1; return realBucket.put(...args); },
      get: (key: string) => realBucket.get(key),
      delete: (keys: string | string[]) => realBucket.delete(keys),
    } as unknown as R2Bucket;

    let kvCalls = 0;
    const realKv = env.PUBLIC_LINKS_KV!;
    const wrappedKv = {
      get: (...args: Parameters<KVNamespace["get"]>) => { kvCalls += 1; return realKv.get(...args); },
      put: (...args: Parameters<KVNamespace["put"]>) => { kvCalls += 1; return realKv.put(...args); },
      delete: (...args: Parameters<KVNamespace["delete"]>) => { kvCalls += 1; return realKv.delete(...args); },
    } as unknown as KVNamespace;

    const trackedEnv: Env = { ...env, CONTENT_BUCKET: wrappedBucket, PUBLIC_LINKS_KV: wrappedKv };

    const blob = await prepareContentBlob(trackedEnv, "Fresh content payload ".repeat(50));
    expect(blob?.storageBackend).toBe("r2");
    expect(headCalls).toBe(0);
    expect(putCalls).toBe(1);

    const owner = "kv-guard-owner";
    const mapId = crypto.randomUUID();
    const doc = buildRichDocument("Private Map", 5);
    const put1 = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json", "If-Match": '"0"', [OWNER_HEADER]: owner },
      body: JSON.stringify(doc),
    }), trackedEnv, owner, mapId);
    expect(put1.status).toBe(200);

    // Update rev 1 -> 2 on a private map with NO public link: KV must not be touched at all!
    doc.sheets[0].rootTopic.title = createRichText("Private Map v2");
    const put2 = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json", "If-Match": '"1"', [OWNER_HEADER]: owner },
      body: JSON.stringify(doc),
    }), trackedEnv, owner, mapId);
    expect(put2.status).toBe(200);
    expect(kvCalls).toBe(0);
  });

  it("deduplicates large inline binary assets across multiple revisions in D1 without duplicating asset bytes", async () => {
    const d1OnlyEnv: Env = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    const owner = "asset-dedup-owner";
    const mapId = crypto.randomUUID();
    const doc = buildRichDocument("Image Heavy Map", 3);
    // Simulate a 64 KiB valid-magic PNG inline asset (~87 KiB base64).
    const imageBytes = new Uint8Array(64 * 1024);
    imageBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    for (let i = 8; i < imageBytes.length; i += 1) imageBytes[i] = (i * 37 + 13) & 0xff;
    const imageB64 = Buffer.from(imageBytes).toString("base64");
    doc.assets = {
      "img-1": {
        resourceId: "img-1",
        mimeType: "image/png",
        sha256: "a".repeat(64),
        dataBase64: imageB64,
        width: 800,
        height: 600,
      },
    };
    doc.sheets[0].rootTopic.image = { resourceId: "img-1", width: 200, height: 150, pos: "top" };

    const rawBeforeCount = await d1OnlyEnv.DB.prepare("SELECT COUNT(*) AS c FROM content_blobs").first<number>("c") ?? 0;

    // Save 5 revisions modifying only text while keeping the same 64 KiB inline image.
    for (let rev = 0; rev < 5; rev += 1) {
      const next = structuredClone(doc);
      next.sheets[0].rootTopic.title = createRichText(`Image Heavy Map Rev ${rev + 1}`);
      const res = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
        method: "PUT",
        headers: { Origin: origin, "Content-Type": "application/json", "If-Match": `"${rev}"`, [OWNER_HEADER]: owner },
        body: JSON.stringify(next),
      }), d1OnlyEnv, owner, mapId);
      expect(res.status).toBe(200);
    }

    // Read back latest revision and an older revision -> both hydrate the exact original base64 image!
    const headGet = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
      headers: { [OWNER_HEADER]: owner, [LIVE_HEADER]: "1" },
    }), d1OnlyEnv, owner, mapId);
    expect(headGet.status).toBe(200);
    const headJson = await headGet.json() as { revision: number; document: MindmapDocument };
    expect(headJson.revision).toBe(5);
    expect(headJson.document.assets["img-1"].dataBase64).toBe(imageB64);

    const rev1Get = await handleRevisions(new Request(`${origin}/api/mindmaps/${mapId}/revisions/1`, {
      headers: { [OWNER_HEADER]: owner },
    }), d1OnlyEnv, owner, mapId, "1");
    expect(rev1Get.status).toBe(200);
    const rev1Json = await rev1Get.json() as { revision: number; document: MindmapDocument; savedByEmail: string | null };
    expect(rev1Json.document.assets["img-1"].dataBase64).toBe(imageB64);
    expect(rev1Json.savedByEmail).toBeNull();

    // Total content_blobs added should be 1 shared asset blob + 5 tiny document blobs (NOT 5x 64 KiB!).
    const afterCount = await d1OnlyEnv.DB.prepare("SELECT COUNT(*) AS c FROM content_blobs").first<number>("c") ?? 0;
    expect(afterCount - rawBeforeCount).toBe(6);

    const largeBlobs = await d1OnlyEnv.DB.prepare(
      "SELECT COUNT(*) AS c FROM content_blobs WHERE raw_bytes >= 60000",
    ).first<number>("c");
    // Only 1 blob holds the 64 KiB image across all 5 revisions!
    expect(largeBlobs).toBe(1);

    // Direct packDocument / unpackDocument backward compatibility check
    const packed = await packDocument(d1OnlyEnv, JSON.stringify(doc), "Direct", doc);
    expect(packed.assetBlobs).toHaveLength(1);
    const token = crypto.randomUUID();
    const directId = crypto.randomUUID();
    await d1OnlyEnv.DB.batch([
      d1OnlyEnv.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, save_token) VALUES (?, ?, 'Direct', 1, ?, ?)")
        .bind(directId, owner, packed.stored, token),
      ...writeDocumentStorage(d1OnlyEnv.DB, directId, token, 1, packed),
    ]);
    const unpacked = await unpackDocument(d1OnlyEnv, d1OnlyEnv.DB, directId, packed.stored);
    expect(unpacked.assets["img-1"].dataBase64).toBe(imageB64);
  });

  it("parallelizes syncKnowledgeIndex hashing and eliminates short-token multi-batch LIKE query storms", async () => {
    const owner = "kb-perf-owner";
    const mapId = crypto.randomUUID();
    const bigDoc = buildRichDocument("AI Architecture Roadmap", 180);
    await env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, 'AI Architecture Roadmap', 1, '{}')")
      .bind(mapId, owner).run();

    const syncStart = performance.now();
    const syncRes = await syncKnowledgeIndex(env.DB, mapId, bigDoc);
    const syncMs = performance.now() - syncStart;
    expect(syncRes.skipped).toBe(false);
    expect(syncRes.inserted).toBe(500);

    // Insert 120 older accessible maps so legacy code would execute 2+ serial LIKE batches,
    // while our indexed target map remains among the most recently updated maps.
    const extraStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 120; i += 1) {
      extraStmts.push(
        env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, updated_at) VALUES (?, ?, ?, 1, '{}', '2025-01-01T00:00:00.000Z')")
          .bind(crypto.randomUUID(), owner, `Extra Map ${i}`),
      );
    }
    for (let i = 0; i < extraStmts.length; i += 40) {
      await env.DB.batch(extraStmts.slice(i, i + 40));
    }

    // Wrap DB to count exact SQL statements executed by queryKnowledgeForSubject.
    const executedSql: string[] = [];
    const countingDb = new Proxy(env.DB, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            executedSql.push(sql);
            return target.prepare(sql);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    // Case 1: Mixed short + long token query ("AI Architecture"): MUST run ONLY 1 FTS5 SQL query (0 LIKE scans!)
    executedSql.length = 0;
    const tMixed = performance.now();
    const mixedHits = await queryKnowledgeForSubject(countingDb, owner, "AI Architecture", 3);
    const mixedMs = performance.now() - tMixed;
    expect(mixedHits.length).toBeGreaterThan(0);
    expect(executedSql).toHaveLength(1);
    expect(executedSql[0]).toContain("mindmap_topic_fts MATCH");
    expect(mixedMs).toBeLessThan(50);

    // Case 2: Mixed query with zero FTS hits ("AI ZzzUnmatchedToken"): MUST NOT trigger multi-batch LIKE storm (1 FTS5 query only)
    executedSql.length = 0;
    const missHits = await queryKnowledgeForSubject(countingDb, owner, "AI ZzzUnmatchedToken", 3);
    expect(missHits).toEqual([]);
    expect(executedSql).toHaveLength(1);

    // Case 3: Pure short-token query ("AI"): bounded to at most 2 queries (1 recent-map IDs + 1 single bounded LIKE batch)
    executedSql.length = 0;
    const tShort = performance.now();
    const shortHits = await queryKnowledgeForSubject(countingDb, owner, "AI", 5);
    const shortMs = performance.now() - tShort;
    expect(shortHits.length).toBeGreaterThan(0);
    expect(executedSql.length).toBeLessThanOrEqual(2);
    expect(shortMs).toBeLessThan(50);

    console.info(
      `[storage-perf] knowledge: sync500=${syncMs.toFixed(1)}ms, mixed("AI Architecture")=${mixedMs.toFixed(1)}ms (${1} SQL), pureShort("AI")=${shortMs.toFixed(1)}ms (${executedSql.length} SQL)`,
    );
  });
});
