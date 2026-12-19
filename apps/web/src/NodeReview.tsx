import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AtSign, Check, MessageSquare, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { collectAllTopics, getIntlLocale, richTextToPlainText } from "@mindmap/core";
import { useMindmapStore, useMindmapStoreApi } from "@mindmap/editor";
import { ApiError } from "./api.js";
import {
  extendedReviewApi,
  listMindmapMembers,
  type DirectoryMember,
  type ExtendedReviewDetail,
  type ExtendedReviewList,
  type ExtendedReviewMessage,
  type ExtendedReviewThread,
} from "./collab-api.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import {
  applyMentionSelection,
  filterMentionCandidates,
  findActiveMention,
  type MentionQuery,
} from "./collab-ui-helpers.js";
import { REVIEW_BODY_LIMIT } from "./drafts/reviews.js";
import { useI18n } from "./i18n.js";

export interface NodeReviewProps {
  owner: string;
  mapId: string;
  currentUserEmail?: string | null;
  liveReviewRevision?: number;
  liveOpenCount?: number;
  liveUnreadCount?: number;
  initialThreadId?: number | null;
  onConsumeInitialThread?: () => void;
  onMarkedRead?: () => void;
}

function renderBodyWithMentions(text: string) {
  const parts = text.split(/(@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g);
  return parts.map((part, idx) =>
    part.startsWith("@") && part.includes(".", 2) ? (
      <mark key={idx} className="lm-review-mention-chip">
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

export function NodeReview({
  owner,
  mapId,
  currentUserEmail,
  liveReviewRevision = 0,
  liveOpenCount,
  liveUnreadCount,
  initialThreadId = null,
  onConsumeInitialThread,
  onMarkedRead,
}: NodeReviewProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(Boolean(initialThreadId));
  const [pendingThreadId, setPendingThreadId] = useState<number | null>(initialThreadId);
  const [localUnread, setLocalUnread] = useState<number | null>(null);

  useEffect(() => {
    if (initialThreadId !== null && initialThreadId !== undefined) {
      setPendingThreadId(initialThreadId);
      setOpen(true);
    }
  }, [initialThreadId]);

  useEffect(() => {
    if (typeof liveUnreadCount === "number") {
      setLocalUnread(liveUnreadCount);
    }
  }, [liveUnreadCount]);

  const badgeCount = open ? 0 : (localUnread ?? liveUnreadCount ?? 0);

  return (
    <>
      <button
        type="button"
        className="lm-editor-nav-btn lm-review-trigger-btn"
        title={t.review.title}
        aria-label={
          badgeCount > 0 ? `${t.review.title} (${t.review.unreadBadgeAria(badgeCount)})` : t.review.title
        }
        onClick={() => setOpen(true)}
      >
        <MessageSquare size={13} aria-hidden="true" />
        <span className="@max-[1480px]/toolbar:sr-only">{t.review.title}</span>
        {badgeCount > 0 ? (
          <span className="lm-review-unread-badge" data-testid="review-unread-badge" aria-hidden="true">
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        ) : typeof liveOpenCount === "number" && liveOpenCount > 0 ? (
          <span className="lm-review-open-count" aria-hidden="true">
            {liveOpenCount}
          </span>
        ) : null}
      </button>
      {open && (
        <ReviewDialog
          owner={owner}
          mapId={mapId}
          currentUserEmail={currentUserEmail}
          liveReviewRevision={liveReviewRevision}
          initialThreadId={pendingThreadId}
          onConsumeInitialThread={() => {
            setPendingThreadId(null);
            onConsumeInitialThread?.();
          }}
          onMarkedRead={() => {
            setLocalUnread(0);
            onMarkedRead?.();
          }}
          onClose={() => {
            setOpen(false);
            setPendingThreadId(null);
          }}
        />
      )}
    </>
  );
}

function ReviewDialog({
  owner,
  mapId,
  currentUserEmail,
  liveReviewRevision,
  initialThreadId,
  onConsumeInitialThread,
  onMarkedRead,
  onClose,
}: {
  owner: string;
  mapId: string;
  currentUserEmail?: string | null;
  liveReviewRevision: number;
  initialThreadId: number | null;
  onConsumeInitialThread: () => void;
  onMarkedRead: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const msg = t.review;
  const dialog = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pendingMentionCaret = useRef<number | null>(null);
  const store = useMindmapStoreApi();
  const doc = useMindmapStore((state) => state.doc);
  const selectedIds = useMindmapStore((state) => state.selectedTopicIds);
  const sheets = useMemo(
    () => new Map(doc.sheets.map((sheet) => [sheet.id, { title: sheet.title, topics: collectAllTopics(sheet) }])),
    [doc.sheets],
  );
  const selected = selectedIds.length === 1 ? sheets.get(doc.activeSheetId)?.topics.get(selectedIds[0]) : undefined;
  const api = useMemo(() => extendedReviewApi(owner, mapId), [owner, mapId]);

  const [threadId, setThreadId] = useState<number | null>(initialThreadId);
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "resolved">("all");
  const [version, setVersion] = useState(0);
  const [loadedRevision, setLoadedRevision] = useState<number | null>(null);
  const notifyRead = useRef(onMarkedRead);
  const [view, setView] = useState<ExtendedReviewList | ExtendedReviewDetail | null>(null);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<number | null>(null);

  // Collaborator directory for @mention autocomplete
  const [members, setMembers] = useState<DirectoryMember[]>([]);
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  // Edit / delete state
  const [editing, setEditing] = useState<{ kind: "thread" | "reply"; id: number; body: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ kind: "thread" | "reply"; id: number } | null>(null);

  const thread = view && "thread" in view ? view.thread : null;
  const canPost = view && (view.access !== "viewer" || view.viewersCanComment);
  const statusOf = (reason: unknown) => (reason instanceof ApiError ? reason.status : 500);

  useEffect(() => {
    if (initialThreadId !== null) {
      setThreadId(initialThreadId);
      onConsumeInitialThread();
    }
  }, [initialThreadId, onConsumeInitialThread]);

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);

  useEffect(() => {
    notifyRead.current = onMarkedRead;
  }, [onMarkedRead]);

  useEffect(() => {
    if (loadedRevision !== liveReviewRevision) return;
    let active = true;
    void api.markRead().then(() => {
      if (active) notifyRead.current();
    }).catch((reason) => {
      if (!active) return;
      setLoadedRevision(null);
      setError(statusOf(reason));
    });
    return () => { active = false; };
  }, [api, loadedRevision, liveReviewRevision]);

  // Fetch collaborator directory for @mention autocomplete
  useEffect(() => {
    let active = true;
    void listMindmapMembers(mapId)
      .then((list) => {
        if (active) setMembers(list.filter((m) => Boolean(m.email)));
      })
      .catch(() => {
        // Gracefully degrade if backend doesn't expose directory yet
      });
    return () => {
      active = false;
    };
  }, [mapId]);

  useEffect(() => {
    let active = true;
    void (threadId === null ? api.list(undefined, statusFilter) : api.detail(threadId))
      .then((result) => {
        if (active) {
          setView(result);
          setLoadedRevision(liveReviewRevision);
          setError(null);
        }
      })
      .catch((reason) => {
        if (active) setError(statusOf(reason));
      });
    return () => {
      active = false;
    };
  }, [api, threadId, statusFilter, version, liveReviewRevision]);

  const mentionCandidates = useMemo(
    () => (mentionQuery ? filterMentionCandidates(members, mentionQuery.query, 6) : []),
    [members, mentionQuery],
  );

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionQuery?.query, mentionCandidates.length]);

  useLayoutEffect(() => {
    const caret = pendingMentionCaret.current;
    if (caret === null) return;
    pendingMentionCaret.current = null;
    textareaRef.current?.focus();
    textareaRef.current?.setSelectionRange(caret, caret);
  }, [body, mentionQuery]);

  const insertMention = useCallback(
    (email: string) => {
      if (!mentionQuery) return;
      const applied = applyMentionSelection(body, mentionQuery, email, REVIEW_BODY_LIMIT);
      pendingMentionCaret.current = applied.caret;
      setBody(applied.text);
      setMentionQuery(null);
    },
    [body, mentionQuery],
  );

  function refresh(clearView = false) {
    setError(null);
    if (clearView) setView(null);
    setVersion((previous) => previous + 1);
  }
  function show(id: number | null) {
    setError(null);
    setBody("");
    setMentionQuery(null);
    setEditing(null);
    setView(null);
    setThreadId(id);
  }

  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (reason) {
      setError(statusOf(reason));
    } finally {
      setBusy(false);
    }
  }

  async function more() {
    if (!view?.nextCursor) return;
    if ("threads" in view) {
      const next = await api.list(view.nextCursor, statusFilter);
      const seen = new Set(view.threads.map((item) => item.id));
      setView({ ...next, threads: [...view.threads, ...next.threads.filter((item) => !seen.has(item.id))] });
    } else {
      const next = await api.detail(view.thread.id, view.nextCursor);
      const seen = new Set(view.replies.map((item) => item.id));
      setView({ ...next, replies: [...view.replies, ...next.replies.filter((item) => !seen.has(item.id))] });
    }
  }

  function location(item: ExtendedReviewThread) {
    const sheet = sheets.get(item.sheetId);
    const topic = sheet?.topics.get(item.topicId);
    return sheet && topic
      ? `${sheet.title} · ${richTextToPlainText(topic.title) || msg.untitled}`
      : `${item.topicTitle || msg.untitled} · ${msg.removed}`;
  }

  function focus(item: ExtendedReviewThread) {
    const state = store.getState();
    if (state.doc.activeSheetId !== item.sheetId) state.dispatch({ type: "sheet/switch", sheetId: item.sheetId });
    state.setViewMode("canvas");
    state.setDrillRootId(item.topicId);
    state.selectTopics([item.topicId]);
    dialog.current?.close();
  }

  function canEditMessage(item: ExtendedReviewMessage): boolean {
    if (typeof item.canEdit === "boolean") return item.canEdit;
    if (!currentUserEmail) return false;
    return item.author.toLowerCase() === currentUserEmail.toLowerCase();
  }

  function canDeleteMessage(item: ExtendedReviewMessage): boolean {
    if (typeof item.canDelete === "boolean") return item.canDelete;
    if (view?.access === "owner") return true;
    if (!currentUserEmail) return false;
    return item.author.toLowerCase() === currentUserEmail.toLowerCase();
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionQuery && mentionCandidates.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((idx) => (idx + 1) % mentionCandidates.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((idx) => (idx - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const chosen = mentionCandidates[mentionIndex]?.email;
        if (chosen) insertMention(chosen);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMentionQuery(null);
        return;
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && body.trim()) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function renderMessage(item: ExtendedReviewMessage, kind: "thread" | "reply") {
    const isEditing = editing?.kind === kind && editing.id === item.id;
    const allowEdit = canEditMessage(item);
    const allowDelete = canDeleteMessage(item);
    return (
      <>
        <div className="lm-review-message-head">
          <small>
            {item.author} · <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(getIntlLocale(locale))}</time>
            {item.editedAt && <span className="lm-review-edited-tag"> · {msg.editedLabel}</span>}
          </small>
          {(allowEdit || allowDelete) && !isEditing && (
            <div className="lm-review-msg-tools">
              {allowEdit && (
                <button
                  type="button"
                  className="lm-review-inline-btn"
                  aria-label={msg.editBtn}
                  title={msg.editBtn}
                  disabled={busy}
                  onClick={() => setEditing({ kind, id: item.id, body: item.body })}
                >
                  <Pencil size={12} aria-hidden="true" />
                </button>
              )}
              {allowDelete && (
                <button
                  type="button"
                  className="lm-review-inline-btn is-danger"
                  aria-label={msg.deleteBtn}
                  title={msg.deleteBtn}
                  disabled={busy}
                  onClick={() => setPendingDelete({ kind, id: item.id })}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
        {isEditing ? (
          <form
            className="lm-review-edit-form"
            onSubmit={(event) => {
              event.preventDefault();
              const clean = editing.body.trim();
              if (!clean) return;
              void act(async () => {
                if (kind === "thread") {
                  await api.editThread(item.id, clean);
                } else if (thread) {
                  await api.editReply(thread.id, item.id, clean);
                }
                setEditing(null);
                refresh();
              });
            }}
          >
            <textarea
              value={editing.body}
              maxLength={REVIEW_BODY_LIMIT}
              rows={2}
              disabled={busy}
              onChange={(event) => setEditing({ ...editing, body: event.target.value })}
              autoFocus
            />
            <div className="lm-review-actions">
              <button type="button" className="lm-secondary-button" disabled={busy} onClick={() => setEditing(null)}>
                {t.common.cancel}
              </button>
              <button type="submit" className="lm-primary-button" disabled={busy || !editing.body.trim()}>
                <Check size={13} aria-hidden="true" /> {msg.saveEditBtn}
              </button>
            </div>
          </form>
        ) : (
          <p>{renderBodyWithMentions(item.body)}</p>
        )}
      </>
    );
  }

  const composer = canPost && (thread ? !thread.resolvedAt : selected) && (
    <form
      className="lm-review-compose"
      onSubmit={(event) => {
        event.preventDefault();
        if (!body.trim()) return;
        void act(async () => {
          if (thread) {
            await api.reply(thread.id, body);
            setBody("");
            setMentionQuery(null);
            refresh();
          } else if (selected) {
            const result = await api.create(doc.activeSheetId, selected.id, body);
            show(result.id);
          }
        });
      }}
    >
      <div className="lm-review-compose-head">
        <label htmlFor="lm-review-body">{thread ? msg.reply : msg.newComment}</label>
        {members.length > 0 && (
          <span className="lm-review-mention-hint">
            <AtSign size={11} aria-hidden="true" /> {msg.mentionHint}
          </span>
        )}
      </div>
      <div className="lm-review-textarea-wrap">
        <textarea
          ref={textareaRef}
          id="lm-review-body"
          value={body}
          maxLength={REVIEW_BODY_LIMIT}
          rows={3}
          disabled={busy}
          onKeyDown={handleComposerKeyDown}
          onChange={(event) => {
            const nextValue = event.target.value;
            setBody(nextValue);
            setMentionQuery(findActiveMention(nextValue, event.target.selectionStart ?? nextValue.length));
          }}
          onClick={(event) => {
            const el = event.currentTarget;
            setMentionQuery(findActiveMention(el.value, el.selectionStart ?? el.value.length));
          }}
        />
        {mentionQuery && mentionCandidates.length > 0 && (
          <ul
            className="lm-mention-dropdown"
            role="listbox"
            aria-label={msg.mentionListAria}
            data-testid="mention-autocomplete"
          >
            {mentionCandidates.map((member, index) => (
              <li key={member.subject} role="option" aria-selected={index === mentionIndex}>
                <button
                  type="button"
                  className={`lm-mention-option${index === mentionIndex ? " is-active" : ""}`}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    if (member.email) insertMention(member.email);
                  }}
                >
                  <span className="lm-mention-avatar" aria-hidden="true">
                    {(member.email ?? "?").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="lm-mention-email">{member.email}</span>
                  <span className="lm-mention-role">
                    {member.role === "owner" ? "Owner" : member.role === "editor" ? t.common.canEdit : t.common.canView}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button type="submit" className="lm-primary-button" disabled={busy || !body.trim()}>
        {thread ? msg.send : msg.start}
      </button>
    </form>
  );

  return createPortal(
    <dialog
      ref={dialog}
      className="lm-modal lm-review-dialog lm-portal-scope"
      aria-labelledby="lm-review-title"
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
    >
      <div className="lm-modal-inner">
        <div className="lm-modal-heading">
          <h2 id="lm-review-title">{msg.title}</h2>
          <div className="lm-review-actions">
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={msg.refresh}
              disabled={busy || (!view && error === null)}
              onClick={() => refresh(true)}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={t.common.close}
              onClick={() => dialog.current?.close()}
            >
              <X size={15} />
            </button>
          </div>
        </div>
        <p className="lm-modal-description">{msg.hint}</p>
        {threadId !== null && (
          <button type="button" className="lm-secondary-button" disabled={busy} onClick={() => show(null)}>
            {t.common.back}
          </button>
        )}
        {error !== null && (
          <p className="lm-form-error" role="alert">
            {error === 409
              ? msg.changed
              : error === 403 || error === 401
                ? msg.denied
                : error === 404
                  ? msg.missing
                  : msg.failed}
          </p>
        )}
        {!view && error === null && <p role="status">{msg.loading}</p>}
        {view && !canPost && <p className="lm-modal-description">{msg.readOnly}</p>}
        {view && "threads" in view && (
          <>
            {view.access === "owner" && (
              <label className="lm-review-policy">
                <input
                  type="checkbox"
                  checked={view.viewersCanComment}
                  disabled={busy}
                  onChange={(event) => {
                    const allowed = event.target.checked;
                    void act(async () => {
                      await api.policy(allowed);
                      setView({ ...view, viewersCanComment: allowed });
                    });
                  }}
                />
                {msg.policy}
              </label>
            )}
            {canPost && (
              <p className="lm-review-anchor">
                {selected ? msg.selected(richTextToPlainText(selected.title) || msg.untitled) : msg.selectOne}
              </p>
            )}
            {composer}
            <div className="lm-review-list-head">
              <h3>{msg.all}</h3>
              <div className="lm-review-filter-tabs" role="tablist" aria-label={msg.all}>
                {(["all", "open", "resolved"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === tab}
                    onClick={() => {
                      if (statusFilter !== tab) {
                        setError(null);
                        setView(null);
                        setStatusFilter(tab);
                      }
                    }}
                    className={statusFilter === tab ? "lm-primary-button" : "lm-secondary-button"}
                  >
                    {tab === "all" ? msg.filterAll : tab === "open" ? msg.open : msg.resolved}
                  </button>
                ))}
              </div>
            </div>
            {view.threads.length === 0 && <p className="lm-modal-description">{msg.empty}</p>}
            <ul className="lm-review-threads">
              {view.threads.map((item) => {
                const topicExists = Boolean(sheets.get(item.sheetId)?.topics.has(item.topicId));
                return (
                  <li key={item.id} className="lm-review-thread-row">
                    <button
                      type="button"
                      className="lm-review-thread-main"
                      disabled={busy}
                      onClick={() => show(item.id)}
                    >
                      <strong>{location(item)}</strong>
                      <small>
                        {item.resolvedAt ? msg.resolved : msg.open} · {item.author}
                        {typeof item.replyCount === "number" && item.replyCount > 0
                          ? ` · ${msg.replyCount(item.replyCount)}`
                          : ""}
                      </small>
                      <span>{item.body}</span>
                    </button>
                    {topicExists && (
                      <button
                        type="button"
                        className="lm-review-jump-btn"
                        title={msg.jumpToTopic}
                        aria-label={`${msg.jumpToTopic}: ${location(item)}`}
                        onClick={() => focus(item)}
                      >
                        {msg.jumpToTopic}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {view && "thread" in view && (
          <>
            <h3>{location(view.thread)}</h3>
            <article className="lm-review-message">{renderMessage(view.thread, "thread")}</article>
            {view.thread.resolvedBy && view.thread.resolvedAt && (
              <p className="lm-review-anchor">
                {msg.resolvedBy(view.thread.resolvedBy)} ·{" "}
                <time dateTime={view.thread.resolvedAt}>
                  {new Date(view.thread.resolvedAt).toLocaleString(getIntlLocale(locale))}
                </time>
              </p>
            )}
            <div className="lm-review-actions">
              {sheets.get(view.thread.sheetId)?.topics.has(view.thread.topicId) && (
                <button
                  type="button"
                  className="lm-secondary-button"
                  disabled={busy}
                  onClick={() => focus(view.thread)}
                >
                  {msg.focus}
                </button>
              )}
              {view.access !== "viewer" && (
                <button
                  type="button"
                  className="lm-secondary-button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await api.resolve(view.thread.id, !view.thread.resolvedAt);
                      refresh();
                    })
                  }
                >
                  {view.thread.resolvedAt ? msg.reopen : msg.resolve}
                </button>
              )}
            </div>
            <ol className="lm-review-replies">
              {[...view.replies].reverse().map((reply) => (
                <li className="lm-review-message" key={reply.id}>
                  {renderMessage(reply, "reply")}
                </li>
              ))}
            </ol>
            {composer}
          </>
        )}
        {view?.nextCursor && (
          <button type="button" className="lm-secondary-button" disabled={busy} onClick={() => void act(more)}>
            {msg.more}
          </button>
        )}
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        eyebrow="COMMENTS / DELETE"
        title={msg.deleteBtn}
        description={pendingDelete?.kind === "thread" ? msg.deleteThreadConfirm : msg.deleteReplyConfirm}
        confirmLabel={msg.deleteBtn}
        busyLabel={t.deleteDialog.deleting}
        onConfirm={async () => {
          if (!pendingDelete) return;
          if (pendingDelete.kind === "thread") {
            await api.deleteThread(pendingDelete.id);
            show(null);
          } else if (thread) {
            await api.deleteReply(thread.id, pendingDelete.id);
            refresh();
          }
        }}
        onClose={() => setPendingDelete(null)}
      />
    </dialog>,
    document.body,
  );
}
