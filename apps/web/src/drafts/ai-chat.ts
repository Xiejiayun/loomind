import { getLocale } from "@mindmap/core/i18n";
import type { AiChatMessage, AiChatPersistence } from "@mindmap/editor";
import { OWNER_HEADER } from "./shared.js";

export const AI_CHAT_IDB_NAME = "loomind-ai-chat-v1";
export const AI_CHAT_IDB_STORE = "threads";
const AI_CHAT_IDB_VERSION = 1;

const STORAGE_PREFIX = "loomind:ai-chat:v1";
const PENDING_SUFFIX = ":pending";
const MAX_CACHED_MESSAGES = 100;

interface StoredAiChatRecord {
  key: string;
  messages: AiChatMessage[];
  pending: boolean;
  updatedAt: number;
}

const memoryCache = new Map<string, StoredAiChatRecord>();
let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
let cachedIdbFactory: IDBFactory | undefined;

function cacheKey(owner: string, mapId: string): string {
  return `${STORAGE_PREFIX}:${owner}:${mapId}`;
}

function pendingKey(owner: string, mapId: string): string {
  return `${STORAGE_PREFIX}:${owner}:${mapId}${PENDING_SUFFIX}`;
}

function normalizeForPersist(messages: AiChatMessage[]): AiChatMessage[] {
  return messages
    .filter((m) => !m.pending)
    .slice(-MAX_CACHED_MESSAGES)
    .map(({ pending: _p, upgradePrompt: _u, ...rest }) => rest);
}

function getIndexedDbFactory(): IDBFactory | null {
  try {
    return typeof indexedDB !== "undefined" && indexedDB ? indexedDB : null;
  } catch {
    return null;
  }
}

function openChatDb(): Promise<IDBDatabase | null> {
  const factory = getIndexedDbFactory();
  if (!factory) return Promise.resolve(null);
  if (cachedDbPromise && cachedIdbFactory === factory) {
    return cachedDbPromise;
  }
  cachedIdbFactory = factory;
  cachedDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = factory.open(AI_CHAT_IDB_NAME, AI_CHAT_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(AI_CHAT_IDB_STORE)) {
          db.createObjectStore(AI_CHAT_IDB_STORE, { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          if (cachedIdbFactory === factory) cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        if (cachedIdbFactory === factory) cachedDbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      if (cachedIdbFactory === factory) cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

async function idbGetRecord(key: string): Promise<StoredAiChatRecord | null> {
  const db = await openChatDb();
  if (!db) return null;
  return new Promise<StoredAiChatRecord | null>((resolve) => {
    try {
      const tx = db.transaction(AI_CHAT_IDB_STORE, "readonly");
      const req = tx.objectStore(AI_CHAT_IDB_STORE).get(key);
      req.onsuccess = () => {
        const value = req.result as StoredAiChatRecord | undefined;
        if (!value || !Array.isArray(value.messages)) {
          resolve(null);
          return;
        }
        resolve({
          key,
          messages: normalizeForPersist(value.messages),
          pending: Boolean(value.pending),
          updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : Date.now(),
        });
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutRecord(record: StoredAiChatRecord): Promise<boolean> {
  const db = await openChatDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(AI_CHAT_IDB_STORE, "readwrite");
      tx.objectStore(AI_CHAT_IDB_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDeleteRecord(key: string): Promise<boolean> {
  const db = await openChatDb();
  if (!db) return false;
  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(AI_CHAT_IDB_STORE, "readwrite");
      tx.objectStore(AI_CHAT_IDB_STORE).delete(key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function readLegacyLocalStorage(owner: string, mapId: string): StoredAiChatRecord | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const key = cacheKey(owner, mapId);
    const raw = localStorage.getItem(key);
    const pending = localStorage.getItem(pendingKey(owner, mapId)) === "1";
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return {
      key,
      messages: normalizeForPersist(parsed as AiChatMessage[]),
      pending,
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

function writeLegacyLocalStorage(owner: string, mapId: string, messages: AiChatMessage[], pending: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(cacheKey(owner, mapId), JSON.stringify(messages));
    if (pending) localStorage.setItem(pendingKey(owner, mapId), "1");
    else localStorage.removeItem(pendingKey(owner, mapId));
  } catch {
    // Ignore storage quota errors
  }
}

function clearLegacyLocalStorage(owner: string, mapId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(cacheKey(owner, mapId));
    localStorage.removeItem(pendingKey(owner, mapId));
  } catch {
    // Ignore storage errors
  }
}

async function readRecordAsync(owner: string, mapId: string): Promise<StoredAiChatRecord | null> {
  const key = cacheKey(owner, mapId);
  const fromIdb = await idbGetRecord(key);
  if (fromIdb) {
    memoryCache.set(key, fromIdb);
    return fromIdb;
  }

  // Smooth one-time migration from legacy localStorage entries into IndexedDB
  const legacy = readLegacyLocalStorage(owner, mapId);
  if (legacy) {
    memoryCache.set(key, legacy);
    const migrated = await idbPutRecord(legacy);
    if (migrated) {
      clearLegacyLocalStorage(owner, mapId);
    }
    return legacy;
  }

  return memoryCache.get(key) ?? null;
}

async function writeRecordAsync(owner: string, mapId: string, messages: AiChatMessage[], pending: boolean): Promise<void> {
  const key = cacheKey(owner, mapId);
  const clean = normalizeForPersist(messages);
  const record: StoredAiChatRecord = {
    key,
    messages: clean,
    pending,
    updatedAt: Date.now(),
  };
  memoryCache.set(key, record);

  const storedInIdb = await idbPutRecord(record);
  if (storedInIdb) {
    // Keep localStorage clean once IndexedDB holds the thread so 5 MiB quota is freed
    clearLegacyLocalStorage(owner, mapId);
  } else {
    writeLegacyLocalStorage(owner, mapId, clean, pending);
  }
}

export function resetAiChatStorageForTests(): void {
  memoryCache.clear();
  cachedDbPromise = null;
  cachedIdbFactory = undefined;
}

export function readLocalAiChatCache(owner: string, mapId: string): AiChatMessage[] {
  const key = cacheKey(owner, mapId);
  const inMemory = memoryCache.get(key);
  if (inMemory) {
    return inMemory.messages;
  }
  const legacy = readLegacyLocalStorage(owner, mapId);
  if (legacy) {
    memoryCache.set(key, legacy);
    return legacy.messages;
  }
  return [];
}

export async function readLocalAiChatCacheAsync(owner: string, mapId: string): Promise<AiChatMessage[]> {
  const record = await readRecordAsync(owner, mapId);
  return record ? record.messages : [];
}

export function seedLocalAiChatCache(owner: string, mapId: string, messages: AiChatMessage[]): void {
  const clean = normalizeForPersist(messages);
  if (clean.length === 0) return;
  const key = cacheKey(owner, mapId);
  const record: StoredAiChatRecord = {
    key,
    messages: clean,
    pending: true,
    updatedAt: Date.now(),
  };
  memoryCache.set(key, record);
  if (getIndexedDbFactory()) {
    void idbPutRecord(record).then((ok) => {
      if (ok) clearLegacyLocalStorage(owner, mapId);
      else writeLegacyLocalStorage(owner, mapId, clean, true);
    });
  } else {
    writeLegacyLocalStorage(owner, mapId, clean, true);
  }
}

export function clearLocalAiChatCache(owner: string, mapId: string): void {
  const key = cacheKey(owner, mapId);
  memoryCache.delete(key);
  clearLegacyLocalStorage(owner, mapId);
  if (getIndexedDbFactory()) {
    void idbDeleteRecord(key);
  }
}

async function postMessagesToCloud(owner: string, mapId: string, messages: AiChatMessage[]): Promise<boolean> {
  const clean = normalizeForPersist(messages);
  if (clean.length === 0) return true;
  try {
    // Send in batches of 40 (matching worker MAX_BATCH_MESSAGES)
    for (let i = 0; i < clean.length; i += 40) {
      const batch = clean.slice(i, i + 40);
      const res = await fetch(`/api/mindmaps/${mapId}/ai-chat`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          [OWNER_HEADER]: owner,
          "X-Loomind-Locale": getLocale(),
        },
        body: JSON.stringify({ messages: batch }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function createMapAiChatPersistence(
  owner: string,
  mapId: string,
  readOnly = false,
): AiChatPersistence {
  const key = cacheKey(owner, mapId);
  const syncedPayloads = new Map<string, string>();

  const recordSynced = (messages: AiChatMessage[]) => {
    for (const msg of messages) {
      syncedPayloads.set(msg.id, JSON.stringify(msg));
    }
  };

  const unsyncedDelta = (messages: AiChatMessage[]) =>
    messages.filter((msg) => syncedPayloads.get(msg.id) !== JSON.stringify(msg));

  // Kick off background hydration into memoryCache for instant future sync reads
  if (getIndexedDbFactory() && !memoryCache.has(key)) {
    void readRecordAsync(owner, mapId);
  }

  return {
    loadCached() {
      return readLocalAiChatCache(owner, mapId);
    },

    async loadRemote() {
      const localRecord = await readRecordAsync(owner, mapId);
      const local = localRecord?.messages ?? [];
      const hasPending = Boolean(localRecord?.pending);

      try {
        const res = await fetch(`/api/mindmaps/${mapId}/ai-chat`, {
          credentials: "same-origin",
          cache: "no-store",
          headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale() },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return local.length > 0 ? local : null;
        const data = (await res.json()) as { messages?: AiChatMessage[] };
        const remote = normalizeForPersist(Array.isArray(data.messages) ? data.messages : []);
        syncedPayloads.clear();
        recordSynced(remote);

        // Merge any unsynced local messages (e.g. imported from Try mode or offline turn)
        if (!readOnly && (hasPending || (remote.length === 0 && local.length > 0))) {
          const remoteIds = new Set(remote.map((m) => m.id));
          const missingLocal = normalizeForPersist(local.filter((m) => !remoteIds.has(m.id)));
          const merged = [...remote, ...missingLocal].slice(-MAX_CACHED_MESSAGES);
          if (missingLocal.length > 0) {
            const ok = await postMessagesToCloud(owner, mapId, missingLocal);
            if (ok) recordSynced(missingLocal);
            await writeRecordAsync(owner, mapId, merged, !ok);
          } else {
            await writeRecordAsync(owner, mapId, merged, false);
          }
          return merged;
        }

        await writeRecordAsync(owner, mapId, remote, false);
        return remote;
      } catch {
        return local.length > 0 ? local : null;
      }
    },

    async saveMessages(messages: AiChatMessage[]) {
      if (readOnly) return;
      const clean = normalizeForPersist(messages);
      const delta = unsyncedDelta(clean);
      if (delta.length === 0) {
        await writeRecordAsync(owner, mapId, clean, false);
        return;
      }
      await writeRecordAsync(owner, mapId, clean, true);
      const ok = await postMessagesToCloud(owner, mapId, delta);
      if (ok) {
        recordSynced(delta);
        await writeRecordAsync(owner, mapId, clean, false);
      }
    },

    async clearMessages() {
      if (readOnly) return;
      syncedPayloads.clear();
      memoryCache.delete(key);
      clearLegacyLocalStorage(owner, mapId);
      await idbDeleteRecord(key);
      try {
        await fetch(`/api/mindmaps/${mapId}/ai-chat`, {
          method: "DELETE",
          credentials: "same-origin",
          headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale() },
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        // Best-effort clear
      }
    },

    async flushPending() {
      if (readOnly) return;
      const localRecord = await readRecordAsync(owner, mapId);
      if (!localRecord?.pending) return;
      const local = normalizeForPersist(localRecord.messages);
      const delta = unsyncedDelta(local);
      if (delta.length === 0) {
        await writeRecordAsync(owner, mapId, local, false);
        return;
      }
      const ok = await postMessagesToCloud(owner, mapId, delta);
      if (ok) {
        recordSynced(delta);
        await writeRecordAsync(owner, mapId, local, false);
      }
    },
  };
}
