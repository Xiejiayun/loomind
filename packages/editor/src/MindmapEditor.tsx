import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StoreApi } from "zustand";
import {
  createMindmapStore,
  collectAllTopics,
  createTopicEvidenceBinding,
  getTopicEvidenceState,
  findTopicLocation,
  generateId,
  applyThemePatch,
  getThemePalette,
  getTemplate,
  LayoutEngine,
  setLocale,
  type Locale,
  type DeliverableSnapshot,
  type MindmapDocument,
  type MindmapStoreState,
  type MindmapTopic,
  type PeerPresence,
  type SyncAdapter,
} from "@loomind/core";
import {
  refreshAiProposalStatuses,
  type ApplyAiProposalsReport,
  type AiProposalItem,
  type NodeAiActionKind,
} from "@loomind/ai";
import { DomTextMeasurer } from "./canvas/DomMeasurer.js";
import { createLayoutPreparer } from "./canvas/prepared-layout.js";
import { computeCenterCameraForBox } from "./canvas/viewport-camera.js";
import type { AiChatMessage, AiChatPersistence, AiSourceTaskPersistence, AiSourceTaskSession, DecisionTaskEvent, EditorAiRuntime, InitialAiPayload } from "./ai-runtime.js";
import { emitDecisionProposalAcceptance, emitDecisionProposalEvents, emitDecisionTaskEvent } from "./decision-task-events.js";
import { acceptAiProposalsWithRecovery, type AiProposalRecoveryPersistence, type AiProposalRecoveryRecord } from "./proposal-recovery.js";
import { ProposalRecoveryDialog } from "./chrome/ProposalRecoveryDialog.js";
import { showsIllustrations, useArtworkStatus } from "./ArtworkStatus.js";
import { HybridCanvas } from "./canvas/HybridCanvas.js";
import { Minimap } from "./canvas/Minimap.js";
import { collectMapPitchContext, filterProposalSelectedChildren, type MapPitchSourceContext } from "./chrome/ai-intent-helpers.js";
import type { AiChatPanelProps, QueuedAiRequest } from "./chrome/AiChatPanel.js";
import { AiPanelHeader } from "./chrome/AiPanelHeader.js";
import { CanvasDock } from "./chrome/CanvasDock.js";
import { ContextMenu } from "./chrome/ContextMenu.js";
import { EvidenceDrawer } from "./chrome/EvidenceDrawer.js";
import { FileDialog } from "./chrome/FileDialog.js";
import { VideoPreviewPlayer, type VideoPreviewTarget } from "./chrome/VideoPreviewPlayer.js";
import { captureDecisionBriefSnapshot, type SavedDocumentRevisionResolver } from "./chrome/decision-brief-snapshot.js";
import { resolveEditorGlobalShortcut } from "./chrome/editor-shortcuts.js";
import { findAncestorTopicIds, findTopicsInSheet } from "./chrome/find-replace.js";
import { FindReplaceBar } from "./chrome/FindReplaceBar.js";
import { isImeComposingEvent } from "./chrome/input-guards.js";
import { resolveInitialLeftPanel, type LeftPanelMode } from "./chrome/left-panel.js";
import { SheetBar } from "./chrome/SheetBar.js";
import { ShortcutsHelp } from "./chrome/ShortcutsHelp.js";
import type { TopicInlineEditorModalState, TopicRichEditorDialogProps } from "./chrome/TopicRichEditorDialog.js";
import { TopToolbar } from "./chrome/TopToolbar.js";
import { CanvasViewportContext, InlineEditWarningContext, MindmapStoreContext, useMindmapStore, useMindmapStoreApi } from "./context.js";
import { EditorErrorBoundary } from "./EditorErrorBoundary.js";
import { useEditorI18n } from "./i18n.js";
import { createRetryableLazy } from "./lazy-component.js";
import type { OutlinerViewProps } from "./outline/OutlinerView.js";
import { createReadOnlyGuardAdapter } from "./readonly-adapter.js";

const LazyAiChatPanel: React.FC<AiChatPanelProps> = createRetryableLazy(
  () => import("./chrome/AiChatPanel.js").then(({ AiChatPanel }) => AiChatPanel),
  { displayName: "LazyAiChatPanel" },
);
const LazyFormatPanel = createRetryableLazy(
  () => import("./chrome/FormatPanel.js").then(({ FormatPanel }) => FormatPanel),
  { displayName: "LazyFormatPanel" },
);
const LazyThemeStudio = createRetryableLazy(
  () => import("./chrome/ThemeStudio.js").then(({ ThemeStudio }) => ThemeStudio),
  { displayName: "LazyThemeStudio" },
);
const LazyTopicRichEditorDialog: React.FC<TopicRichEditorDialogProps> = createRetryableLazy(
  () => import("./chrome/TopicRichEditorDialog.js").then(({ TopicRichEditorDialog }) => TopicRichEditorDialog),
  { displayName: "LazyTopicRichEditorDialog" },
);
const EMPTY_PITCH_SOURCE_CONTEXT: MapPitchSourceContext = {
  sourcePassages: undefined,
  researchContextNotes: undefined,
};

const LazyCommandK = createRetryableLazy(
  () => import("./chrome/CommandK.js").then(({ CommandK }) => CommandK),
  { displayName: "LazyCommandK" },
);
const LazyExportModal = createRetryableLazy(
  () => import("./chrome/ExportModal.js").then(({ ExportModal }) => ExportModal),
  { displayName: "LazyExportModal" },
);
const LazyDecisionBriefModal = createRetryableLazy(
  () => import("./chrome/DecisionBriefModal.js").then(({ DecisionBriefModal }) => DecisionBriefModal),
  { displayName: "LazyDecisionBriefModal" },
);
const LazyImportModal = createRetryableLazy(
  () => import("./chrome/ImportModal.js").then(({ ImportModal }) => ImportModal),
  { displayName: "LazyImportModal" },
);
const LazyPitchOverlay = createRetryableLazy(
  () => import("./pitch/PitchOverlay.js").then(({ PitchOverlay }) => PitchOverlay),
  { displayName: "LazyPitchOverlay" },
);
const LazyOutlinerView: React.FC<OutlinerViewProps> = createRetryableLazy(
  () => import("./outline/OutlinerView.js").then(({ OutlinerView }) => OutlinerView),
  { displayName: "LazyOutlinerView" },
);

const COMPACT_EDITOR_BREAKPOINT_PX = 768;
const CANVAS_DOCK_INSET = 76;
const compactEditorQuery = "(width < 48rem)";

function readCompactViewport(): boolean {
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

function initialAiRequest(prompt?: string, payload?: InitialAiPayload): QueuedAiRequest | undefined {
  if (payload) return { type: "prompt", prompt: payload.prompt, payload };
  return prompt ? { type: "prompt", prompt } : undefined;
}

function applyProposalOutcomes(items: AiProposalItem[], report: ApplyAiProposalsReport): AiProposalItem[] {
  const outcomes = new Map(report.outcomes.map((outcome) => [outcome.id, outcome]));
  return items.map((item) => {
    const outcome = outcomes.get(item.id);
    return outcome ? { ...item, status: outcome.status, reviewReason: outcome.reason, acceptedState: outcome.appliedState } : item;
  });
}

export interface MindmapEditorProps {
  mapId?: string;
  initialDecisionBriefOpen?: boolean;
  /** Return a revision only when it is known to contain this exact document; never save here. */
  getSavedDocumentRevision?: SavedDocumentRevisionResolver;
  onDecisionTaskEvent?: (event: DecisionTaskEvent) => void;
  proposalRecoveryPersistence?: AiProposalRecoveryPersistence;
  initialDoc?: MindmapDocument;
  adapter?: SyncAdapter;
  onDocumentChange?: (doc: MindmapDocument) => void;
  warnOnUncommittedEdits?: boolean;
  accountControl?: React.ReactNode;
  chromeTheme?: "dark" | "light";
  sidebar?: React.ReactNode;
  initialFormatPanelOpen?: boolean;
  initialLeftPanel?: LeftPanelMode;
  leftPanel?: LeftPanelMode;
  onLeftPanelChange?: (panel: LeftPanelMode) => void;
  initialAiPrompt?: string;
  initialAiPayload?: InitialAiPayload;
  onInitialAiRequestConsumed?: () => void;
  aiSeedTitle?: string;
  initialRightPanel?: "none" | "ai" | "format";
  readOnly?: boolean;
  locale?: Locale;
  aiRuntime?: EditorAiRuntime;
  aiHandoff?: React.ReactElement;
  chatPersistence?: AiChatPersistence;
  sourceTaskPersistence?: AiSourceTaskPersistence;
  onRequestSourceTask?: () => Promise<AiSourceTaskSession | null>;
  onAiMessagesChange?: (messages: AiChatMessage[]) => void;
  remotePeers?: PeerPresence[];
  onSelectionChange?: (topicIds: string[]) => void;
  onViewportChange?: (viewport: { x: number; y: number; scale: number; sheetId: string }) => void;
  externalCameraTarget?: { x: number; y: number; scale: number; sheetId?: string; nonce: number } | null;
  focusTopicRequest?: { topicId: string; sheetId?: string; nonce: number } | null;
  onAiStreamingActiveChange?: (active: boolean) => void;
  initialFocusTopicId?: string;
  onNavigateCrossMapHref?: (mapId: string, topicId: string) => void;
  /** Opt-in floating YouTube video preview player (default false for external SDK hosts). */
  enableVideoPreview?: boolean;
}

const MindmapEditorInner: React.FC<
  Pick<
    MindmapEditorProps,
    | "mapId"
    | "initialDecisionBriefOpen"
    | "getSavedDocumentRevision"
    | "onDecisionTaskEvent"
    | "proposalRecoveryPersistence"
    | "accountControl"
    | "chromeTheme"
    | "initialLeftPanel"
    | "leftPanel"
    | "onLeftPanelChange"
    | "initialAiPrompt"
    | "initialAiPayload"
    | "onInitialAiRequestConsumed"
    | "aiSeedTitle"
    | "initialRightPanel"
    | "readOnly"
    | "aiRuntime"
    | "aiHandoff"
    | "chatPersistence"
    | "sourceTaskPersistence"
    | "onRequestSourceTask"
    | "onAiMessagesChange"
    | "remotePeers"
    | "onViewportChange"
    | "externalCameraTarget"
    | "focusTopicRequest"
    | "onAiStreamingActiveChange"
    | "initialFocusTopicId"
    | "onNavigateCrossMapHref"
    | "enableVideoPreview"
  >
> = ({
  mapId,
  initialDecisionBriefOpen,
  getSavedDocumentRevision,
  onDecisionTaskEvent,
  proposalRecoveryPersistence,
  accountControl,
  chromeTheme,
  initialLeftPanel,
  leftPanel: controlledLeftPanel,
  onLeftPanelChange,
  initialAiPrompt,
  initialAiPayload,
  onInitialAiRequestConsumed,
  aiSeedTitle,
  initialRightPanel,
  readOnly = false,
  aiRuntime,
  aiHandoff,
  chatPersistence,
  sourceTaskPersistence,
  onRequestSourceTask,
  onAiMessagesChange,
  remotePeers,
  onViewportChange,
  externalCameraTarget,
  focusTopicRequest,
  onAiStreamingActiveChange,
  initialFocusTopicId,
  onNavigateCrossMapHref,
  enableVideoPreview = false,
}) => {
  const storeApi = useMindmapStoreApi();
  const doc = useMindmapStore((s) => s.doc);
  const [sourceSession, setSourceSession] = useState<AiSourceTaskSession | null>(() => initialAiPayload?.sourceTask && initialAiPayload.sourcePassages
    ? { task: initialAiPayload.sourceTask, sourcePassages: initialAiPayload.sourcePassages, prompt: initialAiPayload.prompt } : null);
  const [sourceLoading, setSourceLoading] = useState(Boolean(sourceTaskPersistence));
  const [sourceError, setSourceError] = useState(false);
  useEffect(() => {
    if (!sourceTaskPersistence) return;
    let active = true;
    setSourceLoading(true);
    void sourceTaskPersistence.load().then((session) => {
      if (active) { setSourceSession(session); setSourceError(false); }
    }).catch(() => { if (active) setSourceError(true); }).finally(() => { if (active) setSourceLoading(false); });
    return () => { active = false; };
  }, [sourceTaskPersistence]);
  const changeSourceSession = useCallback((session: AiSourceTaskSession, replaceScope = false) => {
    const state = storeApi.getState();
    const currentDocument = state.adapter.getDocument();
    const sheet = currentDocument.sheets.find((candidate) => candidate.id === currentDocument.activeSheetId);
    if (!replaceScope && sheet?.sourceTask && (sheet.sourceTask.taskId !== session.task.taskId ||
        sheet.sourceTask.selectionHash !== session.task.selectionHash || sheet.sourceTask.mode !== session.task.mode)) {
      setSourceError(true);
      return;
    }
    if (sheet && (sheet.sourceTask?.taskId !== session.task.taskId || sheet.sourceTask.selectionHash !== session.task.selectionHash || sheet.sourceTask.mode !== session.task.mode)) {
      const rejected = state.adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: sheet.id, sourceTask: {
        version: 1, taskId: session.task.taskId, selectionHash: session.task.selectionHash, mode: session.task.mode,
      } });
      if (rejected) { setSourceError(true); return; }
    }
    setSourceSession(session);
    setSourceError(false);
    if (sourceTaskPersistence) void sourceTaskPersistence.save(session).catch(() => setSourceError(true));
  }, [sourceTaskPersistence, storeApi]);
  const dispatch = useMindmapStore((s) => s.dispatch);
  const dirtyTopicIds = useMindmapStore((s) => s.dirtyTopicIds);
  const drillRootId = useMindmapStore((s) => s.drillRootId);
  const viewMode = useMindmapStore((s) => s.viewMode);
  const setViewMode = useMindmapStore((s) => s.setViewMode);
  const setCamera = useMindmapStore((s) => s.setCamera);
  const multipleTopics = useMindmapStore((state) => state.selectedTopicIds.length > 1);
  const zenMode = useMindmapStore((s) => s.zenMode);
  const setZenMode = useMindmapStore((s) => s.setZenMode);
  const pitchMode = useMindmapStore((s) => s.pitchMode);
  const setPitchMode = useMindmapStore((s) => s.setPitchMode);
  const formatPanelOpen = useMindmapStore((s) => s.formatPanelOpen);
  const setFormatPanelOpen = useMindmapStore((s) => s.setFormatPanelOpen);
  const [compactViewport, setCompactViewport] = useState(readCompactViewport);
  const [compactContainer, setCompactContainer] = useState<boolean>();
  const formatCoversLeft = (compactContainer ?? compactViewport) && formatPanelOpen;
  const lastRejection = useMindmapStore((s) => s.lastRejection);
  const clearRejection = useMindmapStore((s) => s.clearRejection);
  const { locale, t } = useEditorI18n();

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

  const handoffActive = Boolean(aiHandoff);
  const canRunAiActions = !readOnly && !handoffActive;
  const [queuedAiRequest, setQueuedAiRequest] = useState<QueuedAiRequest | undefined>(() =>
    handoffActive ? undefined : initialAiRequest(initialAiPrompt, initialAiPayload),
  );
  const [aiStreaming, setAiStreaming] = useState<{ active: boolean; mode: "full" | "branch" | null }>({
    active: false,
    mode: null,
  });
  const handleAiStreamingChange = useCallback(
    (next: { active: boolean; mode: "full" | "branch" | null }) => {
      setAiStreaming((prev) =>
        prev.active === next.active && prev.mode === next.mode ? prev : next,
      );
    },
    [],
  );
  useEffect(() => {
    onAiStreamingActiveChange?.(aiStreaming.active);
  }, [aiStreaming.active, onAiStreamingActiveChange]);
  const [mobileAiSheetHeight, setMobileAiSheetHeight] = useState<"half" | "full">("half");
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [richEditorModal, setRichEditorModal] = useState<TopicInlineEditorModalState | null>(null);
  const [videoPreview, setVideoPreview] = useState<VideoPreviewTarget | null>(null);
  const videoOpenerRef = useRef<HTMLElement | null>(null);
  const videoNonceRef = useRef(0);
  const handlePlayVideo = useCallback(
    (video: { videoId: string; startSeconds: number; title?: string; topicId?: string }, opener?: HTMLElement | null) => {
      if (!enableVideoPreview) return;
      videoOpenerRef.current = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      videoNonceRef.current += 1;
      setVideoPreview({
        videoId: video.videoId,
        startSeconds: video.startSeconds,
        title: video.title,
        topicId: video.topicId,
        nonce: videoNonceRef.current,
      });
    },
    [enableVideoPreview],
  );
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
    if (handoffActive) setQueuedAiRequest(undefined);
    if (!aiPromptChanged && !leftChanged && !rightChanged) {
      return;
    }
    initialPanelPropsRef.current = { initialAiPrompt, initialAiPayload, initialLeftPanel, initialRightPanel };
    const request = aiPromptChanged && !readOnly ? initialAiRequest(initialAiPrompt, initialAiPayload) : undefined;
    if (request && !handoffActive) setQueuedAiRequest(request);
    if (readOnly || isLeftPanelControlled) return;
    if (request) {
      setLeftPanel("ai");
    } else if (leftChanged && initialLeftPanel !== undefined) {
      setLeftPanel(initialLeftPanel);
    } else if (rightChanged) {
      if (initialRightPanel === "ai") setLeftPanel("ai");
      else if (initialRightPanel === "none") setLeftPanel("none");
    }
  }, [initialAiPrompt, initialAiPayload, initialLeftPanel, initialRightPanel, readOnly, handoffActive, isLeftPanelControlled, setLeftPanel]);

  const [findOpen, setFindOpen] = useState(false);
  useEffect(() => {
    if (viewMode === "outline") {
      setFindOpen(false);
      setFormatPanelOpen(false);
      setLeftPanel((prev) => (prev === "outline" ? "none" : prev));
    }
  }, [viewMode, setFormatPanelOpen, setLeftPanel]);

  const activeSheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const initialRootId = useRef(activeSheet.rootTopic.id);
  const activeTheme = useMemo(() => applyThemePatch(doc.theme, activeSheet.theme), [doc.theme, activeSheet.theme]);
  const isDark = chromeTheme ? chromeTheme === "dark" : getThemePalette(activeTheme).isDark;
  const artworkStatus = useArtworkStatus(showsIllustrations(activeTheme));
  const hideArtwork = Boolean(artworkStatus);
  const layoutDoc = useMemo(() => hideArtwork ? {
    ...doc,
    sheets: doc.sheets.map(sheet => sheet === activeSheet ? { ...sheet, theme: { ...sheet.theme, showIllustrations: false } } : sheet),
  } : doc, [doc, activeSheet, hideArtwork]);

  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [studio, setStudio] = useState<{ artTopicId?: string } | null>(null);
  const openThemeStudio = useCallback(() => setStudio({}), []);
  const openArtwork = useCallback((artTopicId: string) => setStudio({ artTopicId }), []);
  const closeStudio = useCallback(() => setStudio(null), []);
  const [fileAction, setFileAction] = useState<"import" | "export" | null>(null);
  const [deliverySnapshot, setDeliverySnapshot] = useState<DeliverableSnapshot | null>(() => initialDecisionBriefOpen
    ? captureDecisionBriefSnapshot(doc, { mapId }, getSavedDocumentRevision) : null);
  const [showReplace, setShowReplace] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findTargetId, setFindTargetId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ topicId: string; x: number; y: number } | null>(
    null,
  );
  const [pendingProposals, setPendingProposals] = useState<AiProposalItem[]>([]);
  const [proposalRecovery, setProposalRecovery] = useState<AiProposalRecoveryRecord[]>([]);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoveryLoading, setRecoveryLoading] = useState(Boolean(proposalRecoveryPersistence));
  const [recoveryReady, setRecoveryReady] = useState(!proposalRecoveryPersistence);
  const [proposalBusy, setProposalBusy] = useState(false);
  const proposalBusyRef = useRef(false);
  const recoveryScopeRef = useRef(proposalRecoveryPersistence);
  recoveryScopeRef.current = proposalRecoveryPersistence;
  const proposalActiveRef = useRef(true);
  const proposalReadOnlyRef = useRef(readOnly);
  proposalReadOnlyRef.current = readOnly;
  useEffect(() => { proposalActiveRef.current = true; return () => { proposalActiveRef.current = false; }; }, []);
  const reloadProposalRecovery = useCallback(async () => {
    if (!proposalRecoveryPersistence) return;
    setRecoveryLoading(true);
    setRecoveryReady(false);
    try {
      const records = await proposalRecoveryPersistence.load();
      if (proposalActiveRef.current && recoveryScopeRef.current === proposalRecoveryPersistence) {
        setProposalRecovery(records);
        setRecoveryError(null);
        setRecoveryReady(true);
      }
    } catch {
      if (proposalActiveRef.current && recoveryScopeRef.current === proposalRecoveryPersistence) setRecoveryError(t.proposalRecovery.unavailable);
    } finally {
      if (proposalActiveRef.current && recoveryScopeRef.current === proposalRecoveryPersistence) setRecoveryLoading(false);
    }
  }, [proposalRecoveryPersistence, t.proposalRecovery.unavailable]);
  useEffect(() => {
    setProposalRecovery([]);
    setRecoveryError(null);
    setRecoveryReady(!proposalRecoveryPersistence);
    if (proposalRecoveryPersistence) void reloadProposalRecovery();
  }, [proposalRecoveryPersistence, reloadProposalRecovery]);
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
    () =>
      pitchMode
        ? collectMapPitchContext(aiMessages, initialAiPayload?.sourcePassages)
        : EMPTY_PITCH_SOURCE_CONTEXT,
    [pitchMode, aiMessages, initialAiPayload?.sourcePassages],
  );

  const [evidenceTopicId, setEvidenceTopicId] = useState<string | null>(null);
  const adapter = useMindmapStore((s) => s.adapter);
  const evidenceTopic = evidenceTopicId ? findTopicLocation(activeSheet, evidenceTopicId)?.topic ?? null : null;
  const evidenceState = useMemo(() => evidenceTopic ? getTopicEvidenceState(activeSheet, evidenceTopic.id) : undefined, [activeSheet, evidenceTopic]);
  const hasEvidenceTopics = useMemo(() => {
    for (const topic of collectAllTopics(activeSheet).values()) {
      if (topic.provenance?.evidenceBinding?.sources?.length) return true;
    }
    return false;
  }, [activeSheet]);
  const sourceTaskRestoreRequired = useMemo(() => {
    const marker = activeSheet.sourceTask;
    if (marker) return !sourceSession || marker.taskId !== sourceSession.task.taskId ||
      marker.selectionHash !== sourceSession.task.selectionHash || marker.mode !== sourceSession.task.mode;
    return !sourceSession && (aiMessages.some((message) => message.sourceTaskId) || hasEvidenceTopics);
  }, [activeSheet.sourceTask, aiMessages, hasEvidenceTopics, sourceSession]);

  const handleAddProposals = useCallback((items: AiProposalItem[]) => {
    setPendingProposals((prev) => {
      const known = new Set(prev.map((item) => item.id));
      const incoming = items.filter((item) => !known.has(item.id));
      if (!incoming.length) return prev;
      const next = [...prev, ...refreshAiProposalStatuses(adapter.getDocument(), incoming)];
      pendingProposalsRef.current = next;
      return next;
    });
  }, [adapter]);

  const acceptProposals = useCallback(async (items: AiProposalItem[], partial = false) => {
    if (readOnly || proposalBusyRef.current || !items.length) return;
    if (proposalRecoveryPersistence && !recoveryReady) { setRecoveryOpen(true); return; }
    proposalBusyRef.current = true;
    setProposalBusy(true);
    setRecoveryError(null);
    try {
      const { report, record } = await acceptAiProposalsWithRecovery(adapter, items, proposalRecoveryPersistence, {
        locale, isActive: () => proposalActiveRef.current && !proposalReadOnlyRef.current && recoveryScopeRef.current === proposalRecoveryPersistence,
      });
      if (record) setProposalRecovery((previous) => [record, ...previous]);
      if (report.recoveryRequired) { setRecoveryError(t.proposalRecovery.failedApply); setRecoveryOpen(true); }
      const next = applyProposalOutcomes(pendingProposalsRef.current, report);
      pendingProposalsRef.current = next;
      setPendingProposals(next);
      emitDecisionProposalAcceptance(onDecisionTaskEvent, items, report.outcomes, partial);
    } catch (error) {
      if (proposalActiveRef.current && recoveryScopeRef.current === proposalRecoveryPersistence) {
        setRecoveryError(error instanceof Error && error.message === "PROPOSAL_RECOVERY_CAPACITY" ? t.proposalRecovery.capacity : t.proposalRecovery.unavailable);
        setRecoveryOpen(true);
      }
    } finally {
      proposalBusyRef.current = false;
      if (proposalActiveRef.current) setProposalBusy(false);
    }
  }, [adapter, locale, onDecisionTaskEvent, proposalRecoveryPersistence, readOnly, recoveryReady, t.proposalRecovery]);

  const handleAcceptProposal = useCallback((proposalId: string, selectedIndices?: number[]) => {
    const target = pendingProposalsRef.current.find((item) => item.id === proposalId && item.status === "pending");
    if (!target) return;
    const filtered = selectedIndices ? filterProposalSelectedChildren(target, new Set(selectedIndices)) : target;
    if (filtered) void acceptProposals([filtered], Boolean(selectedIndices && target.op.kind === "addChildren" && selectedIndices.length < target.op.items.length));
  }, [acceptProposals]);

  const handleRejectProposal = useCallback((proposalId: string) => {
    if (readOnly || proposalBusyRef.current) return;
    const target = pendingProposalsRef.current.find((item) => item.id === proposalId);
    if (target && target.status !== "accepted" && target.status !== "rejected") emitDecisionProposalEvents(onDecisionTaskEvent, "proposal_rejected", [target]);
    setPendingProposals((prev) => {
      const next = prev.map((p) =>
        p.id === proposalId && p.status !== "accepted" ? { ...p, status: "rejected" as const } : p,
      );
      pendingProposalsRef.current = next;
      return next;
    });
  }, [onDecisionTaskEvent, readOnly]);

  const handleAcceptAllProposals = useCallback(() => {
    void acceptProposals(pendingProposalsRef.current.filter((item) => item.status === "pending"));
  }, [acceptProposals]);

  const handleRejectAllProposals = useCallback(() => {
    if (readOnly || proposalBusyRef.current) return;
    emitDecisionProposalEvents(onDecisionTaskEvent, "proposal_rejected", pendingProposalsRef.current.filter((item) => item.status !== "accepted" && item.status !== "rejected"));
    setPendingProposals((prev) => {
      const next = prev.map((p) => (p.status !== "accepted" ? { ...p, status: "rejected" as const } : p));
      pendingProposalsRef.current = next;
      return next;
    });
  }, [onDecisionTaskEvent, readOnly]);

  useEffect(() => {
    // Applying a prepared batch publishes a document before its accepted outcomes
    // return through the persistence promise. Avoid transient stale UI/events.
    if (proposalBusyRef.current) return;
    setPendingProposals((previous) => {
      const next = refreshAiProposalStatuses(doc, previous);
      if (next.every((item, index) => item === previous[index])) return previous;
      pendingProposalsRef.current = next;
      return next;
    });
  }, [doc, proposalBusy]);

  const observedProposalStatuses = useRef(new Map<string, AiProposalItem["status"]>());
  useEffect(() => {
    const stale: AiProposalItem[] = [];
    for (const item of pendingProposals) {
      const previous = observedProposalStatuses.current.get(item.id);
      if ((item.status === "stale" || item.status === "conflict") && previous !== item.status) stale.push(item);
      observedProposalStatuses.current.set(item.id, item.status);
    }
    emitDecisionProposalEvents(onDecisionTaskEvent, "proposal_stale", stale);
  }, [onDecisionTaskEvent, pendingProposals]);

  const handleReviewEvidence = useCallback((topicId: string) => {
    if (readOnly) return;
    const seen = createTopicEvidenceBinding(activeSheet, topicId, { kind: "reviewed", reviewedAt: new Date().toISOString() });
    const currentSheet = adapter.getDocument().sheets.find((sheet) => sheet.id === activeSheet.id);
    if (!seen || !currentSheet) return;
    const current = createTopicEvidenceBinding(currentSheet, topicId, { kind: "reviewed" });
    if (!current || current.contentHash !== seen.contentHash || current.citationsHash !== seen.citationsHash || current.contextHash !== seen.contextHash) return;
    const existing = findTopicLocation(currentSheet, topicId)?.topic.provenance;
    dispatch({
      type: "topic/setProvenance",
      sheetId: activeSheet.id,
      topicId,
      provenance: { origin: existing?.origin ?? "human", ...existing, evidenceBinding: seen },
    });
    const updated = adapter.getDocument().sheets.find((sheet) => sheet.id === activeSheet.id);
    if (activeSheet.sourceTask && updated && findTopicLocation(updated, topicId)?.topic.provenance?.evidenceBinding?.reviewedAt === seen.reviewedAt) {
      emitDecisionTaskEvent(onDecisionTaskEvent, { type: "evidence_reviewed", taskId: activeSheet.sourceTask.taskId });
    }
  }, [activeSheet, adapter, dispatch, onDecisionTaskEvent, readOnly]);

  const handleSetEvidenceRequired = useCallback((topicId: string, required: boolean) => {
    if (readOnly) return;
    const currentSheet = adapter.getDocument().sheets.find((sheet) => sheet.id === activeSheet.id);
    const existing = currentSheet && findTopicLocation(currentSheet, topicId)?.topic.provenance;
    dispatch({ type: "topic/setProvenance", sheetId: activeSheet.id, topicId,
      provenance: { origin: existing?.origin ?? "human", ...existing, evidenceRequired: required } });
  }, [activeSheet.id, adapter, dispatch, readOnly]);

  const searchMatches = useMemo(
    () => (findOpen && findQuery ? findTopicsInSheet(activeSheet, findQuery, { caseSensitive: findCaseSensitive }) : []),
    [findOpen, findQuery, findCaseSensitive, activeSheet],
  );
  const searchMatchedIds = useMemo(() => new Set(searchMatches.map((m) => m.topicId)), [searchMatches]);
  const findActiveIndex = useMemo(
    () => findTargetId === null ? 0 : Math.max(0, searchMatches.findIndex(match => match.topicId === findTargetId)),
    [searchMatches, findTargetId],
  );
  const activeSearchMatchId = searchMatches[findActiveIndex]?.topicId ?? null;

  const [measurer] = useState(() => new DomTextMeasurer());
  const engineRef = useRef<LayoutEngine | null>(null);
  const editorRootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  // Prefer container ResizeObserver width (< 768px) so embedded narrow SDK instances collapse cleanly,
  // falling back to guarded window.matchMedia when ResizeObserver is unavailable.
  useEffect(() => {
    const rootEl = editorRootRef.current;
    if (rootEl && typeof ResizeObserver !== "undefined") {
      const updateFromRect = (width: number) => {
        if (width > 0) setCompactContainer(width < COMPACT_EDITOR_BREAKPOINT_PX);
      };
      updateFromRect(rootEl.getBoundingClientRect().width);
      const ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect?.width;
        if (typeof w === "number" && w > 0) updateFromRect(w);
      });
      ro.observe(rootEl);
      return () => ro.disconnect();
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(compactEditorQuery);
    const update = () => setCompactViewport(media.matches);
    update();
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    media.addListener?.(update);
    return () => media.removeListener?.(update);
  }, []);
  if (!engineRef.current) {
    engineRef.current = new LayoutEngine(measurer);
  }
  const prepareLayout = useMemo(() => createLayoutPreparer(engineRef.current!), []);

  const placeLayout = useMemo(
    () => prepareLayout(layoutDoc, { drillRootId, appearance: chromeTheme, dirtyTopicIds }),
    [layoutDoc, drillRootId, chromeTheme, dirtyTopicIds, prepareLayout],
  );
  const layout = useMemo(() => placeLayout(), [placeLayout]);

  const exportLayout = useMemo(
    () =>
      fileAction === "export" && chromeTheme === "dark" && activeTheme.paletteId === "workspace"
        ? engineRef.current!.compute(layoutDoc, layoutDoc.activeSheetId, { drillRootId })
        : layout,
    [fileAction, chromeTheme, activeTheme, layoutDoc, drillRootId, layout],
  );

  const aiPanelOpenerRef = useRef<Element | null>(null);
  const toggleAiPanel = useCallback(() => {
    if (!canOpenAiPanel) return;
    if (zenMode) setZenMode(false);
    if (formatCoversLeft) setFormatPanelOpen(false);
    const closing = leftPanelRef.current === "ai" && !formatCoversLeft && !zenMode;
    aiPanelOpenerRef.current = closing ? null : document.activeElement;
    setLeftPanel(closing ? "none" : "ai");
  }, [canOpenAiPanel, zenMode, setZenMode, formatCoversLeft, setFormatPanelOpen, setLeftPanel]);

  const outlineFilterRef = useRef<HTMLInputElement>(null);
  const openFind = useCallback((replace: boolean) => {
    if (viewMode === "outline") {
      if (!replace && outlineFilterRef.current) {
        outlineFilterRef.current.focus();
        outlineFilterRef.current.select();
        return;
      }
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && editorRootRef.current?.contains(focused)) focused.blur();
      setViewMode("canvas");
    }
    setFindOpen(true);
    setShowReplace(replace);
  }, [viewMode, setViewMode]);

  const toggleOutlineSidebar = useCallback(() => {
    if (formatCoversLeft) setFormatPanelOpen(false);
    if (viewMode === "outline") {
      setViewMode("canvas");
      setLeftPanel("outline");
      return;
    }
    setLeftPanel((prev) => (prev === "outline" && !formatCoversLeft ? "none" : "outline"));
  }, [formatCoversLeft, setFormatPanelOpen, viewMode, setViewMode, setLeftPanel]);

  const toggleFormatPanel = useCallback(() => {
    if (readOnly || viewMode !== "canvas") return;
    setFormatPanelOpen(!formatPanelOpen);
  }, [readOnly, viewMode, setFormatPanelOpen, formatPanelOpen]);

  const openAiChat = useCallback(
    (request: QueuedAiRequest = { type: "focus" }) => {
      if (readOnly) return;
      if (zenMode) setZenMode(false);
      if (formatCoversLeft) setFormatPanelOpen(false);
      setLeftPanel("ai");
      if (!handoffActive) setQueuedAiRequest(request);
    },
    [readOnly, handoffActive, zenMode, setZenMode, formatCoversLeft, setFormatPanelOpen, setLeftPanel],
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
      if (activeSheet.sourceTask && findTopicLocation(activeSheet, tid)) {
        emitDecisionTaskEvent(onDecisionTaskEvent, { type: "evidence_opened", taskId: activeSheet.sourceTask.taskId });
      }
    },
    [activeSheet, onDecisionTaskEvent, setFormatPanelOpen],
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

  const layoutRef = useRef(layout);
  React.useLayoutEffect(() => { layoutRef.current = layout; }, [layout]);
  const focusTopicOnCanvas = useCallback(
    (topicId: string) => {
      const node = layoutRef.current.nodes.get(topicId);
      if (!node) return;
      const rect = viewportRef.current?.getBoundingClientRect();
      const vw = rect?.width || window.innerWidth;
      const vh = rect?.height || window.innerHeight;
      setCamera(computeCenterCameraForBox(node.contentBox, storeApi.getState().camera.scale, vw, vh));
    },
    [storeApi, setCamera],
  );

  const appliedInitialFocusRef = useRef<string | undefined>(undefined);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const activeSheetIdRef = useRef(doc.activeSheetId);
  activeSheetIdRef.current = doc.activeSheetId;

  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  const suppressNextCameraBroadcastRef = useRef(false);
  const lastEmittedViewportRef = useRef<{ x: number; y: number; scale: number; sheetId: string } | null>(null);

  const emitViewportIfChanged = useCallback((viewport: { x: number; y: number; scale: number; sheetId: string }) => {
    const prev = lastEmittedViewportRef.current;
    if (
      prev &&
      prev.sheetId === viewport.sheetId &&
      Math.abs(prev.x - viewport.x) < 0.001 &&
      Math.abs(prev.y - viewport.y) < 0.001 &&
      Math.abs(prev.scale - viewport.scale) < 0.0001
    ) {
      return;
    }
    lastEmittedViewportRef.current = viewport;
    onViewportChangeRef.current?.(viewport);
  }, []);

  const handleHybridViewportChange = useCallback(
    (viewport: { x: number; y: number; scale: number }) => {
      if (suppressNextCameraBroadcastRef.current) {
        suppressNextCameraBroadcastRef.current = false;
        lastEmittedViewportRef.current = { ...viewport, sheetId: activeSheetIdRef.current };
        return;
      }
      emitViewportIfChanged({ ...viewport, sheetId: activeSheetIdRef.current });
    },
    [emitViewportIfChanged],
  );

  // Also emit viewport changes when camera in store commits (backwards-compatible fallback
  // when HybridCanvas hasn't wired onViewportChange yet, and ensures sheet switches broadcast too).
  useEffect(() => {
    if (!onViewportChangeRef.current) return;
    let prevCam = storeApi.getState().camera;
    let prevSheet = storeApi.getState().doc.activeSheetId;
    return storeApi.subscribe((state) => {
      const cam = state.camera;
      const sheetId = state.doc.activeSheetId;
      if (cam !== prevCam || sheetId !== prevSheet) {
        prevCam = cam;
        prevSheet = sheetId;
        const next = { x: cam.x, y: cam.y, scale: cam.scale, sheetId };
        if (suppressNextCameraBroadcastRef.current) {
          lastEmittedViewportRef.current = next;
          return;
        }
        emitViewportIfChanged(next);
      }
    });
  }, [storeApi, emitViewportIfChanged]);

  const appliedExternalCameraNonceRef = useRef<number>(-1);
  useEffect(() => {
    if (!externalCameraTarget || externalCameraTarget.nonce === appliedExternalCameraNonceRef.current) return;
    appliedExternalCameraNonceRef.current = externalCameraTarget.nonce;
    suppressNextCameraBroadcastRef.current = true;
    const nextSheetId =
      externalCameraTarget.sheetId && doc.sheets.some((s) => s.id === externalCameraTarget.sheetId)
        ? externalCameraTarget.sheetId
        : doc.activeSheetId;
    if (nextSheetId !== doc.activeSheetId) {
      dispatch({ type: "sheet/switch", sheetId: nextSheetId });
    }
    if (
      Number.isFinite(externalCameraTarget.x) &&
      Number.isFinite(externalCameraTarget.y) &&
      Number.isFinite(externalCameraTarget.scale) &&
      externalCameraTarget.scale > 0
    ) {
      lastEmittedViewportRef.current = {
        x: externalCameraTarget.x,
        y: externalCameraTarget.y,
        scale: externalCameraTarget.scale,
        sheetId: nextSheetId,
      };
      setCamera({ x: externalCameraTarget.x, y: externalCameraTarget.y, scale: externalCameraTarget.scale });
    }
    const rafId = requestAnimationFrame(() => {
      suppressNextCameraBroadcastRef.current = false;
    });
    return () => {
      cancelAnimationFrame(rafId);
      suppressNextCameraBroadcastRef.current = false;
    };
  }, [externalCameraTarget, doc.activeSheetId, doc.sheets, dispatch, setCamera]);

  const [topicTarget, setTopicTarget] = useState<{ topicId: string; focus: boolean; follow: boolean } | null>(null);
  const revealTopic = useCallback((topicId: string, options: {
    sheetId?: string; focus?: boolean; follow?: boolean; coalesceKey?: string;
  } = {}) => {
    const state = storeApi.getState();
    const sheet = state.doc.sheets.find(candidate =>
      (!options.sheetId || candidate.id === options.sheetId) && findTopicLocation(candidate, topicId));
    if (!sheet) return false;
    const switching = sheet.id !== state.doc.activeSheetId;
    if (options.follow) suppressNextCameraBroadcastRef.current = true;
    if (switching) state.dispatch({ type: "sheet/switch", sheetId: sheet.id });
    if (switching || !layoutRef.current.nodes.has(topicId)) {
      const ancestors = findAncestorTopicIds(sheet, topicId);
      const drillIndex = !switching && state.drillRootId ? ancestors.indexOf(state.drillRootId) : -1;
      if (state.drillRootId && drillIndex < 0) state.setDrillRootId(null);
      const commands = ancestors.slice(Math.max(0, drillIndex))
        .filter(id => findTopicLocation(sheet, id)?.topic.collapsed)
        .map(id => ({ type: "topic/toggleCollapse" as const, sheetId: sheet.id, topicId: id, collapsed: false }));
      if (readOnly) {
        for (const command of commands) state.dispatch(command);
      } else if (commands.length) {
        state.dispatch({ type: "batch", sheetId: sheet.id, commands },
          options.coalesceKey ? { coalesceKey: options.coalesceKey, coalesceWindowMs: null } : undefined);
      }
    }
    if (state.viewMode !== "canvas") state.setViewMode("canvas");
    const selected = storeApi.getState().selectedTopicIds;
    if (selected.length !== 1 || selected[0] !== topicId) state.selectTopics([topicId]);
    setTopicTarget({ topicId, focus: Boolean(options.focus), follow: Boolean(options.follow) });
    return true;
  }, [readOnly, storeApi]);

  const focusOutlineTopic = useCallback((topicId: string) => {
    if (layoutRef.current.nodes.has(topicId)) return focusTopicOnCanvas(topicId);
    revealTopic(topicId, { sheetId: activeSheet.id });
  }, [activeSheet.id, focusTopicOnCanvas, revealTopic]);

  React.useLayoutEffect(() => {
    if (!topicTarget) return;
    const { topicId, focus, follow } = topicTarget;
    if (follow) suppressNextCameraBroadcastRef.current = true;
    focusTopicOnCanvas(topicId);
    if (!focus && !follow) return;
    const frame = requestAnimationFrame(() => {
      if (follow) suppressNextCameraBroadcastRef.current = false;
      if (!focus) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && focused !== document.documentElement) return;
      viewportRef.current?.querySelector<HTMLElement>(
        `[data-topic-id="${CSS.escape(topicId)}"][aria-selected="true"]`,
      )?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (follow) suppressNextCameraBroadcastRef.current = false;
    };
  }, [topicTarget, focusTopicOnCanvas]);

  const appliedFocusNonceRef = useRef<number>(-1);
  useEffect(() => {
    if (!focusTopicRequest || focusTopicRequest.nonce === appliedFocusNonceRef.current) return;
    if (revealTopic(focusTopicRequest.topicId, { sheetId: focusTopicRequest.sheetId, follow: true })) {
      appliedFocusNonceRef.current = focusTopicRequest.nonce;
    }
  }, [focusTopicRequest, doc.sheets, revealTopic]);

  useEffect(() => {
    if (!initialFocusTopicId || appliedInitialFocusRef.current === initialFocusTopicId) return;
    if (revealTopic(initialFocusTopicId)) appliedInitialFocusRef.current = initialFocusTopicId;
  }, [initialFocusTopicId, doc.sheets, revealTopic]);

  // Global editor shortcuts & topmost Escape stack:
  // contextMenu > CommandK > FindReplaceBar > ZenMode (all paused while PitchMode is active)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposingEvent(e) || pitchMode) return;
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
      if (action === "find" || action === "replace") {
        openFind(action === "replace");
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
  }, [zenMode, pitchMode, connectSourceId, contextMenu, cmdkOpen, findOpen, openFind, evidenceTopicId, formatPanelOpen, formatCoversLeft, canOpenAiPanel, readOnly, viewMode]);

  const handleStartConnectRelationship = useCallback((tid: string) => {
    setConnectSourceId(tid);
  }, []);
  const handleOpenEquationModal = useCallback((tid: string) => {
    setRichEditorModal({ kind: "equation", topicId: tid });
  }, []);
  const handleOpenHyperlinkModal = useCallback((tid: string) => {
    setRichEditorModal({ kind: "hyperlink", topicId: tid });
  }, []);
  const handleCloseRichEditorModal = useCallback(() => {
    setRichEditorModal(null);
  }, []);
  const handleOpenImport = useCallback(() => {
    setFileAction("import");
  }, []);
  const handleOpenExport = useCallback(() => {
    setFileAction("export");
  }, []);
  const handleOpenDecisionBrief = useCallback(() => {
    setDeliverySnapshot(
      captureDecisionBriefSnapshot(
        adapter.getDocument(),
        { mapId: mapId ?? sourceSession?.task.mapId },
        getSavedDocumentRevision,
      ),
    );
  }, [adapter, mapId, sourceSession?.task.mapId, getSavedDocumentRevision]);
  const handleOpenProposalRecovery = useCallback(() => {
    setRecoveryOpen(true);
  }, []);
  const handleToggleMobileAiSheetHeight = useCallback(() => {
    setMobileAiSheetHeight((prev) => (prev === "half" ? "full" : "half"));
  }, []);
  const handleCloseLeftPanel = useCallback(() => {
    setLeftPanel("none");
  }, [setLeftPanel]);
  const handleConfigureSources = useMemo(
    () =>
      onRequestSourceTask
        ? () => {
            void onRequestSourceTask()
              .then((session) => {
                if (!session) return;
                changeSourceSession(session, true);
              })
              .catch(() => setSourceError(true));
          }
        : undefined,
    [onRequestSourceTask, changeSourceSession],
  );
  const queuedAiRequestRef = useRef(queuedAiRequest);
  queuedAiRequestRef.current = queuedAiRequest;
  const initialAiPayloadRef = useRef(initialAiPayload);
  initialAiPayloadRef.current = initialAiPayload;
  const initialAiPromptRef = useRef(initialAiPrompt);
  initialAiPromptRef.current = initialAiPrompt;
  const onInitialAiRequestConsumedRef = useRef(onInitialAiRequestConsumed);
  onInitialAiRequestConsumedRef.current = onInitialAiRequestConsumed;
  const handleConsumeQueuedRequest = useCallback(() => {
    const req = queuedAiRequestRef.current;
    if (
      req?.type === "prompt" &&
      (req.payload === initialAiPayloadRef.current || req.prompt === initialAiPromptRef.current)
    ) {
      onInitialAiRequestConsumedRef.current?.();
    }
    setQueuedAiRequest(undefined);
  }, []);
  const hasExtCam = externalCameraTarget != null;
  const extCamX = externalCameraTarget?.x;
  const extCamY = externalCameraTarget?.y;
  const extCamScale = externalCameraTarget?.scale;
  const extCamNonce = externalCameraTarget?.nonce;
  const canvasExternalCameraTarget = useMemo(
    () =>
      hasExtCam && extCamX !== undefined && extCamY !== undefined && extCamScale !== undefined && extCamNonce !== undefined
        ? {
            x: extCamX,
            y: extCamY,
            scale: extCamScale,
            nonce: extCamNonce,
          }
        : null,
    [hasExtCam, extCamX, extCamY, extCamScale, extCamNonce],
  );
  const showLeftSidebar = !zenMode && leftPanel !== "none" && !(leftPanel === "ai" && !canOpenAiPanel);
  const aiPanelOpen = showLeftSidebar && leftPanel === "ai";
  const showAiPanelVisible = aiPanelOpen && !formatCoversLeft;
  const previewCanvas = compactViewport && showAiPanelVisible && mobileAiSheetHeight === "half";
  const userMovedCameraRef = useRef(false);
  const dockInset = previewCanvas || zenMode || multipleTopics ? 0 : readOnly ? 24 : CANVAS_DOCK_INSET;
  const viewport = useMemo(() => ({ compactPreview: previewCanvas, dockInset, userMovedCameraRef }), [previewCanvas, dockInset]);
  const keepAiPanelMounted = !handoffActive && (aiPanelOpen || (canOpenAiPanel && aiStreaming.active));
  const showOutlinePanel = showLeftSidebar && leftPanel === "outline";
  const showFormatPanel = !readOnly && viewMode === "canvas" && formatPanelOpen && !zenMode;

  const editor = (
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
        onOpenThemeStudio={openThemeStudio}
        onOpenImport={readOnly ? undefined : handleOpenImport}
        onOpenExport={handleOpenExport}
        onOpenDecisionBrief={handleOpenDecisionBrief}
        onOpenProposalRecovery={!readOnly && (proposalRecoveryPersistence || proposalRecovery.length > 0) ? handleOpenProposalRecovery : undefined}
        proposalRecoveryCount={proposalRecovery.length}
      />

      {artworkStatus && !studio && !pitchMode && fileAction !== "export" && (
        <div className="shrink-0 border-b border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)]">{artworkStatus}</div>
      )}

      {!readOnly && (proposalRecoveryPersistence || proposalRecovery.length > 0) && (proposalBusy || (recoveryError && !recoveryOpen)) &&
        <div className="shrink-0 border-b border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)] px-3 py-2 text-xs">
          {proposalBusy && <p role="status">{t.proposalRecovery.saving}</p>}
          {recoveryError && !recoveryOpen && <p role="alert">{recoveryError}</p>}
        </div>}

      <div className="relative z-0 flex min-h-0 flex-1 overflow-hidden max-md:portrait:flex-col-reverse">
        {(showLeftSidebar || keepAiPanelMounted) && (
          <aside
            data-mobile-sheet={leftPanel === "ai" ? mobileAiSheetHeight : undefined}
            className={`absolute left-0 z-40 ${!showLeftSidebar || formatCoversLeft ? "hidden" : "flex"} w-[340px] max-w-full shrink-0 flex-col border-r border-[var(--lm-border-subtle)] bg-[var(--lm-bg-sidebar)] text-[12.5px] text-[var(--lm-text-primary)] shadow-2xl md:static md:inset-y-0 md:h-full md:shadow-none ${
              leftPanel === "ai"
                ? mobileAiSheetHeight === "half"
                  ? "max-md:relative max-md:portrait:h-[min(52dvh,60%)] max-md:portrait:w-full max-md:portrait:rounded-t-2xl max-md:portrait:border-r-0 max-md:portrait:border-t max-md:landscape:w-1/2"
                  : "max-md:inset-0 max-md:h-full max-md:w-full max-md:border-r-0"
                : "inset-y-0 max-md:w-full max-md:border-r-0"
            }`}
            aria-label={leftPanel === "ai" ? t.aiChat.ariaLabel : t.outliner.title}
          >
            {aiPanelOpen && aiHandoff && (
              <EditorErrorBoundary label={t.aiChat.ariaLabel}>
                <AiPanelHeader
                  mobileSheetHeight={mobileAiSheetHeight}
                  onToggleMobileSheetHeight={handleToggleMobileAiSheetHeight}
                  onClose={handleCloseLeftPanel}
                />
                <div className="min-h-0 flex-1 overflow-y-auto">{aiHandoff}</div>
              </EditorErrorBoundary>
            )}
            {keepAiPanelMounted && (
              <div className={showAiPanelVisible ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                <EditorErrorBoundary label={t.aiChat.ariaLabel}>
                  <LazyAiChatPanel
                    open={showAiPanelVisible}
                    openerRef={aiPanelOpenerRef}
                    embedded
                    isDark={isDark}
                    layout={layout}
                    queuedRequest={queuedAiRequest}
                    seedTitle={activeSheet.rootTopic.id === initialRootId.current ? aiSeedTitle : undefined}
                    aiRuntime={aiRuntime}
                    chatPersistence={chatPersistence}
                    sourceSession={sourceSession}
                    onDecisionTaskEvent={onDecisionTaskEvent}
                    sourceLoading={sourceLoading}
                    sourceError={sourceError}
                    sourceTaskRestoreRequired={sourceTaskRestoreRequired}
                    onSourceSessionChange={changeSourceSession}
                    onConfigureSources={handleConfigureSources}
                    readOnly={readOnly}
                    mobileSheetHeight={mobileAiSheetHeight}
                    onToggleMobileSheetHeight={handleToggleMobileAiSheetHeight}
                    onAiStreamingChange={handleAiStreamingChange}
                    onFocusTopic={focusTopicOnCanvas}
                    onConsumeQueuedRequest={handleConsumeQueuedRequest}
                    onMessagesChange={handleAiMessagesChange}
                    pendingProposals={pendingProposals}
                    onAddProposals={handleAddProposals}
                    onAcceptProposal={handleAcceptProposal}
                    onRejectProposal={handleRejectProposal}
                    onClose={handleCloseLeftPanel}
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
                  onSelectTopic={focusOutlineTopic}
                  onClose={handleCloseLeftPanel}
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

        <div className="lm-canvas-stage relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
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
                  onPlayVideo={enableVideoPreview ? handlePlayVideo : undefined}
                  onOpenNote={readOnly ? undefined : handleOpenNoteModal}
                  onOpenArtwork={readOnly ? undefined : openArtwork}
                  onRunTopicAiAction={canRunAiActions ? handleRunTopicAiAction : undefined}
                  onNavigateCrossMapHref={onNavigateCrossMapHref}
                  onOpenContextMenu={handleOpenContextMenu}
                  onOpenAi={handleOpenAiDefault}
                  onViewportChange={handleHybridViewportChange}
                  externalCameraTarget={canvasExternalCameraTarget}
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
                onActiveTopicChange={setFindTargetId}
                onFocusTopic={(topicId, coalesceKey) => revealTopic(topicId, { sheetId: activeSheet.id, coalesceKey })}
                onClose={() => setFindOpen(false)}
              />
              {!readOnly && !previewCanvas && (
                <CanvasDock
                  isDark={isDark}
                  onStartConnectRelationship={handleStartConnectRelationship}
                  onOpenNoteEditor={handleOpenNoteModal}
                  onOpenEquationEditor={handleOpenEquationModal}
                  onOpenHyperlinkEditor={handleOpenHyperlinkModal}
                />
              )}
              {!previewCanvas && <Minimap layout={layout} appearance={chromeTheme} viewportRef={viewportRef} />}
              {!zenMode && !previewCanvas && <ShortcutsHelp isDark={isDark} />}
            </>
          ) : (
            <EditorErrorBoundary label={t.outliner.fullTitle}>
              <LazyOutlinerView variant="full" isDark={isDark} readOnly={readOnly} filterInputRef={outlineFilterRef} />
            </EditorErrorBoundary>
          )}
        </div>

        {showFormatPanel && (
          <EditorErrorBoundary label={t.toolbar.format}>
            <LazyFormatPanel isDark={isDark} appearance={chromeTheme} onOpenThemeStudio={openThemeStudio} onOpenArtwork={openArtwork} />
          </EditorErrorBoundary>
        )}
      </div>

      <SheetBar layout={layout} isDark={isDark} viewportRef={viewportRef} readOnly={readOnly} />

      <ContextMenu
        menu={contextMenu}
        onDetach={(topicId) => {
          const sheetLayout = drillRootId ? engineRef.current!.compute(layoutDoc, activeSheet.id, { appearance: chromeTheme }) : layout;
          const box = sheetLayout.nodes.get(topicId)?.box;
          if (box) dispatch({ type: "topic/detachToFloating", sheetId: activeSheet.id, topicId, pos: { x: box.x, y: box.y } });
        }}
        isDark={isDark}
        readOnly={readOnly}
        onClose={() => setContextMenu(null)}
        onOpenAiForTopic={readOnly ? undefined : (topicId) => openAiChat({ type: "focus", topicId })}
        onRunAiActionForTopic={canRunAiActions ? handleRunTopicAiAction : undefined}
        onEditNote={readOnly ? undefined : handleOpenNoteModal}
        onEditHyperlink={readOnly ? undefined : handleOpenHyperlinkModal}
        onStartConnectRelationship={readOnly ? undefined : handleStartConnectRelationship}
      />
      {!readOnly && richEditorModal !== null && (
        <EditorErrorBoundary overlay onClose={handleCloseRichEditorModal}>
          <LazyTopicRichEditorDialog
            state={richEditorModal}
            sheet={activeSheet}
            isDark={isDark}
            onSaveNote={handleSaveNote}
            onSaveEquation={handleSaveEquation}
            onSaveHref={handleSaveHref}
            onClose={handleCloseRichEditorModal}
          />
        </EditorErrorBoundary>
      )}
      {studio && !readOnly && (
        <EditorErrorBoundary label={t.format.studio.title} overlay onClose={closeStudio}>
          <LazyThemeStudio key={activeSheet.id} measurer={measurer} isDark={isDark} appearance={chromeTheme}
            initialArtTopicId={studio.artTopicId} onClose={closeStudio} onApplied={() => {
              closeStudio();
              if (formatCoversLeft) setFormatPanelOpen(false);
            }} />
        </EditorErrorBoundary>
      )}
      {fileAction === "import" && !readOnly && (
        <EditorErrorBoundary
          label={t.toolbar.import}
          overlay
          onClose={() => setFileAction(null)}
        >
          <LazyImportModal isDark={isDark} onClose={() => setFileAction(null)} />
        </EditorErrorBoundary>
      )}
      {fileAction === "export" && (
        <EditorErrorBoundary
          label={t.toolbar.export}
          overlay
          onClose={() => setFileAction(null)}
        >
          <LazyExportModal isDark={isDark} layout={exportLayout} artworkStatus={artworkStatus} measurer={measurer} onClose={() => setFileAction(null)} />
        </EditorErrorBoundary>
      )}
      {deliverySnapshot && <EditorErrorBoundary label={t.decisionBrief.title} overlay onClose={() => setDeliverySnapshot(null)}>
        <LazyDecisionBriefModal initialSnapshot={deliverySnapshot} getSavedDocumentRevision={getSavedDocumentRevision} isDark={isDark} onDecisionTaskEvent={onDecisionTaskEvent} onClose={() => setDeliverySnapshot(null)}/>
      </EditorErrorBoundary>}
      {cmdkOpen && (
        <EditorErrorBoundary
          label={t.cmdk.ariaLabel}
          overlay
          onClose={() => setCmdkOpen(false)}
        >
          <LazyCommandK
            open={cmdkOpen}
            isDark={isDark}
            readOnly={readOnly}
            onOpenChange={setCmdkOpen}
            onJumpToTopic={topicId => revealTopic(topicId, { sheetId: activeSheet.id, focus: true })}
            onOpenThemeStudio={openThemeStudio}
            layout={layout}
            editorRootRef={editorRootRef}
            viewportRef={viewportRef}
            onOpenFind={() => openFind(!readOnly)}
            onOpenAi={readOnly ? undefined : handleOpenAiDefault}
            onAskAi={canRunAiActions ? (prompt) => openAiChat({ type: "prompt", prompt }) : undefined}
          />
        </EditorErrorBoundary>
      )}
      {pitchMode && artworkStatus && (
        <FileDialog title={t.toolbar.pitchTitle} description={t.format.studio.artwork} isDark={isDark} onClose={() => setPitchMode(false)}>
          {artworkStatus}
        </FileDialog>
      )}
      {pitchMode && !artworkStatus && (
        <EditorErrorBoundary
          label={t.toolbar.pitchTitle}
          overlay
          onClose={() => setPitchMode(false)}
        >
          <LazyPitchOverlay
            appearance={chromeTheme}
            readOnly={readOnly}
            aiRuntime={aiRuntime}
            sourcePassages={pitchSourceContext.sourcePassages}
            researchContextNotes={pitchSourceContext.researchContextNotes}
            sourceSession={sourceSession}
            onSourceSessionChange={changeSourceSession}
            sourceTaskRestoreRequired={sourceLoading || sourceError || sourceTaskRestoreRequired}
            onJumpToTopic={(topicId) => {
              selectTopics([topicId]);
              requestAnimationFrame(() => focusTopicOnCanvas(topicId));
            }}
          />
        </EditorErrorBoundary>
      )}
      <EvidenceDrawer
        topic={evidenceTopic}
        isDark={isDark}
        readOnly={readOnly}
        evidenceState={evidenceState}
        onReviewEvidence={handleReviewEvidence}
        onSetEvidenceRequired={handleSetEvidenceRequired}
        onPlayVideo={enableVideoPreview ? handlePlayVideo : undefined}
        onClose={() => setEvidenceTopicId(null)}
      />
      {enableVideoPreview && (
        <VideoPreviewPlayer
          target={videoPreview}
          isDark={isDark}
          containerRef={editorRootRef}
          avoidRightDrawer={Boolean(evidenceTopic)}
          returnFocusRef={videoOpenerRef}
          onJumpToTopic={(topicId) => {
            selectTopics([topicId]);
            requestAnimationFrame(() => focusTopicOnCanvas(topicId));
          }}
          onClose={() => setVideoPreview(null)}
        />
      )}
      {recoveryOpen && <ProposalRecoveryDialog records={proposalRecovery} error={recoveryError} busy={proposalBusy} loading={recoveryLoading} isDark={isDark}
        onClose={() => setRecoveryOpen(false)} onReload={() => { void reloadProposalRecovery(); }}
        onRemove={(id) => {
          if (proposalBusyRef.current) return;
          void (async () => {
            try {
              await proposalRecoveryPersistence?.remove(id);
              if (!proposalActiveRef.current || recoveryScopeRef.current !== proposalRecoveryPersistence) return;
              setProposalRecovery((previous) => previous.filter((record) => record.id !== id));
              setRecoveryError(null);
            } catch { setRecoveryError(t.proposalRecovery.unavailable); }
          })();
        }} />}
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
  return <CanvasViewportContext.Provider value={viewport}>{editor}</CanvasViewportContext.Provider>;
};

export const MindmapEditor: React.FC<MindmapEditorProps> = ({
  mapId,
  initialDecisionBriefOpen,
  getSavedDocumentRevision,
  onDecisionTaskEvent,
  proposalRecoveryPersistence,
  initialDoc,
  adapter,
  onDocumentChange,
  warnOnUncommittedEdits = false,
  accountControl,
  chromeTheme,
  sidebar,
  initialFormatPanelOpen = false,
  initialLeftPanel,
  leftPanel,
  onLeftPanelChange,
  initialAiPrompt,
  initialAiPayload,
  onInitialAiRequestConsumed,
  aiSeedTitle,
  initialRightPanel,
  readOnly = false,
  locale,
  aiRuntime,
  aiHandoff,
  chatPersistence,
  sourceTaskPersistence,
  onRequestSourceTask,
  onAiMessagesChange,
  remotePeers,
  onSelectionChange,
  onViewportChange,
  externalCameraTarget,
  focusTopicRequest,
  onAiStreamingActiveChange,
  initialFocusTopicId,
  onNavigateCrossMapHref,
  enableVideoPreview = false,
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

  const handoff = readOnly ? undefined : aiHandoff;
  const content = (
    <MindmapStoreContext.Provider value={storeRef.current}>
      {sidebar}
      <MindmapEditorInner
        mapId={mapId}
        initialDecisionBriefOpen={initialDecisionBriefOpen}
        getSavedDocumentRevision={getSavedDocumentRevision}
        onDecisionTaskEvent={onDecisionTaskEvent}
        proposalRecoveryPersistence={proposalRecoveryPersistence}
        accountControl={accountControl}
        chromeTheme={chromeTheme}
        initialLeftPanel={initialLeftPanel}
        leftPanel={leftPanel}
        onLeftPanelChange={onLeftPanelChange}
        initialAiPrompt={initialAiPrompt}
        initialAiPayload={initialAiPayload}
        onInitialAiRequestConsumed={onInitialAiRequestConsumed}
        aiSeedTitle={aiSeedTitle ?? initialAiPayload?.prompt ?? initialAiPrompt}
        initialRightPanel={initialRightPanel}
        readOnly={readOnly}
        aiHandoff={handoff}
        aiRuntime={handoff ? undefined : aiRuntime}
        chatPersistence={handoff ? undefined : chatPersistence}
        sourceTaskPersistence={sourceTaskPersistence}
        onRequestSourceTask={onRequestSourceTask}
        onAiMessagesChange={onAiMessagesChange}
        remotePeers={remotePeers}
        onViewportChange={onViewportChange}
        externalCameraTarget={externalCameraTarget}
        focusTopicRequest={focusTopicRequest}
        onAiStreamingActiveChange={onAiStreamingActiveChange}
        initialFocusTopicId={initialFocusTopicId}
        onNavigateCrossMapHref={onNavigateCrossMapHref}
        enableVideoPreview={enableVideoPreview}
      />
    </MindmapStoreContext.Provider>
  );
  return (
    <InlineEditWarningContext.Provider value={warnOnUncommittedEdits && !readOnly}>
      {content}
    </InlineEditWarningContext.Provider>
  );
};
