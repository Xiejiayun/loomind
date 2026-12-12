import { MindmapDocumentSchema } from "@mindmap/core";
import type { AiProposalRecoveryPersistence, AiProposalRecoveryRecord } from "@mindmap/editor";

export const PROPOSAL_RECOVERY_DB = "loomind-proposal-recovery-v1";
export const MAX_PROPOSAL_RECOVERY_RECORDS = 5;
export const MAX_PROPOSAL_RECOVERY_BYTES = 16 * 1024 * 1024;
const STORE = "recoveries";
const ownerEpochs = new Map<string, number>();
const mapQueues = new Map<string, Promise<unknown>>();
const ownerClears = new Map<string, Promise<unknown>>();
const currentEpoch = (owner: string) => ownerEpochs.get(owner) ?? 0;
const fail = (code = "UNAVAILABLE") => new Error(`PROPOSAL_RECOVERY_${code}`);
interface StoredRecovery { key: string; scope: string; owner: string; mapId: string; record: AiProposalRecoveryRecord }

function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const pending = (mapQueues.get(key) ?? Promise.resolve()).catch(() => undefined).then(operation);
  mapQueues.set(key, pending);
  const done = () => { if (mapQueues.get(key) === pending) mapQueues.delete(key); };
  void pending.then(done, done);
  return pending;
}

function validateRecord(value: unknown): asserts value is AiProposalRecoveryRecord {
  const record = value as AiProposalRecoveryRecord | undefined;
  if (!record || record.version !== 1 || typeof record.id !== "string" || !record.id || record.id.length > 200 ||
    typeof record.createdAt !== "string" || !Number.isFinite(Date.parse(record.createdAt)) ||
    !Array.isArray(record.snapshots) || !record.snapshots.length || record.snapshots.length > 200) throw fail("INVALID");
  for (const snapshot of record.snapshots) {
    if (!snapshot || !Array.isArray(snapshot.proposalIds) || !snapshot.proposalIds.length ||
      snapshot.proposalIds.some((id) => typeof id !== "string" || !id || id.length > 200) ||
      !MindmapDocumentSchema.safeParse(snapshot.before).success || !MindmapDocumentSchema.safeParse(snapshot.proposed).success) throw fail("INVALID");
  }
}

function recordBytes(record: AiProposalRecoveryRecord) { return new TextEncoder().encode(JSON.stringify(record)).byteLength; }

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(PROPOSAL_RECOVERY_DB, 1); } catch { reject(fail()); return; }
    let settled = false;
    const rejectOpen = () => { settled = true; reject(fail()); };
    request.onerror = request.onblocked = rejectOpen;
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("scope", "scope");
      store.createIndex("owner", "owner");
    };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, result: (value: T) => void, abort: (reason: Error) => void) => void): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    // Await a strict transaction commit before the editor may apply the proposal.
    try { tx = db.transaction(STORE, mode, mode === "readwrite" ? { durability: "strict" } : undefined); }
    catch { db.close(); reject(fail()); return; }
    let result: T;
    let reason: Error | undefined;
    const abort = (error: Error) => { reason = error; tx.abort(); };
    tx.oncomplete = () => { db.close(); resolve(result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(reason ?? fail()); };
    try { action(tx.objectStore(STORE), (value) => { result = value; }, abort); }
    catch (error) { abort(error instanceof Error ? error : fail()); }
  });
}

/** No eviction: successful acceptances remain downloadable until explicitly removed or logout. */
export function createProposalRecoveryPersistence(owner: string, mapId: string): AiProposalRecoveryPersistence {
  const scope = JSON.stringify([owner, mapId]);
  const epoch = currentEpoch(owner);
  const assertActive = () => { if (epoch !== currentEpoch(owner)) throw fail("CANCELLED"); };
  const serialized = <T>(operation: () => Promise<T>) => enqueue(scope, async () => {
    await ownerClears.get(owner);
    assertActive();
    const result = await operation();
    assertActive();
    return result;
  });
  const records = (values: StoredRecovery[]) => values.map((value) => {
    if (value.owner !== owner || value.mapId !== mapId || value.scope !== scope || value.key !== JSON.stringify([owner, mapId, value.record?.id])) throw fail("INVALID");
    validateRecord(value.record);
    return value.record;
  });
  return {
    async load() {
      assertActive();
      return serialized(async () => {
        const found = await transaction<StoredRecovery[]>("readonly", (store, result) => {
          assertActive();
          const request = store.index("scope").getAll(IDBKeyRange.only(scope));
          request.onsuccess = () => result(request.result as StoredRecovery[]);
        });
        assertActive();
        return records(found).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      });
    },
    async save(record) {
      assertActive();
      let copy: AiProposalRecoveryRecord;
      try { copy = structuredClone(record); } catch { throw fail("INVALID"); }
      validateRecord(copy);
      const bytes = recordBytes(copy);
      if (bytes > MAX_PROPOSAL_RECOVERY_BYTES) throw fail("CAPACITY");
      return serialized(() => transaction<void>("readwrite", (store, result, abort) => {
        assertActive();
        const request = store.index("scope").getAll(IDBKeyRange.only(scope));
        request.onsuccess = () => {
          try {
            assertActive();
            const existing = records(request.result as StoredRecovery[]);
            if (existing.some((entry) => entry.id === copy.id)) throw fail("EXISTS");
            if (existing.length >= MAX_PROPOSAL_RECOVERY_RECORDS ||
              existing.reduce((total, entry) => total + recordBytes(entry), bytes) > MAX_PROPOSAL_RECOVERY_BYTES) throw fail("CAPACITY");
            store.add({ key: JSON.stringify([owner, mapId, copy.id]), scope, owner, mapId, record: copy });
            result(undefined);
          } catch (error) { abort(error instanceof Error ? error : fail()); }
        };
      }));
    },
    async remove(id) {
      assertActive();
      return serialized(() => transaction<void>("readwrite", (store, result) => {
        assertActive();
        store.delete(JSON.stringify([owner, mapId, id]));
        result(undefined);
      }));
    },
  };
}

export async function clearOwnerProposalRecovery(owner: string): Promise<void> {
  ownerEpochs.set(owner, currentEpoch(owner) + 1);
  const pending = transaction<void>("readwrite", (store, result) => {
    const request = store.index("owner").openCursor(IDBKeyRange.only(owner));
    request.onsuccess = () => {
      if (request.result) { request.result.delete(); request.result.continue(); }
      else result(undefined);
    };
  });
  ownerClears.set(owner, pending);
  const done = () => { if (ownerClears.get(owner) === pending) ownerClears.delete(owner); };
  void pending.then(done, done);
  await pending;
}
