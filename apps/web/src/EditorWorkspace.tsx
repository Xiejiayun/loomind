import "./editor-styles.css";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { History, Link2, MoreHorizontal, PanelLeft, Share2, Trash2, X } from "lucide-react";
import {
  getLocale,
  hex8ToCss,
  LocalImmerSyncAdapter,
  type MindmapDocument,
  type PeerPresence,
  type SyncAdapter,
} from "@mindmap/core";
import type { LoroSyncAdapter } from "@mindmap/core/loro";
import {
  MindmapEditor,
  resolveInitialLeftPanel,
  type InitialAiPayload,
  type DecisionTaskEvent,
  type AiSourceTaskSession,
  type LeftPanelMode,
} from "@mindmap/editor";
import { useWebAiRuntime } from "./ai.js";
import { AccountControl } from "./auth/AccountControl.js";
import type { Session } from "./auth/shared.js";
import { captureDbBookmark, dbBookmarkHeaders } from "./db-bookmark.js";
import { lazyWithChunkRecovery } from "./chunk-recovery.js";
import { ReadOnlyMap } from "./ReadOnlyMap.js";
import { NodeReview } from "./NodeReview.js";
import { createMapAiChatPersistence } from "./drafts/ai-chat.js";
import { createProposalRecoveryPersistence } from "./sources/proposal-recovery.js";
import { createSavedDocumentRevisionTracker } from "./sources/saved-document-revision.js";
import { sourcePreflightEvent } from "./sources/task-events.js";
import { PilotJournalPanel } from "./sources/PilotJournalPanel.js";
import { PilotJournalControl } from "./sources/PilotJournalControl.js";
import type { DecisionPilotJournal } from "./sources/pilot-journal.js";
import { createSourceTaskPersistence } from "./sources/storage.js";
import { SourceTaskDialog } from "./sources/SourceTaskDialog.js";
import { LiveDraft } from "./drafts/live-draft.js";
import { mapTitle, OWNER_HEADER, type MindmapSummary } from "./drafts/shared.js";
import { DEFAULT_STORAGE, DraftWorkspace, type SyncState } from "./drafts/workspace.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { aiSeedTitle } from "./outline.js";
import { navigate } from "./navigation.js";
import { loadMapState } from "./persistence.js";
import type { UiTheme } from "./ui.js";

const VersionHistoryDialog = lazyWithChunkRecovery(() =>
  import("./VersionHistoryDialog.js").then(({ VersionHistoryDialog }) => ({ default: VersionHistoryDialog })),
);

let cachedLoroState: { ctor: typeof LoroSyncAdapter | null; loaded: boolean } | null = null;
let loadingLoroPromise: Promise<{ ctor: typeof LoroSyncAdapter | null; loaded: boolean }> | null = null;

function loadLoroAdapter(): Promise<{ ctor: typeof LoroSyncAdapter | null; loaded: boolean }> {
  if (cachedLoroState) return Promise.resolve(cachedLoroState);
  loadingLoroPromise ??= import("@mindmap/core/loro")
    .then((mod) => {
      cachedLoroState = { ctor: mod.LoroSyncAdapter, loaded: true };
      return cachedLoroState;
    })
    .catch(() => {
      cachedLoroState = { ctor: null, loaded: true };
      return cachedLoroState;
    });
  return loadingLoroPromise;
}

function PeerPresenceStrip({ peers, label }: { peers: PeerPresence[]; label: (count: number) => string }) {
  if (peers.length === 0) return null;
  return (
    <div className="lm-collab-peers" title={label(peers.length)} aria-label={label(peers.length)}>
      {peers.slice(0, 4).map((peer) => (
        <span
          key={peer.peerId}
          className="lm-collab-avatar"
          style={{ backgroundColor: hex8ToCss(peer.color) }}
          title={peer.name}
        >
          {peer.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {peers.length > 4 && <span className="lm-collab-more">+{peers.length - 4}</span>}
    </div>
  );
}

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

export function EditorWorkspace({ map, owner, session, changeSession, theme, initialLeftPanel, collapseAiNonce = 0, initialAiPrompt, initialAiPayload, initialFocusTopicId, onConsumeAiPrompt, onToggleSidebar, onRename, onRecoveredMap, onShare, onDelete, cleanupRef, listError, pilotJournal, pilotError, onDecisionTaskEvent }: {
  map: MindmapSummary;
  owner: string;
  session: Session;
  changeSession: (session: Session) => void;
  theme: UiTheme;
  initialLeftPanel?: LeftPanelMode;
  collapseAiNonce?: number;
  initialAiPrompt?: string;
  initialAiPayload?: InitialAiPayload;
  initialFocusTopicId?: string;
  onConsumeAiPrompt?: () => void;
  onToggleSidebar: () => void;
  onRename: (id: string, title: string) => void;
  onRecoveredMap: (id: string, title: string) => void;
  onShare: () => void;
  onDelete?: () => void;
  cleanupRef?: MutableRefObject<(() => void) | null>;
  listError: string;
  pilotJournal: DecisionPilotJournal;
  pilotError: string;
  onDecisionTaskEvent: (event: DecisionTaskEvent) => void;
}) {
  if (map.access === "viewer") {
    return <ViewerEditor map={map} owner={owner} theme={theme} collapseAiNonce={collapseAiNonce} onToggleSidebar={onToggleSidebar} listError={listError} pilotJournal={pilotJournal} pilotError={pilotError} onDecisionTaskEvent={onDecisionTaskEvent}/>;
  }
  return <EditableEditor
    map={map}
    owner={owner}
    session={session}
    changeSession={changeSession}
    theme={theme}
    initialLeftPanel={initialLeftPanel}
    collapseAiNonce={collapseAiNonce}
    initialAiPrompt={initialAiPrompt}
    initialAiPayload={initialAiPayload}
    initialFocusTopicId={initialFocusTopicId}
    onConsumeAiPrompt={onConsumeAiPrompt}
    onToggleSidebar={onToggleSidebar}
    onRename={onRename}
    onRecoveredMap={onRecoveredMap}
    onShare={onShare}
    onDelete={onDelete}
    cleanupRef={cleanupRef}
    listError={listError}
    pilotJournal={pilotJournal}
    pilotError={pilotError}
    onDecisionTaskEvent={onDecisionTaskEvent}
  />;
}

function EditableEditor({ map, owner, session, changeSession, theme, initialLeftPanel, collapseAiNonce = 0, initialAiPrompt, initialAiPayload, initialFocusTopicId, onConsumeAiPrompt, onToggleSidebar, onRename, onRecoveredMap, onShare, onDelete, cleanupRef, listError, pilotJournal, pilotError, onDecisionTaskEvent }: {
  map: MindmapSummary;
  owner: string;
  session: Session;
  changeSession: (session: Session) => void;
  theme: UiTheme;
  initialLeftPanel?: LeftPanelMode;
  collapseAiNonce?: number;
  initialAiPrompt?: string;
  initialAiPayload?: InitialAiPayload;
  initialFocusTopicId?: string;
  onConsumeAiPrompt?: () => void;
  onToggleSidebar: () => void;
  onRename: (id: string, title: string) => void;
  onRecoveredMap: (id: string, title: string) => void;
  onShare: () => void;
  onDelete?: () => void;
  cleanupRef?: MutableRefObject<(() => void) | null>;
  listError: string;
  pilotJournal: DecisionPilotJournal;
  pilotError: string;
  onDecisionTaskEvent: (event: DecisionTaskEvent) => void;
}) {
  const { t, locale } = useI18n();
  const proAiRuntime = useWebAiRuntime("pro", undefined, owner);
  const [initial, setInitial] = useState<{ adapter: SyncAdapter; key: number }>();
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [loroReady, setLoroReady] = useState<{ ctor: typeof LoroSyncAdapter | null; loaded: boolean }>(
    () => cachedLoroState ?? { ctor: null, loaded: false },
  );
  const [remotePeers, setRemotePeers] = useState<PeerPresence[]>([]);
  const [sync, setSync] = useState<SyncState>(() => ({ label: t.sync.connectingLabel, detail: t.sync.connectingDetail, status: "connecting" }));
  const [localError, setLocalError] = useState("");
  const [dismissedErrorKey, setDismissedErrorKey] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);
  const sourceDialogResolver = useRef<((session: AiSourceTaskSession | null) => void) | null>(null);
  const requestSourceTask = useCallback(() => new Promise<AiSourceTaskSession | null>((resolve) => {
    sourceDialogResolver.current?.(null);
    sourceDialogResolver.current = resolve;
    setSourceDialogOpen(true);
  }), []);
  const finishSourceDialog = (sourceSession: AiSourceTaskSession | null) => {
    sourceDialogResolver.current?.(sourceSession);
    sourceDialogResolver.current = null;
    setSourceDialogOpen(false);
  };
  useEffect(() => () => { sourceDialogResolver.current?.(null); sourceDialogResolver.current = null; }, []);
  const [backlinks, setBacklinks] = useState<Array<{ sourceMapId: string; sourceMapTitle: string; sourceTopicId: string; sourceTitle: string }>>([]);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const backlinksWrapRef = useRef<HTMLDivElement>(null);
  const moreMenuWrapRef = useRef<HTMLDivElement>(null);
  const workspace = useRef<DraftWorkspace | null>(null);

  useEffect(() => {
    if (!backlinksOpen && !moreMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (backlinksOpen && backlinksWrapRef.current && target && !backlinksWrapRef.current.contains(target)) {
        setBacklinksOpen(false);
      }
      if (moreMenuOpen && moreMenuWrapRef.current && target && !moreMenuWrapRef.current.contains(target)) {
        setMoreMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setBacklinksOpen(false);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [backlinksOpen, moreMenuOpen]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void fetch(`/api/mindmaps/${map.id}/backlinks`, {
      credentials: "same-origin",
      cache: "no-store",
      headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
    })
      .then((res) => {
        captureDbBookmark(res);
        return res.ok ? res.json() : null;
      })
      .then((data: { backlinks?: Array<{ sourceMapId: string; sourceMapTitle: string; sourceTopicId: string; sourceTitle: string }> } | null) => {
        if (active && Array.isArray(data?.backlinks)) setBacklinks(data.backlinks);
      })
      .catch(() => {});
    return () => { active = false; controller.abort(); };
  }, [map.id, owner]);
  const liveRef = useRef<LiveDraft | null>(null);
  const payloadOnce = useRef<InitialAiPayload | undefined>(
    initialAiPayload ?? (initialAiPrompt ? { prompt: initialAiPrompt } : undefined),
  );
  const promptOnce = useRef(payloadOnce.current?.prompt ?? initialAiPrompt);
  const consumedInitialRequest = useRef(false);
  const consumeInitialRequest = useCallback(() => {
    consumedInitialRequest.current = true;
    payloadOnce.current = undefined;
    promptOnce.current = undefined;
  }, []);
  const [leftPanel, setLeftPanel] = useState<LeftPanelMode>(() =>
    resolveInitialLeftPanel({
      readOnly: false,
      initialAiPrompt: promptOnce.current,
      initialLeftPanel,
      viewportWidth: typeof window === "undefined" ? undefined : window.innerWidth,
    }),
  );
  const lastCollapseNonceRef = useRef(collapseAiNonce);
  useEffect(() => {
    if (lastCollapseNonceRef.current === collapseAiNonce) return;
    lastCollapseNonceRef.current = collapseAiNonce;
    setLeftPanel((prev) => (prev === "ai" ? "none" : prev));
  }, [collapseAiNonce]);
  const chatPersistence = useMemo(
    () => createMapAiChatPersistence(owner, map.id, false),
    [owner, map.id],
  );
  const sourceTaskPersistence = useMemo(() => createSourceTaskPersistence(owner, map.id), [owner, map.id]);
  const proposalRecoveryPersistence = useMemo(() => createProposalRecoveryPersistence(owner, map.id), [owner, map.id]);
  const savedDocumentRevision = useMemo(() => createSavedDocumentRevisionTracker(owner, map.id), [owner, map.id]);

  useEffect(() => {
    if (sync.status === "synced") {
      void chatPersistence.flushPending?.();
    }
  }, [sync.status, chatPersistence]);

  // Start loading local IndexedDB state in parallel with Loro WASM initialization (inside useEffect, never during render).
  const preloadedStateRef = useRef<{ key: string; promise: ReturnType<typeof loadMapState> | null } | null>(null);
  const stateKey = `${owner}:${map.id}`;
  useEffect(() => {
    if (preloadedStateRef.current?.key === stateKey) return;
    const promise = loadMapState(owner, map.id);
    promise.catch(() => {});
    preloadedStateRef.current = { key: stateKey, promise };
  }, [owner, map.id, stateKey]);

  const soloPrivate = map.access === "owner" && !map.workspaceId && !map.shared;
  const soloPrivateRef = useRef(soloPrivate);
  soloPrivateRef.current = soloPrivate;
  useEffect(() => {
    liveRef.current?.setSoloPrivate(soloPrivate);
  }, [soloPrivate]);

  const workspaceIdRef = useRef(map.workspaceId);
  workspaceIdRef.current = map.workspaceId;
  useEffect(() => {
    workspace.current?.setWorkspaceId(map.workspaceId ?? null);
  }, [map.workspaceId]);

  useEffect(() => {
    if (loroReady.loaded) return;
    let active = true;
    void loadLoroAdapter().then((state) => {
      if (active) setLoroReady(state);
    });
    return () => { active = false; };
  }, [loroReady.loaded]);

  useEffect(() => {
    if (consumedInitialRequest.current) return;
    if (initialAiPayload) {
      payloadOnce.current = initialAiPayload;
    }
    if (initialAiPrompt) {
      promptOnce.current = initialAiPrompt;
      setLeftPanel("ai");
      onConsumeAiPrompt?.();
    }
  }, [initialAiPayload, initialAiPrompt, onConsumeAiPrompt]);

  const displayName = session.user?.email.split("@")[0] || "Collaborator";
  useEffect(() => {
    if (!loroReady.loaded) return;
    setWorkspaceReady(false);
    let active = true;
    const preloaded = preloadedStateRef.current?.key === stateKey ? preloadedStateRef.current.promise : null;
    if (preloadedStateRef.current?.key === stateKey) preloadedStateRef.current.promise = null;
    let consumedPreload = false;
    const loadMapStateOnce = (reqOwner: string, reqId: string) => {
      if (!consumedPreload && preloaded && reqOwner === owner && reqId === map.id) {
        consumedPreload = true;
        return preloaded;
      }
      return loadMapState(reqOwner, reqId);
    };
    const open = (adapter: SyncAdapter) => setInitial((old) => ({ adapter, key: (old?.key ?? 0) + 1 }));
    const live: LiveDraft | null = loroReady.ctor ? new LiveDraft(loroReady.ctor, owner, map.id, displayName, {
      open, peers: setRemotePeers, refresh: () => current.refreshLive(), change: (doc, remote) => {
        if (remote) current.acceptRemoteDocument(doc); else current.edit(doc);
        onRename(map.id, mapTitle(doc));
      },
    }, soloPrivateRef.current) : null;
    const trackedCloud = savedDocumentRevision.trackStorage({
      readCloud: live?.read ?? DEFAULT_STORAGE.readCloud,
      writeCloud: live?.write ?? (async () => { throw new Error(getWebMessages().editorWorkspace.liveUnavailable); }),
    });
    const current: DraftWorkspace = new DraftWorkspace(owner, map.id,
      live?.show ?? ((doc) => open(new LocalImmerSyncAdapter(doc))), setSync, setLocalError,
      live
        ? {
            ...DEFAULT_STORAGE,
            loadMapState: loadMapStateOnce,
            ...trackedCloud,
            mergeLive: live.merge,
            keepLiveLocal: live.keepLocal,
            captureHistory: live.captureHistory,
            captureSyncedCheckpoint: live.captureSyncedCheckpoint,
          }
        : {
            ...DEFAULT_STORAGE,
            loadMapState: loadMapStateOnce,
            ...trackedCloud,
          },
      workspaceIdRef.current, map.access);
    liveRef.current = live;
    workspace.current = current;
    const stopActive = () => {
      savedDocumentRevision.clear();
      live?.close();
      liveRef.current = null;
      current.close();
      workspace.current = null;
    };
    if (cleanupRef) cleanupRef.current = stopActive;
    // The first cloud checkpoint can replace the provisional local adapter.
    // Wait for that handoff before mounting an editor with an automatic AI request.
    void current.start().then(() => {
      if (active) setWorkspaceReady(true);
    }).catch((reason) => {
      if (active) {
        setLocalError(errorText(reason, getWebMessages().sync.localReadError));
        setWorkspaceReady(true);
      }
    });
    const flush = () => void current.flush();
    const syncOnline = () => void current.sync();
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", syncOnline);
    return () => {
      active = false;
      if (cleanupRef && cleanupRef.current === stopActive) cleanupRef.current = null;
      stopActive();
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", syncOnline);
    };
  }, [owner, map.id, map.access, displayName, loroReady, onRename, stateKey, cleanupRef, savedDocumentRevision]);

  const edit = useCallback((document: MindmapDocument) => {
    workspace.current?.edit(document);
    onRename(map.id, mapTitle(document));
  }, [map.id, onRename]);

  const restoreRevision = useCallback((document: MindmapDocument) => {
    initial?.adapter.replaceDocument(document);
  }, [initial]);

  const editorAdapter = initial?.adapter;

  const handleSelectionChange = useCallback((topicIds: string[]) => {
    liveRef.current?.session?.setLocalSelection(topicIds);
  }, []);

  const downloadJson = useCallback((filename: string, json: string | null) => {
    if (!json) return;
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    try {
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }, []);

  if (!initial || !editorAdapter || (!consumedInitialRequest.current && payloadOnce.current && !workspaceReady)) {
    return <div className="lm-loading">{t.common.openingMap}</div>;
  }

  const activeError = localError || listError || pilotError;
  const showErrorAlert = Boolean(activeError && activeError !== dismissedErrorKey);

  return <div className="lm-editor-host">
    {(!loroReady.ctor || showErrorAlert) && (
      <div className="lm-editor-alerts">
        {!loroReady.ctor && <div className="lm-editor-error" role="status">{t.editorWorkspace.liveUnavailable}</div>}
        {showErrorAlert && (
          <div className="lm-editor-error" role="alert">
            <span>{activeError}</span>
            <button
              type="button"
              className="lm-editor-error-dismiss"
              aria-label={t.common.close}
              title={t.common.close}
              onClick={() => {
                if (localError) setLocalError("");
                setDismissedErrorKey(activeError);
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>
    )}
    <MindmapEditor
      key={initial.key}
      adapter={editorAdapter}
      mapId={map.id}
      getSavedDocumentRevision={savedDocumentRevision.getRevision}
      proposalRecoveryPersistence={proposalRecoveryPersistence}
      onDecisionTaskEvent={onDecisionTaskEvent}
      onDocumentChange={loroReady.ctor ? undefined : edit}
      remotePeers={remotePeers}
      onSelectionChange={handleSelectionChange}
      chromeTheme={theme}
      initialFormatPanelOpen={false}
      initialLeftPanel={initialLeftPanel}
      leftPanel={leftPanel}
      onLeftPanelChange={setLeftPanel}
      initialAiPrompt={promptOnce.current}
      initialAiPayload={payloadOnce.current}
      onInitialAiRequestConsumed={consumeInitialRequest}
      initialFocusTopicId={initialFocusTopicId}
      onNavigateCrossMapHref={(targetMapId, targetTopicId) => navigate(`/app/mindmaps/${targetMapId}?topic=${encodeURIComponent(targetTopicId)}`)}
      aiSeedTitle={promptOnce.current ? aiSeedTitle(promptOnce.current) : undefined}
      aiRuntime={proAiRuntime}
      chatPersistence={chatPersistence}
      sourceTaskPersistence={sourceTaskPersistence}
      onRequestSourceTask={requestSourceTask}
      accountControl={<div className="lm-editor-navigation">
        <button type="button" className="lm-icon-button-sm lm-editor-sidebar-toggle" title={t.workspace.toggleSidebarTitle} aria-label={t.workspace.toggleSidebarAria} aria-controls="lm-workspace-sidebar" onClick={onToggleSidebar}>
          <PanelLeft size={15}/>
        </button>
        <span className="lm-editor-map-title" title={map.title}>{map.title}</span>
        <PeerPresenceStrip peers={remotePeers} label={t.editorWorkspace.onlinePeers} />
        {backlinks.length > 0 && (
          <div ref={backlinksWrapRef} className="lm-editor-popover-anchor">
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => { setBacklinksOpen((v) => !v); setMoreMenuOpen(false); }}
              title={t.editorWorkspace.backlinksBtn}
              aria-label={t.editorWorkspace.backlinksBtn}
              aria-expanded={backlinksOpen}
            >
              <Link2 size={13} /> <span>{backlinks.length}</span>
            </button>
            {backlinksOpen && (
              <div className="lm-editor-popover" role="region" aria-label={t.editorWorkspace.backlinksBtn}>
                <div className="lm-editor-popover-head">{t.editorWorkspace.backlinksHeading(backlinks.length)}</div>
                <div className="lm-editor-popover-list">
                  {backlinks.map((item) => (
                    <button
                      key={`${item.sourceMapId}:${item.sourceTopicId}`}
                      type="button"
                      className="lm-editor-popover-item"
                      onClick={() => {
                        setBacklinksOpen(false);
                        navigate(`/app/mindmaps/${item.sourceMapId}?topic=${encodeURIComponent(item.sourceTopicId)}`);
                      }}
                    >
                      <strong>{item.sourceTitle}</strong>
                      <small>{item.sourceMapTitle}</small>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {session.user && <NodeReview key={`${owner}:${map.id}`} owner={owner} mapId={map.id}/>}
        <button type="button" className="lm-editor-nav-btn" onClick={() => setHistoryOpen(true)} title={t.editorWorkspace.historyBtn}>
          <History size={13}/> <span className="max-xl:sr-only">{t.editorWorkspace.historyBtn}</span>
        </button>
        {map.access === "owner" && (
          <button type="button" className="lm-editor-nav-btn" onClick={onShare} title={t.editorWorkspace.shareBtn}>
            <Share2 size={13}/> <span className="max-xl:sr-only">{t.editorWorkspace.shareBtn}</span>
          </button>
        )}
        {map.access === "owner" && onDelete && (
          <div ref={moreMenuWrapRef} className="lm-editor-popover-anchor">
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => { setMoreMenuOpen((v) => !v); setBacklinksOpen(false); }}
              title={t.editorWorkspace.moreActionsBtn}
              aria-label={t.editorWorkspace.moreActionsBtn}
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
            >
              <MoreHorizontal size={14} />
            </button>
            {moreMenuOpen && (
              <div className="lm-editor-popover lm-editor-more-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="lm-editor-menu-item is-danger"
                  aria-label={t.mapList.deleteAria(map.title)}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onDelete();
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{t.editorWorkspace.deleteBtn}</span>
                </button>
              </div>
            )}
          </div>
        )}
        <AccountControl
          user={session.user}
          onSessionChange={(next) => { changeSession(next); if (!next.user) navigate("/", true); }}
          sync={sync}
          onSync={(useCloud) => void workspace.current?.sync(useCloud)}
          onKeepLocal={() => void workspace.current?.resolveConflictKeepLocal()}
          onLogin={() => navigate("/login")}
          onSaveAsNew={() => {
            const source = workspace.current;
            const title = mapTitle(editorAdapter.getDocument());
            void source?.saveAsNewMap().then((id) => {
              if (id && workspace.current === source) onRecoveredMap(id, title);
            }).catch((reason) => { if (workspace.current === source) setLocalError(errorText(reason, t.sync.localSaveError)); });
          }}
          onExportBackup={() => downloadJson(`loomind-backup-${map.id}.json`, workspace.current?.exportCurrentJson() ?? null)}
          onExportCorrupt={() => {
            const first = workspace.current?.getCorruptRecords()[0];
            if (first) downloadJson(`loomind-corrupt-${map.id}.json`, workspace.current?.exportCorruptRecordJson(first.corruptKey) ?? null);
          }}
          onDiscardCorrupt={() => {
            const first = workspace.current?.getCorruptRecords()[0];
            if (first) void workspace.current?.discardCorrupt(first.corruptKey);
          }}
          onRemoveLocalCache={() => void workspace.current?.removeCleanCache().then((res) => { if (res.removed) navigate("/app"); })}
        />
      </div>}
    />
    {sourceDialogOpen && <SourceTaskDialog mapId={map.id} onSubmit={async (sourceSession) => {
      onDecisionTaskEvent(sourcePreflightEvent(sourceSession));
      await sourceTaskPersistence.save(sourceSession);
      finishSourceDialog(sourceSession);
    }} onClose={() => finishSourceDialog(null)}>
      <PilotJournalPanel journal={pilotJournal} locale={locale} externalError={pilotError}/>
    </SourceTaskDialog>}
    {historyOpen && (
      <Suspense fallback={null}>
        <VersionHistoryDialog
          open={historyOpen}
          owner={owner}
          mapId={map.id}
          mapTitle={map.title}
          currentDoc={editorAdapter.getDocument()}
          theme={theme}
          onRestore={restoreRevision}
          onClose={() => setHistoryOpen(false)}
        />
      </Suspense>
    )}
  </div>;
}

function ViewerEditor({ map, owner, theme, collapseAiNonce = 0, onToggleSidebar, listError, pilotJournal, pilotError, onDecisionTaskEvent }: {
  map: MindmapSummary;
  owner: string;
  theme: UiTheme;
  collapseAiNonce?: number;
  onToggleSidebar: () => void;
  listError: string;
  pilotJournal: DecisionPilotJournal;
  pilotError: string;
  onDecisionTaskEvent: (event: DecisionTaskEvent) => void;
}) {
  const { t } = useI18n();
  const [historyTitle, setHistoryTitle] = useState<string | null>(null);
  const [leftPanel, setLeftPanel] = useState<LeftPanelMode>("none");
  const lastCollapseNonceRef = useRef(collapseAiNonce);
  useEffect(() => {
    if (lastCollapseNonceRef.current === collapseAiNonce) return;
    lastCollapseNonceRef.current = collapseAiNonce;
    setLeftPanel((prev) => (prev === "ai" ? "none" : prev));
  }, [collapseAiNonce]);
  const chatPersistence = useMemo(
    () => createMapAiChatPersistence(owner, map.id, true),
    [owner, map.id],
  );
  return <ReadOnlyMap id={map.id} access={{ owner }} theme={theme} leftPanel={leftPanel} onLeftPanelChange={setLeftPanel} chatPersistence={chatPersistence} onDecisionTaskEvent={onDecisionTaskEvent} listError={listError || pilotError}
    navigation={(title) => <>
        <button type="button" className="lm-icon-button-sm lm-editor-sidebar-toggle" title={t.workspace.toggleSidebarTitle} aria-label={t.workspace.toggleSidebarAria} aria-controls="lm-workspace-sidebar" onClick={onToggleSidebar}>
          <PanelLeft size={15}/>
        </button>
        <span className="lm-editor-map-title" title={title}>{title}</span>
        <NodeReview key={`${owner}:${map.id}`} owner={owner} mapId={map.id}/>
        <PilotJournalControl journal={pilotJournal} error={pilotError}/>
        <button type="button" className="lm-editor-nav-btn" onClick={() => setHistoryTitle(title)} title={t.editorWorkspace.historyBtn}>
          <History size={13}/> <span className="max-xl:sr-only">{t.editorWorkspace.historyBtn}</span>
        </button>
      </>}>
    {historyTitle !== null && (
      <Suspense fallback={null}>
        <VersionHistoryDialog
          open
          owner={owner}
          mapId={map.id}
          mapTitle={historyTitle ?? map.title}
          theme={theme}
          readOnly
          onClose={() => setHistoryTitle(null)}
        />
      </Suspense>
    )}
  </ReadOnlyMap>;
}
