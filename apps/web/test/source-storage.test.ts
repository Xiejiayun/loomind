import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSourceTaskSession, createNamedSource } from "../src/sources/preflight.js";
import { clearOwnerSourceTasks, createSourceTaskPersistence, SOURCE_TASK_DB } from "../src/sources/storage.js";

async function session(mapId = "map") {
  return buildSourceTaskSession([{ ...createNamedSource(), name: "Interview", text: "Original quote", selected: [0] }], "Question", mapId, "sources_only");
}
async function writeRecord(key: string, value: unknown) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(SOURCE_TASK_DB, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("tasks", "readwrite");
    tx.objectStore("tasks").put({ ...(value as object), key });
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); vi.stubGlobal("IDBKeyRange", IDBKeyRange); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("source-task local persistence", () => {
  it("restores exact snapshots and isolates owners, maps, and ambiguous separator keys", async () => {
    const a = createSourceTaskPersistence("alice", "map");
    const original = await session();
    await a.save(original);
    expect(await createSourceTaskPersistence("alice", "map").load()).toEqual(original);
    expect(await createSourceTaskPersistence("bob", "map").load()).toBeNull();
    expect(await createSourceTaskPersistence("alice", "other").load()).toBeNull();
    const left = createSourceTaskPersistence("alice:team", "map");
    const right = createSourceTaskPersistence("alice", "team:map");
    const rightSession = await session("team:map");
    await left.save(original);
    await right.save(rightSession);
    expect(await left.load()).toEqual(original);
    expect(await right.load()).toEqual(rightSession);
  });

  it("rejects corrupt hash and malformed records instead of resuming with changed evidence", async () => {
    const persistence = createSourceTaskPersistence("owner", "map");
    const original = await session();
    await persistence.save(original);
    const corrupted = structuredClone(original);
    corrupted.sourcePassages[0].quote = "Changed quote";
    await expect(persistence.save(corrupted)).rejects.toThrow("SOURCE_TASK_RESTORE_REQUIRED");
    expect(await persistence.load()).toEqual(original);
    await writeRecord(JSON.stringify(["owner", "map"]), { owner: "owner", mapId: "map", session: corrupted });
    await expect(persistence.load()).rejects.toThrow("SOURCE_TASK_RESTORE_REQUIRED");
    await writeRecord(JSON.stringify(["owner", "map"]), { owner: "owner", mapId: "map" });
    await expect(persistence.load()).rejects.toThrow("SOURCE_TASK_RESTORE_REQUIRED");
  });

  it("captures a caller-owned snapshot before asynchronous validation", async () => {
    const persistence = createSourceTaskPersistence("owner", "map");
    const original = await session();
    const expected = structuredClone(original);
    const saving = persistence.save(original);
    original.sourcePassages[0].quote = "Caller mutation";
    await saving;
    expect(await persistence.load()).toEqual(expected);
  });

  it("preserves invocation order when an older save validates more slowly", async () => {
    const persistence = createSourceTaskPersistence("ordered", "map");
    const first = await session();
    const next = await session();
    next.prompt = "Newer question";
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => { resume = resolve; });
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, data) => { await paused; return digest(algorithm, data); });
    const savingFirst = persistence.save(first);
    const savingNext = persistence.save(next);
    resume();
    await Promise.all([savingFirst, savingNext]);
    expect(await persistence.load()).toEqual(next);
  });

  it("clears only the signing-out owner and prevents an in-flight save from restoring their data", async () => {
    const owner = crypto.randomUUID();
    const old = createSourceTaskPersistence(owner, "map");
    const other = createSourceTaskPersistence("other", "map");
    const original = await session();
    await old.save(original);
    await other.save(original);
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => { resume = resolve; });
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, data) => { await paused; return digest(algorithm, data); });
    const saving = old.save(original);
    const rejected = expect(saving).rejects.toThrow("SOURCE_TASK_RESTORE_REQUIRED");
    await clearOwnerSourceTasks(owner);
    resume();
    await rejected;
    expect(await createSourceTaskPersistence(owner, "map").load()).toBeNull();
    expect(await other.load()).toEqual(original);
    await expect(old.save(original)).rejects.toThrow("SOURCE_TASK_RESTORE_REQUIRED");
  });

  it("reports unavailable IndexedDB explicitly and never falls back to another owner's storage", async () => {
    const original = await session();
    const persistence = createSourceTaskPersistence("owner", "map");
    vi.stubGlobal("indexedDB", undefined);
    await expect(persistence.load()).rejects.toThrow("SOURCE_STORAGE_UNAVAILABLE");
    await expect(persistence.save(original)).rejects.toThrow("SOURCE_STORAGE_UNAVAILABLE");
    await expect(clearOwnerSourceTasks("owner")).rejects.toThrow("SOURCE_STORAGE_UNAVAILABLE");
  });
});
