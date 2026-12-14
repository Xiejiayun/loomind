import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { applyMigrations } from "./fixtures/migrations.js";
import { runMaintenance } from "../worker/maintenance.js";
import {
  blobR2Key, prepareContentBlob, pruneOrphanContentBlobs, readContentBlobBytes, sha256HexString,
  upsertContentBlobStatement, upsertMindmapContentBlobStatement, upsertResourceBlobRefStatement, type PreparedBlob,
} from "../worker/content-storage.js";

let platform: PlatformProxy<Env>;
let env: Env;
let db: D1Database;
let bucket: R2Bucket;
const legacyText = "Before object generations";
let legacySha: string;

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler-r2.jsonc", import.meta.url)),
    persist: false, remoteBindings: false,
  });
  env = platform.env;
  db = env.DB;
  bucket = env.CONTENT_BUCKET!;
  await applyMigrations(db, 1, 32);
  legacySha = await sha256HexString(legacyText);
  await bucket.put(blobR2Key(legacySha), legacyText);
  await db.batch([
    db.prepare(`INSERT INTO content_blobs (sha256, encoding, storage_backend, byte_size, raw_bytes)
      VALUES (?, 'raw', 'r2', ?, ?)`).bind(legacySha, legacyText.length, legacyText.length),
    upsertResourceBlobRefStatement(db, "legacy-template", "template", "1", legacySha),
    upsertResourceBlobRefStatement(db, "legacy-map", "mindmap", "head", legacySha),
  ]);
  await applyMigrations(db, 33);
}, 30_000);

afterAll(async () => { await platform?.dispose(); });

function withBucket(overrides: {
  delete?: R2Bucket["delete"];
  put?: (...args: Parameters<R2Bucket["put"]>) => Promise<R2Object | null>;
}) {
  const tracked = new Proxy(bucket, {
    get(target, prop) {
      if (prop === "delete" && overrides.delete) return overrides.delete;
      if (prop === "put" && overrides.put) return overrides.put;
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { ...env, CONTENT_BUCKET: tracked };
}

async function prepare(text: string, skipCompress = false) {
  const blob = await prepareContentBlob(env, text, { skipCompress });
  if (!blob?.r2Key) throw new Error("Expected a prepared R2 object");
  return { ...blob, r2Key: blob.r2Key };
}

async function write(text: string, holder?: string) {
  const blob = await prepare(text);
  await db.batch([
    upsertContentBlobStatement(db, blob),
    ...(holder ? [upsertResourceBlobRefStatement(db, holder, "template", "1", blob.sha256)] : []),
  ]);
  return blob;
}

const sweep = (bindings = env) => pruneOrphanContentBlobs(bindings, db, { minAgeMs: 0 });
const read = async (sha: string) => new TextDecoder().decode(await readContentBlobBytes(env, db, sha));

const expire = (key: string) => db.prepare("UPDATE content_r2_cleanup SET due_ms = 0 WHERE r2_key = ?").bind(key).run();
const pendingPhase = (key: string) => db.prepare("SELECT phase FROM content_r2_cleanup WHERE r2_key = ?").bind(key).first<string>("phase");

describe("R2 object generations and durable cleanup", () => {
  it("preserves pre-0033 keys and shared references, including when R2 is disabled", async () => {
    const key = blobR2Key(legacySha);
    expect(await read(legacySha)).toBe(legacyText);
    await db.prepare("DELETE FROM content_blob_refs WHERE resource_id = 'legacy-map'").run();
    expect((await sweep()).deletedR2).toBe(0);
    expect(await read(legacySha)).toBe(legacyText);
    await db.prepare("DELETE FROM content_blob_refs WHERE resource_id = 'legacy-template'").run();
    await sweep({ ...env, CONTENT_BUCKET: undefined });
    await pruneOrphanContentBlobs(env, db, { minAgeMs: 0, includeR2: false });
    expect(await read(legacySha)).toBe(legacyText);
    expect(await pendingPhase(key)).toBeNull();
    expect((await sweep()).deletedR2).toBe(1);
    expect(await bucket.head(key)).toBeNull();
  });

  it("keeps a re-created SHA readable when an older physical delete resumes", async () => {
    const text = "Restored while the old bucket delete was pending";
    const original = await write(text);
    let replacement: PreparedBlob | undefined;
    const result = await sweep(withBucket({ delete: async (keys) => {
      replacement = await write(text, "restored");
      await bucket.delete(keys);
    } }));
    expect(result.deletedR2).toBe(1);
    expect(await read(original.sha256)).toBe(text);
    expect(replacement?.sha256).toBe(original.sha256);
    expect(replacement?.r2Key).not.toBe(original.r2Key);
    expect(await bucket.head(original.r2Key!)).toBeNull();
  });

  it("does not count failed deletes and retries from durable state without the blob row", async () => {
    const original = await write("Provider temporarily unavailable");
    const failure = await sweep(withBucket({ delete: async () => { throw new Error("fixture: R2 unavailable"); } }));
    expect(failure).toMatchObject({ deletedR2: 0, failedR2: 1 });
    expect(await pendingPhase(original.r2Key)).toBe("deleting");
    expect(await bucket.head(original.r2Key!)).not.toBeNull();
    expect(await db.prepare("SELECT 1 FROM content_blobs WHERE sha256 = ?").bind(original.sha256).first()).toBeNull();
    expect((await sweep()).deletedR2).toBe(1);
    expect(await bucket.head(original.r2Key!)).toBeNull();
    expect((await sweep()).deletedR2).toBe(0);
  });

  it("shares the published encoding and reclaims only the losing physical generation", async () => {
    const text = "same bytes, different encodings".repeat(100);
    const compressed = await prepare(text);
    const raw = await prepare(text, true);
    expect(compressed.encoding).toBe("gzip");
    expect(raw.encoding).toBe("raw");
    await db.batch([
      upsertContentBlobStatement(db, compressed),
      upsertResourceBlobRefStatement(db, "first", "template", "1", compressed.sha256),
      upsertContentBlobStatement(db, raw),
      upsertResourceBlobRefStatement(db, "second", "mindmap", "head", raw.sha256),
    ]);
    expect(await pendingPhase(compressed.r2Key)).toBeNull();
    expect(await pendingPhase(raw.r2Key)).toBe("ready");
    expect((await sweep()).deletedR2).toBe(0);
    await expire(raw.r2Key);
    expect((await sweep()).deletedR2).toBe(1);
    expect(await bucket.head(raw.r2Key)).toBeNull();
    expect(await read(compressed.sha256)).toBe(text);
    const repeated = await prepareContentBlob(withBucket({ put: async () => { throw new Error("duplicate upload"); } }), text, { skipCompress: true });
    expect(repeated).toMatchObject({ r2Key: compressed.r2Key, encoding: "gzip", byteSize: compressed.byteSize });
  });

  it("cleans a lost CAS and a rolled-back batch, and refuses late publication after collection", async () => {
    const stale = await prepare("lost CAS");
    const rolledBack = await prepare("failed database write");
    await db.prepare(`INSERT INTO mindmaps (id, owner, title, revision, document, save_token)
      VALUES ('map-cas', 'owner', 'test', 1, '{}', 'winner')`).run();
    await upsertMindmapContentBlobStatement(db, "map-cas", "loser", stale).run();
    await db.prepare("DELETE FROM mindmaps WHERE id = 'map-cas'").run();
    await expect(db.batch([
      upsertContentBlobStatement(db, rolledBack),
      db.prepare("INSERT INTO content_blobs (sha256, byte_size, raw_bytes) VALUES ('invalid', 0, 0)"),
    ])).rejects.toThrow(/CHECK constraint/);
    for (const blob of [stale, rolledBack]) {
      expect(await pendingPhase(blob.r2Key)).toBe("ready");
      expect(await db.prepare("SELECT 1 FROM content_blobs WHERE sha256 = ?").bind(blob.sha256).first()).toBeNull();
      await expire(blob.r2Key);
    }
    expect((await sweep()).deletedR2).toBe(2);
    for (const blob of [stale, rolledBack]) {
      expect(await bucket.head(blob.r2Key)).toBeNull();
      await expect(upsertContentBlobStatement(db, blob).run()).rejects.toThrow(/R2 upload is not ready/);
      await expect(read(blob.sha256)).rejects.toMatchObject({ status: 503 });
    }
  });

  it("requeues a late upload that completes after its staging record was collected", async () => {
    let late = "";
    const delayed = withBucket({ put: async (key, ...args) => {
      late = key;
      expect(await pendingPhase(key)).toBe("uploading");
      await expire(key);
      expect((await sweep()).deletedR2).toBe(1);
      return bucket.put(key, ...args);
    } });
    await expect(prepareContentBlob(delayed, "delayed object")).rejects.toMatchObject({ status: 503 });
    expect(await pendingPhase(late)).toBe("deleting");
    expect(await bucket.head(late)).not.toBeNull();
    expect((await sweep()).deletedR2).toBe(1);
    expect(await bucket.head(late)).toBeNull();
  });

  it("resumes interrupted deletes without concurrent claims or premature acknowledgements", async () => {
    const original = await write("interrupted deletion");
    await db.prepare("DELETE FROM content_blobs WHERE sha256 = ?").bind(original.sha256).run();
    expect(await pendingPhase(original.r2Key)).toBe("deleting");
    await sweep({ ...env, CONTENT_BUCKET: undefined });
    expect(await pendingPhase(original.r2Key)).toBe("deleting");
    await db.prepare(`CREATE TRIGGER fail_ack BEFORE DELETE ON content_r2_cleanup
      WHEN OLD.claim IS NOT NULL BEGIN SELECT RAISE(ABORT, 'fixture ack failure'); END`).run();
    try {
      await expect(sweep(withBucket({ delete: async (keys) => {
        expect((await sweep()).deletedR2).toBe(0);
        await bucket.delete(keys);
      } }))).rejects.toThrow(/fixture ack failure/);
    } finally {
      await db.prepare("DROP TRIGGER fail_ack").run();
    }
    expect(await bucket.head(original.r2Key)).toBeNull();
    expect(await pendingPhase(original.r2Key)).toBe("deleting");
    expect((await sweep()).deletedR2).toBe(0);
    await expire(original.r2Key);
    expect((await sweep()).deletedR2).toBe(1);
    expect(await pendingPhase(original.r2Key)).toBeNull();
  });

  it("does not replace a concurrent writer during D1 offload", async () => {
    const text = "offload vs save".repeat(100);
    const source = await prepareContentBlob({ ...env, CONTENT_BUCKET: undefined }, text, { skipCompress: true });
    if (!source) throw new Error("Expected a D1 object");
    await db.batch([upsertContentBlobStatement(db, source), upsertResourceBlobRefStatement(db, "d1", "template", "1", source.sha256)]);
    let offloadKey = "";
    let writerKey = "";
    const competing = withBucket({ put: async (key, ...args) => {
      offloadKey = key;
      writerKey = (await write(text, "writer")).r2Key;
      return bucket.put(key, ...args);
    } });
    const report = await runMaintenance(competing, { skipBackup: true });
    expect(report.offloadedD1BlobsToR2).toBe(0);
    expect(await db.prepare("SELECT r2_key FROM content_blobs WHERE sha256 = ?").bind(source.sha256).first("r2_key")).toBe(writerKey);
    expect(await pendingPhase(offloadKey)).toBe("ready");
    await expire(offloadKey);
    expect((await sweep()).deletedR2).toBe(1);
    expect(await bucket.head(offloadKey)).toBeNull();
    expect(await read(source.sha256)).toBe(text);
  });

  it("never resurrects a shared key if its last reference vanishes before commit", async () => {
    const text = "reuse followed by collection";
    const live = await write(text, "vanishing-holder");
    const reused = await prepare(text);
    expect(reused.r2Key).toBe(live.r2Key);
    await db.prepare("DELETE FROM content_blob_refs WHERE resource_id = 'vanishing-holder'").run();
    expect((await sweep()).deletedR2).toBe(1);
    await expect(db.batch([
      upsertContentBlobStatement(db, reused),
      upsertResourceBlobRefStatement(db, "late-holder", "template", "1", reused.sha256),
    ])).rejects.toThrow(/R2 upload is not ready/);
    expect(await db.prepare("SELECT 1 FROM content_blob_refs WHERE resource_id = 'late-holder'").first()).toBeNull();
    const fresh = await write(text, "retry-holder");
    expect(fresh.r2Key).not.toBe(live.r2Key);
    expect(await read(fresh.sha256)).toBe(text);
  });

  it("preserves existing D1 bytes and encoding on a repeated raw save without a bucket", async () => {
    const local = { ...env, CONTENT_BUCKET: undefined };
    const text = "inline data".repeat(100);
    const compressed = await prepareContentBlob(local, text);
    const raw = await prepareContentBlob(local, text, { skipCompress: true });
    if (!compressed || !raw) throw new Error("Expected two D1 payloads");
    expect(compressed.encoding).toBe("gzip");
    expect(raw.encoding).toBe("raw");
    await db.batch([upsertContentBlobStatement(db, compressed), upsertContentBlobStatement(db, raw)]);
    expect(new TextDecoder().decode(await readContentBlobBytes(local, db, raw.sha256))).toBe(text);
    expect(await sweep(local)).toEqual({ deletedD1: 1, deletedR2: 0, failedR2: 0 });
  });
});
