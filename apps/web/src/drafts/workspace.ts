import { sameDocument, type MindmapDocument } from "@mindmap/core";
import { getWebMessages } from "../i18n.js";
import {
  cachedDocumentDigest,
  confirmUploadCas,
  CREATION_SEED_WRITER,
  discardCorruptRecord,
  discardDraftCas,
  loadLocal,
  loadMapState,
  putDraftCas,
  putSyncedCas,
  removeCleanSyncedCas,
  saveLocal,
  selectMapDraft,
  v2DraftKey,
  type ConfirmUploadCasInput,
  type ConfirmUploadCasResult,
  type DiscardDraftCasResult,
  type LoadedMapState,
  type PutDraftCasInput,
  type RecoverySource,
  type RemoveCleanSyncedResult,
  type V2CorruptRecord,
  type V2DraftRecord,
} from "../persistence.js";
import { documentFromTopic } from "../outline.js";
import { CloudError, readCloud, readRevision, writeCloud } from "./cloud.js";
import { recoverLegacyBranches } from "./legacy-branches.js";
import type { CachedLiveCheckpoint, CloudDraft, DraftHistory, LocalDraft, MapAccess } from "./shared.js";

export type SyncStatus =
  | "connecting"
  | "conflict"
  | "pending"
  | "synced"
  | "syncing"
  | "ready"
  | "unsynced"
  | "remote_unavailable";

export interface SyncState {
  label: string;
  detail: string;
  conflict?: boolean;
  remoteUnavailable?: boolean;
  corruptCount?: number;
  otherDraftCount?: number;
  status?: SyncStatus;
}

export interface WorkspaceStorage {
  captureHistory?: (document: MindmapDocument) => DraftHistory | undefined;
  captureSyncedCheckpoint?: (document: MindmapDocument) => CachedLiveCheckpoint | undefined;
  mergeLive?: (remote: CloudDraft) => boolean;
  keepLiveLocal?: (remote: CloudDraft, doc: MindmapDocument) => Promise<void> | void;
  loadLocal: (owner: string | null, id?: string) => Promise<LocalDraft | null>;
  saveLocal: (owner: string | null, draft: LocalDraft, id?: string) => Promise<void>;
  readCloud: (owner: string, id: string, allowConditional?: boolean) => Promise<CloudDraft>;
  readRevision?: (owner: string, id: string, revision: number) => Promise<{ revision: number; document: MindmapDocument }>;
  writeCloud: (owner: string, id: string, revision: number, document: MindmapDocument, workspaceId?: string | null) => Promise<number>;
  loadMapState?: (owner: string, mapId: string) => Promise<LoadedMapState>;
  putSyncedCas?: typeof putSyncedCas;
  putDraftCas?: (
    owner: string,
    mapId: string,
    writerId: string,
    input: PutDraftCasInput,
  ) => Promise<{ written: boolean; record: V2DraftRecord | null }>;
  confirmUploadCas?: (
    owner: string,
    mapId: string,
    writerId: string,
    input: ConfirmUploadCasInput,
  ) => Promise<ConfirmUploadCasResult>;
  discardDraftCas?: (
    owner: string,
    mapId: string,
    writerId: string,
    expectedLocalGen: number,
    expectedFingerprint: string,
  ) => Promise<DiscardDraftCasResult>;
  removeCleanSyncedCas?: (owner: string, mapId: string) => Promise<RemoveCleanSyncedResult>;
  discardCorruptRecord?: (corruptKey: string) => Promise<void>;
}

export const DEFAULT_STORAGE: WorkspaceStorage = {
  loadLocal,
  saveLocal,
  readCloud,
  readRevision,
  writeCloud,
  loadMapState,
  putSyncedCas,
  putDraftCas,
  confirmUploadCas,
  discardDraftCas,
  removeCleanSyncedCas,
  discardCorruptRecord,
};

function syncMessages() {
  return getWebMessages().sync;
}

function deduplicateDrafts(drafts: V2DraftRecord[]): V2DraftRecord[] {
  const seen = new Set<string>();
  const out: V2DraftRecord[] = [];
  for (const d of drafts) {
    if (seen.has(d.fingerprint)) continue;
    seen.add(d.fingerprint);
    out.push(d);
  }
  return out;
}

export class DraftWorkspace {
  readonly writerId = crypto.randomUUID();

  private draft?: LocalDraft;
  private localReady = false;
  private closed = false;
  private cacheReadable = true;
  private needsLocalSave = false;
  private pullingRequired = true;
  private running = false;
  private conflicted = false;
  private remoteUnavailable = false;
  private hasBeenSyncedToCloud = false;
  private localGen = 0;
  private ackedGen = 0;
  private pendingEditGen = 0;
  private confirmedBaseRevision = 0;
  private recoveredFrom?: RecoverySource;
  private otherDrafts: V2DraftRecord[] = [];
  private corruptRecords: V2CorruptRecord[] = [];
  private lastStatusBase?: SyncState;
  private lastEmittedStatus?: SyncState;
  private localTimer?: ReturnType<typeof setTimeout>;
  private cloudTimer?: ReturnType<typeof setTimeout>;
  private remoteRefreshTimer?: ReturnType<typeof setTimeout>;
  private acceptedRemoteDigests = new Set<string>();

  constructor(
    private owner: string | null,
    private id: string | null,
    private show: (
      document: MindmapDocument,
      history?: DraftHistory,
      syncedCheckpoint?: CachedLiveCheckpoint,
      syncedRevision?: number,
    ) => void,
    private status: (state: SyncState) => void,
    private localError: (message: string) => void,
    private storage: WorkspaceStorage = DEFAULT_STORAGE,
    private workspaceId?: string | null,
    private access?: MapAccess,
    private onPendingEditChange?: (pending: boolean) => void,
  ) {}

  private usesV2(): boolean {
    return Boolean(
      this.owner &&
        this.id &&
        this.storage.loadMapState &&
        this.storage.putSyncedCas &&
        this.storage.putDraftCas &&
        this.storage.confirmUploadCas,
    );
  }

  private emitStatus(base: SyncState) {
    if (this.closed) return;
    this.lastStatusBase = base;
    const next: SyncState = {
      ...base,
      corruptCount: this.corruptRecords.length,
      otherDraftCount: this.otherDrafts.length,
    };
    const prev = this.lastEmittedStatus;
    if (
      prev &&
      prev.status !== "unsynced" &&
      prev.status !== "conflict" &&
      prev.status !== "remote_unavailable" &&
      prev.status === next.status &&
      prev.label === next.label &&
      prev.detail === next.detail &&
      Boolean(prev.conflict) === Boolean(next.conflict) &&
      Boolean(prev.remoteUnavailable) === Boolean(next.remoteUnavailable) &&
      prev.corruptCount === next.corruptCount &&
      prev.otherDraftCount === next.otherDraftCount
    ) {
      return;
    }
    this.lastEmittedStatus = next;
    this.status(next);
  }

  private reemitStatus() {
    if (this.lastStatusBase) {
      this.emitStatus(this.lastStatusBase);
    }
  }

  setWorkspaceId(workspaceId: string | null) {
    this.workspaceId = workspaceId;
    if (this.draft) {
      this.draft = { ...this.draft, workspaceId };
    }
  }

  private conflictState(): SyncState {
    const s = syncMessages();
    return { label: s.conflictLabel, detail: s.conflictDetail, conflict: true, status: "conflict" };
  }

  private pendingState(): SyncState {
    const s = syncMessages();
    return { label: s.pendingLabel, detail: s.pendingDetail, status: "pending" };
  }

  private syncedState(): SyncState {
    const s = syncMessages();
    return { label: s.syncedLabel, detail: s.syncedDetail, status: "synced" };
  }

  private remoteUnavailableState(): SyncState {
    const s = syncMessages();
    return {
      label: s.remoteUnavailableLabel,
      detail: s.remoteUnavailableDetail,
      remoteUnavailable: true,
      status: "remote_unavailable",
    };
  }

  private withScope(draft: LocalDraft): LocalDraft {
    if (this.workspaceId === undefined && this.access === undefined) return draft;
    return {
      ...draft,
      workspaceId: this.workspaceId ?? draft.workspaceId ?? null,
      access: this.access ?? draft.access ?? "owner",
    };
  }

  getCorruptRecords(): readonly V2CorruptRecord[] {
    return this.corruptRecords;
  }

  getOtherDrafts(): readonly V2DraftRecord[] {
    return this.otherDrafts;
  }

  exportCurrentJson(): string | null {
    if (!this.draft) return null;
    return JSON.stringify(this.draft.document, null, 2);
  }

  exportCorruptRecordJson(corruptKey: string): string | null {
    const found = this.corruptRecords.find((r) => r.corruptKey === corruptKey);
    if (!found) return null;
    return JSON.stringify(
      {
        corruptKey: found.corruptKey,
        sourceKey: found.sourceKey,
        sourceFingerprint: found.sourceFingerprint,
        error: found.error,
        capturedAt: found.capturedAt,
        raw: found.raw,
      },
      null,
      2,
    );
  }

  async discardCorrupt(corruptKey: string): Promise<void> {
    if (!this.storage.discardCorruptRecord) return;
    await this.storage.discardCorruptRecord(corruptKey);
    this.corruptRecords = this.corruptRecords.filter((r) => r.corruptKey !== corruptKey);
    if (!this.closed) {
      if (this.corruptRecords.length === 0) {
        this.localError("");
      }
      this.reemitStatus();
    }
  }

  async discardOtherDraft(
    writerId: string,
    expectedLocalGen: number,
    expectedFingerprint: string,
  ): Promise<DiscardDraftCasResult> {
    if (!this.owner || !this.id || !this.storage.discardDraftCas) {
      return { deleted: false, reason: "missing" };
    }
    const res = await this.storage.discardDraftCas(
      this.owner,
      this.id,
      writerId,
      expectedLocalGen,
      expectedFingerprint,
    );
    if (res.deleted) {
      this.otherDrafts = this.otherDrafts.filter((d) => d.writerId !== writerId);
    } else if (res.reason === "changed") {
      this.otherDrafts = deduplicateDrafts(
        this.otherDrafts.map((d) => (d.writerId === writerId ? res.current : d)),
      );
    }
    if (!this.closed) this.reemitStatus();
    return res;
  }

  async saveAsNewMap(newId = crypto.randomUUID()): Promise<string | null> {
    if (!this.owner || !this.draft) return null;
    const doc = this.draft.document;
    const nextDraft: LocalDraft = {
      document: doc,
      revision: 0,
      dirty: true,
      workspaceId: null,
      access: "owner",
    };
    if (this.storage.putDraftCas) {
      await this.storage.putDraftCas(this.owner, newId, CREATION_SEED_WRITER, {
        localGen: 1,
        ackedGen: 0,
        baseRevision: 0,
        document: doc,
        workspaceId: nextDraft.workspaceId,
        access: "owner",
      });
    } else {
      await this.storage.saveLocal(this.owner, nextDraft, newId);
    }
    return newId;
  }

  async removeCleanCache(): Promise<RemoveCleanSyncedResult> {
    if (!this.owner || !this.id || !this.storage.removeCleanSyncedCas) {
      return { removed: false, reason: "has_pending_drafts" };
    }
    return this.storage.removeCleanSyncedCas(this.owner, this.id);
  }

  async start() {
    let local: LocalDraft | null = null;
    let history: DraftHistory | undefined;
    let syncedCheckpoint: CachedLiveCheckpoint | undefined;
    const reqOwner = this.owner;
    try {
      if (this.usesV2() && this.owner && this.id) {
        const state = await this.storage.loadMapState!(this.owner, this.id);
        if (this.closed || this.owner !== reqOwner) return;
        this.corruptRecords = state.corrupts;
        if (state.corrupts.length > 0) {
          this.localError(syncMessages().localCorruptDetected);
        }
        const foreignDrafts = state.drafts.filter((d) => d.writerId !== this.writerId && d.writerId !== CREATION_SEED_WRITER);
        this.otherDrafts = deduplicateDrafts(foreignDrafts);

        const selected = selectMapDraft(state);
        if (selected) {
          local = selected.draft;
          history = selected.history;
          syncedCheckpoint = selected.syncedCheckpoint;
          this.recoveredFrom = selected.source;
          this.hasBeenSyncedToCloud = local.revision > 0 || Boolean(state.synced?.revision);
          this.confirmedBaseRevision = local.revision;
          if (local.dirty) {
            this.localGen = 1;
            this.needsLocalSave = selected.source?.sourceKey !== v2DraftKey(this.owner, this.id, CREATION_SEED_WRITER);
          } else if (selected.source && local.revision > 0) {
            const { current } = await this.storage.putSyncedCas!(this.owner, this.id, {
              revision: local.revision, document: local.document, workspaceId: local.workspaceId, access: local.access,
              recoveredFrom: selected.source,
            });
            local = { ...local, revision: current.revision, document: current.document };
            syncedCheckpoint = current.liveCheckpoint;
            this.confirmedBaseRevision = current.revision;
            this.recoveredFrom = undefined;
          }
        }
      } else {
        local = await this.storage.loadLocal(this.owner, this.id ?? undefined);
        if (local) {
          this.confirmedBaseRevision = local.revision;
          this.hasBeenSyncedToCloud = local.revision > 0;
          if (local.dirty) this.localGen = 1;
        }
      }
    } catch {
      this.cacheReadable = false;
      if (!this.closed) this.localError(syncMessages().localReadError);
    }
    if (this.closed || this.owner !== reqOwner) return;
    this.localReady = true;
    if (!local && this.owner && this.id) return this.sync();
    if (local?.dirty && !history) local = { ...local, document: recoverLegacyBranches(local.document) };
    this.draft = this.withScope(local ?? { document: this.initialDocument(), revision: 0, dirty: false });
    if (history) {
      try { this.show(this.draft.document, history); }
      catch (reason) {
        if (this.draft.dirty) {
          this.draft = { ...this.draft, document: recoverLegacyBranches(this.draft.document) };
        }
        this.needsLocalSave = true;
        this.show(this.draft.document);
        this.localError(reason instanceof Error ? reason.message : syncMessages().localReadError);
      }
    } else if (!this.draft.dirty && syncedCheckpoint && this.draft.revision > 0) {
      this.show(this.draft.document, undefined, syncedCheckpoint, this.draft.revision);
    } else this.show(this.draft.document);
    if (this.owner) await this.sync();
  }

  private initialDocument(): MindmapDocument {
    const document = documentFromTopic(getWebMessages().common.untitledMap);
    return { ...document, theme: { ...document.theme, paletteId: "workspace" } };
  }

  private recordAcceptedRemote(document: MindmapDocument, knownDigest?: string) {
    const digest = knownDigest ?? cachedDocumentDigest(document);
    this.acceptedRemoteDigests.delete(digest);
    this.acceptedRemoteDigests.add(digest);
    while (this.acceptedRemoteDigests.size > 20) {
      const oldest = this.acceptedRemoteDigests.values().next().value;
      if (oldest === undefined) break;
      this.acceptedRemoteDigests.delete(oldest);
    }
  }

  private markPersisted(generation: number) {
    if (!this.pendingEditGen || generation < this.pendingEditGen) return;
    this.pendingEditGen = 0;
    this.onPendingEditChange?.(false);
  }

  private acknowledge(generation: number) {
    this.ackedGen = Math.max(this.ackedGen, generation);
    this.markPersisted(this.ackedGen);
  }

  edit(document: MindmapDocument) {
    if (this.closed) return;
    if (!this.draft) {
      if (this.running || this.pullingRequired) return;
      this.draft = this.withScope({ document, revision: 0, dirty: false });
    }
    clearTimeout(this.remoteRefreshTimer);
    this.localGen += 1;
    const wasPending = this.pendingEditGen !== 0;
    this.pendingEditGen = this.localGen;
    if (!wasPending) this.onPendingEditChange?.(true);
    this.draft = {
      ...this.draft,
      document,
      dirty: true,
      revision: Math.max(this.draft.revision, this.confirmedBaseRevision),
    };
    this.needsLocalSave = true;
    clearTimeout(this.localTimer);
    this.localTimer = setTimeout(() => void this.flush(), 250);
    if (this.owner && !this.conflicted && !this.remoteUnavailable) {
      this.emitStatus(this.pendingState());
      this.scheduleCloud();
    }
  }

  acceptRemoteDocument(document: MindmapDocument) {
    if (!this.draft || this.closed) return;
    if (this.draft.dirty) {
      // Local tab already has unsynced edits; Loro CRDT-merged remote updates into `document`.
      // Keep the merged document in the dirty local draft so neither local nor remote edits are lost.
      this.localGen += 1;
      this.draft = {
        ...this.draft,
        document,
        dirty: true,
        revision: Math.max(this.draft.revision, this.confirmedBaseRevision),
      };
      this.needsLocalSave = true;
      clearTimeout(this.localTimer);
      this.localTimer = setTimeout(() => void this.flush(), 250);
      if (this.owner && !this.conflicted && !this.remoteUnavailable) {
        this.emitStatus(this.pendingState());
        this.scheduleCloud();
      }
      return;
    }

    // Clean tab received a remote CRDT update: keep it clean instead of triggering a stale PUT,
    // remember the canonical remote state, and schedule a silent revision refresh from cloud.
    this.draft = {
      ...this.draft,
      document,
      dirty: false,
    };
    this.recordAcceptedRemote(document);
    this.pullingRequired = true;
    if (this.owner && !this.conflicted && !this.remoteUnavailable) {
      clearTimeout(this.remoteRefreshTimer);
      this.remoteRefreshTimer = setTimeout(() => {
        if (!this.closed && this.draft && !this.draft.dirty) {
          void this.sync();
        }
      }, 3200);
    }
  }

  private scheduleCloud() {
    clearTimeout(this.cloudTimer);
    this.cloudTimer = setTimeout(() => void this.sync(), 2500);
  }

  async flush() {
    if (!this.draft || !this.needsLocalSave || !this.cacheReadable) return;
    const reqOwner = this.owner;
    const reqId = this.id;
    const flushGen = this.localGen;
    const flushAckedGen = this.ackedGen;
    const flushBaseRevision = Math.max(this.draft.revision, this.confirmedBaseRevision);
    const snapshot = this.draft;
    this.needsLocalSave = false;
    let warning = "";
    try {
      if (this.usesV2() && reqOwner && reqId) {
        if (snapshot.dirty) {
          const input = {
            localGen: flushGen,
            ackedGen: flushAckedGen,
            baseRevision: flushBaseRevision,
            document: snapshot.document,
            recoveredFrom: this.recoveredFrom,
            workspaceId: snapshot.workspaceId,
            access: snapshot.access,
          };
          const history = this.storage.captureHistory?.(snapshot.document);
          try {
            const result = await this.storage.putDraftCas!(reqOwner, reqId, this.writerId, { ...input, history });
            if (result.written) this.recoveredFrom = undefined;
          } catch (error) {
            if (!history || !(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error;
            const result = await this.storage.putDraftCas!(reqOwner, reqId, this.writerId, input);
            if (result.written) {
              this.recoveredFrom = undefined;
              warning = syncMessages().localHistorySaveError;
            }
          }
        } else if (flushBaseRevision > 0) {
          await this.storage.putSyncedCas!(reqOwner, reqId, {
            revision: flushBaseRevision,
            document: snapshot.document,
            workspaceId: snapshot.workspaceId,
            access: snapshot.access,
          });
        }
      } else {
        await this.storage.saveLocal(reqOwner, snapshot, reqId ?? undefined);
      }
      this.markPersisted(flushGen);
      if (!this.closed && this.owner === reqOwner && this.corruptRecords.length === 0) {
        this.localError(warning);
      }
    } catch {
      this.needsLocalSave = true;
      if (!this.closed && this.owner === reqOwner) this.localError(syncMessages().localSaveError);
    }
  }

  private async confirmUpload(owner: string, id: string, sentGen: number, newRevision: number, document: MindmapDocument) {
    const liveCheckpoint = this.storage.captureSyncedCheckpoint?.(document);
    const base = {
      sentGen, newRevision, document, workspaceId: this.draft?.workspaceId, access: this.draft?.access,
      recoveredFrom: this.recoveredFrom,
    };
    let result: ConfirmUploadCasResult;
    try {
      result = await this.storage.confirmUploadCas!(owner, id, this.writerId, liveCheckpoint ? { ...base, liveCheckpoint } : base);
    } catch (error) {
      if (!liveCheckpoint || !(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error;
      result = await this.storage.confirmUploadCas!(owner, id, this.writerId, base);
    }
    this.recoveredFrom = undefined;
    return result;
  }

  private async finalizeUpload(
    reqOwner: string,
    reqId: string,
    sentGen: number,
    newRevision: number,
    docSnapshot: MindmapDocument,
  ): Promise<boolean> {
    if (!this.draft || this.closed || this.owner !== reqOwner) return false;

    // Step A (always runs for this writerId): monotonically advance causal watermark & baseRevision
    this.acknowledge(sentGen);
    this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, newRevision);
    this.hasBeenSyncedToCloud = true;
    this.acceptedRemoteDigests.clear();

    if (this.usesV2() && this.cacheReadable) {
      const confirmResult = await this.confirmUpload(reqOwner, reqId, sentGen, newRevision, docSnapshot);
      // Re-verify after awaiting IDB commit
      if (this.closed || this.owner !== reqOwner) return false;

      // Step B: only mark clean/synced if no newer local edit exists in store OR memory
      if (this.localGen === sentGen && confirmResult.draftCleared) {
        this.draft = {
          ...this.draft,
          revision: Math.max(this.draft.revision, newRevision),
          dirty: false,
        };
        this.needsLocalSave = false;
      } else {
        // Newer edit (gen2 > sentGen) exists: keep gen2 document untouched, advance baseRevision
        this.draft = {
          ...this.draft,
          revision: Math.max(this.draft.revision, newRevision),
          dirty: true,
        };
        if (confirmResult.draftCleared) {
          // gen2 happened in memory while confirmUploadCas was committing -> persist gen2 now
          this.needsLocalSave = true;
          await this.flush();
          if (this.closed || this.owner !== reqOwner) return false;
        }
      }
    } else {
      this.draft = {
        ...this.draft,
        revision: Math.max(this.draft.revision, newRevision),
        dirty: this.draft.document !== docSnapshot || this.localGen !== sentGen,
      };
      this.needsLocalSave = true;
    }

    return true;
  }

  refreshLive() {
    this.pullingRequired = true;
    void this.sync();
  }

  private async matchesPublishedCreationDraft(owner: string, id: string, remoteRevision: number, localDigest: string) {
    const source = this.otherDrafts.length === 1 ? this.otherDrafts[0] : undefined;
    if (!this.storage.readRevision || remoteRevision <= 1 || this.localGen !== 1 || source?.baseRevision !== 0 ||
        source.localGen !== 1 || source.document !== this.draft?.document) return false;
    // Older clients left the creation prompt behind. A later AI title/layout change is not proof it was saved.
    try {
      const first = await this.storage.readRevision(owner, id, 1);
      return first.revision === 1 && cachedDocumentDigest(first.document) === localDigest;
    } catch (error) {
      if (error instanceof CloudError && error.status === 404) return false;
      throw error;
    }
  }

  async sync(useCloud = false) {
    if (
      !this.owner ||
      !this.id ||
      !this.localReady ||
      this.closed ||
      this.running ||
      (this.conflicted && !useCloud) ||
      (this.remoteUnavailable && !useCloud)
    ) {
      return;
    }
    clearTimeout(this.remoteRefreshTimer);
    const reqOwner = this.owner;
    const reqId = this.id;
    this.running = true;
    const s = syncMessages();
    this.emitStatus({ label: s.syncingLabel, detail: s.syncingDetail, status: "syncing" });
    try {
      let keepPullingRequired = false;
      if (!this.draft) {
        const remote = await this.storage.readCloud(reqOwner, reqId, false);
        if (this.closed || this.owner !== reqOwner) return;
        if (!remote.document || remote.revision === 0) {
          this.pullingRequired = false;
          this.emitStatus({ label: s.unsyncedLabel, detail: getWebMessages().editorWorkspace.mapUnavailable, status: "unsynced" });
          return;
        }
        this.show(remote.document);
        this.draft = this.withScope({ document: remote.document, revision: remote.revision, dirty: false });
        this.hasBeenSyncedToCloud = true;
        this.confirmedBaseRevision = remote.revision;
        this.pullingRequired = false;
        if (this.usesV2() && this.cacheReadable) {
          await this.confirmUpload(reqOwner, reqId, 0, remote.revision, remote.document);
          if (this.closed || this.owner !== reqOwner) return;
        } else {
          this.needsLocalSave = true;
        }
      } else if (this.pullingRequired || !this.draft.dirty || useCloud) {
        const beforeGen = this.localGen;
        const beforeDoc = this.draft.document;
        const remote = await this.storage.readCloud(reqOwner, reqId, !useCloud);
        if (this.closed || this.owner !== reqOwner) return;

        if (remote.notModified && !useCloud) {
          this.hasBeenSyncedToCloud = true;
          this.remoteUnavailable = false;
          this.pullingRequired = false;
          this.conflicted = false;
        } else {
        // Remote unavailable detection: previously synced or non-zero base revision,
        // and single-map GET returns { revision: 0, document: null }
        if (remote.revision === 0 && remote.document === null && (this.draft.revision > 0 || this.hasBeenSyncedToCloud)) {
          this.remoteUnavailable = true;
          this.conflicted = false;
          this.pullingRequired = false;
          this.emitStatus(this.remoteUnavailableState());
          return;
        }

        if (remote.document && remote.revision > 0) {
          this.hasBeenSyncedToCloud = true;
          this.remoteUnavailable = false;
          if (this.usesV2() && this.cacheReadable) {
            const liveCheckpoint = this.storage.captureSyncedCheckpoint?.(remote.document);
            const syncInput = {
              revision: remote.revision,
              document: remote.document,
              workspaceId: this.draft.workspaceId,
              access: this.draft.access,
            };
            try {
              await this.storage.putSyncedCas!(reqOwner, reqId, liveCheckpoint ? { ...syncInput, liveCheckpoint } : syncInput);
            } catch (error) {
              if (!liveCheckpoint || !(error instanceof DOMException) || error.name !== "QuotaExceededError") throw error;
              await this.storage.putSyncedCas!(reqOwner, reqId, syncInput);
            }
            if (this.closed || this.owner !== reqOwner) return;
          }
        }

        if (useCloud && (!remote.document || this.draft.document !== beforeDoc || this.localGen !== beforeGen)) {
          throw new CloudError(409, this.conflictState().detail);
        }

        const remoteDigest = remote.document ? cachedDocumentDigest(remote.document) : null;
        const mergedLive = !useCloud && !!this.storage.mergeLive?.(remote);
        if (mergedLive && remote.document) this.recordAcceptedRemote(remote.document, remoteDigest ?? undefined);

        let acceptRemote = useCloud || (!this.draft.dirty && remote.revision !== this.draft.revision);
        if (!useCloud && this.draft.dirty && remote.revision !== this.draft.revision) {
          const localDigest = cachedDocumentDigest(this.draft.document);
          if (remote.document && remoteDigest === localDigest) {
            // Same content as cloud -> reconcile cleanly
            const reconcileGen = this.localGen;
            this.acknowledge(reconcileGen);
            this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, remote.revision);
            this.acceptedRemoteDigests.clear();
            if (this.usesV2() && this.cacheReadable) {
              const confirmed = await this.confirmUpload(reqOwner, reqId, reconcileGen, remote.revision, remote.document);
              if (this.closed || this.owner !== reqOwner) return;
              const stillSame = this.localGen === reconcileGen && confirmed.draftCleared;
              this.draft = {
                ...this.draft,
                revision: Math.max(this.draft.revision, remote.revision),
                dirty: !stillSame,
              };
              this.needsLocalSave = !stillSame;
            } else {
              this.draft = { ...this.draft, revision: remote.revision, dirty: false };
              this.needsLocalSave = true;
            }
          } else if (remote.document && remoteDigest !== null && this.acceptedRemoteDigests.has(remoteDigest)) {
            // Cloud holds an exact CRDT state already merged into this tab before local edits:
            // safely rebase baseRevision onto remote.revision so the upload proceeds without false 409.
            this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, remote.revision);
            this.draft = {
              ...this.draft,
              revision: Math.max(this.draft.revision, remote.revision),
            };
            this.acceptedRemoteDigests.clear();
          } else {
            const published = remote.document && await this.matchesPublishedCreationDraft(reqOwner, reqId, remote.revision, localDigest);
            if (this.closed || this.owner !== reqOwner) return;
            if (!published || this.localGen !== beforeGen || this.draft.document !== beforeDoc) {
              throw new CloudError(409, this.conflictState().detail);
            }
            acceptRemote = true;
          }
        }
        if (remote.document && acceptRemote) {
          const currentDigest = cachedDocumentDigest(this.draft.document);
          if (!useCloud && remoteDigest !== currentDigest && remoteDigest !== null && (mergedLive || this.acceptedRemoteDigests.has(remoteDigest))) {
            // Cloud is at an earlier CRDT state already superseded locally by newer remote CRDT deltas:
            // advance baseRevision without reverting the live canvas document.
            this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, remote.revision);
            this.draft = {
              ...this.draft,
              revision: Math.max(this.draft.revision, remote.revision),
            };
            keepPullingRequired = true;
          } else {
            const acceptGen = this.localGen;
            this.acknowledge(acceptGen);
            this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, remote.revision);
            this.draft = this.withScope({ document: remote.document, revision: remote.revision, dirty: false });
            if (useCloud || remoteDigest !== currentDigest) {
              this.show(remote.document);
            }
            this.acceptedRemoteDigests.clear();
            if (this.usesV2() && this.cacheReadable) {
              await this.confirmUpload(reqOwner, reqId, acceptGen, remote.revision, remote.document);
              if (this.closed || this.owner !== reqOwner) return;
              if (this.localGen === acceptGen) this.needsLocalSave = false;
            } else {
              this.needsLocalSave = true;
            }
          }
        }
        this.pullingRequired = keepPullingRequired;
        this.conflicted = false;
        }
      }

      if (this.draft.dirty) {
        // Capture immutable 4-tuple before upload
        const sentGen = this.localGen;
        const baseRevision = Math.max(this.draft.revision, this.confirmedBaseRevision);
        const docSnapshot = this.draft.document;

        const doWrite = (rev: number) =>
          this.workspaceId && rev === 0
            ? this.storage.writeCloud(reqOwner, reqId, rev, docSnapshot, this.workspaceId)
            : this.storage.writeCloud(reqOwner, reqId, rev, docSnapshot);

        let newRevision: number;
        try {
          newRevision = await doWrite(baseRevision);
        } catch (writeErr) {
          if (!(writeErr instanceof CloudError && writeErr.status === 409)) {
            throw writeErr;
          }
          // Verify latest cloud state before entering conflict:
          // cloud may already hold an identical CRDT-converged document, an already-merged ancestor,
          // or have been deleted/revoked.
          let remote: CloudDraft;
          try {
            remote = await this.storage.readCloud(reqOwner, reqId);
          } catch {
            throw writeErr;
          }
          if (this.closed || this.owner !== reqOwner) return;

          if (remote.revision === 0 && remote.document === null && (baseRevision > 0 || this.hasBeenSyncedToCloud)) {
            this.remoteUnavailable = true;
            this.conflicted = false;
            this.pullingRequired = false;
            this.emitStatus(this.remoteUnavailableState());
            return;
          }

          const remoteDigest = remote.document ? cachedDocumentDigest(remote.document) : null;
          const localSnapshotDigest = remote.document ? cachedDocumentDigest(docSnapshot) : null;
          if (remote.document && remoteDigest !== localSnapshotDigest && this.storage.mergeLive?.(remote)) {
            this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, remote.revision);
            this.draft = { ...this.draft, revision: this.confirmedBaseRevision, dirty: true };
            this.needsLocalSave = true;
            await this.flush();
            if (!this.closed) { this.emitStatus(this.pendingState()); this.scheduleCloud(); }
            return;
          }
          if (remote.document && remoteDigest === localSnapshotDigest) {
            newRevision = remote.revision;
          } else if (remote.document && remoteDigest !== null && this.acceptedRemoteDigests.has(remoteDigest)) {
            this.hasBeenSyncedToCloud = true;
            this.confirmedBaseRevision = Math.max(this.confirmedBaseRevision, remote.revision);
            newRevision = await doWrite(remote.revision);
          } else {
            throw writeErr;
          }
        }
        if (this.closed || this.owner !== reqOwner) return;

        const ok = await this.finalizeUpload(reqOwner, reqId, sentGen, newRevision, docSnapshot);
        if (!ok) return;
      }

      if (this.needsLocalSave) {
        await this.flush();
        if (this.closed || this.owner !== reqOwner) return;
      }

      const doneMsg = syncMessages();
      this.emitStatus(
        this.draft.dirty
          ? this.pendingState()
          : this.draft.revision
            ? this.syncedState()
            : { label: doneMsg.readyLabel, detail: doneMsg.readyDetail, status: "ready" },
      );
      if (this.draft.dirty) this.scheduleCloud();
    } catch (error) {
      if (this.closed || this.owner !== reqOwner) return;
      this.pullingRequired = true;
      this.conflicted ||= error instanceof CloudError && error.status === 409;
      const errMsg = syncMessages();
      this.emitStatus(
        this.conflicted
          ? this.conflictState()
          : {
              label: errMsg.unsyncedLabel,
              detail: error instanceof Error ? error.message : errMsg.unsyncedDetail,
              status: "unsynced",
            },
      );
    } finally {
      this.running = false;
    }
  }

  async resolveConflictKeepLocal() {
    if (!this.owner || !this.id || !this.draft || this.closed || this.running || !this.conflicted) {
      return;
    }
    clearTimeout(this.remoteRefreshTimer);
    const reqOwner = this.owner;
    const reqId = this.id;
    this.running = true;
    const s = syncMessages();
    this.emitStatus({ label: s.syncingLabel, detail: s.syncingDetail, status: "syncing" });
    try {
      const remote = await this.storage.readCloud(reqOwner, reqId);
      if (this.closed || this.owner !== reqOwner) return;

      if (remote.revision === 0 && remote.document === null && (this.draft.revision > 0 || this.hasBeenSyncedToCloud)) {
        this.remoteUnavailable = true;
        this.conflicted = false;
        this.pullingRequired = false;
        this.emitStatus(this.remoteUnavailableState());
        return;
      }

      const sentGen = this.localGen;
      const docSnapshot = this.draft.document;
      const targetBaseRevision = remote.revision;
      await this.storage.keepLiveLocal?.(remote, docSnapshot);
      if (this.closed || this.owner !== reqOwner) return;

      let newRevision: number;
      if (remote.document && sameDocument(remote.document, docSnapshot)) {
        newRevision = remote.revision;
      } else {
        newRevision =
          this.workspaceId && targetBaseRevision === 0
            ? await this.storage.writeCloud(reqOwner, reqId, targetBaseRevision, docSnapshot, this.workspaceId)
            : await this.storage.writeCloud(reqOwner, reqId, targetBaseRevision, docSnapshot);
      }
      if (this.closed || this.owner !== reqOwner) return;

      this.conflicted = false;
      this.pullingRequired = false;
      this.remoteUnavailable = false;

      const ok = await this.finalizeUpload(reqOwner, reqId, sentGen, newRevision, docSnapshot);
      if (!ok) return;

      if (this.needsLocalSave) {
        await this.flush();
        if (this.closed || this.owner !== reqOwner) return;
      }

      const doneMsg = syncMessages();
      this.emitStatus(
        this.draft.dirty
          ? this.pendingState()
          : this.draft.revision
            ? this.syncedState()
            : { label: doneMsg.readyLabel, detail: doneMsg.readyDetail, status: "ready" },
      );
      if (this.draft.dirty) this.scheduleCloud();
    } catch (error) {
      if (this.closed || this.owner !== reqOwner) return;
      this.pullingRequired = true;
      this.conflicted = true;
      const base = this.conflictState();
      this.emitStatus(
        error instanceof CloudError && error.status === 409
          ? base
          : { ...base, detail: error instanceof Error ? error.message : syncMessages().unsyncedDetail },
      );
    } finally {
      this.running = false;
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.localTimer);
    clearTimeout(this.cloudTimer);
    clearTimeout(this.remoteRefreshTimer);
    void this.flush();
  }
}
