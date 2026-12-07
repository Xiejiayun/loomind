import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Command,
  CopyPlus,
  FilePlus2,
  FileText,
  FileUp,
  FolderOpen,
  Gauge,
  GitBranch,
  Globe,
  LayoutGrid,
  LogOut,
  Mail,
  Menu,
  PanelLeft,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import type { MindmapDocument } from "@mindmap/core/model";
import type { InitialAiPayload } from "@mindmap/editor";
import { authRequest } from "./auth/session.js";
import type { Session } from "./auth/shared.js";
import {
  acceptInboxInvite,
  createWorkspace,
  declineInboxInvite,
  deleteWorkspace,
  getWorkspaceOrder,
  leaveWorkspace,
  listInboxInvites,
  listWorkspaces,
  moveMindmap,
  saveWorkspaceOrder,
  type InboxInvite,
  type WorkspaceSummary,
} from "./api.js";
import { clearLocalAiChatCache, seedLocalAiChatCache } from "./drafts/ai-chat.js";
import { deleteCloud, emptyTrash, listCloud, listTrash, restoreCloud, type TrashedMapSummary } from "./drafts/cloud.js";
import { mapTitle, MAP_ID, type MindmapSummary } from "./drafts/shared.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { formatRelativeTime, WorkspaceMapsView } from "./WorkspaceMapsView.js";
import { WorkspaceCommandK } from "./WorkspaceCommandK.js";
import { WorkspaceTree } from "./WorkspaceTree.js";
import { buildWorkspaceGroups, mapGroupId, PERSONAL, SHARED, spaceFromPath, spacePath } from "./workspace-groups.js";
import { RecentMapThumbnail } from "./RecentMapThumbnail.js";
import { AppLink, navigate } from "./navigation.js";
import { aiSeedTitle, documentFromOutline, documentFromTopic } from "./outline.js";
import { OutlineTree } from "./OutlineTree.js";
import {
  analyzeHomeInput,
  buildHomeAiSubmission,
  createDocumentFromBuiltinTemplate,
  DEFAULT_HOME_INTENT_CHIPS,
  getGoalArchetypeLabel,
  getHomeScenarioStarters,
  getStructureLabel,
  HOME_GOAL_OPTIONS,
  HOME_GRANULARITY_OPTIONS,
  HOME_IMPORT_EXTENSIONS,
  HOME_STRUCTURE_OPTIONS,
  importMindmapDocumentFromFile,
  listBuiltinTemplates,
  type HomeIntentChipSelection,
  type OutlineSubmissionMode,
} from "./home-composer.js";
import { TemplatePickerDialog } from "./TemplatePickerDialog.js";
import { createLocalMap, deleteLocal, detachLocalWorkspace, listLocalMaps, loadLocal, saveLocal } from "./persistence.js";
import { ShareDialog, type ShareTarget } from "./ShareDialog.js";
import { McpConnectDialog } from "./McpConnectDialog.js";
import { PlanUsageDialog } from "./PlanUsageDialog.js";
import { clearStagedTryImport, readStagedTryChat, readStagedTryDocument } from "./try-handoff.js";
import { Brand, LanguageToggle, ThemeToggle, type UiTheme } from "./ui.js";

let inFlightTryImport: Promise<{ id: string; doc: MindmapDocument } | null> | null = null;

function importStagedTryOnce(owner: string): Promise<{ id: string; doc: MindmapDocument } | null> {
  if (inFlightTryImport) return inFlightTryImport;
  const importedDoc = readStagedTryDocument();
  const importedChat = importedDoc ? readStagedTryChat() : null;
  if (!importedDoc) {
    clearStagedTryImport();
    return Promise.resolve(null);
  }
  inFlightTryImport = (async () => {
    const id = await createLocalMap(owner, importedDoc, null);
    if (importedChat?.length) {
      seedLocalAiChatCache(owner, id, importedChat);
    }
    clearStagedTryImport();
    return { id, doc: importedDoc };
  })().finally(() => {
    inFlightTryImport = null;
  });
  return inFlightTryImport;
}

const loadEditorWorkspace = () => import("./EditorWorkspace.js");
const EditorWorkspace = lazy(() => loadEditorWorkspace().then(({ EditorWorkspace }) => ({ default: EditorWorkspace })));
const DEFAULT_TEMPLATE_ID = "blank-organic";

interface Props {
  route: { pathname: string; search: string };
  session: Session;
  changeSession: (session: Session) => void;
  theme: UiTheme;
  toggleTheme: () => void;
}

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

function sortMaps(items: MindmapSummary[]) {
  return [...items].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export function WorkspaceApp({ route, session, changeSession, theme, toggleTheme }: Props) {
  const { t, toggleLocale } = useI18n();
  const owner = session.user!.id;
  const [maps, setMaps] = useState<MindmapSummary[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [inboxInvites, setInboxInvites] = useState<InboxInvite[]>([]);
  const [loading, setLoading] = useState(true);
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
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "delete-map"; map: MindmapSummary }
    | { kind: "delete-space"; space: WorkspaceSummary; ownedMapCount: number; trashOwnedMaps: boolean }
    | { kind: "leave-space"; space: WorkspaceSummary }
    | null
  >(null);
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const editorCleanupRef = useRef<(() => void) | null>(null);

  const editorMatch = /^\/app\/mindmaps\/([^/]+)$/.exec(route.pathname);
  const mapId = editorMatch?.[1] ?? null;

const COMPACT_SHELL_QUERY = "(width < 48rem)";

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia(COMPACT_SHELL_QUERY).matches) setMobileOpen((open) => !open);
    else setSidebarCollapsed((collapsed) => !collapsed);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const opener = document.querySelector<HTMLButtonElement>('.lm-app-column [aria-controls="lm-workspace-sidebar"]');
    const drawer = drawerClose.current?.closest("aside");
    drawerClose.current?.focus();
    const mobile = window.matchMedia(COMPACT_SHELL_QUERY);
    const closeOnDesktop = () => { if (!mobile.matches) setMobileOpen(false); };
    mobile.addEventListener("change", closeOnDesktop);
    return () => {
      mobile.removeEventListener("change", closeOnDesktop);
      const focused = document.activeElement;
      if (mobile.matches && opener?.isConnected && (focused === document.body || drawer?.contains(focused))) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [mobileOpen]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const failures: string[] = [];
      const messages = getWebMessages().workspace;
      const loadLocalSide = async (): Promise<MindmapSummary[]> => {
        let local = await listLocalMaps(owner);
        if (!local.length) {
          const legacy = await loadLocal(owner);
          if (legacy) {
            const id = crypto.randomUUID();
            await saveLocal(owner, { ...legacy, workspaceId: null, access: "owner" }, id);
            local = [{ id, title: mapTitle(legacy.document), updatedAt: "", workspaceId: null, access: "owner" }];
          }
        }
        return local;
      };
      const [local, remote, spaces, order, inbox] = await Promise.all([
        loadLocalSide().catch((reason) => { failures.push(errorText(reason, messages.readLocalError)); return [] as MindmapSummary[]; }),
        listCloud(owner).catch((reason) => { failures.push(errorText(reason, messages.readCloudError)); return null; }),
        listWorkspaces().catch((reason) => { failures.push(errorText(reason, messages.readSpacesError)); return null; }),
        getWorkspaceOrder(owner).catch((reason) => { failures.push(errorText(reason, messages.orderFailed)); return null; }),
        listInboxInvites().catch(() => [] as InboxInvite[]),
      ]);
      if (!active) return;
      const remoteIds = remote ? new Set(remote.map((cloud) => cloud.id)) : null;
      const merged = remote
        ? [
            ...remote,
            ...local
              .filter((item) => !remoteIds!.has(item.id))
              .map((item) => ({ ...item, localOnly: true })),
          ]
        : local;
      setMaps(sortMaps(merged));
      setWorkspaces(spaces ?? []);
      setInboxInvites(inbox);
      setWorkspaceOrder(spaces ? order : null);
      setActiveWorkspaceId((current) => spaces?.some((space) => space.id === current && space.role !== "viewer") ? current : null);
      setListError(failures.join(" "));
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
    })();
    return () => { active = false; };
  }, [owner]);

  useEffect(() => {
    try { localStorage.setItem(`loomind:space:${owner}`, activeWorkspaceId ?? ""); } catch { /* Optional preference. */ }
  }, [owner, activeWorkspaceId]);

  // Refresh pending direct invitations when the user returns to the tab
  useEffect(() => {
    let active = true;
    const refreshInbox = () => {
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

  const groups = useMemo(() => buildWorkspaceGroups(workspaces, sortMaps(maps), workspaceOrder ?? [], t.common.myMaps, t.workspace.navShared),
    [workspaces, maps, workspaceOrder, t.common.myMaps, t.workspace.navShared]);
  const pageId = spaceFromPath(route.pathname);
  const pageGroup = pageId ? groups.byId.get(pageId) : undefined;
  const activeMap = mapId && MAP_ID.test(mapId) ? maps.find((item) => item.id === mapId) : undefined;
  const browsedGroup = activeMap ? groups.byId.get(mapGroupId(activeMap, groups.byId)) : pageGroup;
  const selected = browsedGroup ?? (!pageId && !mapId ? groups.byId.get(activeWorkspaceId ?? PERSONAL) : undefined);
  const recent = useMemo(() => groups.byId.get(activeWorkspaceId ?? PERSONAL)?.maps.slice(0, 6) ?? [], [groups, activeWorkspaceId]);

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
    const id = await createLocalMap(owner, document, workspaceId);
    openCreatedMap(id, mapTitle(document), workspaceId, aiInput);
  }

  function openCreatedMap(id: string, title: string, workspaceId: string | null, aiInput?: string | InitialAiPayload) {
    const payload: InitialAiPayload | undefined =
      typeof aiInput === "string"
        ? (aiInput.trim() ? { prompt: aiInput } : undefined)
        : aiInput;
    setMaps((current) => [{ id, title, updatedAt: new Date().toISOString(), workspaceId, access: "owner" }, ...current]);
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
    const local = await loadLocal(owner, map.id);
    if (local) await saveLocal(owner, { ...local, workspaceId: nextSpaceId }, map.id);
    setMaps((current) => current.map((item) => item.id === map.id ? { ...item, workspaceId: nextSpaceId } : item));
  }

  async function deleteSpace(space: WorkspaceSummary, trashOwnedMaps = false) {
    await deleteWorkspace(space.id, { trashOwnedMaps });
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
    const [remote, spaces] = await Promise.all([
      listCloud(owner).catch(() => null),
      listWorkspaces().catch(() => null),
    ]);
    if (remote) {
      setMaps((current) => {
        const localOnly = current.filter((item) => item.localOnly && !remote.some((cloud) => cloud.id === item.id));
        return sortMaps([...remote, ...localOnly]);
      });
    }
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

  const requestDeleteSpace = useCallback((space: WorkspaceSummary) => {
    setMobileOpen(false);
    const ownedMapCount = maps.filter((item) => item.workspaceId === space.id && item.access === "owner").length;
    setConfirmAction({ kind: "delete-space", space, ownedMapCount, trashOwnedMaps: false });
  }, [maps]);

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
    try {
      const next = await authRequest<Session>("logout");
      changeSession(next);
      navigate("/", true);
    } catch (reason) { setActionError(errorText(reason, t.workspace.logoutFailed)); }
  }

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
        <AppLink
          href="/app/trash"
          className={`lm-nav-item ${route.pathname === "/app/trash" ? "is-active" : ""}`}
          aria-current={route.pathname === "/app/trash" ? "page" : undefined}
          onClick={() => setMobileOpen(false)}
        >
          <Trash2 size={14}/><span>{t.trash.navLabel}</span>
        </AppLink>
        <button type="button" className="lm-nav-item" onClick={() => { setMobileOpen(false); setMcpDialogOpen(true); }}>
          <Terminal size={14}/><span>MCP / Agent</span>
        </button>
        <button type="button" className="lm-nav-item" onClick={() => { setMobileOpen(false); setPlanDialogOpen(true); }}>
          <Gauge size={14}/><span>{t.common.langToggleLabel === "English" ? "方案与用量" : "Plan & Usage"}</span>
        </button>
      </nav>

      <div className="lm-sidebar-scroll">
        <section className="lm-sidebar-section" aria-label={t.workspace.libraryAria}>
          <div className="lm-sidebar-section-title">
            <span>{t.workspace.libraryEyebrow}</span>
          </div>
          <WorkspaceTree groups={groups.library} selectedId={selected?.id} mapId={mapId} pendingInviteCount={inboxInvites.length} onNavigate={() => setMobileOpen(false)} onOpenMap={handleSidebarOpenMap} onDeleteMap={requestDeleteMap}/>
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

      <div className="lm-sidebar-bottom">
        <div className="lm-sidebar-account-btn" title={session.user!.email}>
          <span className="lm-account-avatar">{session.user!.email.slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{session.user!.email.split("@")[0]}</strong>
            <small>{session.user!.email}</small>
          </div>
        </div>
        <div className="lm-sidebar-bottom-actions">
          <LanguageToggle compact/>
          <ThemeToggle theme={theme} toggle={toggleTheme} compact/>
          <button type="button" className="lm-icon-button-sm" title={t.workspace.logoutTitle} aria-label={t.workspace.logoutTitle} onClick={() => void logout()}>
            <LogOut size={14}/>
          </button>
        </div>
      </div>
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
              initialFocusTopicId={new URLSearchParams(route.search).get("topic") ?? undefined}
              onConsumeAiPrompt={consumeAiPrompt}
              onToggleSidebar={toggleSidebar}
              onRename={rename}
              onRecoveredMap={(id, title) => openCreatedMap(id, title, null)}
              onShare={() => setShareTarget({ type: "mindmap", id: activeMap.id, name: activeMap.title })}
              onDelete={activeMap.access === "owner" ? () => requestDeleteMap(activeMap) : undefined}
              cleanupRef={editorCleanupRef}
              listError={listError}
            />
          </Suspense>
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
              pendingInvites={inboxInvites} onAcceptInvite={acceptDirectInvite} onDeclineInvite={declineDirectInvite}
              onShare={(map) => setShareTarget({ type: "mindmap", id: map.id, name: map.title })}
              onShareSpace={(space) => setShareTarget({ type: "workspace", id: space.id, name: space.name })}
              onMove={moveMap} onDelete={requestDeleteMap} onTemplateCopy={openCreatedMap}
              onDeleteSpace={requestDeleteSpace} onLeaveSpace={requestLeaveSpace}/>
          ) : route.pathname === "/app/trash" ? (
            <TrashMapsView
              owner={owner}
              workspaces={workspaces}
              onRestored={async () => {
                const remote = await listCloud(owner).catch(() => null);
                if (remote) {
                  setMaps((current) => {
                    const localOnly = current.filter((item) => item.localOnly && !remote.some((cloud) => cloud.id === item.id));
                    return sortMaps([...remote, ...localOnly]);
                  });
                }
              }}
            />
          ) : route.pathname === "/app" ? (
            <HomeComposerView
              owner={owner}
              theme={theme}
              activeWorkspaceId={activeWorkspaceId}
              workspaces={workspaces}
              recentMaps={recent}
              onCreate={createMap}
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

    <ShareDialog
      target={shareTarget}
      onClose={() => setShareTarget(null)}
      onMemberCountChange={(target, count) => {
        if (target.type !== "workspace") return;
        setWorkspaces((current) => current.map((space) => space.id === target.id ? { ...space, memberCount: count } : space));
      }}
    />
    <McpConnectDialog open={mcpDialogOpen} onClose={() => setMcpDialogOpen(false)}/>
    <PlanUsageDialog open={planDialogOpen} onClose={() => setPlanDialogOpen(false)}/>
    <CreateWorkspaceDialog open={workspaceDialogOpen} onClose={() => setWorkspaceDialogOpen(false)} onCreate={createSpace}/>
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
    <WorkspaceCommandK
      open={cmdkOpen}
      owner={owner}
      maps={maps}
      workspaces={workspaces}
      onClose={() => setCmdkOpen(false)}
      onToggleTheme={toggleTheme}
      onToggleLocale={() => { toggleLocale(); }}
      onQuickAiCreate={async (prompt) => {
        const doc = documentFromTopic(aiSeedTitle(prompt), DEFAULT_TEMPLATE_ID);
        await createMap(doc, activeWorkspaceId, prompt);
      }}
    />
  </div>;
}

function HomeComposerView({ owner, theme, activeWorkspaceId, workspaces, recentMaps, onCreate, onDeleteMap }: {
  owner: string;
  theme: UiTheme;
  activeWorkspaceId: string | null;
  workspaces: WorkspaceSummary[];
  recentMaps: MindmapSummary[];
  onCreate: (document: MindmapDocument, workspaceId: string | null, aiInput?: string | InitialAiPayload) => Promise<void>;
  onDeleteMap: (map: MindmapSummary) => void;
}) {
  const { locale, t } = useI18n();
  const writable = useMemo(() => workspaces.filter((space) => space.role !== "viewer"), [workspaces]);
  const [text, setText] = useState("");
  const [workspaceId, setWorkspaceId] = useState<string | null>(() =>
    writable.some((space) => space.id === activeWorkspaceId) ? activeWorkspaceId : null,
  );
  const [chips, setChips] = useState<HomeIntentChipSelection>(DEFAULT_HOME_INTENT_CHIPS);
  const [outlineMode, setOutlineMode] = useState<OutlineSubmissionMode>("outline");
  const [showPreview, setShowPreview] = useState(false);
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const prompt = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setWorkspaceId(writable.some((space) => space.id === activeWorkspaceId) ? activeWorkspaceId : null);
  }, [activeWorkspaceId, writable]);

  const analysis = useMemo(() => analyzeHomeInput(text, chips, locale), [text, chips, locale]);
  const { isBlank, parsedOutline, quickHints, showPredictionBadge } = analysis;

  useEffect(() => {
    if (!parsedOutline) {
      setOutlineMode("outline");
      setShowPreview(false);
    }
  }, [parsedOutline]);

  const useDirectOutline = Boolean(parsedOutline && outlineMode === "outline");
  const hasCustomChips =
    chips.goalArchetype !== "auto" ||
    chips.structure !== "auto" ||
    chips.granularity !== "auto";
  const starters = useMemo(() => getHomeScenarioStarters(locale), [locale]);
  const templateCount = useMemo(() => listBuiltinTemplates().length, []);

  const submitLabel = isBlank
    ? t.common.createBlankMap
    : parsedOutline
      ? (useDirectOutline ? t.home.createFromOutline : t.home.createWithAiRefine)
      : t.home.createWithAi;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || importing) return;
    setBusy(true);
    setError("");
    try {
      if (isBlank) {
        await onCreate(documentFromTopic(t.common.untitledMap, DEFAULT_TEMPLATE_ID), workspaceId);
        return;
      }
      if (analysis.exceedsLimit) {
        throw new Error(t.home.promptLimit);
      }
      if (useDirectOutline && parsedOutline) {
        const doc = documentFromOutline(parsedOutline, DEFAULT_TEMPLATE_ID);
        await onCreate(doc, workspaceId);
        return;
      }
      const { seedTitle, payload } = buildHomeAiSubmission(text, chips, locale, {
        fromOutlineRefine: Boolean(parsedOutline && outlineMode === "ai_refine"),
      });
      const doc = documentFromTopic(seedTitle, DEFAULT_TEMPLATE_ID);
      await onCreate(doc, workspaceId, payload);
    } catch (reason) {
      setError(errorText(reason, t.home.createError));
    } finally {
      setBusy(false);
    }
  }

  async function handleImportFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = "";
    if (!file || busy || importing) return;
    setImporting(true);
    setError("");
    try {
      const imported = await importMindmapDocumentFromFile(file, locale);
      await onCreate(imported.document, workspaceId);
    } catch (reason) {
      setError(errorText(reason, t.home.createError));
    } finally {
      setImporting(false);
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
            ref={prompt}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={t.home.promptPlaceholder}
          />

          {parsedOutline && (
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

          {!parsedOutline && analysis.isLongGroundingSource && (
            <div className="lm-composer-context-pill" role="status">
              <FileText size={13} aria-hidden="true" />
              <span>{t.home.longNotesDetected(analysis.charCount, Math.max(1, analysis.estimatedPassages))}</span>
            </div>
          )}

          {!parsedOutline && !analysis.isLongGroundingSource && analysis.detectedUrl && (
            <div className="lm-composer-context-pill" role="status">
              <Globe size={13} aria-hidden="true" />
              <span className="lm-truncate">{t.home.urlDetected(analysis.detectedUrl)}</span>
            </div>
          )}

          {!useDirectOutline && (
            <div className="lm-intent-chips-row" role="group" aria-label={t.home.intentChipsAria}>
              <div className="lm-intent-chip-selects">
                <label className={`lm-intent-chip ${chips.goalArchetype !== "auto" ? "is-selected" : ""}`}>
                  <SlidersHorizontal size={11} aria-hidden="true" />
                  <select
                    aria-label={t.home.goalChipAria}
                    value={chips.goalArchetype}
                    onChange={(e) => setChips((prev) => ({ ...prev, goalArchetype: e.target.value as HomeIntentChipSelection["goalArchetype"] }))}
                  >
                    {HOME_GOAL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {locale === "zh" ? opt.zh : opt.en}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={`lm-intent-chip ${chips.structure !== "auto" ? "is-selected" : ""}`}>
                  <LayoutGrid size={11} aria-hidden="true" />
                  <select
                    aria-label={t.home.structureChipAria}
                    value={chips.structure}
                    onChange={(e) => setChips((prev) => ({ ...prev, structure: e.target.value as HomeIntentChipSelection["structure"] }))}
                  >
                    {HOME_STRUCTURE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {locale === "zh" ? opt.zh : opt.en}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={`lm-intent-chip ${chips.granularity !== "auto" ? "is-selected" : ""}`}>
                  <select
                    aria-label={t.home.granularityChipAria}
                    value={chips.granularity}
                    onChange={(e) => setChips((prev) => ({ ...prev, granularity: e.target.value as HomeIntentChipSelection["granularity"] }))}
                  >
                    {HOME_GRANULARITY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {locale === "zh" ? opt.zh : opt.en}
                      </option>
                    ))}
                  </select>
                </label>

                {hasCustomChips && (
                  <button
                    type="button"
                    className="lm-intent-chip-reset"
                    onClick={() => setChips(DEFAULT_HOME_INTENT_CHIPS)}
                  >
                    {t.home.resetIntentChips}
                  </button>
                )}
              </div>

              {showPredictionBadge && quickHints && (
                <span className="lm-intent-prediction-badge" title={t.home.intentPredictionHint}>
                  <Sparkles size={11} aria-hidden="true" />
                  <span>
                    {t.home.intentPredictionPrefix}
                    <strong>{getGoalArchetypeLabel(quickHints.goalArchetype, locale)}</strong>
                    {" · "}
                    {getStructureLabel(quickHints.recommendedStructure, locale)}
                  </span>
                </span>
              )}
            </div>
          )}

          <div className="lm-composer-bar">
            {writable.length > 0 && (
              <div className="lm-composer-controls">
                <label className="lm-chip-select" title={t.home.spaceTitle}>
                  <FolderOpen size={12}/>
                  <select aria-label={t.home.spaceAria} value={workspaceId ?? ""} onChange={(e) => setWorkspaceId(e.target.value || null)}>
                    <option value="">{t.common.myMaps}</option>
                    {writable.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
                  </select>
                </label>
              </div>
            )}

            <div className="lm-composer-submit-group">
              <span className="lm-composer-shortcut" aria-hidden="true">{t.home.shortcutHint}</span>
              <button type="submit" className="lm-primary-button lm-composer-submit" disabled={busy || importing}>
                {isBlank ? <FilePlus2 size={14}/> : useDirectOutline ? <ArrowRight size={14}/> : <Sparkles size={13}/>}
                {busy ? t.home.creating : submitLabel}
              </button>
            </div>
          </div>
        </form>

        {isBlank && (
          <div className="lm-home-sparks" role="group" aria-label={t.home.startersAria}>
            {starters.map((starter) => (
              <button
                key={starter.id}
                type="button"
                className="lm-spark-pill"
                onClick={() => {
                  setText(starter.prompt);
                  setChips({
                    goalArchetype: starter.goalArchetype,
                    structure: starter.structure,
                    granularity: starter.granularity ?? "auto",
                  });
                  prompt.current?.focus();
                }}
              >
                <span className="lm-spark-tag">[{starter.tag}]</span>
                <span>{starter.label}</span>
              </button>
            ))}
          </div>
        )}

        <div className="lm-home-quick-entries">
          <button
            type="button"
            className="lm-home-entry-btn"
            disabled={busy || importing}
            onClick={() => setTemplateDialogOpen(true)}
          >
            <LayoutGrid size={14} aria-hidden="true" />
            <span>{t.home.fromTemplateBtn}</span>
            <small>{t.home.fromTemplateCount(templateCount)}</small>
          </button>

          <input
            ref={fileInputRef}
            hidden
            type="file"
            accept={HOME_IMPORT_EXTENSIONS.join(",")}
            onChange={(event) => void handleImportFile(event.currentTarget)}
          />
          <button
            type="button"
            className="lm-home-entry-btn"
            disabled={busy || importing}
            onClick={() => fileInputRef.current?.click()}
          >
            <FileUp size={14} aria-hidden="true" />
            <span>{importing ? t.home.importingFile : t.home.importFileBtn}</span>
            <small>{t.home.importFileFormats}</small>
          </button>
        </div>

        {error && <p className="lm-form-error" role="alert">{error}</p>}
      </div>

      <TemplatePickerDialog
        open={templateDialogOpen}
        theme={theme}
        busy={busy || importing}
        onSelectTemplate={async (template) => {
          setBusy(true);
          setError("");
          try {
            await onCreate(createDocumentFromBuiltinTemplate(template.id), workspaceId);
          } catch (reason) {
            setError(errorText(reason, t.home.createError));
          } finally {
            setBusy(false);
          }
        }}
        onClose={() => setTemplateDialogOpen(false)}
      />

      {recentMaps.length > 0 && (
        <section className="lm-home-recent" aria-label={t.home.recentAria}>
          <div className="lm-home-recent-head">
            <span className="lm-eyebrow">{t.home.recentHeading}</span>
            <AppLink href={spacePath(activeWorkspaceId ?? PERSONAL)}>{t.home.viewAll} <ArrowRight size={12}/></AppLink>
          </div>
          <div className="lm-recent-grid" role="list">
            {recentMaps.map((map) => (
              <div key={map.id} className="lm-recent-card lm-library-card" role="listitem">
                <div className="lm-recent-thumb">
                  <RecentMapThumbnail owner={owner} map={map} appearance={theme}/>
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
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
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
    <label htmlFor="lm-space-name">{t.createSpaceDialog.nameLabel}</label><input id="lm-space-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={64} placeholder={t.createSpaceDialog.namePlaceholder} autoFocus/>
    {error && <p className="lm-form-error" role="alert">{error}</p>}
    <div className="lm-modal-actions"><button type="button" className="lm-secondary-button" onClick={() => dialog.current?.close()}>{t.common.cancel}</button><button type="submit" className="lm-primary-button" disabled={busy || !name.trim()}>{busy ? t.createSpaceDialog.creating : t.createSpaceDialog.submit}</button></div>
  </form></dialog>;
}

function TrashMapsView({ owner, workspaces, onRestored }: {
  owner: string;
  workspaces: WorkspaceSummary[];
  onRestored: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const [items, setItems] = useState<TrashedMapSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmTrash, setConfirmTrash] = useState<
    | { kind: "single"; item: TrashedMapSummary }
    | { kind: "all"; count: number }
    | null
  >(null);
  const [error, setError] = useState("");
  const workspaceNames = useMemo(() => new Map(workspaces.map((space) => [space.id, space.name])), [workspaces]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void listTrash(owner)
      .then((rows) => { if (active) setItems(rows); })
      .catch((reason) => { if (active) setError(errorText(reason, t.trash.loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [owner, t.trash.loadError]);

  async function handleRestore(id: string, asCopy: boolean) {
    setBusyId(id);
    setError("");
    try {
      const result = await restoreCloud(owner, id, asCopy);
      if (!asCopy) setItems((prev) => prev.filter((item) => item.id !== id));
      await onRestored();
      if (asCopy && result.id) navigate(`/app/mindmaps/${result.id}`);
    } catch (reason) {
      setError(errorText(reason, t.trash.actionError));
    } finally {
      setBusyId(null);
    }
  }

  async function performPermanentDelete(item: TrashedMapSummary) {
    setBusyId(item.id);
    setError("");
    try {
      await deleteCloud(owner, item.id, true);
      await deleteLocal(owner, item.id).catch(() => {});
      clearLocalAiChatCache(owner, item.id);
      setItems((prev) => prev.filter((row) => row.id !== item.id));
    } finally {
      setBusyId(null);
    }
  }

  async function performEmptyTrash() {
    setError("");
    const toClean = items.map((row) => row.id);
    await emptyTrash(owner);
    await Promise.all(toClean.map(async (id) => {
      await deleteLocal(owner, id).catch(() => {});
      clearLocalAiChatCache(owner, id);
    }));
    setItems([]);
  }

  return (
    <div className="lm-content-wide lm-trash-page">
      <header className="lm-trash-header">
        <div className="lm-trash-header-copy">
          <span className="lm-eyebrow">TRASH / RECYCLE BIN</span>
          <h1>
            {t.trash.title}
            {!loading && <span className="lm-library-count">{items.length}</span>}
          </h1>
          <p className="lm-trash-desc">{t.trash.desc}</p>
        </div>
        {!loading && items.length > 0 && (
          <div className="lm-trash-header-actions">
            <button
              type="button"
              className="lm-danger-button"
              onClick={() => setConfirmTrash({ kind: "all", count: items.length })}
            >
              <Trash2 size={14} aria-hidden="true" />
              {t.trash.emptyTrashBtn}
            </button>
          </div>
        )}
      </header>
      {error && <p className="lm-form-error lm-trash-error" role="alert">{error}</p>}
      {loading ? (
        <div className="lm-library-empty lm-trash-empty" role="status" aria-live="polite">
          <span className="lm-empty-icon"><Trash2 size={20} aria-hidden="true" /></span>
          <p className="lm-trash-loading-text">{t.trash.loading}</p>
        </div>
      ) : items.length === 0 ? (
        <div className="lm-library-empty lm-trash-empty">
          <span className="lm-empty-icon"><Trash2 size={20} aria-hidden="true" /></span>
          <h2>{t.trash.emptyTitle}</h2>
          <p>{t.trash.emptyDesc}</p>
        </div>
      ) : (
        <div className="lm-trash-list" role="list" aria-label={t.trash.title}>
          {items.map((item) => {
            const originLabel = item.workspaceId ? workspaceNames.get(item.workspaceId) : t.common.myMaps;
            return (
              <div key={item.id} className="lm-trash-row" role="listitem">
                <div className="lm-trash-row-main">
                  <span className="lm-trash-row-icon" aria-hidden="true">
                    <GitBranch size={15} />
                  </span>
                  <div className="lm-trash-row-info">
                    <strong className="lm-trash-row-title" title={item.title}>{item.title}</strong>
                    <div className="lm-trash-row-meta">
                      <span className="lm-trash-badge">v{item.revision}</span>
                      {originLabel && (
                        <>
                          <span className="lm-trash-meta-sep" aria-hidden="true">·</span>
                          <span className="lm-trash-origin">{originLabel}</span>
                        </>
                      )}
                      <span className="lm-trash-meta-sep" aria-hidden="true">·</span>
                      <span>{t.trash.deletedAt(formatRelativeTime(item.deletedAt, locale))}</span>
                    </div>
                  </div>
                </div>
                <div className="lm-trash-row-actions">
                  <button
                    type="button"
                    className="lm-primary-button lm-trash-action-btn"
                    disabled={busyId === item.id}
                    onClick={() => void handleRestore(item.id, false)}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    {t.trash.restoreBtn}
                  </button>
                  <button
                    type="button"
                    className="lm-secondary-button lm-trash-action-btn"
                    disabled={busyId === item.id}
                    onClick={() => void handleRestore(item.id, true)}
                  >
                    <CopyPlus size={13} aria-hidden="true" />
                    {t.trash.restoreCopyBtn}
                  </button>
                  <button
                    type="button"
                    className="lm-danger-button lm-trash-action-btn"
                    disabled={busyId === item.id}
                    onClick={() => setConfirmTrash({ kind: "single", item })}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    {t.trash.deleteForeverBtn}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <ConfirmDialog
        open={confirmTrash !== null}
        eyebrow={t.deleteDialog.permanentEyebrow}
        title={confirmTrash?.kind === "all" ? t.trash.emptyTrashTitle : t.deleteDialog.permanentTitle}
        description={
          confirmTrash?.kind === "all"
            ? t.trash.emptyTrashConfirm(confirmTrash.count)
            : confirmTrash?.kind === "single"
              ? t.trash.permanentConfirm(confirmTrash.item.title)
              : ""
        }
        confirmLabel={confirmTrash?.kind === "all" ? t.trash.emptyTrashBtn : t.trash.deleteForeverBtn}
        busyLabel={t.deleteDialog.deleting}
        onConfirm={async () => {
          if (!confirmTrash) return;
          if (confirmTrash.kind === "all") await performEmptyTrash();
          else await performPermanentDelete(confirmTrash.item);
        }}
        onClose={() => setConfirmTrash(null)}
      />
    </div>
  );
}
