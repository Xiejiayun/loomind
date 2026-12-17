import { collectAllTopics, documentDigest, safeParseMindmapDocument, sameDocument, type MindmapDocument, type MindmapTopic } from "@mindmap/core";
import type { CachedLiveCheckpoint, DraftHistory, LocalDraft, MapAccess, MindmapSummary } from "./drafts/shared.js";
import { MAP_ID, mapTitle } from "./drafts/shared.js";
import { deleteIndexedKeys } from "./drafts/delete-indexed-keys.js";

export const DB_NAME = "loomind-db";
export const DB_VERSION = 3;
export const STORE_NAME = "docs";
export const META_STORE_NAME = "map_meta";
export const CREATION_SEED_WRITER = "new-map-seed";

export interface LocalMapMetaRecord {
  schema: 3;
  kind: "synced" | "draft" | "legacy";
  owner: string;
  mapId: string;
  writerId?: string;
  title: string;
  workspaceId: string | null;
  access?: MapAccess;
  hasPendingDraft: boolean;
  updatedAt: number;
  sourceKey: string;
  sourceFingerprint?: string;
}

const documentDigestCache = new WeakMap<MindmapDocument, string>();

/**
 * Memoizes `documentDigest` by `MindmapDocument` object identity so hot persistence / flush / sync
 * paths avoid recomputing SHA-256 over unchanged snapshots.
 *
 * Callers MUST pass immutable `MindmapDocument` snapshots (as produced by the Immer store,
 * `LoroSyncAdapter.getDocument()`, and IndexedDB structured-clone reads) and never mutate a
 * document object in place after calling `cachedDocumentDigest`, `sameDocumentFast`, or
 * `fingerprintDocument`.
 */
export function cachedDocumentDigest(doc: MindmapDocument): string {
  const cached = documentDigestCache.get(doc);
  if (cached !== undefined) return cached;
  const digest = documentDigest(doc);
  documentDigestCache.set(doc, digest);
  return digest;
}

export function sameDocumentFast(first: MindmapDocument, second: MindmapDocument): boolean {
  return first === second || cachedDocumentDigest(first) === cachedDocumentDigest(second);
}

export interface V2SyncedRecord {
  schema: 2;
  kind: "synced";
  owner: string;
  mapId: string;
  revision: number;
  document: MindmapDocument;
  liveCheckpoint?: CachedLiveCheckpoint;
  workspaceId?: string | null;
  access?: MapAccess;
  updatedAt: number;
}

export interface V2DraftRecord {
  schema: 2;
  kind: "draft";
  owner: string;
  mapId: string;
  writerId: string;
  localGen: number;
  ackedGen: number;
  baseRevision: number;
  document: MindmapDocument;
  fingerprint: string;
  history?: DraftHistory;
  workspaceId?: string | null;
  access?: MapAccess;
  updatedAt: number;
}

export interface V2CorruptRecord {
  schema: 2;
  kind: "corrupt";
  owner: string;
  mapId: string;
  corruptKey: string;
  sourceKey: string;
  sourceFingerprint: string;
  raw: unknown;
  error: string;
  capturedAt: number;
}

export interface V2MigratedRecord {
  schema: 2;
  kind: "migrated";
  owner: string;
  mapId: string;
  sourceKey: string;
  sourceFingerprint: string;
  migratedAt: number;
}

export interface LoadedMapState {
  synced: V2SyncedRecord | null;
  drafts: V2DraftRecord[];
  corrupts: V2CorruptRecord[];
  legacy: { sourceKey: string; sourceFingerprint: string; draft: LocalDraft } | null;
}

export type RecoverySource = Pick<V2MigratedRecord, "sourceKey" | "sourceFingerprint">;

export interface PutDraftCasInput {
  localGen: number;
  ackedGen: number;
  baseRevision: number;
  document: MindmapDocument;
  history?: DraftHistory;
  recoveredFrom?: RecoverySource;
  workspaceId?: string | null;
  access?: MapAccess;
}

export interface ConfirmUploadCasInput {
  sentGen: number;
  newRevision: number;
  document: MindmapDocument;
  liveCheckpoint?: CachedLiveCheckpoint;
  recoveredFrom?: RecoverySource;
  workspaceId?: string | null;
  access?: MapAccess;
}

export interface ConfirmUploadCasResult {
  draftCleared: boolean;
  preservedNewerDraft: boolean;
  syncedRevision: number;
}

export type DiscardDraftCasResult =
  | { deleted: true }
  | { deleted: false; reason: "missing" }
  | { deleted: false; reason: "changed"; current: V2DraftRecord };

export type RemoveCleanSyncedResult =
  | { removed: true }
  | { removed: false; reason: "has_pending_drafts" };

function enc(part: string): string {
  return encodeURIComponent(part);
}

export function legacyDocumentKey(owner: string | null, id?: string): string {
  return owner === null ? "active-document" : `google:${owner}:${id ?? "active-document"}`;
}

export function v2SyncedKey(owner: string, mapId: string): string {
  return `v2:synced:${enc(owner)}:${enc(mapId)}`;
}

export function v2DraftKey(owner: string, mapId: string, writerId: string): string {
  return `v2:draft:${enc(owner)}:${enc(mapId)}:${enc(writerId)}`;
}

export function v2DraftPrefix(owner: string, mapId: string): string {
  return `v2:draft:${enc(owner)}:${enc(mapId)}:`;
}

export function v2CorruptKey(owner: string, mapId: string, sourceKey: string, sourceFingerprint: string): string {
  return `v2:corrupt:${enc(owner)}:${enc(mapId)}:${enc(sourceKey)}:${enc(sourceFingerprint)}`;
}

export function v2CorruptPrefix(owner: string, mapId: string): string {
  return `v2:corrupt:${enc(owner)}:${enc(mapId)}:`;
}

export function v2MigratedKey(owner: string, sourceKey: string, sourceFingerprint: string): string {
  return `v2:migrated:${enc(owner)}:${enc(sourceKey)}:${enc(sourceFingerprint)}`;
}

function draftRecoverySource(draft: V2DraftRecord): RecoverySource {
  return { sourceKey: v2DraftKey(draft.owner, draft.mapId, draft.writerId), sourceFingerprint: `${draft.localGen}:${draft.fingerprint}` };
}

function draftMigrationKey(draft: V2DraftRecord): string {
  const { sourceKey, sourceFingerprint } = draftRecoverySource(draft);
  return v2MigratedKey(draft.owner, sourceKey, sourceFingerprint);
}

function isSavedCreationSeed(draft: V2DraftRecord, synced: V2SyncedRecord | null): boolean {
  if (!synced?.revision || draft.baseRevision !== 0 || draft.localGen !== 1 || draft.history || draft.updatedAt > synced.updatedAt) return false;
  if (draft.document.sheets.length !== 1 || synced.document.sheets.length !== 1) return false;
  // An old creation outline may lack a handoff receipt. Only ignore it if the saved map differs solely by added branches.
  const originalTopics = collectAllTopics(draft.document.sheets[0]);
  const [saved] = synced.document.sheets;
  const originalBranches = (topic: MindmapTopic): MindmapTopic => ({
    ...topic, children: topic.children.filter((child) => originalTopics.has(child.id)).map(originalBranches),
  });
  const projected = { ...synced.document, sheets: [{ ...saved, rootTopic: originalBranches(saved.rootTopic) }] };
  return sameDocument(draft.document, projected);
}

export function selectMapDraft({ drafts, legacy, synced }: LoadedMapState): {
  draft: LocalDraft; history?: DraftHistory; syncedCheckpoint?: CachedLiveCheckpoint; source?: RecoverySource;
} | null {
  const pending = drafts.find((draft) => !isSavedCreationSeed(draft, synced));
  if (pending) {
    return {
      draft: { document: pending.document, revision: pending.baseRevision, dirty: true, workspaceId: pending.workspaceId, access: pending.access },
      history: pending.history,
      source: draftRecoverySource(pending),
    };
  }
  const legacySource = legacy ? { sourceKey: legacy.sourceKey, sourceFingerprint: legacy.sourceFingerprint } : undefined;
  if (legacy && (legacy.draft.dirty || !synced || legacy.draft.revision >= synced.revision)) return { draft: legacy.draft, source: legacySource };
  if (!synced) return null;
  return {
    draft: { document: synced.document, revision: synced.revision, dirty: false, workspaceId: synced.workspaceId, access: synced.access },
    ...(synced.liveCheckpoint && { syncedCheckpoint: synced.liveCheckpoint }),
    source: legacySource ?? (drafts.length ? draftRecoverySource(drafts[0]) : undefined),
  };
}

function putMigration(
  store: IDBObjectStore,
  owner: string,
  mapId: string,
  source?: RecoverySource,
  metaStore?: IDBObjectStore | null,
) {
  if (!source) return;
  const { sourceKey, sourceFingerprint } = source;
  if (sourceKey === v2DraftKey(owner, mapId, CREATION_SEED_WRITER)) {
    store.delete(sourceKey);
    metaStore?.delete(metaKeyForDocsKey(sourceKey));
    return;
  }
  const record: V2MigratedRecord = { schema: 2, kind: "migrated", owner, mapId, sourceKey, sourceFingerprint, migratedAt: Date.now() };
  const mKey = v2MigratedKey(owner, sourceKey, sourceFingerprint);
  store.put(record, mKey);
  if (metaStore) {
    // Remove superseded meta entry when the source key matches the migrated sourceFingerprint.
    const metaKey = metaKeyForDocsKey(sourceKey);
    const getReq = metaStore.get(metaKey);
    getReq.onsuccess = () => {
      const existing = getReq.result as LocalMapMetaRecord | undefined;
      if (existing && (!existing.sourceFingerprint || existing.sourceFingerprint === sourceFingerprint)) {
        metaStore.delete(metaKey);
      }
    };
  }
}

/**
 * Synchronous deterministic fingerprint (2x32-bit FNV-1a) safe to run inside
 * IndexedDB transactions without yielding to microtasks.
 */
export function fingerprintString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function fingerprintDocument(doc: MindmapDocument): string {
  return cachedDocumentDigest(doc).slice(0, 16);
}

export function fingerprintRaw(raw: unknown): string {
  try {
    return fingerprintString(JSON.stringify(raw) ?? String(raw));
  } catch {
    return fingerprintString(String(raw));
  }
}

let connection: Promise<IDBDatabase> | undefined;

export function resetDbConnectionForTest(): void {
  connection = undefined;
}

export function metaSyncedKey(owner: string, mapId: string): string {
  return `v3:meta:${enc(owner)}:synced:${enc(mapId)}`;
}

export function metaDraftKey(owner: string, mapId: string, writerId: string): string {
  return `v3:meta:${enc(owner)}:draft:${enc(mapId)}:${enc(writerId)}`;
}

export function metaLegacyKey(owner: string, mapId: string): string {
  return `v3:meta:${enc(owner)}:legacy:${enc(mapId)}`;
}

function metaOwnerPrefix(owner: string): string {
  return `v3:meta:${enc(owner)}:`;
}

function metaDraftPrefix(owner: string, mapId: string): string {
  return `v3:meta:${enc(owner)}:draft:${enc(mapId)}:`;
}

function metaKeyForDocsKey(docsKey: string): string {
  if (docsKey.startsWith("v2:synced:")) {
    const rest = docsKey.slice("v2:synced:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) return `v3:meta:${rest.slice(0, sep)}:synced:${rest.slice(sep + 1)}`;
  } else if (docsKey.startsWith("v2:draft:")) {
    const rest = docsKey.slice("v2:draft:".length);
    const sep = rest.indexOf(":");
    if (sep > 0) return `v3:meta:${rest.slice(0, sep)}:draft:${rest.slice(sep + 1)}`;
  } else if (docsKey.startsWith("google:")) {
    const rest = docsKey.slice("google:".length);
    const sep = rest.lastIndexOf(":");
    if (sep > 0) return metaLegacyKey(rest.slice(0, sep), rest.slice(sep + 1));
  }
  return docsKey;
}

function toSyncedMeta(record: V2SyncedRecord): LocalMapMetaRecord {
  return {
    schema: 3,
    kind: "synced",
    owner: record.owner,
    mapId: record.mapId,
    title: mapTitle(record.document),
    workspaceId: record.workspaceId ?? null,
    ...(record.access !== undefined ? { access: record.access } : {}),
    hasPendingDraft: false,
    updatedAt: record.updatedAt,
    sourceKey: v2SyncedKey(record.owner, record.mapId),
  };
}

function toDraftMeta(record: V2DraftRecord): LocalMapMetaRecord {
  return {
    schema: 3,
    kind: "draft",
    owner: record.owner,
    mapId: record.mapId,
    writerId: record.writerId,
    title: mapTitle(record.document),
    workspaceId: record.workspaceId ?? null,
    ...(record.access !== undefined ? { access: record.access } : {}),
    hasPendingDraft: true,
    updatedAt: record.updatedAt,
    sourceKey: v2DraftKey(record.owner, record.mapId, record.writerId),
    sourceFingerprint: `${record.localGen}:${record.fingerprint}`,
  };
}

function toLegacyMeta(owner: string, mapId: string, sourceKey: string, sourceFingerprint: string, draft: LocalDraft): LocalMapMetaRecord {
  return {
    schema: 3,
    kind: "legacy",
    owner,
    mapId,
    title: mapTitle(draft.document),
    workspaceId: draft.workspaceId ?? null,
    ...(draft.access !== undefined ? { access: draft.access } : {}),
    hasPendingDraft: Boolean(draft.dirty),
    updatedAt: 0,
    sourceKey,
    sourceFingerprint,
  };
}

function buildMetaFromDocsEntry(key: string, value: unknown): { metaKey: string; meta: LocalMapMetaRecord } | null {
  if (key.startsWith("v2:synced:")) {
    const rest = key.slice("v2:synced:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    const owner = decodeURIComponent(rest.slice(0, sep));
    const mapId = decodeURIComponent(rest.slice(sep + 1));
    if (!MAP_ID.test(mapId)) return null;
    const rec = parseV2Synced(value, owner, mapId);
    if (!rec) return null;
    return { metaKey: metaSyncedKey(owner, mapId), meta: toSyncedMeta(rec) };
  }
  if (key.startsWith("v2:draft:")) {
    const rest = key.slice("v2:draft:".length);
    const firstSep = rest.indexOf(":");
    if (firstSep <= 0) return null;
    const afterOwner = rest.slice(firstSep + 1);
    const secondSep = afterOwner.indexOf(":");
    if (secondSep <= 0) return null;
    const owner = decodeURIComponent(rest.slice(0, firstSep));
    const mapId = decodeURIComponent(afterOwner.slice(0, secondSep));
    if (!MAP_ID.test(mapId)) return null;
    const rec = parseV2Draft(value, owner, mapId);
    if (!rec) return null;
    return { metaKey: metaDraftKey(owner, mapId, rec.writerId), meta: toDraftMeta(rec) };
  }
  if (key.startsWith("google:")) {
    const rest = key.slice("google:".length);
    const sep = rest.lastIndexOf(":");
    if (sep <= 0) return null;
    const owner = rest.slice(0, sep);
    const mapId = rest.slice(sep + 1);
    if (!MAP_ID.test(mapId)) return null;
    const parsed = parseLegacyDraft(owner, value);
    if (!parsed.ok) return null;
    return {
      metaKey: metaLegacyKey(owner, mapId),
      meta: toLegacyMeta(owner, mapId, key, fingerprintRaw(value), parsed.draft),
    };
  }
  return null;
}

function backfillMetaStoreInUpgrade(tx: IDBTransaction): void {
  const docsStore = tx.objectStore(STORE_NAME);
  const metaStore = tx.objectStore(META_STORE_NAME);
  const migratedKeys = new Set<string>();
  const markers = docsStore.openCursor(prefixRange("v2:migrated:"));
  markers.onsuccess = () => {
    const marker = markers.result;
    if (marker) {
      const value: unknown = marker.value;
      if (isObject(value) && value.schema === 2 && value.kind === "migrated") migratedKeys.add(String(marker.key));
      marker.continue();
      return;
    }
    const documents = docsStore.openCursor();
    documents.onsuccess = () => {
      const cursor = documents.result;
      if (!cursor) return;
      const built = buildMetaFromDocsEntry(String(cursor.key), cursor.value);
      if (built) {
        const { meta, metaKey } = built;
        if (!meta.sourceFingerprint || !migratedKeys.has(v2MigratedKey(meta.owner, meta.sourceKey, meta.sourceFingerprint))) {
          metaStore.put(meta, metaKey);
        }
      }
      cursor.continue();
    };
  };
}

function hasMetaStore(db: IDBDatabase): boolean {
  return db.objectStoreNames.contains(META_STORE_NAME);
}

export class LocalUpgradeBlockedError extends Error {
  override name = "LocalUpgradeBlockedError";
}

function openDb(): Promise<IDBDatabase> {
  if (connection) return connection;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let abandoned = false;
    const blocked = () => {
      clearTimeout(timeout);
      abandoned = true;
      reject(new LocalUpgradeBlockedError("Close other Loomind tabs and retry opening local storage."));
    };
    const timeout = setTimeout(blocked, 5_000);
    req.onblocked = blocked;
    req.onupgradeneeded = () => {
      clearTimeout(timeout);
      if (abandoned) {
        req.transaction?.abort();
        return;
      }
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      if (!db.objectStoreNames.contains(META_STORE_NAME)) {
        db.createObjectStore(META_STORE_NAME);
        if (req.transaction) backfillMetaStoreInUpgrade(req.transaction);
      }
    };
    req.onsuccess = () => {
      clearTimeout(timeout);
      if (abandoned) {
        req.result.close();
        return;
      }
      req.result.onversionchange = () => {
        req.result.close();
        if (connection === opening) connection = undefined;
      };
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timeout);
      reject(req.error);
    };
  }).catch((error) => {
    if (connection === opening) connection = undefined;
    throw error;
  });
  connection = opening;
  return opening;
}

function prefixRange(prefix: string): IDBKeyRange {
  return IDBKeyRange.bound(prefix, prefix + "\uffff");
}

async function readEntries(db: IDBDatabase, keys: string[], prefixes: string[]): Promise<Array<{ key: string; value: unknown }>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const items: Array<{ key: string; value: unknown }> = [];
    // Enqueue every query in the same transaction so documents and recovery receipts agree.
    for (const key of keys) {
      // An exact getAll distinguishes a missing key from an invalid stored undefined value.
      const request = store.getAll(key, 1);
      request.onsuccess = () => {
        if (request.result.length) items.push({ key, value: request.result[0] });
      };
    }
    for (const prefix of prefixes) {
      const range = prefixRange(prefix);
      const keysReq = store.getAllKeys(range);
      const valsReq = store.getAll(range);
      let fetchedKeys: IDBValidKey[] | undefined;
      let fetchedVals: unknown[] | undefined;
      const flush = () => {
        if (!fetchedKeys || !fetchedVals) return;
        for (let i = 0; i < fetchedKeys.length; i++) {
          items.push({ key: String(fetchedKeys[i]), value: fetchedVals[i] });
        }
      };
      keysReq.onsuccess = () => { fetchedKeys = keysReq.result; flush(); };
      valsReq.onsuccess = () => { fetchedVals = valsReq.result; flush(); };
    }
    tx.oncomplete = () => resolve(items);
    tx.onabort = () => reject(tx.error ?? new Error("读取本机导图失败。"));
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDraftHistory(value: unknown): value is DraftHistory {
  return isObject(value) && typeof value.room === "string" && MAP_ID.test(value.room) && value.snapshot instanceof Uint8Array;
}

function isCachedLiveCheckpoint(value: unknown): value is CachedLiveCheckpoint {
  return (
    isObject(value) &&
    typeof value.room === "string" &&
    MAP_ID.test(value.room) &&
    typeof value.cursor === "number" &&
    Number.isSafeInteger(value.cursor) &&
    value.cursor >= 0 &&
    value.snapshot instanceof Uint8Array
  );
}

function isTrustedStoredDocument(value: unknown): value is MindmapDocument {
  if (!isObject(value)) return false;
  if (value.format !== "mindmap-document" || value.version !== 1) return false;
  if (typeof value.activeSheetId !== "string" || !Array.isArray(value.sheets) || value.sheets.length === 0) return false;
  const firstSheet = value.sheets[0];
  if (!isObject(firstSheet) || typeof firstSheet.id !== "string" || !isObject(firstSheet.rootTopic)) return false;
  return true;
}

function parseV2Synced(value: unknown, expectedOwner: string, expectedMapId: string, trustDocument = false): V2SyncedRecord | null {
  if (!isObject(value)) return null;
  if (value.schema !== 2 || value.kind !== "synced") return null;
  if (value.owner !== expectedOwner || value.mapId !== expectedMapId) return null;
  if (typeof value.revision !== "number" || !Number.isSafeInteger(value.revision) || value.revision < 0) return null;
  let document: MindmapDocument;
  if (trustDocument && isTrustedStoredDocument(value.document)) {
    document = value.document;
  } else {
    const parsed = safeParseMindmapDocument(value.document);
    if (!parsed.success) return null;
    document = parsed.data;
  }
  const liveCheckpoint = isCachedLiveCheckpoint(value.liveCheckpoint) ? value.liveCheckpoint : undefined;
  return {
    schema: 2,
    kind: "synced",
    owner: expectedOwner,
    mapId: expectedMapId,
    revision: value.revision,
    document,
    ...(liveCheckpoint && { liveCheckpoint }),
    workspaceId: typeof value.workspaceId === "string" || value.workspaceId === null ? value.workspaceId : undefined,
    access: value.access === "owner" || value.access === "editor" || value.access === "viewer" ? value.access : undefined,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
  };
}

function parseV2Draft(value: unknown, expectedOwner: string, expectedMapId: string, trustDocument = false): V2DraftRecord | null {
  if (!isObject(value)) return null;
  if (value.schema !== 2 || value.kind !== "draft") return null;
  if (value.owner !== expectedOwner || value.mapId !== expectedMapId) return null;
  if (typeof value.writerId !== "string" || !value.writerId) return null;
  if (typeof value.localGen !== "number" || !Number.isSafeInteger(value.localGen) || value.localGen < 0) return null;
  if (typeof value.ackedGen !== "number" || !Number.isSafeInteger(value.ackedGen) || value.ackedGen < 0) return null;
  if (typeof value.baseRevision !== "number" || !Number.isSafeInteger(value.baseRevision) || value.baseRevision < 0) return null;
  const history = value.history;
  if (history !== undefined && !isDraftHistory(history)) return null;
  let document: MindmapDocument;
  if (trustDocument && isTrustedStoredDocument(value.document)) {
    document = value.document;
  } else {
    const parsed = safeParseMindmapDocument(value.document);
    if (!parsed.success) return null;
    document = parsed.data;
  }
  const fingerprint = typeof value.fingerprint === "string" && value.fingerprint
    ? value.fingerprint
    : fingerprintDocument(document);
  return {
    schema: 2,
    kind: "draft",
    owner: expectedOwner,
    mapId: expectedMapId,
    writerId: value.writerId,
    localGen: value.localGen,
    ackedGen: value.ackedGen,
    baseRevision: value.baseRevision,
    document,
    ...(history && { history }),
    fingerprint,
    workspaceId: typeof value.workspaceId === "string" || value.workspaceId === null ? value.workspaceId : undefined,
    access: value.access === "owner" || value.access === "editor" || value.access === "viewer" ? value.access : undefined,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
  };
}

function parseLocalMapMeta(value: unknown, expectedOwner: string): LocalMapMetaRecord | null {
  if (!isObject(value)) return null;
  if (value.schema !== 3) return null;
  if (value.kind !== "synced" && value.kind !== "draft" && value.kind !== "legacy") return null;
  if (value.owner !== expectedOwner) return null;
  if (typeof value.mapId !== "string" || !MAP_ID.test(value.mapId)) return null;
  if (typeof value.title !== "string" || typeof value.sourceKey !== "string") return null;
  return {
    schema: 3,
    kind: value.kind,
    owner: expectedOwner,
    mapId: value.mapId,
    ...(typeof value.writerId === "string" ? { writerId: value.writerId } : {}),
    title: value.title,
    workspaceId: typeof value.workspaceId === "string" ? value.workspaceId : null,
    access: value.access === "owner" || value.access === "editor" || value.access === "viewer" ? value.access : undefined,
    hasPendingDraft: Boolean(value.hasPendingDraft),
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
    sourceKey: value.sourceKey,
    ...(typeof value.sourceFingerprint === "string" ? { sourceFingerprint: value.sourceFingerprint } : {}),
  };
}

function parseV2Corrupt(value: unknown, expectedOwner: string, expectedMapId: string, key: string): V2CorruptRecord | null {
  if (!isObject(value)) return null;
  if (value.schema !== 2 || value.kind !== "corrupt") return null;
  if (value.owner !== expectedOwner || value.mapId !== expectedMapId) return null;
  if (typeof value.sourceKey !== "string" || typeof value.sourceFingerprint !== "string") return null;
  return {
    schema: 2,
    kind: "corrupt",
    owner: expectedOwner,
    mapId: expectedMapId,
    corruptKey: key,
    sourceKey: value.sourceKey,
    sourceFingerprint: value.sourceFingerprint,
    raw: value.raw,
    error: typeof value.error === "string" ? value.error : "Invalid local record",
    capturedAt: typeof value.capturedAt === "number" ? value.capturedAt : 0,
  };
}

function parseLegacyDraft(owner: string | null, saved: unknown): { ok: true; draft: LocalDraft } | { ok: false; error: string } {
  if (owner && isObject(saved) && typeof saved.revision === "number" && Number.isSafeInteger(saved.revision) && saved.revision >= 0 && typeof saved.dirty === "boolean") {
    const parsed = safeParseMindmapDocument(saved.document);
    if (!parsed.success) return { ok: false, error: parsed.error.message };
    return {
      ok: true,
      draft: {
        document: parsed.data,
        revision: saved.revision,
        dirty: saved.dirty,
        workspaceId: typeof saved.workspaceId === "string" || saved.workspaceId === null ? saved.workspaceId : undefined,
        access: saved.access === "owner" || saved.access === "editor" || saved.access === "viewer" ? saved.access : undefined,
      },
    };
  }
  const parsed = safeParseMindmapDocument(saved);
  if (!parsed.success) return { ok: false, error: parsed.error.message };
  return { ok: true, draft: { document: parsed.data, revision: 0, dirty: owner !== null } };
}

export async function loadMapState(owner: string, mapId: string): Promise<LoadedMapState> {
  const db = await openDb();
  const syncedK = v2SyncedKey(owner, mapId);
  const draftPref = v2DraftPrefix(owner, mapId);
  const corruptPref = v2CorruptPrefix(owner, mapId);
  const legacyK = legacyDocumentKey(owner, mapId);

  const migratedPref = `v2:migrated:${enc(owner)}:`;
  const rawEntries = await readEntries(db, [syncedK, legacyK], [
    draftPref, corruptPref,
    `${migratedPref}${enc(syncedK)}:`,
    `${migratedPref}${enc(legacyK)}:`,
    // The source key is encoded again inside a receipt; include all writers of this map.
    `${migratedPref}${enc(draftPref)}`,
  ]);

  const migratedKeys = new Set<string>();
  for (const entry of rawEntries) {
    if (entry.key.startsWith(migratedPref) && isObject(entry.value) && entry.value.schema === 2 && entry.value.kind === "migrated") {
      migratedKeys.add(entry.key);
    }
  }

  let synced: V2SyncedRecord | null = null;
  const drafts: V2DraftRecord[] = [];
  const corrupts: V2CorruptRecord[] = [];
  const toQuarantine: Array<{ sourceKey: string; sourceFingerprint: string; raw: unknown; error: string }> = [];
  let legacy: LoadedMapState["legacy"] = null;

  for (const entry of rawEntries) {
    if (entry.key === syncedK) {
      const parsed = parseV2Synced(entry.value, owner, mapId);
      if (parsed) {
        synced = parsed;
      } else {
        const fp = fingerprintRaw(entry.value);
        const mKey = v2MigratedKey(owner, entry.key, fp);
        if (!migratedKeys.has(mKey)) {
          toQuarantine.push({ sourceKey: entry.key, sourceFingerprint: fp, raw: entry.value, error: "Invalid v2:synced record" });
        }
      }
    } else if (entry.key.startsWith(draftPref)) {
      const parsed = parseV2Draft(entry.value, owner, mapId);
      if (parsed) {
        if (!migratedKeys.has(draftMigrationKey(parsed))) drafts.push(parsed);
      } else {
        const fp = fingerprintRaw(entry.value);
        const mKey = v2MigratedKey(owner, entry.key, fp);
        if (!migratedKeys.has(mKey)) {
          toQuarantine.push({ sourceKey: entry.key, sourceFingerprint: fp, raw: entry.value, error: "Invalid v2:draft record" });
        }
      }
    } else if (entry.key.startsWith(corruptPref)) {
      const parsed = parseV2Corrupt(entry.value, owner, mapId, entry.key);
      if (parsed) corrupts.push(parsed);
    } else if (entry.key === legacyK) {
      const fp = fingerprintRaw(entry.value);
      const mKey = v2MigratedKey(owner, entry.key, fp);
      if (!migratedKeys.has(mKey)) {
        const parsed = parseLegacyDraft(owner, entry.value);
        if (parsed.ok) {
          legacy = { sourceKey: entry.key, sourceFingerprint: fp, draft: parsed.draft };
        } else {
          toQuarantine.push({ sourceKey: entry.key, sourceFingerprint: fp, raw: entry.value, error: parsed.error });
        }
      }
    }
  }

  if (toQuarantine.length > 0) {
    const now = Date.now();
    const useMeta = hasMetaStore(db);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
      for (const item of toQuarantine) {
        const cKey = v2CorruptKey(owner, mapId, item.sourceKey, item.sourceFingerprint);
        const corruptRec: V2CorruptRecord = {
          schema: 2,
          kind: "corrupt",
          owner,
          mapId,
          corruptKey: cKey,
          sourceKey: item.sourceKey,
          sourceFingerprint: item.sourceFingerprint,
          raw: item.raw,
          error: item.error,
          capturedAt: now,
        };
        store.put(corruptRec, cKey);
        putMigration(store, owner, mapId, item, metaStore);
        corrupts.push(corruptRec);
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("本机隔离坏记录失败。"));
    });
  }

  drafts.sort((a, b) => b.updatedAt - a.updatedAt);
  corrupts.sort((a, b) => b.capturedAt - a.capturedAt);
  return { synced, drafts, corrupts, legacy };
}

export async function putSyncedCas(
  owner: string,
  mapId: string,
  input: { revision: number; document: MindmapDocument; liveCheckpoint?: CachedLiveCheckpoint; workspaceId?: string | null; access?: MapAccess; recoveredFrom?: RecoverySource },
): Promise<{ updated: boolean; current: V2SyncedRecord }> {
  const db = await openDb();
  const key = v2SyncedKey(owner, mapId);
  const useMeta = hasMetaStore(db);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    const getReq = store.get(key);
    let result: { updated: boolean; current: V2SyncedRecord } | undefined;
    getReq.onsuccess = () => {
      const existing = parseV2Synced(getReq.result, owner, mapId, true);
      putMigration(store, owner, mapId, input.recoveredFrom, metaStore);
      const upgradeCheckpointOnly =
        existing !== null &&
        existing.revision === input.revision &&
        input.liveCheckpoint !== undefined &&
        (existing.liveCheckpoint?.room !== input.liveCheckpoint.room ||
          existing.liveCheckpoint?.cursor !== input.liveCheckpoint.cursor);
      if (existing && existing.revision >= input.revision && !upgradeCheckpointOnly) {
        result = { updated: false, current: existing };
        return;
      }
      const next: V2SyncedRecord = {
        schema: 2,
        kind: "synced",
        owner,
        mapId,
        revision: input.revision,
        document: input.document,
        ...(input.liveCheckpoint
          ? { liveCheckpoint: input.liveCheckpoint }
          : existing?.revision === input.revision && existing.liveCheckpoint
            ? { liveCheckpoint: existing.liveCheckpoint }
            : {}),
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : existing?.workspaceId !== undefined ? { workspaceId: existing.workspaceId } : {}),
        ...(input.access !== undefined ? { access: input.access } : existing?.access !== undefined ? { access: existing.access } : {}),
        updatedAt: Date.now(),
      };
      store.put(next, key);
      metaStore?.put(toSyncedMeta(next), metaSyncedKey(owner, mapId));
      result = { updated: true, current: next };
    };
    tx.oncomplete = () => resolve(result!);
    tx.onabort = () => reject(tx.error ?? new Error("本机云端快照保存失败。"));
  });
}

export async function putDraftCas(
  owner: string,
  mapId: string,
  writerId: string,
  input: PutDraftCasInput,
): Promise<{ written: boolean; record: V2DraftRecord | null }> {
  const db = await openDb();
  const key = v2DraftKey(owner, mapId, writerId);
  const fingerprint = fingerprintDocument(input.document);
  const useMeta = hasMetaStore(db);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    const getReq = store.get(key);
    let result: { written: boolean; record: V2DraftRecord | null } = { written: false, record: null };
    getReq.onsuccess = () => {
      const existing = parseV2Draft(getReq.result, owner, mapId, true);
      const effectiveAckedGen = Math.max(input.ackedGen, existing?.ackedGen ?? 0);
      // Reject late flush of an already-acked gen or older gen than stored
      if (input.localGen <= effectiveAckedGen) {
        result = { written: false, record: existing };
        return;
      }
      if (existing && input.localGen < existing.localGen) {
        result = { written: false, record: existing };
        return;
      }
      const next: V2DraftRecord = {
        schema: 2,
        kind: "draft",
        owner,
        mapId,
        writerId,
        localGen: input.localGen,
        ackedGen: effectiveAckedGen,
        baseRevision: Math.max(input.baseRevision, existing?.baseRevision ?? 0),
        document: input.document,
        ...(input.history && { history: input.history }),
        fingerprint,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : existing?.workspaceId !== undefined ? { workspaceId: existing.workspaceId } : {}),
        ...(input.access !== undefined ? { access: input.access } : existing?.access !== undefined ? { access: existing.access } : {}),
        updatedAt: Date.now(),
      };
      store.put(next, key);
      metaStore?.put(toDraftMeta(next), metaDraftKey(owner, mapId, writerId));
      result = { written: true, record: next };
      putMigration(store, owner, mapId, input.recoveredFrom, metaStore);
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("本机草稿保存失败。"));
  });
}

export async function confirmUploadCas(
  owner: string,
  mapId: string,
  writerId: string,
  input: ConfirmUploadCasInput,
): Promise<ConfirmUploadCasResult> {
  const db = await openDb();
  const sKey = v2SyncedKey(owner, mapId);
  const dKey = v2DraftKey(owner, mapId, writerId);
  const useMeta = hasMetaStore(db);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    let existingSynced: V2SyncedRecord | null = null;
    let existingDraft: V2DraftRecord | null = null;
    let doneCount = 0;
    let result: ConfirmUploadCasResult = {
      draftCleared: false,
      preservedNewerDraft: false,
      syncedRevision: input.newRevision,
    };

    const finish = () => {
      putMigration(store, owner, mapId, input.recoveredFrom, metaStore);
      const syncedRevision = Math.max(existingSynced?.revision ?? 0, input.newRevision);
      if (
        !existingSynced ||
        existingSynced.revision < input.newRevision ||
        (existingSynced.revision === input.newRevision && input.liveCheckpoint && !existingSynced.liveCheckpoint)
      ) {
        const nextSynced: V2SyncedRecord = {
          schema: 2,
          kind: "synced",
          owner,
          mapId,
          revision: input.newRevision,
          document: input.document,
          ...(input.liveCheckpoint ? { liveCheckpoint: input.liveCheckpoint } : {}),
          workspaceId: input.workspaceId ?? existingSynced?.workspaceId ?? null,
          access: input.access ?? existingSynced?.access ?? "owner",
          updatedAt: Date.now(),
        };
        store.put(nextSynced, sKey);
        metaStore?.put(toSyncedMeta(nextSynced), metaSyncedKey(owner, mapId));
      }

      if (existingDraft && existingDraft.localGen > input.sentGen) {
        // Step A only: advance causal watermark/baseRevision on newer draft while preserving its dirty content
        const updatedDraft: V2DraftRecord = {
          ...existingDraft,
          ackedGen: Math.max(existingDraft.ackedGen, input.sentGen),
          baseRevision: Math.max(existingDraft.baseRevision, input.newRevision),
          updatedAt: Date.now(),
        };
        store.put(updatedDraft, dKey);
        metaStore?.put(toDraftMeta(updatedDraft), metaDraftKey(owner, mapId, writerId));
        result = { draftCleared: false, preservedNewerDraft: true, syncedRevision };
      } else {
        // Step B: no newer local edit in store -> clear this writer's draft
        store.delete(dKey);
        metaStore?.delete(metaDraftKey(owner, mapId, writerId));
        result = { draftCleared: true, preservedNewerDraft: false, syncedRevision };
      }
    };

    const sReq = store.get(sKey);
    sReq.onsuccess = () => {
      existingSynced = parseV2Synced(sReq.result, owner, mapId, true);
      doneCount += 1;
      if (doneCount === 2) finish();
    };
    const dReq = store.get(dKey);
    dReq.onsuccess = () => {
      existingDraft = parseV2Draft(dReq.result, owner, mapId, true);
      doneCount += 1;
      if (doneCount === 2) finish();
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("本机确认同步状态失败。"));
  });
}

export async function discardDraftCas(
  owner: string,
  mapId: string,
  writerId: string,
  expectedLocalGen: number,
  expectedFingerprint: string,
): Promise<DiscardDraftCasResult> {
  const db = await openDb();
  const key = v2DraftKey(owner, mapId, writerId);
  const useMeta = hasMetaStore(db);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    const getReq = store.get(key);
    let result: DiscardDraftCasResult = { deleted: false, reason: "missing" };
    getReq.onsuccess = () => {
      const existing = parseV2Draft(getReq.result, owner, mapId, true);
      if (!existing) {
        result = { deleted: false, reason: "missing" };
        return;
      }
      if (existing.localGen !== expectedLocalGen || existing.fingerprint !== expectedFingerprint) {
        result = { deleted: false, reason: "changed", current: existing };
        return;
      }
      store.delete(key);
      metaStore?.delete(metaDraftKey(owner, mapId, writerId));
      result = { deleted: true };
    };
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("放弃草稿失败。"));
  });
}

export async function removeCleanSyncedCas(owner: string, mapId: string): Promise<RemoveCleanSyncedResult> {
  const db = await openDb();
  const sKey = v2SyncedKey(owner, mapId);
  const dPref = v2DraftPrefix(owner, mapId);
  const useMeta = hasMetaStore(db);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    let hasPending = false;
    const req = store.openCursor(prefixRange(dPref));
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        if (!hasPending) {
          store.delete(sKey);
          metaStore?.delete(metaSyncedKey(owner, mapId));
        }
        return;
      }
      const draft = parseV2Draft(cursor.value, owner, mapId, true);
      if (!draft) { cursor.continue(); return; }
      const receipt = store.get(draftMigrationKey(draft));
      receipt.onsuccess = () => {
        if (receipt.result?.kind === "migrated" && receipt.result.schema === 2) cursor.continue();
        else hasPending = true;
      };
    };
    tx.oncomplete = () => resolve(hasPending ? { removed: false, reason: "has_pending_drafts" } : { removed: true });
    tx.onabort = () => reject(tx.error ?? new Error("清理本机缓存失败。"));
  });
}

export async function discardCorruptRecord(corruptKey: string): Promise<void> {
  if (!corruptKey.startsWith("v2:corrupt:")) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(corruptKey);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("删除损坏记录失败。"));
  });
}

export async function loadLocal(owner: string | null, id?: string): Promise<LocalDraft | null> {
  if (owner && id) return selectMapDraft(await loadMapState(owner, id))?.draft ?? null;
  const db = await openDb();
  const saved = await new Promise<unknown>((resolve, reject) => {
    const req = db.transaction(STORE_NAME).objectStore(STORE_NAME).get(legacyDocumentKey(owner, id));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  if (saved === undefined) return null;
  const parsed = parseLegacyDraft(owner, saved);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.draft;
}

export async function createLocalMap(owner: string, document: MindmapDocument, workspaceId: string | null): Promise<string> {
  const mapId = crypto.randomUUID();
  await putDraftCas(owner, mapId, CREATION_SEED_WRITER, {
    localGen: 1, ackedGen: 0, baseRevision: 0, document, workspaceId, access: "owner",
  });
  return mapId;
}

export async function saveLocal(owner: string | null, draft: LocalDraft, id?: string): Promise<void> {
  const db = await openDb();
  if (owner === null) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(draft.document, legacyDocumentKey(null));
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("本机存储失败。"));
    });
    return;
  }
  if (id) {
    if (!draft.dirty && draft.revision > 0) {
      await putSyncedCas(owner, id, {
        revision: draft.revision,
        document: draft.document,
        workspaceId: draft.workspaceId,
        access: draft.access,
      });
    } else {
      const writerId = crypto.randomUUID();
      await putDraftCas(owner, id, writerId, {
        localGen: 1,
        ackedGen: 0,
        baseRevision: draft.revision,
        document: draft.document,
        workspaceId: draft.workspaceId,
        access: draft.access,
      });
    }
    return;
  }
  const useMeta = hasMetaStore(db);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const legacyKey = legacyDocumentKey(owner, id);
    tx.objectStore(STORE_NAME).put(draft, legacyKey);
    if (useMeta && id && MAP_ID.test(id)) {
      tx.objectStore(META_STORE_NAME).put(
        toLegacyMeta(owner, id, legacyKey, fingerprintRaw(draft), draft),
        metaLegacyKey(owner, id),
      );
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("本机存储失败。"));
  });
}

export async function listLocalMaps(owner: string): Promise<MindmapSummary[]> {
  const db = await openDb();
  if (hasMetaStore(db)) {
    const ownerPref = metaOwnerPrefix(owner);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(META_STORE_NAME, "readonly");
      const metaStore = tx.objectStore(META_STORE_NAME);
      const valsReq = metaStore.getAll(prefixRange(ownerPref));
      let rows: unknown[] = [];
      valsReq.onsuccess = () => {
        rows = valsReq.result;
      };
      tx.oncomplete = () => {
        const byId = new Map<string, MindmapSummary>();
        const draftCandidates: LocalMapMetaRecord[] = [];
        const legacyCandidates: LocalMapMetaRecord[] = [];

        for (let i = 0; i < rows.length; i += 1) {
          const meta = parseLocalMapMeta(rows[i], owner);
          if (!meta) continue;
          if (meta.access && meta.access !== "owner") continue;
          if (meta.kind === "synced") {
            byId.set(meta.mapId, {
              id: meta.mapId,
              title: meta.title,
              updatedAt: "",
              workspaceId: meta.workspaceId,
              access: "owner",
              hasPendingDraft: false,
            });
          } else if (meta.kind === "draft") {
            draftCandidates.push(meta);
          } else {
            legacyCandidates.push(meta);
          }
        }

        draftCandidates.sort((first, second) => first.updatedAt - second.updatedAt);
        for (const draft of draftCandidates) {
          byId.set(draft.mapId, {
            id: draft.mapId,
            title: draft.title,
            updatedAt: "",
            workspaceId: draft.workspaceId,
            access: "owner",
            hasPendingDraft: true,
          });
        }

        for (const legacy of legacyCandidates) {
          if (byId.has(legacy.mapId)) continue;
          byId.set(legacy.mapId, {
            id: legacy.mapId,
            title: legacy.title,
            updatedAt: "",
            workspaceId: legacy.workspaceId,
            access: "owner",
            hasPendingDraft: legacy.hasPendingDraft,
          });
        }

        resolve(Array.from(byId.values()));
      };
      tx.onabort = () => reject(tx.error ?? new Error("读取本机导图列表失败。"));
    });
  }

  return listLocalMapsFromDocsFallback(db, owner);
}

/**
 * Legacy full-`docs` scan implementation retained for environments or benchmarks
 * comparing v2 full-document deserialization against the v3 `map_meta` fast path.
 */
export async function listLocalMapsFromDocs(owner: string): Promise<MindmapSummary[]> {
  const db = await openDb();
  return listLocalMapsFromDocsFallback(db, owner);
}

function listLocalMapsFromDocsFallback(db: IDBDatabase, owner: string): Promise<MindmapSummary[]> {
  const syncedPref = `v2:synced:${enc(owner)}:`;
  const draftPref = `v2:draft:${enc(owner)}:`;
  const migratedPref = `v2:migrated:${enc(owner)}:`;
  const legacyPref = `google:${owner}:`;

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const byId = new Map<string, MindmapSummary>();
    const migratedKeys = new Set<string>();
    const draftCandidates: { key: string; updatedAt: number; summary: MindmapSummary }[] = [];
    const legacyCandidates: Array<{ key: string; id: string; value: unknown }> = [];

    tx.oncomplete = () => {
      for (const draft of draftCandidates.sort((first, second) => first.updatedAt - second.updatedAt)) {
        if (!migratedKeys.has(draft.key)) byId.set(draft.summary.id, draft.summary);
      }
      for (const item of legacyCandidates) {
        const fp = fingerprintRaw(item.value);
        if (migratedKeys.has(v2MigratedKey(owner, item.key, fp))) continue;
        if (byId.has(item.id)) continue;
        const val = item.value as Record<string, unknown> | null;
        if (val && (!val.access || val.access === "owner")) {
          const parsed = safeParseMindmapDocument(val.document);
          if (parsed.success) {
            byId.set(item.id, {
              id: item.id,
              title: mapTitle(parsed.data),
              updatedAt: "",
              workspaceId: typeof val.workspaceId === "string" ? val.workspaceId : null,
              access: "owner",
              hasPendingDraft: Boolean(val.dirty),
            });
          }
        }
      }
      resolve(Array.from(byId.values()));
    };
    tx.onabort = () => reject(tx.error ?? new Error("读取本机导图列表失败。"));

    const processBatch = (prefix: string, keys: IDBValidKey[], values: unknown[]) => {
      for (let i = 0; i < keys.length; i++) {
        const key = String(keys[i]);
        const value = values[i];
        if (prefix === migratedPref) {
          if (isObject(value) && value.kind === "migrated" && value.schema === 2) migratedKeys.add(key);
        } else if (prefix === syncedPref) {
          const id = decodeURIComponent(key.slice(syncedPref.length));
          if (MAP_ID.test(id)) {
            const rec = parseV2Synced(value, owner, id);
            if (rec && (!rec.access || rec.access === "owner")) {
              byId.set(id, { id, title: mapTitle(rec.document), updatedAt: "", workspaceId: rec.workspaceId ?? null,
                access: "owner", hasPendingDraft: false });
            }
          }
        } else if (prefix === draftPref) {
          const rest = key.slice(draftPref.length);
          const sep = rest.indexOf(":");
          if (sep > 0) {
            const id = decodeURIComponent(rest.slice(0, sep));
            if (MAP_ID.test(id)) {
              const rec = parseV2Draft(value, owner, id);
              if (rec && (!rec.access || rec.access === "owner")) {
                draftCandidates.push({ key: draftMigrationKey(rec), updatedAt: rec.updatedAt, summary: {
                  id, title: mapTitle(rec.document), updatedAt: "", workspaceId: rec.workspaceId ?? null,
                  access: "owner", hasPendingDraft: true,
                } });
              }
            }
          }
        } else if (prefix === legacyPref) {
          const id = key.slice(legacyPref.length);
          if (MAP_ID.test(id)) {
            legacyCandidates.push({ key, id, value });
          }
        }
      }
    };

    for (const prefix of [syncedPref, draftPref, migratedPref, legacyPref]) {
      const range = prefixRange(prefix);
      const keysReq = store.getAllKeys(range);
      const valsReq = store.getAll(range);
      let fetchedKeys: IDBValidKey[] | undefined;
      let fetchedVals: unknown[] | undefined;
      const flush = () => {
        if (fetchedKeys && fetchedVals) processBatch(prefix, fetchedKeys, fetchedVals);
      };
      keysReq.onsuccess = () => { fetchedKeys = keysReq.result; flush(); };
      valsReq.onsuccess = () => { fetchedVals = valsReq.result; flush(); };
    }
  });
}

export function deleteLocal(owner: string, id: string): Promise<void> {
  return deleteLocalMaps(owner, [id]);
}

export async function deleteLocalMaps(owner: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const db = await openDb();
  const useMeta = hasMetaStore(db);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    const synced = ids.map((id) => v2SyncedKey(owner, id));
    const legacy = ids.map((id) => legacyDocumentKey(owner, id));
    const drafts = ids.map((id) => v2DraftPrefix(owner, id));
    const migrated = `v2:migrated:${enc(owner)}:`;
    deleteIndexedKeys(store, synced);
    deleteIndexedKeys(store, legacy);
    deleteIndexedKeys(store, drafts, "prefix");
    deleteIndexedKeys(store, drafts.map((key) => migrated + enc(key)), "prefix");
    deleteIndexedKeys(store, synced.map((key) => migrated + enc(key) + ":"), "prefix");
    deleteIndexedKeys(store, legacy.map((key) => migrated + enc(key) + ":"), "prefix");
    if (metaStore) {
      deleteIndexedKeys(metaStore, ids.map((id) => metaSyncedKey(owner, id)));
      deleteIndexedKeys(metaStore, ids.map((id) => metaLegacyKey(owner, id)));
      deleteIndexedKeys(metaStore, ids.map((id) => metaDraftPrefix(owner, id)), "prefix");
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("本机导图删除失败。"));
  });
}

export async function updateLocalMapWorkspace(owner: string, id: string, workspaceId: string | null): Promise<void> {
  const db = await openDb();
  const sKey = v2SyncedKey(owner, id);
  const dPref = v2DraftPrefix(owner, id);
  const legacyK = legacyDocumentKey(owner, id);
  const useMeta = hasMetaStore(db);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    for (const key of [sKey, legacyK]) {
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result;
        if (isObject(val)) {
          store.put({ ...val, workspaceId }, key);
        }
      };
    }
    const cursorReq = store.openCursor(prefixRange(dPref));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      const val = cursor.value;
      if (isObject(val)) {
        cursor.update({ ...val, workspaceId });
      }
      cursor.continue();
    };
    if (metaStore) {
      for (const mKey of [metaSyncedKey(owner, id), metaLegacyKey(owner, id)]) {
        const req = metaStore.get(mKey);
        req.onsuccess = () => {
          const val = req.result;
          if (isObject(val)) {
            metaStore.put({ ...val, workspaceId }, mKey);
          }
        };
      }
      const metaDraftCursor = metaStore.openCursor(prefixRange(metaDraftPrefix(owner, id)));
      metaDraftCursor.onsuccess = () => {
        const cursor = metaDraftCursor.result;
        if (!cursor) return;
        const val = cursor.value;
        if (isObject(val)) {
          cursor.update({ ...val, workspaceId });
        }
        cursor.continue();
      };
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("更新本机工作空间信息失败。"));
  });
}

export async function clearAllLocalOwnerData(owner: string): Promise<void> {
  const db = await openDb();
  const useMeta = hasMetaStore(db);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    deleteIndexedKeys(
      store,
      [
        `v2:synced:${enc(owner)}:`,
        `v2:draft:${enc(owner)}:`,
        `v2:corrupt:${enc(owner)}:`,
        `v2:migrated:${enc(owner)}:`,
        `google:${owner}:`,
      ],
      "prefix",
    );
    if (metaStore) {
      deleteIndexedKeys(metaStore, [metaOwnerPrefix(owner)], "prefix");
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("本机账号数据清理失败。"));
  });
}

export async function detachLocalWorkspace(owner: string, workspaceId: string): Promise<void> {
  const db = await openDb();
  const prefixes = [
    `v2:synced:${enc(owner)}:`,
    `v2:draft:${enc(owner)}:`,
    `google:${owner}:`,
  ];
  const useMeta = hasMetaStore(db);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(useMeta ? [STORE_NAME, META_STORE_NAME] : STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const metaStore = useMeta ? tx.objectStore(META_STORE_NAME) : null;
    for (const prefix of prefixes) {
      const req = store.openCursor(prefixRange(prefix));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const val = cursor.value;
        if (isObject(val) && val.workspaceId === workspaceId) {
          cursor.update({ ...val, workspaceId: null });
        }
        cursor.continue();
      };
    }
    if (metaStore) {
      const req = metaStore.openCursor(prefixRange(metaOwnerPrefix(owner)));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const val = cursor.value;
        if (isObject(val) && val.workspaceId === workspaceId) {
          cursor.update({ ...val, workspaceId: null });
        }
        cursor.continue();
      };
    }
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("更新本机工作空间信息失败。"));
  });
}
