import { getLocale } from "@mindmap/core/i18n";
import type { MindmapDocument, PeerPresence } from "@mindmap/core";
import type { LoroSyncAdapter } from "@mindmap/core/loro";
import { captureDbBookmark, dbBookmarkHeaders } from "../db-bookmark.js";
import { DRAFT_LIMIT, OWNER_HEADER, ROOM_HEADER, type MapAccess } from "./shared.js";
import { bytesToBase64 } from "../base64.js";
import { sourceEvidenceProjection } from "./document-features.js";
export { bytesToBase64 } from "../base64.js";

function exactDocumentBytes(doc: MindmapDocument): number {
  const body = JSON.stringify(doc);
  if (body.length * 3 <= DRAFT_LIMIT) return body.length * 3;
  return new Blob([body]).size;
}

function measureAssetsChars(doc: MindmapDocument): number {
  let total = 0;
  const assets = doc.assets;
  for (const key in assets) {
    if (Object.hasOwn(assets, key)) {
      total += assets[key]?.dataBase64?.length ?? 0;
    }
  }
  return total;
}

const PEER_COLORS = [
  "#3B82F6FF",
  "#10B981FF",
  "#F59E0BFF",
  "#EC4899FF",
  "#8B5CF6FF",
  "#06B6D4FF",
  "#EF4444FF",
];

function hashColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = ((h << 5) - h + seed.charCodeAt(i)) | 0;
  }
  return PEER_COLORS[Math.abs(h) % PEER_COLORS.length];
}

type Uint8ArrayWithFromBase64 = Uint8ArrayConstructor & { fromBase64?: (b64: string) => Uint8Array };

export function base64ToBytes(b64: string): Uint8Array {
  const native = (Uint8Array as Uint8ArrayWithFromBase64).fromBase64;
  if (typeof native === "function") {
    return native(b64);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export interface PeerViewport {
  x: number;
  y: number;
  scale: number;
  sheetId?: string;
}

export interface CollabPeer extends PeerPresence {
  email?: string;
  viewport?: PeerViewport;
  presenting?: boolean;
}

export interface CollabSyncMeta {
  myRole: MapAccess;
  reviewRevision: number;
  latestReviewId: number;
  openReviewCount: number;
  unreadReviewCount: number;
  latestDocRevision: number;
  viewersCanComment: boolean;
}

export interface CollabAccessChangeEvent {
  kind: "role_changed" | "revoked";
  previousRole?: MapAccess;
  nextRole: MapAccess | null;
  status?: number;
}

interface BroadcastPacket {
  kind: "update" | "presence";
  peerId: string;
  name: string;
  email?: string;
  color: string;
  selectedTopicIds?: string[];
  viewport?: PeerViewport;
  presenting?: boolean;
  updateB64?: string;
}

export interface CollabGetResponse {
  revision?: number;
  latestSeq: number;
  updates: Array<{ seq: number; peerId: string; actor: string; updateB64: string }>;
  peers: CollabPeer[];
  meta?: CollabSyncMeta;
}

export function fetchRoomUpdates(owner: string, mapId: string, room: string, cursor: number) {
  return fetch(`/api/mindmaps/${mapId}/collab?since=${cursor}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { [OWNER_HEADER]: owner, [ROOM_HEADER]: room, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    signal: AbortSignal.timeout(8_000),
  });
}

const MAX_COALESCED_DELTA_BYTES = 256 * 1024;
const ACTIVE_PEER_BURST_POLL_MS = 850;
const ACTIVE_PEER_STEADY_POLL_MS = 2_000;
const ACTIVE_PEER_WARM_WINDOW_MS = 10_000;
const ACTIVE_PEER_IDLE_WINDOW_MS = 45_000;
const SHARED_ACTIVE_POLL_MS = 5_000;
const SHARED_IDLE_POLL_MS = 10_000;
const IDLE_BACKOFF_MS = 60_000;
const SOLO_ACTIVE_POLL_MS = 30_000;
const SOLO_IDLE_POLL_MS = 60_000;
const VIEWPORT_THROTTLE_MS = 350;
const PRESENCE_HEARTBEAT_MS = 12_000;
const PRESENCE_TTL_CLIENT_MS = 25_000;

interface QueuedDelta {
  /** Stable checkpoint watermark; coalescing must not replace its identity. */
  sequence: number;
  fromVersion: ReturnType<LoroSyncAdapter["getVersion"]>;
  bytes: Uint8Array;
  attempted: boolean;
}

function sameViewport(a: PeerViewport | null, b: PeerViewport | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) < 1 &&
    Math.abs(a.y - b.y) < 1 &&
    Math.abs(a.scale - b.scale) < 0.005 &&
    (a.sheetId ?? "") === (b.sheetId ?? "")
  );
}

export class CollabSession {
  readonly peerId = crypto.randomUUID();
  readonly color: string;
  private channel: BroadcastChannel | null = null;
  private polling = false;
  private pushing = false;
  private applyingRemote = false;
  private closed = false;
  private pendingPushTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private localSelection: string[] = [];
  private localViewport: PeerViewport | null = null;
  private localPresenting = false;
  private lastViewportSentAt = 0;
  private lastPresenceSentAt = 0;
  private aiBurstActive = false;
  private aiBurstDeferredPublish = false;
  private peerMap = new Map<string, CollabPeer>();
  private unsubAdapter: (() => void) | null = null;
  private lastSentVersion: ReturnType<LoroSyncAdapter["getVersion"]>;
  private pendingDeltaBytes: QueuedDelta[] = [];
  private nextDeltaSequence = 0;
  private heldSinceSequence: number | undefined;
  private confirmedEvidence: string | null;
  private pushHalted = false;
  private retryBackoffMs = 2_000;
  private lastActivityAt = Date.now();
  private lastPeerMutationAt = 0;
  private approxDocBytes = -1;
  private lastAssetsChars = -1;
  private soloPrivate: boolean;
  private effectiveReadOnly: boolean;
  private lastSyncMeta: CollabSyncMeta | null = null;
  private syncMetaListeners = new Set<(meta: CollabSyncMeta) => void>();
  private accessListeners = new Set<(event: CollabAccessChangeEvent) => void>();

  constructor(
    private readonly owner: string,
    private readonly mapId: string,
    private readonly displayName: string,
    private readonly adapter: LoroSyncAdapter,
    private readonly readOnly: boolean,
    private readonly onPeersChange: (peers: PeerPresence[]) => void,
    readonly room: string,
    public cursor: number,
    public revision: number,
    private readonly refresh: () => void,
    soloPrivate = false,
    confirmedDocument?: MindmapDocument,
  ) {
    this.soloPrivate = soloPrivate;
    this.effectiveReadOnly = readOnly;
    this.color = hashColor(`${displayName}:${this.peerId}`);
    this.lastSentVersion = adapter.getVersion();
    // Never infer a saved baseline from the live adapter: it may be a recovered
    // dirty draft or have changed while its first checkpoint was in flight.
    this.confirmedEvidence = confirmedDocument ? sourceEvidenceProjection(confirmedDocument.sheets) : null;
    if (sourceEvidenceProjection(adapter.getDocument().sheets) !== this.confirmedEvidence) this.heldSinceSequence = 0;
  }

  private isSoloThrottled(): boolean {
    return this.soloPrivate && this.getRemotePeers().length === 0;
  }

  getLastSyncMeta(): CollabSyncMeta | null {
    return this.lastSyncMeta;
  }

  onSyncMeta(listener: (meta: CollabSyncMeta) => void): () => void {
    this.syncMetaListeners.add(listener);
    if (this.lastSyncMeta) listener(this.lastSyncMeta);
    return () => {
      this.syncMetaListeners.delete(listener);
    };
  }

  onAccessChanged(listener: (event: CollabAccessChangeEvent) => void): () => void {
    this.accessListeners.add(listener);
    return () => {
      this.accessListeners.delete(listener);
    };
  }

  setSoloPrivate(solo: boolean): void {
    if (this.soloPrivate === solo) return;
    const wasThrottled = this.isSoloThrottled();
    this.soloPrivate = solo;
    if (this.closed) return;
    if (wasThrottled && !this.isSoloThrottled()) {
      // Map was shared or moved into a workspace: wake up immediately and flush any buffered deltas.
      if (this.pendingDeltaBytes.length > 0 && this.heldSinceSequence === undefined && !this.aiBurstActive) {
        this.schedulePush(0);
      } else {
        void this.postUpdate(null);
      }
      void this.pollNow();
    } else if (this.pollTimer !== null) {
      globalThis.clearTimeout(this.pollTimer);
      this.pollTimer = null;
      this.scheduleNextPoll();
    }
  }

  setAiBurstActive(active: boolean): void {
    if (this.aiBurstActive === active) return;
    this.aiBurstActive = active;
    if (this.closed) return;
    if (active) {
      // Pause scheduled micro-pushes while AI streams rapid topic updates; flush cleanly on settle.
      if (this.pendingPushTimer !== null) {
        globalThis.clearTimeout(this.pendingPushTimer);
        this.pendingPushTimer = null;
      }
      return;
    }
    this.lastActivityAt = Date.now();
    if (this.aiBurstDeferredPublish) {
      this.aiBurstDeferredPublish = false;
      this.publishLocalMutations(150);
      return;
    }
    if (!this.isSoloThrottled() && this.heldSinceSequence === undefined && this.pendingDeltaBytes.length > 0) {
      this.schedulePush(150);
    }
  }

  setLocalViewport(viewport: PeerViewport | null): void {
    if (this.closed) return;
    const sanitized: PeerViewport | null = viewport &&
      Number.isFinite(viewport.x) &&
      Number.isFinite(viewport.y) &&
      Number.isFinite(viewport.scale) &&
      viewport.scale > 0
      ? {
          x: Math.round(viewport.x * 10) / 10,
          y: Math.round(viewport.y * 10) / 10,
          scale: Math.round(viewport.scale * 1000) / 1000,
          ...(viewport.sheetId ? { sheetId: viewport.sheetId.slice(0, 64) } : {}),
        }
      : null;
    if (sameViewport(this.localViewport, sanitized)) return;
    this.localViewport = sanitized;
    this.broadcastPresence();
    // Skip server presence POST while solo throttled unless presenting.
    if (this.isSoloThrottled() && !this.localPresenting) return;
    const elapsed = Date.now() - this.lastViewportSentAt;
    const delay = elapsed >= VIEWPORT_THROTTLE_MS ? 120 : VIEWPORT_THROTTLE_MS - elapsed;
    this.schedulePush(delay);
  }

  setPresenting(presenting: boolean): void {
    if (this.localPresenting === presenting) return;
    this.localPresenting = presenting;
    if (this.closed) return;
    this.broadcastPresence();
    if (this.isSoloThrottled() && !presenting) return;
    this.schedulePush(50);
  }

  private checkExceedsDraftLimit(doc: MindmapDocument, deltaBytes: number): boolean {
    const assetsChars = measureAssetsChars(doc);
    const mustRecheck =
      this.approxDocBytes < 0 ||
      assetsChars !== this.lastAssetsChars ||
      deltaBytes > 4096 ||
      this.approxDocBytes + deltaBytes * 4 + 4096 >= DRAFT_LIMIT * 0.75;
    if (mustRecheck) {
      this.lastAssetsChars = assetsChars;
      this.approxDocBytes = exactDocumentBytes(doc);
      return this.approxDocBytes > DRAFT_LIMIT;
    }
    this.approxDocBytes += deltaBytes * 4 + 1024;
    return false;
  }

  private broadcastPresence(): void {
    this.broadcast({
      kind: "presence",
      peerId: this.peerId,
      name: this.displayName,
      color: this.color,
      selectedTopicIds: this.localSelection,
      ...(this.localViewport ? { viewport: this.localViewport } : {}),
      ...(this.localPresenting ? { presenting: true } : {}),
    });
  }

  private publishLocalMutations = (pushDelayMs = 250): void => {
    if (this.closed) return;
    if (this.applyingRemote) return;
    if (this.effectiveReadOnly) return;
    if (this.aiBurstActive) {
      // Defer full-tree evidence projection and binary delta export while AI streams rapid waves;
      // flushed once as a single coalesced delta when setAiBurstActive(false) settles (or before checkpoint save).
      this.aiBurstDeferredPublish = true;
      this.lastActivityAt = Date.now();
      return;
    }
    this.aiBurstDeferredPublish = false;
    const fromVersion = this.lastSentVersion;
    const delta = this.adapter.exportUpdates(fromVersion);
    if (delta.byteLength === 0) return;
    const doc = this.adapter.getDocument();
    const sequence = ++this.nextDeltaSequence;
    if (sourceEvidenceProjection(doc.sheets) !== this.confirmedEvidence) {
      this.heldSinceSequence ??= sequence;
    }
    if (this.checkExceedsDraftLimit(doc, delta.byteLength)) {
      this.lastSentVersion = this.adapter.getVersion();
      return;
    }
    this.lastSentVersion = this.adapter.getVersion();
    this.lastActivityAt = Date.now();
    this.pendingDeltaBytes.push({ sequence, fromVersion, bytes: delta, attempted: false });
    // Prevent unbounded memory growth during long offline or solo-private sessions by coalescing
    // unattempted buffered deltas once the queue grows past 32 frames (never coalescing across held frames).
    if (
      this.heldSinceSequence === undefined &&
      this.pendingDeltaBytes.length > 32 &&
      !this.pendingDeltaBytes[0].attempted
    ) {
      const allUnattempted = this.pendingDeltaBytes.every((e) => !e.attempted);
      if (allUnattempted) {
        const head = this.pendingDeltaBytes[0];
        const merged = this.adapter.exportUpdates(head.fromVersion);
        if (merged.byteLength <= MAX_COALESCED_DELTA_BYTES) {
          this.pendingDeltaBytes.splice(0, this.pendingDeltaBytes.length, {
            sequence: this.pendingDeltaBytes.at(-1)!.sequence,
            fromVersion: head.fromVersion,
            bytes: merged,
            attempted: false,
          });
        }
      }
    }
    // Latch the hold across undo, later edits, remote merges and failed saves.
    // Only a successful checkpoint ACK can publish its captured final state.
    if (this.heldSinceSequence !== undefined) return;
    const updateB64 = bytesToBase64(delta);
    this.broadcast({
      kind: "update",
      peerId: this.peerId,
      name: this.displayName,
      color: this.color,
      selectedTopicIds: this.localSelection,
      ...(this.localViewport ? { viewport: this.localViewport } : {}),
      ...(this.localPresenting ? { presenting: true } : {}),
      updateB64,
    });
    // Eliminate solo private D1 write storm: when solo private with 0 remote peers, do NOT spam
    // POST /collab on every 250ms local/AI edit (same-browser tabs already synced via BroadcastChannel
    // above, and cloud durability is handled by snapshot PUT). Buffered deltas flush immediately if
    // a collaborator joins or sharing is enabled.
    if (this.isSoloThrottled() || this.aiBurstActive) return;
    this.schedulePush(pushDelayMs);
  };

  start(unsentSince?: ReturnType<LoroSyncAdapter["getVersion"]>): void {
    if (this.closed) return;

    // 1. Subscribe to local Loro adapter mutations and broadcast binary deltas
    this.unsubAdapter = this.adapter.subscribe(() => this.publishLocalMutations());

    // 2. Instant same-browser multi-tab sync via BroadcastChannel
    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(`loomind-collab:${this.owner}:${this.mapId}:${this.room}`);
        this.channel.onmessage = (event: MessageEvent<BroadcastPacket>) => {
          const msg = event.data;
          if (!msg || msg.peerId === this.peerId) return;
          if (msg.kind === "update" && msg.updateB64) {
            this.lastPeerMutationAt = Date.now();
            if (!this.applyRemoteBase64(msg.updateB64)) this.refresh();
          }
          if (msg.selectedTopicIds || msg.viewport || msg.presenting !== undefined) {
            const hadPeers = this.getRemotePeers().length > 0;
            const prev = this.peerMap.get(msg.peerId);
            this.peerMap.set(msg.peerId, {
              peerId: msg.peerId,
              name: msg.name,
              ...(msg.email ? { email: msg.email } : prev?.email ? { email: prev.email } : {}),
              color: msg.color,
              selectedTopicIds: msg.selectedTopicIds ?? prev?.selectedTopicIds ?? [],
              ...(msg.viewport ? { viewport: msg.viewport } : prev?.viewport ? { viewport: prev.viewport } : {}),
              ...(msg.presenting !== undefined
                ? (msg.presenting ? { presenting: true } : {})
                : prev?.presenting ? { presenting: true } : {}),
              updatedAt: Date.now(),
            });
            this.emitPeers();
            if (!hadPeers && this.soloPrivate) {
              if (this.pollTimer !== null) {
                globalThis.clearTimeout(this.pollTimer);
                this.pollTimer = null;
                this.scheduleNextPoll();
              }
              if (this.pendingDeltaBytes.length > 0 && this.heldSinceSequence === undefined && !this.aiBurstActive) {
                this.schedulePush(100);
              }
            }
          }
        };
      } catch {
        this.channel = null;
      }
    }

    // 3. Initial cloud pull + presence heartbeat (skip presence-only POST when solo private)
    void this.pollNow();
    if (!this.isSoloThrottled()) {
      void this.postUpdate(null);
    }
    if (unsentSince && unsentSince.compare(this.adapter.getVersion()) !== 0) {
      this.lastSentVersion = unsentSince;
      this.publishLocalMutations();
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibility);
    }
  }

  isApplyingRemote(): boolean {
    return this.applyingRemote;
  }

  setLocalSelection(topicIds: string[]): void {
    const prevKey = this.localSelection.join(",");
    const nextKey = topicIds.join(",");
    if (prevKey === nextKey) return;
    this.localSelection = topicIds.slice(0, 12);
    this.broadcastPresence();
    // Skip server presence-only POST on single-user private maps; local BroadcastChannel still syncs same-browser tabs instantly.
    if (this.isSoloThrottled()) return;
    if (this.aiBurstActive) return;
    this.schedulePush(400);
  }

  close(): void {
    this.closed = true;
    this.unsubAdapter?.();
    this.unsubAdapter = null;
    if (this.pendingPushTimer !== null) {
      globalThis.clearTimeout(this.pendingPushTimer);
      this.pendingPushTimer = null;
    }
    if (this.pollTimer !== null) {
      globalThis.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibility);
    }
    this.channel?.close();
    this.channel = null;
    this.syncMetaListeners.clear();
    this.accessListeners.clear();
  }

  private handleVisibility = () => {
    if (this.closed) return;
    if (typeof document !== "undefined" && !document.hidden) {
      this.lastActivityAt = Date.now();
      void this.pollNow();
    }
  };

  private broadcast(packet: BroadcastPacket): void {
    try {
      this.channel?.postMessage(packet);
    } catch {
      // Ignore closed channel
    }
  }

  applyRemoteBase64(updateB64: string): boolean {
    if (this.closed || !updateB64) return false;
    try {
      return this.applyRemoteBytes(base64ToBytes(updateB64));
    } catch {
      return false;
    }
  }

  applyRemoteBytes(bytes: Uint8Array): boolean {
    if (this.closed || !bytes.byteLength) return false;
    if (this.aiBurstDeferredPublish) {
      const wasActive = this.aiBurstActive;
      this.aiBurstActive = false;
      try {
        this.publishLocalMutations();
      } finally {
        this.aiBurstActive = wasActive;
      }
    }
    this.applyingRemote = true;
    try {
      const applied = this.adapter.importUpdates(bytes);
      this.lastSentVersion = this.adapter.getVersion();
      return applied;
    } catch {
      return false;
    } finally {
      this.applyingRemote = false;
    }
  }

  private schedulePush(delayMs = 250): void {
    if (this.closed || this.pushHalted || this.heldSinceSequence !== undefined || this.pendingPushTimer !== null) return;
    this.pendingPushTimer = globalThis.setTimeout(() => {
      this.pendingPushTimer = null;
      void this.flushPending();
    }, delayMs);
  }

  private async flushPending(): Promise<void> {
    if (this.closed || this.pushing || this.pushHalted || this.heldSinceSequence !== undefined) return;
    if (this.aiBurstActive) return;
    this.pushing = true;
    let shouldRetry = false;
    try {
      do {
        if (this.heldSinceSequence !== undefined || this.aiBurstActive) break;
        if (this.isSoloThrottled()) {
          // Stay silent on D1 while solo private with no remote peers (unless actively presenting).
          if (this.localPresenting) {
            await this.postUpdate(null);
          }
          break;
        }
        if (this.pendingDeltaBytes.length === 0) {
          await this.postUpdate(null);
          break;
        }
        // Coalesce consecutive unattempted small edits into a single frame before their first send,
        // while retrying any already-attempted unacknowledged frame verbatim.
        if (!this.pendingDeltaBytes[0].attempted && this.pendingDeltaBytes.length > 1) {
          let totalBytes = 0;
          let allUnattempted = true;
          for (const entry of this.pendingDeltaBytes) {
            if (entry.attempted) { allUnattempted = false; break; }
            totalBytes += entry.bytes.byteLength;
          }
          if (allUnattempted && totalBytes <= MAX_COALESCED_DELTA_BYTES) {
            const head = this.pendingDeltaBytes[0];
            const merged = this.adapter.exportUpdates(head.fromVersion);
            if (merged.byteLength <= MAX_COALESCED_DELTA_BYTES) {
              this.pendingDeltaBytes.splice(0, this.pendingDeltaBytes.length, {
                sequence: this.pendingDeltaBytes.at(-1)!.sequence,
                fromVersion: head.fromVersion,
                bytes: merged,
                attempted: false,
              });
            }
          }
        }
        const frame = this.pendingDeltaBytes[0];
        frame.attempted = true;
        const outcome = await this.postUpdate(bytesToBase64(frame.bytes));
        if (outcome === "ok") {
          this.retryBackoffMs = 2_000;
          if (this.pendingDeltaBytes[0] === frame) this.pendingDeltaBytes.shift();
        } else if (outcome === "fatal") {
          this.pushHalted = true;
          this.pendingDeltaBytes.length = 0;
          break;
        } else if (outcome === "drop_frame") {
          if (this.pendingDeltaBytes[0] === frame) this.pendingDeltaBytes.shift();
          break;
        } else {
          shouldRetry = true;
          break;
        }
      } while (
        !this.closed &&
        !this.pushHalted &&
        !this.aiBurstActive &&
        !this.isSoloThrottled() &&
        this.heldSinceSequence === undefined &&
        this.pendingDeltaBytes.length
      );
    } finally {
      this.pushing = false;
      if (
        !this.closed &&
        !this.pushHalted &&
        !this.aiBurstActive &&
        !this.isSoloThrottled() &&
        this.heldSinceSequence === undefined &&
        this.pendingDeltaBytes.length
      ) {
        const delay = shouldRetry ? this.retryBackoffMs : 250;
        if (shouldRetry) this.retryBackoffMs = Math.min(this.retryBackoffMs * 2, 30_000);
        this.schedulePush(delay);
      }
    }
  }

  queueWatermark(): number {
    if (this.aiBurstDeferredPublish) {
      const wasActive = this.aiBurstActive;
      this.aiBurstActive = false;
      try {
        this.publishLocalMutations();
      } finally {
        this.aiBurstActive = wasActive;
      }
    }
    return this.nextDeltaSequence;
  }

  /** Observing a committed remote document must never release our queued edits. */
  observeSavedDocument(revision: number, document: MindmapDocument): void {
    if (revision < this.revision) return;
    this.revision = Math.max(revision, this.revision);
    this.confirmedEvidence = sourceEvidenceProjection(document.sheets);
  }

  saved(revision: number, watermark: number, document: MindmapDocument, snapshot: string) {
    if (this.closed) return;
    if (revision < this.revision) {
      // A newer committed projection may already have removed this metadata.
      // Keep local frames for a fresh checkpoint instead of broadcasting an
      // obsolete ACK or treating it as confirmation of the newer live state.
      if (sourceEvidenceProjection(this.adapter.getDocument().sheets) !== this.confirmedEvidence) {
        this.heldSinceSequence ??= this.pendingDeltaBytes[0]?.sequence ?? this.nextDeltaSequence;
      }
      return;
    }
    this.observeSavedDocument(revision, document);
    if (this.heldSinceSequence !== undefined && this.heldSinceSequence <= watermark) {
      // Broadcast the actual committed snapshot atomically. Replaying individual
      // held deltas could expose metadata that was added and then undone.
      this.broadcast({
        kind: "update",
        peerId: this.peerId,
        name: this.displayName,
        color: this.color,
        selectedTopicIds: this.localSelection,
        ...(this.localViewport ? { viewport: this.localViewport } : {}),
        ...(this.localPresenting ? { presenting: true } : {}),
        updateB64: snapshot,
      });
      this.heldSinceSequence = this.nextDeltaSequence > watermark ? watermark + 1 : undefined;
    }
    this.pendingDeltaBytes = this.pendingDeltaBytes.filter((frame) => frame.sequence > watermark);
    if (this.pushHalted && this.pendingDeltaBytes.length === 0) {
      this.pushHalted = false;
      this.retryBackoffMs = 2_000;
    }
    if (this.pendingDeltaBytes.length && !this.isSoloThrottled() && !this.aiBurstActive) this.schedulePush();
  }

  private emitSyncMeta(meta: CollabSyncMeta): void {
    const prev = this.lastSyncMeta;
    this.lastSyncMeta = meta;
    if (prev && prev.myRole !== meta.myRole) {
      if (meta.myRole === "viewer") {
        this.effectiveReadOnly = true;
        this.pushHalted = true;
      } else if (!this.readOnly) {
        this.effectiveReadOnly = false;
        this.pushHalted = false;
      }
      this.emitAccessChange({
        kind: "role_changed",
        previousRole: prev.myRole,
        nextRole: meta.myRole,
      });
    } else if (!prev && meta.myRole === "viewer" && !this.readOnly) {
      this.effectiveReadOnly = true;
      this.pushHalted = true;
      this.emitAccessChange({
        kind: "role_changed",
        previousRole: "editor",
        nextRole: "viewer",
      });
    }
    const changed =
      !prev ||
      prev.myRole !== meta.myRole ||
      prev.reviewRevision !== meta.reviewRevision ||
      prev.latestReviewId !== meta.latestReviewId ||
      prev.openReviewCount !== meta.openReviewCount ||
      prev.unreadReviewCount !== meta.unreadReviewCount ||
      prev.latestDocRevision !== meta.latestDocRevision ||
      prev.viewersCanComment !== meta.viewersCanComment;
    if (changed) {
      for (const listener of this.syncMetaListeners) listener(meta);
    }
  }

  private emitAccessChange(event: CollabAccessChangeEvent): void {
    for (const listener of this.accessListeners) listener(event);
  }

  private async postUpdate(updateB64: string | null): Promise<"ok" | "retry" | "drop_frame" | "fatal"> {
    if (this.closed) return "fatal";
    try {
      const now = Date.now();
      this.lastViewportSentAt = now;
      this.lastPresenceSentAt = now;
      const res = await fetch(`/api/mindmaps/${this.mapId}/collab`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          [OWNER_HEADER]: this.owner,
          [ROOM_HEADER]: this.room,
          "X-Loomind-Locale": getLocale(),
          ...dbBookmarkHeaders(),
        },
        body: JSON.stringify({
          peerId: this.peerId,
          name: this.displayName,
          color: this.color,
          selectedTopicIds: this.localSelection,
          ...(this.localViewport ? { viewport: this.localViewport } : {}),
          ...(this.localPresenting ? { presenting: true } : {}),
          ...(updateB64 && !this.effectiveReadOnly ? { updateB64 } : {}),
        }),
        signal: AbortSignal.timeout(8_000),
      });
      captureDbBookmark(res);
      if (!res.ok) {
        if (!this.closed && (res.status === 413 || res.status === 409 || res.status === 400)) {
          this.refresh();
          return res.status === 409 ? "retry" : "drop_frame";
        }
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          if (!this.closed) {
            if (res.status === 403 && updateB64) {
              this.effectiveReadOnly = true;
              this.emitAccessChange({
                kind: "role_changed",
                previousRole: this.lastSyncMeta?.myRole,
                nextRole: "viewer",
                status: 403,
              });
            } else {
              this.emitAccessChange({
                kind: "revoked",
                previousRole: this.lastSyncMeta?.myRole,
                nextRole: null,
                status: res.status,
              });
            }
            this.refresh();
          }
          return "fatal";
        }
        return "retry";
      }
      const data = (await res.json()) as {
        seq?: number;
        peers?: CollabPeer[];
        meta?: Partial<CollabSyncMeta>;
      };
      if (Array.isArray(data.peers)) {
        this.mergeServerPeers(data.peers);
      }
      if (data.meta?.myRole) {
        const merged: CollabSyncMeta = {
          myRole: data.meta.myRole,
          reviewRevision: data.meta.reviewRevision ?? this.lastSyncMeta?.reviewRevision ?? 0,
          latestReviewId: data.meta.latestReviewId ?? this.lastSyncMeta?.latestReviewId ?? 0,
          openReviewCount: data.meta.openReviewCount ?? this.lastSyncMeta?.openReviewCount ?? 0,
          unreadReviewCount: data.meta.unreadReviewCount ?? this.lastSyncMeta?.unreadReviewCount ?? 0,
          latestDocRevision: data.meta.latestDocRevision ?? this.lastSyncMeta?.latestDocRevision ?? this.revision,
          viewersCanComment: data.meta.viewersCanComment ?? this.lastSyncMeta?.viewersCanComment ?? false,
        };
        this.emitSyncMeta(merged);
      }
      return !updateB64 || (typeof data.seq === "number" && data.seq > 0) ? "ok" : "retry";
    } catch {
      return "retry";
    }
  }

  private async pollNow(): Promise<void> {
    if (this.closed || this.polling) return;
    if (this.pollTimer !== null) {
      globalThis.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }

    if (typeof document !== "undefined" && document.hidden) {
      this.scheduleNextPoll();
      return;
    }

    this.polling = true;
    try {
      const res = await fetchRoomUpdates(this.owner, this.mapId, this.room, this.cursor);
      captureDbBookmark(res);
      if (res.ok) {
        const data = (await res.json()) as CollabGetResponse;
        if (this.closed) return;
        let incomplete = false;
        let appliedRemoteUpdate = false;
        if (Array.isArray(data.updates)) {
          for (const item of data.updates) {
            if (item.seq <= this.cursor) continue;
            if (item.peerId !== this.peerId) {
              if (!this.applyRemoteBase64(item.updateB64)) incomplete = true;
              else appliedRemoteUpdate = true;
            }
            if (!incomplete) this.cursor = item.seq;
          }
        }
        if (appliedRemoteUpdate) {
          this.lastPeerMutationAt = Date.now();
        }
        if (data.meta) {
          this.emitSyncMeta(data.meta);
        }
        if (incomplete || (data.revision ?? 0) > this.revision) this.refresh();
        if (Array.isArray(data.peers)) {
          this.mergeServerPeers(data.peers);
        }
        // Keep presence fresh on the server while peers are online or presenting,
        // otherwise mindmap_presence expires after 20s when a user stops moving.
        const remotePeers = this.getRemotePeers();
        if (
          !this.closed &&
          !this.isSoloThrottled() &&
          (remotePeers.length > 0 || this.localPresenting) &&
          Date.now() - this.lastPresenceSentAt >= PRESENCE_HEARTBEAT_MS
        ) {
          this.schedulePush(50);
        }
      } else if ((res.status === 409 || res.status === 403 || res.status === 404) && !this.closed) {
        if (res.status === 403 || res.status === 404) {
          this.pushHalted = true;
          this.emitAccessChange({
            kind: "revoked",
            previousRole: this.lastSyncMeta?.myRole,
            nextRole: null,
            status: res.status,
          });
        }
        this.refresh();
      }
    } catch {
      // Ignore network blips
    } finally { this.polling = false; }

    this.scheduleNextPoll();
  }

  private scheduleNextPoll(): void {
    if (this.closed) return;
    const now = Date.now();
    const remotePeers = this.getRemotePeers();
    const hasOthers = remotePeers.length > 0;
    const someonePresenting = this.localPresenting || remotePeers.some((peer) => Boolean(peer.presenting));
    const lastInteractionAt = Math.max(this.lastActivityAt, this.lastPeerMutationAt);
    const quietMs = now - lastInteractionAt;

    let interval: number;
    if (hasOthers) {
      if (someonePresenting || quietMs < ACTIVE_PEER_WARM_WINDOW_MS) {
        interval = ACTIVE_PEER_BURST_POLL_MS;
      } else if (quietMs < ACTIVE_PEER_IDLE_WINDOW_MS) {
        interval = ACTIVE_PEER_STEADY_POLL_MS;
      } else {
        interval = SHARED_ACTIVE_POLL_MS;
      }
    } else if (this.soloPrivate) {
      interval = quietMs > IDLE_BACKOFF_MS ? SOLO_IDLE_POLL_MS : SOLO_ACTIVE_POLL_MS;
    } else {
      interval = quietMs > IDLE_BACKOFF_MS ? SHARED_IDLE_POLL_MS : SHARED_ACTIVE_POLL_MS;
    }

    this.pollTimer = globalThis.setTimeout(() => {
      this.pollTimer = null;
      void this.pollNow();
    }, interval);
  }

  private mergeServerPeers(serverPeers: CollabPeer[]): void {
    const hadPeers = this.getRemotePeers().length > 0;
    const now = Date.now();
    // Prune stale local broadcast peers (> 20s)
    for (const [id, peer] of this.peerMap) {
      if (now - peer.updatedAt > 20_000) this.peerMap.delete(id);
    }
    for (const p of serverPeers) {
      if (p.peerId === this.peerId) continue;
      this.peerMap.set(p.peerId, p);
    }
    const nowHasPeers = this.getRemotePeers().length > 0;
    this.emitPeers();
    if (!hadPeers && nowHasPeers && this.soloPrivate) {
      // Match BroadcastChannel discovery: replace an already-scheduled solo
      // poll so an HTTP-discovered collaborator's edits arrive promptly, and flush any buffered local deltas.
      if (this.pollTimer !== null) {
        globalThis.clearTimeout(this.pollTimer);
        this.pollTimer = null;
        this.scheduleNextPoll();
      }
      if (this.heldSinceSequence === undefined && !this.aiBurstActive) {
        this.schedulePush(100);
      }
    }
  }

  private getRemotePeers(): CollabPeer[] {
    const now = Date.now();
    return Array.from(this.peerMap.values()).filter(
      (p) => p.peerId !== this.peerId && now - p.updatedAt <= PRESENCE_TTL_CLIENT_MS,
    );
  }

  private emitPeers(): void {
    if (this.closed) return;
    this.onPeersChange(this.getRemotePeers());
  }
}
