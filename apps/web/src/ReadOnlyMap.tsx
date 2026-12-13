import "./editor-styles.css";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { LocalImmerSyncAdapter, type MindmapDocument, type SyncAdapter } from "@mindmap/core";
import { MindmapEditor, type AiChatPersistence, type DecisionTaskEvent, type LeftPanelMode } from "@mindmap/editor";
import { ApiError, copyPublicMap } from "./api.js";
import { CloudError, readViewSnapshot, type PublicViewMeta, type ViewAccess } from "./drafts/cloud.js";
import { mapTitle } from "./drafts/shared.js";
import { createSavedDocumentRevisionTracker } from "./sources/saved-document-revision.js";
import { useI18n } from "./i18n.js";
import { AppLink, navigate } from "./navigation.js";
import { Brand, type UiTheme } from "./ui.js";

function readOnlySource(doc: MindmapDocument) {
  const source = new LocalImmerSyncAdapter(doc);
  let chosenSheet: string | undefined;
  const adapter: SyncAdapter = {
    getDocument: () => source.getDocument(), subscribe: (listener) => source.subscribe(listener),
    applyCommand(command) {
      if (command.type === "sheet/switch") chosenSheet = command.sheetId;
      if (command.type === "sheet/switch" || command.type === "topic/toggleCollapse") return source.applyCommand(command);
    },
    replaceDocument: () => {}, undo: () => {}, redo: () => {}, canUndo: () => false, canRedo: () => false,
  };
  return { adapter, refresh(next: MindmapDocument) {
    if (chosenSheet && !next.sheets.some((sheet) => sheet.id === chosenSheet)) chosenSheet = undefined;
    source.replaceDocument(chosenSheet ? { ...next, activeSheetId: chosenSheet } : next);
  } };
}

export function ReadOnlyMap({ id, access, theme, navigation, leftPanel, onLeftPanelChange, chatPersistence, initialFocusTopicId, onDecisionTaskEvent, listError, children }: {
  id: string; access: ViewAccess; theme: UiTheme; navigation?: (title: string) => ReactNode;
  leftPanel?: LeftPanelMode; onLeftPanelChange?: (panel: LeftPanelMode) => void;
  chatPersistence?: AiChatPersistence; initialFocusTopicId?: string; listError?: string; children?: ReactNode;
  onDecisionTaskEvent?: (event: DecisionTaskEvent) => void;
}) {
  const { t } = useI18n();
  const owner = "owner" in access ? access.owner : undefined;
  const token = "token" in access ? access.token : undefined;
  const savedDocumentRevision = useMemo(() => createSavedDocumentRevisionTracker(owner ?? token ?? "", id), [id, owner, token]);
  const [sharePassword, setSharePassword] = useState("");
  const [passwordDraft, setPasswordDraft] = useState("");
  const [passwordAttempt, setPasswordAttempt] = useState(0);
  const [passwordError, setPasswordError] = useState(false);
  const [view, setView] = useState<{ adapter: SyncAdapter; title: string; publicMeta?: PublicViewMeta } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "retrying" | "unavailable" | "password">("loading");
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyError, setCopyError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let revision = 0;
    let etag: string | undefined;
    let live: ReturnType<typeof readOnlySource> | undefined;
    let timer: number | undefined;
    let pending = false;
    let ended = false;
    // Password-protected public links execute expensive PBKDF2 hashing on the Worker per request;
    // back off polling once unlocked so live viewers don't hammer PBKDF2 every 5 seconds.
    const pollIntervalMs = !owner && sharePassword ? 30_000 : 5_000;
    async function refresh() {
      window.clearTimeout(timer);
      if (ended || pending || document.hidden) return;
      pending = true;
      try {
        const next = await readViewSnapshot(
          id,
          owner !== undefined ? { owner } : { token: token ?? "", ...(sharePassword ? { password: sharePassword } : {}) },
          revision,
          controller.signal,
          etag,
        );
        if (ended) return;
        if (next) {
          // Public links return a redacted projection, not the complete saved document.
          if (owner !== undefined) savedDocumentRevision.confirm(next.document, next.revision);
          if (live) live.refresh(next.document);
          else live = readOnlySource(next.document);
          revision = next.revision;
          etag = next.etag;
          setView({ adapter: live.adapter, title: mapTitle(next.document), publicMeta: next.publicMeta });
        }
        setPasswordError(false);
        setStatus("ready");
      } catch (reason) {
        if (ended) return;
        if (reason instanceof CloudError && reason.status === 401 && !owner) {
          ended = true;
          savedDocumentRevision.clear();
          setView(null);
          setPasswordError(Boolean(sharePassword));
          setStatus("password");
        } else if (reason instanceof CloudError && [401, 403, 404].includes(reason.status)) {
          ended = true;
          savedDocumentRevision.clear();
          setView(null);
          setStatus("unavailable");
        } else setStatus("retrying");
      } finally {
        pending = false;
        if (!ended && !document.hidden) timer = window.setTimeout(refresh, pollIntervalMs);
      }
    }
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      ended = true;
      savedDocumentRevision.clear();
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [id, owner, token, sharePassword, passwordAttempt, savedDocumentRevision]);

  if (status === "password") {
    return (
      <div className="lm-not-found">
        <span className="lm-eyebrow">PROTECTED BRIEF</span>
        <h1>{t.editorWorkspace.protectedTitle}</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!passwordDraft.trim()) return;
            setPasswordError(false);
            setStatus("loading");
            setSharePassword(passwordDraft);
            setPasswordAttempt((count) => count + 1);
          }}
          style={{ display: "flex", gap: 8, marginTop: 12 }}
        >
          <input
            type="password"
            value={passwordDraft}
            onChange={(e) => { setPasswordDraft(e.target.value); if (passwordError) setPasswordError(false); }}
            placeholder={t.editorWorkspace.protectedPlaceholder}
            autoFocus
          />
          <button type="submit" className="lm-primary-button">{t.editorWorkspace.protectedUnlock}</button>
        </form>
        {passwordError && (
          <p className="lm-form-error" role="alert" style={{ marginTop: 10 }}>
            {t.editorWorkspace.protectedWrongPassword}
          </p>
        )}
      </div>
    );
  }
  if (status === "unavailable") return <div className="lm-not-found"><h1>{t.editorWorkspace.cannotOpenShared}</h1>
    <p role="alert">{t.editorWorkspace.mapUnavailable}</p><AppLink href={owner ? "/app" : "/"} className="lm-primary-button">{owner ? t.notFound.backToWorkspace : t.login.backHome}</AppLink></div>;
  if (!view) return <div className="lm-loading" role="status">{status === "retrying" ? t.editorWorkspace.retrying : t.editorWorkspace.loadingShared}</div>;
  async function handleCopyAsMyTask() {
    if (!token || copyBusy) return;
    setCopyBusy(true);
    setCopyError("");
    try {
      const copied = await copyPublicMap(id, token, sharePassword ? { password: sharePassword } : undefined);
      navigate(`/app/mindmaps/${copied.id}`);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) {
        if (reason.passwordRequired) {
          setPasswordError(Boolean(sharePassword));
          setStatus("password");
          return;
        }
        const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        navigate(`/login?next=${encodeURIComponent(returnTo)}`);
        return;
      }
      setCopyError(reason instanceof Error ? reason.message : t.editorWorkspace.publicCopyError);
    } finally {
      setCopyBusy(false);
    }
  }

  return <div className="lm-editor-host lm-viewer-editor">
    {(status === "retrying" || listError || copyError) && (
      <div className="lm-editor-alerts">
        <div className="lm-editor-error" role="status">{status === "retrying" ? t.editorWorkspace.retrying : (copyError || listError)}</div>
      </div>
    )}
    <MindmapEditor adapter={view.adapter} chromeTheme={theme} readOnly enableVideoPreview leftPanel={leftPanel} onLeftPanelChange={onLeftPanelChange} chatPersistence={chatPersistence}
      mapId={id} initialFocusTopicId={initialFocusTopicId} onDecisionTaskEvent={onDecisionTaskEvent}
      getSavedDocumentRevision={savedDocumentRevision.getRevision}
      initialDecisionBriefOpen={Boolean(owner && view.adapter.getDocument().sheets.find((sheet) => sheet.id === view.adapter.getDocument().activeSheetId)?.sourceTask)}
      accountControl={<div className="lm-editor-navigation">{navigation ? navigation(view.title) : <><Brand to="/" compact/><span className="lm-editor-map-title" title={view.title}>{view.title}</span></>}
        <span className="lm-editor-viewer-label" title={t.editorWorkspace.readonlyBanner}>{t.common.readOnly}</span>
        {view.publicMeta && (
          <span className="lm-editor-viewer-label lm-public-disclosure-pill">
            {t.editorWorkspace.publicDisclosureBadge(view.publicMeta.citations)}
          </span>
        )}
        {view.publicMeta?.pinnedRevision !== null && view.publicMeta?.pinnedRevision !== undefined && (
          <span className="lm-editor-viewer-label lm-public-disclosure-pill">
            {t.editorWorkspace.publicPinnedBadge(view.publicMeta.pinnedRevision)}
          </span>
        )}
        {!owner && token && view.publicMeta?.allowCopy && (
          <button
            type="button"
            className="lm-primary-button lm-public-copy-btn"
            disabled={copyBusy}
            title={t.editorWorkspace.publicCopySignInHint}
            onClick={() => void handleCopyAsMyTask()}
          >
            {copyBusy ? t.editorWorkspace.publicCopyingBtn : t.editorWorkspace.publicCopyBtn}
          </button>
        )}
      </div>}/>
    {children}
  </div>;
}
