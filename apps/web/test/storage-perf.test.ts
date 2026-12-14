import "fake-indexeddb/auto";
import { gunzipSync, gzipSync } from "node:zlib";
import { applyMigrations } from "./fixtures/migrations.js";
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
import { prepareContentBlob, readContentBlobBytesBatch, upsertContentBlobStatement } from "../worker/content-storage.js";
import { createRequestDbScope } from "../worker/db-session.js";
import { packDocument, unpackDocument, writeDocumentStorage } from "../worker/document-storage.js";
import { queryKnowledgeForSubject, syncKnowledgeIndex } from "../worker/knowledge.js";
import { runMaintenance } from "../worker/maintenance.js";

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

  it("surfaces a blocked upgrade, recovers after the other tab closes and keeps the unuploaded document", async () => {
    const owner = "upgrade-owner";
    const mapId = crypto.randomUUID();
    const previous = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 2);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = previous.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put({ document: buildRichDocument("Not uploaded"), revision: 0, dirty: true }, `google:${owner}:${mapId}`);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    try {
      await expect(Promise.all([listLocalMaps(owner), listLocalMaps(owner)])).rejects.toMatchObject({ name: "LocalUpgradeBlockedError" });
    } finally {
      previous.close();
    }
    const unchanged = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      expect(unchanged.objectStoreNames.contains(META_STORE_NAME)).toBe(false);
      expect(unchanged.objectStoreNames.contains(STORE_NAME)).toBe(true);
    } finally {
      unchanged.close();
    }
    expect(await listLocalMaps(owner)).toMatchObject([{ id: mapId, title: "Not uploaded", hasPendingDraft: true }]);
    expect(await listLocalMaps("another-owner")).toEqual([]);
    expect((await loadMapState(owner, mapId)).legacy?.draft.dirty).toBe(true);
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
    await applyMigrations(platform.env.DB);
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

  it("rejects an older index batch after a new save, including same-revision token reuse and backlinks", async () => {
    const owner = "index-race";
    const mapId = crypto.randomUUID();
    const oldTarget = crypto.randomUUID();
    const target = crypto.randomUUID();
    const oldDoc = buildRichDocument("Earlier Alpha", 168);
    const newDoc = buildRichDocument("Current Beta", 1);
    oldDoc.sheets[0].rootTopic.href = { kind: "mapTopic", mapId: oldTarget, target: "topic" };
    newDoc.sheets[0].rootTopic.href = { kind: "mapTopic", mapId: target, target: "topic" };
    const save = (doc: MindmapDocument, revision: number) => handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT", headers: { Origin: origin, [OWNER_HEADER]: owner, "Content-Type": "application/json", "If-Match": JSON.stringify(String(revision)) },
      body: JSON.stringify(doc),
    }), env, owner, mapId);
    expect((await save(oldDoc, 0)).status).toBe(200);
    const saveToken = await env.DB.prepare("SELECT save_token FROM mindmaps WHERE id = ?").bind(mapId).first<string>("save_token");
    expect(saveToken).toBeTruthy();
    await env.DB.prepare("DELETE FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId).run();
    let advanced = false;
    const delayed = new Proxy(env.DB, {
      get(database, key) {
        if (key === "batch") return async (statements: D1PreparedStatement[]) => {
          if (!advanced) {
            advanced = true;
            expect((await save(newDoc, 1)).status).toBe(200);
          }
          return database.batch(statements);
        };
        return key === "prepare" ? database.prepare.bind(database) : Reflect.get(database, key);
      },
    });
    const stale = { revision: 1, saveToken, force: true };
    await syncKnowledgeIndex(delayed, mapId, oldDoc, stale);
    expect(advanced).toBe(true);
    expect(await queryKnowledgeForSubject(env.DB, owner, "Current Beta", 1)).toHaveLength(1);
    expect(await queryKnowledgeForSubject(env.DB, owner, "Earlier Alpha", 1)).toHaveLength(0);
    await syncKnowledgeIndex(env.DB, mapId, oldDoc, { ...stale, revision: 2 });
    expect((await env.DB.prepare("SELECT target_map_id FROM mindmap_cross_links WHERE source_map_id = ?").bind(mapId).all()).results)
      .toEqual([{ target_map_id: target }]);
    expect(await env.DB.prepare("SELECT text_index_revision FROM mindmaps WHERE id = ?").bind(mapId).first("text_index_revision")).toBe(2);
    expect((await save(oldDoc, 2)).status).toBe(200);
    expect((await save(oldDoc, 3)).status).toBe(200);
    await syncKnowledgeIndex(env.DB, mapId, newDoc, { ...stale, revision: 4 });
    expect(await queryKnowledgeForSubject(env.DB, owner, "Earlier Alpha", 1)).toHaveLength(1);
    expect(await queryKnowledgeForSubject(env.DB, owner, "Current Beta", 1)).toHaveLength(0);
    expect(await env.DB.prepare("SELECT target_map_id FROM mindmap_cross_links WHERE source_map_id = ?").bind(mapId).first("target_map_id")).toBe(oldTarget);
    expect(await env.DB.prepare("SELECT text_index_revision FROM mindmaps WHERE id = ?").bind(mapId).first("text_index_revision")).toBe(4);
  });

  it("retries a failed index publication even with a non-null old hash and rolls back partial rows", async () => {
    const owner = "index-retry";
    const mapId = crypto.randomUUID();
    const doc = buildRichDocument("Recoverable Atlas", 40);
    const local = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    await env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document, text_index_hash) VALUES (?, ?, 'Atlas', 2, ?, 'old')")
      .bind(mapId, owner, JSON.stringify(doc)).run();
    await env.DB.prepare(`CREATE TRIGGER fail_index BEFORE INSERT ON mindmap_topic_index WHEN NEW.topic_id = 'topic-30'
      BEGIN SELECT RAISE(ABORT, 'fixture index failure'); END`).run();
    try {
      expect((await runMaintenance(local)).failedKnowledgeMaps).toBeGreaterThan(0);
      expect(await env.DB.prepare("SELECT count(*) AS total FROM mindmap_topic_index WHERE mindmap_id = ?").bind(mapId).first("total")).toBe(0);
    } finally {
      await env.DB.prepare("DROP TRIGGER fail_index").run();
    }
    await runMaintenance(local);
    expect(await queryKnowledgeForSubject(env.DB, owner, "Recoverable Atlas", 1)).toHaveLength(1);
  });

  it("upgrades 0031 and rotates past a full batch of broken legacy maps without losing old hashes", async () => {
    const previous = await getPlatformProxy<Env>({
      configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)), persist: false, remoteBindings: false,
    });
    try {
      const database = previous.env.DB;
      await applyMigrations(database, 1, 31);
      const owner = "legacy-index";
      const valid = crypto.randomUUID();
      const insert = database.prepare(`INSERT INTO mindmaps (id, owner, title, revision, document, text_index_hash, updated_at)
        VALUES (?, ?, 'Original', 3, ?, 'legacy', ?)`);
      await database.batch([
        ...Array.from({ length: 20 }, () => insert.bind(crypto.randomUUID(), owner, "blob:" + "1".repeat(64), "2026-01-01T00:00:00Z")),
        insert.bind(valid, owner, JSON.stringify(buildRichDocument("Waiting Atlas", 1)), "2026-01-02T00:00:00Z"),
      ]);
      await applyMigrations(database, 32);
      const read = () => database.prepare(`SELECT revision, text_index_hash, text_index_revision, review_revision
        FROM mindmaps WHERE id = ?`).bind(valid).first();
      expect(await read()).toEqual({ revision: 3, text_index_hash: "legacy", text_index_revision: 0, review_revision: 0 });
      const first = await runMaintenance(previous.env);
      expect(first).toMatchObject({ failedKnowledgeMaps: 20, reconciledKnowledgeMaps: 0, pendingKnowledgeMaps: 21, oldestPendingUpdate: "2026-01-01T00:00:00Z" });
      const second = await runMaintenance(previous.env);
      expect(second).toMatchObject({ pendingKnowledgeMaps: 20, reconciledKnowledgeMaps: 1 });
      expect(await read()).toMatchObject({ revision: 3, text_index_revision: 3 });
      expect(await queryKnowledgeForSubject(database, owner, "Waiting Atlas", 1)).toHaveLength(1);
      expect((await runMaintenance(previous.env)).reconciledKnowledgeMaps).toBe(0);
    } finally {
      await previous.dispose();
    }
  }, 30_000);

  it("parallelizes syncKnowledgeIndex hashing and eliminates short-token multi-batch LIKE query storms", async () => {
    const owner = "kb-perf-owner";
    const mapId = crypto.randomUUID();
    const bigDoc = buildRichDocument("AI Architecture Roadmap", 180);
    await env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, 'AI Architecture Roadmap', 1, '{}')")
      .bind(mapId, owner).run();

    const syncStart = performance.now();
    const syncRes = await syncKnowledgeIndex(env.DB, mapId, bigDoc, { revision: 1, saveToken: null });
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

  it("caches PRAGMA table_info(mindmap_revisions) across per-request createRequestDbScope sessions via raw DB key", async () => {
    let pragmaCount = 0;
    const rawDb = env.DB;
    const wrapSession = (target: D1Database | D1DatabaseSession): D1DatabaseSession =>
      new Proxy(target as D1DatabaseSession, {
        get(obj, prop, receiver) {
          if (prop === "prepare") {
            return (sql: string) => {
              if (/PRAGMA\s+table_info\(mindmap_revisions\)/i.test(sql)) {
                pragmaCount += 1;
              }
              return obj.prepare(sql);
            };
          }
          const value = Reflect.get(obj, prop, receiver);
          return typeof value === "function" ? value.bind(obj) : value;
        },
      });

    // Fresh tracked raw D1 binding exposing `withSession` so `createRequestDbScope` creates
    // distinct D1DatabaseSession proxies per HTTP request just like production Workers.
    const trackedRawDb = new Proxy(rawDb, {
      get(obj, prop, receiver) {
        if (prop === "withSession") {
          return (_constraint?: string) => wrapSession(obj);
        }
        if (prop === "prepare") {
          return (sql: string) => {
            if (/PRAGMA\s+table_info\(mindmap_revisions\)/i.test(sql)) {
              pragmaCount += 1;
            }
            return obj.prepare(sql);
          };
        }
        const value = Reflect.get(obj, prop, receiver);
        return typeof value === "function" ? value.bind(obj) : value;
      },
    });

    const baseEnv: Env = { ...env, DB: trackedRawDb, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    const owner = "pragma-cache-owner";
    const email = "pragma@example.test";
    const mapId = crypto.randomUUID();
    const doc1 = buildRichDocument("Pragma Cache v1", 2);
    const doc2 = buildRichDocument("Pragma Cache v2", 2);

    const putReq1 = new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json", "If-Match": '"0"', [OWNER_HEADER]: owner },
      body: JSON.stringify(doc1),
    });
    const scope1 = createRequestDbScope(putReq1, baseEnv);
    expect((await handleDraft(putReq1, scope1.env, owner, mapId, undefined, undefined, email)).status).toBe(200);

    const putReq2 = new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json", "If-Match": '"1"', [OWNER_HEADER]: owner },
      body: JSON.stringify(doc2),
    });
    const scope2 = createRequestDbScope(putReq2, baseEnv);
    expect((await handleDraft(putReq2, scope2.env, owner, mapId, undefined, undefined, email)).status).toBe(200);

    const revReq = new Request(`${origin}/api/mindmaps/${mapId}/revisions`, {
      method: "GET",
      headers: { [OWNER_HEADER]: owner },
    });
    const scope3 = createRequestDbScope(revReq, baseEnv);
    const revRes = await handleRevisions(revReq, scope3.env, owner, mapId);
    expect(revRes.status).toBe(200);

    // Distinct per-request sessions were created, yet PRAGMA table_info ran ONLY once total!
    expect(scope1.getSession()).not.toBeNull();
    expect(scope2.getSession()).not.toBeNull();
    expect(scope1.getSession()).not.toBe(scope2.getSession());
    expect(pragmaCount).toBe(1);
  });

  it("chunks >100-parameter queries in readContentBlobBytesBatch and resolveSubjectEmailMap without exceeding D1 bind limit", async () => {
    const d1OnlyEnv: Env = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };

    // 1. Insert 105 unique content blobs (> D1's 100 SQL variable limit) and hydrate all in one batch call.
    const blobCount = 105;
    const expected = new Map<string, string>();
    const prepared = await Promise.all(
      Array.from({ length: blobCount }, async (_, idx) => {
        const text = `chunk-blob-payload-${idx}-${"x".repeat(32)}`;
        const blob = await prepareContentBlob(d1OnlyEnv, text, { skipCompress: true });
        expect(blob).not.toBeNull();
        expected.set(blob!.sha256, text);
        return blob!;
      }),
    );
    for (let i = 0; i < prepared.length; i += 25) {
      await d1OnlyEnv.DB.batch(prepared.slice(i, i + 25).map((b) => upsertContentBlobStatement(d1OnlyEnv.DB, b)));
    }
    const fetched = await readContentBlobBytesBatch(d1OnlyEnv, d1OnlyEnv.DB, Array.from(expected.keys()));
    expect(fetched.size).toBe(blobCount);
    const decoder = new TextDecoder();
    for (const [sha, text] of expected) {
      expect(decoder.decode(fetched.get(sha)!)).toBe(text);
    }
    // Clean up unreferenced test blobs so subsequent tests sharing the local D1 instance start clean.
    for (let i = 0; i < prepared.length; i += 25) {
      await d1OnlyEnv.DB.batch(
        prepared.slice(i, i + 25).map((b) => d1OnlyEnv.DB.prepare("DELETE FROM content_blobs WHERE sha256 = ?").bind(b.sha256)),
      );
    }

    // 2. Seed a map with 55 distinct saved_by subjects (2 + 2*55 = 112 params unchunked -> would fail D1's 100-param ceiling).
    const owner = "chunk-rev-owner";
    const mapId = crypto.randomUUID();
    const docJson = JSON.stringify(buildRichDocument("Many Contributors", 1));
    await d1OnlyEnv.DB.prepare(
      "INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, 'Many Contributors', 55, ?)",
    ).bind(mapId, owner, docJson).run();

    const memberStmts: D1PreparedStatement[] = [];
    const revStmts: D1PreparedStatement[] = [];
    for (let i = 1; i <= 55; i += 1) {
      const sub = `contrib-sub-${i}`;
      const mail = `contrib-${i}@example.test`;
      memberStmts.push(
        d1OnlyEnv.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, email, role) VALUES (?, ?, ?, 'editor')")
          .bind(mapId, sub, mail),
      );
      revStmts.push(
        d1OnlyEnv.DB.prepare(
          "INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, is_milestone) VALUES (?, ?, ?, ?, ?, 1)",
        ).bind(mapId, i, `Rev ${i}`, docJson, sub),
      );
    }
    for (let i = 0; i < memberStmts.length; i += 25) {
      await d1OnlyEnv.DB.batch(memberStmts.slice(i, i + 25));
      await d1OnlyEnv.DB.batch(revStmts.slice(i, i + 25));
    }

    const revRes = await handleRevisions(
      new Request(`${origin}/api/mindmaps/${mapId}/revisions`, { headers: { [OWNER_HEADER]: owner } }),
      d1OnlyEnv,
      owner,
      mapId,
    );
    expect(revRes.status).toBe(200);
    const revRows = await revRes.json() as Array<{ revision: number; savedBy: string; savedByEmail: string | null }>;
    expect(revRows).toHaveLength(55);
    for (const row of revRows) {
      expect(row.savedByEmail).toBe(`contrib-${row.revision}@example.test`);
    }
  });

  it("reclaims removed externalized asset refs and orphan blobs once revisions referencing the image are evicted", async () => {
    const d1OnlyEnv: Env = { ...env, CONTENT_BUCKET: undefined, PUBLIC_LINKS_KV: undefined };
    const owner = "asset-prune-owner";
    const mapId = crypto.randomUUID();
    const withImage = buildRichDocument("Prune Asset Map", 2);
    const imgBytes = new Uint8Array(32 * 1024);
    imgBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    for (let i = 8; i < imgBytes.length; i += 1) imgBytes[i] = (i * 53 + 7) & 0xff;
    const imgB64 = Buffer.from(imgBytes).toString("base64");
    withImage.assets = {
      "temp-img": {
        resourceId: "temp-img",
        mimeType: "image/png",
        sha256: "b".repeat(64),
        dataBase64: imgB64,
        width: 400,
        height: 300,
      },
    };
    withImage.sheets[0].rootTopic.image = { resourceId: "temp-img", width: 200, height: 150, pos: "top" };

    // Revision 1 contains the externalized PNG asset.
    const r1 = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json", "If-Match": '"0"', [OWNER_HEADER]: owner },
      body: JSON.stringify(withImage),
    }), d1OnlyEnv, owner, mapId);
    expect(r1.status).toBe(200);

    const headAssetRef = await d1OnlyEnv.DB.prepare(
      "SELECT sha256 FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'mindmap' AND ref_key LIKE 'asset:%'",
    ).bind(mapId).first<{ sha256: string }>();
    expect(headAssetRef?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const assetSha = headAssetRef!.sha256;

    // Revision 2 removes the image: HEAD asset ref is removed immediately, while rev 1 still pins it!
    const withoutImage = buildRichDocument("Prune Asset Map No Img", 2);
    const r2 = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
      method: "PUT",
      headers: { Origin: origin, "Content-Type": "application/json", "If-Match": '"1"', [OWNER_HEADER]: owner },
      body: JSON.stringify(withoutImage),
    }), d1OnlyEnv, owner, mapId);
    expect(r2.status).toBe(200);

    const remainingHeadAssetRefs = await d1OnlyEnv.DB.prepare(
      "SELECT COUNT(*) AS c FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'mindmap' AND ref_key LIKE 'asset:%'",
    ).bind(mapId).first<number>("c");
    expect(remainingHeadAssetRefs).toBe(0);

    // Revision 1 is still readable with its original image intact.
    const rev1Res = await handleRevisions(
      new Request(`${origin}/api/mindmaps/${mapId}/revisions/1`, { headers: { [OWNER_HEADER]: owner } }),
      d1OnlyEnv,
      owner,
      mapId,
      "1",
    );
    expect(rev1Res.status).toBe(200);
    expect(((await rev1Res.json()) as { document: MindmapDocument }).document.assets["temp-img"].dataBase64).toBe(imgB64);

    // Advance 20 more revisions (rev 2 -> rev 22) so rev 1 falls outside the 20-revision window.
    for (let rev = 2; rev < 22; rev += 1) {
      const next = buildRichDocument(`No Img Rev ${rev + 1}`, 2);
      const res = await handleDraft(new Request(`${origin}/api/mindmaps/${mapId}`, {
        method: "PUT",
        headers: { Origin: origin, "Content-Type": "application/json", "If-Match": `"${rev}"`, [OWNER_HEADER]: owner },
        body: JSON.stringify(next),
      }), d1OnlyEnv, owner, mapId);
      expect(res.status).toBe(200);
    }

    // Both the asset ref AND the orphan asset blob in content_blobs have been completely reclaimed!
    const remainingAssetRefs = await d1OnlyEnv.DB.prepare(
      "SELECT COUNT(*) AS c FROM content_blob_refs WHERE resource_id = ? AND sha256 = ?",
    ).bind(mapId, assetSha).first<number>("c");
    expect(remainingAssetRefs).toBe(0);

    const remainingAssetBlob = await d1OnlyEnv.DB.prepare(
      "SELECT COUNT(*) AS c FROM content_blobs WHERE sha256 = ?",
    ).bind(assetSha).first<number>("c");
    expect(remainingAssetBlob).toBe(0);
  });
});
