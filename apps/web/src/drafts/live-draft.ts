import type { MindmapDocument, PeerPresence } from "@mindmap/core";
import type { LoroSyncAdapter } from "@mindmap/core/loro";
import { getWebMessages } from "../i18n.js";
import { sameDocumentFast } from "../persistence.js";
import { CloudError, readCloud, seedCloud, writeCloud } from "./cloud.js";
import { base64ToBytes, bytesToBase64, CollabSession } from "./collab.js";
import { restoreJsonDraft } from "./legacy-branches.js";
import { MAP_ID, MAX_CHECKPOINT_B64, type CachedLiveCheckpoint, type CloudDraft, type DraftHistory, type LiveCheckpoint } from "./shared.js";

interface Handlers {
  open(adapter: LoroSyncAdapter): void;
  change(doc: MindmapDocument, remote: boolean): void;
  peers(peers: PeerPresence[]): void;
  refresh(): void;
  sessionChanged?: (session: CollabSession | undefined) => void;
}

function invalidCheckpoint() { return new CloudError(502, getWebMessages().editorWorkspace.invalidCheckpoint); }

function makeCheckpoint(bytes: Uint8Array, room: string, cursor: number, preencodedB64?: string): LiveCheckpoint {
  if (Math.ceil(bytes.byteLength / 3) * 4 > MAX_CHECKPOINT_B64) throw new CloudError(413, getWebMessages().editorWorkspace.fullHistory);
  return { room, cursor, snapshot: preencodedB64 ?? bytesToBase64(bytes) };
}

export class LiveDraft {
  private active?: { adapter: LoroSyncAdapter; room: string };
  private loaded?: { draft: CloudDraft; adapter: LoroSyncAdapter; snapshotBytes: Uint8Array };
  private syncedKnown?: { revision: number; room: string; cursor: number; snapshot: Uint8Array; doc: MindmapDocument };
  private unsubscribe?: () => void;
  private closed = false;
  private mergingCheckpoint = false;
  private snapshot?: { adapter: LoroSyncAdapter; version: ReturnType<LoroSyncAdapter["getVersion"]>; bytes: Uint8Array; b64?: string };
  private soloPrivate: boolean;
  private isNewLocalSeed = false;
  private inFlightConditionalRead?: Promise<CloudDraft>;
  private lastWriteStartedAt = 0;
  private burstWriteCount = 0;
  session?: CollabSession;

  constructor(private readonly ctor: typeof LoroSyncAdapter, private readonly owner: string, private readonly id: string,
    private readonly name: string, private readonly handlers: Handlers, soloPrivate = false) {
    this.soloPrivate = soloPrivate;
  }

  /**
   * Marks this map as a brand-new local `rev:0` creation seed so the initial conditional
   * `read(owner, id, true)` skips an unnecessary cloud `GET /api/mindmaps/:id` round-trip
   * (returning `{ revision: 0, document: null }` locally; if the map already exists in cloud,
   * the subsequent `PUT` with `If-Match: "0"` returns 409 and reconciles via a full read).
   */
  markNewLocalSeed(isNew = true) {
    this.isNewLocalSeed = isNew;
  }

  setSoloPrivate(solo: boolean) {
    this.soloPrivate = solo;
    this.session?.setSoloPrivate(solo);
  }

  captureHistory = (doc: MindmapDocument): DraftHistory | undefined => {
    if (!this.active || !sameDocumentFast(this.active.adapter.getDocument(), doc)) return undefined;
    // The caller owns its bytes; never expose the cached buffer for mutation.
    return { room: this.active.room, snapshot: this.cachedSnapshot(this.active.adapter).bytes.slice() };
  };

  captureSyncedCheckpoint = (doc: MindmapDocument): CachedLiveCheckpoint | undefined => {
    if (this.loaded?.draft.checkpoint && this.loaded.draft.document === doc) {
      return {
        room: this.loaded.draft.checkpoint.room,
        cursor: this.loaded.draft.checkpoint.cursor,
        snapshot: this.loaded.snapshotBytes.slice(),
      };
    }
    if (this.active && this.active.adapter.getDocument() === doc) {
      return {
        room: this.active.room,
        cursor: this.session?.cursor ?? 0,
        snapshot: this.cachedSnapshot(this.active.adapter).bytes.slice(),
      };
    }
    return undefined;
  };

  private cachedSnapshot(adapter: LoroSyncAdapter) {
    const version = adapter.getVersion();
    if (!this.snapshot || this.snapshot.adapter !== adapter || this.snapshot.version.compare(version) !== 0) {
      this.snapshot = { adapter, version, bytes: adapter.exportSnapshot() };
    }
    return this.snapshot;
  }

  show = (doc: MindmapDocument, history?: DraftHistory, syncedCheckpoint?: CachedLiveCheckpoint, syncedRevision?: number) => {
    if (history) {
      let adapter: LoroSyncAdapter;
      try { adapter = this.ctor.fromSnapshot(history.snapshot); } catch { throw invalidCheckpoint(); }
      if (!sameDocumentFast(adapter.getDocument(), doc)) throw invalidCheckpoint();
      this.bind(adapter, undefined, 0, history.room);
      return;
    }
    const saved = this.loaded;
    if (saved?.draft.document && sameDocumentFast(saved.draft.document, doc)) {
      this.bind(saved.adapter, saved.draft.checkpoint!, saved.draft.revision, undefined, saved.draft.document);
      return;
    }
    if (syncedCheckpoint && syncedRevision && syncedRevision > 0) {
      try {
        const adapter = this.ctor.fromSnapshot(syncedCheckpoint.snapshot);
        if (sameDocumentFast(adapter.getDocument(), doc)) {
          this.syncedKnown = {
            revision: syncedRevision,
            room: syncedCheckpoint.room,
            cursor: syncedCheckpoint.cursor,
            snapshot: syncedCheckpoint.snapshot,
            doc,
          };
          this.bind(adapter, { room: syncedCheckpoint.room, cursor: syncedCheckpoint.cursor, snapshot: "" }, syncedRevision, undefined, doc);
          return;
        }
      } catch {
        // Ignore stale or unreadable local synced snapshot and fall back cleanly.
      }
    }
    this.bind(new this.ctor(doc));
  };

  private bind(adapter: LoroSyncAdapter, checkpoint?: LiveCheckpoint, revision = 0, room = checkpoint?.room ?? crypto.randomUUID(), confirmedDocument?: MindmapDocument) {
    if (this.closed) return;
    const hadSession = this.session !== undefined;
    this.session?.close();
    this.session = undefined;
    if (hadSession && !checkpoint) this.handlers.sessionChanged?.(undefined);
    this.unsubscribe?.();
    this.active = { adapter, room };
    this.snapshot = undefined;
    this.unsubscribe = adapter.subscribe((doc) => this.handlers.change(doc, this.mergingCheckpoint || (this.session?.isApplyingRemote() ?? false)));
    this.handlers.open(adapter);
    if (checkpoint) this.connect(revision, checkpoint.cursor, undefined, confirmedDocument);
  }

  private connect(revision: number, cursor: number, unsentSince?: ReturnType<LoroSyncAdapter["getVersion"]>, confirmedDocument?: MindmapDocument) {
    if (!this.active || this.closed) return;
    const session = new CollabSession(this.owner, this.id, this.name, this.active.adapter, false, this.handlers.peers,
      this.active.room, cursor, revision, this.handlers.refresh, this.soloPrivate, confirmedDocument);
    this.session = session;
    this.handlers.sessionChanged?.(session);
    session.start(unsentSince);
    return session;
  }

  close() {
    this.closed = true;
    this.unsubscribe?.();
    const hadSession = this.session !== undefined;
    this.session?.close();
    this.session = undefined;
    if (hadSession) this.handlers.sessionChanged?.(undefined);
    this.snapshot = undefined;
  }

  read = async (owner: string, id: string, allowConditional = false): Promise<CloudDraft> => {
    if (allowConditional && this.isNewLocalSeed && !this.syncedKnown && !this.loaded && !this.session) {
      this.isNewLocalSeed = false;
      return { revision: 0, document: null };
    }
    if (allowConditional && this.inFlightConditionalRead) {
      return this.inFlightConditionalRead;
    }
    const runRead = async (): Promise<CloudDraft> => {
      const known = allowConditional && this.syncedKnown && this.active?.room === this.syncedKnown.room
        ? { revision: this.syncedKnown.revision, room: this.syncedKnown.room }
        : undefined;
      let remote = await readCloud(owner, id, true, known);
      if (this.closed) return remote;
      if (remote.notModified && this.syncedKnown && known && remote.revision === known.revision) {
        return { revision: this.syncedKnown.revision, document: this.syncedKnown.doc, notModified: true };
      }
      if (!remote.document) return remote;
      if (remote.checkpoint === null) {
        const seed = new this.ctor(remote.document);
        const checkpoint = makeCheckpoint(seed.exportSnapshot(), crypto.randomUUID(), 0);
        try {
          await seedCloud(owner, id, remote.revision, checkpoint);
          remote = { ...remote, checkpoint };
        } catch (error) {
          if (!(error instanceof CloudError && error.status === 409)) throw error;
          remote = await readCloud(owner, id, true);
          if (!remote.checkpoint) throw invalidCheckpoint();
        }
      }
      if (this.closed) return remote;
      if (!remote.checkpoint || !remote.document) throw invalidCheckpoint();
      const checkpoint = remote.checkpoint;
      if (!MAP_ID.test(checkpoint.room) || !Number.isSafeInteger(checkpoint.cursor) || checkpoint.cursor < 0 || typeof checkpoint.snapshot !== "string" || !checkpoint.snapshot || checkpoint.snapshot.length > MAX_CHECKPOINT_B64) throw invalidCheckpoint();
      let adapter: LoroSyncAdapter;
      let snapshotBytes: Uint8Array;
      try {
        snapshotBytes = base64ToBytes(checkpoint.snapshot);
        adapter = this.ctor.fromSnapshot(snapshotBytes);
      } catch { throw invalidCheckpoint(); }
      if (!sameDocumentFast(adapter.getDocument(), remote.document)) throw invalidCheckpoint();
      this.isNewLocalSeed = false;
      this.loaded = { draft: remote, adapter, snapshotBytes };
      this.syncedKnown = {
        revision: remote.revision,
        room: checkpoint.room,
        cursor: checkpoint.cursor,
        snapshot: snapshotBytes,
        doc: remote.document,
      };
      return remote;
    };
    if (!allowConditional) {
      return runRead();
    }
    const promise = runRead().finally(() => {
      if (this.inFlightConditionalRead === promise) this.inFlightConditionalRead = undefined;
    });
    this.inFlightConditionalRead = promise;
    return promise;
  };

  merge = (remote: CloudDraft): boolean => {
    if (this.closed || !remote.document || !remote.checkpoint || this.loaded?.draft !== remote || !this.active) return false;
    if (this.session?.room === remote.checkpoint.room) {
      if (!this.session.applyRemoteBytes(base64ToBytes(remote.checkpoint.snapshot))) throw invalidCheckpoint();
      this.session.observeSavedDocument(remote.revision, remote.document);
      this.session.cursor = Math.max(this.session.cursor, remote.checkpoint.cursor);
      return true;
    }
    if (this.active.room === remote.checkpoint.room) {
      this.mergingCheckpoint = true;
      try {
        if (!this.active.adapter.importUpdates(base64ToBytes(remote.checkpoint.snapshot))) throw invalidCheckpoint();
      } finally { this.mergingCheckpoint = false; }
      this.connect(remote.revision, remote.checkpoint.cursor, this.loaded.adapter.getVersion(), remote.document);
      return true;
    }
    if (!sameDocumentFast(this.active.adapter.getDocument(), remote.document)) return false;
    this.bind(this.loaded.adapter, remote.checkpoint, remote.revision, undefined, remote.document);
    return true;
  };

  keepLocal = async (remote: CloudDraft, local: MindmapDocument, overwrite = true) => {
    if (this.closed || !remote.document || !remote.checkpoint || this.loaded?.draft !== remote) return;
    if (this.session?.room === remote.checkpoint.room && this.active && sameDocumentFast(this.active.adapter.getDocument(), local)) {
      const compared = this.active.adapter.getVersion().compare(this.loaded.adapter.getVersion());
      if (compared === 0 || compared === 1) return;
    }
    const previous = this.active?.adapter.getDocument();
    const { adapter, cursor } = await restoreJsonDraft(this.ctor, remote.checkpoint, remote.revision, local, this.owner, this.id, overwrite);
    if (this.closed || this.loaded?.draft !== remote || previous !== this.active?.adapter.getDocument()) throw new CloudError(409, getWebMessages().sync.conflictDetail);
    this.bind(adapter, { ...remote.checkpoint, cursor }, remote.revision, undefined, remote.document);
  };

  /**
   * Returns a recommended cloud-flush backoff delay (ms) when large snapshots are saved
   * back-to-back, helping callers coalesce rapid heavy flushes cleanly.
   */
  recommendedWriteBackoffMs(): number {
    if (!this.snapshot) return 2_500;
    const bytes = this.snapshot.bytes.byteLength;
    if (bytes < 128 * 1024 && this.burstWriteCount < 3) return 2_500;
    const sizeFactor = bytes >= 512 * 1024 ? 2 : bytes >= 128 * 1024 ? 1.5 : 1;
    const burstFactor = Math.min(2, 1 + Math.max(0, this.burstWriteCount - 2) * 0.25);
    return Math.min(10_000, Math.round(2_500 * sizeFactor * burstFactor));
  }

  write = async (owner: string, id: string, revision: number, doc: MindmapDocument, workspaceId?: string | null) => {
    if (!this.active || this.closed || id !== this.id) throw invalidCheckpoint();
    if (!this.session && revision && this.loaded?.draft.revision === revision) await this.keepLocal(this.loaded.draft, doc, false);
    const active = this.active;
    if (!sameDocumentFast(active.adapter.getDocument(), doc)) throw new CloudError(409, getWebMessages().editorWorkspace.invalidCheckpoint);
    const now = Date.now();
    this.burstWriteCount = now - this.lastWriteStartedAt < 5_000 ? this.burstWriteCount + 1 : 1;
    this.lastWriteStartedAt = now;
    this.isNewLocalSeed = false;
    const cached = this.cachedSnapshot(active.adapter);
    const checkpoint = makeCheckpoint(cached.bytes, active.room, this.session?.cursor ?? 0, cached.b64);
    cached.b64 ??= checkpoint.snapshot;
    const version = active.adapter.getVersion();
    const savingSession = this.session;
    const watermark = savingSession?.queueWatermark() ?? 0;
    const result = await writeCloud(owner, id, revision, doc, workspaceId, checkpoint);
    if (!this.closed && this.active === active) {
      if (!this.syncedKnown || this.syncedKnown.revision <= result) {
        this.syncedKnown = {
          revision: result,
          room: active.room,
          cursor: checkpoint.cursor,
          snapshot: cached.bytes,
          doc,
        };
      }
      const known = this.syncedKnown;
      if (known.revision > result) {
        // A read may finish while this PUT's response is in flight. Its newer
        // committed state wins even when the caller has not merged it yet.
        if (known.room !== active.room) throw new CloudError(409, getWebMessages().sync.conflictDetail);
        this.session?.observeSavedDocument(known.revision, known.doc);
      }
      if (savingSession && this.session === savingSession) {
        savingSession.saved(result, watermark, doc, checkpoint.snapshot);
      } else if (this.session && this.session.revision > result) {
        // A remote merge created this newer session while the first save was
        // pending. Keep its queue and reject the obsolete ACK in place.
        this.session.saved(result, 0, doc, checkpoint.snapshot);
      } else {
        // A first save can finish after more local edits, or after a remote
        // read. Use the newest confirmed JSON as baseline, while capturing
        // unsent edits from this PUT's version, never from the live adapter.
        const cursor = Math.max(checkpoint.cursor, known.cursor, this.session?.cursor ?? 0);
        this.session?.close();
        this.session = undefined;
        const session = this.connect(known.revision, cursor, version, known.doc);
        session?.saved(result, 0, doc, checkpoint.snapshot);
      }
    }
    return result;
  };
}
