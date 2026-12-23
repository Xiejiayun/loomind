import { createStore, type StoreApi } from "zustand/vanilla";
import type { MindmapDocument, MindmapSheet, TopicShape, TopicStyleOverride } from "../model/document.js";
import type { MindmapCommand } from "./commands.js";
import type { CommandRejection } from "./reducer.js";
import { LocalImmerSyncAdapter, type ApplyCommandOptions, type SyncAdapter } from "./sync-adapter.js";

export interface CameraState {
  x: number;
  y: number;
  scale: number;
}

export interface StyleClipboard {
  shape?: TopicShape;
  style?: TopicStyleOverride;
}

export interface MindmapStoreState {
  doc: MindmapDocument;
  dirtyTopicIds: ReadonlySet<string>;
  selectedTopicIds: string[];
  selectedRelationshipId: string | null;
  selectedBoundaryId: string | null;
  editingTopicId: string | null;
  drillRootId: string | null;
  camera: CameraState;
  viewMode: "canvas" | "outline";
  zenMode: boolean;
  pitchMode: boolean;
  formatPanelOpen: boolean;
  minimapOpen: boolean;
  styleClipboard: StyleClipboard | null;
  canUndo: boolean;
  canRedo: boolean;
  lastRejection: (CommandRejection & { id: number }) | null;
  adapter: SyncAdapter;

  dispatch: (cmd: MindmapCommand, options?: ApplyCommandOptions) => CommandRejection | void;
  beginTransaction: (label?: string) => void;
  endTransaction: () => void;
  runTransaction: <T>(fn: () => T, label?: string) => T;
  reportRejection: (rejection: CommandRejection) => void;
  clearRejection: () => void;
  replaceDocument: (doc: MindmapDocument) => void;
  undo: () => void;
  redo: () => void;
  selectTopics: (ids: string[]) => void;
  selectRelationship: (id: string | null) => void;
  selectBoundary: (id: string | null) => void;
  setEditingTopicId: (id: string | null) => void;
  setDrillRootId: (id: string | null) => void;
  setCamera: (patch: Partial<CameraState>) => void;
  setViewMode: (mode: "canvas" | "outline") => void;
  setZenMode: (open: boolean) => void;
  setPitchMode: (open: boolean) => void;
  setFormatPanelOpen: (open: boolean) => void;
  setMinimapOpen: (open: boolean) => void;
  setStyleClipboard: (clip: StyleClipboard | null) => void;
  getActiveSheet: () => MindmapSheet;
}

function activeSheet(doc: MindmapDocument) {
  return doc.sheets.find((sheet) => sheet.id === doc.activeSheetId) ?? doc.sheets[0];
}

function initialSheetState(doc: MindmapDocument) {
  const sheet = activeSheet(doc);
  return {
    selectedTopicIds: sheet ? [sheet.rootTopic.id] : [],
    selectedRelationshipId: null,
    selectedBoundaryId: null,
    editingTopicId: null,
    drillRootId: null,
  };
}

export function createMindmapStore(
  initialDocOrAdapter: MindmapDocument | SyncAdapter,
): StoreApi<MindmapStoreState> {
  const adapter: SyncAdapter =
    "applyCommand" in initialDocOrAdapter
      ? initialDocOrAdapter
      : new LocalImmerSyncAdapter(initialDocOrAdapter);

  const initialDoc = adapter.getDocument();

  const store = createStore<MindmapStoreState>((set, get) => ({
    doc: initialDoc,
    dirtyTopicIds: new Set<string>(),
    ...initialSheetState(initialDoc),
    camera: { x: 0, y: 0, scale: 1 },
    viewMode: "canvas",
    zenMode: false,
    pitchMode: false,
    formatPanelOpen: true,
    minimapOpen: false,
    styleClipboard: null,
    canUndo: adapter.canUndo(),
    canRedo: adapter.canRedo(),
    lastRejection: null,
    adapter,

    dispatch: (cmd, options) => {
      const rejected = adapter.applyCommand(cmd, options);
      if (rejected) {
        set({ lastRejection: { ...rejected, id: Date.now() } });
      }
      return rejected;
    },
    beginTransaction: (label) => adapter.beginTransaction?.(label),
    endTransaction: () => adapter.endTransaction?.(),
    runTransaction: (fn, label) => {
      if (adapter.runTransaction) return adapter.runTransaction(fn, label);
      adapter.beginTransaction?.(label);
      try {
        return fn();
      } finally {
        adapter.endTransaction?.();
      }
    },
    reportRejection: (rejection) => set({ lastRejection: { ...rejection, id: Date.now() } }),
    clearRejection: () => set({ lastRejection: null }),
    replaceDocument: (doc) => {
      const previousSheetId = get().doc.activeSheetId;
      adapter.replaceDocument(doc);
      const current = get().doc;
      if (current.activeSheetId === previousSheetId) set(initialSheetState(current));
    },
    undo: () => adapter.undo(),
    redo: () => adapter.redo(),
    selectTopics: (ids) =>
      set({ selectedTopicIds: ids, selectedRelationshipId: null, selectedBoundaryId: null }),
    selectRelationship: (id) =>
      set({ selectedRelationshipId: id, selectedTopicIds: [], selectedBoundaryId: null }),
    selectBoundary: (id) =>
      set({ selectedBoundaryId: id, selectedTopicIds: [], selectedRelationshipId: null }),
    setEditingTopicId: (id) => set({ editingTopicId: id }),
    setDrillRootId: (id) => set({ drillRootId: id }),
    setCamera: (patch) => set((s) => ({ camera: { ...s.camera, ...patch } })),
    setViewMode: (viewMode) => set({ viewMode }),
    setZenMode: (zenMode) => set({ zenMode }),
    setPitchMode: (pitchMode) => set({ pitchMode }),
    setFormatPanelOpen: (formatPanelOpen) => set({ formatPanelOpen }),
    setMinimapOpen: (minimapOpen) => set({ minimapOpen }),
    setStyleClipboard: (styleClipboard) => set({ styleClipboard }),
    getActiveSheet: () => activeSheet(get().doc),
  }));

  adapter.subscribe((doc, dirtyTopicIds) => {
    const changedSheet = store.getState().doc.activeSheetId !== doc.activeSheetId;
    store.setState({
      doc,
      dirtyTopicIds,
      ...(changedSheet ? initialSheetState(doc) : {}),
      canUndo: adapter.canUndo(),
      canRedo: adapter.canRedo(),
    });
  });

  return store;
}
