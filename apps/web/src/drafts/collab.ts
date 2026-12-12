import { getLocale } from "@mindmap/core/i18n";
import type { MindmapDocument, PeerPresence } from "@mindmap/core";
import type { LoroSyncAdapter } from "@mindmap/core/loro";
import { captureDbBookmark, dbBookmarkHeaders } from "../db-bookmark.js";
import { DRAFT_LIMIT, OWNER_HEADER, ROOM_HEADER } from "./shared.js";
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

interface BroadcastPacket {
  kind: "update" | "presence";
  peerId: string;
  name: string;
  color: string;
  selectedTopicIds?: string[];
  updateB64?: string;
}

export interface CollabGetResponse {
  revision?: number;
  latestSeq: number;
  updates: Array<{ seq: number; peerId: string; actor: string; updateB64: string }>;
  peers: PeerPresence[];
}

export function fetchRoomUpdates(owner: string, mapId: string, room: string, cursor: number) {
  return fetch(`/api/mindmaps/${mapId}/collab?since=${cursor}`, {
    credentials: "same-origin", cache: "no-store", headers: { [OWNER_HEADER]: owner, [ROOM_HEADER]: room, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    signal: AbortSignal.timeout(8_000),
  });
}

const MAX_COALESCED_DELTA_BYTES = 256 * 1024;
const IDLE_BACKOFF_MS = 60_000;
const SOLO_ACTIVE_POLL_MS = 30_000;
const SOLO_IDLE_POLL_MS = 60_000;

interface QueuedDelta {
  /** Stable checkpoint watermark; coalescing must not replace its identity. */
  sequence: number;
  fromVersion: ReturnType<LoroSyncAdapter["getVersion"]>;
  bytes: Uint8Array;
  attempted: boolean;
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
  private peerMap = new Map<string, PeerPresence>();
  private unsubAdapter: (() => void) | null = null;
  private lastSentVersion: ReturnType<LoroSyncAdapter["getVersion"]>;
  private pendingDeltaBytes: QueuedDelta[] = [];
  private nextDeltaSequence = 0;
  private heldSinceSequence: number | undefined;
  private confirmedEvidence: string | null;
  private pushHalted = false;
  private retryBackoffMs = 2_000;
  private lastActivityAt = Date.now();
  private approxDocBytes = -1;
  private lastAssetsChars = -1;
  private soloPrivate: boolean;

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

  setSoloPrivate(solo: boolean): void {
    if (this.soloPrivate === solo) return;
    const wasThrottled = this.isSoloThrottled();
    this.soloPrivate = solo;
    if (this.closed) return;
    if (wasThrottled && !this.isSoloThrottled()) {
      // Map was shared or moved into a workspace: wake up immediately.
      void this.postUpdate(null);
      void this.pollNow();
    } else if (this.pollTimer !== null) {
      globalThis.clearTimeout(this.pollTimer);
      this.pollTimer = null;
      this.scheduleNextPoll();
    }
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

  start(unsentSince?: ReturnType<LoroSyncAdapter["getVersion"]>): void {
    if (this.closed) return;

    // 1. Subscribe to local Loro adapter mutations and broadcast binary deltas
    const publish = () => {
      if (this.closed) return;
      if (this.applyingRemote) return;
      if (this.readOnly) return;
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
        updateB64,
      });
      this.schedulePush();
    };
    this.unsubAdapter = this.adapter.subscribe(publish);

    // 2. Instant same-browser multi-tab sync via BroadcastChannel
    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(`loomind-collab:${this.owner}:${this.mapId}:${this.room}`);
        this.channel.onmessage = (event: MessageEvent<BroadcastPacket>) => {
          const msg = event.data;
          if (!msg || msg.peerId === this.peerId) return;
          if (msg.kind === "update" && msg.updateB64) {
            if (!this.applyRemoteBase64(msg.updateB64)) this.refresh();
          }
          if (msg.selectedTopicIds) {
            const hadPeers = this.getRemotePeers().length > 0;
            this.peerMap.set(msg.peerId, {
              peerId: msg.peerId,
              name: msg.name,
              color: msg.color,
              selectedTopicIds: msg.selectedTopicIds,
              updatedAt: Date.now(),
            });
            this.emitPeers();
            if (!hadPeers && this.soloPrivate && this.pollTimer !== null) {
              globalThis.clearTimeout(this.pollTimer);
              this.pollTimer = null;
              this.scheduleNextPoll();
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
      publish();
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
    this.broadcast({
      kind: "presence",
      peerId: this.peerId,
      name: this.displayName,
      color: this.color,
      selectedTopicIds: this.localSelection,
    });
    // Skip server presence-only POST on single-user private maps; local BroadcastChannel still syncs same-browser tabs instantly.
    if (this.isSoloThrottled() && this.pendingDeltaBytes.length === 0) return;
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
    this.pushing = true;
    let shouldRetry = false;
    try {
      do {
        if (this.heldSinceSequence !== undefined) break;
        if (this.pendingDeltaBytes.length === 0) {
          if (!this.isSoloThrottled()) {
            await this.postUpdate(null);
          }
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
      } while (!this.closed && !this.pushHalted && this.heldSinceSequence === undefined && this.pendingDeltaBytes.length);
    } finally {
      this.pushing = false;
      if (!this.closed && !this.pushHalted && this.heldSinceSequence === undefined && this.pendingDeltaBytes.length) {
        const delay = shouldRetry ? this.retryBackoffMs : 250;
        if (shouldRetry) this.retryBackoffMs = Math.min(this.retryBackoffMs * 2, 30_000);
        this.schedulePush(delay);
      }
    }
  }

  queueWatermark(): number { return this.nextDeltaSequence; }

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
      this.broadcast({ kind: "update", peerId: this.peerId, name: this.displayName,
        color: this.color, selectedTopicIds: this.localSelection, updateB64: snapshot });
      this.heldSinceSequence = this.nextDeltaSequence > watermark ? watermark + 1 : undefined;
    }
    this.pendingDeltaBytes = this.pendingDeltaBytes.filter((frame) => frame.sequence > watermark);
    if (this.pushHalted && this.pendingDeltaBytes.length === 0) {
      this.pushHalted = false;
      this.retryBackoffMs = 2_000;
    }
    if (this.pendingDeltaBytes.length) this.schedulePush();
  }

  private async postUpdate(updateB64: string | null): Promise<"ok" | "retry" | "drop_frame" | "fatal"> {
    if (this.closed) return "fatal";
    try {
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
          ...(updateB64 && !this.readOnly ? { updateB64 } : {}),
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
          if (!this.closed) this.refresh();
          return "fatal";
        }
        return "retry";
      }
      const data = (await res.json()) as { seq?: number; peers?: PeerPresence[] };
      if (Array.isArray(data.peers)) {
        this.mergeServerPeers(data.peers);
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
        if (Array.isArray(data.updates)) {
          for (const item of data.updates) {
            if (item.seq <= this.cursor) continue;
            if (item.peerId !== this.peerId && !this.applyRemoteBase64(item.updateB64)) incomplete = true;
            if (!incomplete) this.cursor = item.seq;
          }
        }
        if (incomplete || (data.revision ?? 0) > this.revision) this.refresh();
        if (Array.isArray(data.peers)) {
          this.mergeServerPeers(data.peers);
        }
      } else if ((res.status === 409 || res.status === 403 || res.status === 404) && !this.closed) {
        if (res.status === 403 || res.status === 404) {
          this.pushHalted = true;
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
    const hasOthers = this.getRemotePeers().length > 0;
    const isIdle = Date.now() - this.lastActivityAt > IDLE_BACKOFF_MS;
    const interval = hasOthers
      ? 2_000
      : this.soloPrivate
        ? (isIdle ? SOLO_IDLE_POLL_MS : SOLO_ACTIVE_POLL_MS)
        : (isIdle ? 10_000 : 5_000);
    this.pollTimer = globalThis.setTimeout(() => {
      this.pollTimer = null;
      void this.pollNow();
    }, interval);
  }

  private mergeServerPeers(serverPeers: PeerPresence[]): void {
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
      // poll so an HTTP-discovered collaborator's edits arrive promptly.
      if (this.pollTimer !== null) {
        globalThis.clearTimeout(this.pollTimer);
        this.pollTimer = null;
        this.scheduleNextPoll();
      }
      this.schedulePush(100);
    }
  }

  private getRemotePeers(): PeerPresence[] {
    const now = Date.now();
    return Array.from(this.peerMap.values()).filter(
      (p) => p.peerId !== this.peerId && now - p.updatedAt <= 25_000,
    );
  }

  private emitPeers(): void {
    if (this.closed) return;
    this.onPeersChange(this.getRemotePeers());
  }
}
