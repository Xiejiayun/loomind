import type { AiSourceTaskPersistence, AiSourceTaskSession } from "@mindmap/editor";
import { computeSourceSelectionHash, validateSourceTaskInput } from "../../../../packages/ai/src/source-task.js";

export const SOURCE_TASK_DB = "loomind-source-tasks-v1";
const STORE = "tasks";
const ownerEpochs = new Map<string, number>();
const mapQueues = new Map<string, Promise<unknown>>();
const ownerClears = new Map<string, Promise<unknown>>();
const currentEpoch = (owner: string) => ownerEpochs.get(owner) ?? 0;
const storageError = () => new Error("SOURCE_STORAGE_UNAVAILABLE");
const restoreError = () => new Error("SOURCE_TASK_RESTORE_REQUIRED");

function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const pending = (mapQueues.get(key) ?? Promise.resolve()).catch(() => undefined).then(operation);
  mapQueues.set(key, pending);
  const done = () => { if (mapQueues.get(key) === pending) mapQueues.delete(key); };
  void pending.then(done, done);
  return pending;
}

async function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(SOURCE_TASK_DB, 1); }
    catch { reject(storageError()); return; }
    let settled = false;
    const fail = () => { settled = true; reject(storageError()); };
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("owner", "owner");
    };
    request.onerror = fail;
    request.onblocked = fail;
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction | undefined;
    try {
      tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(storageError()); };
    } catch (reason) {
      try { tx?.abort(); } catch { /* The transaction may have already finished. */ }
      db.close();
      reject(reason instanceof Error && reason.message === "SOURCE_TASK_RESTORE_REQUIRED" ? reason : storageError());
    }
  });
}

async function validateSession(session: AiSourceTaskSession, mapId: string) {
  try {
    if (!session || session.task?.mapId !== mapId || typeof session.prompt !== "string" ||
      !session.prompt.trim() || session.prompt.length > 2_000) throw restoreError();
    validateSourceTaskInput(session.task, session.sourcePassages);
    if (await computeSourceSelectionHash(session.task, session.sourcePassages) !== session.task.selectionHash) throw restoreError();
  } catch { throw restoreError(); }
}

export function createSourceTaskPersistence(owner: string, mapId: string): AiSourceTaskPersistence {
  const key = JSON.stringify([owner, mapId]);
  const epoch = currentEpoch(owner);
  const assertActive = () => { if (epoch !== currentEpoch(owner)) throw restoreError(); };
  return {
    async load() {
      assertActive();
      return enqueue(key, async () => {
        await ownerClears.get(owner);
        assertActive();
        const record = await transact("readonly", (store) => store.get(key)) as
          { owner: string; mapId: string; session: AiSourceTaskSession } | undefined;
        assertActive();
        if (!record) return null;
        if (record.owner !== owner || record.mapId !== mapId) throw restoreError();
        await validateSession(record.session, mapId);
        assertActive();
        return record.session;
      });
    },
    async save(session) {
      assertActive();
      let snapshot: AiSourceTaskSession;
      try { snapshot = structuredClone(session); } catch { throw restoreError(); }
      return enqueue(key, async () => {
        await ownerClears.get(owner);
        await validateSession(snapshot, mapId);
        assertActive();
        await transact("readwrite", (store) => { assertActive(); return store.put({ key, owner, mapId, session: snapshot }); });
      });
    },
    async clear() {
      assertActive();
      return enqueue(key, async () => {
        await ownerClears.get(owner);
        await transact("readwrite", (store) => { assertActive(); return store.delete(key); });
      });
    },
  };
}

export async function clearOwnerSourceTasks(owner: string): Promise<void> {
  // Invalidate existing persistence handles before any await. A save already in
  // a write transaction precedes this deletion; one awaiting validation/open fails.
  ownerEpochs.set(owner, currentEpoch(owner) + 1);
  const pending = transact("readwrite", (store) => {
    const cursor = store.index("owner").openCursor(IDBKeyRange.only(owner));
    cursor.onsuccess = () => { if (cursor.result) { cursor.result.delete(); cursor.result.continue(); } };
    return cursor;
  });
  ownerClears.set(owner, pending);
  const done = () => { if (ownerClears.get(owner) === pending) ownerClears.delete(owner); };
  void pending.then(done, done);
  await pending;
}
