import { Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ArrowRight,
  Command,
  FilePlus2,
  FileText,
  FileUp,
  FolderOpen,
  Globe,
  LayoutGrid,
  Mail,
  Menu,
  PanelLeft,
  Paperclip,
  Plus,
  Search,
  Sparkles,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import type { MindmapDocument } from "@mindmap/core/model";
import type { DecisionTaskEvent, InitialAiPayload } from "@mindmap/editor";
import { createDecisionPilotJournal } from "./sources/pilot-journal.js";
import { PilotJournalDialog } from "./sources/PilotJournalControl.js";
import { sourcePreflightEvent } from "./sources/task-events.js";
import { authRequest } from "./auth/session.js";
import type { Session } from "./auth/shared.js";
import {
  acceptInboxInvite,
  ApiError,
  bootstrapWorkspace,
  createWorkspace,
  declineInboxInvite,
  deleteWorkspace,
  getMindmapSummary,
  leaveWorkspace,
  listInboxInvites,
  listWorkspaces,
  moveMindmap,
  renameWorkspace,
  saveWorkspaceOrder,
  type InboxInvite,
  type WorkspaceSummary,
} from "./api.js";
import { clearLocalAiChatCache, markFreshLocalAiChatMap, seedLocalAiChatCache } from "./drafts/ai-chat.js";
import { deleteCloud, listCloudPage, readCloud, writeCloud } from "./drafts/cloud.js";
import { mapTitle, MAP_ID, type MindmapSummary } from "./drafts/shared.js";
import { ActivityFeedDialog, type ActivityFeedTarget } from "./ActivityFeedDialog.js";
import { duplicateMindmap } from "./collab-api.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { lazyWithChunkRecovery } from "./chunk-recovery.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { NotificationInbox } from "./NotificationInbox.js";
import { WorkspaceAccountMenu, type AccountDialog } from "./WorkspaceAccountMenu.js";
import { formatRelativeTime, WorkspaceMapsView } from "./WorkspaceMapsView.js";
import { WorkspaceTree } from "./WorkspaceTree.js";
import { buildWorkspaceGroups, mapGroupId, mergeMapPage, PERSONAL, recentVisibleMaps, resolveHomeViewAllPath, SHARED, sortMapsByUpdatedAt, spaceFromPath, spacePath, type WorkspaceEntry } from "./workspace-groups.js";
import { RecentMapThumbnail } from "./RecentMapThumbnail.js";
import { AppLink, navigate } from "./navigation.js";
import { aiSeedTitle, documentFromOutline, documentFromTopic } from "./outline.js";
import { OutlineTree } from "./OutlineTree.js";
import {
  analyzeHomeInput,
  buildHomeAiSubmission,
  DEFAULT_HOME_INTENT_CHIPS,
  type OutlineSubmissionMode,
} from "./home-composer.js";
import { confirmUploadCas, CREATION_SEED_WRITER, createLocalMap, deleteLocal, detachLocalWorkspace, listLocalMaps, loadLocal, loadMapState, LocalUpgradeBlockedError, selectMapDraft, updateLocalMapWorkspace } from "./persistence.js";
import { sameDocument } from "@mindmap/core";
import {
  buildSourceTaskSession,
  createNamedSource,
  MAX_NAMED_SOURCES,
  updateNamedSourceText,
  updateNamedSourceVideoUrl,
  type NamedSourceDraft,
} from "./sources/preflight.js";
import { SUPPORTED_IMPORT_EXTENSIONS } from "./file-import-constants.js";
import { createSourceTaskPersistence } from "./sources/storage.js";
import type { ShareTarget } from "./ShareDialog.js";
import { Brand, type ThemePreference, type UiTheme } from "./ui.js";

const NamedSourcePanel = lazyWithChunkRecovery(() =>
  import("./sources/NamedSourcePanel.js").then(({ NamedSourcePanel }) => ({ default: NamedSourcePanel })),
);

const ShareDialog = lazyWithChunkRecovery(() => import("./ShareDialog.js").then(({ ShareDialog }) => ({ default: ShareDialog })));
const McpConnectDialog = lazyWithChunkRecovery(() => import("./McpConnectDialog.js").then(({ McpConnectDialog }) => ({ default: McpConnectDialog })));
const PlanUsageDialog = lazyWithChunkRecovery(() => import("./PlanUsageDialog.js").then(({ PlanUsageDialog }) => ({ default: PlanUsageDialog })));
const DeleteAccountDialog = lazyWithChunkRecovery(() => import("./DeleteAccountDialog.js").then(({ DeleteAccountDialog }) => ({ default: DeleteAccountDialog })));
const WorkspaceCommandK = lazyWithChunkRecovery(() => import("./WorkspaceCommandK.js").then(({ WorkspaceCommandK }) => ({ default: WorkspaceCommandK })));
const TrashMapsView = lazyWithChunkRecovery(() => import("./TrashMapsView.js").then(({ TrashMapsView }) => ({ default: TrashMapsView })));
const TemplatePickerDialog = lazyWithChunkRecovery(() => import("./TemplatePickerDialog.js").then(({ TemplatePickerDialog }) => ({ default: TemplatePickerDialog })));

let inFlightTryImport: Promise<{ id: string; doc: MindmapDocument } | null> | null = null;

function importStagedTryOnce(owner: string): Promise<{ id: string; doc: MindmapDocument } | null> {
  if (inFlightTryImport) return inFlightTryImport;
  inFlightTryImport = (async () => {
    const { clearStagedTryImport, readStagedTryChat, readStagedTryDocument } = await import("./try-handoff.js");
    const importedDoc = readStagedTryDocument();
    const importedChat = importedDoc ? readStagedTryChat() : null;
    if (!importedDoc) {
      clearStagedTryImport();
      return null;
    }
    const id = await createLocalMap(owner, importedDoc, null);
    if (importedChat?.length) {
      seedLocalAiChatCache(owner, id, importedChat);
    }
    clearStagedTryImport();
    try {
      localStorage.removeItem("loomind:sandbox-draft:v1");
    } catch {
      // Ignore storage access errors
    }
    return { id, doc: importedDoc };
  })().finally(() => {
    inFlightTryImport = null;
  });
  return inFlightTryImport;
}

const loadEditorWorkspace = () => import("./EditorWorkspace.js");
const EditorWorkspace = lazyWithChunkRecovery(() => loadEditorWorkspace().then(({ EditorWorkspace }) => ({ default: EditorWorkspace })));
const DEFAULT_TEMPLATE_ID = "blank-organic";
const COMPACT_SHELL_QUERY = "(width < 48rem)";

interface Props {
  route: { pathname: string; search: string };
  session: Session;
  changeSession: (session: Session) => void;
  theme: UiTheme;
  toggleTheme: () => void;
  themePreference: ThemePreference;
  onThemeChange: (preference: ThemePreference) => void;
}

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

const sortMaps = sortMapsByUpdatedAt;

async function resolveRouteMap(owner: string, id: string, cached?: WorkspaceEntry): Promise<MindmapSummary> {
  if (cached?.hasPendingDraft) {
    const state = await loadMapState(owner, id);
    const draft = selectMapDraft(state)?.draft;
    if (!state.synced && draft?.dirty && draft.revision === 0 && state.drafts.every((item) => item.baseRevision === 0)) {
      return { ...cached, localOnly: true };
    }
  }
  try {
    return await getMindmapSummary(owner, id);
  } catch (error) {
    if (cached && error instanceof ApiError && error.status === 0 && !navigator.onLine) return cached;
    throw error;
  }
}

export function WorkspaceApp({ route, session, changeSession, theme, toggleTheme, themePreference, onThemeChange }: Props) {
  const { t, locale, toggleLocale } = useI18n();
  const owner = session.user!.id;
  const pilotJournal = useMemo(() => createDecisionPilotJournal(owner), [owner]);
  const [pilotError, setPilotError] = useState("");
  const onDecisionTaskEvent = useCallback((event: DecisionTaskEvent) => {
    void pilotJournal.record(event).catch(() => {
      setPilotError(locale.startsWith("zh") ? "本机任务日志记录失败；导图操作已继续。请检查浏览器存储。" : "Local task logging failed; map actions continued. Check browser storage.");
    });
  }, [pilotJournal, locale]);
  const [maps, setMaps] = useState<WorkspaceEntry[]>([]);
  const [localFailure, setLocalFailure] = useState<"blocked" | "unavailable" | null>(null);
  const [lookupFailure, setLookupFailure] = useState<{ id: string; missing: boolean } | null>(null);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [inboxInvites, setInboxInvites] = useState<InboxInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [cloudHydrated, setCloudHydrated] = useState(false);
  const [cloudPage, setCloudPage] = useState<{ nextCursor?: string } | null>(null);
  const [pageBusy, setPageBusy] = useState(false);
  const pageRequest = useRef<{ cursor?: string } | null>(null);
  const partial = !cloudPage || Boolean(cloudPage.nextCursor);
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(() => {
    try { return localStorage.getItem(`loomind:space:${owner}`) || null; }
    catch { return null; }
  });
  const [workspaceOrder, setWorkspaceOrder] = useState<string[] | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [orderError, setOrderError] = useState("");
  const [pendingAiPayload, setPendingAiPayload] = useState<InitialAiPayload | undefined>(undefined);
  const [autoOpenAiMapId, setAutoOpenAiMapId] = useState<string | null>(null);
  const [collapseAiNonce, setCollapseAiNonce] = useState(0);
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  const [activityTarget, setActivityTarget] = useState<ActivityFeedTarget | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "delete-map"; map: MindmapSummary }
    | { kind: "delete-space"; space: WorkspaceSummary; ownedMapCount: number; trashOwnedMaps: boolean }
    | { kind: "leave-space"; space: WorkspaceSummary }
    | null
  >(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountDialog, setAccountDialog] = useState<AccountDialog | null>(null);
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  const [renameSpaceTarget, setRenameSpaceTarget] = useState<WorkspaceSummary | null>(null);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [templateTargetSpaceId, setTemplateTargetSpaceId] = useState<string | null>(null);
  const [importingFile, setImportingFile] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    name: string; document: MindmapDocument; warnings: string[]; workspaceId: string | null;
  } | null>(null);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const editorCleanupRef = useRef<(() => void) | null>(null);
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const importTargetSpaceRef = useRef<string | null>(null);
  const pendingSourceSeedRef = useRef<{ key: string; mapId: string; document: MindmapDocument } | null>(null);

  const editorMatch = /^\/app\/mindmaps\/([^/]+)$/.exec(route.pathname);
  const mapId = editorMatch?.[1] ?? null;
  const searchParams = useMemo(() => new URLSearchParams(route.search), [route.search]);
  useEffect(() => {
    if (searchParams.get("billing") !== "success") return;
    setAccountDialog("plan");
    const params = new URLSearchParams(window.location.search);
    params.delete("billing");
    const q = params.toString();
    history.replaceState(null, "", `${window.location.pathname}${q ? `?${q}` : ""}`);
  }, [searchParams]);
  const initialFocusTopicId = searchParams.get("topic") ?? undefined;
  const rawReviewParam = searchParams.get("review");
  const initialReviewThreadId =
    rawReviewParam && /^[1-9]\d*$/.test(rawReviewParam) ? Number(rawReviewParam) : null;
  const consumeReviewThread = useCallback(() => {
    if (!mapId) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("review")) return;
    params.delete("review");
    const q = params.toString();
    history.replaceState(null, "", `/app/mindmaps/${mapId}${q ? `?${q}` : ""}`);
  }, [mapId]);

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia(COMPACT_SHELL_QUERY).matches) setMobileOpen((open) => !open);
    else setSidebarCollapsed((collapsed) => !collapsed);
  }, []);

  useEffect(() => { setAccountOpen(false); }, [route.pathname, sidebarCollapsed, mobileOpen]);

  useEffect(() => {
    const mobile = window.matchMedia(COMPACT_SHELL_QUERY);
    const closeOverlays = () => { setMobileOpen(false); setAccountOpen(false); };
    mobile.addEventListener("change", closeOverlays);
    return () => mobile.removeEventListener("change", closeOverlays);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const opener = document.querySelector<HTMLButtonElement>('.lm-app-column [aria-controls="lm-workspace-sidebar"]');
    const drawer = drawerClose.current?.closest("aside");
    drawerClose.current?.focus();
    const mobile = window.matchMedia(COMPACT_SHELL_QUERY);
    return () => {
      const focused = document.activeElement;
      if (mobile.matches && (focused === document.body || drawer?.contains(focused)) && opener?.getClientRects().length) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [mobileOpen]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setCloudHydrated(false);
    setListError("");
    const failures: string[] = [];
    const messages = getWebMessages().workspace;

    const loadLocalSide = async (): Promise<WorkspaceEntry[]> => {
      let local = await listLocalMaps(owner);
      if (!local.length) {
        const legacy = await loadLocal(owner);
        if (legacy) {
          const id = await createLocalMap(owner, legacy.document, null);
          local = [{ id, title: mapTitle(legacy.document), updatedAt: "", workspaceId: null, access: "owner", hasPendingDraft: true }];
        }
      }
      return local.map((item) => ({ ...item, cached: true }));
    };

    const localPromise = loadLocalSide().catch((reason) => {
      if (active) setLocalFailure(reason instanceof LocalUpgradeBlockedError ? "blocked" : "unavailable");
      return null;
    });

    const cloudPromise = bootstrapWorkspace(owner).catch((reason) => {
      failures.push(errorText(reason, messages.readCloudError));
      return null;
    });

    void localPromise.then((local) => {
      if (!active || !local) return;
      setMaps((current) => {
        if (current.length > 0) return current;
        return sortMaps(local);
      });
      if (failures.length > 0) setListError(failures.join(" "));
      setLoading(false);
    });

    // Stage 2: hydrate cloud bootstrap (maps, workspaces, order, inbox invites) in 1 request.
    void Promise.all([localPromise, cloudPromise]).then(async ([local, bootstrap]) => {
      if (!active || !local) return;
      if (bootstrap) {
        setCloudPage({ nextCursor: bootstrap.nextMapsCursor });
        setMaps((current) => {
          const hydrated = new Map(local.map((item) => [item.id, item]));
          for (const item of current) hydrated.set(item.id, item);
          return mergeMapPage(Array.from(hydrated.values()), local, bootstrap.maps, false);
        });
        setWorkspaces(bootstrap.workspaces);
        setInboxInvites(bootstrap.inboxInvites);
        setWorkspaceOrder(bootstrap.order);
        setActiveWorkspaceId((current) =>
          bootstrap.workspaces.some((space) => space.id === current && space.role !== "viewer") ? current : null,
        );
      }
      setListError(failures.join(" "));
      setCloudHydrated(true);
      setLoading(false);

      if (new URLSearchParams(window.location.search).get("importTry") === "1") {
        try {
          const imported = await importStagedTryOnce(owner);
          if (!active) return;
          if (imported) {
            setMaps((current) => sortMaps([
              { id: imported.id, title: mapTitle(imported.doc), updatedAt: new Date().toISOString(), workspaceId: null, access: "owner" },
              ...current.filter((item) => item.id !== imported.id),
            ]));
            setActiveWorkspaceId(null);
            navigate(`/app/mindmaps/${imported.id}`, true);
          } else {
            navigate("/app", true);
          }
        } catch (reason) {
          if (active) {
            const detail = errorText(reason, messages.readLocalError);
            setListError((current) => [current, detail].filter(Boolean).join(" "));
          }
        }
      }
    });

    return () => { active = false; };
  }, [owner]);

  useEffect(() => {
    try { localStorage.setItem(`loomind:space:${owner}`, activeWorkspaceId ?? ""); } catch { /* Optional preference. */ }
  }, [owner, activeWorkspaceId]);

  // Refresh pending direct invitations when the user returns to the tab (throttled to avoid focus storms)
  useEffect(() => {
    let active = true;
    let lastRefreshAt = Date.now();
    const refreshInbox = () => {
      const now = Date.now();
      if (now - lastRefreshAt < 15_000) return;
      lastRefreshAt = now;
      void listInboxInvites().then((items) => { if (active) setInboxInvites(items); }).catch(() => {});
    };
    window.addEventListener("focus", refreshInbox);
    return () => { active = false; window.removeEventListener("focus", refreshInbox); };
  }, [owner]);

  // Global shortcuts: [ toggles sidebar, Cmd/Ctrl+K opens Workspace CommandK when outside editor
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      const inInput = event.target instanceof HTMLElement &&
        (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName));

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !mapId) {
        event.preventDefault();
        setCmdkOpen((open) => !open);
      } else if (event.key === "[" && !event.ctrlKey && !event.metaKey && !event.altKey && !inInput) {
        event.preventDefault();
        toggleSidebar();
      } else if (event.key.toLowerCase() === "n" && !event.ctrlKey && !event.metaKey && !event.altKey && !inInput && !mapId) {
        event.preventDefault();
        navigate("/app");
        window.setTimeout(() => document.getElementById("lm-home-prompt")?.focus(), 0);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [mapId, toggleSidebar]);

  const cancelPaging = useCallback(() => {
    pageRequest.current = null;
    setPageBusy(false);
  }, []);
  useEffect(() => {
    cancelPaging();
    return () => { pageRequest.current = null; };
  }, [cancelPaging, route.pathname]);

  async function loadMapsPage(cursor?: string) {
    if (cursor && (pageRequest.current || cursor !== cloudPage?.nextCursor)) return;
    const request = { cursor };
    pageRequest.current = request;
    setPageBusy(true);
    try {
      const page = await listCloudPage(owner, cursor);
      if (pageRequest.current !== request) return;
      setMaps((current) => mergeMapPage(current, maps, page.items, Boolean(cursor)));
      setCloudPage({ nextCursor: page.nextCursor });
      setListError("");
    } catch (reason) {
      if (pageRequest.current === request) setListError(errorText(reason, t.workspace.readCloudError));
    } finally {
      if (pageRequest.current === request) cancelPaging();
    }
  }

  const sortedMaps = useMemo(() => sortMaps(maps), [maps]);
  const pageId = spaceFromPath(route.pathname);
  const groups = useMemo(
    () =>
      buildWorkspaceGroups(workspaces, sortedMaps, workspaceOrder ?? [], t.common.myMaps, t.workspace.navShared, {
        pendingInviteCount: inboxInvites.length,
        partial,
        pageId,
      }),
    [workspaces, sortedMaps, workspaceOrder, t.common.myMaps, t.workspace.navShared, inboxInvites.length, pageId, partial],
  );
  const pageGroup = pageId ? groups.byId.get(pageId) : undefined;
  const entry = mapId && MAP_ID.test(mapId) ? maps.find((item) => item.id === mapId) : undefined;
  const activeMap = entry?.cached ? undefined : entry;
  useEffect(() => {
    setLookupFailure(null);
    if (!mapId || !MAP_ID.test(mapId) || activeMap || !cloudHydrated || localFailure) return;
    let current = true;
    void resolveRouteMap(owner, mapId, entry).then((summary) => {
      if (!current) return;
      setMaps((items) => sortMaps([{ ...summary, cached: false }, ...items.filter((item) => item.id !== mapId)]));
    }).catch((error) => {
      if (!current) return;
      if (!(error instanceof ApiError)) {
        setLocalFailure(error instanceof LocalUpgradeBlockedError ? "blocked" : "unavailable");
        return;
      }
      setLookupFailure({ id: mapId, missing: error.status === 404 });
    });
    return () => { current = false; };
  }, [owner, mapId, entry, activeMap, cloudHydrated, localFailure, lookupAttempt]);
  const browsedGroup = activeMap ? groups.byId.get(mapGroupId(activeMap, groups.byId)) : pageGroup;
  const selected = browsedGroup ?? (route.pathname === "/app" ? groups.byId.get(activeWorkspaceId ?? PERSONAL) : undefined);
  const recent = useMemo(() => recentVisibleMaps(sortedMaps, 6), [sortedMaps]);
  const homeViewAllPath = useMemo(() => resolveHomeViewAllPath(groups), [groups]);

  useEffect(() => {
    if (!browsedGroup) return;
    const space = browsedGroup.workspace;
    setActiveWorkspaceId(space && space.role !== "viewer" ? space.id : null);
  }, [browsedGroup]);

  const prevMapIdRef = useRef<string | null>(mapId);
  useEffect(() => {
    if (prevMapIdRef.current && prevMapIdRef.current !== mapId && autoOpenAiMapId === prevMapIdRef.current) {
      setAutoOpenAiMapId(null);
    }
    prevMapIdRef.current = mapId;
  }, [mapId, autoOpenAiMapId]);

  const handleSidebarOpenMap = useCallback((targetMapId: string) => {
    setAutoOpenAiMapId(null);
    if (targetMapId === mapId) {
      setCollapseAiNonce((n) => n + 1);
    }
  }, [mapId]);

  async function createMap(document: MindmapDocument, workspaceId: string | null, aiInput?: string | InitialAiPayload) {
    const sourcePayload = typeof aiInput === "object" && aiInput.sourceTask ? aiInput : undefined;
    const seedKey = sourcePayload ? JSON.stringify([owner, sourcePayload.sourceTask!.selectionHash, sourcePayload.sourceTask!.mode, sourcePayload.prompt, workspaceId]) : "";
    const pendingSeed = sourcePayload && pendingSourceSeedRef.current?.key === seedKey ? pendingSourceSeedRef.current : null;
    if (pendingSeed) document = pendingSeed.document;
    else if (sourcePayload) {
      const task = sourcePayload.sourceTask!;
      // The cloud seed precedes AI/collaboration, giving old writers a protected
      // marker baseline. Retries reuse this exact document and task identity.
      document = { ...document, sheets: document.sheets.map((sheet) => sheet.id === document.activeSheetId
        ? { ...sheet, sourceTask: { version: 1, taskId: task.taskId, selectionHash: task.selectionHash, mode: task.mode } } : sheet) };
    }
    const id = pendingSeed?.mapId ?? await createLocalMap(owner, document, workspaceId);
    if (sourcePayload) {
      pendingSourceSeedRef.current = { key: seedKey, mapId: id, document };
      const task = { ...sourcePayload.sourceTask!, mapId: id,
        taskId: document.sheets.find((sheet) => sheet.id === document.activeSheetId)?.sourceTask?.taskId ?? sourcePayload.sourceTask!.taskId };
      onDecisionTaskEvent(sourcePreflightEvent({ task, sourcePassages: sourcePayload.sourcePassages!, prompt: sourcePayload.prompt }));
      await createSourceTaskPersistence(owner, id).save({ task, sourcePassages: sourcePayload.sourcePassages!, prompt: sourcePayload.prompt });
      let revision: number;
      let recoveredNewerDocument = false;
      try { revision = await writeCloud(owner, id, 0, document, workspaceId); }
      catch (reason) {
        // A lost save acknowledgement must not create another map or replace a newer map.
        const cloud = await readCloud(owner, id).catch(() => null);
        if (!cloud?.document || cloud.revision < 1) throw reason;
        if (!sameDocument(cloud.document, document)) {
          document = cloud.document;
          recoveredNewerDocument = true;
        }
        revision = cloud.revision;
      }
      const acknowledged = await confirmUploadCas(owner, id, CREATION_SEED_WRITER, { sentGen: 1, newRevision: revision, document, workspaceId, access: "owner" });
      // Another tab may already have edited this seed. Open it for explicit continuation.
      aiInput = recoveredNewerDocument || acknowledged.preservedNewerDraft || acknowledged.syncedRevision > revision ? undefined : { ...sourcePayload, sourceTask: task };
      pendingSourceSeedRef.current = null;
    }
    openCreatedMap(id, mapTitle(document), workspaceId, aiInput, sourcePayload ? undefined : { localOnly: true });
    if (!sourcePayload) {
      markFreshLocalAiChatMap(owner, id);
    }
  }

  const triggerFileImport = useCallback((workspaceId: string | null) => {
    importTargetSpaceRef.current = workspaceId;
    importFileInputRef.current?.click();
  }, []);

  const openTemplatePicker = useCallback((workspaceId: string | null) => {
    setTemplateTargetSpaceId(workspaceId);
    setTemplateDialogOpen(true);
  }, []);

  async function handleImportedFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || importingFile) return;
    setImportingFile(true);
    setActionError("");
    try {
      const workspaceId = importTargetSpaceRef.current;
      const { importMindmapFileWithWarnings } = await import("./file-import.js");
      const result = await importMindmapFileWithWarnings(file);
      if (importFileInputRef.current !== input) return;
      if (result.warnings.length) setPendingImport({ ...result, name: file.name, workspaceId });
      else await finishFileImport(result.document, workspaceId);
    } catch (reason) {
      setActionError(errorText(reason, t.home.createError));
    } finally {
      setImportingFile(false);
    }
  }

  async function finishFileImport(document: MindmapDocument, workspaceId: string | null) {
    if (workspaceId && !workspaces.some((space) => space.id === workspaceId && space.role !== "viewer")) {
      throw new Error(t.home.createError);
    }
    await createMap(document, workspaceId);
  }

  function openCreatedMap(
    id: string,
    title: string,
    workspaceId: string | null,
    aiInput?: string | InitialAiPayload,
    options?: { localOnly?: boolean },
  ) {
    const basePayload: InitialAiPayload | undefined =
      typeof aiInput === "string"
        ? (aiInput.trim() ? { prompt: aiInput } : undefined)
        : aiInput;
    const payload: InitialAiPayload | undefined =
      basePayload && options?.localOnly && !basePayload.sourceTask
        ? { ...basePayload, skipInitialHistoryLoad: true }
        : basePayload;
    setMaps((current) => [
      { id, title, updatedAt: new Date().toISOString(), workspaceId, access: "owner", ...(options?.localOnly ? { localOnly: true } : {}) },
      ...current,
    ]);
    setActiveWorkspaceId(workspaceId);
    setPendingAiPayload(payload);
    setAutoOpenAiMapId(id);
    navigate(`/app/mindmaps/${id}`);
  }

  async function createSpace(name: string) {
    const space = await createWorkspace(name);
    setWorkspaces((current) => [space, ...current]);
    setActiveWorkspaceId(space.id);
    setMobileOpen(false);
    navigate(spacePath(space.id));
    setActionError("");
  }

  async function renameSpace(space: WorkspaceSummary, name: string) {
    const updated = await renameWorkspace(space.id, name);
    setWorkspaces((current) => current.map((item) => item.id === space.id ? { ...item, name: updated.name } : item));
    setActionError("");
  }

  async function reorderWorkspaces(next: string[]) {
    if (!workspaceOrder || savingOrder) return false;
    setSavingOrder(true);
    setOrderError("");
    setWorkspaceOrder(next);
    try { setWorkspaceOrder(await saveWorkspaceOrder(owner, next)); return true; }
    catch (reason) {
      setWorkspaceOrder(workspaceOrder);
      setOrderError(errorText(reason, t.workspace.orderFailed));
      return false;
    } finally { setSavingOrder(false); }
  }

  async function moveMap(map: MindmapSummary, workspaceId: string) {
    const nextSpaceId = workspaceId === PERSONAL ? null : workspaceId;
    await moveMindmap(workspaceId, map.id);
    await updateLocalMapWorkspace(owner, map.id, nextSpaceId);
    setMaps((current) => current.map((item) => item.id === map.id ? { ...item, workspaceId: nextSpaceId } : item));
  }

  async function duplicateMap(map: MindmapSummary, workspaceId: string | null) {
    const copy = await duplicateMindmap(owner, map.id, { workspaceId });
    openCreatedMap(copy.id, copy.title, copy.workspaceId);
  }

  const markMapCloudSynced = useCallback((syncedId: string) => {
    setMaps((current) =>
      current.some((item) => item.id === syncedId && item.localOnly)
        ? current.map((item) => (item.id === syncedId ? { ...item, localOnly: false } : item))
        : current,
    );
  }, []);

  const handleMapAccessChanged = useCallback((targetMapId: string, nextAccess: MindmapSummary["access"] | null) => {
    if (nextAccess === null) {
      setMaps((current) => current.filter((item) => item.id !== targetMapId));
      return;
    }
    setMaps((current) =>
      current.map((item) => (item.id === targetMapId ? { ...item, access: nextAccess } : item)),
    );
  }, []);

  const handleWorkspaceOwnershipTransferred = useCallback((workspaceId: string) => {
    setWorkspaces((current) =>
      current.map((space) => (space.id === workspaceId ? { ...space, role: "editor" } : space)),
    );
  }, []);

  async function deleteSpace(space: WorkspaceSummary, trashOwnedMaps = false) {
    await deleteWorkspace(space.id, { trashOwnedMaps });
    cancelPaging();
    const ownedInSpace = maps.filter((item) => item.workspaceId === space.id && item.access === "owner");
    const closingActiveMap = Boolean(
      activeMap &&
      activeMap.workspaceId === space.id &&
      (trashOwnedMaps || activeMap.access !== "owner"),
    );
    if (closingActiveMap) editorCleanupRef.current?.();
    if (trashOwnedMaps) {
      await Promise.all(ownedInSpace.map(async (item) => {
        await deleteLocal(owner, item.id).catch(() => {});
        clearLocalAiChatCache(owner, item.id);
      }));
    } else {
      await detachLocalWorkspace(owner, space.id).catch(() => {});
    }
    setWorkspaces((current) => current.filter((item) => item.id !== space.id));
    setMaps((current) => current.flatMap((item) => {
      if (item.workspaceId !== space.id) return [item];
      if (item.access !== "owner" || trashOwnedMaps) return [];
      return [{ ...item, workspaceId: null }];
    }));
    setWorkspaceOrder((current) => current ? current.filter((id) => id !== space.id) : current);
    if (activeWorkspaceId === space.id) setActiveWorkspaceId(null);
    if (pageId === space.id || closingActiveMap) {
      navigate(spacePath(PERSONAL), true);
    }
  }

  async function leaveSpace(space: WorkspaceSummary) {
    await leaveWorkspace(space.id);
    cancelPaging();
    const losingActiveMap = Boolean(activeMap && activeMap.workspaceId === space.id && activeMap.access !== "owner");
    if (losingActiveMap) editorCleanupRef.current?.();
    setWorkspaces((current) => current.filter((item) => item.id !== space.id));
    setMaps((current) => current.filter((item) => item.workspaceId !== space.id || item.access === "owner"));
    setWorkspaceOrder((current) => current ? current.filter((id) => id !== space.id) : current);
    if (activeWorkspaceId === space.id) setActiveWorkspaceId(null);
    if (pageId === space.id || losingActiveMap) {
      navigate(spacePath(PERSONAL), true);
    }
  }

  async function acceptDirectInvite(invite: InboxInvite) {
    const result = await acceptInboxInvite(invite.id);
    setInboxInvites((current) => current.filter((item) => item.id !== invite.id));
    const [, spaces] = await Promise.all([loadMapsPage(), listWorkspaces().catch(() => null)]);
    if (spaces) setWorkspaces(spaces);
    navigate(result.type === "mindmap" ? `/app/mindmaps/${result.id}` : spacePath(result.id));
  }

  async function declineDirectInvite(invite: InboxInvite) {
    await declineInboxInvite(invite.id);
    setInboxInvites((current) => current.filter((item) => item.id !== invite.id));
  }

  async function deleteMap(map: MindmapSummary) {
    const returnPath = spacePath(mapGroupId(map, groups.byId));
    const isCurrent = map.id === mapId;
    try { await deleteCloud(owner, map.id); }
    catch (reason) {
      if (!(reason instanceof Error && "status" in reason && reason.status === 404)) throw reason;
    }
    if (isCurrent) editorCleanupRef.current?.();
    await deleteLocal(owner, map.id);
    clearLocalAiChatCache(owner, map.id);
    setMaps((current) => current.filter((item) => item.id !== map.id));
    if (isCurrent) navigate(returnPath, true);
  }

  const requestDeleteMap = useCallback((map: MindmapSummary) => {
    setMobileOpen(false);
    setConfirmAction({ kind: "delete-map", map });
  }, []);

  const requestRenameSpace = useCallback((space: WorkspaceSummary) => {
    setMobileOpen(false);
    setRenameSpaceTarget(space);
  }, []);

  const requestDeleteSpace = useCallback((space: WorkspaceSummary) => {
    setMobileOpen(false);
    const ownedMapCount = partial ? 0 : maps.filter((item) => item.workspaceId === space.id && item.access === "owner").length;
    setConfirmAction({ kind: "delete-space", space, ownedMapCount, trashOwnedMaps: false });
  }, [maps, partial]);

  const requestLeaveSpace = useCallback((space: WorkspaceSummary) => {
    setMobileOpen(false);
    setConfirmAction({ kind: "leave-space", space });
  }, []);

  const lastTouchRef = useRef<Map<string, number>>(new Map());
  const rename = useCallback((id: string, title: string) => {
    const now = Date.now();
    setMaps((current) => {
      const existing = current.find((item) => item.id === id);
      if (!existing) return current;
      const titleChanged = existing.title !== title;
      const lastTouched = lastTouchRef.current.get(id) ?? 0;
      if (!titleChanged && now - lastTouched < 30_000) return current;
      lastTouchRef.current.set(id, now);
      return current.map((item) => item.id === id ? { ...item, title, updatedAt: new Date(now).toISOString() } : item);
    });
  }, []);

  // Pre-warm editor bundle and streaming Loro WASM during idle time so opening a map is instant.
  useEffect(() => {
    if (loading || mapId) return;
    const prefetch = () => {
      void loadEditorWorkspace();
      void import("@mindmap/core/loro");
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(prefetch, { timeout: 2500 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(prefetch, 800);
    return () => window.clearTimeout(timer);
  }, [loading, mapId]);

  const consumeAiPrompt = useCallback(() => setPendingAiPayload(undefined), []);

  async function logout() {
    const next = await authRequest<Session>("logout");
    changeSession(next);
    navigate("/", true);
  }

  if (localFailure) return (
    <main className="lm-not-found">
      <p role="alert">{localFailure === "unavailable" ? t.workspace.readLocalError : locale.startsWith("zh")
        ? "本机导图存储升级被阻塞。请关闭其他 Loomind 标签页后重试。未同步的草稿仍保留在本机。"
        : "Local storage upgrade is blocked. Close other Loomind tabs and retry. Unsynced drafts remain on this device."}</p>
      <button type="button" className="lm-primary-button" onClick={() => window.location.reload()}>{t.common.retry}</button>
      <button type="button" className="lm-secondary-button" onClick={() => void logout().catch((reason) => setActionError(errorText(reason, t.workspace.logoutFailed)))}>{t.workspace.logoutTitle}</button>
      {actionError && <p role="alert">{actionError}</p>}
    </main>
  );
  if (loading) return <div className="lm-loading">{t.common.openingWorkspace}</div>;

  return <div className={`lm-app-shell ${sidebarCollapsed ? "is-sidebar-collapsed" : ""}`}>
    <aside id="lm-workspace-sidebar" className={`lm-sidebar ${mobileOpen ? "is-open" : ""}`} aria-label={t.workspace.sidebarAria}
      onKeyDown={(event) => { if (mobileOpen && event.key === "Escape") setMobileOpen(false); }}>
      <div className="lm-sidebar-head">
        <Brand to="/app" compact onClick={() => setMobileOpen(false)}/>
        <button type="button" className="lm-icon-button-sm lm-sidebar-collapse-btn" title={t.workspace.toggleSidebarTitle} aria-label={t.workspace.toggleSidebarAria} onClick={() => setSidebarCollapsed(true)}><PanelLeft size={15}/></button>
        <button ref={drawerClose} type="button" className="lm-mobile-close" aria-label={t.workspace.closeSidebarAria} onClick={() => setMobileOpen(false)}><X size={15}/></button>
      </div>

      <nav className="lm-sidebar-nav" aria-label={t.workspace.mainNavAria}>
        <button type="button" className="lm-nav-item lm-nav-search" onClick={() => { setMobileOpen(false); setCmdkOpen(true); }}>
          <Search size={14}/><span>{t.workspace.navSearch}</span><kbd><Command size={10}/>K</kbd>
        </button>
        <AppLink href="/app" className={`lm-nav-item ${route.pathname === "/app" ? "is-active" : ""}`} onClick={() => setMobileOpen(false)}>
          <SquarePen size={14}/><span>{t.workspace.navHome}</span><kbd>N</kbd>
        </AppLink>
        <NotificationInbox
          variant="sidebar"
          pendingInvites={inboxInvites}
          onAcceptInvite={acceptDirectInvite}
          onDeclineInvite={declineDirectInvite}
          onAfterNavigate={() => setMobileOpen(false)}
        />
      </nav>

      <div className="lm-sidebar-scroll">
        <section className="lm-sidebar-section" aria-label={t.workspace.libraryAria}>
          <div className="lm-sidebar-section-title">
            <span>{t.workspace.libraryEyebrow}</span>
          </div>
          <WorkspaceTree groups={groups.library} selectedId={selected?.id} mapId={mapId} pendingInviteCount={inboxInvites.length} onNavigate={() => setMobileOpen(false)} onOpenMap={handleSidebarOpenMap} onDeleteMap={requestDeleteMap}/>
          <AppLink href="/app/trash" className="lm-nav-item lm-sidebar-trash" onClick={() => setMobileOpen(false)}
            aria-current={route.pathname === "/app/trash" ? "page" : undefined}>
            <Trash2 size={13} className="lm-space-icon" aria-hidden="true"/><span>{t.trash.navLabel}</span>
          </AppLink>
        </section>

        <section className="lm-sidebar-section" aria-label={t.workspace.selectSpaceAria}>
          <div className="lm-sidebar-section-title">
            <span>{t.workspace.spacesEyebrow}</span>
            <button type="button" className="lm-sidebar-section-action" title={t.workspace.newSpace} aria-label={t.workspace.newSpace}
              onClick={() => setWorkspaceDialogOpen(true)}><Plus size={12}/></button>
          </div>
          {groups.workspaces.length > 0 ? (
            <WorkspaceTree groups={groups.workspaces} selectedId={selected?.id} mapId={mapId} onNavigate={() => setMobileOpen(false)} onOpenMap={handleSidebarOpenMap}
              onReorder={workspaceOrder && !savingOrder ? reorderWorkspaces : undefined}
              onRenameSpace={requestRenameSpace}
              onShare={(space) => setShareTarget({ type: "workspace", id: space.id, name: space.name })}
              onDeleteSpace={requestDeleteSpace}
              onLeaveSpace={requestLeaveSpace}
              onDeleteMap={requestDeleteMap}/>
          ) : (
            <button type="button" className="lm-space-empty-cta" onClick={() => setWorkspaceDialogOpen(true)}>
              <span><Plus size={12} aria-hidden="true"/> {t.workspace.newSpace}</span>
              <small>{t.workspace.workspacesEmptyHint}</small>
            </button>
          )}
          {orderError && <p className="lm-form-error" role="alert">{orderError}</p>}
        </section>
      </div>

      <WorkspaceAccountMenu email={session.user!.email} open={accountOpen} onOpenChange={setAccountOpen}
        themePreference={themePreference} onThemeChange={onThemeChange} journal={pilotJournal} onLogout={logout}
        onDialog={(dialog) => { setMobileOpen(false); setAccountDialog(dialog); }}/>
    </aside>

    {mobileOpen && <button type="button" tabIndex={-1} className="lm-sidebar-scrim" aria-label={t.workspace.closeSidebarAria} onClick={() => setMobileOpen(false)}/>}

    <div className="lm-app-column" inert={mobileOpen}>
      {mapId ? (
        activeMap ? (
          <Suspense fallback={<div className="lm-loading">{t.common.openingMap}</div>}>
            <EditorWorkspace
              key={activeMap.id}
              map={activeMap}
              owner={owner}
              session={session}
              changeSession={changeSession}
              theme={theme}
              initialLeftPanel={activeMap.id === autoOpenAiMapId ? undefined : "none"}
              collapseAiNonce={collapseAiNonce}
              initialAiPrompt={pendingAiPayload?.prompt}
              initialAiPayload={pendingAiPayload}
              initialFocusTopicId={initialFocusTopicId}
              initialReviewThreadId={initialReviewThreadId}
              onConsumeReviewThread={consumeReviewThread}
              onConsumeAiPrompt={consumeAiPrompt}
              onToggleSidebar={toggleSidebar}
              onRename={rename}
              onRecoveredMap={(id, title) => openCreatedMap(id, title, null)}
              onCloudSynced={markMapCloudSynced}
              onShare={() => setShareTarget({ type: "mindmap", id: activeMap.id, name: activeMap.title })}
              onDuplicate={!activeMap.localOnly ? () => duplicateMap(activeMap, activeMap.workspaceId) : undefined}
              onDelete={activeMap.access === "owner" ? () => requestDeleteMap(activeMap) : undefined}
              onAccessChanged={handleMapAccessChanged}
              pendingInvites={inboxInvites}
              onAcceptInvite={acceptDirectInvite}
              onDeclineInvite={declineDirectInvite}
              cleanupRef={editorCleanupRef}
              listError={listError}
              pilotJournal={pilotJournal}
              pilotError={pilotError}
              onDecisionTaskEvent={onDecisionTaskEvent}
              onOpenPlanDialog={() => setAccountDialog("plan")}
            />
          </Suspense>
        ) : MAP_ID.test(mapId) && (!cloudHydrated || lookupFailure?.id !== mapId) ? (
          <div className="lm-loading">{t.common.openingMap}</div>
        ) : lookupFailure?.id === mapId && !lookupFailure.missing ? (
          <div className="lm-not-found">
            <p role="alert">{t.workspace.readCloudError}</p>
            <button type="button" className="lm-primary-button" onClick={() => setLookupAttempt((attempt) => attempt + 1)}>{t.common.retry}</button>
          </div>
        ) : (
          <div className="lm-not-found">
            <span className="lm-eyebrow">{t.notFound.eyebrow}</span>
            <h1>{t.notFound.mapTitle}</h1>
            <p>{t.notFound.mapDesc}</p>
            <AppLink href="/app" className="lm-primary-button">{t.notFound.backToWorkspace} <ArrowRight size={15}/></AppLink>
          </div>
        )
      ) : (
        <main className="lm-main-area">
          <button type="button" className="lm-floating-sidebar-btn lm-mobile-menu" aria-label={t.workspace.openSidebarAria} aria-controls="lm-workspace-sidebar" aria-expanded={mobileOpen} onClick={toggleSidebar}><Menu size={16}/></button>
          {sidebarCollapsed && (
            <button type="button" className="lm-floating-sidebar-btn lm-desktop-expand" title={t.workspace.toggleSidebarTitle} aria-label={t.workspace.toggleSidebarAria} onClick={() => setSidebarCollapsed(false)}><PanelLeft size={15}/></button>
          )}

          {(listError || actionError) && (
            <div className="lm-app-alert" role="alert">
              {actionError || listError}
              <button type="button" onClick={() => { setActionError(""); setListError(""); }}>{t.common.close}</button>
            </div>
          )}

          {inboxInvites.length > 0 && pageGroup?.id !== SHARED && (
            <div className="lm-inbox-banner" role="status">
              <span><Mail size={14} aria-hidden="true"/> {t.mapList.inboxBanner(inboxInvites.length)}</span>
              <AppLink href={spacePath(SHARED)} className="lm-secondary-button">{t.mapList.viewInvites}</AppLink>
            </div>
          )}

          {pageGroup ? (
            <WorkspaceMapsView key={pageGroup.id} owner={owner} theme={theme} group={pageGroup} workspaces={workspaces}
              bootstrapPending={!cloudHydrated}
              paging={{ busy: pageBusy || !cloudHydrated, refresh: () => void loadMapsPage(),
                more: cloudPage?.nextCursor ? () => void loadMapsPage(cloudPage.nextCursor) : undefined }}
              pendingInvites={inboxInvites} onAcceptInvite={acceptDirectInvite} onDeclineInvite={declineDirectInvite}
              onShare={(map) => setShareTarget({ type: "mindmap", id: map.id, name: map.title })}
              onRenameSpace={requestRenameSpace}
              onShareSpace={(space) => setShareTarget({ type: "workspace", id: space.id, name: space.name })}
              onOpenActivity={(space) => setActivityTarget({ type: "workspace", id: space.id, name: space.name })}
              onDuplicate={duplicateMap}
              onMove={moveMap} onDelete={requestDeleteMap} onTemplateCopy={openCreatedMap}
              onDeleteSpace={requestDeleteSpace} onLeaveSpace={requestLeaveSpace}/>
          ) : route.pathname === "/app/trash" ? (
            <Suspense fallback={<div className="lm-loading">{t.trash.loading}</div>}>
              <TrashMapsView
                owner={owner}
                workspaces={workspaces}
                onRestored={() => loadMapsPage()}
              />
            </Suspense>
          ) : route.pathname === "/app" ? (
            <HomeComposerView
              owner={owner}
              theme={theme}
              activeWorkspaceId={activeWorkspaceId}
              viewAllPath={homeViewAllPath}
              workspaces={workspaces}
              recentMaps={recent}
              bootstrapPending={!cloudHydrated}
              importingFile={importingFile}
              onCreate={createMap}
              onImportFile={triggerFileImport}
              onOpenTemplates={openTemplatePicker}
              onDeleteMap={requestDeleteMap}
            />
          ) : (
            <div className="lm-content lm-not-found-inline">
              <h1>{t.notFound.pageTitle}</h1>
              <AppLink href="/app" className="lm-primary-button">{t.notFound.backToWorkspace} <ArrowRight size={15}/></AppLink>
            </div>
          )}
        </main>
      )}
    </div>

    <input
      ref={importFileInputRef}
      type="file"
      hidden
      accept={SUPPORTED_IMPORT_EXTENSIONS.join(",")}
      onChange={(event) => void handleImportedFileChange(event)}
    />
    {shareTarget && (
      <Suspense fallback={null}>
        <ShareDialog
          target={shareTarget}
          owner={owner}
          onClose={() => setShareTarget(null)}
          onMemberCountChange={(target, count) => {
            if (target.type === "workspace") {
              setWorkspaces((current) => current.map((space) => space.id === target.id ? { ...space, memberCount: count } : space));
            } else if (count > 0) {
              setMaps((current) => current.map((item) => item.id === target.id ? { ...item, shared: true } : item));
            }
          }}
          onShareActivity={(target, hasActiveShare) => {
            if (target.type === "mindmap") {
              setMaps((current) =>
                current.map((item) =>
                  item.id === target.id ? { ...item, shared: hasActiveShare || Boolean(item.workspaceId) } : item,
                ),
              );
            }
          }}
          onOwnershipTransferred={handleWorkspaceOwnershipTransferred}
        />
      </Suspense>
    )}
    <ActivityFeedDialog target={activityTarget} onClose={() => setActivityTarget(null)} />
    {accountDialog === "mcp" && (
      <Suspense fallback={null}>
        <McpConnectDialog open onClose={() => setAccountDialog(null)}/>
      </Suspense>
    )}
    {accountDialog === "plan" && (
      <Suspense fallback={null}>
        <PlanUsageDialog open onClose={() => setAccountDialog(null)}/>
      </Suspense>
    )}
    {accountDialog === "journal" && (
      <PilotJournalDialog journal={pilotJournal} error={pilotError} onClose={() => setAccountDialog(null)}/>
    )}
    {accountDialog === "delete" && (
      <Suspense fallback={null}>
        <DeleteAccountDialog
          open
          owner={owner}
          email={session.user!.email}
          onDeleted={(guestSession) => {
            editorCleanupRef.current?.();
            setAccountDialog(null);
            changeSession(guestSession);
          }}
          onClose={() => setAccountDialog(null)}
        />
      </Suspense>
    )}
    {templateDialogOpen && (
      <Suspense fallback={null}>
        <TemplatePickerDialog
          open={templateDialogOpen}
          theme={theme}
          onClose={() => setTemplateDialogOpen(false)}
          onSelect={async (doc) => {
            const validSpaceId = workspaces.some((space) => space.id === templateTargetSpaceId && space.role !== "viewer")
              ? templateTargetSpaceId
              : null;
            await createMap(doc, validSpaceId);
          }}
        />
      </Suspense>
    )}
    <CreateWorkspaceDialog open={workspaceDialogOpen} onClose={() => setWorkspaceDialogOpen(false)} onCreate={createSpace}/>
    <RenameWorkspaceDialog
      space={renameSpaceTarget}
      onClose={() => setRenameSpaceTarget(null)}
      onRename={renameSpace}
    />
    {pendingImport && <ConfirmDialog
      open
      tone="primary"
      eyebrow={t.home.importFile}
      title={pendingImport.name}
      description={pendingImport.warnings.join(" ")}
      confirmLabel={t.home.importFile}
      busyLabel={t.home.importingFile}
      onConfirm={() => finishFileImport(pendingImport.document, pendingImport.workspaceId)}
      onClose={() => setPendingImport(null)}
    />}
    <ConfirmDialog
      open={confirmAction !== null}
      eyebrow={
        confirmAction?.kind === "delete-space"
          ? t.deleteDialog.spaceEyebrow
          : confirmAction?.kind === "leave-space"
            ? t.deleteDialog.leaveSpaceEyebrow
            : t.deleteDialog.mapEyebrow
      }
      title={
        confirmAction?.kind === "delete-space"
          ? t.deleteDialog.spaceTitle
          : confirmAction?.kind === "leave-space"
            ? t.deleteDialog.leaveSpaceTitle
            : t.deleteDialog.mapTitle
      }
      description={
        confirmAction?.kind === "delete-space"
          ? t.mapList.deleteSpaceConfirm(confirmAction.space.name)
          : confirmAction?.kind === "leave-space"
            ? t.mapList.leaveSpaceConfirm(confirmAction.space.name)
            : confirmAction?.kind === "delete-map"
              ? (confirmAction.map.localOnly
                  ? t.mapList.deleteLocalConfirm(confirmAction.map.title)
                  : t.mapList.deleteConfirm(confirmAction.map.title))
              : ""
      }
      confirmLabel={
        confirmAction?.kind === "delete-space"
          ? t.deleteDialog.spaceConfirmBtn
          : confirmAction?.kind === "leave-space"
            ? t.deleteDialog.leaveSpaceConfirmBtn
            : confirmAction?.kind === "delete-map" && confirmAction.map.localOnly
              ? t.deleteDialog.mapLocalConfirmBtn
              : t.deleteDialog.mapConfirmBtn
      }
      busyLabel={confirmAction?.kind === "leave-space" ? t.deleteDialog.leaving : t.deleteDialog.deleting}
      checkboxLabel={
        confirmAction?.kind === "delete-space" && confirmAction.ownedMapCount > 0
          ? t.deleteDialog.spaceTrashOwnedOption(confirmAction.ownedMapCount)
          : undefined
      }
      checkboxChecked={confirmAction?.kind === "delete-space" ? confirmAction.trashOwnedMaps : false}
      onCheckboxChange={
        confirmAction?.kind === "delete-space"
          ? (checked) => setConfirmAction((current) =>
              current?.kind === "delete-space" ? { ...current, trashOwnedMaps: checked } : current,
            )
          : undefined
      }
      onConfirm={async () => {
        if (!confirmAction) return;
        if (confirmAction.kind === "delete-map") await deleteMap(confirmAction.map);
        else if (confirmAction.kind === "delete-space") await deleteSpace(confirmAction.space, confirmAction.trashOwnedMaps);
        else await leaveSpace(confirmAction.space);
      }}
      onClose={() => setConfirmAction(null)}
    />
    {cmdkOpen && (
      <Suspense fallback={null}>
        <WorkspaceCommandK
          open={cmdkOpen}
          owner={owner}
          maps={maps}
          workspaces={workspaces}
          showShared={groups.showShared}
          onClose={() => setCmdkOpen(false)}
          onToggleTheme={toggleTheme}
          onToggleLocale={() => { toggleLocale(); }}
          onImportFile={() => triggerFileImport(activeWorkspaceId)}
          onOpenTemplates={() => openTemplatePicker(activeWorkspaceId)}
          onQuickAiCreate={async (prompt) => {
            const doc = documentFromTopic(aiSeedTitle(prompt), DEFAULT_TEMPLATE_ID);
            await createMap(doc, activeWorkspaceId, prompt);
          }}
        />
      </Suspense>
    )}
  </div>;
}

function HomeComposerView({ owner, theme, activeWorkspaceId, viewAllPath, workspaces, recentMaps, bootstrapPending, importingFile, onCreate, onImportFile, onOpenTemplates, onDeleteMap }: {
  owner: string;
  theme: UiTheme;
  activeWorkspaceId: string | null;
  viewAllPath: string;
  workspaces: WorkspaceSummary[];
  recentMaps: MindmapSummary[];
  bootstrapPending: boolean;
  importingFile: boolean;
  onCreate: (document: MindmapDocument, workspaceId: string | null, aiInput?: string | InitialAiPayload) => Promise<void>;
  onImportFile: (workspaceId: string | null) => void;
  onOpenTemplates: (workspaceId: string | null) => void;
  onDeleteMap: (map: MindmapSummary) => void;
}) {
  const { locale, t } = useI18n();
  const writable = useMemo(() => workspaces.filter((space) => space.role !== "viewer"), [workspaces]);
  const [text, setText] = useState("");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sourceDrafts, setSourceDrafts] = useState<NamedSourceDraft[]>([]);
  const [pendingFiles, setPendingFiles] = useState(0);
  const [sourceMode, setSourceMode] = useState<"sources_only" | "sources_plus_web">("sources_only");
  const [workspaceId, setWorkspaceId] = useState<string | null>(() =>
    writable.some((space) => space.id === activeWorkspaceId) ? activeWorkspaceId : null,
  );
  const [outlineMode, setOutlineMode] = useState<OutlineSubmissionMode>("outline");
  const [showPreview, setShowPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setWorkspaceId(writable.some((space) => space.id === activeWorkspaceId) ? activeWorkspaceId : null);
  }, [activeWorkspaceId, writable]);

  const deferredText = useDeferredValue(text);
  const analysis = useMemo(() => analyzeHomeInput(deferredText, DEFAULT_HOME_INTENT_CHIPS, locale), [deferredText, locale]);
  const isBlank = text.trim().length === 0;
  const { parsedOutline } = analysis;

  useEffect(() => {
    if (!parsedOutline) {
      setOutlineMode("outline");
      setShowPreview(false);
    }
  }, [parsedOutline]);

  const useDirectOutline = Boolean(parsedOutline && outlineMode === "outline");

  const submitLabel = sourceDrafts.length > 0 ? t.sources.submit : isBlank
    ? t.common.createBlankMap
    : parsedOutline
      ? (useDirectOutline ? t.home.createFromOutline : t.home.createWithAiRefine)
      : t.home.createWithAi;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || pendingFiles > 0) return;
    setBusy(true);
    setError("");
    try {
      if (sourceDrafts.length > 0) {
        const session = await buildSourceTaskSession(sourceDrafts, text, crypto.randomUUID(), sourceMode);
        const payload: InitialAiPayload = { prompt: session.prompt, sourceTask: session.task, sourcePassages: session.sourcePassages,
          userIntentHints: { goalArchetype: "decision_compare", inputKind: "source_doc", groundingPolicy: sourceMode === "sources_only" ? "user_sources_only" : "web_verify" } };
        await onCreate(documentFromTopic(aiSeedTitle(session.prompt), DEFAULT_TEMPLATE_ID), workspaceId, payload);
        return;
      }
      const currentAnalysis = deferredText === text ? analysis : analyzeHomeInput(text, DEFAULT_HOME_INTENT_CHIPS, locale);
      if (currentAnalysis.isBlank) {
        await onCreate(documentFromTopic(t.common.untitledMap, DEFAULT_TEMPLATE_ID), workspaceId);
        return;
      }
      if (currentAnalysis.exceedsLimit) {
        throw new Error(t.home.promptLimit);
      }
      if (currentAnalysis.parsedOutline && outlineMode === "outline") {
        const doc = documentFromOutline(currentAnalysis.parsedOutline, DEFAULT_TEMPLATE_ID);
        await onCreate(doc, workspaceId);
        return;
      }
      const { seedTitle, payload } = buildHomeAiSubmission(currentAnalysis, DEFAULT_HOME_INTENT_CHIPS, locale, {
        fromOutlineRefine: Boolean(currentAnalysis.parsedOutline && outlineMode === "ai_refine"),
      });
      const doc = documentFromTopic(seedTitle, DEFAULT_TEMPLATE_ID);
      await onCreate(doc, workspaceId, payload);
    } catch (reason) {
      const detail = errorText(reason, t.home.createError);
      setError(detail === "SOURCE_STORAGE_UNAVAILABLE" ? t.sources.storageError
        : detail.startsWith("SOURCE_") ? (detail.includes("BUDGET") ? t.sources.tooLarge : t.sources.invalid) : detail);
    } finally {
      setBusy(false);
    }
  }

  return <div className={`lm-home-stage ${recentMaps.length === 0 ? "is-empty" : ""}`}>
    <div className="lm-home-atmosphere" aria-hidden="true">
      <div className="lm-ambient-glow" />
      <div className="lm-home-dotgrid" />
    </div>
    <div className="lm-content lm-home">
      <div className="lm-home-hero">
        <div className="lm-home-heading">
          <h1>
            {t.home.headingPrefix}
            <span>{t.home.headingAccent}</span>
          </h1>
        </div>

        <form className="lm-composer" onSubmit={(e) => void handleSubmit(e)}>
          <label className="lm-sr-only" htmlFor="lm-home-prompt">{t.home.promptLabel}</label>
          <textarea
            id="lm-home-prompt"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={sourceDrafts.length ? t.sources.question : t.home.promptPlaceholder}
          />

          {sourcesOpen && (
            <Suspense fallback={null}>
              <NamedSourcePanel drafts={sourceDrafts} onChange={setSourceDrafts} onPendingChange={setPendingFiles} mode={sourceMode} onModeChange={setSourceMode} query={text} disabled={busy}/>
            </Suspense>
          )}

          {parsedOutline && sourceDrafts.length === 0 && (
            <>
              <div className="lm-composer-outline-pill">
                <div className="lm-composer-outline-meta">
                  <span>{t.home.outlineDetected(analysis.outlineNodes, analysis.outlineBranches)}</span>
                  <button type="button" className="lm-text-button" style={{ marginTop: 0 }} onClick={() => setShowPreview((v) => !v)}>
                    {showPreview ? t.home.hidePreview : t.home.showPreview}
                  </button>
                </div>
                <div className="lm-outline-mode-switch" role="group" aria-label={t.home.outlineModePreserve}>
                  <button
                    type="button"
                    aria-pressed={outlineMode === "outline"}
                    className={outlineMode === "outline" ? "is-active" : ""}
                    onClick={() => setOutlineMode("outline")}
                  >
                    {t.home.outlineModePreserve}
                  </button>
                  <button
                    type="button"
                    aria-pressed={outlineMode === "ai_refine"}
                    className={outlineMode === "ai_refine" ? "is-active" : ""}
                    onClick={() => setOutlineMode("ai_refine")}
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    {t.home.outlineModeAiRefine}
                  </button>
                </div>
              </div>
              {showPreview && (
                <div className="lm-composer-outline-preview">
                  <OutlineTree outline={parsedOutline}/>
                </div>
              )}
            </>
          )}

          {!useDirectOutline && !sourceDrafts.length && analysis.isLongGroundingSource && !analysis.exceedsLimit && deferredText === text && (
            <div className="lm-composer-context-pill" role="status">
              <FileText size={13} aria-hidden="true" />
              {analysis.evidenceChars < analysis.nonblankChars ? (
                <span>
                  {t.home.sampledNotes(analysis.sourcePassages.length, analysis.evidenceChars, analysis.nonblankChars)}{" "}
                  <button type="button" className="lm-text-button" disabled={busy || pendingFiles > 0}
                    onClick={() => {
                      const draft = { ...createNamedSource(), name: analysis.sourcePassages[0]?.sourceName ?? "" };
                      setSourceDrafts(updateNamedSourceText([draft], draft.sourceId, text));
                      setText("");
                      setSourcesOpen(true);
                    }}>
                    {t.sources.add}
                  </button>
                </span>
              ) : <span>{t.home.longNotesDetected(analysis.charCount, analysis.sourcePassages.length)}</span>}
            </div>
          )}

          {!parsedOutline && !analysis.isLongGroundingSource && analysis.detectedYouTube && (
            <div className="lm-composer-context-pill lm-composer-youtube-pill" role="status">
              <Globe size={13} aria-hidden="true" />
              <span>{t.home.youtubeDetectedHint}</span>
              <a
                href={analysis.detectedYouTube.watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="lm-text-button"
              >
                {t.home.youtubeWatchLink}
              </a>
              {sourceDrafts.length + pendingFiles < MAX_NAMED_SOURCES && (
                <button
                  type="button"
                  className="lm-text-button"
                  onClick={() => {
                    const ytUrl = analysis.detectedYouTube!.watchUrl;
                    const created = createNamedSource();
                    const withName: NamedSourceDraft = {
                      ...created,
                      name: `YouTube (${analysis.detectedYouTube!.videoId})`,
                    };
                    setSourceDrafts((prev) => prev.length >= MAX_NAMED_SOURCES ? prev :
                      updateNamedSourceVideoUrl([...prev, withName], withName.sourceId, ytUrl),
                    );
                    setSourcesOpen(true);
                  }}
                >
                  {t.home.youtubeAttachTranscriptBtn}
                </button>
              )}
            </div>
          )}

          {!parsedOutline && !analysis.isLongGroundingSource && !analysis.detectedYouTube && analysis.detectedUrl && (
            <div className="lm-composer-context-pill" role="status">
              <Globe size={13} aria-hidden="true" />
              <span className="lm-truncate">{t.home.urlDetected(analysis.detectedUrl)}</span>
            </div>
          )}

          <div className="lm-composer-bar">
            <div className="lm-composer-controls">
              {writable.length > 0 && (
                <label className="lm-chip-select" title={t.home.spaceTitle}>
                  <FolderOpen size={12}/>
                  <select aria-label={t.home.spaceAria} value={workspaceId ?? ""} onChange={(e) => setWorkspaceId(e.target.value || null)}>
                    <option value="">{t.common.myMaps}</option>
                    {writable.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
                  </select>
                </label>
              )}
              <button
                type="button"
                className={`lm-chip-select lm-composer-action-btn ${sourcesOpen || sourceDrafts.length > 0 ? "is-active" : ""}`}
                disabled={busy}
                aria-expanded={sourcesOpen}
                onClick={() => setSourcesOpen((open) => !open)}
              >
                <Paperclip size={12} aria-hidden="true"/>
                <span>{sourceDrafts.length > 0 ? `${t.sources.title} (${sourceDrafts.length})` : t.sources.title}</span>
              </button>
              <button
                type="button"
                className="lm-chip-select lm-composer-action-btn"
                disabled={busy || importingFile}
                onClick={() => onImportFile(workspaceId)}
              >
                <FileUp size={12} aria-hidden="true"/>
                <span>{importingFile ? t.home.importingFile : t.home.importFile}</span>
              </button>
              <button
                type="button"
                className="lm-chip-select lm-composer-action-btn"
                disabled={busy || importingFile}
                onClick={() => onOpenTemplates(workspaceId)}
              >
                <LayoutGrid size={12} aria-hidden="true"/>
                <span>{t.home.templates}</span>
              </button>
            </div>

            <div className="lm-composer-submit-group">
              <span className="lm-composer-shortcut" aria-hidden="true">{t.home.shortcutHint}</span>
              <button type="submit" className="lm-primary-button lm-composer-submit" disabled={busy || pendingFiles > 0}>
                {isBlank ? <FilePlus2 size={14}/> : useDirectOutline ? <ArrowRight size={14}/> : <Sparkles size={13}/>}
                {busy ? t.home.creating : submitLabel}
              </button>
            </div>
          </div>
        </form>

        {error && <p className="lm-form-error" role="alert">{error}</p>}
      </div>

      {recentMaps.length > 0 && (
        <section className="lm-home-recent" aria-label={t.home.recentAria}>
          <div className="lm-home-recent-head">
            <span className="lm-eyebrow">{t.home.recentHeading}</span>
            <AppLink href={viewAllPath}>{t.home.viewAll} <ArrowRight size={12}/></AppLink>
          </div>
          <div className="lm-recent-grid" role="list">
            {recentMaps.map((map) => (
              <div key={map.id} className="lm-recent-card lm-library-card" role="listitem">
                <div className="lm-recent-thumb">
                  <RecentMapThumbnail owner={owner} map={map} appearance={theme} bootstrapPending={bootstrapPending}/>
                </div>
                {map.access === "owner" && (
                  <div className="lm-library-actions">
                    <button
                      type="button"
                      className="is-danger"
                      title={t.mapList.deleteTitle}
                      aria-label={t.mapList.deleteAria(map.title)}
                      onClick={() => onDeleteMap(map)}
                    >
                      <Trash2 size={14}/>
                    </button>
                  </div>
                )}
                <div className="lm-recent-card-meta">
                  <AppLink href={`/app/mindmaps/${map.id}`} className="lm-library-card-link">
                    <strong>{map.title}</strong>
                  </AppLink>
                  <span>{formatRelativeTime(map.updatedAt, locale)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  </div>;
}

function CreateWorkspaceDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (name: string) => Promise<void> }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      if (!node.open) node.showModal();
    } else if (node.open) {
      node.close();
    }
  }, [open]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    setBusy(true);
    setError("");
    try { await onCreate(clean); dialog.current?.close(); setName(""); }
    catch (reason) { setError(errorText(reason, t.createSpaceDialog.failed)); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="lm-modal" aria-labelledby="lm-create-space-title" onClose={onClose}><form className="lm-modal-inner" onSubmit={(event) => void submit(event)}>
    <div className="lm-modal-heading"><div><span className="lm-eyebrow">{t.createSpaceDialog.eyebrow}</span><h2 id="lm-create-space-title">{t.createSpaceDialog.title}</h2></div><button type="button" className="lm-icon-button-sm" aria-label={t.common.close} onClick={() => dialog.current?.close()}><X size={15}/></button></div>
    <p className="lm-modal-description">{t.createSpaceDialog.desc}</p>
    <label htmlFor="lm-space-name">{t.createSpaceDialog.nameLabel}</label><input id="lm-space-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder={t.createSpaceDialog.namePlaceholder} autoFocus/>
    {error && <p className="lm-form-error" role="alert">{error}</p>}
    <div className="lm-modal-actions"><button type="button" className="lm-secondary-button" onClick={() => dialog.current?.close()}>{t.common.cancel}</button><button type="submit" className="lm-primary-button" disabled={busy || !name.trim()}>{busy ? t.createSpaceDialog.creating : t.createSpaceDialog.submit}</button></div>
  </form></dialog>;
}

function RenameWorkspaceDialog({ space, onClose, onRename }: {
  space: WorkspaceSummary | null;
  onClose: () => void;
  onRename: (space: WorkspaceSummary, name: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (space) {
      setName(space.name);
      setError("");
      setBusy(false);
      busyRef.current = false;
      if (!node.open) node.showModal();
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    } else if (node.open) {
      node.close();
    }
  }, [space]);

  const clean = name.trim();
  const unchanged = Boolean(space && clean === space.name.trim());
  const canSubmit = Boolean(space && clean && !unchanged && !busy);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!space || !clean || unchanged || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await onRename(space, clean);
      busyRef.current = false;
      setBusy(false);
      if (dialog.current?.open) dialog.current.close();
      else onClose();
    } catch (reason) {
      busyRef.current = false;
      setBusy(false);
      setError(errorText(reason, t.renameSpaceDialog.failed));
    }
  }

  return <dialog
    ref={dialog}
    className="lm-modal"
    aria-labelledby="lm-rename-space-title"
    onCancel={(event) => { if (busyRef.current) event.preventDefault(); }}
    onClick={(event) => { if (!busyRef.current && event.target === dialog.current) dialog.current?.close(); }}
    onClose={() => { if (!busyRef.current) onClose(); }}
  >
    <form className="lm-modal-inner" onSubmit={(event) => void submit(event)}>
      <div className="lm-modal-heading">
        <div>
          <span className="lm-eyebrow">{t.renameSpaceDialog.eyebrow}</span>
          <h2 id="lm-rename-space-title">{t.renameSpaceDialog.title}</h2>
        </div>
        <button
          type="button"
          className="lm-icon-button-sm"
          aria-label={t.common.close}
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          <X size={15}/>
        </button>
      </div>
      <p className="lm-modal-description">{t.renameSpaceDialog.desc}</p>
      <label htmlFor="lm-rename-space-name">{t.renameSpaceDialog.nameLabel}</label>
      <input
        ref={inputRef}
        id="lm-rename-space-name"
        value={name}
        onChange={(event) => { setName(event.target.value); if (error) setError(""); }}
        maxLength={80}
        placeholder={t.renameSpaceDialog.namePlaceholder}
        disabled={busy}
      />
      {error && <p className="lm-form-error" role="alert">{error}</p>}
      <div className="lm-modal-actions">
        <button type="button" className="lm-secondary-button" disabled={busy} onClick={() => dialog.current?.close()}>
          {t.common.cancel}
        </button>
        <button type="submit" className="lm-primary-button" disabled={!canSubmit}>
          {busy ? t.renameSpaceDialog.saving : t.renameSpaceDialog.submit}
        </button>
      </div>
    </form>
  </dialog>;
}
