import { applyPatches, type Patch } from "immer";
import type { MindmapDocument } from "../model/document.js";
import type { MindmapCommand } from "./commands.js";
import { applyMindmapCommand, type CommandRejection } from "./reducer.js";

export interface PeerPresence {
  peerId: string;
  name: string;
  email?: string;
  color: string;
  selectedTopicIds: string[];
  cursor?: { x: number; y: number };
  viewport?: { x: number; y: number; scale: number; sheetId?: string };
  presenting?: boolean;
  updatedAt: number;
}

export interface ApplyCommandOptions {
  coalesceKey?: string;
  /** Override the default 600ms coalesce window; pass `null` or `Infinity` to merge unconditionally for matching coalesceKey. */
  coalesceWindowMs?: number | null;
}

export interface SyncAdapter {
  getDocument(): MindmapDocument;
  applyCommand(cmd: MindmapCommand, options?: ApplyCommandOptions): CommandRejection | void;
  replaceDocument(doc: MindmapDocument): void;
  beginTransaction?(label?: string): void;
  endTransaction?(): void;
  runTransaction?<T>(fn: () => T, label?: string): T;
  undo(): void;
  redo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  subscribe(listener: (doc: MindmapDocument, dirtyTopicIds: ReadonlySet<string>) => void): () => void;
}

interface HistoryEntry {
  patches: Patch[];
  inversePatches: Patch[];
  dirtyTopicIds: Set<string>;
  coalesceKey?: string;
  label?: string;
  timestamp: number;
}

const COALESCE_WINDOW_MS = 600;
const MAX_HISTORY = 100;

export class LocalImmerSyncAdapter implements SyncAdapter {
  private doc: MindmapDocument;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private listeners = new Set<(doc: MindmapDocument, dirtyTopicIds: ReadonlySet<string>) => void>();
  private txDepth = 0;
  private txEntry: HistoryEntry | null = null;
  private txInverseGroups: Patch[][] = [];

  constructor(initialDoc: MindmapDocument) {
    this.doc = initialDoc;
  }

  getDocument(): MindmapDocument {
    return this.doc;
  }

  replaceDocument(doc: MindmapDocument): void {
    this.txDepth = 0;
    this.txEntry = null;
    this.txInverseGroups = [];
    this.doc = doc;
    this.undoStack = [];
    this.redoStack = [];
    this.notify(new Set());
  }

  beginTransaction(label?: string): void {
    if (this.txDepth === 0) {
      this.txEntry = {
        patches: [],
        inversePatches: [],
        dirtyTopicIds: new Set<string>(),
        label,
        timestamp: Date.now(),
      };
      this.txInverseGroups = [];
    }
    this.txDepth += 1;
  }

  endTransaction(): void {
    if (this.txDepth === 0) return;
    this.txDepth -= 1;
    if (this.txDepth === 0) {
      const entry = this.txEntry;
      const groups = this.txInverseGroups;
      this.txEntry = null;
      this.txInverseGroups = [];
      if (entry && entry.patches.length > 0) {
        if (groups.length > 0) {
          const flat: Patch[] = [];
          for (let g = groups.length - 1; g >= 0; g--) {
            const grp = groups[g];
            for (let j = 0; j < grp.length; j++) flat.push(grp[j]);
          }
          entry.inversePatches = flat;
        }
        if (this.undoStack[this.undoStack.length - 1] !== entry) {
          this.undoStack.push(entry);
          if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
        }
      }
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

  applyCommand(cmd: MindmapCommand, options?: ApplyCommandOptions): CommandRejection | undefined {
    const { nextDoc, patches, inversePatches, dirtyTopicIds, rejected } = applyMindmapCommand(this.doc, cmd);
    if (rejected) return rejected;
    if (patches.length === 0) return undefined;

    this.doc = nextDoc;
    this.redoStack = [];
    const now = Date.now();

    if (this.txDepth > 0 && this.txEntry) {
      for (let i = 0; i < patches.length; i++) this.txEntry.patches.push(patches[i]);
      for (const tid of dirtyTopicIds) this.txEntry.dirtyTopicIds.add(tid);
      if (inversePatches.length > 0) {
        this.txInverseGroups.push(inversePatches);
      }
      this.txEntry.timestamp = now;
      if (this.undoStack[this.undoStack.length - 1] !== this.txEntry) {
        this.undoStack.push(this.txEntry);
        if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
      }
      this.notify(dirtyTopicIds);
      return undefined;
    }

    const top = this.undoStack[this.undoStack.length - 1];
    const windowMs =
      options?.coalesceWindowMs === null
        ? Number.POSITIVE_INFINITY
        : options?.coalesceWindowMs ?? COALESCE_WINDOW_MS;

    if (
      options?.coalesceKey &&
      top &&
      top.coalesceKey === options.coalesceKey &&
      now - top.timestamp < windowMs
    ) {
      top.patches = [...top.patches, ...patches];
      top.inversePatches = [...inversePatches, ...top.inversePatches];
      for (const tid of dirtyTopicIds) top.dirtyTopicIds.add(tid);
      top.timestamp = now;
    } else {
      this.undoStack.push({
        patches,
        inversePatches,
        dirtyTopicIds: new Set(dirtyTopicIds),
        coalesceKey: options?.coalesceKey,
        timestamp: now,
      });
      if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    }

    this.notify(dirtyTopicIds);
  }

  undo(): void {
    if (this.txDepth > 0 && this.txEntry && this.txInverseGroups.length > 0) {
      const flat: Patch[] = [];
      for (let g = this.txInverseGroups.length - 1; g >= 0; g--) {
        const grp = this.txInverseGroups[g];
        for (let j = 0; j < grp.length; j++) flat.push(grp[j]);
      }
      this.txEntry.inversePatches = flat;
    }
    this.txDepth = 0;
    this.txEntry = null;
    this.txInverseGroups = [];
    const entry = this.undoStack.pop();
    if (!entry) return;
    this.doc = applyPatches(this.doc, entry.inversePatches);
    this.redoStack.push(entry);
    this.notify(entry.dirtyTopicIds);
  }

  redo(): void {
    this.txDepth = 0;
    this.txEntry = null;
    this.txInverseGroups = [];
    const entry = this.redoStack.pop();
    if (!entry) return;
    this.doc = applyPatches(this.doc, entry.patches);
    this.undoStack.push(entry);
    this.notify(entry.dirtyTopicIds);
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  subscribe(listener: (doc: MindmapDocument, dirtyTopicIds: ReadonlySet<string>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(dirty: ReadonlySet<string>): void {
    for (const l of this.listeners) l(this.doc, dirty);
  }
}
