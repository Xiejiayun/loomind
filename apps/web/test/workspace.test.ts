import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTopic, getTemplate, MindmapDocumentSchema, type MindmapDocument } from "@mindmap/core";
import {
  confirmUploadCas,
  createLocalMap,
  DB_NAME,
  deleteLocal,
  deleteLocalMaps,
  detachLocalWorkspace,
  discardCorruptRecord,
  discardDraftCas,
  fingerprintDocument,
  legacyDocumentKey,
  listLocalMaps,
  loadLocal,
  loadMapState,
  META_STORE_NAME,
  metaDraftKey,
  metaSyncedKey,
  putDraftCas,
  putSyncedCas,
  removeCleanSyncedCas,
  resetDbConnectionForTest,
  saveLocal,
  STORE_NAME,
  v2DraftKey,
  v2CorruptKey,
  v2MigratedKey,
  v2SyncedKey,
} from "../src/persistence.js";
import { CloudError } from "../src/drafts/cloud.js";
import { getWebMessages } from "../src/i18n.js";
import { documentFromTopic } from "../src/outline.js";
import { MAP_ID, mapTitle, type CloudDraft, type LocalDraft } from "../src/drafts/shared.js";
import { DraftWorkspace, type SyncState } from "../src/drafts/workspace.js";

function documentWith(title: string) {
  const doc = getTemplate("blank-organic").create();
  return { ...doc, sheets: [{ ...doc.sheets[0], title }] };
}

function fixture(owner: string | null, local: LocalDraft | null = null, cloud: CloudDraft = { revision: 0, document: null }) {
  const id = owner ? "11111111-1111-4111-8111-111111111111" : null;
  const storage = {
    loadLocal: vi.fn(async () => local), saveLocal: vi.fn(async (_owner: string | null, _draft: LocalDraft, _id?: string) => {}),
    readCloud: vi.fn(async () => cloud), writeCloud: vi.fn(async (_owner: string, _id: string, revision: number, _doc: MindmapDocument) => revision + 1),
  };
  const show = vi.fn<(doc: MindmapDocument) => void>();
  const status = vi.fn<(state: SyncState) => void>();
  const warning = vi.fn<(message: string) => void>();
  return { storage, show, status, warning, id, space: new DraftWorkspace(owner, id, show, status, warning, storage) };
}

describe("local draft storage", () => {
  it("keeps the original guest record compatible and never shares documents between account keys", async () => {
    const guest = { document: documentWith("guest"), dirty: true, revision: 0 };
    const alice = { document: documentWith("alice"), dirty: true, revision: 9 };
    await saveLocal(null, guest);
    await saveLocal("alice", alice);
    expect((await loadLocal(null))?.document).toEqual(guest.document);
    expect(await loadLocal("alice")).toEqual(alice);
    expect(await loadLocal("bob")).toBeNull();
    const db = await new Promise<IDBDatabase>((resolve) => { const req = indexedDB.open("loomind-db"); req.onsuccess = () => resolve(req.result); });
    const legacy = await new Promise((resolve) => { const req = db.transaction("docs").objectStore("docs").get("active-document"); req.onsuccess = () => resolve(req.result); });
    expect(legacy).toEqual(guest.document);
    db.close();
  });
  it("keeps independent account maps and lists only the signed-in owner's maps", async () => {
    const first = "11111111-1111-4111-8111-111111111111";
    const second = "22222222-2222-4222-8222-222222222222";
    const aliceFirst = { document: documentWith("第一张"), revision: 1, dirty: false };
    const aliceSecond = { document: documentWith("第二张"), revision: 0, dirty: true };
    await saveLocal("alice", aliceFirst, first);
    await saveLocal("alice", aliceSecond, second);
    await saveLocal("bob", { ...aliceFirst, document: documentWith("Bob") }, first);
    expect(await loadLocal("alice", first)).toEqual(aliceFirst);
    expect(await loadLocal("alice", second)).toEqual(aliceSecond);
    expect((await listLocalMaps("alice")).map((map) => map.title).sort()).toEqual(["第一张", "第二张"]);
    expect((await listLocalMaps("bob")).map((map) => map.title)).toEqual(["Bob"]);
  });
});

describe("local-first workspace", () => {
  it("starts a new guest map without sample branches and preserves a returning guest's map", async () => {
    const fresh = fixture(null);
    await fresh.space.start();
    expect(fresh.show.mock.calls[0][0].sheets[0].rootTopic.children).toHaveLength(0);
    expect(fresh.show.mock.calls[0][0].theme.paletteId).toBe("workspace");
    expect(fresh.storage.saveLocal).not.toHaveBeenCalled();
    const saved = documentWith("我的导图");
    const returning = fixture(null, { document: saved, revision: 0, dirty: true });
    await returning.space.start();
    expect(returning.show).toHaveBeenCalledWith(saved);
    fresh.space.close(); returning.space.close();
  });
  it("flushes guest edits during a switch without making a cloud request", async () => {
    const { space, storage } = fixture(null);
    await space.start();
    const edited = documentWith("guest edit"); space.edit(edited); space.close();
    expect(storage.saveLocal).toHaveBeenCalledWith(null, { document: edited, revision: 0, dirty: true }, undefined);
    expect(storage.readCloud).not.toHaveBeenCalled(); expect(storage.writeCloud).not.toHaveBeenCalled();
  });

  it("restores the account draft on a new device without uploading its blank template", async () => {
    const remote = documentWith("remote");
    const { space, storage, show, id } = fixture("alice", null, { document: remote, revision: 7 });
    await space.start(); space.close();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenLastCalledWith(remote);
    expect(storage.saveLocal).toHaveBeenCalledWith("alice", { document: remote, revision: 7, dirty: false }, id);
    expect(storage.writeCloud).not.toHaveBeenCalled();
  });

  it("never exposes a sample map during a cold read, an outage or a missing response", async () => {
    const { space, storage, status, show } = fixture("alice");
    const read = Promise.withResolvers<CloudDraft>();
    storage.readCloud.mockReturnValueOnce(read.promise);
    const opening = space.start();
    await Promise.resolve();
    expect(storage.readCloud).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
    expect(space.exportCurrentJson()).toBeNull();
    read.reject(new CloudError(503, "offline"));
    await opening;
    expect(status.mock.lastCall?.[0].status).toBe("unsynced");
    await space.sync();
    expect(status.mock.lastCall?.[0].status).toBe("unsynced");
    expect(show).not.toHaveBeenCalled();
    expect(storage.saveLocal).not.toHaveBeenCalled();
    const remote = getTemplate("blank-organic").create();
    storage.readCloud.mockResolvedValueOnce({ revision: 1, document: remote });
    await space.sync();
    expect(show).toHaveBeenCalledExactlyOnceWith(remote);
    expect(status.mock.lastCall?.[0].status).toBe("synced");
    expect(storage.writeCloud).not.toHaveBeenCalled();
    space.close();
  });

  it("opens a cached account map before waiting on the cloud", async () => {
    const local = { document: documentWith("cached"), revision: 3, dirty: false };
    const { space, storage, show } = fixture("alice", local);
    const read = Promise.withResolvers<CloudDraft>();
    storage.readCloud.mockReturnValueOnce(read.promise);
    const opening = space.start();
    await Promise.resolve();
    expect(show).toHaveBeenCalledExactlyOnceWith(local.document);
    read.resolve(local);
    await opening;
    expect(show).toHaveBeenCalledOnce();
    space.close();
  });

  it("retains offline edits and retries their original revision", async () => {
    const local = { document: documentWith("offline edit"), revision: 2, dirty: true };
    const { space, storage, status, id } = fixture("alice", local, { document: documentWith("old"), revision: 2 });
    storage.readCloud.mockRejectedValueOnce(new CloudError(0, "offline"));
    await space.start(); expect(status.mock.lastCall?.[0].label).toBe("未同步");
    await space.sync(); space.close();
    expect(storage.writeCloud).toHaveBeenCalledWith("alice", id, 2, local.document);
    expect(storage.saveLocal).toHaveBeenLastCalledWith("alice", { ...local, revision: 3, dirty: false }, id);
  });

  it("retains divergent local edits until the user explicitly chooses the cloud copy", async () => {
    const local = { document: documentWith("local edit"), revision: 2, dirty: true };
    const remote = { document: documentWith("other device"), revision: 3 };
    const { space, storage, status, show, id } = fixture("alice", local, remote);
    await space.start();
    expect(status.mock.lastCall?.[0].conflict).toBe(true); expect(show).toHaveBeenLastCalledWith(local.document);
    await space.sync(); expect(storage.writeCloud).not.toHaveBeenCalled();
    await space.sync(true); space.close();
    expect(show).toHaveBeenLastCalledWith(remote.document);
    expect(storage.saveLocal).toHaveBeenLastCalledWith("alice", { ...remote, dirty: false }, id);
  });

  it("reconciles a saved copy after losing its acknowledgement", async () => {
    const doc = documentWith("same content");
    const { space, storage, id } = fixture("alice", { document: doc, revision: 0, dirty: true }, { document: structuredClone(doc), revision: 1 });
    await space.start(); space.close();
    expect(storage.writeCloud).not.toHaveBeenCalled();
    expect(storage.saveLocal).toHaveBeenCalledWith("alice", { document: doc, revision: 1, dirty: false }, id);
  });

  it("does not mark edits made during an upload as synced", async () => {
    const { space, storage, id } = fixture("alice"); await space.start();
    space.edit(documentWith("first"));
    const upload = Promise.withResolvers<number>(); storage.writeCloud.mockReturnValueOnce(upload.promise);
    const started = space.sync();
    const later = documentWith("edited during upload"); space.edit(later); upload.resolve(1); await started;
    expect(storage.saveLocal).toHaveBeenCalledWith("alice", { document: later, dirty: true, revision: 1 }, id);
    await space.sync(); space.close();
    expect(storage.writeCloud).toHaveBeenLastCalledWith("alice", id, 1, later);
  });

  it("never reopens the old account after an in-flight read resolves", async () => {
    const { space, storage, show } = fixture("alice");
    const read = Promise.withResolvers<CloudDraft>(); storage.readCloud.mockReturnValueOnce(read.promise);
    const started = space.start(); await Promise.resolve(); space.close();
    const old = documentWith("old account"); read.resolve({ revision: 1, document: old }); await started;
    expect(show).not.toHaveBeenCalledWith(old); expect(storage.writeCloud).not.toHaveBeenCalled();
  });

  it("surfaces local quota errors without claiming that a guest draft was saved", async () => {
    const { space, storage, warning } = fixture(null); await space.start();
    storage.saveLocal.mockRejectedValueOnce(new DOMException("Quota exceeded", "QuotaExceededError"));
    space.edit(documentWith("unsaved")); await space.flush();
    expect(warning.mock.lastCall?.[0]).toContain("本机保存失败"); space.close();
  });
});

async function clearDb() {
  resetDbConnectionForTest();
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

async function rawGetAll(): Promise<Array<{ key: string; value: unknown }>> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const items: Array<{ key: string; value: unknown }> = [];
      const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) { resolve(items); return; }
        items.push({ key: String(c.key), value: c.value });
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function rawPut(key: string, value: unknown): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function createV2CloudHarness(initialRev = 1, initialDoc: MindmapDocument | null = documentWith("initial")) {
  let cloudRev = initialRev;
  let cloudDoc: MindmapDocument | null = initialDoc;
  const readCloud = vi.fn(async () => ({ revision: cloudRev, document: cloudDoc ? structuredClone(cloudDoc) : null }));
  const writeCloud = vi.fn(async (_owner: string, _id: string, expectedRev: number, doc: MindmapDocument) => {
    if (expectedRev !== cloudRev) throw new CloudError(409, "conflict");
    cloudRev += 1;
    cloudDoc = structuredClone(doc);
    return cloudRev;
  });
  return {
    get state() { return { revision: cloudRev, document: cloudDoc }; },
    setCloud(rev: number, doc: MindmapDocument | null) { cloudRev = rev; cloudDoc = doc; },
    readCloud,
    writeCloud,
    storage: {
      loadLocal,
      saveLocal,
      readCloud,
      writeCloud,
      loadMapState,
      putSyncedCas,
      putDraftCas,
      confirmUploadCas,
      discardDraftCas,
      removeCleanSyncedCas,
      discardCorruptRecord,
    },
  };
}

describe("T1 v2 draft isolation, CAS, causal watermark, remote-unavailable, and rollback recovery", () => {
  beforeEach(async () => {
    await clearDb();
  });

  it("keeps the exit guard for a newer edit through a late write and a failed retry", async () => {
    const cloud = createV2CloudHarness();
    const pending = vi.fn<(value: boolean) => void>();
    const release = Promise.withResolvers<void>();
    const save = vi.fn(putDraftCas)
      .mockImplementationOnce(async (...args) => {
        await release.promise;
        return putDraftCas(...args);
      })
      .mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    const space = new DraftWorkspace("alice", crypto.randomUUID(), vi.fn(), vi.fn(), vi.fn(),
      { ...cloud.storage, putDraftCas: save }, null, "owner", pending);
    await space.start();
    expect(pending).not.toHaveBeenCalled();
    space.edit(documentWith("first"));
    const first = space.flush();
    space.edit(documentWith("newer"));
    release.resolve();
    await first;
    await space.flush();
    expect(pending.mock.calls).toEqual([[true]]);
    await space.flush();
    expect(pending.mock.calls).toEqual([[true], [false]]);
    space.close();
  });

  it("releases the exit guard on cloud acknowledgement even when the local write failed", async () => {
    const cloud = createV2CloudHarness();
    const pending = vi.fn<(value: boolean) => void>();
    const save = vi.fn(putDraftCas).mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    const space = new DraftWorkspace("alice", crypto.randomUUID(), vi.fn(), vi.fn(), vi.fn(),
      { ...cloud.storage, putDraftCas: save }, null, "owner", pending);
    await space.start();
    space.edit(documentWith("cloud copy"));
    await space.flush();
    expect(pending.mock.calls).toEqual([[true]]);
    await space.sync();
    expect(cloud.writeCloud).toHaveBeenCalledOnce();
    expect(pending.mock.calls).toEqual([[true], [false]]);
    space.close();
  });

  it.each([10, 100, 500])("reads only the selected map among %i unrelated cached maps, including encoded recovery receipts", async (count) => {
    const owner = "alice:词%", mapId = crypto.randomUUID(), writer = "writer:词%";
    const document = documentWith("pending");
    await putSyncedCas(owner, mapId, { revision: 4, document });
    const old = (await putDraftCas(owner, mapId, writer, { localGen: 1, ackedGen: 0, baseRevision: 4, document })).record!;
    await putDraftCas(owner, mapId, "resumed", { localGen: 2, ackedGen: 0, baseRevision: 4, document,
      recoveredFrom: { sourceKey: v2DraftKey(owner, mapId, writer), sourceFingerprint: `1:${old.fingerprint}` } });
    const badKey = v2DraftKey(owner, mapId, "bad");
    await rawPut(badKey, undefined);
    expect((await loadMapState(owner, mapId)).corrupts).toHaveLength(1);
    const db = await new Promise<IDBDatabase>((resolve) => { const req = indexedDB.open(DB_NAME); req.onsuccess = () => resolve(req.result); });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite"), store = tx.objectStore(STORE_NAME);
      for (let i = 0; i < count; i++) {
        const unrelated = crypto.randomUUID();
        for (const account of [owner, owner + "-other"]) {
          const source = v2DraftKey(account, unrelated, writer);
          for (const key of [v2SyncedKey(account, unrelated), source, legacyDocumentKey(account, unrelated),
            v2CorruptKey(account, unrelated, source, "invalid"), v2MigratedKey(account, source, "invalid")]) store.put({}, key);
        }
      }
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    db.close();
    const visited: string[] = [];
    const origGetAllKeys = IDBObjectStore.prototype.getAllKeys;
    const spy = vi.spyOn(IDBObjectStore.prototype, "getAllKeys").mockImplementation(function(
      this: IDBObjectStore,
      query?: IDBValidKey | IDBKeyRange | null,
      count?: number,
    ) {
      const req = origGetAllKeys.call(this, query, count);
      req.addEventListener("success", () => {
        for (const k of req.result) visited.push(String(k));
      });
      return req;
    });
    try {
      const state = await loadMapState(owner, mapId);
      expect(state.synced?.revision).toBe(4);
      expect(state.drafts.map((draft) => draft.writerId)).toEqual(["resumed"]);
      expect(state.corrupts).toHaveLength(1);
      // Three draft records, two receipts and one quarantined record; exact synced/legacy gets use exact getAll.
      expect(visited).toHaveLength(6);
      expect(visited.every((key) => key.includes(mapId))).toBe(true);
    } finally { spy.mockRestore(); }
    await putDraftCas(owner, mapId, writer, { localGen: 2, ackedGen: 0, baseRevision: 4, document });
    expect((await loadMapState(owner, mapId)).drafts.map((draft) => draft.writerId).sort()).toEqual(["resumed", writer].sort());
  });

  it("limits map listing to the owner's metadata prefix without visiting docs, other owners, or quarantines", async () => {
    const owner = "listing:词%", mapId = crypto.randomUUID();
    await putSyncedCas(owner, mapId, { revision: 1, document: documentWith("saved") });
    await putDraftCas(owner, mapId, "writer", { localGen: 1, ackedGen: 0, baseRevision: 1, document: documentWith("pending") });
    await rawPut(v2CorruptKey(owner, mapId, "source", "fingerprint"), {});
    for (let i = 0; i < 100; i++) {
      const id = crypto.randomUUID();
      await putSyncedCas("other", id, { revision: 1, document: documentWith(`other-${i}`) });
      await rawPut(legacyDocumentKey("other", id), {});
    }
    const storesRead: string[] = [];
    const visitedMetaKeys: string[] = [];
    const origGetAll = IDBObjectStore.prototype.getAll;
    const spy = vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementation(function(
      this: IDBObjectStore,
      query?: IDBValidKey | IDBKeyRange | null,
      count?: number,
    ) {
      storesRead.push(this.name);
      const req = origGetAll.call(this, query, count);
      req.addEventListener("success", () => {
        for (const item of req.result as Array<{ kind?: string; owner?: string; mapId?: string; writerId?: string }>) {
          if (item?.kind === "synced" && item.owner && item.mapId) visitedMetaKeys.push(metaSyncedKey(item.owner, item.mapId));
          else if (item?.kind === "draft" && item.owner && item.mapId && item.writerId) visitedMetaKeys.push(metaDraftKey(item.owner, item.mapId, item.writerId));
        }
      });
      return req;
    });
    try {
      expect(await listLocalMaps(owner)).toMatchObject([{ id: mapId, title: "pending", hasPendingDraft: true }]);
      expect(storesRead).toEqual([META_STORE_NAME]);
      expect(visitedMetaKeys.sort()).toEqual([metaSyncedKey(owner, mapId), metaDraftKey(owner, mapId, "writer")].sort());
    } finally { spy.mockRestore(); }
  });

  it("finds exact synced and legacy quarantine receipts after the corrupt copies are dismissed", async () => {
    const owner = "receipt:词%", mapId = crypto.randomUUID();
    await rawPut(v2SyncedKey(owner, mapId), undefined);
    await rawPut(legacyDocumentKey(owner, mapId), { document: "invalid" });
    const first = await loadMapState(owner, mapId);
    expect(first.corrupts).toHaveLength(2);
    for (const corrupt of first.corrupts) await discardCorruptRecord(corrupt.corruptKey);
    expect(await loadMapState(owner, mapId)).toEqual({ synced: null, drafts: [], corrupts: [], legacy: null });
  });

  it("deletes only the selected map's drafts and receipts while retaining quarantined recovery copies", async () => {
    const owner = "delete:词%", mapId = crypto.randomUUID(), otherId = crypto.randomUUID();
    const source = v2DraftKey(owner, mapId, "writer");
    const receipt = v2MigratedKey(owner, source, "1:fp");
    const corrupt = v2CorruptKey(owner, mapId, source, "fp");
    for (const key of [v2SyncedKey(owner, mapId), legacyDocumentKey(owner, mapId), source, receipt, corrupt,
      v2DraftKey(owner, otherId, "writer"), v2MigratedKey(owner, v2DraftKey(owner, otherId, "writer"), "1:fp")]) await rawPut(key, {});
    await listLocalMaps(owner);
    const visited: string[] = [];
    const advance = IDBCursor.prototype.continue;
    const spy = vi.spyOn(IDBCursor.prototype, "continue").mockImplementation(function(this: IDBCursor, key?: IDBValidKey) {
      visited.push(String(this.key)); advance.call(this, key);
    });
    try {
      await deleteLocal(owner, mapId);
      expect(visited.sort()).toEqual([source, receipt].sort());
    } finally { spy.mockRestore(); }
    expect((await rawGetAll()).map(({ key }) => key).sort()).toEqual([corrupt,
      v2DraftKey(owner, otherId, "writer"), v2MigratedKey(owner, v2DraftKey(owner, otherId, "writer"), "1:fp")].sort());
  });

  it("cleans a confirmed batch in one transaction without deleting other owners or unconfirmed local drafts", async () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const id of ids) await putDraftCas("alice", id, "writer", {
      localGen: 1, ackedGen: 0, baseRevision: 0, document: documentWith(id), workspaceId: null, access: "owner",
    });
    await putSyncedCas("bob", ids[0], { revision: 2, document: documentWith("Bob"), workspaceId: null, access: "owner" });
    const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
    try {
      await deleteLocalMaps("alice", ids.slice(0, 2));
      expect(transactions).toHaveBeenCalledTimes(1);
    } finally { transactions.mockRestore(); }
    expect((await listLocalMaps("alice")).map((item) => item.id)).toEqual([ids[2]]);
    expect((await listLocalMaps("bob")).map((item) => item.id)).toEqual([ids[0]]);
    expect((await loadMapState("alice", ids[1])).drafts).toEqual([]);
  });

  it("skips absent keys when purging a large cloud batch, preserving unrelated receipts and recovery copies", async () => {
    const owner = "batch:词%";
    const ids = Array.from({ length: 201 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    const source = v2DraftKey(owner, ids[0], "writer:1");
    const recovered = v2CorruptKey(owner, ids[0], source, "fp");
    const skipped = v2DraftKey(owner, ids[100], "writer:1");
    const retained = [skipped, v2MigratedKey(owner, skipped, "1:fp"), recovered, v2SyncedKey("other", ids[0])];
    const removed = [source, v2DraftKey(owner, ids[0], "writer:2"), v2MigratedKey(owner, source, "1:fp"),
      v2SyncedKey(owner, ids[200]), legacyDocumentKey(owner, ids[200]), v2MigratedKey(owner, legacyDocumentKey(owner, ids[200]), "2:fp")];
    for (const key of [...retained, ...removed]) await rawPut(key, {});
    await listLocalMaps(owner);
    const deletes = vi.spyOn(IDBObjectStore.prototype, "delete");
    try {
      await deleteLocalMaps(owner, ids.filter((id) => id !== ids[100]).reverse());
      expect(deletes.mock.calls.length).toBeLessThanOrEqual(removed.length * 2);
    } finally { deletes.mockRestore(); }
    expect((await rawGetAll()).map(({ key }) => key).sort()).toEqual(retained.sort());
  });

  it("detaches only matching local workspace records for the specified owner", async () => {
    const owner = "alice", otherOwner = "bob";
    const deletedSpace = crypto.randomUUID(), keptSpace = crypto.randomUUID();
    const syncedId = crypto.randomUUID(), draftId = crypto.randomUUID(), otherSpaceMapId = crypto.randomUUID(), bobMapId = crypto.randomUUID();
    const doc = documentWith("Workspace map");
    await putSyncedCas(owner, syncedId, { revision: 2, document: doc, workspaceId: deletedSpace, access: "owner" });
    await putDraftCas(owner, draftId, "writer-1", { localGen: 1, ackedGen: 0, baseRevision: 0, document: doc, workspaceId: deletedSpace, access: "owner" });
    await putSyncedCas(owner, otherSpaceMapId, { revision: 1, document: doc, workspaceId: keptSpace, access: "owner" });
    await putSyncedCas(otherOwner, bobMapId, { revision: 1, document: doc, workspaceId: deletedSpace, access: "owner" });

    await detachLocalWorkspace(owner, deletedSpace);

    expect((await loadLocal(owner, syncedId))?.workspaceId).toBeNull();
    expect((await loadLocal(owner, draftId))?.workspaceId).toBeNull();
    expect((await loadLocal(owner, otherSpaceMapId))?.workspaceId).toBe(keptSpace);
    expect((await loadLocal(otherOwner, bobMapId))?.workspaceId).toBe(deletedSpace);
  });

  it("recognizes unchanged pre-handoff outlines but never treats a divergent local branch as a saved seed", async () => {
    const owner = "alice", mapId = crypto.randomUUID();
    const seed = documentWith("Outline");
    seed.sheets[0].rootTopic.children = [createTopic("branch", "Original branch")];
    const saved = structuredClone(seed);
    saved.sheets[0].rootTopic.children[0].children.push(createTopic("detail", "New detail"));
    const scope = { schema: 2, kind: "draft", owner, mapId, writerId: "previous", localGen: 1, ackedGen: 0, baseRevision: 0, updatedAt: 1 };
    const key = v2DraftKey(owner, mapId, scope.writerId);
    await rawPut(key, { ...scope, document: seed });
    await putSyncedCas(owner, mapId, { revision: 3, document: saved });
    expect(await loadLocal(owner, mapId)).toMatchObject({ dirty: false, revision: 3, document: saved });
    seed.sheets[0].rootTopic.children[0].subtitle = "Local-only edit";
    await rawPut(key, { ...scope, document: seed });
    expect(await loadLocal(owner, mapId)).toMatchObject({ dirty: true, revision: 0, document: seed });
  });

  it("reopens an AI-renamed map instead of reviving its already published creation prompt", async () => {
    const owner = "alice", mapId = crypto.randomUUID();
    const seed = documentFromTopic("Analyze the market");
    const saved = structuredClone(seed);
    saved.sheets[0].rootTopic = createTopic(seed.sheets[0].rootTopic.id, "Market analysis", { children: [createTopic("branch", "Competitors")] });
    await saveLocal(owner, { document: seed, dirty: true, revision: 0 }, mapId);
    const cloud = createV2CloudHarness(3, saved);
    const readRevision = vi.fn(async () => ({ revision: 1, document: structuredClone(seed) }));
    const storage = { ...cloud.storage, readRevision };
    const show = vi.fn(), status = vi.fn();
    for (let visit = 0; visit < 2; visit++) {
      const workspace = new DraftWorkspace(owner, mapId, show, status, vi.fn(), storage);
      try {
        await workspace.start();
        expect(status.mock.lastCall?.[0].status).toBe("synced");
        expect(show).toHaveBeenLastCalledWith(saved);
        expect(await loadLocal(owner, mapId)).toMatchObject({ dirty: false, revision: 3, document: saved });
      } finally { workspace.close(); }
    }
    expect(readRevision).toHaveBeenCalledExactlyOnceWith(owner, mapId, 1);
    expect(cloud.writeCloud).not.toHaveBeenCalled();
  });

  it.each(["divergent", "pruned", "edited while checking"])("preserves local work when verifying an old creation draft: %s", async (scenario) => {
    const owner = "alice", mapId = crypto.randomUUID();
    const seed = documentFromTopic("Research prompt");
    const local = structuredClone(seed);
    if (scenario === "divergent") local.sheets[0].rootTopic.note = { format: "markdown", text: "Unpublished note" };
    await saveLocal(owner, { document: local, dirty: true, revision: 0 }, mapId);
    const cloud = createV2CloudHarness(3, documentWith("Generated map"));
    const checking = Promise.withResolvers<void>();
    const history = Promise.withResolvers<{ revision: number; document: MindmapDocument }>();
    const readRevision = vi.fn(() => { checking.resolve(); return history.promise; });
    const status = vi.fn();
    const workspace = new DraftWorkspace(owner, mapId, vi.fn(), status, vi.fn(), { ...cloud.storage, readRevision });
    try {
      const opening = workspace.start();
      await Promise.race([checking.promise, opening]);
      expect(readRevision).toHaveBeenCalledExactlyOnceWith(owner, mapId, 1);
      const expected = scenario === "edited while checking" ? documentWith("Typed before history arrived") : local;
      if (scenario === "edited while checking") workspace.edit(expected);
      if (scenario === "pruned") history.reject(new CloudError(404, "Missing revision"));
      else history.resolve({ revision: 1, document: seed });
      await opening;
      expect(status.mock.lastCall?.[0].status).toBe("conflict");
      expect(JSON.parse(workspace.exportCurrentJson()!)).toEqual(expected);
      expect(cloud.writeCloud).not.toHaveBeenCalled();
      await workspace.flush();
      expect(await loadLocal(owner, mapId)).toMatchObject({ dirty: true, document: expected });
    } finally { workspace.close(); }
  });

  it("keeps edits made to the reopened map while its recovery receipt is committing", async () => {
    const owner = "alice", mapId = crypto.randomUUID();
    const seed = documentFromTopic("Creation prompt"), saved = documentWith("Generated map");
    await saveLocal(owner, { document: seed, dirty: true, revision: 0 }, mapId);
    const cloud = createV2CloudHarness(2, saved);
    const committing = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
    const show = vi.fn();
    const workspace = new DraftWorkspace(owner, mapId, show, vi.fn(), vi.fn(), {
      ...cloud.storage,
      readRevision: async () => ({ revision: 1, document: seed }),
      async confirmUploadCas(...args) { committing.resolve(); await finish.promise; return confirmUploadCas(...args); },
    });
    try {
      const opening = workspace.start();
      await Promise.race([opening, committing.promise]);
      expect(show).toHaveBeenLastCalledWith(saved);
      const edited = structuredClone(saved);
      edited.sheets[0].rootTopic.children.push(createTopic("local-child", "Keep this offline edit"));
      workspace.edit(edited);
      cloud.writeCloud.mockRejectedValueOnce(new CloudError(0, "offline"));
      finish.resolve();
      await opening;
      await workspace.flush();
      expect(await loadLocal(owner, mapId)).toMatchObject({ dirty: true, revision: 2, document: edited });
      expect(cloud.state.document).toEqual(saved);
    } finally { finish.resolve(); workspace.close(); }
  });

  it("reopens the imported document rather than the blank creation draft after a successful save", async () => {
    const owner = "alice";
    const mapId = await createLocalMap(owner, documentFromTopic("Untitled"), null);
    const cloud = createV2CloudHarness(0, null);
    const editor = new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), vi.fn(), cloud.storage);
    const imported = documentWith("Imported workbook");
    try {
      await editor.start();
      expect((await loadMapState(owner, mapId)).drafts).toEqual([]);
      editor.edit(imported);
      await editor.flush();
      await editor.sync();
      expect(cloud.state.document).toEqual(imported);
    } finally { editor.close(); }

    const shown = vi.fn();
    const status = vi.fn();
    const reopened = new DraftWorkspace(owner, mapId, shown, status, vi.fn(), cloud.storage);
    try {
      await reopened.start();
      expect(shown).toHaveBeenLastCalledWith(imported);
      expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ status: "synced", otherDraftCount: 0 }));
      expect(cloud.writeCloud).toHaveBeenCalledTimes(2);
    } finally { reopened.close(); }
  });

  it("keeps a new map offline until a real draft replaces it and preserves other tabs' edits", async () => {
    const owner = "alice";
    const workspaceId = crypto.randomUUID();
    const blank = documentFromTopic("Untitled");
    const mapId = await createLocalMap(owner, blank, workspaceId);
    const cloud = createV2CloudHarness(0, null);
    const offline = new CloudError(0, "offline");
    cloud.readCloud.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    const openEditor = () => new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), vi.fn(), cloud.storage, workspaceId);
    const first = openEditor();
    try {
      await first.start();
      await first.flush();
      expect(first.getOtherDrafts()).toHaveLength(0);
    } finally { first.close(); }
    expect(await loadLocal(owner, mapId)).toMatchObject({ document: blank, dirty: true, workspaceId });

    const editor = openEditor();
    try {
      await editor.start();
      const imported = documentWith("Imported while offline");
      editor.edit(imported);
      await editor.flush();
      expect((await loadMapState(owner, mapId)).drafts).toMatchObject([{ writerId: editor.writerId, document: imported }]);
      const other = documentWith("Other tab's pending changes");
      await putDraftCas(owner, mapId, "other-tab", { localGen: 1, ackedGen: 0, baseRevision: 0, document: other });
      await editor.sync();
      const state = await loadMapState(owner, mapId);
      expect(state.synced).toMatchObject({ document: imported, workspaceId });
      expect(state.drafts).toMatchObject([{ writerId: "other-tab", document: other }]);
    } finally { editor.close(); }
  });

  it("keeps the JSON draft and warns when only its collaboration history exceeds the local quota", async () => {
    const owner = "alice";
    const mapId = crypto.randomUUID();
    const cloud = createV2CloudHarness();
    const warning = vi.fn();
    const workspace = new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), warning, {
      ...cloud.storage,
      captureHistory: () => ({ room: crypto.randomUUID(), snapshot: new Uint8Array([1]) }),
      async putDraftCas(owner, mapId, writer, input) {
        if (input.history) throw new DOMException("Quota exceeded", "QuotaExceededError");
        return putDraftCas(owner, mapId, writer, input);
      },
    });
    try {
      await workspace.start();
      const edited = documentWith("pending local changes");
      workspace.edit(edited);
      await workspace.flush();
      const { drafts } = await loadMapState(owner, mapId);
      expect(drafts).toHaveLength(1);
      expect(drafts[0].document).toEqual(edited);
      expect(drafts[0].history).toBeUndefined();
      expect(warning).toHaveBeenLastCalledWith(getWebMessages().sync.localHistorySaveError);
    } finally { workspace.close(); }
  });

  it("retires only the recovered generation after a durable handoff and leaves the original record intact", async () => {
    const owner = "alice", mapId = crypto.randomUUID(), writer = crypto.randomUUID();
    const original = { localGen: 1, ackedGen: 0, baseRevision: 1, document: documentWith("original") };
    const { record } = await putDraftCas(owner, mapId, writer, original);
    const cloud = createV2CloudHarness();
    cloud.readCloud.mockRejectedValueOnce(new CloudError(0, "offline"));
    const save = vi.fn(putDraftCas).mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    const resumed = new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), vi.fn(), { ...cloud.storage, putDraftCas: save });
    try {
      await resumed.start();
      const continued = documentWith("continued");
      resumed.edit(continued);
      await resumed.flush();
      expect((await loadMapState(owner, mapId)).drafts).toEqual([record]);
      await resumed.flush();
      expect((await loadMapState(owner, mapId)).drafts.map((draft) => draft.writerId)).toEqual([resumed.writerId]);
      await resumed.sync();
      expect((await loadLocal(owner, mapId))?.document).toEqual(continued);
      expect(await listLocalMaps(owner)).toMatchObject([{ title: "continued", hasPendingDraft: false }]);
      expect((await rawGetAll()).find(({ key }) => key === v2DraftKey(owner, mapId, writer))?.value).toEqual(record);
      expect(await removeCleanSyncedCas(owner, mapId)).toEqual({ removed: true });
      expect(await loadLocal(owner, mapId)).toBeNull();

      const different = documentWith("another tab's change");
      await putDraftCas(owner, mapId, writer, { ...original, document: different });
      expect((await loadLocal(owner, mapId))?.document).toEqual(different);
      await putDraftCas(owner, mapId, writer, { ...original, localGen: 2 });
      expect((await loadMapState(owner, mapId)).drafts).toMatchObject([{ writerId: writer, localGen: 2, document: original.document }]);
      expect(await removeCleanSyncedCas(owner, mapId)).toEqual({ removed: false, reason: "has_pending_drafts" });
    } finally { resumed.close(); }
  });

  it("isolates two tabs sharing real fake-indexeddb so winner writeback never overwrites loser draft (before or after 409) and reload recovers it", async () => {
    const owner = "alice";
    const mapId = "11111111-1111-4111-8111-111111111111";
    const cloud = createV2CloudHarness(1, documentWith("v1"));

    const tabA = new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), vi.fn(), cloud.storage);
    const tabB = new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), vi.fn(), cloud.storage);
    await tabA.start();
    await tabB.start();

    const docA = documentWith("tab-A-wins");
    const docB = documentWith("tab-B-divergent");
    tabA.edit(docA);
    tabB.edit(docB);
    await tabA.flush();
    await tabB.flush();

    // Winner tabA syncs first (rev 1 -> 2), writing v2:synced and clearing ONLY tabA's draft
    await tabA.sync();
    expect(cloud.state.revision).toBe(2);

    // Verify tabB's draft is STILL intact in IDB before tabB even hits 409
    const midState = await loadMapState(owner, mapId);
    expect(midState.synced?.revision).toBe(2);
    expect(midState.drafts).toHaveLength(1);
    expect(midState.drafts[0].writerId).toBe(tabB.writerId);
    expect(midState.drafts[0].document).toEqual(docB);

    // Now tabB attempts sync -> hits 409 -> its draft MUST still be intact
    const tabBStatuses: SyncState[] = [];
    const tabB2Status = vi.fn((s: SyncState) => tabBStatuses.push(s));
    void tabB2Status;
    await tabB.sync();
    const after409 = await loadMapState(owner, mapId);
    expect(after409.drafts.some((d) => d.writerId === tabB.writerId && d.document.sheets[0].title === "tab-B-divergent")).toBe(true);

    tabA.close();
    tabB.close();

    // Fresh reload (tabC with new writerId) recovers tabB's divergent draft intact without deleting tabB's key
    const shownC = vi.fn();
    const tabC = new DraftWorkspace(owner, mapId, shownC, vi.fn(), vi.fn(), cloud.storage);
    await tabC.start();
    expect(shownC).toHaveBeenCalledWith(docB);
    expect(tabC.getOtherDrafts().length).toBeGreaterThanOrEqual(1);
    tabC.close();
  });

  it("advances causal watermark/baseRevision on gen1->r2 ack while preserving gen2 dirty content, prevents late flush regressions, and survives reload", async () => {
    const owner = "alice";
    const mapId = "22222222-2222-4222-8222-222222222222";
    const cloud = createV2CloudHarness(1, documentWith("v1"));
    const statuses: SyncState[] = [];
    const ws = new DraftWorkspace(owner, mapId, vi.fn(), (s) => statuses.push(s), vi.fn(), cloud.storage);
    await ws.start();

    // gen1 edit
    const gen1Doc = documentWith("gen1");
    ws.edit(gen1Doc);
    await ws.flush();

    // Start upload of gen1 (rev 1 -> 2), pause before server responds
    const upload1 = Promise.withResolvers<number>();
    cloud.writeCloud.mockReturnValueOnce(upload1.promise);
    const sync1 = ws.sync();

    // gen2 edit arrives AND flushes to IDB BEFORE gen1->r2 ack arrives!
    const gen2Doc = documentWith("gen2-newer");
    ws.edit(gen2Doc);
    await ws.flush();

    // Verify intermediate persisted state before ack: gen2 has baseRevision=1, ackedGen=0
    const beforeAck = await loadMapState(owner, mapId);
    expect(beforeAck.drafts).toHaveLength(1);
    expect(beforeAck.drafts[0].localGen).toBe(2);
    expect(beforeAck.drafts[0].baseRevision).toBe(1);
    expect(beforeAck.drafts[0].document).toEqual(gen2Doc);

    // Resolve gen1 -> r2
    cloud.setCloud(2, gen1Doc);
    upload1.resolve(2);
    await sync1;

    // Assert intermediate persisted state AFTER gen1->r2 ack:
    // v2:synced is r2, AND gen2 draft is preserved with baseRevision=2, ackedGen=1, content=gen2Doc!
    const afterAck = await loadMapState(owner, mapId);
    expect(afterAck.synced?.revision).toBe(2);
    expect(afterAck.drafts).toHaveLength(1);
    expect(afterAck.drafts[0].localGen).toBe(2);
    expect(afterAck.drafts[0].ackedGen).toBe(1);
    expect(afterAck.drafts[0].baseRevision).toBe(2);
    expect(afterAck.drafts[0].document).toEqual(gen2Doc);
    expect(statuses.at(-1)?.status).toBe("pending");

    // Late gen2(base=1) flush must NOT regress baseRevision back to 1
    const lateBaseFlush = await putDraftCas(owner, mapId, ws.writerId, {
      localGen: 2,
      ackedGen: 0,
      baseRevision: 1,
      document: gen2Doc,
    });
    expect(lateBaseFlush.written).toBe(true);
    expect(lateBaseFlush.record?.baseRevision).toBe(2);
    expect(lateBaseFlush.record?.ackedGen).toBe(1);

    // Late gen1 flush must be rejected (cannot overwrite gen2 or resurrect acked gen1)
    const lateGen1Flush = await putDraftCas(owner, mapId, ws.writerId, {
      localGen: 1,
      ackedGen: 0,
      baseRevision: 1,
      document: gen1Doc,
    });
    expect(lateGen1Flush.written).toBe(false);

    // Simulate reload/restart before gen2 syncs -> new DraftWorkspace recovers gen2 at baseRevision=2 and syncs to r3 without 409!
    ws.close();
    const reloadedStatuses: SyncState[] = [];
    const reloaded = new DraftWorkspace(owner, mapId, vi.fn(), (s) => reloadedStatuses.push(s), vi.fn(), cloud.storage);
    await reloaded.start();
    expect(cloud.state.revision).toBe(3);
    expect(cloud.state.document).toEqual(gen2Doc);
    expect(reloadedStatuses.at(-1)?.status).toBe("synced");

    // Out-of-order r2 ack after r3 must NOT regress v2:synced
    const ooo = await putSyncedCas(owner, mapId, { revision: 2, document: gen1Doc });
    expect(ooo.updated).toBe(false);
    expect(ooo.current.revision).toBe(3);

    // Late gen1 flush after draft cleared must not resurrect when ackedGen >= localGen
    const resurrect = await putDraftCas(owner, mapId, reloaded.writerId, {
      localGen: 1,
      ackedGen: 1,
      baseRevision: 2,
      document: gen1Doc,
    });
    expect(resurrect.written).toBe(false);
    reloaded.close();
  });

  it("aborts explicit discardDraftCas when another tab updated the draft", async () => {
    const owner = "alice";
    const mapId = "33333333-3333-4333-8333-333333333333";
    const writer = "writer-active";
    const doc1 = documentWith("v1");
    const doc2 = documentWith("v2-updated");
    await putDraftCas(owner, mapId, writer, { localGen: 1, ackedGen: 0, baseRevision: 1, document: doc1 });
    const fp1 = fingerprintDocument(doc1);

    // Active tab updates to gen 2 before user clicks discard
    await putDraftCas(owner, mapId, writer, { localGen: 2, ackedGen: 0, baseRevision: 1, document: doc2 });

    const res = await discardDraftCas(owner, mapId, writer, 1, fp1);
    expect(res.deleted).toBe(false);
    if (!res.deleted) expect(res.reason).toBe("changed");

    // Exact CAS succeeds
    const ok = await discardDraftCas(owner, mapId, writer, 2, fingerprintDocument(doc2));
    expect(ok.deleted).toBe(true);
  });

  it("handles remote_unavailable for both clean and dirty caches without false synced or 409 loop, and distinguishes offline", async () => {
    const owner = "alice";
    const mapId = "44444444-4444-4444-8444-444444444444";
    const cleanDoc = documentWith("cached-v3");
    await putSyncedCas(owner, mapId, { revision: 3, document: cleanDoc });

    // Cloud returns { revision: 0, document: null } (deleted or access revoked)
    const cloud = createV2CloudHarness(0, null);
    const statuses: SyncState[] = [];
    const wsClean = new DraftWorkspace(owner, mapId, vi.fn(), (s) => statuses.push(s), vi.fn(), cloud.storage);
    await wsClean.start();
    expect(statuses.at(-1)?.status).toBe("remote_unavailable");
    expect(statuses.at(-1)?.remoteUnavailable).toBe(true);
    expect(cloud.writeCloud).not.toHaveBeenCalled();

    // Clean cache is NOT auto-deleted
    const stillThere = await loadMapState(owner, mapId);
    expect(stillThere.synced?.document).toEqual(cleanDoc);

    // Save as new map creates fresh UUID at revision 0
    const newId = await wsClean.saveAsNewMap();
    expect(newId).toBeTruthy();
    expect(newId).not.toBe(mapId);
    const newMapState = await loadMapState(owner, newId!);
    expect(newMapState.drafts[0].baseRevision).toBe(0);
    expect(newMapState.drafts[0].document).toEqual(cleanDoc);

    // Dirty cache on remote_unavailable breaks 409 loop & refuses removeCleanCache
    wsClean.edit(documentWith("dirty-on-unavailable"));
    await wsClean.flush();
    const removeBlocked = await wsClean.removeCleanCache();
    expect(removeBlocked).toEqual({ removed: false, reason: "has_pending_drafts" });
    wsClean.close();

    // Offline network error must NOT be treated as remote_unavailable
    const offlineStatuses: SyncState[] = [];
    cloud.readCloud.mockRejectedValueOnce(new CloudError(0, "offline"));
    const wsOffline = new DraftWorkspace(owner, mapId, vi.fn(), (s) => offlineStatuses.push(s), vi.fn(), cloud.storage);
    await wsOffline.start();
    expect(offlineStatuses.at(-1)?.status).toBe("unsynced");
    expect(offlineStatuses.at(-1)?.remoteUnavailable).toBeFalsy();
    wsOffline.close();
  });

  it("continues into cloud sync after falling back from a corrupted local Loro history snapshot", async () => {
    const owner = "alice";
    const mapId = "55555555-5555-4555-8555-555555555555";
    const baseDoc = documentWith("base-v1");
    const editedDoc = documentWith("edited-with-corrupt-history");
    await putDraftCas(owner, mapId, "old-writer", {
      localGen: 1,
      ackedGen: 0,
      baseRevision: 1,
      document: editedDoc,
      history: { room: crypto.randomUUID(), snapshot: new Uint8Array([0xff, 0x00, 0xde, 0xad]) },
    });

    // Case 1: Cloud is still at rev 1 -> fallback recovers local JSON and syncs to rev 2 cleanly.
    const cloudSame = createV2CloudHarness(1, baseDoc);
    const sameStatuses: SyncState[] = [];
    const sameErrors: string[] = [];
    const showSame = vi.fn((_doc, history) => {
      if (history) throw new CloudError(502, "corrupt local snapshot");
    });
    const wsSame = new DraftWorkspace(owner, mapId, showSame, (s) => sameStatuses.push(s), (m) => sameErrors.push(m), cloudSame.storage);
    await wsSame.start();
    expect(showSame).toHaveBeenCalledTimes(2);
    expect(sameErrors).toEqual(["corrupt local snapshot"]);
    expect(cloudSame.state.revision).toBe(2);
    expect(cloudSame.state.document).toEqual(editedDoc);
    expect(sameStatuses.at(-1)?.status).toBe("synced");
    wsSame.close();

    // Case 2: Cloud moved ahead to rev 2 -> fallback detects conflict instead of stalling in connecting.
    const conflictMapId = "66666666-6666-4666-8666-666666666666";
    await putDraftCas(owner, conflictMapId, "old-writer", {
      localGen: 1,
      ackedGen: 0,
      baseRevision: 1,
      document: editedDoc,
      history: { room: crypto.randomUUID(), snapshot: new Uint8Array([0x01, 0x02]) },
    });
    const cloudAhead = createV2CloudHarness(2, documentWith("cloud-v2"));
    const conflictStatuses: SyncState[] = [];
    const conflictErrors: string[] = [];
    const showConflict = vi.fn((_doc, history) => {
      if (history) throw new CloudError(502, "corrupt local snapshot");
    });
    const wsConflict = new DraftWorkspace(owner, conflictMapId, showConflict, (s) => conflictStatuses.push(s), (m) => conflictErrors.push(m), cloudAhead.storage);
    await wsConflict.start();
    expect(conflictErrors).toEqual(["corrupt local snapshot"]);
    expect(conflictStatuses.at(-1)?.status).toBe("conflict");
    expect(cloudAhead.writeCloud).not.toHaveBeenCalled();
    wsConflict.close();
  });

  it("quarantines corrupt local records into v2:corrupt with raw JSON export and idempotent migration", async () => {
    const owner = "alice";
    const mapId = "55555555-5555-4555-8555-555555555555";
    const corruptRaw = { revision: 2, dirty: true, document: { format: "mindmap-document", version: 999, broken: true } };
    await rawPut(`google:${owner}:${mapId}`, corruptRaw);

    const cloud = createV2CloudHarness(0, null);
    const ws = new DraftWorkspace(owner, mapId, vi.fn(), vi.fn(), vi.fn(), cloud.storage);
    await ws.start();

    expect(ws.getCorruptRecords()).toHaveLength(1);
    const exported = ws.exportCorruptRecordJson(ws.getCorruptRecords()[0].corruptKey);
    expect(exported).toContain('"broken": true');

    // Reloading again must NOT duplicate corrupt record (idempotent v2:migrated marker)
    const state2 = await loadMapState(owner, mapId);
    expect(state2.corrupts).toHaveLength(1);

    // Explicit discard removes quarantined record and does not resurrect on reload
    await ws.discardCorrupt(ws.getCorruptRecords()[0].corruptKey);
    const state3 = await loadMapState(owner, mapId);
    expect(state3.corrupts).toHaveLength(0);
    ws.close();
  });

  it("rollback verification: legacy 7fc979c reader ignores v2:* safely AND standalone read-only script exports all records with zero writes", async () => {
    const owner = "alice";
    const mapId = "66666666-6666-4666-8666-666666666666";
    const legacyDoc = documentWith("legacy-map");
    const syncedDoc = documentWith("v2-synced-map");
    const draftDoc = documentWith("v2-draft-map");

    // Populate mixed IndexedDB with legacy + v2:synced + v2:draft + v2:corrupt + v2:migrated
    await rawPut(`google:${owner}:${mapId}`, { document: legacyDoc, revision: 1, dirty: false });
    await putSyncedCas(owner, mapId, { revision: 2, document: syncedDoc });
    await putDraftCas(owner, mapId, "writer-rollback", { localGen: 1, ackedGen: 0, baseRevision: 2, document: draftDoc });
    await rawPut(`google:${owner}:77777777-7777-4777-8777-777777777777`, { revision: 1, dirty: true, document: { bad: true } });
    await loadMapState(owner, "77777777-7777-4777-8777-777777777777"); // creates v2:corrupt + v2:migrated

    const snapshotBefore = await rawGetAll();

    // 1. Simulate main@7fc979c legacy listLocalMaps reader directly against mixed DB
    const legacyListed = await (async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        return await new Promise<Array<{ id: string; title: string }>>((resolve, reject) => {
          const store = db.transaction(STORE_NAME).objectStore(STORE_NAME);
          const maps: Array<{ id: string; title: string }> = [];
          const request = store.openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) { resolve(maps); return; }
            const key = String(cursor.key);
            const id = key.startsWith(`google:${owner}:`) ? key.slice(`google:${owner}:`.length) : "";
            if (MAP_ID.test(id) && (!cursor.value?.access || cursor.value.access === "owner")) {
              const parsed = MindmapDocumentSchema.safeParse(cursor.value?.document);
              if (parsed.success) maps.push({ id, title: mapTitle(parsed.data) });
            }
            cursor.continue();
          };
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    })();

    // Legacy reader does not crash and ONLY sees the valid legacy google:* map — NEVER any v2:* record
    expect(legacyListed).toEqual([{ id: mapId, title: "legacy-map" }]);

    // 2. Execute standalone zero-dependency read-only script from disk (no T1 app/UI imports)
    const scriptPath = fileURLToPath(new URL("../../../docs/recovery/loomind-idb-readonly-recovery.js", import.meta.url));
    const scriptSource = readFileSync(scriptPath, "utf8");
    const sandboxGlobal: Record<string, unknown> = { indexedDB };
    new Function("window", "globalThis", scriptSource)(sandboxGlobal, sandboxGlobal);
    const recoverFn = sandboxGlobal.__loomindReadOnlyRecover as (opts?: Record<string, unknown>) => Promise<{
      schema: string;
      counts: { draft: number; synced: number; corrupt: number; migrated: number; legacy: number };
      records: {
        draft: Array<{ key: string; value: { document: MindmapDocument } }>;
        synced: Array<{ key: string; value: { document: MindmapDocument } }>;
        corrupt: Array<{ key: string; value: { raw: unknown } }>;
        migrated: Array<{ key: string; value: unknown }>;
        legacy: Array<{ key: string; value: unknown }>;
      };
    }>;

    // Spy on IDBDatabase.prototype.transaction to guarantee ONLY "readonly" mode is ever used
    const txModes: string[] = [];
    const origTx = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      txModes.push(mode ?? "readonly");
      return origTx.call(this, storeNames, mode, options);
    };
    let dump;
    try {
      dump = await recoverFn({ autoDownload: false, indexedDB });
    } finally {
      IDBDatabase.prototype.transaction = origTx;
    }

    expect(txModes.length).toBeGreaterThan(0);
    expect(txModes.every((m) => m === "readonly")).toBe(true);
    expect(dump.schema).toBe("loomind-readonly-recovery-v1");
    expect(dump.counts.draft).toBe(1);
    expect(dump.counts.synced).toBe(1);
    expect(dump.counts.corrupt).toBe(1);
    expect(dump.counts.migrated).toBe(1);
    expect(dump.counts.legacy).toBe(2);
    expect(dump.records.draft[0].key).toBe(v2DraftKey(owner, mapId, "writer-rollback"));
    expect(dump.records.draft[0].value.document).toEqual(draftDoc);
    expect(dump.records.synced[0].key).toBe(v2SyncedKey(owner, mapId));
    expect(dump.records.corrupt[0].value.raw).toEqual({ revision: 1, dirty: true, document: { bad: true } });

    // IndexedDB is 100% unchanged (zero writes, zero deletes)
    const snapshotAfter = await rawGetAll();
    expect(snapshotAfter).toEqual(snapshotBefore);
  });
});

describe("CRDT remote sync, 409 auto-reconcile, and conflict resolution", () => {
  beforeEach(async () => {
    await clearDb();
  });

  it("accepts remote CRDT updates on a clean tab without marking dirty, writing cloud, or remounting editor", async () => {
    const owner = "alice";
    const mapId = "88888888-8888-4888-8888-888888888888";
    const v1 = documentWith("v1");
    const v2 = documentWith("v2-from-peer");
    const cloud = createV2CloudHarness(1, v1);
    const shown = vi.fn();
    const statuses: SyncState[] = [];

    const tabB = new DraftWorkspace(owner, mapId, shown, (s) => statuses.push(s), vi.fn(), cloud.storage);
    await tabB.start();
    const initialShowCalls = shown.mock.calls.length;

    // Peer edits and broadcasts CRDT delta to Tab B
    tabB.acceptRemoteDocument(v2);
    expect(cloud.writeCloud).not.toHaveBeenCalled();

    // Peer uploads v2 to cloud -> Tab B refreshes cleanly without remounting (`show` not called again)
    cloud.setCloud(2, v2);
    await tabB.sync();
    expect(cloud.writeCloud).not.toHaveBeenCalled();
    expect(shown.mock.calls.length).toBe(initialShowCalls);
    expect(statuses.at(-1)?.status).toBe("synced");

    const state = await loadMapState(owner, mapId);
    expect(state.synced?.revision).toBe(2);
    expect(state.drafts).toHaveLength(0);
    tabB.close();
  });

  it("auto-rebases local edits made after accepting a remote CRDT update without triggering false 409 conflict", async () => {
    const owner = "alice";
    const mapId = "99999999-9999-4999-8999-999999999999";
    const v1 = documentWith("v1");
    const peerDoc = documentWith("peer-crdt-update");
    const localAfterPeer = documentWith("peer-crdt-plus-local");
    const cloud = createV2CloudHarness(1, v1);
    const statuses: SyncState[] = [];

    const tabB = new DraftWorkspace(owner, mapId, vi.fn(), (s) => statuses.push(s), vi.fn(), cloud.storage);
    await tabB.start();

    // Tab B receives peer CRDT update BEFORE peer finishes uploading rev 2
    tabB.acceptRemoteDocument(peerDoc);
    // User edits Tab B on top of peerDoc
    tabB.edit(localAfterPeer);
    // Peer finishes uploading peerDoc as rev 2
    cloud.setCloud(2, peerDoc);

    // Tab B syncs -> recognizes cloud rev 2 matches accepted CRDT ancestor -> rebases and uploads rev 3
    await tabB.sync();
    expect(cloud.state.revision).toBe(3);
    expect(cloud.state.document).toEqual(localAfterPeer);
    expect(statuses.at(-1)?.status).toBe("synced");
    expect(statuses.at(-1)?.conflict).toBeFalsy();
    tabB.close();
  });

  it("auto-reconciles PUT 409 when cloud already holds an identical document instead of entering conflict", async () => {
    const owner = "alice";
    const mapId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const v1 = documentWith("v1");
    const converged = documentWith("crdt-converged");
    const cloud = createV2CloudHarness(1, v1);
    const statuses: SyncState[] = [];

    const ws = new DraftWorkspace(owner, mapId, vi.fn(), (s) => statuses.push(s), vi.fn(), cloud.storage);
    await ws.start();

    ws.edit(converged);
    // Another tab already uploaded the exact same converged document as rev 2
    cloud.setCloud(2, structuredClone(converged));

    await ws.sync();
    expect(cloud.writeCloud).toHaveBeenCalledTimes(1);
    expect(statuses.at(-1)?.status).toBe("synced");
    expect(statuses.at(-1)?.conflict).toBeFalsy();
    const state = await loadMapState(owner, mapId);
    expect(state.synced?.revision).toBe(2);
    expect(state.drafts).toHaveLength(0);
    ws.close();
  });

  it("transitions PUT 409 to remote_unavailable when the map was deleted on cloud", async () => {
    const owner = "alice";
    const mapId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const v1 = documentWith("v1");
    const cloud = createV2CloudHarness(1, v1);
    const statuses: SyncState[] = [];

    const ws = new DraftWorkspace(owner, mapId, vi.fn(), (s) => statuses.push(s), vi.fn(), cloud.storage);
    await ws.start();

    ws.edit(documentWith("local-after-delete"));
    cloud.setCloud(0, null);

    await ws.sync();
    expect(statuses.at(-1)?.status).toBe("remote_unavailable");
    expect(statuses.at(-1)?.remoteUnavailable).toBe(true);
    expect(statuses.at(-1)?.conflict).toBeFalsy();
    ws.close();
  });

  it("resolves a genuine conflict via resolveConflictKeepLocal by rebasing onto latest cloud revision", async () => {
    const owner = "alice";
    const mapId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const v1 = documentWith("v1");
    const cloudDivergent = documentWith("other-device-v2");
    const localDivergent = documentWith("my-local-version");
    const cloud = createV2CloudHarness(1, v1);
    const statuses: SyncState[] = [];

    const ws = new DraftWorkspace(owner, mapId, vi.fn(), (s) => statuses.push(s), vi.fn(), cloud.storage);
    await ws.start();

    // Divergent edits without CRDT ancestry -> genuine 409 conflict
    ws.edit(localDivergent);
    cloud.setCloud(2, cloudDivergent);
    await ws.sync();
    expect(statuses.at(-1)?.status).toBe("conflict");
    expect(statuses.at(-1)?.conflict).toBe(true);

    // Normal sync stays paused in conflict
    await ws.sync();
    expect(cloud.state.revision).toBe(2);

    // User explicitly chooses "Keep local version & sync" -> pushes as rev 3 (preserving v2 in history)
    await ws.resolveConflictKeepLocal();
    expect(cloud.state.revision).toBe(3);
    expect(cloud.state.document).toEqual(localDivergent);
    expect(statuses.at(-1)?.status).toBe("synced");
    expect(statuses.at(-1)?.conflict).toBeFalsy();

    const state = await loadMapState(owner, mapId);
    expect(state.synced?.revision).toBe(3);
    expect(state.drafts).toHaveLength(0);
    ws.close();
  });
});

describe("app shell scroll containment CSS invariants", () => {
  it("establishes positioning contexts on .lm-app-shell and .lm-sidebar-scroll so absolute descendants cannot trigger an outer document scrollbar", () => {
    const cssPath = fileURLToPath(new URL("../src/app-shell.css", import.meta.url));
    const css = readFileSync(cssPath, "utf8");

    const appShellBlock = css.match(/\.lm-app-shell\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(appShellBlock).toMatch(/position:\s*relative\b/);
    expect(appShellBlock).toMatch(/height:\s*100dvh\b/);
    expect(appShellBlock).toMatch(/overflow:\s*hidden\b/);

    const sidebarScrollBlock = css.match(/\.lm-sidebar-scroll\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(sidebarScrollBlock).toMatch(/position:\s*relative\b/);
    expect(sidebarScrollBlock).toMatch(/overflow-y:\s*auto\b/);
  });
});
