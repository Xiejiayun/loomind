import { sameDocument, type MindmapDocument, type PeerPresence } from "@mindmap/core";
import type { LoroSyncAdapter } from "@mindmap/core/loro";
import { getWebMessages } from "../i18n.js";
import { CloudError, readCloud, seedCloud, writeCloud } from "./cloud.js";
import { base64ToBytes, bytesToBase64, CollabSession } from "./collab.js";
import { restoreJsonDraft } from "./legacy-branches.js";
import { MAP_ID, MAX_CHECKPOINT_B64, type CachedLiveCheckpoint, type CloudDraft, type DraftHistory, type LiveCheckpoint } from "./shared.js";

interface Handlers {
  open(adapter: LoroSyncAdapter): void;
  change(doc: MindmapDocument, remote: boolean): void;
  peers(peers: PeerPresence[]): void;
  refresh(): void;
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
  session?: CollabSession;

  constructor(private readonly ctor: typeof LoroSyncAdapter, private readonly owner: string, private readonly id: string,
    private readonly name: string, private readonly handlers: Handlers, soloPrivate = false) {
    this.soloPrivate = soloPrivate;
  }

  setSoloPrivate(solo: boolean) {
    this.soloPrivate = solo;
    this.session?.setSoloPrivate(solo);
  }

  captureHistory = (doc: MindmapDocument): DraftHistory | undefined => {
    if (!this.active || !sameDocument(this.active.adapter.getDocument(), doc)) return undefined;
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
      if (!sameDocument(adapter.getDocument(), doc)) throw invalidCheckpoint();
      this.bind(adapter, undefined, 0, history.room);
      return;
    }
    const saved = this.loaded;
    if (saved?.draft.document && sameDocument(saved.draft.document, doc)) {
      this.bind(saved.adapter, saved.draft.checkpoint!, saved.draft.revision);
      return;
    }
    if (syncedCheckpoint && syncedRevision && syncedRevision > 0) {
      try {
        const adapter = this.ctor.fromSnapshot(syncedCheckpoint.snapshot);
        if (sameDocument(adapter.getDocument(), doc)) {
          this.syncedKnown = {
            revision: syncedRevision,
            room: syncedCheckpoint.room,
            cursor: syncedCheckpoint.cursor,
            snapshot: syncedCheckpoint.snapshot,
            doc,
          };
          this.bind(adapter, { room: syncedCheckpoint.room, cursor: syncedCheckpoint.cursor, snapshot: "" }, syncedRevision);
          return;
        }
      } catch {
        // Ignore stale or unreadable local synced snapshot and fall back cleanly.
      }
    }
    this.bind(new this.ctor(doc));
  };

  private bind(adapter: LoroSyncAdapter, checkpoint?: LiveCheckpoint, revision = 0, room = checkpoint?.room ?? crypto.randomUUID()) {
    if (this.closed) return;
    this.session?.close();
    this.session = undefined;
    this.unsubscribe?.();
    this.active = { adapter, room };
    this.snapshot = undefined;
    this.unsubscribe = adapter.subscribe((doc) => this.handlers.change(doc, this.mergingCheckpoint || (this.session?.isApplyingRemote() ?? false)));
    this.handlers.open(adapter);
    if (checkpoint) this.connect(revision, checkpoint.cursor);
  }

  private connect(revision: number, cursor: number, unsentSince?: ReturnType<LoroSyncAdapter["getVersion"]>) {
    if (!this.active || this.closed) return;
    this.session = new CollabSession(this.owner, this.id, this.name, this.active.adapter, false, this.handlers.peers,
      this.active.room, cursor, revision, this.handlers.refresh, this.soloPrivate);
    this.session.start(unsentSince);
  }

  close() { this.closed = true; this.unsubscribe?.(); this.session?.close(); this.snapshot = undefined; }

  read = async (owner: string, id: string, allowConditional = false): Promise<CloudDraft> => {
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
    if (!sameDocument(adapter.getDocument(), remote.document)) throw invalidCheckpoint();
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

  merge = (remote: CloudDraft): boolean => {
    if (this.closed || !remote.document || !remote.checkpoint || this.loaded?.draft !== remote || !this.active) return false;
    if (this.session?.room === remote.checkpoint.room) {
      if (!this.session.applyRemoteBytes(base64ToBytes(remote.checkpoint.snapshot))) throw invalidCheckpoint();
      this.session.revision = Math.max(this.session.revision, remote.revision);
      this.session.cursor = Math.max(this.session.cursor, remote.checkpoint.cursor);
      return true;
    }
    if (this.active.room === remote.checkpoint.room) {
      this.mergingCheckpoint = true;
      try {
        if (!this.active.adapter.importUpdates(base64ToBytes(remote.checkpoint.snapshot))) throw invalidCheckpoint();
      } finally { this.mergingCheckpoint = false; }
      this.connect(remote.revision, remote.checkpoint.cursor, this.loaded.adapter.getVersion());
      return true;
    }
    if (!sameDocument(this.active.adapter.getDocument(), remote.document)) return false;
    this.bind(this.loaded.adapter, remote.checkpoint, remote.revision);
    return true;
  };

  keepLocal = async (remote: CloudDraft, local: MindmapDocument, overwrite = true) => {
    if (this.closed || !remote.checkpoint || this.loaded?.draft !== remote) return;
    if (this.session?.room === remote.checkpoint.room && this.active && sameDocument(this.active.adapter.getDocument(), local)) {
      const compared = this.active.adapter.getVersion().compare(this.loaded.adapter.getVersion());
      if (compared === 0 || compared === 1) return;
    }
    const previous = this.active?.adapter.getDocument();
    const { adapter, cursor } = await restoreJsonDraft(this.ctor, remote.checkpoint, remote.revision, local, this.owner, this.id, overwrite);
    if (this.closed || this.loaded?.draft !== remote || previous !== this.active?.adapter.getDocument()) throw new CloudError(409, getWebMessages().sync.conflictDetail);
    this.bind(adapter, { ...remote.checkpoint, cursor }, remote.revision);
  };

  write = async (owner: string, id: string, revision: number, doc: MindmapDocument, workspaceId?: string | null) => {
    if (!this.active || this.closed || id !== this.id) throw invalidCheckpoint();
    if (!this.session && revision && this.loaded?.draft.revision === revision) await this.keepLocal(this.loaded.draft, doc, false);
    const active = this.active;
    if (!sameDocument(active.adapter.getDocument(), doc)) throw new CloudError(409, getWebMessages().editorWorkspace.invalidCheckpoint);
    const cached = this.cachedSnapshot(active.adapter);
    const checkpoint = makeCheckpoint(cached.bytes, active.room, this.session?.cursor ?? 0, cached.b64);
    cached.b64 ??= checkpoint.snapshot;
    const version = active.adapter.getVersion();
    const watermark = this.session?.queueWatermark();
    const result = await writeCloud(owner, id, revision, doc, workspaceId, checkpoint);
    if (!this.closed && this.active === active) {
      this.syncedKnown = {
        revision: result,
        room: active.room,
        cursor: checkpoint.cursor,
        snapshot: cached.bytes,
        doc,
      };
      if (this.session) this.session.saved(result, watermark);
      else this.connect(result, checkpoint.cursor, version);
    }
    return result;
  };
}
