import "./editor-styles.css";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { Activity, Copy, Download, History, Link2, MoreHorizontal, PanelLeft, Save, Share2, ShieldAlert, Trash2, X } from "lucide-react";
import {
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
import { ActivityFeedDialog } from "./ActivityFeedDialog.js";
import { useWebAiRuntime } from "./ai.js";
import { AccountControl } from "./auth/AccountControl.js";
import type { Session } from "./auth/shared.js";
import type { InboxInvite } from "./api.js";
import {
  type CollabAccessChangeEvent,
  type CollabPeer,
  type CollabSession,
  type CollabSyncMeta,
  type PeerViewport,
} from "./drafts/collab.js";
import { knowledgeKey, KnowledgePager, useKnowledgePages } from "./KnowledgePager.js";
import { lazyWithChunkRecovery } from "./chunk-recovery.js";
import { NotificationInbox } from "./NotificationInbox.js";
import { PresenceBar } from "./PresenceBar.js";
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
import { shouldMountEditableEditor } from "./drafts/editor-mount-gate.js";
import { mapTitle, type MapAccess, type MindmapSummary } from "./drafts/shared.js";
import { DEFAULT_STORAGE, DraftWorkspace, type SyncState } from "./drafts/workspace.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { aiSeedTitle } from "./outline.js";
import { AppLink, navigate } from "./navigation.js";
import { loadMapState } from "./persistence.js";
import type { UiTheme } from "./ui.js";

const ReadOnlyMap = lazyWithChunkRecovery(() =>
  import("./ReadOnlyMap.js").then(({ ReadOnlyMap }) => ({ default: ReadOnlyMap })),
);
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

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

interface EditorWorkspaceProps {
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
  initialReviewThreadId?: number | null;
  onConsumeReviewThread?: () => void;
  onConsumeAiPrompt?: () => void;
  onToggleSidebar: () => void;
  onRename: (id: string, title: string) => void;
  onRecoveredMap: (id: string, title: string) => void;
  onCloudSynced?: (id: string) => void;
  onShare: () => void;
  onDuplicate?: () => Promise<void>;
  onDelete?: () => void;
  onAccessChanged?: (mapId: string, nextAccess: MapAccess | null) => void;
  pendingInvites?: InboxInvite[];
  onAcceptInvite?: (invite: InboxInvite) => Promise<void>;
  onDeclineInvite?: (invite: InboxInvite) => Promise<void>;
  cleanupRef?: MutableRefObject<(() => void) | null>;
  listError: string;
  pilotJournal: DecisionPilotJournal;
  pilotError: string;
  onDecisionTaskEvent: (event: DecisionTaskEvent) => void;
  onOpenPlanDialog?: () => void;
}

export function EditorWorkspace(props: EditorWorkspaceProps) {
  if (props.map.access === "viewer") {
    return (
      <ViewerEditor
        map={props.map}
        owner={props.owner}
        session={props.session}
        theme={props.theme}
        collapseAiNonce={props.collapseAiNonce}
        initialFocusTopicId={props.initialFocusTopicId}
        initialReviewThreadId={props.initialReviewThreadId}
        onConsumeReviewThread={props.onConsumeReviewThread}
        onToggleSidebar={props.onToggleSidebar}
        onDuplicate={props.onDuplicate}
        pendingInvites={props.pendingInvites}
        onAcceptInvite={props.onAcceptInvite}
        onDeclineInvite={props.onDeclineInvite}
        listError={props.listError}
        pilotJournal={props.pilotJournal}
        pilotError={props.pilotError}
        onDecisionTaskEvent={props.onDecisionTaskEvent}
      />
    );
  }
  return <EditableEditor {...props} />;
}

function EditableEditor({
  map,
  owner,
  session,
  changeSession,
  theme,
  initialLeftPanel,
  collapseAiNonce = 0,
  initialAiPrompt,
  initialAiPayload,
  initialFocusTopicId,
  initialReviewThreadId = null,
  onConsumeReviewThread,
  onConsumeAiPrompt,
  onToggleSidebar,
  onRename,
  onRecoveredMap,
  onCloudSynced,
  onShare,
  onDuplicate,
  onDelete,
  onAccessChanged,
  pendingInvites,
  onAcceptInvite,
  onDeclineInvite,
  cleanupRef,
  listError,
  pilotJournal,
  pilotError,
  onDecisionTaskEvent,
  onOpenPlanDialog,
}: EditorWorkspaceProps) {
  const { t, locale } = useI18n();
  const proAiRuntime = useWebAiRuntime("pro", onOpenPlanDialog, owner);
  const [initial, setInitial] = useState<{ adapter: SyncAdapter; key: number }>();
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [loroReady, setLoroReady] = useState<{ ctor: typeof LoroSyncAdapter | null; loaded: boolean }>(
    () => cachedLoroState ?? { ctor: null, loaded: false },
  );
  const [remotePeers, setRemotePeers] = useState<CollabPeer[]>([]);
  const [sync, setSync] = useState<SyncState>(() => ({
    label: t.sync.connectingLabel,
    detail: t.sync.connectingDetail,
    status: "connecting",
  }));
  const [localError, setLocalError] = useState("");
  const [dismissedErrorKey, setDismissedErrorKey] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [sourceDialogOpen, setSourceDialogOpen] = useState(false);

  // Live collaboration state: follow mode, presenter spotlight, review signals, mid-session permission changes
  const [followingPeerId, setFollowingPeerId] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [externalCameraTarget, setExternalCameraTarget] = useState<{
    x: number;
    y: number;
    scale: number;
    sheetId?: string;
    nonce: number;
  } | null>(null);
  const [focusTopicRequest, setFocusTopicRequest] = useState<{
    topicId: string;
    sheetId?: string;
    nonce: number;
  } | null>(null);
  const [syncMeta, setSyncMeta] = useState<CollabSyncMeta | null>(null);
  const [permissionChange, setPermissionChange] = useState<{
    kind: "downgraded" | "revoked";
    nextRole: MapAccess | null;
  } | null>(null);
  const [forcedReadOnly, setForcedReadOnly] = useState(false);

  const applyingFollowViewportRef = useRef(false);
  const followNonceRef = useRef(0);
  const focusNonceRef = useRef(0);
  const lastFollowedViewportKeyRef = useRef("");
  const lastSentViewportRef = useRef<PeerViewport | null>(null);
  const activeCollabSessionRef = useRef<CollabSession | null>(null);
  const sessionUnsubsRef = useRef<Array<() => void>>([]);
  const mapAccessRef = useRef<MapAccess>(map.access);
  mapAccessRef.current = map.access;
  const onAccessChangedRef = useRef(onAccessChanged);
  onAccessChangedRef.current = onAccessChanged;

  const sourceDialogResolver = useRef<((session: AiSourceTaskSession | null) => void) | null>(null);
  const requestSourceTask = useCallback(
    () =>
      new Promise<AiSourceTaskSession | null>((resolve) => {
        sourceDialogResolver.current?.(null);
        sourceDialogResolver.current = resolve;
        setSourceDialogOpen(true);
      }),
    [],
  );
  const finishSourceDialog = (sourceSession: AiSourceTaskSession | null) => {
    sourceDialogResolver.current?.(sourceSession);
    sourceDialogResolver.current = null;
    setSourceDialogOpen(false);
  };
  useEffect(() => () => {
    sourceDialogResolver.current?.(null);
    sourceDialogResolver.current = null;
  }, []);

  const links = useKnowledgePages("backlinks", owner, map.localOnly ? undefined : `/api/mindmaps/${map.id}/backlinks`);
  const backlinks = links.entries;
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
  const chatPersistence = useMemo(() => createMapAiChatPersistence(owner, map.id, false), [owner, map.id]);
  const sourceTaskPersistence = useMemo(() => createSourceTaskPersistence(owner, map.id), [owner, map.id]);
  const proposalRecoveryPersistence = useMemo(() => createProposalRecoveryPersistence(owner, map.id), [owner, map.id]);
  const savedDocumentRevision = useMemo(() => createSavedDocumentRevisionTracker(owner, map.id), [owner, map.id]);

  const localOnlyRef = useRef(Boolean(map.localOnly));
  localOnlyRef.current = Boolean(map.localOnly);
  const onCloudSyncedRef = useRef(onCloudSynced);
  onCloudSyncedRef.current = onCloudSynced;

  useEffect(() => {
    if (sync.status === "synced") {
      void chatPersistence.flushPending?.();
      if (localOnlyRef.current) onCloudSyncedRef.current?.(map.id);
    }
  }, [sync.status, chatPersistence, map.id]);

  const attachCollabSession = useCallback((nextSession: CollabSession | null | undefined) => {
    const resolved = nextSession ?? null;
    if (activeCollabSessionRef.current === resolved) return;
    for (const unsub of sessionUnsubsRef.current) unsub();
    sessionUnsubsRef.current = [];
    activeCollabSessionRef.current = resolved;
    if (!resolved) return;

    const initialMeta = resolved.getLastSyncMeta();
    if (initialMeta) setSyncMeta(initialMeta);

    const unsubMeta = resolved.onSyncMeta((meta: CollabSyncMeta) => {
      setSyncMeta(meta);
      if (meta.myRole === "viewer" && mapAccessRef.current !== "viewer") {
        setPermissionChange({ kind: "downgraded", nextRole: "viewer" });
        setForcedReadOnly(true);
        setPresenting(false);
        liveRef.current?.session?.close();
      }
    });
    sessionUnsubsRef.current.push(unsubMeta);

    const unsubAccess = resolved.onAccessChanged((event: CollabAccessChangeEvent) => {
      if (event.kind === "revoked" || event.nextRole === null) {
        setPermissionChange({ kind: "revoked", nextRole: null });
        setForcedReadOnly(true);
        setPresenting(false);
        liveRef.current?.session?.close();
      } else if (event.nextRole === "viewer" && mapAccessRef.current !== "viewer") {
        setPermissionChange({ kind: "downgraded", nextRole: "viewer" });
        setForcedReadOnly(true);
        setPresenting(false);
        liveRef.current?.session?.close();
      }
    });
    sessionUnsubsRef.current.push(unsubAccess);

    if (lastSentViewportRef.current) {
      resolved.setLocalViewport(lastSentViewportRef.current);
    }
  }, []);

  // Also detect permission revocation surfaced by DraftWorkspace remote_unavailable status
  useEffect(() => {
    if (sync.remoteUnavailable || sync.status === "remote_unavailable") {
      setPermissionChange((current) => current ?? { kind: "revoked", nextRole: null });
      setForcedReadOnly(true);
      setPresenting(false);
    }
  }, [sync.remoteUnavailable, sync.status]);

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
    return () => {
      active = false;
    };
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
    setPermissionChange(null);
    setForcedReadOnly(false);
    setFollowingPeerId(null);
    setPresenting(false);
    setSyncMeta(null);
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
    const open = (adapter: SyncAdapter) => {
      setInitial((old) => ({ adapter, key: (old?.key ?? 0) + 1 }));
      queueMicrotask(() => {
        if (active) attachCollabSession(liveRef.current?.session);
      });
    };
    const handlers = {
      open,
      peers: (peers: PeerPresence[]) => {
        if (!active) return;
        setRemotePeers(peers as CollabPeer[]);
        attachCollabSession(liveRef.current?.session);
      },
      refresh: () => current.refreshLive(),
      change: (doc: MindmapDocument, remote: boolean) => {
        if (remote) current.acceptRemoteDocument(doc);
        else current.edit(doc);
        onRename(map.id, mapTitle(doc));
      },
      sessionChanged: (nextSession: CollabSession | undefined) => {
        if (active) attachCollabSession(nextSession);
      },
    };
    const live: LiveDraft | null = loroReady.ctor
      ? new LiveDraft(loroReady.ctor, owner, map.id, displayName, handlers, soloPrivateRef.current)
      : null;
    if (live && localOnlyRef.current) {
      live.markNewLocalSeed(true);
    }
    const trackedCloud = savedDocumentRevision.trackStorage({
      readCloud: live?.read ?? DEFAULT_STORAGE.readCloud,
      writeCloud:
        live?.write ??
        (async () => {
          throw new Error(getWebMessages().editorWorkspace.liveUnavailable);
        }),
    });
    const current: DraftWorkspace = new DraftWorkspace(
      owner,
      map.id,
      live?.show ?? ((doc) => open(new LocalImmerSyncAdapter(doc))),
      setSync,
      setLocalError,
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
      workspaceIdRef.current,
      map.access,
    );
    liveRef.current = live;
    workspace.current = current;
    const stopActive = () => {
      attachCollabSession(null);
      savedDocumentRevision.clear();
      live?.close();
      liveRef.current = null;
      current.close();
      workspace.current = null;
    };
    if (cleanupRef) cleanupRef.current = stopActive;
    void current
      .start()
      .then(() => {
        if (active) {
          attachCollabSession(live?.session);
          setWorkspaceReady(true);
        }
      })
      .catch((reason) => {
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
  }, [
    owner,
    map.id,
    map.access,
    displayName,
    loroReady,
    onRename,
    stateKey,
    cleanupRef,
    savedDocumentRevision,
    attachCollabSession,
  ]);

  const edit = useCallback(
    (document: MindmapDocument) => {
      if (forcedReadOnly) return;
      workspace.current?.edit(document);
      onRename(map.id, mapTitle(document));
    },
    [forcedReadOnly, map.id, onRename],
  );

  const restoreRevision = useCallback(
    (document: MindmapDocument) => {
      if (forcedReadOnly) return;
      initial?.adapter.replaceDocument(document);
    },
    [forcedReadOnly, initial],
  );

  const editorAdapter = initial?.adapter;

  const handleSelectionChange = useCallback((topicIds: string[]) => {
    liveRef.current?.session?.setLocalSelection(topicIds);
  }, []);

  const handleViewportChange = useCallback(
    (viewport: { x: number; y: number; scale: number; sheetId: string }) => {
      lastSentViewportRef.current = viewport;
      liveRef.current?.session?.setLocalViewport(viewport);
      if (followingPeerId && !applyingFollowViewportRef.current) {
        // Local user manually moved the camera; cancel follow mode automatically.
        setFollowingPeerId(null);
      }
    },
    [followingPeerId],
  );

  const handleAiStreamingActiveChange = useCallback((active: boolean) => {
    liveRef.current?.session?.setAiBurstActive(active);
  }, []);

  const jumpToPeer = useCallback((peer: CollabPeer) => {
    if (peer.viewport && Number.isFinite(peer.viewport.x) && Number.isFinite(peer.viewport.y) && peer.viewport.scale > 0) {
      applyingFollowViewportRef.current = true;
      followNonceRef.current += 1;
      setExternalCameraTarget({
        x: peer.viewport.x,
        y: peer.viewport.y,
        scale: peer.viewport.scale,
        sheetId: peer.viewport.sheetId,
        nonce: followNonceRef.current,
      });
      window.setTimeout(() => {
        applyingFollowViewportRef.current = false;
      }, 250);
      return;
    }
    const topicId = peer.selectedTopicIds[0];
    if (topicId) {
      applyingFollowViewportRef.current = true;
      focusNonceRef.current += 1;
      setFocusTopicRequest({
        topicId,
        sheetId: peer.viewport?.sheetId,
        nonce: focusNonceRef.current,
      });
      window.setTimeout(() => {
        applyingFollowViewportRef.current = false;
      }, 250);
    }
  }, []);

  // Follow Mode live viewport/topic tracking
  useEffect(() => {
    if (!followingPeerId) {
      lastFollowedViewportKeyRef.current = "";
      return;
    }
    const peer = remotePeers.find((item) => item.peerId === followingPeerId);
    if (!peer) {
      setFollowingPeerId(null);
      return;
    }
    const key = peer.viewport
      ? `vp:${peer.viewport.sheetId ?? ""}:${Math.round(peer.viewport.x)}:${Math.round(peer.viewport.y)}:${Math.round(peer.viewport.scale * 100)}`
      : `sel:${peer.selectedTopicIds[0] ?? ""}`;
    if (key === lastFollowedViewportKeyRef.current) return;
    lastFollowedViewportKeyRef.current = key;
    jumpToPeer(peer);
  }, [followingPeerId, remotePeers, jumpToPeer]);

  const togglePresenting = useCallback(() => {
    if (forcedReadOnly) return;
    setPresenting((prev) => {
      const next = !prev;
      if (next) setFollowingPeerId(null);
      const session = liveRef.current?.session;
      session?.setPresenting(next);
      if (next && lastSentViewportRef.current) {
        session?.setLocalViewport(lastSentViewportRef.current);
      }
      return next;
    });
  }, [forcedReadOnly]);

  useEffect(() => {
    return () => {
      liveRef.current?.session?.setPresenting(false);
    };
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

  const handleSaveAsNew = useCallback(() => {
    const source = workspace.current;
    if (!editorAdapter || !source) return;
    const title = mapTitle(editorAdapter.getDocument());
    void source
      .saveAsNewMap()
      .then((id) => {
        if (id && workspace.current === source) onRecoveredMap(id, title);
      })
      .catch((reason) => {
        if (workspace.current === source) setLocalError(errorText(reason, t.sync.localSaveError));
      });
  }, [editorAdapter, onRecoveredMap, t.sync.localSaveError]);

  const handleDuplicate = useCallback(async () => {
    if (!onDuplicate || duplicating) return;
    setDuplicating(true);
    try {
      await onDuplicate();
    } catch (reason) {
      setLocalError(errorText(reason, t.mapList.duplicateError));
    } finally {
      setDuplicating(false);
    }
  }, [onDuplicate, duplicating, t.mapList.duplicateError]);

  if (!initial && workspaceReady && sync.status !== "syncing") {
    return (
      <div className="lm-not-found">
        <p role="alert">{t.editorWorkspace.mapUnavailable}</p>
        <button type="button" className="lm-primary-button" onClick={() => void workspace.current?.sync()}>
          {t.common.retry}
        </button>
        <AppLink href="/app" className="lm-text-button">{t.notFound.backToWorkspace}</AppLink>
      </div>
    );
  }

  if (
    !initial ||
    !editorAdapter ||
    !shouldMountEditableEditor({
      hasInitial: Boolean(initial),
      hasEditorAdapter: Boolean(editorAdapter),
      consumedInitialRequest: consumedInitialRequest.current,
      initialPayload: payloadOnce.current,
      workspaceReady,
      localOnly: map.localOnly,
    })
  ) {
    return <div className="lm-loading" role="status">{t.common.openingMap}</div>;
  }

  const activeError = localError || listError || pilotError;
  const showErrorAlert = Boolean(activeError && activeError !== dismissedErrorKey);
  const canShowMoreMenu = Boolean((map.access === "owner" && onDelete) || onDuplicate);

  return (
    <div className="lm-editor-host">
      {permissionChange && (
        <div
          className={`lm-permission-banner is-${permissionChange.kind}`}
          role="alert"
          data-testid="permission-change-banner"
        >
          <div className="lm-permission-banner-copy">
            <ShieldAlert size={16} aria-hidden="true" />
            <div>
              <strong>
                {permissionChange.kind === "downgraded"
                  ? t.editorWorkspace.permissionDowngradedTitle
                  : t.editorWorkspace.permissionRevokedTitle}
              </strong>
              <p>
                {permissionChange.kind === "downgraded"
                  ? t.editorWorkspace.permissionDowngradedDesc
                  : t.editorWorkspace.permissionRevokedDesc}
              </p>
            </div>
          </div>
          <div className="lm-permission-banner-actions">
            <button
              type="button"
              className="lm-secondary-button"
              onClick={() =>
                downloadJson(
                  `loomind-backup-${map.id}.json`,
                  workspace.current?.exportCurrentJson() ?? JSON.stringify(editorAdapter.getDocument(), null, 2),
                )
              }
            >
              <Download size={13} aria-hidden="true" /> {t.sync.exportBackupBtn}
            </button>
            <button type="button" className="lm-primary-button" onClick={handleSaveAsNew}>
              <Save size={13} aria-hidden="true" /> {t.sync.saveAsNewBtn}
            </button>
            {permissionChange.kind === "downgraded" && onAccessChangedRef.current && (
              <button
                type="button"
                className="lm-secondary-button"
                onClick={() => onAccessChangedRef.current?.(map.id, "viewer")}
              >
                {t.editorWorkspace.permissionSwitchReadOnly}
              </button>
            )}
          </div>
        </div>
      )}
      {(!loroReady.ctor || showErrorAlert) && (
        <div className="lm-editor-alerts">
          {!loroReady.ctor && (
            <div className="lm-editor-error" role="status">
              {t.editorWorkspace.liveUnavailable}
            </div>
          )}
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
        readOnly={forcedReadOnly}
        getSavedDocumentRevision={savedDocumentRevision.getRevision}
        proposalRecoveryPersistence={proposalRecoveryPersistence}
        onDecisionTaskEvent={onDecisionTaskEvent}
        onDocumentChange={loroReady.ctor ? undefined : edit}
        remotePeers={remotePeers}
        onSelectionChange={handleSelectionChange}
        onViewportChange={handleViewportChange}
        externalCameraTarget={externalCameraTarget}
        focusTopicRequest={focusTopicRequest}
        onAiStreamingActiveChange={handleAiStreamingActiveChange}
        chromeTheme={theme}
        initialFormatPanelOpen={false}
        initialLeftPanel={initialLeftPanel}
        leftPanel={leftPanel}
        onLeftPanelChange={setLeftPanel}
        initialAiPrompt={promptOnce.current}
        initialAiPayload={payloadOnce.current}
        onInitialAiRequestConsumed={consumeInitialRequest}
        initialFocusTopicId={initialFocusTopicId}
        onNavigateCrossMapHref={(targetMapId, targetTopicId) =>
          navigate(`/app/mindmaps/${targetMapId}?topic=${encodeURIComponent(targetTopicId)}`)
        }
        aiSeedTitle={promptOnce.current ? aiSeedTitle(promptOnce.current) : undefined}
        aiRuntime={proAiRuntime}
        chatPersistence={chatPersistence}
        sourceTaskPersistence={sourceTaskPersistence}
        onRequestSourceTask={requestSourceTask}
        enableVideoPreview
        accountControl={
          <div className="lm-editor-navigation">
            <button
              type="button"
              className="lm-icon-button-sm lm-editor-sidebar-toggle"
              title={t.workspace.toggleSidebarTitle}
              aria-label={t.workspace.toggleSidebarAria}
              aria-controls="lm-workspace-sidebar"
              onClick={onToggleSidebar}
            >
              <PanelLeft size={15} />
            </button>
            <span className="lm-editor-map-title" title={map.title}>
              {map.title}
            </span>
            <PresenceBar
              peers={remotePeers}
              doc={editorAdapter.getDocument()}
              followingPeerId={followingPeerId}
              presenting={presenting}
              canPresent={!forcedReadOnly}
              onJumpToPeer={jumpToPeer}
              onToggleFollowPeer={(peerId) => {
                setFollowingPeerId(peerId);
                if (peerId) setPresenting(false);
              }}
              onTogglePresenting={togglePresenting}
            />
            {(backlinks.length > 0 || links.failed || backlinksOpen) && (
              <div ref={backlinksWrapRef} className="lm-editor-popover-anchor">
                <button
                  type="button"
                  className="lm-editor-nav-btn"
                  onClick={() => {
                    setBacklinksOpen((v) => !v);
                    setMoreMenuOpen(false);
                  }}
                  title={t.editorWorkspace.backlinksBtn}
                  aria-label={t.editorWorkspace.backlinksBtn}
                  aria-expanded={backlinksOpen}
                >
                  <Link2 size={13} /> <span>{links.failed && !backlinks.length ? "!" : backlinks.length}{links.hasMore && "+"}</span>
                </button>
                {backlinksOpen && (
                  <div className="lm-editor-popover lm-backlinks-panel" role="region" aria-label={t.editorWorkspace.backlinksBtn}>
                    <div className="lm-editor-popover-head">{t.editorWorkspace.backlinksHeading(backlinks.length)}{links.hasMore && "+"}</div>
                    <div className="lm-editor-popover-list">
                      {backlinks.map((item) => (
                        <button
                          key={knowledgeKey(item)}
                          type="button"
                          className="lm-editor-popover-item"
                          onClick={() => {
                            setBacklinksOpen(false);
                            navigate(
                              `/app/mindmaps/${item.sourceMapId}?topic=${encodeURIComponent(item.sourceTopicId)}`,
                            );
                          }}
                        >
                          <strong>{item.sourceTitle}</strong>
                          <small>{item.sourceMapTitle}</small>
                        </button>
                      ))}
                    </div>
                    <KnowledgePager page={links} />
                  </div>
                )}
              </div>
            )}
            {session.user && (
              <NodeReview
                key={`${owner}:${map.id}`}
                owner={owner}
                mapId={map.id}
                currentUserEmail={session.user.email}
                liveReviewRevision={syncMeta?.reviewRevision ?? 0}
                liveOpenCount={syncMeta?.openReviewCount}
                liveUnreadCount={syncMeta?.unreadReviewCount}
                initialThreadId={initialReviewThreadId}
                onConsumeInitialThread={onConsumeReviewThread}
                onMarkedRead={() =>
                  setSyncMeta((prev) => (prev ? { ...prev, unreadReviewCount: 0 } : prev))
                }
              />
            )}
            {session.user && (
              <NotificationInbox
                variant="editor"
                pendingInvites={pendingInvites}
                onAcceptInvite={onAcceptInvite}
                onDeclineInvite={onDeclineInvite}
              />
            )}
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => setActivityOpen(true)}
              title={t.editorWorkspace.activityBtn}
              aria-label={t.editorWorkspace.activityBtn}
            >
              <Activity size={13} /> <span className="@max-[1660px]/toolbar:sr-only">{t.editorWorkspace.activityBtn}</span>
            </button>
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => setHistoryOpen(true)}
              title={t.editorWorkspace.historyBtn}
            >
              <History size={13} /> <span className="@max-[1480px]/toolbar:sr-only">{t.editorWorkspace.historyBtn}</span>
            </button>
            {map.access === "owner" && !forcedReadOnly && (
              <button
                type="button"
                className="lm-editor-nav-btn"
                onClick={onShare}
                title={t.editorWorkspace.shareBtn}
              >
                <Share2 size={13} /> <span className="@max-[1280px]/toolbar:sr-only">{t.editorWorkspace.shareBtn}</span>
              </button>
            )}
            {canShowMoreMenu && (
              <div ref={moreMenuWrapRef} className="lm-editor-popover-anchor">
                <button
                  type="button"
                  className="lm-editor-nav-btn"
                  onClick={() => {
                    setMoreMenuOpen((v) => !v);
                    setBacklinksOpen(false);
                  }}
                  title={`${t.editorWorkspace.moreActionsBtn} · ${map.title}`}
                  aria-label={`${t.editorWorkspace.moreActionsBtn} · ${map.title}`}
                  aria-haspopup="menu"
                  aria-expanded={moreMenuOpen}
                >
                  <MoreHorizontal size={14} />
                </button>
                {moreMenuOpen && (
                  <div className="lm-editor-popover lm-editor-more-menu" role="menu">
                    {onDuplicate && !map.localOnly && (
                      <button
                        type="button"
                        role="menuitem"
                        className="lm-editor-menu-item"
                        disabled={duplicating}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void handleDuplicate();
                        }}
                      >
                        <Copy size={13} aria-hidden="true" />
                        <span>{t.editorWorkspace.duplicateBtn}</span>
                      </button>
                    )}
                    {map.access === "owner" && onDelete && (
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
                    )}
                  </div>
                )}
              </div>
            )}
            <AccountControl
              user={session.user}
              onSessionChange={(next) => {
                changeSession(next);
                if (!next.user) navigate("/", true);
              }}
              sync={sync}
              onSync={(useCloud) => void workspace.current?.sync(useCloud)}
              onKeepLocal={() => void workspace.current?.resolveConflictKeepLocal()}
              onLogin={() => navigate("/login")}
              onSaveAsNew={handleSaveAsNew}
              onExportBackup={() =>
                downloadJson(`loomind-backup-${map.id}.json`, workspace.current?.exportCurrentJson() ?? null)
              }
              onExportCorrupt={() => {
                const first = workspace.current?.getCorruptRecords()[0];
                if (first)
                  downloadJson(
                    `loomind-corrupt-${map.id}.json`,
                    workspace.current?.exportCorruptRecordJson(first.corruptKey) ?? null,
                  );
              }}
              onDiscardCorrupt={() => {
                const first = workspace.current?.getCorruptRecords()[0];
                if (first) void workspace.current?.discardCorrupt(first.corruptKey);
              }}
              onRemoveLocalCache={() =>
                void workspace.current?.removeCleanCache().then((res) => {
                  if (res.removed) navigate("/app");
                })
              }
            />
          </div>
        }
      />
      {sourceDialogOpen && (
        <SourceTaskDialog
          mapId={map.id}
          onSubmit={async (sourceSession) => {
            onDecisionTaskEvent(sourcePreflightEvent(sourceSession));
            await sourceTaskPersistence.save(sourceSession);
            finishSourceDialog(sourceSession);
          }}
          onClose={() => finishSourceDialog(null)}
        >
          <PilotJournalPanel journal={pilotJournal} locale={locale} externalError={pilotError} />
        </SourceTaskDialog>
      )}
      {historyOpen && (
        <Suspense fallback={null}>
          <VersionHistoryDialog
            open={historyOpen}
            owner={owner}
            mapId={map.id}
            mapTitle={map.title}
            currentDoc={editorAdapter.getDocument()}
            theme={theme}
            readOnly={forcedReadOnly}
            onRestore={forcedReadOnly ? undefined : restoreRevision}
            onClose={() => setHistoryOpen(false)}
          />
        </Suspense>
      )}
      <ActivityFeedDialog
        target={activityOpen ? { type: "mindmap", id: map.id, name: map.title } : null}
        onClose={() => setActivityOpen(false)}
      />
    </div>
  );
}

function ViewerEditor({
  map,
  owner,
  session,
  theme,
  collapseAiNonce = 0,
  initialFocusTopicId,
  initialReviewThreadId = null,
  onConsumeReviewThread,
  onToggleSidebar,
  onDuplicate,
  pendingInvites,
  onAcceptInvite,
  onDeclineInvite,
  listError,
  pilotJournal,
  pilotError,
  onDecisionTaskEvent,
}: {
  map: MindmapSummary;
  owner: string;
  session: Session;
  theme: UiTheme;
  collapseAiNonce?: number;
  initialFocusTopicId?: string;
  initialReviewThreadId?: number | null;
  onConsumeReviewThread?: () => void;
  onToggleSidebar: () => void;
  onDuplicate?: () => Promise<void>;
  pendingInvites?: InboxInvite[];
  onAcceptInvite?: (invite: InboxInvite) => Promise<void>;
  onDeclineInvite?: (invite: InboxInvite) => Promise<void>;
  listError: string;
  pilotJournal: DecisionPilotJournal;
  pilotError: string;
  onDecisionTaskEvent: (event: DecisionTaskEvent) => void;
  onOpenPlanDialog?: () => void;
}) {
  const { t } = useI18n();
  const [historyTitle, setHistoryTitle] = useState<string | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [leftPanel, setLeftPanel] = useState<LeftPanelMode>("none");
  const lastCollapseNonceRef = useRef(collapseAiNonce);
  useEffect(() => {
    if (lastCollapseNonceRef.current === collapseAiNonce) return;
    lastCollapseNonceRef.current = collapseAiNonce;
    setLeftPanel((prev) => (prev === "ai" ? "none" : prev));
  }, [collapseAiNonce]);
  const chatPersistence = useMemo(() => createMapAiChatPersistence(owner, map.id, true), [owner, map.id]);

  return (
    <Suspense fallback={<div className="lm-loading">{t.editorWorkspace.loadingShared}</div>}>
      <ReadOnlyMap
        id={map.id}
      access={{ owner }}
      theme={theme}
      leftPanel={leftPanel}
      onLeftPanelChange={setLeftPanel}
      chatPersistence={chatPersistence}
      initialFocusTopicId={initialFocusTopicId}
      onDecisionTaskEvent={onDecisionTaskEvent}
      listError={listError || pilotError}
      navigation={(title) => (
        <>
          <button
            type="button"
            className="lm-icon-button-sm lm-editor-sidebar-toggle"
            title={t.workspace.toggleSidebarTitle}
            aria-label={t.workspace.toggleSidebarAria}
            aria-controls="lm-workspace-sidebar"
            onClick={onToggleSidebar}
          >
            <PanelLeft size={15} />
          </button>
          <span className="lm-editor-map-title" title={title}>
            {title}
          </span>
          <NodeReview
            key={`${owner}:${map.id}`}
            owner={owner}
            mapId={map.id}
            currentUserEmail={session.user?.email}
            initialThreadId={initialReviewThreadId}
            onConsumeInitialThread={onConsumeReviewThread}
          />
          {session.user && (
            <NotificationInbox
              variant="editor"
              pendingInvites={pendingInvites}
              onAcceptInvite={onAcceptInvite}
              onDeclineInvite={onDeclineInvite}
            />
          )}
          <PilotJournalControl journal={pilotJournal} error={pilotError} />
          <button
            type="button"
            className="lm-editor-nav-btn"
            onClick={() => setActivityOpen(true)}
            title={t.editorWorkspace.activityBtn}
            aria-label={t.editorWorkspace.activityBtn}
          >
            <Activity size={13} /> <span className="@max-[1660px]/toolbar:sr-only">{t.editorWorkspace.activityBtn}</span>
          </button>
          {onDuplicate && !map.localOnly && (
            <button
              type="button"
              className="lm-editor-nav-btn"
              onClick={() => void onDuplicate()}
              title={t.editorWorkspace.duplicateBtn}
            >
              <Copy size={13} /> <span className="@max-[1660px]/toolbar:sr-only">{t.editorWorkspace.duplicateBtn}</span>
            </button>
          )}
          <button
            type="button"
            className="lm-editor-nav-btn"
            onClick={() => setHistoryTitle(title)}
            title={t.editorWorkspace.historyBtn}
          >
            <History size={13} /> <span className="@max-[1480px]/toolbar:sr-only">{t.editorWorkspace.historyBtn}</span>
          </button>
        </>
      )}
    >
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
      <ActivityFeedDialog
        target={activityOpen ? { type: "mindmap", id: map.id, name: map.title } : null}
        onClose={() => setActivityOpen(false)}
      />
      </ReadOnlyMap>
    </Suspense>
  );
}
