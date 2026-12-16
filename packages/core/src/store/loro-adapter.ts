import {
  LoroDoc,
  UndoManager,
  type LoroEventBatch,
  type LoroTree,
  type LoroTreeNode,
  type TreeDiffItem,
  type TreeID,
  type VersionVector,
} from "loro-crdt";
import {
  DEFAULT_THEME_CONFIG,
  type InlineAsset,
  type MindmapBoundary,
  type MindmapDocument,
  type MindmapRelationship,
  type MindmapSheet,
  type MindmapSummary,
  type MindmapThemeConfig,
  type MindmapTopic,
  type PitchStoryline,
  type SheetIntentProfile,
} from "../model/document.js";
import { canonicalJson } from "../model/schema.js";
import { SheetSourceTaskSchema } from "../model/source-task-schema.js";
import type { PitchDeckV2, PitchSlideV2 } from "../pitch/schema.js";
import type { MindmapCommand } from "./commands.js";
import { applyMindmapCommand, findTopicLocation, type CommandRejection } from "./reducer.js";
import type { ApplyCommandOptions, PeerPresence, SyncAdapter } from "./sync-adapter.js";

export type { PeerPresence };

const FIELD_PREFIX = "f:";
const COALESCE_WINDOW_MS = 600;
const LORO_COALESCE_MERGE_MS = 3_600_000;
const PRESENCE_STALE_TTL_MS = 60_000;
type EntityKind = "float" | "boundary" | "summary" | "rel" | "pitchSlide";

interface SheetMeta {
  id: string;
  title: string;
  structure: MindmapSheet["structure"];
  direction: MindmapSheet["direction"];
  spacing: MindmapSheet["spacing"];
  branchOrder?: MindmapSheet["branchOrder"];
  theme?: Partial<MindmapThemeConfig>;
  intent?: SheetIntentProfile;
  sourceTask?: MindmapSheet["sourceTask"];
  pitchPlan?: PitchStoryline;
  pitchDeck?: PitchDeckV2;
  rootTopicId: string;
  floatingTopics: MindmapTopic[];
  boundaries: MindmapBoundary[];
  summaries: MindmapSummary[];
  relationships: MindmapRelationship[];
}

function fallbackRootTopic(rootTopicId: string): MindmapTopic {
  return {
    id: rootTopicId,
    title: { type: "doc", content: [{ type: "paragraph" }] },
    children: [],
  };
}

function sameOwnFields(a: MindmapTopic, b: MindmapTopic): boolean {
  if (a === b) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (key === "children") continue;
    if (!Object.hasOwn(b, key) || (a as unknown as Record<string, unknown>)[key] !== (b as unknown as Record<string, unknown>)[key]) {
      return false;
    }
  }
  return true;
}

function sheetMetadataChanged(prev: MindmapDocument, next: MindmapDocument): boolean {
  if (prev.sheets.length !== next.sheets.length) return true;
  for (let i = 0; i < next.sheets.length; i += 1) {
    const a = prev.sheets[i];
    const b = next.sheets[i];
    if (
      a.id !== b.id ||
      a.title !== b.title ||
      a.structure !== b.structure ||
      a.direction !== b.direction ||
      a.spacing !== b.spacing ||
      a.branchOrder !== b.branchOrder ||
      a.theme !== b.theme ||
      a.intent !== b.intent ||
      a.sourceTask !== b.sourceTask ||
      a.pitchPlan !== b.pitchPlan ||
      a.pitchDeck !== b.pitchDeck ||
      a.rootTopic.id !== b.rootTopic.id ||
      a.floatingTopics !== b.floatingTopics ||
      a.boundaries !== b.boundaries ||
      a.summaries !== b.summaries ||
      a.relationships !== b.relationships
    ) {
      return true;
    }
  }
  return false;
}

export class LoroSyncAdapter implements SyncAdapter {
  private loro: LoroDoc;
  private tree: LoroTree;
  private undoManager: UndoManager;
  private cachedDoc: MindmapDocument;
  private topicIdToTreeId = new Map<string, TreeID>();
  private treeIdToTopicId = new Map<TreeID, string>();
  private topicByTreeId = new Map<TreeID, MindmapTopic>();
  private parentTreeIdByTreeId = new Map<TreeID, TreeID | undefined>();
  private parsedAssetCache = new Map<string, { encoded: string; asset: InlineAsset }>();
  private parsedSheetEntityCache = new Map<string, { encoded: string; entity: unknown }>();
  private pitchSlideStorageKeys = new Map<string, string[]>();
  private pitchSlideKeySequence = 0;
  private listeners = new Set<(doc: MindmapDocument, dirtyTopicIds: ReadonlySet<string>) => void>();
  private presences = new Map<string, PeerPresence>();
  private presenceListeners = new Set<(peers: PeerPresence[]) => void>();
  private lastCoalesceKey?: string;
  private lastCoalesceAt = 0;
  private txDepth = 0;
  private txHasCommitted = false;

  constructor(initialDoc?: MindmapDocument, peerId?: number | bigint) {
    this.loro = new LoroDoc();
    if (peerId !== undefined) this.loro.setPeerId(peerId);
    this.tree = this.loro.getTree("topics");
    this.tree.enableFractionalIndex(0);
    this.undoManager = new UndoManager(this.loro, { maxUndoSteps: 100, mergeInterval: 0 });
    this.cachedDoc = initialDoc ?? {
      format: "mindmap-document",
      version: 1,
      activeSheetId: "",
      theme: DEFAULT_THEME_CONFIG,
      sheets: [],
      assets: {},
      deletedIds: [],
    };
    if (initialDoc) {
      this.writeDocumentToLoro(initialDoc);
      this.loro.commit();
      this.undoManager.clear();
      this.cachedDoc = initialDoc;
    }
  }

  static fromSnapshot(snapshot: Uint8Array, peerId?: number | bigint): LoroSyncAdapter {
    const adapter = new LoroSyncAdapter(undefined, peerId);
    if (!adapter.importUpdates(snapshot)) throw new Error("Incomplete Loro snapshot");
    adapter.undoManager.clear();
    return adapter;
  }

  getDocument(): MindmapDocument {
    return this.cachedDoc;
  }

  getLoroDoc(): LoroDoc {
    return this.loro;
  }

  getVersion(): VersionVector {
    return this.loro.oplogVersion();
  }

  exportSnapshot(): Uint8Array {
    return this.loro.export({ mode: "snapshot" });
  }

  exportUpdates(from?: VersionVector): Uint8Array {
    return this.loro.export(from ? { mode: "update", from } : { mode: "update" });
  }

  importUpdates(bytes: Uint8Array): boolean {
    const canReconcileIncrementally =
      this.cachedDoc.sheets.length > 0 &&
      this.topicByTreeId.size > 0 &&
      !this.isLegacySheets();
    if (!canReconcileIncrementally) {
      const result = this.loro.import(bytes);
      if (result.success.size) {
        this.resetCoalesce();
        this.cachedDoc = this.readDocumentFromLoro(true);
        this.notify(new Set());
      }
      return !result.pending?.size;
    }
    const batches = this.captureLoroEvents(() => this.loro.import(bytes));
    const result = batches.result;
    if (result.success.size) {
      this.resetCoalesce();
      const reconciled = this.reconcileDocumentFromCapturedEvents(batches.events);
      this.cachedDoc = reconciled.doc;
      this.notify(reconciled.dirtyTopicIds);
    }
    return !result.pending?.size;
  }

  replaceDocument(doc: MindmapDocument): void {
    this.resetCoalesce();
    this.writeDocumentToLoro(doc);
    this.loro.commit();
    this.undoManager.clear();
    this.cachedDoc = doc;
    this.notify(new Set());
  }

  reconcileDraft(doc: MindmapDocument): void {
    this.resetCoalesce();
    this.reconcileTree(doc);
    this.writeMetaToLoro(doc);
    this.loro.commit();
    this.cachedDoc = this.readDocumentFromLoro(true);
    this.notify(new Set());
  }

  private resetCoalesce(): void {
    this.lastCoalesceKey = undefined;
    this.lastCoalesceAt = 0;
    this.txDepth = 0;
    this.txHasCommitted = false;
  }

  beginTransaction(_label?: string): void {
    if (this.txDepth === 0) {
      this.lastCoalesceKey = undefined;
      this.lastCoalesceAt = 0;
      this.txHasCommitted = false;
    }
    this.txDepth += 1;
  }

  endTransaction(): void {
    if (this.txDepth === 0) return;
    this.txDepth -= 1;
    if (this.txDepth === 0) {
      this.txHasCommitted = false;
      this.lastCoalesceKey = undefined;
      this.lastCoalesceAt = 0;
    }
  }

  runTransaction<T>(fn: () => T, label?: string): T {
    this.beginTransaction(label);
    try {
      return fn();
    } finally {
      this.endTransaction();
    }
  }

  private isLegacySheets(): boolean {
    return typeof this.loro.getMap("meta").get("sheetsMeta") === "string";
  }

  private isLegacyTheme(): boolean {
    return typeof this.loro.getMap("meta").get("theme") === "string";
  }

  private reconcileTree(doc: MindmapDocument): void {
    const retained = new Set<TreeID>();
    const visit = (sheetId: string, topic: MindmapTopic, index: number, parent?: TreeID) => {
      const previous = this.topicIdToTreeId.get(topic.id);
      const node = (previous && this.tree.getNodeByID(previous)) || this.tree.createNode(parent, index);
      if (node.parent()?.id !== parent || node.index() !== index) this.tree.move(node.id, parent, index);
      this.syncNodeFields(node, sheetId, topic);
      retained.add(node.id);
      topic.children.forEach((child, position) => visit(sheetId, child, position, node.id));
    };
    doc.sheets.forEach((sheet, index) => visit(sheet.id, sheet.rootTopic, index));
    for (const node of this.tree.getNodes()) {
      if (!retained.has(node.id) && !this.tree.isNodeDeleted(node.id)) this.tree.delete(node.id);
    }
  }

  applyCommand(cmd: MindmapCommand, options?: ApplyCommandOptions): CommandRejection | undefined {
    const prevDoc = this.cachedDoc;
    let nextDoc: MindmapDocument;
    let dirtyTopicIds: Set<string>;

    if (cmd.type === "batch") {
      // Execute batch sub-commands once in a single pass, syncing each applied step to Loro
      // without double-running applyMindmapCommand per sub-command.
      const batchResult = this.applyBatchToLoro(cmd, prevDoc);
      if (batchResult.rejected) return batchResult.rejected;
      if (!batchResult.changed) return undefined;
      nextDoc = batchResult.nextDoc;
      dirtyTopicIds = batchResult.dirtyTopicIds;
    } else {
      const { nextDoc: reducedDoc, patches, dirtyTopicIds: reducedDirty, rejected } = applyMindmapCommand(prevDoc, cmd);
      if (rejected) return rejected;
      if (patches.length === 0) return undefined;

      // Fast O(1) path for single attached tree-topic own-field mutations (no metadata/tree walk).
      const fastSynced = this.trySyncSingleTreeTopicPatches(cmd, patches, reducedDoc);
      if (!fastSynced) this.syncCommandToLoro(cmd, prevDoc, reducedDoc);
      nextDoc = reducedDoc;
      dirtyTopicIds = reducedDirty;
    }

    const now = Date.now();
    const coalesceKey = options?.coalesceKey;
    const windowMs =
      options?.coalesceWindowMs === null
        ? Number.POSITIVE_INFINITY
        : options?.coalesceWindowMs ?? COALESCE_WINDOW_MS;
    const shouldMerge =
      this.txDepth > 0
        ? this.txHasCommitted
        : Boolean(coalesceKey) &&
          this.lastCoalesceKey === coalesceKey &&
          now - this.lastCoalesceAt < windowMs;
    this.undoManager.setMergeInterval(shouldMerge ? LORO_COALESCE_MERGE_MS : 0);
    try {
      this.loro.commit();
    } finally {
      this.undoManager.setMergeInterval(0);
    }
    if (this.txDepth > 0) {
      this.txHasCommitted = true;
      this.lastCoalesceKey = undefined;
      this.lastCoalesceAt = 0;
    } else {
      this.lastCoalesceKey = coalesceKey;
      this.lastCoalesceAt = coalesceKey ? now : 0;
    }

    this.cachedDoc = nextDoc;
    this.notify(dirtyTopicIds);
    return undefined;
  }

  undo(): void {
    if (!this.undoManager.canUndo()) return;
    this.resetCoalesce();
    const { events } = this.captureLoroEvents(() => {
      this.undoManager.undo();
    });
    const reconciled = this.reconcileDocumentFromCapturedEvents(events);
    this.cachedDoc = reconciled.doc;
    this.notify(reconciled.dirtyTopicIds);
  }

  redo(): void {
    if (!this.undoManager.canRedo()) return;
    this.resetCoalesce();
    const { events } = this.captureLoroEvents(() => {
      this.undoManager.redo();
    });
    const reconciled = this.reconcileDocumentFromCapturedEvents(events);
    this.cachedDoc = reconciled.doc;
    this.notify(reconciled.dirtyTopicIds);
  }

  canUndo(): boolean {
    return this.undoManager.canUndo();
  }

  canRedo(): boolean {
    return this.undoManager.canRedo();
  }

  subscribe(listener: (doc: MindmapDocument, dirtyTopicIds: ReadonlySet<string>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private evictStalePresences(now: number): boolean {
    let evicted = false;
    for (const [peerId, p] of this.presences) {
      if (now - p.updatedAt > PRESENCE_STALE_TTL_MS) {
        this.presences.delete(peerId);
        evicted = true;
      }
    }
    return evicted;
  }

  setPeerPresence(presence: PeerPresence): void {
    const now = Date.now();
    this.evictStalePresences(now);
    this.presences.set(presence.peerId, { ...presence, updatedAt: now });
    const list = Array.from(this.presences.values());
    for (const l of this.presenceListeners) l(list);
  }

  removePeerPresence(peerId: string): void {
    if (!this.presences.delete(peerId)) return;
    const list = Array.from(this.presences.values());
    for (const l of this.presenceListeners) l(list);
  }

  getPeerPresences(): PeerPresence[] {
    this.evictStalePresences(Date.now());
    return Array.from(this.presences.values());
  }

  subscribePresence(listener: (peers: PeerPresence[]) => void): () => void {
    this.presenceListeners.add(listener);
    return () => {
      this.presenceListeners.delete(listener);
    };
  }

  private notify(dirty: ReadonlySet<string>): void {
    for (const l of this.listeners) l(this.cachedDoc, dirty);
  }

  private writeMetaToLoro(doc: MindmapDocument, prevDoc?: MindmapDocument, command?: MindmapCommand): void {
    const meta = this.loro.getMap("meta");
    const setChanged = (key: string, value: string) => { if (meta.get(key) !== value) meta.set(key, value); };
    if (!prevDoc || doc.activeSheetId !== prevDoc.activeSheetId) {
      setChanged("activeSheetId", doc.activeSheetId);
    }
    if (!prevDoc || doc.theme !== prevDoc.theme) {
      if (this.isLegacyTheme()) {
        setChanged("theme", JSON.stringify(doc.theme));
      } else {
        this.writeV2Theme(doc.theme, prevDoc?.theme);
      }
    }
    if (!prevDoc || doc.assets !== prevDoc.assets) {
      if (typeof meta.get("assets") === "string") {
        setChanged("assets", JSON.stringify(doc.assets));
      } else {
        const byId = this.loro.getMap("assetsById");
        const existing = new Set(byId.keys());
        for (const id of existing) {
          if (!Object.hasOwn(doc.assets, id)) {
            byId.delete(id);
            this.parsedAssetCache.delete(id);
          }
        }
        for (const [id, asset] of Object.entries(doc.assets)) {
          if (existing.has(id) && prevDoc?.assets[id] === asset) continue;
          const encoded = JSON.stringify(asset);
          if (byId.get(id) !== encoded) byId.set(id, encoded);
          this.parsedAssetCache.set(id, { encoded, asset });
        }
      }
    }
    if (!prevDoc || doc.deletedIds !== prevDoc.deletedIds) {
      if (this.isLegacySheets() || typeof meta.get("deletedIds") === "string") {
        setChanged("deletedIds", JSON.stringify(doc.deletedIds));
      } else {
        this.writeV2DeletedIds(doc.deletedIds, prevDoc?.deletedIds);
      }
    }
    if (!prevDoc || sheetMetadataChanged(prevDoc, doc)) {
      if (this.isLegacySheets()) {
        const sheetsMeta: SheetMeta[] = doc.sheets.map((s) => ({
          id: s.id,
          title: s.title,
          structure: s.structure,
          direction: s.direction,
          spacing: s.spacing,
          branchOrder: s.branchOrder,
          theme: s.theme,
          intent: s.intent,
          sourceTask: s.sourceTask,
          pitchPlan: s.pitchPlan,
          pitchDeck: s.pitchDeck,
          rootTopicId: s.rootTopic.id,
          floatingTopics: s.floatingTopics,
          boundaries: s.boundaries,
          summaries: s.summaries,
          relationships: s.relationships,
        }));
        setChanged("sheetsMeta", JSON.stringify(sheetsMeta));
      } else {
        this.writeV2Sheets(doc, prevDoc, command);
      }
    }
  }

  private writeV2DeletedIds(nextIds: readonly string[], prevIds?: readonly string[]): void {
    const map = this.loro.getMap("deletedIdsById");
    if (!prevIds) {
      const nextSet = new Set(nextIds);
      for (const id of Array.from(map.keys())) {
        if (!nextSet.has(id)) map.delete(id);
      }
      for (let i = 0; i < nextIds.length; i++) {
        const id = nextIds[i];
        if (map.get(id) === undefined) map.set(id, i);
      }
      return;
    }
    // Fast append-only delta path when deletedIds strictly grew by suffix (all normal delete commands).
    let isAppendOnly = nextIds.length >= prevIds.length;
    if (isAppendOnly) {
      for (let i = 0; i < prevIds.length; i++) {
        if (nextIds[i] !== prevIds[i]) {
          isAppendOnly = false;
          break;
        }
      }
    }
    if (isAppendOnly) {
      for (let i = prevIds.length; i < nextIds.length; i++) {
        const id = nextIds[i];
        if (map.get(id) === undefined) map.set(id, i);
      }
      return;
    }
    const nextSet = new Set(nextIds);
    const prevSet = new Set(prevIds);
    for (const id of prevIds) {
      if (!nextSet.has(id) && map.get(id) !== undefined) map.delete(id);
    }
    for (let i = 0; i < nextIds.length; i++) {
      const id = nextIds[i];
      if (!prevSet.has(id) || map.get(id) === undefined) {
        map.set(id, i);
      }
    }
  }

  private writeV2Theme(theme: MindmapThemeConfig, prevTheme?: MindmapThemeConfig): void {
    const themeMap = this.loro.getMap("theme");
    const nextObj = theme as unknown as Record<string, unknown>;
    const prevObj = prevTheme as unknown as Record<string, unknown> | undefined;
    if (!prevObj) {
      for (const key of Array.from(themeMap.keys())) {
        if (!Object.hasOwn(nextObj, key) || nextObj[key] === undefined) {
          themeMap.delete(key);
        }
      }
      for (const [key, value] of Object.entries(nextObj)) {
        if (value === undefined) continue;
        const encoded = JSON.stringify(value);
        if (themeMap.get(key) !== encoded) themeMap.set(key, encoded);
      }
      return;
    }
    const keys = new Set([...Object.keys(prevObj), ...Object.keys(nextObj)]);
    for (const key of keys) {
      if (prevObj[key] === nextObj[key]) continue;
      if (nextObj[key] === undefined) {
        if (themeMap.get(key) !== undefined) themeMap.delete(key);
      } else {
        const encoded = JSON.stringify(nextObj[key]);
        if (themeMap.get(key) !== encoded) themeMap.set(key, encoded);
      }
    }
  }

  private writePitchDeck(sheetId: string, deck?: PitchDeckV2, previous?: PitchDeckV2, command?: MindmapCommand): void {
    const sheetMeta = this.loro.getMap("sheetMeta");
    const entities = this.loro.getMap("sheetEntities");
    const prefix = encodeURIComponent(sheetId);
    const legacyKey = `${prefix}:pitchDeck`;
    const metaKey = `${prefix}:pitchDeckMeta`;
    const orderKey = `${prefix}:pitchSlideOrder`;
    const itemPrefix = `${prefix}:pitchSlide:`;
    const entityKeys = Array.from(entities.keys()).filter((key) => key.startsWith(itemPrefix));
    if (!deck) {
      for (const key of [legacyKey, metaKey, orderKey]) {
        if (sheetMeta.get(key) !== undefined) sheetMeta.delete(key);
      }
      for (const key of entityKeys) entities.delete(key);
      this.pitchSlideStorageKeys.delete(sheetId);
      return;
    }

    if (typeof sheetMeta.get(legacyKey) === "string" && typeof sheetMeta.get(metaKey) !== "string") {
      // Retain legacy whole-deck semantics. Splitting the same baseline on two
      // offline peers can overwrite their independent edits during migration.
      const encoded = JSON.stringify(deck);
      if (sheetMeta.get(legacyKey) !== encoded) sheetMeta.set(legacyKey, encoded);
      this.pitchSlideStorageKeys.delete(sheetId);
      return;
    }
    if (sheetMeta.get(legacyKey) !== undefined) sheetMeta.delete(legacyKey);
    const { slides, ...metadata } = deck;
    const encodedMeta = JSON.stringify(metadata);
    if (sheetMeta.get(metaKey) !== encodedMeta) sheetMeta.set(metaKey, encodedMeta);

    const previousKeys = this.pitchSlideStorageKeys.get(sheetId) ?? [];
    const oldSlides = previous && previousKeys.length === previous.slides.length ? previous.slides : [];
    const scopedCommand = command && "sheetId" in command && command.sheetId === sheetId ? command : undefined;
    let origins: readonly (number | null)[];
    if (scopedCommand?.type === "sheet/setPitchDeck" && scopedCommand.sourceSlideIndices) {
      origins = scopedCommand.sourceSlideIndices;
    } else if (scopedCommand?.type === "sheet/updatePitchSlide") {
      origins = slides.map((_, index) => index);
    } else {
      // Whole-deck callers may supply parsed clones. Only recover identities
      // that are unambiguous in both arrays; changed duplicate IDs are new
      // instances unless the command supplies explicit source positions.
      const inputs = scopedCommand?.type === "sheet/setPitchDeck" ? scopedCommand.pitchDeck?.slides ?? slides : slides;
      const inferred: Array<number | null> = slides.map(() => null);
      const claimed = new Set<number>();
      const matchUnique = <T>(oldValues: T[], nextValues: T[]) => {
        const oldPositions = new Map<T, number[]>();
        const nextPositions = new Map<T, number[]>();
        oldValues.forEach((value, index) => oldPositions.set(value, [...(oldPositions.get(value) ?? []), index]));
        nextValues.forEach((value, index) => nextPositions.set(value, [...(nextPositions.get(value) ?? []), index]));
        nextPositions.forEach((positions, value) => {
          const candidates = oldPositions.get(value);
          if (positions.length !== 1 || candidates?.length !== 1) return;
          const target = positions[0];
          const source = candidates[0];
          if (inferred[target] !== null || claimed.has(source) || oldSlides[source].slideId !== slides[target].slideId) return;
          inferred[target] = source;
          claimed.add(source);
        });
      };
      if (oldSlides.length > 0) {
        matchUnique(oldSlides, inputs);
        if (inferred.some((index) => index === null)) matchUnique(oldSlides.map(canonicalJson), slides.map(canonicalJson));
        if (inferred.some((index) => index === null)) matchUnique(oldSlides.map((slide) => slide.slideId), slides.map((slide) => slide.slideId));
      }
      origins = inferred;
    }

    const existingKeys = new Set(entityKeys.map((key) => decodeURIComponent(key.slice(itemPrefix.length))));
    const rawIdCounts = new Map<string, number>();
    for (const slide of slides) rawIdCounts.set(slide.slideId, (rawIdCounts.get(slide.slideId) ?? 0) + 1);
    const reserved = new Set([...existingKeys, ...rawIdCounts.keys()]);
    const used = new Set<string>();
    const peer = this.loro.peerIdStr;
    const counter = this.loro.oplogVersion().get(peer) ?? 0;
    const nextOrder = slides.map((slide, index) => {
      const source = origins[index];
      let key = source !== null && source !== undefined && oldSlides[source]?.slideId === slide.slideId
        ? previousKeys[source] : undefined;
      if (!key || used.has(key)) {
        // Keep ordinary unique pages writable by existing clients. Only pages
        // that cannot safely use their raw ID need a separate instance key.
        if (rawIdCounts.get(slide.slideId) === 1 && !existingKeys.has(slide.slideId) && !used.has(slide.slideId)) {
          key = slide.slideId;
        } else {
          do { key = `@pitch:${peer}:${counter}:${this.pitchSlideKeySequence++}`; } while (reserved.has(key));
        }
      }
      reserved.add(key);
      used.add(key);
      return key;
    });
    for (const key of entityKeys) {
      if (!used.has(decodeURIComponent(key.slice(itemPrefix.length)))) entities.delete(key);
    }
    slides.forEach((slide, index) => {
      const key = `${itemPrefix}${encodeURIComponent(nextOrder[index])}`;
      // Reordering writes order only, so another peer's independent page edit
      // cannot be overwritten by this peer's unchanged baseline payload.
      const source = origins[index];
      const old = source !== null && source !== undefined ? oldSlides[source] : undefined;
      if (scopedCommand && source !== null && source !== undefined && old && previousKeys[source] === nextOrder[index] &&
        (old === slide || canonicalJson(old) === canonicalJson(slide))) return;
      const encoded = JSON.stringify(slide);
      const stored = entities.get(key);
      if (stored === encoded) return;
      // Full replacements may reuse and mutate cached objects. Compare against
      // persisted content, while ignoring property order in an unchanged draft.
      if (!scopedCommand && typeof stored === "string" && canonicalJson(JSON.parse(stored)) === canonicalJson(slide)) return;
      entities.set(key, encoded);
    });
    const encodedOrder = JSON.stringify(nextOrder);
    if (sheetMeta.get(orderKey) !== encodedOrder) sheetMeta.set(orderKey, encodedOrder);
    this.pitchSlideStorageKeys.set(sheetId, nextOrder);
  }

  private writeV2Sheets(doc: MindmapDocument, prevDoc?: MindmapDocument, command?: MindmapCommand): void {
    const meta = this.loro.getMap("meta");
    const sheetMeta = this.loro.getMap("sheetMeta");
    const sheetEntities = this.loro.getMap("sheetEntities");

    const nextIds = doc.sheets.map((s) => s.id);
    const nextIdSet = new Set(nextIds);
    const orderChanged =
      !prevDoc ||
      prevDoc.sheets.length !== doc.sheets.length ||
      doc.sheets.some((s, i) => prevDoc.sheets[i]?.id !== s.id);
    if (orderChanged) {
      const encodedOrder = JSON.stringify(nextIds);
      if (meta.get("sheetOrder") !== encodedOrder) meta.set("sheetOrder", encodedOrder);
    }

    const deleteSheetKeys = (encodedSheetPrefix: string) => {
      for (const key of Array.from(sheetMeta.keys())) {
        if (key.startsWith(encodedSheetPrefix)) sheetMeta.delete(key);
      }
      for (const key of Array.from(sheetEntities.keys())) {
        if (key.startsWith(encodedSheetPrefix)) sheetEntities.delete(key);
      }
    };

    if (prevDoc) {
      for (const prev of prevDoc.sheets) {
        if (!nextIdSet.has(prev.id)) {
          deleteSheetKeys(`${encodeURIComponent(prev.id)}:`);
        }
      }
    } else {
      const validPrefixes = new Set(nextIds.map((id) => encodeURIComponent(id)));
      for (const key of Array.from(sheetMeta.keys())) {
        const colon = key.indexOf(":");
        if (colon > 0 && !validPrefixes.has(key.slice(0, colon))) sheetMeta.delete(key);
      }
      for (const key of Array.from(sheetEntities.keys())) {
        const colon = key.indexOf(":");
        if (colon > 0 && !validPrefixes.has(key.slice(0, colon))) sheetEntities.delete(key);
      }
    }

    const setStr = (key: string, val: string) => {
      if (sheetMeta.get(key) !== val) sheetMeta.set(key, val);
    };
    const setOptJson = (key: string, val: unknown) => {
      if (val === undefined) {
        if (sheetMeta.get(key) !== undefined) sheetMeta.delete(key);
      } else {
        const encoded = JSON.stringify(val);
        if (sheetMeta.get(key) !== encoded) sheetMeta.set(key, encoded);
      }
    };
    const syncCollection = <T extends { id: string }>(
      sheetPrefix: string,
      kind: EntityKind,
      nextItems: readonly T[],
      prevItems: readonly T[] | undefined,
    ) => {
      if (prevItems === nextItems) return;
      const itemPrefix = `${sheetPrefix}:${kind}:`;
      const nextById = new Map<string, T>();
      const nextOrder: string[] = [];
      for (const item of nextItems) {
        nextById.set(item.id, item);
        nextOrder.push(item.id);
      }
      if (prevItems) {
        const prevById = new Map(prevItems.map((item) => [item.id, item]));
        for (const prev of prevItems) {
          if (!nextById.has(prev.id)) {
            sheetEntities.delete(`${itemPrefix}${encodeURIComponent(prev.id)}`);
          }
        }
        for (const item of nextItems) {
          if (prevById.get(item.id) === item) continue;
          const key = `${itemPrefix}${encodeURIComponent(item.id)}`;
          const encoded = JSON.stringify(item);
          if (sheetEntities.get(key) !== encoded) sheetEntities.set(key, encoded);
        }
      } else {
        for (const key of Array.from(sheetEntities.keys())) {
          if (!key.startsWith(itemPrefix)) continue;
          const decodedId = decodeURIComponent(key.slice(itemPrefix.length));
          if (!nextById.has(decodedId)) sheetEntities.delete(key);
        }
        for (const item of nextItems) {
          const key = `${itemPrefix}${encodeURIComponent(item.id)}`;
          const encoded = JSON.stringify(item);
          if (sheetEntities.get(key) !== encoded) sheetEntities.set(key, encoded);
        }
      }
      const orderKey = `${sheetPrefix}:${kind}Order`;
      if (nextOrder.length === 0) {
        if (sheetMeta.get(orderKey) !== undefined) sheetMeta.delete(orderKey);
      } else {
        const encodedOrder = JSON.stringify(nextOrder);
        if (sheetMeta.get(orderKey) !== encodedOrder) sheetMeta.set(orderKey, encodedOrder);
      }
    };

    const prevById = prevDoc ? new Map(prevDoc.sheets.map((s) => [s.id, s])) : undefined;
    for (const s of doc.sheets) {
      const prev = prevById?.get(s.id);
      const prefix = encodeURIComponent(s.id);
      if (!prev) setStr(`${prefix}:id`, s.id);
      if (!prev || prev.title !== s.title) setStr(`${prefix}:title`, s.title);
      if (!prev || prev.structure !== s.structure) setStr(`${prefix}:structure`, s.structure);
      if (!prev || prev.direction !== s.direction) setStr(`${prefix}:direction`, s.direction);
      if (!prev || prev.spacing !== s.spacing) setStr(`${prefix}:spacing`, s.spacing);
      if (!prev || prev.rootTopic.id !== s.rootTopic.id) setStr(`${prefix}:rootTopicId`, s.rootTopic.id);
      if (!prev || prev.branchOrder !== s.branchOrder) setOptJson(`${prefix}:branchOrder`, s.branchOrder);
      if (!prev || prev.theme !== s.theme) setOptJson(`${prefix}:theme`, s.theme);
      if (!prev || prev.intent !== s.intent) setOptJson(`${prefix}:intent`, s.intent);
      if (!prev || prev.sourceTask !== s.sourceTask) setOptJson(`${prefix}:sourceTask`, s.sourceTask);
      if (!prev || prev.pitchPlan !== s.pitchPlan) setOptJson(`${prefix}:pitchPlan`, s.pitchPlan);
      if (!prev || prev.pitchDeck !== s.pitchDeck) {
        this.writePitchDeck(s.id, s.pitchDeck, prev?.pitchDeck ?? this.cachedDoc.sheets.find((sheet) => sheet.id === s.id)?.pitchDeck, command);
      }
      syncCollection(prefix, "float", s.floatingTopics, prev?.floatingTopics);
      syncCollection(prefix, "boundary", s.boundaries, prev?.boundaries);
      syncCollection(prefix, "summary", s.summaries, prev?.summaries);
      syncCollection(prefix, "rel", s.relationships, prev?.relationships);
    }
  }

  private recordTreeTopicIndex(
    treeId: TreeID,
    topic: MindmapTopic,
    parentTreeId: TreeID | undefined,
  ): void {
    const prevTopicId = this.treeIdToTopicId.get(treeId);
    if (prevTopicId && prevTopicId !== topic.id && this.topicIdToTreeId.get(prevTopicId) === treeId) {
      this.topicIdToTreeId.delete(prevTopicId);
    }
    this.topicIdToTreeId.set(topic.id, treeId);
    this.treeIdToTopicId.set(treeId, topic.id);
    this.topicByTreeId.set(treeId, topic);
    this.parentTreeIdByTreeId.set(treeId, parentTreeId);
  }

  private removeTreeIdFromIndex(treeId: TreeID): void {
    const topicId = this.treeIdToTopicId.get(treeId);
    if (topicId && this.topicIdToTreeId.get(topicId) === treeId) {
      this.topicIdToTreeId.delete(topicId);
    }
    this.treeIdToTopicId.delete(treeId);
    this.topicByTreeId.delete(treeId);
    this.parentTreeIdByTreeId.delete(treeId);
  }

  private removeTreeSubtreeFromIndex(node: LoroTreeNode): void {
    const topicId = node.data.get("topicId");
    if (typeof topicId === "string" && this.topicIdToTreeId.get(topicId) === node.id) {
      this.topicIdToTreeId.delete(topicId);
    }
    this.removeTreeIdFromIndex(node.id);
    for (const child of node.children() ?? []) this.removeTreeSubtreeFromIndex(child);
  }

  private deleteTreeSubtree(topicId: string): void {
    const tid = this.topicIdToTreeId.get(topicId);
    if (!tid) return;
    const node = this.tree.getNodeByID(tid);
    if (node) this.removeTreeSubtreeFromIndex(node);
    else this.removeTreeIdFromIndex(tid);
    this.tree.delete(tid);
  }

  private syncNodeFields(
    node: LoroTreeNode,
    sheetId: string,
    topic: MindmapTopic,
    prevTopic?: MindmapTopic,
  ): void {
    if (node.data.get("topicId") !== topic.id) node.data.set("topicId", topic.id);
    if (node.data.get("sheetId") !== sheetId) node.data.set("sheetId", sheetId);
    if (this.isLegacySheets() || typeof node.data.get("payload") === "string") {
      const { children: _children, ...rest } = topic;
      const nextPayload = JSON.stringify(rest);
      if (node.data.get("payload") !== nextPayload) {
        node.data.set("payload", nextPayload);
      }
      return;
    }

    const nextObj = topic as unknown as Record<string, unknown>;
    if (prevTopic) {
      const prevObj = prevTopic as unknown as Record<string, unknown>;
      const keys = new Set([...Object.keys(prevObj), ...Object.keys(nextObj)]);
      for (const key of keys) {
        if (key === "children") continue;
        if (prevObj[key] === nextObj[key]) continue;
        const fk = FIELD_PREFIX + key;
        const val = nextObj[key];
        if (val === undefined) {
          if (node.data.get(fk) !== undefined) node.data.delete(fk);
        } else {
          const encoded = JSON.stringify(val);
          if (node.data.get(fk) !== encoded) node.data.set(fk, encoded);
        }
      }
      return;
    }

    const seen = new Set<string>();
    for (const [key, val] of Object.entries(nextObj)) {
      if (key === "children" || val === undefined) continue;
      const fk = FIELD_PREFIX + key;
      seen.add(fk);
      const encoded = JSON.stringify(val);
      if (node.data.get(fk) !== encoded) node.data.set(fk, encoded);
    }
    for (const key of Array.from(node.data.keys())) {
      if (key.startsWith(FIELD_PREFIX) && !seen.has(key)) {
        node.data.delete(key);
      }
    }
  }

  private initFreshNodeFields(node: LoroTreeNode, sheetId: string, topic: MindmapTopic, legacy: boolean): void {
    node.data.set("topicId", topic.id);
    node.data.set("sheetId", sheetId);
    if (legacy) {
      const { children: _children, ...rest } = topic;
      node.data.set("payload", JSON.stringify(rest));
      return;
    }
    const obj = topic as unknown as Record<string, unknown>;
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === "children") continue;
      const val = obj[key];
      if (val === undefined) continue;
      node.data.set(FIELD_PREFIX + key, JSON.stringify(val));
    }
  }

  private trySyncSingleTreeTopicPatches(
    cmd: MindmapCommand,
    patches: ReadonlyArray<{ op: string; path: (string | number)[]; value?: unknown }>,
    nextDoc?: MindmapDocument,
  ): boolean {
    let topicId: string | undefined;
    if ("topicId" in cmd && typeof cmd.topicId === "string") {
      topicId = cmd.topicId;
    } else if (cmd.type === "topic/setStyle" && cmd.topicIds.length === 1) {
      topicId = cmd.topicIds[0];
    }
    if (!topicId) return false;

    const first = patches[0];
    const baseLen = first.path.length - 1;
    if (baseLen < 3 || first.path[0] !== "sheets" || first.path[2] !== "rootTopic") return false;
    // Verify all patches target own fields on this single attached tree topic.
    for (let i = 0; i < patches.length; i++) {
      const p = patches[i].path;
      if (p.length !== baseLen + 1) return false;
      const field = p[baseLen];
      if (typeof field !== "string" || field === "children") return false;
      for (let j = 0; j < baseLen; j++) {
        if (p[j] !== first.path[j]) return false;
      }
    }

    const treeId = this.topicIdToTreeId.get(topicId);
    const node = treeId && this.tree.getNodeByID(treeId);
    if (!node) return false;

    const syncCachedReferences = () => {
      if (!nextDoc) return;
      // Update topicByTreeId along the path from sheet.rootTopic down to the mutated topic in O(depth).
      const sheetIdx = first.path[1];
      if (typeof sheetIdx !== "number") return;
      const sheet = nextDoc.sheets[sheetIdx];
      if (!sheet) return;
      let curTopic: MindmapTopic | undefined = sheet.rootTopic;
      let curTreeId = this.topicIdToTreeId.get(curTopic.id);
      if (curTreeId) this.topicByTreeId.set(curTreeId, curTopic);
      for (let pIdx = 3; pIdx < baseLen; pIdx += 2) {
        const childIdx = first.path[pIdx + 1];
        if (first.path[pIdx] !== "children" || typeof childIdx !== "number") break;
        curTopic = curTopic.children[childIdx];
        if (!curTopic) break;
        curTreeId = this.topicIdToTreeId.get(curTopic.id);
        if (curTreeId) this.topicByTreeId.set(curTreeId, curTopic);
      }
    };

    if (!this.isLegacySheets() && node.data.get(`${FIELD_PREFIX}id`) !== undefined) {
      for (let i = 0; i < patches.length; i++) {
        const patch = patches[i];
        const fk = FIELD_PREFIX + String(patch.path[baseLen]);
        if (patch.op === "remove" || patch.value === undefined) {
          if (node.data.get(fk) !== undefined) node.data.delete(fk);
        } else {
          const encoded = JSON.stringify(patch.value);
          if (node.data.get(fk) !== encoded) node.data.set(fk, encoded);
        }
      }
      syncCachedReferences();
      return true;
    }

    const payload = node.data.get("payload");
    if (typeof payload !== "string") return false;
    const topic: Record<string, unknown> = JSON.parse(payload);
    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i];
      const field = String(patch.path[baseLen]);
      if (patch.op === "remove" || patch.value === undefined) delete topic[field];
      else topic[field] = patch.value;
    }
    const updated = JSON.stringify(topic);
    if (updated !== payload) node.data.set("payload", updated);
    syncCachedReferences();
    return true;
  }

  private writeDocumentToLoro(doc: MindmapDocument): void {
    // Clear existing tree roots
    for (const root of this.tree.roots()) {
      this.tree.delete(root.id);
    }
    this.topicIdToTreeId.clear();
    this.treeIdToTopicId.clear();
    this.topicByTreeId.clear();
    this.parentTreeIdByTreeId.clear();
    const legacy = this.isLegacySheets();

    const insertSubtree = (sheetId: string, topic: MindmapTopic, parentTreeId?: TreeID) => {
      const node = this.tree.createNode(parentTreeId);
      this.initFreshNodeFields(node, sheetId, topic, legacy);
      this.recordTreeTopicIndex(node.id, topic, parentTreeId);
      const kids = topic.children;
      for (let i = 0; i < kids.length; i++) {
        insertSubtree(sheetId, kids[i], node.id);
      }
    };

    for (const sheet of doc.sheets) {
      insertSubtree(sheet.id, sheet.rootTopic);
    }
    this.writeMetaToLoro(doc);
  }

  private applyBatchToLoro(
    cmd: Extract<MindmapCommand, { type: "batch" }>,
    prevDoc: MindmapDocument,
  ): { nextDoc: MindmapDocument; dirtyTopicIds: Set<string>; changed: boolean; rejected?: CommandRejection } {
    interface AppliedStep {
      sub: MindmapCommand;
      prev: MindmapDocument;
      next: MindmapDocument;
      patches: ReadonlyArray<{ op: string; path: (string | number)[]; value?: unknown }>;
    }
    const steps: AppliedStep[] = [];
    const dirtyTopicIds = new Set<string>();
    const MAX_BATCH_DEPTH = 8;

    let curDoc = prevDoc;
    const collectSteps = (
      batchCmd: Extract<MindmapCommand, { type: "batch" }>,
      depth: number,
    ): CommandRejection | undefined => {
      if (batchCmd.commands.length === 0 || depth > MAX_BATCH_DEPTH) return undefined;
      for (let i = 0; i < batchCmd.commands.length; i++) {
        const sub = batchCmd.commands[i];
        if (sub.type === "batch") {
          const rej = collectSteps(sub, depth + 1);
          if (rej) return rej;
          continue;
        }
        const res = applyMindmapCommand(curDoc, sub);
        if (res.rejected) return res.rejected;
        if (res.patches.length > 0) {
          steps.push({ sub, prev: curDoc, next: res.nextDoc, patches: res.patches });
          curDoc = res.nextDoc;
          for (const id of res.dirtyTopicIds) dirtyTopicIds.add(id);
        }
      }
      return undefined;
    };

    // Execute every sub-command exactly once first so a rejected sub-command aborts cleanly
    // before mutating any Loro CRDT container.
    const rejected = collectSteps(cmd, 0);
    if (rejected) {
      return { nextDoc: prevDoc, dirtyTopicIds: new Set(), changed: false, rejected };
    }
    if (steps.length === 0) {
      return { nextDoc: prevDoc, dirtyTopicIds, changed: false };
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const fast = this.trySyncSingleTreeTopicPatches(step.sub, step.patches, step.next);
      if (!fast) this.syncCommandToLoro(step.sub, step.prev, step.next);
    }

    return { nextDoc: curDoc, dirtyTopicIds, changed: true };
  }

  /**
   * Maps MindmapCommand mutations onto LoroTree operations (createNode, move, delete)
   * so concurrent edits & reparents merge conflict-free via Loro's Movable Tree CRDT.
   */
  private syncCommandToLoro(cmd: MindmapCommand, prevDoc: MindmapDocument, nextDoc: MindmapDocument): void {
    if (cmd.type === "batch") {
      this.applyBatchToLoro(cmd, prevDoc);
      return;
    }

    this.writeMetaToLoro(nextDoc, prevDoc, cmd);

    if (cmd.type === "doc/replaceSheetRoot") {
      this.reconcileTree(nextDoc);
      this.rebuildIndexFromTree(nextDoc);
      return;
    }

    if (cmd.type === "sheet/remove") {
      const removedSheet = prevDoc.sheets.find((s) => s.id === cmd.sheetId);
      if (removedSheet) this.deleteTreeSubtree(removedSheet.rootTopic.id);
      return;
    }

    if (cmd.type === "topic/detachToFloating" ||
        (cmd.type === "topic/reparent" && !this.topicIdToTreeId.has(cmd.newParentId))) {
      // Floating and summary subtrees are already stored in sheet metadata, not in the attached tree.
      this.deleteTreeSubtree(cmd.topicId);
      this.refreshChangedTopicsInIndex(prevDoc, nextDoc);
      return;
    }

    if (cmd.type === "topic/reparent") {
      const srcTreeId = this.topicIdToTreeId.get(cmd.topicId);
      const dstTreeId = this.topicIdToTreeId.get(cmd.newParentId);
      if (srcTreeId && dstTreeId) {
        const nextSheet = nextDoc.sheets.find((s) => s.id === cmd.sheetId);
        const dstLoc = nextSheet ? findTopicLocation(nextSheet, cmd.newParentId) : null;
        const resolvedIndex = dstLoc ? dstLoc.topic.children.findIndex((c) => c.id === cmd.topicId) : -1;
        this.tree.move(srcTreeId, dstTreeId, resolvedIndex >= 0 ? resolvedIndex : undefined);
        this.parentTreeIdByTreeId.set(srcTreeId, dstTreeId);
        // Also sync payload changes below: the moved branch snaps to layout and the new parent opens.
      }
    }

    if (cmd.type === "topic/delete") {
      for (const id of cmd.topicIds) {
        this.deleteTreeSubtree(id);
      }
      this.refreshChangedTopicsInIndex(prevDoc, nextDoc);
      return;
    }

    if (cmd.type === "topic/indent" || cmd.type === "topic/outdent") {
      const nextSheet = nextDoc.sheets.find((s) => s.id === cmd.sheetId);
      const nextLoc = nextSheet ? findTopicLocation(nextSheet, cmd.topicId) : null;
      const srcTreeId = this.topicIdToTreeId.get(cmd.topicId);
      const dstTreeId = nextLoc?.parent ? this.topicIdToTreeId.get(nextLoc.parent.id) : undefined;
      if (srcTreeId && dstTreeId && nextLoc) {
        this.tree.move(srcTreeId, dstTreeId, nextLoc.index);
        this.parentTreeIdByTreeId.set(srcTreeId, dstTreeId);
      }
    }

    // Reconcile only changed sheet subtrees incrementally against LoroTree using Immer structural sharing.
    const reorderSiblings =
      cmd.type === "sheet/arrangeRootBranches" ||
      cmd.type === "topic/reorder" ||
      cmd.type === "topic/reparent";
    const prevSheetsById = new Map(prevDoc.sheets.map((s) => [s.id, s]));
    for (const sheet of nextDoc.sheets) {
      const prevSheet = prevSheetsById.get(sheet.id);
      if (prevSheet && prevSheet.rootTopic === sheet.rootTopic) continue;
      const legacy = this.isLegacySheets();
      const syncTopic = (
        topic: MindmapTopic,
        prevTopic: MindmapTopic | undefined,
        parentTreeId?: TreeID,
        index?: number,
      ) => {
        if (prevTopic === topic && !reorderSiblings) return;
        let tid = this.topicIdToTreeId.get(topic.id);
        if (!tid) {
          const created = this.tree.createNode(parentTreeId, index);
          this.initFreshNodeFields(created, sheet.id, topic, legacy);
          this.recordTreeTopicIndex(created.id, topic, parentTreeId);
          tid = created.id;
          topic.children.forEach((c, idx) => syncTopic(c, undefined, tid, idx));
          return;
        }
        const existing = this.tree.getNodeByID(tid);
        if (existing) {
          const curParentId = existing.parent()?.id;
          if (parentTreeId && (curParentId !== parentTreeId || (reorderSiblings && existing.index() !== index))) {
            this.tree.move(tid, parentTreeId, index);
          }
          this.recordTreeTopicIndex(tid, topic, parentTreeId);
          if (prevTopic === topic) return;
          if (!prevTopic || !sameOwnFields(prevTopic, topic)) {
            this.syncNodeFields(existing, sheet.id, topic, prevTopic);
          }
        }
        if (prevTopic === topic) return;
        if (prevTopic && prevTopic.children === topic.children) return;
        const prevById = prevTopic
          ? new Map(prevTopic.children.map((c) => [c.id, c]))
          : undefined;
        topic.children.forEach((c, idx) => syncTopic(c, prevById?.get(c.id), tid, idx));
      };
      syncTopic(sheet.rootTopic, prevSheet?.rootTopic);
    }
  }

  private refreshChangedTopicsInIndex(prevDoc: MindmapDocument, nextDoc: MindmapDocument): void {
    const prevSheetsById = new Map(prevDoc.sheets.map((s) => [s.id, s]));
    const walk = (topic: MindmapTopic, prevTopic: MindmapTopic | undefined, parentTreeId: TreeID | undefined) => {
      if (topic === prevTopic) return;
      const tid = this.topicIdToTreeId.get(topic.id);
      if (tid) {
        this.topicByTreeId.set(tid, topic);
        this.parentTreeIdByTreeId.set(tid, parentTreeId);
      }
      if (prevTopic && topic.children === prevTopic.children) return;
      const prevById = prevTopic ? new Map(prevTopic.children.map((c) => [c.id, c])) : undefined;
      for (let i = 0; i < topic.children.length; i++) {
        walk(topic.children[i], prevById?.get(topic.children[i].id), tid);
      }
    };
    for (const sheet of nextDoc.sheets) {
      walk(sheet.rootTopic, prevSheetsById.get(sheet.id)?.rootTopic, undefined);
    }
  }

  private rebuildIndexFromTree(doc?: MindmapDocument): void {
    this.topicIdToTreeId.clear();
    this.treeIdToTopicId.clear();
    this.topicByTreeId.clear();
    this.parentTreeIdByTreeId.clear();
    const topicsById = new Map<string, MindmapTopic>();
    if (doc) {
      const indexTopic = (topic: MindmapTopic) => {
        topicsById.set(topic.id, topic);
        for (let i = 0; i < topic.children.length; i++) indexTopic(topic.children[i]);
      };
      for (const sheet of doc.sheets) indexTopic(sheet.rootTopic);
    }
    const walkNode = (node: LoroTreeNode, parentTreeId: TreeID | undefined) => {
      const topicId = node.data.get("topicId");
      if (typeof topicId === "string") {
        this.topicIdToTreeId.set(topicId, node.id);
        this.treeIdToTopicId.set(node.id, topicId);
        this.parentTreeIdByTreeId.set(node.id, parentTreeId);
        const topic = topicsById.get(topicId);
        if (topic) this.topicByTreeId.set(node.id, topic);
      }
      for (const child of node.children() ?? []) walkNode(child, node.id);
    };
    for (const root of this.tree.roots()) walkNode(root, undefined);
  }

  private captureLoroEvents<T>(fn: () => T): { result: T; events: LoroEventBatch[] } {
    const events: LoroEventBatch[] = [];
    const unsubscribe = this.loro.subscribe((batch) => {
      events.push(batch);
    });
    try {
      const result = fn();
      return { result, events };
    } finally {
      unsubscribe();
    }
  }

  private readOwnNodeFields(node: LoroTreeNode): Omit<MindmapTopic, "children"> {
    const dataObj = node.data.toJSON() as Record<string, unknown>;
    if (dataObj[`${FIELD_PREFIX}id`] !== undefined) {
      const base: Record<string, unknown> = {};
      const keys = Object.keys(dataObj);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k.startsWith(FIELD_PREFIX)) {
          const v = dataObj[k];
          if (typeof v === "string") {
            base[k.slice(FIELD_PREFIX.length)] = JSON.parse(v);
          }
        }
      }
      if (!base.id) base.id = String(dataObj.topicId ?? node.id);
      if (!base.title) base.title = { type: "doc", content: [{ type: "paragraph" }] };
      return base as Omit<MindmapTopic, "children">;
    }
    const rawPayload = dataObj.payload;
    if (rawPayload) return JSON.parse(String(rawPayload)) as Omit<MindmapTopic, "children">;
    return { id: String(dataObj.topicId ?? node.id), title: { type: "doc", content: [{ type: "paragraph" }] } };
  }

  private applyNodeDataDiffToTopic(
    prevTopic: MindmapTopic,
    node: LoroTreeNode,
    updated: Record<string, unknown>,
  ): MindmapTopic {
    if ("payload" in updated) {
      return { ...this.readOwnNodeFields(node), children: prevTopic.children };
    }
    const nextTopic: Record<string, unknown> = { ...prevTopic };
    let changed = false;
    const keys = Object.keys(updated);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!key.startsWith(FIELD_PREFIX)) continue;
      const field = key.slice(FIELD_PREFIX.length);
      if (field === "children") continue;
      const rawVal = updated[key];
      if (rawVal === undefined) {
        if (Object.hasOwn(nextTopic, field)) {
          delete nextTopic[field];
          changed = true;
        }
      } else if (typeof rawVal === "string") {
        nextTopic[field] = JSON.parse(rawVal);
        changed = true;
      }
    }
    if (!changed) return prevTopic;
    return nextTopic as unknown as MindmapTopic;
  }

  private reconcileDocumentFromCapturedEvents(
    batches: LoroEventBatch[],
  ): { doc: MindmapDocument; dirtyTopicIds: Set<string> } {
    if (
      batches.length === 0 ||
      this.cachedDoc.sheets.length === 0 ||
      this.topicByTreeId.size === 0 ||
      this.isLegacySheets()
    ) {
      return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
    }

    const touchedMetaContainers = new Set<string>();
    const nodeDataUpdates = new Map<TreeID, Record<string, unknown>>();
    const treeOps: TreeDiffItem[] = [];
    let needsFullRebuild = false;

    for (let b = 0; b < batches.length; b++) {
      const evs = batches[b].events;
      for (let e = 0; e < evs.length; e++) {
        const ev = evs[e];
        const rootName = ev.path[0];
        if (rootName === "topics") {
          if (ev.diff.type === "tree") {
            const list = ev.diff.diff;
            for (let j = 0; j < list.length; j++) treeOps.push(list[j]);
          } else if (ev.diff.type === "map" && ev.path.length === 2 && typeof ev.path[1] === "string") {
            const tid = ev.path[1] as TreeID;
            let merged = nodeDataUpdates.get(tid);
            if (!merged) {
              merged = {};
              nodeDataUpdates.set(tid, merged);
            }
            Object.assign(merged, ev.diff.updated);
          } else {
            needsFullRebuild = true;
          }
        } else if (typeof rootName === "string") {
          touchedMetaContainers.add(rootName);
        } else {
          needsFullRebuild = true;
        }
      }
    }

    if (needsFullRebuild || (touchedMetaContainers.size === 0 && nodeDataUpdates.size === 0 && treeOps.length === 0)) {
      return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
    }

    // If sheet structure metadata changed (sheet add/remove/rename/floating/summary/boundary/rel/pitch),
    // fall back only for sheet metadata while still reusing unchanged topic subtrees!
    const sheetMetaChanged =
      touchedMetaContainers.has("sheetMeta") ||
      touchedMetaContainers.has("sheetEntities") ||
      touchedMetaContainers.has("meta");

    const dirtyTopicIds = new Set<string>();
    const affectedParents = new Set<TreeID>();
    const createdTreeIds = new Set<TreeID>();
    const movedTreeIds = new Set<TreeID>();
    const deletedTreeIds = new Set<TreeID>();
    let rootLevelTreeChanged = false;

    for (let i = 0; i < treeOps.length; i++) {
      const op = treeOps[i];
      if (op.action === "create") {
        createdTreeIds.add(op.target);
        if (op.parent) affectedParents.add(op.parent);
        else rootLevelTreeChanged = true;
      } else if (op.action === "move") {
        movedTreeIds.add(op.target);
        if (op.parent) affectedParents.add(op.parent);
        else rootLevelTreeChanged = true;
        if (op.oldParent) affectedParents.add(op.oldParent);
        else rootLevelTreeChanged = true;
      } else if (op.action === "delete") {
        deletedTreeIds.add(op.target);
        if (op.oldParent) affectedParents.add(op.oldParent);
        else rootLevelTreeChanged = true;
      }
    }

    if (rootLevelTreeChanged) {
      return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
    }

    // Guard: if too many nodes changed (e.g. wholesale sheet replacement), full read is cleaner & faster.
    if (createdTreeIds.size + movedTreeIds.size + deletedTreeIds.size + nodeDataUpdates.size > 512) {
      return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
    }

    // Remove deleted subtrees from our auxiliary maps first.
    const pruneCachedSubtree = (tid: TreeID) => {
      const cached = this.topicByTreeId.get(tid);
      const topicId = this.treeIdToTopicId.get(tid);
      if (topicId) dirtyTopicIds.add(topicId);
      if (cached) {
        for (let i = 0; i < cached.children.length; i++) {
          const childTid = this.topicIdToTreeId.get(cached.children[i].id);
          if (childTid) pruneCachedSubtree(childTid);
        }
      }
      this.removeTreeIdFromIndex(tid);
    };
    for (const delTid of deletedTreeIds) {
      if (!this.tree.isNodeDeleted(delTid)) continue;
      pruneCachedSubtree(delTid);
    }

    // Track every node whose own fields or children list changed, and bubble up to its sheet root.
    const dirtyTreeIds = new Set<TreeID>();
    const markPathToRoot = (startTid: TreeID): boolean => {
      let cur: TreeID | undefined = startTid;
      const visited = new Set<TreeID>();
      while (cur) {
        if (visited.has(cur)) return false;
        visited.add(cur);
        if (dirtyTreeIds.has(cur)) return true;
        dirtyTreeIds.add(cur);
        const node = this.tree.getNodeByID(cur);
        if (!node || this.tree.isNodeDeleted(cur)) {
          // Deleted node's parent may still be known via cached parentTreeIdByTreeId.
          cur = this.parentTreeIdByTreeId.get(cur);
          continue;
        }
        const parentNode = node.parent();
        cur = parentNode?.id;
      }
      return true;
    };

    // Track nodes whose own data fields were updated directly.
    const nextTopicByTreeId = new Map<TreeID, MindmapTopic>();
    // Update or read newly created/data-modified leaf nodes and mark ancestor paths dirty.
    for (const [tid, updated] of nodeDataUpdates) {
      if (this.tree.isNodeDeleted(tid)) continue;
      const node = this.tree.getNodeByID(tid);
      if (!node) continue;
      if (createdTreeIds.has(tid) || !this.topicByTreeId.has(tid)) {
        if (!markPathToRoot(tid)) {
          return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
        }
        const topicId = node.data.get("topicId");
        if (typeof topicId === "string") dirtyTopicIds.add(topicId);
        continue;
      }
      const prevTopic = this.topicByTreeId.get(tid)!;
      // Check if topicId itself changed (rare, fallback to full read).
      if ("topicId" in updated && updated.topicId !== prevTopic.id) {
        return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
      }
      const nextTopic = this.applyNodeDataDiffToTopic(prevTopic, node, updated);
      if (nextTopic !== prevTopic) {
        nextTopicByTreeId.set(tid, nextTopic);
        dirtyTopicIds.add(nextTopic.id);
        if (!markPathToRoot(tid)) {
          return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
        }
      }
    }

    for (const tid of createdTreeIds) {
      if (this.tree.isNodeDeleted(tid)) continue;
      if (!markPathToRoot(tid)) {
        return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
      }
    }
    for (const tid of movedTreeIds) {
      if (this.tree.isNodeDeleted(tid)) continue;
      const topicId = this.treeIdToTopicId.get(tid);
      if (topicId) dirtyTopicIds.add(topicId);
      if (!markPathToRoot(tid)) {
        return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
      }
    }
    for (const parentTid of affectedParents) {
      if (this.tree.isNodeDeleted(parentTid)) continue;
      const topicId = this.treeIdToTopicId.get(parentTid);
      if (topicId) dirtyTopicIds.add(topicId);
      if (!markPathToRoot(parentTid)) {
        return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
      }
    }

    // Reconstruct ONLY dirty ancestor chains, preserving exact object identity for every clean subtree!
    const rebuildDirtyNode = (tid: TreeID, parentTreeId: TreeID | undefined): MindmapTopic | null => {
      const node = this.tree.getNodeByID(tid);
      if (!node || this.tree.isNodeDeleted(tid)) return null;

      // Freshly created or previously unindexed node: read its subtree once.
      if (createdTreeIds.has(tid) || !this.topicByTreeId.has(tid)) {
        const fresh = this.readNodeTopic(node, true, parentTreeId);
        dirtyTopicIds.add(fresh.id);
        return fresh;
      }

      const base = nextTopicByTreeId.get(tid) ?? this.topicByTreeId.get(tid)!;
      if (!dirtyTreeIds.has(tid)) {
        // Unchanged subtree: retain exact object reference!
        this.parentTreeIdByTreeId.set(tid, parentTreeId);
        return base;
      }

      const childrenStructureChanged = affectedParents.has(tid);
      let nextChildren: MindmapTopic[];
      if (childrenStructureChanged) {
        const rawChildren = node.children() ?? [];
        nextChildren = new Array<MindmapTopic>(rawChildren.length);
        for (let i = 0; i < rawChildren.length; i++) {
          const childNode = rawChildren[i];
          const childTid = childNode.id;
          const rebuiltChild =
            dirtyTreeIds.has(childTid) ||
            createdTreeIds.has(childTid) ||
            nextTopicByTreeId.has(childTid) ||
            !this.topicByTreeId.has(childTid)
              ? rebuildDirtyNode(childTid, tid)
              : this.topicByTreeId.get(childTid)!;
          if (!rebuiltChild) return null;
          this.parentTreeIdByTreeId.set(childTid, tid);
          nextChildren[i] = rebuiltChild;
        }
      } else {
        // Children list order & membership did NOT change — only walk children that are on a dirty path.
        let anyChildChanged = false;
        const prevChildren = base.children;
        nextChildren = prevChildren;
        for (let i = 0; i < prevChildren.length; i++) {
          const prevChild = prevChildren[i];
          const childTid = this.topicIdToTreeId.get(prevChild.id);
          if (!childTid || !dirtyTreeIds.has(childTid)) continue;
          const rebuiltChild = rebuildDirtyNode(childTid, tid);
          if (!rebuiltChild) return null;
          if (rebuiltChild !== prevChild) {
            if (!anyChildChanged) {
              nextChildren = prevChildren.slice();
              anyChildChanged = true;
            }
            nextChildren[i] = rebuiltChild;
          }
        }
      }

      const updatedTopic: MindmapTopic =
        nextChildren === base.children ? base : { ...base, children: nextChildren };
      this.recordTreeTopicIndex(tid, updatedTopic, parentTreeId);
      return updatedTopic;
    };

    const prevDoc = this.cachedDoc;
    let nextSheets = prevDoc.sheets;
    if (sheetMetaChanged) {
      // Rebuild sheet metadata while reusing every unchanged rootTopic (and clean subtrees inside dirty roots).
      const rootsByTopicId = new Map<string, LoroTreeNode>();
      for (const root of this.tree.roots()) {
        const tid = root.data.get("topicId");
        if (typeof tid === "string") rootsByTopicId.set(tid, root);
      }
      const prevSheetsById = new Map(prevDoc.sheets.map((s) => [s.id, s]));
      const rebuiltRoots = new Map<string, MindmapTopic>();
      for (const sheet of prevDoc.sheets) {
        const rootTid = this.topicIdToTreeId.get(sheet.rootTopic.id);
        if (rootTid && !this.tree.isNodeDeleted(rootTid)) {
          const rebuilt = dirtyTreeIds.has(rootTid)
            ? rebuildDirtyNode(rootTid, undefined)
            : sheet.rootTopic;
          if (!rebuilt) {
            return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
          }
          rebuiltRoots.set(sheet.rootTopic.id, rebuilt);
        }
      }
      nextSheets = this.readV2Sheets(rootsByTopicId, true, rebuiltRoots, prevSheetsById);
      if (nextSheets.length === 0) nextSheets = prevDoc.sheets;
    } else if (dirtyTreeIds.size > 0) {
      let anySheetChanged = false;
      for (let i = 0; i < prevDoc.sheets.length; i++) {
        const prevSheet = prevDoc.sheets[i];
        const rootTid = this.topicIdToTreeId.get(prevSheet.rootTopic.id);
        if (!rootTid || !dirtyTreeIds.has(rootTid)) continue;
        const nextRoot = rebuildDirtyNode(rootTid, undefined);
        if (!nextRoot) {
          return { doc: this.readDocumentFromLoro(true), dirtyTopicIds: new Set() };
        }
        if (nextRoot !== prevSheet.rootTopic) {
          if (!anySheetChanged) {
            nextSheets = prevDoc.sheets.slice();
            anySheetChanged = true;
          }
          nextSheets[i] = { ...prevSheet, rootTopic: nextRoot };
        }
      }
    }

    const meta = this.loro.getMap("meta");
    const activeSheetId = touchedMetaContainers.has("meta")
      ? String(meta.get("activeSheetId") ?? prevDoc.activeSheetId)
      : prevDoc.activeSheetId;
    const validActiveSheetId =
      nextSheets.length === 0
        ? activeSheetId
        : nextSheets.some((s) => s.id === activeSheetId)
          ? activeSheetId
          : nextSheets[0].id;

    let theme = prevDoc.theme;
    if (touchedMetaContainers.has("theme") || (touchedMetaContainers.has("meta") && typeof meta.get("theme") === "string")) {
      const legacyTheme = meta.get("theme");
      if (typeof legacyTheme === "string") {
        theme = JSON.parse(legacyTheme);
      } else {
        const themeObj: Record<string, unknown> = { ...DEFAULT_THEME_CONFIG };
        for (const [k, v] of this.loro.getMap("theme").entries()) {
          if (typeof v === "string") themeObj[k] = JSON.parse(v);
        }
        theme = themeObj as unknown as MindmapThemeConfig;
      }
    }

    let assets = prevDoc.assets;
    if (touchedMetaContainers.has("assetsById") || (touchedMetaContainers.has("meta") && typeof meta.get("assets") === "string")) {
      const legacyAssets = meta.get("assets");
      if (typeof legacyAssets === "string") {
        assets = JSON.parse(legacyAssets);
      } else {
        assets = {};
        const activeIds = new Set<string>();
        for (const [id, raw] of this.loro.getMap("assetsById").entries()) {
          const encoded = String(raw);
          activeIds.add(id);
          const cached = this.parsedAssetCache.get(id);
          if (cached && cached.encoded === encoded) {
            assets[id] = cached.asset;
          } else {
            const asset = JSON.parse(encoded) as InlineAsset;
            this.parsedAssetCache.set(id, { encoded, asset });
            assets[id] = asset;
          }
        }
        for (const id of this.parsedAssetCache.keys()) {
          if (!activeIds.has(id)) this.parsedAssetCache.delete(id);
        }
      }
    }

    let deletedIds = prevDoc.deletedIds;
    if (
      touchedMetaContainers.has("deletedIdsById") ||
      (touchedMetaContainers.has("meta") && typeof meta.get("deletedIds") === "string")
    ) {
      const deletedOrder = new Map<string, number>();
      const rawLegacyDeleted = meta.get("deletedIds");
      if (typeof rawLegacyDeleted === "string") {
        const parsed = JSON.parse(rawLegacyDeleted) as string[];
        for (let i = 0; i < parsed.length; i++) {
          if (!deletedOrder.has(parsed[i])) deletedOrder.set(parsed[i], i);
        }
      }
      for (const [id, rawOrder] of this.loro.getMap("deletedIdsById").entries()) {
        if (!deletedOrder.has(id)) {
          deletedOrder.set(id, typeof rawOrder === "number" ? rawOrder : Number.MAX_SAFE_INTEGER);
        }
      }
      deletedIds = Array.from(deletedOrder.entries())
        .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0].localeCompare(b[0])))
        .map(([id]) => id);
    }

    const nextDoc: MindmapDocument = {
      format: "mindmap-document",
      version: 1,
      activeSheetId: validActiveSheetId,
      theme,
      sheets: nextSheets,
      assets,
      deletedIds,
    };

    return { doc: nextDoc, dirtyTopicIds };
  }

  private readNodeTopic(
    node: LoroTreeNode,
    rebuildIndex = false,
    parentTreeId?: TreeID,
  ): MindmapTopic {
    const rawChildren = node.children();
    const children: MindmapTopic[] = rawChildren
      ? rawChildren.map((child) => this.readNodeTopic(child, rebuildIndex, node.id))
      : [];
    const dataObj = node.data.toJSON() as Record<string, unknown>;
    let topic: MindmapTopic;
    if (dataObj[`${FIELD_PREFIX}id`] !== undefined) {
      const base: Record<string, unknown> = {};
      const keys = Object.keys(dataObj);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k.startsWith(FIELD_PREFIX)) {
          const v = dataObj[k];
          if (typeof v === "string") {
            base[k.slice(FIELD_PREFIX.length)] = JSON.parse(v);
          }
        }
      }
      if (!base.id) base.id = String(dataObj.topicId ?? node.id);
      if (!base.title) base.title = { type: "doc", content: [{ type: "paragraph" }] };
      topic = { ...(base as Omit<MindmapTopic, "children">), children };
    } else {
      const rawPayload = dataObj.payload;
      const base: Omit<MindmapTopic, "children"> = rawPayload
        ? JSON.parse(String(rawPayload))
        : { id: String(dataObj.topicId ?? node.id), title: { type: "doc", content: [{ type: "paragraph" }] } };
      topic = { ...base, children };
    }
    if (rebuildIndex) {
      this.recordTreeTopicIndex(node.id, topic, parentTreeId);
    }
    return topic;
  }

  private readV2Sheets(
    rootsByTopicId: Map<string, LoroTreeNode>,
    rebuildIndex = false,
    reusedRoots?: Map<string, MindmapTopic>,
    prevSheetsById?: Map<string, MindmapSheet>,
  ): MindmapSheet[] {
    const meta = this.loro.getMap("meta");
    const sheetMeta = this.loro.getMap("sheetMeta");
    const sheetEntities = this.loro.getMap("sheetEntities");

    const existingSheetIds = new Set<string>();
    for (const [key, val] of sheetMeta.entries()) {
      if (key.endsWith(":id") && typeof val === "string") {
        existingSheetIds.add(val);
      }
    }
    if (existingSheetIds.size === 0) return [];

    const rawOrder = meta.get("sheetOrder");
    const orderedIds: string[] = typeof rawOrder === "string" ? JSON.parse(rawOrder) : [];
    const seen = new Set<string>();
    const finalSheetIds: string[] = [];
    for (const id of orderedIds) {
      if (existingSheetIds.has(id) && !seen.has(id)) {
        seen.add(id);
        finalSheetIds.push(id);
      }
    }
    const extraIds = Array.from(existingSheetIds).filter((id) => !seen.has(id)).sort();
    finalSheetIds.push(...extraIds);

    const entityBuckets = new Map<string, Map<string, unknown>>();
    const activeEntityKeys = new Set<string>();
    for (const [key, raw] of sheetEntities.entries()) {
      if (typeof raw !== "string") continue;
      activeEntityKeys.add(key);
      const firstColon = key.indexOf(":");
      const secondColon = firstColon > 0 ? key.indexOf(":", firstColon + 1) : -1;
      if (secondColon <= firstColon) continue;
      const bucketKey = key.slice(0, secondColon);
      const itemId = decodeURIComponent(key.slice(secondColon + 1));
      let bucket = entityBuckets.get(bucketKey);
      if (!bucket) {
        bucket = new Map();
        entityBuckets.set(bucketKey, bucket);
      }
      const cachedEntity = this.parsedSheetEntityCache.get(key);
      if (cachedEntity && cachedEntity.encoded === raw) {
        bucket.set(itemId, cachedEntity.entity);
      } else {
        const parsedEntity = JSON.parse(raw) as unknown;
        this.parsedSheetEntityCache.set(key, { encoded: raw, entity: parsedEntity });
        bucket.set(itemId, parsedEntity);
      }
    }
    for (const key of this.parsedSheetEntityCache.keys()) {
      if (!activeEntityKeys.has(key)) this.parsedSheetEntityCache.delete(key);
    }

    const readCollection = <T>(sheetPrefix: string, kind: EntityKind): T[] => {
      const bucket = entityBuckets.get(`${sheetPrefix}:${kind}`);
      if (!bucket || bucket.size === 0) return [];
      const rawKindOrder = sheetMeta.get(`${sheetPrefix}:${kind}Order`);
      const kindOrder: string[] = typeof rawKindOrder === "string" ? JSON.parse(rawKindOrder) : [];
      const out: T[] = [];
      const used = new Set<string>();
      for (const id of kindOrder) {
        if (bucket.has(id) && !used.has(id)) {
          used.add(id);
          out.push(bucket.get(id) as T);
        }
      }
      if (used.size < bucket.size) {
        const missing = Array.from(bucket.keys()).filter((id) => !used.has(id)).sort();
        for (const id of missing) {
          used.add(id);
          out.push(bucket.get(id) as T);
        }
      }
      if (kind === "pitchSlide") this.pitchSlideStorageKeys.set(decodeURIComponent(sheetPrefix), [...used]);
      return out;
    };

    return finalSheetIds.map((id) => {
      const prefix = encodeURIComponent(id);
      const rootTopicId = String(sheetMeta.get(`${prefix}:rootTopicId`) ?? "");
      const rootTreeNode = rootsByTopicId.get(rootTopicId);
      const reusedRoot = reusedRoots?.get(rootTopicId);
      const rootTopic = reusedRoot
        ? reusedRoot
        : rootTreeNode
          ? this.readNodeTopic(rootTreeNode, rebuildIndex, undefined)
          : prevSheetsById?.get(id)?.rootTopic ??
            this.cachedDoc.sheets.find((s) => s.id === id)?.rootTopic ??
            this.cachedDoc.sheets[0]?.rootTopic ??
            fallbackRootTopic(rootTopicId || `${id}-root`);
      const rawBranchOrder = sheetMeta.get(`${prefix}:branchOrder`);
      const rawTheme = sheetMeta.get(`${prefix}:theme`);
      const rawIntent = sheetMeta.get(`${prefix}:intent`);
      const rawSourceTask = sheetMeta.get(`${prefix}:sourceTask`);
      const rawPitchPlan = sheetMeta.get(`${prefix}:pitchPlan`);
      const rawPitchDeckMeta = sheetMeta.get(`${prefix}:pitchDeckMeta`);
      const rawPitchDeckLegacy = sheetMeta.get(`${prefix}:pitchDeck`);
      const sheet: MindmapSheet = {
        id,
        title: String(sheetMeta.get(`${prefix}:title`) ?? ""),
        structure: String(sheetMeta.get(`${prefix}:structure`) ?? "mindmap") as MindmapSheet["structure"],
        direction: String(sheetMeta.get(`${prefix}:direction`) ?? "bilateral") as MindmapSheet["direction"],
        spacing: String(sheetMeta.get(`${prefix}:spacing`) ?? "balanced") as MindmapSheet["spacing"],
        rootTopic,
        floatingTopics: readCollection<MindmapTopic>(prefix, "float"),
        boundaries: readCollection<MindmapBoundary>(prefix, "boundary"),
        summaries: readCollection<MindmapSummary>(prefix, "summary"),
        relationships: readCollection<MindmapRelationship>(prefix, "rel"),
      };
      if (typeof rawBranchOrder === "string") {
        sheet.branchOrder = JSON.parse(rawBranchOrder) as MindmapSheet["branchOrder"];
      }
      if (typeof rawTheme === "string") {
        sheet.theme = JSON.parse(rawTheme) as Partial<MindmapThemeConfig>;
      }
      if (typeof rawIntent === "string") {
        sheet.intent = JSON.parse(rawIntent) as SheetIntentProfile;
      }
      if (rawSourceTask !== undefined) {
        if (typeof rawSourceTask !== "string") throw new Error("Invalid source task restore marker encoding.");
        sheet.sourceTask = SheetSourceTaskSchema.parse(JSON.parse(rawSourceTask));
      }
      if (typeof rawPitchPlan === "string") {
        sheet.pitchPlan = JSON.parse(rawPitchPlan) as MindmapSheet["pitchPlan"];
      }
      if (typeof rawPitchDeckMeta === "string") {
        const deckMeta = JSON.parse(rawPitchDeckMeta) as Omit<PitchDeckV2, "slides">;
        const slides = readCollection<PitchSlideV2>(prefix, "pitchSlide");
        if (slides.length > 0) {
          sheet.pitchDeck = { ...deckMeta, slides };
        }
      } else if (typeof rawPitchDeckLegacy === "string") {
        sheet.pitchDeck = JSON.parse(rawPitchDeckLegacy) as MindmapSheet["pitchDeck"];
      }
      return sheet;
    });
  }

  private readDocumentFromLoro(rebuildIndex = false): MindmapDocument {
    if (rebuildIndex) {
      this.topicIdToTreeId.clear();
      this.treeIdToTopicId.clear();
      this.topicByTreeId.clear();
      this.parentTreeIdByTreeId.clear();
    }
    this.pitchSlideStorageKeys.clear();
    const meta = this.loro.getMap("meta");
    const activeSheetId = String(meta.get("activeSheetId") ?? this.cachedDoc.activeSheetId);
    let theme: MindmapThemeConfig;
    const legacyTheme = meta.get("theme");
    if (typeof legacyTheme === "string") {
      theme = JSON.parse(legacyTheme);
    } else {
      const themeObj: Record<string, unknown> = { ...DEFAULT_THEME_CONFIG };
      for (const [k, v] of this.loro.getMap("theme").entries()) {
        if (typeof v === "string") themeObj[k] = JSON.parse(v);
      }
      theme = themeObj as unknown as MindmapThemeConfig;
    }
    const legacyAssets = meta.get("assets");
    let assets: Record<string, InlineAsset>;
    if (typeof legacyAssets === "string") {
      assets = JSON.parse(legacyAssets);
    } else {
      assets = {};
      const activeIds = new Set<string>();
      for (const [id, raw] of this.loro.getMap("assetsById").entries()) {
        const encoded = String(raw);
        activeIds.add(id);
        const cached = this.parsedAssetCache.get(id);
        if (cached && cached.encoded === encoded) {
          assets[id] = cached.asset;
        } else {
          const asset = JSON.parse(encoded) as InlineAsset;
          this.parsedAssetCache.set(id, { encoded, asset });
          assets[id] = asset;
        }
      }
      for (const id of this.parsedAssetCache.keys()) {
        if (!activeIds.has(id)) this.parsedAssetCache.delete(id);
      }
    }
    const deletedOrder = new Map<string, number>();
    const rawLegacyDeleted = meta.get("deletedIds");
    if (typeof rawLegacyDeleted === "string") {
      const parsed = JSON.parse(rawLegacyDeleted) as string[];
      for (let i = 0; i < parsed.length; i++) {
        if (!deletedOrder.has(parsed[i])) deletedOrder.set(parsed[i], i);
      }
    }
    for (const [id, rawOrder] of this.loro.getMap("deletedIdsById").entries()) {
      if (!deletedOrder.has(id)) {
        deletedOrder.set(id, typeof rawOrder === "number" ? rawOrder : Number.MAX_SAFE_INTEGER);
      }
    }
    const deletedIds = Array.from(deletedOrder.entries())
      .sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0].localeCompare(b[0])))
      .map(([id]) => id);

    const rootsByTopicId = new Map<string, LoroTreeNode>();
    for (const root of this.tree.roots()) {
      const tid = root.data.get("topicId");
      if (typeof tid === "string") rootsByTopicId.set(tid, root);
    }

    let sheets: MindmapSheet[];
    const legacySheetsMeta = meta.get("sheetsMeta");
    const visitedRoots = rebuildIndex ? new Set<string>() : undefined;
    if (typeof legacySheetsMeta === "string") {
      const sheetsMeta: SheetMeta[] = JSON.parse(legacySheetsMeta);
      sheets = sheetsMeta.map((sm) => {
        const rootTreeNode = rootsByTopicId.get(sm.rootTopicId);
        if (rootTreeNode && visitedRoots) visitedRoots.add(sm.rootTopicId);
        const rootTopic = rootTreeNode
          ? this.readNodeTopic(rootTreeNode, rebuildIndex)
          : this.cachedDoc.sheets.find((s) => s.id === sm.id)?.rootTopic ??
            this.cachedDoc.sheets[0]?.rootTopic ??
            fallbackRootTopic(sm.rootTopicId);
        return {
          id: sm.id,
          title: sm.title,
          structure: sm.structure,
          direction: sm.direction,
          spacing: sm.spacing,
          branchOrder: sm.branchOrder,
          theme: sm.theme,
          ...(sm.intent ? { intent: sm.intent } : {}),
          ...(sm.sourceTask !== undefined ? { sourceTask: SheetSourceTaskSchema.parse(sm.sourceTask) } : {}),
          ...(sm.pitchPlan ? { pitchPlan: sm.pitchPlan } : {}),
          ...(sm.pitchDeck ? { pitchDeck: sm.pitchDeck } : {}),
          rootTopic,
          floatingTopics: sm.floatingTopics,
          boundaries: sm.boundaries,
          summaries: sm.summaries,
          relationships: sm.relationships,
        };
      });
    } else {
      sheets = this.readV2Sheets(rootsByTopicId, rebuildIndex);
      if (visitedRoots) {
        for (const s of sheets) visitedRoots.add(s.rootTopic.id);
      }
    }

    if (rebuildIndex && visitedRoots && visitedRoots.size < rootsByTopicId.size) {
      const indexSubtree = (node: LoroTreeNode, parentTreeId?: TreeID) => {
        const tid = node.data.get("topicId");
        if (typeof tid === "string") {
          this.topicIdToTreeId.set(tid, node.id);
          this.treeIdToTopicId.set(node.id, tid);
          this.parentTreeIdByTreeId.set(node.id, parentTreeId);
        }
        for (const child of node.children() ?? []) indexSubtree(child, node.id);
      };
      for (const [tid, root] of rootsByTopicId) {
        if (!visitedRoots.has(tid)) indexSubtree(root, undefined);
      }
    }

    const finalSheets = sheets.length > 0 ? sheets : this.cachedDoc.sheets;
    const validActiveSheetId =
      finalSheets.length === 0
        ? activeSheetId
        : finalSheets.some((s) => s.id === activeSheetId)
          ? activeSheetId
          : finalSheets[0].id;

    return {
      format: "mindmap-document",
      version: 1,
      activeSheetId: validActiveSheetId,
      theme,
      sheets: finalSheets,
      assets,
      deletedIds,
    };
  }
}
