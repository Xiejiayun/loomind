import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Download, GitCompare, History, RotateCcw, X } from "lucide-react";
import { collectAllTopics, diffMindmapDocuments, getIntlLocale, type MindmapDocument } from "@mindmap/core";
import {
  listRevisions,
  readRevision,
  setRevisionMilestone,
  type MindmapRevisionSnapshot,
  type MindmapRevisionSummary,
} from "./drafts/cloud.js";
import { resolveAuthorLabel } from "./collab-ui-helpers.js";
import { ConfirmDialog, PromptDialog } from "./ConfirmDialog.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { MapThumbnail } from "./MapThumbnail.js";
import type { UiTheme } from "./ui.js";

type RevisionSummaryWithEmail = MindmapRevisionSummary & { savedByEmail?: string | null };
type RevisionSnapshotWithEmail = MindmapRevisionSnapshot & { savedByEmail?: string | null };

function countDocumentTopics(doc: MindmapDocument): number {
  return doc.sheets.reduce((sum, s) => sum + collectAllTopics(s).size, 0);
}

export function VersionHistoryDialog({
  open,
  owner,
  mapId,
  mapTitle,
  currentDoc,
  theme,
  readOnly = false,
  onRestore,
  onClose,
}: {
  open: boolean;
  owner: string;
  mapId: string;
  mapTitle: string;
  currentDoc?: MindmapDocument;
  theme: UiTheme;
  readOnly?: boolean;
  onRestore?: (doc: MindmapDocument) => void;
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [revisions, setRevisions] = useState<RevisionSummaryWithEmail[]>([]);
  const [selectedRev, setSelectedRev] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<RevisionSnapshotWithEmail | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [loadingSnap, setLoadingSnap] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [savingMilestone, setSavingMilestone] = useState(false);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [milestonePromptOpen, setMilestonePromptOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    if (!open) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
    let active = true;
    setError("");
    setRevisions([]);
    setSelectedRev(null);
    setSnapshot(null);
    setLoadingList(true);
    void listRevisions(owner, mapId)
      .then((list) => {
        if (!active) return;
        setRevisions(list);
        if (list.length > 0) setSelectedRev(list[0].revision);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : getWebMessages().historyDialog.listError);
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });
    return () => { active = false; };
  }, [open, owner, mapId]);

  useEffect(() => {
    if (!open || selectedRev === null) return;
    let active = true;
    setLoadingSnap(true);
    setError("");
    void readRevision(owner, mapId, selectedRev)
      .then((snap) => {
        if (active) setSnapshot(snap);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : getWebMessages().historyDialog.readError);
      })
      .finally(() => {
        if (active) setLoadingSnap(false);
      });
    return () => { active = false; };
  }, [open, owner, mapId, selectedRev]);

  const handleDownload = () => {
    if (!snapshot) return;
    const blob = new Blob([JSON.stringify(snapshot.document, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `loomind-${mapId}-v${snapshot.revision}.json`;
    try {
      link.click();
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  const handleRestore = () => {
    if (!snapshot || readOnly || !onRestore) return;
    setRestoreConfirmOpen(true);
  };

  const confirmRestore = () => {
    if (!snapshot || readOnly || !onRestore) return;
    onRestore(snapshot.document);
    setRestoreConfirmOpen(false);
    dialog.current?.close();
  };

  const currentMilestoneName = snapshot
    ? (revisions.find((r) => r.revision === snapshot.revision)?.milestoneName ?? "")
    : "";

  const handleSaveMilestone = async (entered: string) => {
    if (!snapshot || readOnly || savingMilestone) return;
    setSavingMilestone(true);
    setError("");
    try {
      const updated = await setRevisionMilestone(owner, mapId, snapshot.revision, entered.trim());
      setRevisions((prev) =>
        prev.map((item) =>
          item.revision === updated.revision
            ? { ...item, milestoneName: updated.milestoneName, isMilestone: updated.isMilestone }
            : item,
        ),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.historyDialog.milestoneError);
      throw reason;
    } finally {
      setSavingMilestone(false);
    }
  };

  const diffSummary = useMemo(
    () => (showDiff && snapshot && currentDoc ? diffMindmapDocuments(snapshot.document, currentDoc) : null),
    [showDiff, snapshot, currentDoc],
  );

  const fmtTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleString(getIntlLocale(locale), {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  };

  return (
    <dialog ref={dialog} className="lm-modal lm-history-modal" aria-labelledby="lm-history-title" onClose={onClose}>
      {open && (
        <div className="lm-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">VERSION HISTORY</span>
              <h2 id="lm-history-title">{t.historyDialog.title}</h2>
            </div>
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={t.common.close}
              onClick={() => dialog.current?.close()}
            >
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">{t.historyDialog.desc(mapTitle)}</p>

          {error && <p className="lm-form-error" role="alert">{error}</p>}

          <div className="lm-history-grid">
            <div className="lm-history-list" role="listbox" aria-label={t.historyDialog.listAria}>
              {loadingList ? (
                <p className="lm-muted">{t.historyDialog.loading}</p>
              ) : revisions.length === 0 ? (
                <p className="lm-muted">{t.historyDialog.empty}</p>
              ) : (
                revisions.map((item, idx) => (
                  <button
                    key={item.revision}
                    type="button"
                    role="option"
                    aria-selected={selectedRev === item.revision}
                    className={`lm-history-item ${selectedRev === item.revision ? "is-selected" : ""}`}
                    onClick={() => setSelectedRev(item.revision)}
                  >
                    <div className="lm-history-item-top">
                      <strong>v{item.revision}</strong>
                      {item.isMilestone && (
                        <span className="lm-history-current" style={{ background: "rgba(245, 158, 11, 0.16)", color: "#b45309" }}>
                          ★ {item.milestoneName || t.historyDialog.milestoneBadge}
                        </span>
                      )}
                      {idx === 0 && <span className="lm-history-current">{t.historyDialog.latestBadge}</span>}
                    </div>
                    <span className="lm-history-item-title">{item.title}</span>
                    <small className="lm-history-item-author">
                      {resolveAuthorLabel(item, t.historyDialog.savedByUnknown)} · {fmtTime(item.createdAt)}
                    </small>
                  </button>
                ))
              )}
            </div>

            <div className="lm-history-preview">
              {loadingSnap ? (
                <div className="lm-history-preview-empty">
                  <History size={20} />
                  <span>{t.historyDialog.loadingPreview}</span>
                </div>
              ) : snapshot ? (
                <>
                  <div className="lm-history-thumb">
                    <MapThumbnail doc={snapshot.document} appearance={theme} />
                  </div>
                  <div className="lm-history-meta">
                    <strong>v{snapshot.revision} · {snapshot.title}</strong>
                    <span>
                      {t.historyDialog.stats(snapshot.document.sheets.length, countDocumentTopics(snapshot.document))}
                    </span>
                    <small>
                      {t.historyDialog.savedBy(
                        resolveAuthorLabel(
                          revisions.find((r) => r.revision === snapshot.revision) ?? snapshot,
                          t.historyDialog.savedByUnknown,
                        ),
                      )}{" "}
                      · {fmtTime(snapshot.createdAt)}
                    </small>
                  </div>
                  <div className="lm-history-actions">
                    <button type="button" className="lm-secondary-button" onClick={handleDownload}>
                      <Download size={14} /> {t.historyDialog.downloadBtn}
                    </button>
                    {currentDoc && (
                      <button type="button" className="lm-secondary-button" onClick={() => setShowDiff((v) => !v)}>
                        <GitCompare size={14} /> {showDiff ? t.historyDialog.hideDiffBtn : t.historyDialog.compareBtn}
                      </button>
                    )}
                    {!readOnly && (
                      <button
                        type="button"
                        className="lm-secondary-button"
                        disabled={savingMilestone}
                        onClick={() => setMilestonePromptOpen(true)}
                      >
                        <Bookmark size={14} /> {t.historyDialog.milestoneBtn}
                      </button>
                    )}
                    {!readOnly && onRestore && (
                      <button type="button" className="lm-primary-button" onClick={handleRestore}>
                        <RotateCcw size={14} /> {t.historyDialog.restoreBtn}
                      </button>
                    )}
                  </div>
                  {diffSummary && (
                    <div
                      className="mt-3 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] p-3 text-xs"
                      data-history-diff="true"
                    >
                      <div className="mb-1.5 flex flex-wrap items-center gap-2 font-semibold">
                        <span>{t.historyDialog.diffHeading(snapshot.revision)}</span>
                        <span className="text-emerald-600 dark:text-emerald-400">+{diffSummary.added.length}</span>
                        <span className="text-amber-600 dark:text-amber-400">~{diffSummary.modified.length}</span>
                        <span className="text-rose-600 dark:text-rose-400">-{diffSummary.removed.length}</span>
                      </div>
                      {diffSummary.added.length === 0 && diffSummary.modified.length === 0 && diffSummary.removed.length === 0 ? (
                        <p className="lm-muted">{t.historyDialog.diffNoChanges}</p>
                      ) : (
                        <ul className="max-h-36 space-y-1 overflow-y-auto">
                          {diffSummary.added.slice(0, 8).map((entry) => (
                            <li key={`a-${entry.topicId}`} className="truncate text-emerald-700 dark:text-emerald-300">
                              + {entry.title}
                            </li>
                          ))}
                          {diffSummary.modified.slice(0, 8).map((entry) => (
                            <li key={`m-${entry.topicId}`} className="truncate text-amber-700 dark:text-amber-300">
                              ~ {entry.title} ({entry.changedFields?.join(", ")})
                            </li>
                          ))}
                          {diffSummary.removed.slice(0, 8).map((entry) => (
                            <li key={`r-${entry.topicId}`} className="truncate text-rose-700 dark:text-rose-300">
                              - {entry.title}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="lm-history-preview-empty">
                  <History size={20} />
                  <span>{t.historyDialog.selectHint}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={restoreConfirmOpen && snapshot !== null}
        eyebrow="VERSION HISTORY"
        title={t.historyDialog.restoreTitle}
        description={snapshot ? t.historyDialog.restoreConfirm(snapshot.revision) : ""}
        confirmLabel={t.historyDialog.restoreBtn}
        busyLabel={t.historyDialog.restoring}
        tone="primary"
        onConfirm={confirmRestore}
        onClose={() => setRestoreConfirmOpen(false)}
      />
      <PromptDialog
        open={milestonePromptOpen && snapshot !== null}
        eyebrow="VERSION MILESTONE"
        title={t.historyDialog.milestoneTitle}
        description={t.historyDialog.milestonePrompt}
        label={t.historyDialog.milestoneLabel}
        placeholder={t.historyDialog.milestonePlaceholder}
        initialValue={currentMilestoneName}
        allowEmpty
        confirmLabel={t.historyDialog.milestoneSaveBtn}
        busyLabel={t.historyDialog.milestoneSaving}
        onConfirm={handleSaveMilestone}
        onClose={() => setMilestonePromptOpen(false)}
      />
    </dialog>
  );
}
