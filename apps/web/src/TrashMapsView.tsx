import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CopyPlus, GitBranch, RotateCcw, Trash2 } from "lucide-react";
import { clearLocalAiChatCaches } from "./drafts/ai-chat.js";
import { listTrashPage, purgeTrash, restoreCloud } from "./drafts/cloud.js";
import { TRASH_PAGE_SIZE, type TrashedMapSummary } from "./drafts/shared.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { deleteLocalMaps } from "./persistence.js";
import type { WorkspaceSummary } from "./api.js";
import { formatRelativeTime } from "./WorkspaceMapsView.js";

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

export function TrashMapsView({ owner, workspaces, onRestored }: {
  owner: string;
  workspaces: WorkspaceSummary[];
  onRestored: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const [items, setItems] = useState<TrashedMapSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [nextCursor, setNextCursor] = useState<string>();
  const generation = useRef<symbol | null>(null);
  const [confirmTrash, setConfirmTrash] = useState<
    | { kind: "single"; item: TrashedMapSummary }
    | { kind: "all"; items: TrashedMapSummary[] }
    | null
  >(null);
  const [error, setError] = useState("");
  const workspaceNames = useMemo(() => new Map(workspaces.map((space) => [space.id, space.name])), [workspaces]);

  const loadPage = useCallback(async (cursor?: string, notice = "") => {
    const current = Symbol();
    generation.current = current;
    if (!cursor) {
      setLoading(true);
      setItems([]);
      setNextCursor(undefined);
    }
    setBusy(true);
    setError(notice);
    try {
      const page = await listTrashPage(owner, cursor);
      if (current !== generation.current) return;
      setItems((prev) => {
        const merged = new Map((cursor ? prev : []).map((item) => [item.id, item]));
        for (const item of page.items) merged.set(item.id, item);
        return Array.from(merged.values());
      });
      setNextCursor(page.nextCursor);
    } catch (reason) {
      if (current === generation.current) setError([notice, errorText(reason, t.trash.loadError)].filter(Boolean).join(" "));
    } finally {
      if (current === generation.current) {
        setLoading(false);
        setBusy(false);
      }
    }
  }, [owner, t.trash.loadError]);

  useEffect(() => {
    void loadPage();
    return () => { generation.current = null; };
  }, [loadPage]);

  async function handleRestore(id: string, asCopy: boolean) {
    const current = generation.current;
    setBusy(true);
    setError("");
    try {
      const result = await restoreCloud(owner, id, asCopy);
      if (current !== generation.current) return;
      if (!asCopy) setItems((prev) => prev.filter((item) => item.id !== id));
      await onRestored();
      if (current === generation.current && asCopy && result.id) navigate(`/app/mindmaps/${result.id}`);
    } catch (reason) {
      if (current === generation.current) setError(errorText(reason, t.trash.actionError));
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }

  async function performPurge(selection: NonNullable<typeof confirmTrash>) {
    const current = generation.current;
    const confirmed = selection.kind === "all" ? selection.items : [selection.item];
    setBusy(true);
    setError("");
    try {
      for (let offset = 0; offset < confirmed.length; offset += TRASH_PAGE_SIZE) {
        if (current !== generation.current) return;
        const batch = confirmed.slice(offset, offset + TRASH_PAGE_SIZE);
        const ids = await purgeTrash(owner, batch);
        const deleted = new Set(ids);
        const [docs, chat] = await Promise.allSettled([deleteLocalMaps(owner, ids), clearLocalAiChatCaches(owner, ids)]);
        if (current !== generation.current) return;
        if (docs.status === "rejected" || chat.status === "rejected" || !chat.value) throw new Error(t.trash.localCleanupError);
        if (deleted.size !== batch.length) {
          await loadPage(undefined, t.trash.purgeChanged);
          return;
        }
        setItems((prev) => prev.filter((row) => !deleted.has(row.id)));
      }
      if (selection.kind === "all") await loadPage();
    } catch (reason) {
      if (current === generation.current) await loadPage(undefined, errorText(reason, t.trash.actionError));
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }

  return (
    <div className="lm-content-wide lm-trash-page">
      <header className="lm-trash-header">
        <div className="lm-trash-header-copy">
          <span className="lm-eyebrow">TRASH / RECYCLE BIN</span>
          <h1>
            {t.trash.title}
            {!loading && (items.length > 0 || !error) && <span className="lm-library-count">{items.length}{nextCursor && "+"}</span>}
          </h1>
          <p className="lm-trash-desc">{t.trash.desc}</p>
          {nextCursor && <p className="lm-trash-desc">{t.trash.loadBeforeEmpty}</p>}
        </div>
        {!loading && items.length > 0 && (
          <div className="lm-trash-header-actions">
            <button
              type="button"
              className="lm-danger-button"
              disabled={busy || Boolean(nextCursor)}
              onClick={() => setConfirmTrash({ kind: "all", items })}
            >
              <Trash2 size={14} aria-hidden="true" />
              {t.trash.emptyTrashBtn}
            </button>
          </div>
        )}
      </header>
      {error && <div className="lm-form-error lm-trash-error" role="alert">
        {error} <button type="button" className="lm-secondary-button" disabled={busy} onClick={() => void loadPage()}>{t.common.retry}</button>
      </div>}
      {loading ? (
        <div className="lm-library-empty lm-trash-empty" role="status" aria-live="polite">
          <span className="lm-empty-icon"><Trash2 size={20} aria-hidden="true" /></span>
          <p className="lm-trash-loading-text">{t.trash.loading}</p>
        </div>
      ) : items.length === 0 ? (error || nextCursor ? null : (
        <div className="lm-library-empty lm-trash-empty">
          <span className="lm-empty-icon"><Trash2 size={20} aria-hidden="true" /></span>
          <h2>{t.trash.emptyTitle}</h2>
          <p>{t.trash.emptyDesc}</p>
        </div>
      )) : (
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
                    disabled={busy}
                    onClick={() => void handleRestore(item.id, false)}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    {t.trash.restoreBtn}
                  </button>
                  <button
                    type="button"
                    className="lm-secondary-button lm-trash-action-btn"
                    disabled={busy}
                    onClick={() => void handleRestore(item.id, true)}
                  >
                    <CopyPlus size={13} aria-hidden="true" />
                    {t.trash.restoreCopyBtn}
                  </button>
                  <button
                    type="button"
                    className="lm-danger-button lm-trash-action-btn"
                    disabled={busy}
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
      {nextCursor && <div className="lm-library-pager">
        <button type="button" className="lm-secondary-button" disabled={busy} onClick={() => void loadPage(nextCursor)}>
          {busy ? t.trash.loading : t.workspace.loadMoreMaps}
        </button>
      </div>}
      <ConfirmDialog
        open={confirmTrash !== null}
        eyebrow={t.deleteDialog.permanentEyebrow}
        title={confirmTrash?.kind === "all" ? t.trash.emptyTrashTitle : t.deleteDialog.permanentTitle}
        description={
          confirmTrash?.kind === "all"
            ? t.trash.emptyTrashConfirm(confirmTrash.items.length)
            : confirmTrash?.kind === "single"
              ? t.trash.permanentConfirm(confirmTrash.item.title)
              : ""
        }
        confirmLabel={confirmTrash?.kind === "all" ? t.trash.emptyTrashBtn : t.trash.deleteForeverBtn}
        busyLabel={t.deleteDialog.deleting}
        onConfirm={() => confirmTrash ? performPurge(confirmTrash) : undefined}
        onClose={() => setConfirmTrash(null)}
      />
    </div>
  );
}
