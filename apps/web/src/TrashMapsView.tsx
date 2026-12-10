import { useEffect, useMemo, useState } from "react";
import { CopyPlus, GitBranch, RotateCcw, Trash2 } from "lucide-react";
import { clearLocalAiChatCache } from "./drafts/ai-chat.js";
import { deleteCloud, emptyTrash, listTrash, restoreCloud, type TrashedMapSummary } from "./drafts/cloud.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { deleteLocal } from "./persistence.js";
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
