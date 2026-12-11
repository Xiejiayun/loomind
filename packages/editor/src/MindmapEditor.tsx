import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StoreApi } from "zustand";
import {
  createMindmapStore,
  findTopicLocation,
  generateId,
  getPalette,
  getTemplate,
  LayoutEngine,
  setLocale,
  type Locale,
  type MindmapDocument,
  type MindmapStoreState,
  type MindmapTopic,
  type PeerPresence,
  type SyncAdapter,
  type TopicOrigin,
} from "@loomind/core";
import {
  applyAiProposalItem,
  applyAiProposalsBatch,
  type AiProposalItem,
  type NodeAiActionKind,
} from "@loomind/ai";
import { DomTextMeasurer } from "./canvas/DomMeasurer.js";
import { createLayoutPreparer } from "./canvas/prepared-layout.js";
import { computeCenterCameraForBox } from "./canvas/viewport-camera.js";
import type { AiChatMessage, AiChatPersistence, EditorAiRuntime, InitialAiPayload } from "./ai-runtime.js";
import { HybridCanvas } from "./canvas/HybridCanvas.js";
import { Minimap } from "./canvas/Minimap.js";
import { collectMapPitchContext, filterProposalSelectedChildren } from "./chrome/ai-intent-helpers.js";
import { AiChatPanel, type QueuedAiRequest } from "./chrome/AiChatPanel.js";
import { CanvasDock } from "./chrome/CanvasDock.js";
import { ContextMenu } from "./chrome/ContextMenu.js";
import { EvidenceDrawer } from "./chrome/EvidenceDrawer.js";
import { resolveEditorGlobalShortcut } from "./chrome/editor-shortcuts.js";
import { findTopicsInSheet } from "./chrome/find-replace.js";
import { FindReplaceBar } from "./chrome/FindReplaceBar.js";
import { FormatPanel } from "./chrome/FormatPanel.js";
import { resolveInitialLeftPanel, type LeftPanelMode } from "./chrome/left-panel.js";
import { SheetBar } from "./chrome/SheetBar.js";
import { ShortcutsHelp } from "./chrome/ShortcutsHelp.js";
import { TopicRichEditorDialog, type TopicInlineEditorModalState } from "./chrome/TopicRichEditorDialog.js";
import { TopToolbar } from "./chrome/TopToolbar.js";
import { MindmapStoreContext, useMindmapStore, useMindmapStoreApi } from "./context.js";
import { EditorErrorBoundary } from "./EditorErrorBoundary.js";
import { useEditorI18n } from "./i18n.js";
import type { OutlinerViewProps } from "./outline/OutlinerView.js";
import { createReadOnlyGuardAdapter } from "./readonly-adapter.js";

const LazyCommandK = lazy(() => import("./chrome/CommandK.js").then(({ CommandK }) => ({ default: CommandK })));
const LazyExportModal = lazy(() => import("./chrome/ExportModal.js").then(({ ExportModal }) => ({ default: ExportModal })));
const LazyImportModal = lazy(() => import("./chrome/ImportModal.js").then(({ ImportModal }) => ({ default: ImportModal })));
const LazyPitchOverlay = lazy(() => import("./pitch/PitchOverlay.js").then(({ PitchOverlay }) => ({ default: PitchOverlay })));

type OutlinerViewComponent = React.ComponentType<OutlinerViewProps>;
let cachedOutlinerView: OutlinerViewComponent | null = null;
let loadingOutlinerView: Promise<OutlinerViewComponent> | null = null;

function loadOutlinerView(): Promise<OutlinerViewComponent> {
  if (cachedOutlinerView) return Promise.resolve(cachedOutlinerView);
  loadingOutlinerView ??= import("./outline/OutlinerView.js")
    .then((mod) => {
      cachedOutlinerView = mod.OutlinerView;
      return mod.OutlinerView;
    })
    .catch((err) => {
      loadingOutlinerView = null;
      throw err;
    });
  return loadingOutlinerView;
}

const LazyOutlinerView: React.FC<OutlinerViewProps> = (props) => {
  const [Comp, setComp] = useState<OutlinerViewComponent | null>(() => cachedOutlinerView);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  useEffect(() => {
    if (cachedOutlinerView) {
      setComp(() => cachedOutlinerView);
      setLoadFailed(false);
      return;
    }
    let active = true;
    setLoadFailed(false);
    void loadOutlinerView()
      .then((loaded) => {
        if (active) setComp(() => loaded);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => { active = false; };
  }, [retryToken]);
  if (loadFailed) {
    return (
      <div role="alert" className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-xs text-[var(--lm-text-secondary)]">
        <button
          type="button"
          onClick={() => setRetryToken((n) => n + 1)}
          className="rounded-lg border border-[var(--lm-border-strong)] px-3 py-1 text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)]"
        >
          Retry
        </button>
      </div>
    );
  }
  if (!Comp) return null;
  return <Comp {...props} />;
};

const COMPACT_EDITOR_BREAKPOINT_PX = 768;
const compactEditorQuery = "(width < 48rem)";

function readCompactMediaFallback(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(compactEditorQuery).matches;
  }
  return window.innerWidth < COMPACT_EDITOR_BREAKPOINT_PX;
}

export function shouldHandleEditorScopedShortcut(editorRoot: HTMLElement | null): boolean {
  if (typeof document === "undefined") return false;
  const focused = document.activeElement as HTMLElement | null;
  if (focused && focused !== document.body && focused !== document.documentElement) {
    return Boolean(editorRoot?.contains(focused));
  }
  const allEditors = document.querySelectorAll("[data-loomind-editor-root]");
  return allEditors.length <= 1;
}

export type { LeftPanelMode };

export interface MindmapEditorProps {
  initialDoc?: MindmapDocument;
  adapter?: SyncAdapter;
  onDocumentChange?: (doc: MindmapDocument) => void;
  accountControl?: React.ReactNode;
  chromeTheme?: "dark" | "light";
  sidebar?: React.ReactNode;
  initialFormatPanelOpen?: boolean;
  initialLeftPanel?: LeftPanelMode;
  leftPanel?: LeftPanelMode;
  onLeftPanelChange?: (panel: LeftPanelMode) => void;
  initialAiPrompt?: string;
  initialAiPayload?: InitialAiPayload;
  aiSeedTitle?: string;
  initialRightPanel?: "none" | "ai" | "format";
  readOnly?: boolean;
  locale?: Locale;
  aiRuntime?: EditorAiRuntime;
  chatPersistence?: AiChatPersistence;
  onAiMessagesChange?: (messages: AiChatMessage[]) => void;
  remotePeers?: PeerPresence[];
  onSelectionChange?: (topicIds: string[]) => void;
  initialFocusTopicId?: string;
  onNavigateCrossMapHref?: (mapId: string, topicId: string) => void;
}

const MindmapEditorInner: React.FC<
  Pick<
    MindmapEditorProps,
    | "accountControl"
    | "chromeTheme"
    | "initialLeftPanel"
    | "leftPanel"
    | "onLeftPanelChange"
    | "initialAiPrompt"
    | "initialAiPayload"
    | "aiSeedTitle"
    | "initialRightPanel"
    | "readOnly"
    | "aiRuntime"
    | "chatPersistence"
    | "onAiMessagesChange"
    | "remotePeers"
    | "initialFocusTopicId"
    | "onNavigateCrossMapHref"
  >
> = ({
  accountControl,
  chromeTheme,
  initialLeftPanel,
  leftPanel: controlledLeftPanel,
  onLeftPanelChange,
  initialAiPrompt,
  initialAiPayload,
  aiSeedTitle,
  initialRightPanel,
  readOnly = false,
  aiRuntime,
  chatPersistence,
  onAiMessagesChange,
  remotePeers,
  initialFocusTopicId,
  onNavigateCrossMapHref,
}) => {
  const storeApi = useMindmapStoreApi();
  const doc = useMindmapStore((s) => s.doc);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const drillRootId = useMindmapStore((s) => s.drillRootId);
  const viewMode = useMindmapStore((s) => s.viewMode);
  const setViewMode = useMindmapStore((s) => s.setViewMode);
  const setCamera = useMindmapStore((s) => s.setCamera);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const setZenMode = useMindmapStore((s) => s.setZenMode);
  const pitchMode = useMindmapStore((s) => s.pitchMode);
  const formatPanelOpen = useMindmapStore((s) => s.formatPanelOpen);
  const setFormatPanelOpen = useMindmapStore((s) => s.setFormatPanelOpen);
  const [compact, setCompact] = useState<boolean>(readCompactMediaFallback);
  const formatCoversLeft = compact && formatPanelOpen;
  const lastRejection = useMindmapStore((s) => s.lastRejection);
  const clearRejection = useMindmapStore((s) => s.clearRejection);
  const { t } = useEditorI18n();

  useEffect(() => {
    if (!lastRejection) return;
    const timer = setTimeout(() => clearRejection(), 3500);
    return () => clearTimeout(timer);
  }, [lastRejection, clearRejection]);

  const [uncontrolledLeftPanel, setUncontrolledLeftPanel] = useState<LeftPanelMode>(() =>
    resolveInitialLeftPanel({
      readOnly,
      initialAiPrompt,
      hasInitialAiPayload: Boolean(initialAiPayload),
      initialLeftPanel,
      initialRightPanel,
      viewportWidth: typeof window === "undefined" ? undefined : window.innerWidth,
    }),
  );
  const isLeftPanelControlled = controlledLeftPanel !== undefined;
  const leftPanel = isLeftPanelControlled ? controlledLeftPanel : uncontrolledLeftPanel;
  const leftPanelRef = useRef(leftPanel);
  leftPanelRef.current = leftPanel;
  const onLeftPanelChangeRef = useRef(onLeftPanelChange);
  onLeftPanelChangeRef.current = onLeftPanelChange;

  const setLeftPanel = useCallback(
    (update: LeftPanelMode | ((prev: LeftPanelMode) => LeftPanelMode)) => {
      const current = leftPanelRef.current;
      const next = typeof update === "function" ? update(current) : update;
      if (next === current) return;
      leftPanelRef.current = next;
      if (!isLeftPanelControlled) {
        setUncontrolledLeftPanel(next);
      }
      onLeftPanelChangeRef.current?.(next);
    },
    [isLeftPanelControlled],
  );

  const [queuedAiRequest, setQueuedAiRequest] = useState<QueuedAiRequest | undefined>(() =>
    initialAiPayload
      ? { type: "prompt", prompt: initialAiPayload.prompt, payload: initialAiPayload }
      : initialAiPrompt
        ? { type: "prompt", prompt: initialAiPrompt }
        : undefined,
  );
  const [aiStreaming, setAiStreaming] = useState<{ active: boolean; mode: "full" | "branch" | null }>({
    active: false,
    mode: null,
  });
  const [mobileAiSheetHeight, setMobileAiSheetHeight] = useState<"half" | "full">("half");
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [richEditorModal, setRichEditorModal] = useState<TopicInlineEditorModalState | null>(null);
  const canOpenAiPanel = !readOnly || Boolean(chatPersistence);

  // Sync read-only guards & mobile format panel collapse
  useEffect(() => {
    if (readOnly) {
      setFormatPanelOpen(false);
      if (!chatPersistence) {
        setLeftPanel((prev) => (prev === "ai" ? "none" : prev));
      }
      return;
    }
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setFormatPanelOpen(false);
    }
  }, [readOnly, chatPersistence, setFormatPanelOpen, setLeftPanel]);

  // Sync left panel in uncontrolled mode only when initial panel props change after mount
  const initialPanelPropsRef = useRef({ initialAiPrompt, initialAiPayload, initialLeftPanel, initialRightPanel });
  useEffect(() => {
    const prev = initialPanelPropsRef.current;
    const aiPromptChanged = prev.initialAiPrompt !== initialAiPrompt || prev.initialAiPayload !== initialAiPayload;
    const leftChanged = prev.initialLeftPanel !== initialLeftPanel;
    const rightChanged = prev.initialRightPanel !== initialRightPanel;
    if (!aiPromptChanged && !leftChanged && !rightChanged) {
      return;
    }
    initialPanelPropsRef.current = { initialAiPrompt, initialAiPayload, initialLeftPanel, initialRightPanel };
    if (aiPromptChanged && !readOnly) {
      if (initialAiPayload) {
        setQueuedAiRequest({ type: "prompt", prompt: initialAiPayload.prompt, payload: initialAiPayload });
      } else if (initialAiPrompt) {
        setQueuedAiRequest({ type: "prompt", prompt: initialAiPrompt });
      }
    }
    if (readOnly || isLeftPanelControlled) return;
    if (aiPromptChanged && (initialAiPayload || initialAiPrompt)) {
      setLeftPanel("ai");
    } else if (leftChanged && initialLeftPanel !== undefined) {
      setLeftPanel(initialLeftPanel);
    } else if (rightChanged) {
      if (initialRightPanel === "ai") setLeftPanel("ai");
      else if (initialRightPanel === "none") setLeftPanel("none");
    }
  }, [initialAiPrompt, initialAiPayload, initialLeftPanel, initialRightPanel, readOnly, isLeftPanelControlled, setLeftPanel]);

  // Auto-collapse irrelevant right Format panel & duplicate left outline in fullscreen Outline mode
  useEffect(() => {
    if (viewMode === "outline") {
      setFormatPanelOpen(false);
      setLeftPanel((prev) => (prev === "outline" ? "none" : prev));
    }
  }, [viewMode, setFormatPanelOpen, setLeftPanel]);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const initialRootId = useRef(activeSheet.rootTopic.id);
  const isDark = chromeTheme
    ? chromeTheme === "dark"
    : getPalette({ ...doc.theme, ...activeSheet.theme }.paletteId).isDark;

  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [fileAction, setFileAction] = useState<"import" | "export" | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ topicId: string; x: number; y: number } | null>(
    null,
  );
  const [pendingProposals, setPendingProposals] = useState<AiProposalItem[]>([]);
  const pendingProposalsRef = useRef(pendingProposals);
  pendingProposalsRef.current = pendingProposals;
  const [aiMessages, setAiMessages] = useState<AiChatMessage[]>(() => chatPersistence?.loadCached?.() ?? []);
  const handleAiMessagesChange = useCallback(
    (nextMessages: AiChatMessage[]) => {
      setAiMessages(nextMessages);
      onAiMessagesChange?.(nextMessages);
    },
    [onAiMessagesChange],
  );

  // Hydrate persisted chat history when Pitch opens even if the AI chat panel was never opened in this session
  useEffect(() => {
    if (!pitchMode || aiMessages.length > 0 || !chatPersistence?.loadRemote) return;
    let cancelled = false;
    void chatPersistence
      .loadRemote()
      .then((remote) => {
        if (!cancelled && remote && remote.length > 0) {
          setAiMessages((prev) => (prev.length === 0 ? remote : prev));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pitchMode, aiMessages.length, chatPersistence]);

  const pitchSourceContext = useMemo(
    () => collectMapPitchContext(aiMessages, initialAiPayload?.sourcePassages),
    [aiMessages, initialAiPayload?.sourcePassages],
  );

  const [evidenceTopicId, setEvidenceTopicId] = useState<string | null>(null);
  const adapter = useMindmapStore((s) => s.adapter);
  const evidenceTopic = evidenceTopicId ? findTopicLocation(activeSheet, evidenceTopicId)?.topic ?? null : null;

  const handleAddProposals = useCallback((items: AiProposalItem[]) => {
    setPendingProposals((prev) => {
      const next = [...prev.filter((p) => p.status === "pending"), ...items];
      pendingProposalsRef.current = next;
      return next;
    });
  }, []);

  const handleAcceptProposal = useCallback((proposalId: string, selectedIndices?: number[]) => {
    const current = pendingProposalsRef.current;
    const target = current.find((p) => p.id === proposalId && p.status === "pending");
    if (!target) return;
    const filtered = selectedIndices
      ? filterProposalSelectedChildren(target, new Set(selectedIndices))
      : target;
    if (!filtered) return;
    const next = current.map((p) => (p.id === proposalId ? { ...p, status: "accepted" as const } : p));
    pendingProposalsRef.current = next;
    applyAiProposalItem(adapter, filtered);
    setPendingProposals(next);
  }, [adapter]);

  const handleRejectProposal = useCallback((proposalId: string) => {
    setPendingProposals((prev) => {
      const next = prev.map((p) =>
        p.id === proposalId && p.status === "pending" ? { ...p, status: "rejected" as const } : p,
      );
      pendingProposalsRef.current = next;
      return next;
    });
  }, []);

  const handleAcceptAllProposals = useCallback(() => {
    const current = pendingProposalsRef.current;
    const pending = current.filter((p) => p.status === "pending");
    if (pending.length === 0) return;
    const next = current.map((p) => (p.status === "pending" ? { ...p, status: "accepted" as const } : p));
    pendingProposalsRef.current = next;
    applyAiProposalsBatch(adapter, pending);
    setPendingProposals(next);
  }, [adapter]);

  const handleRejectAllProposals = useCallback(() => {
    setPendingProposals((prev) => {
      const next = prev.map((p) => (p.status === "pending" ? { ...p, status: "rejected" as const } : p));
      pendingProposalsRef.current = next;
      return next;
    });
  }, []);

  const handleMarkEvidenceOrigin = useCallback((topicId: string, origin: TopicOrigin) => {
    const existing = findTopicLocation(activeSheet, topicId)?.topic.provenance;
    dispatch({
      type: "topic/setProvenance",
      sheetId: activeSheet.id,
      topicId,
      provenance: { origin, ...(existing?.citations ? { citations: existing.citations } : {}) },
    });
  }, [activeSheet, dispatch]);

  const searchMatches = useMemo(
    () => (findOpen && findQuery ? findTopicsInSheet(activeSheet, findQuery, { caseSensitive: findCaseSensitive }) : []),
    [findOpen, findQuery, findCaseSensitive, activeSheet],
  );
  const searchMatchedIds = useMemo(() => new Set(searchMatches.map((m) => m.topicId)), [searchMatches]);
  const activeSearchMatchId =
    searchMatches.length > 0 ? searchMatches[Math.min(findActiveIndex, searchMatches.length - 1)].topicId : null;

  const engineRef = useRef<LayoutEngine | null>(null);
  const editorRootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  // Prefer container ResizeObserver width (< 768px) so embedded narrow SDK instances collapse cleanly,
  // falling back to guarded window.matchMedia when ResizeObserver is unavailable.
  useEffect(() => {
    const rootEl = editorRootRef.current;
    if (rootEl && typeof ResizeObserver !== "undefined") {
      const updateFromRect = (width: number) => {
        if (width > 0) setCompact(width < COMPACT_EDITOR_BREAKPOINT_PX);
      };
      updateFromRect(rootEl.getBoundingClientRect().width);
      const ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width;
        if (typeof w === "number" && w > 0) updateFromRect(w);
      });
      ro.observe(rootEl);
      return () => ro.disconnect();
    }
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(compactEditorQuery);
    const update = () => setCompact(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, []);
  if (!engineRef.current) {
    engineRef.current = new LayoutEngine(new DomTextMeasurer());
  }
  const prepareLayout = useMemo(() => createLayoutPreparer(engineRef.current!), []);

  const placeLayout = useMemo(
    () => prepareLayout(doc, { drillRootId, appearance: chromeTheme }),
    [doc, drillRootId, chromeTheme, prepareLayout],
  );
  const layout = useMemo(() => placeLayout(), [placeLayout]);

  const exportLayout = useMemo(
    () =>
      fileAction === "export" && chromeTheme === "dark" && (activeSheet.theme?.paletteId ?? doc.theme.paletteId) === "workspace"
        ? engineRef.current!.compute(doc, doc.activeSheetId, { drillRootId })
        : layout,
    [fileAction, chromeTheme, activeSheet, doc, drillRootId, layout],
  );

  const toggleAiPanel = () => {
    if (!canOpenAiPanel) return;
    if (zenMode) setZenMode(false);
    if (formatCoversLeft) setFormatPanelOpen(false);
    setLeftPanel((prev) => (prev === "ai" && !formatCoversLeft && !zenMode ? "none" : "ai"));
  };

  const toggleOutlineSidebar = () => {
    if (formatCoversLeft) setFormatPanelOpen(false);
    if (viewMode === "outline") {
      setViewMode("canvas");
      setLeftPanel("outline");
      return;
    }
    setLeftPanel((prev) => (prev === "outline" && !formatCoversLeft ? "none" : "outline"));
  };

  const toggleFormatPanel = () => {
    if (readOnly || viewMode !== "canvas") return;
    setFormatPanelOpen(!formatPanelOpen);
  };

  const openAiChat = useCallback(
    (request: QueuedAiRequest = { type: "focus" }) => {
      if (readOnly) return;
      if (zenMode) setZenMode(false);
      if (formatCoversLeft) setFormatPanelOpen(false);
      setLeftPanel("ai");
      setQueuedAiRequest(request);
    },
    [readOnly, zenMode, setZenMode, formatCoversLeft, setFormatPanelOpen, setLeftPanel],
  );

  const handleRunTopicAiAction = useCallback(
    (topicId: string, action: NodeAiActionKind) => {
      openAiChat({
        type: "prompt",
        prompt: "",
        explicitAction: action,
        topicId,
      });
    },
    [openAiChat],
  );

  const handleCancelConnectRelationship = useCallback(() => setConnectSourceId(null), []);
  const handleOpenEvidence = useCallback(
    (tid: string) => {
      setFormatPanelOpen(false);
      setEvidenceTopicId(tid);
    },
    [setFormatPanelOpen],
  );
  const handleOpenNoteModal = useCallback((tid: string) => {
    setRichEditorModal({ kind: "note", topicId: tid });
  }, []);
  const handleOpenContextMenu = useCallback((topicId: string, pos: { x: number; y: number }) => {
    setContextMenu({ topicId, ...pos });
  }, []);
  const handleOpenAiDefault = useCallback(() => {
    openAiChat();
  }, [openAiChat]);

  const handleCompleteConnectRelationship = useCallback(
    (targetTopicId: string) => {
      if (!connectSourceId || connectSourceId === targetTopicId) {
        setConnectSourceId(null);
        return;
      }
      const deletedSet = new Set(doc.deletedIds);
      dispatch({
        type: "relationship/upsert",
        sheetId: activeSheet.id,
        relationship: {
          id: generateId("rel", deletedSet),
          fromId: connectSourceId,
          toId: targetTopicId,
          title: t.dock.defaultRelationship,
        },
      });
      setConnectSourceId(null);
    },
    [connectSourceId, doc.deletedIds, dispatch, activeSheet.id, t.dock.defaultRelationship],
  );

  const handleSaveNote = useCallback(
    (topicId: string, text: string) => {
      dispatch({ type: "topic/setNote", sheetId: activeSheet.id, topicId, text });
    },
    [dispatch, activeSheet.id],
  );

  const handleSaveEquation = useCallback(
    (topicId: string, latex: string) => {
      dispatch({ type: "topic/setEquation", sheetId: activeSheet.id, topicId, latex });
    },
    [dispatch, activeSheet.id],
  );

  const handleSaveHref = useCallback(
    (topicId: string, href: MindmapTopic["href"] | null) => {
      dispatch({
        type: "topic/setHref",
        sheetId: activeSheet.id,
        topicId,
        href: href ?? undefined,
      });
    },
    [dispatch, activeSheet.id],
  );

  const focusTopicOnCanvas = useCallback(
    (topicId: string) => {
      const node = layout.nodes.get(topicId);
      if (!node) return;
      const rect = viewportRef.current?.getBoundingClientRect();
      const vw = Math.max(320, rect?.width ?? window.innerWidth - 360);
      const vh = Math.max(320, rect?.height ?? window.innerHeight - 80);
      setCamera(computeCenterCameraForBox(node.contentBox, storeApi.getState().camera.scale, vw, vh));
    },
    [layout, storeApi, setCamera],
  );

  const appliedInitialFocusRef = useRef<string | undefined>(undefined);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  useEffect(() => {
    if (!initialFocusTopicId || appliedInitialFocusRef.current === initialFocusTopicId) return;
    const targetSheet = doc.sheets.find((s) => Boolean(findTopicLocation(s, initialFocusTopicId)));
    if (!targetSheet) return;
    appliedInitialFocusRef.current = initialFocusTopicId;
    if (targetSheet.id !== doc.activeSheetId) {
      dispatch({ type: "sheet/switch", sheetId: targetSheet.id });
    }
    selectTopics([initialFocusTopicId]);
    requestAnimationFrame(() => focusTopicOnCanvas(initialFocusTopicId));
  }, [initialFocusTopicId, doc.sheets, doc.activeSheetId, dispatch, selectTopics, focusTopicOnCanvas]);

  // Global editor shortcuts & topmost Escape stack:
  // contextMenu > CommandK > FindReplaceBar > ZenMode (all paused while PitchMode is active)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || pitchMode) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        if (!cmdkOpen && !shouldHandleEditorScopedShortcut(editorRootRef.current)) return;
        e.preventDefault();
        setCmdkOpen((prev) => !prev);
        return;
      }
      if (e.key === "Escape") {
        if (connectSourceId) {
          e.preventDefault();
          setConnectSourceId(null);
          return;
        }
        if (contextMenu) {
          e.preventDefault();
          setContextMenu(null);
          return;
        }
        if (cmdkOpen) return;
        if (findOpen) {
          e.preventDefault();
          setFindOpen(false);
          return;
        }
        if (evidenceTopicId) {
          e.preventDefault();
          setEvidenceTopicId(null);
          return;
        }
      }
      if (!shouldHandleEditorScopedShortcut(editorRootRef.current)) return;
      const action = resolveEditorGlobalShortcut(e, {
        zenMode,
        readOnly,
        viewMode,
        pitchMode,
        hasTopmostOverlay: Boolean(contextMenu || cmdkOpen || findOpen || evidenceTopicId),
      });
      if (!action) return;
      if (action === "exit-zen") {
        setZenMode(false);
        return;
      }
      e.preventDefault();
      if (action === "find") {
        setFindOpen(true);
        setShowReplace(false);
      } else if (action === "replace") {
        setFindOpen(true);
        setShowReplace(true);
      } else if (action === "toggle-ai") {
        toggleAiPanel();
      } else if (action === "toggle-outline") {
        toggleOutlineSidebar();
      } else if (action === "toggle-format") {
        toggleFormatPanel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zenMode, pitchMode, connectSourceId, contextMenu, cmdkOpen, findOpen, evidenceTopicId, formatPanelOpen, formatCoversLeft, canOpenAiPanel, readOnly, viewMode]);

  const showLeftSidebar = !zenMode && leftPanel !== "none" && !(leftPanel === "ai" && !canOpenAiPanel);
  const showAiPanelVisible = showLeftSidebar && leftPanel === "ai" && canOpenAiPanel && !formatCoversLeft;
  const keepAiPanelMounted = canOpenAiPanel && (showAiPanelVisible || aiStreaming.active);
  const showOutlinePanel = showLeftSidebar && leftPanel === "outline";

  return (
    <div
      ref={editorRootRef}
      data-loomind-editor-root=""
      data-editor-theme={isDark ? "dark" : "light"}
      className="lm-editor-theme relative flex h-full w-full flex-col overflow-hidden overscroll-none touch-manipulation bg-[var(--lm-bg-canvas)] text-[var(--lm-text-primary)] font-sans"
    >
      <TopToolbar
        isDark={isDark}
        accountControl={accountControl}
        leftPanel={showLeftSidebar && !formatCoversLeft ? leftPanel : "none"}
        readOnly={readOnly}
        onToggleAi={canOpenAiPanel ? toggleAiPanel : undefined}
        onToggleOutlineSidebar={toggleOutlineSidebar}
        onToggleFormat={toggleFormatPanel}
        onOpenImport={readOnly ? undefined : () => setFileAction("import")}
        onOpenExport={() => setFileAction("export")}
      />

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {(showLeftSidebar || keepAiPanelMounted) && (
          <aside
            data-mobile-sheet={leftPanel === "ai" ? mobileAiSheetHeight : undefined}
            className={`absolute left-0 z-40 ${!showLeftSidebar || formatCoversLeft ? "hidden" : "flex"} w-[340px] max-w-full shrink-0 flex-col border-r border-[var(--lm-border-subtle)] bg-[var(--lm-bg-sidebar)] text-[12.5px] text-[var(--lm-text-primary)] shadow-2xl md:static md:inset-y-0 md:h-full md:shadow-none ${
              leftPanel === "ai"
                ? mobileAiSheetHeight === "half"
                  ? "max-md:inset-x-0 max-md:bottom-0 max-md:top-auto max-md:h-[52dvh] max-md:w-full max-md:rounded-t-2xl max-md:border-r-0 max-md:border-t"
                  : "max-md:inset-0 max-md:h-full max-md:w-full max-md:border-r-0"
                : "inset-y-0 max-md:w-full max-md:border-r-0"
            }`}
            aria-label={leftPanel === "ai" ? t.aiChat.ariaLabel : t.outliner.title}
          >
            {keepAiPanelMounted && (
              <div className={showAiPanelVisible ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <EditorErrorBoundary label={t.aiChat.ariaLabel}>
                  <AiChatPanel
                    open={showAiPanelVisible}
                    embedded
                    isDark={isDark}
                    layout={layout}
                    queuedRequest={queuedAiRequest}
                    seedTitle={activeSheet.rootTopic.id === initialRootId.current ? aiSeedTitle : undefined}
                    aiRuntime={aiRuntime}
                    chatPersistence={chatPersistence}
                    readOnly={readOnly}
                    mobileSheetHeight={mobileAiSheetHeight}
                    onToggleMobileSheetHeight={() =>
                      setMobileAiSheetHeight((prev) => (prev === "half" ? "full" : "half"))
                    }
                    onAiStreamingChange={setAiStreaming}
                    onFocusTopic={focusTopicOnCanvas}
                    onConsumeQueuedRequest={() => setQueuedAiRequest(undefined)}
                    onMessagesChange={handleAiMessagesChange}
                    pendingProposals={pendingProposals}
                    onAddProposals={handleAddProposals}
                    onAcceptProposal={handleAcceptProposal}
                    onRejectProposal={handleRejectProposal}
                    onClose={() => setLeftPanel("none")}
                  />
                </EditorErrorBoundary>
              </div>
            )}
            {showOutlinePanel && (
              <EditorErrorBoundary label={t.outliner.title}>
                <LazyOutlinerView
                  variant="sidebar"
                  isDark={isDark}
                  readOnly={readOnly}
                  onSelectTopic={focusTopicOnCanvas}
                  onClose={() => setLeftPanel("none")}
                  onExpandFullscreen={() => {
                    setLeftPanel("none");
                    setFormatPanelOpen(false);
                    setViewMode("outline");
                  }}
                />
              </EditorErrorBoundary>
            )}
          </aside>
        )}

        <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {viewMode === "canvas" ? (
            <>
              <EditorErrorBoundary>
                <HybridCanvas
                  editorRootRef={editorRootRef}
                  viewportRef={viewportRef}
                  appearance={chromeTheme}
                  layout={layout}
                  getDragLayout={placeLayout}
                  readOnly={readOnly}
                  remotePeers={remotePeers}
                  searchMatchedIds={searchMatchedIds}
                  activeSearchMatchId={activeSearchMatchId}
                  pendingProposals={pendingProposals}
                  onAcceptProposal={handleAcceptProposal}
                  onRejectProposal={handleRejectProposal}
                  onAcceptAllProposals={handleAcceptAllProposals}
                  onRejectAllProposals={handleRejectAllProposals}
                  aiStreaming={aiStreaming}
                  connectSourceId={connectSourceId}
                  onCompleteConnectRelationship={handleCompleteConnectRelationship}
                  onCancelConnectRelationship={handleCancelConnectRelationship}
                  onFocusTopic={focusTopicOnCanvas}
                  onOpenEvidence={handleOpenEvidence}
                  onOpenNote={readOnly ? undefined : handleOpenNoteModal}
                  onRunTopicAiAction={readOnly ? undefined : handleRunTopicAiAction}
                  onNavigateCrossMapHref={onNavigateCrossMapHref}
                  onOpenContextMenu={handleOpenContextMenu}
                  onOpenAi={handleOpenAiDefault}
                />
              </EditorErrorBoundary>
              <FindReplaceBar
                open={findOpen}
                showReplace={showReplace}
                isDark={isDark}
                readOnly={readOnly}
                query={findQuery}
                replacement={replaceText}
                caseSensitive={findCaseSensitive}
                matches={searchMatches}
                activeIndex={findActiveIndex}
                onQueryChange={setFindQuery}
                onReplacementChange={setReplaceText}
                onToggleCaseSensitive={() => setFindCaseSensitive((v) => !v)}
                onToggleShowReplace={() => setShowReplace((v) => !v)}
                onActiveIndexChange={setFindActiveIndex}
                onFocusTopic={focusTopicOnCanvas}
                onClose={() => setFindOpen(false)}
              />
              {!readOnly && (
                <CanvasDock
                  isDark={isDark}
                  onStartConnectRelationship={(tid) => setConnectSourceId(tid)}
                  onOpenNoteEditor={(tid) => setRichEditorModal({ kind: "note", topicId: tid })}
                  onOpenEquationEditor={(tid) => setRichEditorModal({ kind: "equation", topicId: tid })}
                  onOpenHyperlinkEditor={(tid) => setRichEditorModal({ kind: "hyperlink", topicId: tid })}
                />
              )}
              <Minimap layout={layout} appearance={chromeTheme} viewportRef={viewportRef} />
              {!zenMode && <ShortcutsHelp isDark={isDark} />}
            </>
          ) : (
            <EditorErrorBoundary label={t.outliner.fullTitle}>
              <LazyOutlinerView variant="full" isDark={isDark} readOnly={readOnly} />
            </EditorErrorBoundary>
          )}
        </div>

        {!readOnly && viewMode === "canvas" && <FormatPanel isDark={isDark} />}
      </div>

      <SheetBar layout={layout} isDark={isDark} viewportRef={viewportRef} readOnly={readOnly} />

      <ContextMenu
        menu={contextMenu}
        onDetach={(topicId) => {
          const sheetLayout = drillRootId ? engineRef.current!.compute(doc, activeSheet.id, { appearance: chromeTheme }) : layout;
          const box = sheetLayout.nodes.get(topicId)?.box;
          if (box) dispatch({ type: "topic/detachToFloating", sheetId: activeSheet.id, topicId, pos: { x: box.x, y: box.y } });
        }}
        isDark={isDark}
        readOnly={readOnly}
        onClose={() => setContextMenu(null)}
        onOpenAiForTopic={readOnly ? undefined : (topicId) => openAiChat({ type: "focus", topicId })}
        onRunAiActionForTopic={readOnly ? undefined : handleRunTopicAiAction}
        onEditNote={readOnly ? undefined : (topicId) => setRichEditorModal({ kind: "note", topicId })}
        onEditHyperlink={readOnly ? undefined : (topicId) => setRichEditorModal({ kind: "hyperlink", topicId })}
        onStartConnectRelationship={readOnly ? undefined : (topicId) => setConnectSourceId(topicId)}
      />
      {!readOnly && (
        <TopicRichEditorDialog
          state={richEditorModal}
          sheet={activeSheet}
          isDark={isDark}
          onSaveNote={handleSaveNote}
          onSaveEquation={handleSaveEquation}
          onSaveHref={handleSaveHref}
          onClose={() => setRichEditorModal(null)}
        />
      )}
      {fileAction === "import" && !readOnly && (
        <EditorErrorBoundary>
          <Suspense fallback={null}>
            <LazyImportModal isDark={isDark} onClose={() => setFileAction(null)} />
          </Suspense>
        </EditorErrorBoundary>
      )}
      {fileAction === "export" && (
        <EditorErrorBoundary>
          <Suspense fallback={null}>
            <LazyExportModal isDark={isDark} layout={exportLayout} onClose={() => setFileAction(null)} />
          </Suspense>
        </EditorErrorBoundary>
      )}
      {cmdkOpen && (
        <EditorErrorBoundary>
          <Suspense fallback={null}>
            <LazyCommandK
              open={cmdkOpen}
              isDark={isDark}
              readOnly={readOnly}
              onOpenChange={setCmdkOpen}
              layout={layout}
              editorRootRef={editorRootRef}
              viewportRef={viewportRef}
              onOpenFind={() => {
                setFindOpen(true);
                setShowReplace(!readOnly);
              }}
              onOpenAi={readOnly ? undefined : (prompt) => openAiChat(prompt ? { type: "prompt", prompt } : undefined)}
            />
          </Suspense>
        </EditorErrorBoundary>
      )}
      {pitchMode && (
        <EditorErrorBoundary label={t.toolbar.pitchTitle}>
          <Suspense fallback={null}>
            <LazyPitchOverlay
              appearance={chromeTheme}
              readOnly={readOnly}
              aiRuntime={aiRuntime}
              sourcePassages={pitchSourceContext.sourcePassages}
              researchContextNotes={pitchSourceContext.researchContextNotes}
              onJumpToTopic={(topicId) => {
                selectTopics([topicId]);
                requestAnimationFrame(() => focusTopicOnCanvas(topicId));
              }}
            />
          </Suspense>
        </EditorErrorBoundary>
      )}
      <EvidenceDrawer
        topic={evidenceTopic}
        isDark={isDark}
        readOnly={readOnly}
        onMarkOrigin={handleMarkEvidenceOrigin}
        onClose={() => setEvidenceTopicId(null)}
      />
      {lastRejection && (
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-none absolute bottom-12 left-1/2 z-50 -translate-x-1/2 rounded-lg border px-3.5 py-2 text-xs font-medium shadow-lg backdrop-blur ${
            isDark
              ? "border-amber-500/40 bg-amber-950/90 text-amber-100"
              : "border-amber-300/60 bg-amber-50/95 text-amber-950"
          }`}
        >
          {t.rejections[lastRejection.code] ?? lastRejection.message}
        </div>
      )}
    </div>
  );
};

export const MindmapEditor: React.FC<MindmapEditorProps> = ({
  initialDoc,
  adapter,
  onDocumentChange,
  accountControl,
  chromeTheme,
  sidebar,
  initialFormatPanelOpen = false,
  initialLeftPanel,
  leftPanel,
  onLeftPanelChange,
  initialAiPrompt,
  initialAiPayload,
  aiSeedTitle,
  initialRightPanel,
  readOnly = false,
  locale,
  aiRuntime,
  chatPersistence,
  onAiMessagesChange,
  remotePeers,
  onSelectionChange,
  initialFocusTopicId,
  onNavigateCrossMapHref,
}) => {
  useEffect(() => {
    if (locale) setLocale(locale);
  }, [locale]);

  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const storeRef = useRef<StoreApi<MindmapStoreState> | null>(null);
  if (!storeRef.current) {
    const guarded = createReadOnlyGuardAdapter(
      adapter ?? initialDoc ?? getTemplate("blank-organic").create(),
      () => readOnlyRef.current,
    );
    storeRef.current = createMindmapStore(guarded);
    storeRef.current.getState().setFormatPanelOpen(readOnly ? false : initialFormatPanelOpen);
  }

  useEffect(() => {
    if (!storeRef.current) return;
    if (readOnly) {
      storeRef.current.getState().setEditingTopicId(null);
      storeRef.current.setState({ canUndo: false, canRedo: false });
    } else {
      const a = storeRef.current.getState().adapter;
      storeRef.current.setState({ canUndo: a.canUndo(), canRedo: a.canRedo() });
    }
  }, [readOnly]);

  useEffect(() => {
    if (!onDocumentChange || !storeRef.current) return;
    let prevDoc = storeRef.current.getState().doc;
    return storeRef.current.subscribe((state) => {
      if (state.doc !== prevDoc) {
        prevDoc = state.doc;
        onDocumentChange(state.doc);
      }
    });
  }, [onDocumentChange]);

  useEffect(() => {
    if (!onSelectionChange || !storeRef.current) return;
    let prevSel = storeRef.current.getState().selectedTopicIds;
    return storeRef.current.subscribe((state) => {
      if (state.selectedTopicIds !== prevSel) {
        prevSel = state.selectedTopicIds;
        onSelectionChange(state.selectedTopicIds);
      }
    });
  }, [onSelectionChange]);

  return (
    <MindmapStoreContext.Provider value={storeRef.current}>
      {sidebar}
      <MindmapEditorInner
        accountControl={accountControl}
        chromeTheme={chromeTheme}
        initialLeftPanel={initialLeftPanel}
        leftPanel={leftPanel}
        onLeftPanelChange={onLeftPanelChange}
        initialAiPrompt={initialAiPrompt}
        initialAiPayload={initialAiPayload}
        aiSeedTitle={aiSeedTitle ?? initialAiPayload?.prompt ?? initialAiPrompt}
        initialRightPanel={initialRightPanel}
        readOnly={readOnly}
        aiRuntime={aiRuntime}
        chatPersistence={chatPersistence}
        onAiMessagesChange={onAiMessagesChange}
        remotePeers={remotePeers}
        initialFocusTopicId={initialFocusTopicId}
        onNavigateCrossMapHref={onNavigateCrossMapHref}
      />
    </MindmapStoreContext.Provider>
  );
};
