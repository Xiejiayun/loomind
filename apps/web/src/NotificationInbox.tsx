import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AtSign, Bell, Check, CheckCheck, Mail, MessageSquare, X } from "lucide-react";
import { listInboxInvites, type InboxInvite } from "./api.js";
import {
  listNotifications,
  markNotificationsRead,
  type NotificationInboxResponse,
  type NotificationItem,
} from "./collab-api.js";
import { notificationTargetPath } from "./collab-ui-helpers.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { formatRelativeTime } from "./WorkspaceMapsView.js";

function invitationId(item: NotificationItem) {
  return item.inviteId ?? item.id.replace(/^invite:/, "");
}

function withoutInvites(data: NotificationInboxResponse, resolved: ReadonlySet<string>) {
  const items = data.items.filter(item => item.kind !== "invite" || !resolved.has(invitationId(item)));
  const removed = data.items.length - items.length;
  const pendingInvites = Math.max(0, data.pendingInvites - removed);
  return {
    ...data, items, pendingInvites,
    unreadCount: Math.max(0, data.unreadCount - removed),
    needsCountRefresh: removed < resolved.size && pendingInvites > items.filter(item => item.kind === "invite").length,
  };
}

export function useWorkspaceInbox() {
  const [pendingInvites, setPendingInvites] = useState<InboxInvite[]>([]);
  const [inviteError, setInviteError] = useState("");
  const [inbox, setInbox] = useState<ReturnType<typeof withoutInvites> | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const inviteRead = useRef<Set<string> | null>(null);
  const notificationRead = useRef<Set<string> | null>(null);

  const beginInviteRead = useCallback(() => {
    const resolved = new Set<string>();
    inviteRead.current = resolved;
    return (items: InboxInvite[] | undefined, error = "") => {
      if (inviteRead.current !== resolved) return;
      inviteRead.current = null;
      setInviteError(error);
      if (items) setPendingInvites(items.filter(item => !resolved.has(item.id)));
    };
  }, []);

  const loadInbox = useCallback(async () => {
    const resolved = new Set<string>();
    notificationRead.current = resolved;
    setLoading(true);
    setLoadError("");
    try {
      const data = await listNotifications({ limit: 40 });
      if (notificationRead.current === resolved) setInbox(withoutInvites(data, resolved));
    } catch (reason) {
      if (notificationRead.current === resolved) {
        setLoadError(reason instanceof Error ? reason.message : getWebMessages().notifications.loadError);
      }
    } finally {
      if (notificationRead.current === resolved) {
        notificationRead.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let lastRefreshAt = Date.now();
    void loadInbox();
    const refreshInbox = () => {
      const now = Date.now();
      if (now - lastRefreshAt < 15_000) return;
      lastRefreshAt = now;
      void loadInbox();
      const receiveInvites = beginInviteRead();
      void listInboxInvites().then(items => receiveInvites(items), reason => {
        receiveInvites(undefined, reason instanceof Error ? reason.message : getWebMessages().workspace.readCloudError);
      });
    };
    window.addEventListener("focus", refreshInbox);
    return () => {
      window.removeEventListener("focus", refreshInbox);
      inviteRead.current = null;
      notificationRead.current = null;
    };
  }, [beginInviteRead, loadInbox]);

  useEffect(() => {
    if (inbox?.needsCountRefresh) void loadInbox();
  }, [inbox, loadInbox]);

  const confirmDecision = (id: string) => {
    inviteRead.current?.add(id);
    notificationRead.current?.add(id);
    setPendingInvites(current => current.filter(item => item.id !== id));
    setInbox(current => current && withoutInvites(current, new Set([id])));
  };

  return {
    beginInviteRead, confirmDecision, pendingInvites, inviteError, dismissInviteError: () => setInviteError(""),
    inbox, setInbox, loading, loadError, loadInbox,
  };
}

export function NotificationInbox({
  feed,
  onAcceptInvite,
  onDeclineInvite,
  variant = "sidebar",
  onAfterNavigate,
}: {
  feed: ReturnType<typeof useWorkspaceInbox>;
  onAcceptInvite?: (invite: InboxInvite) => Promise<void>;
  onDeclineInvite?: (invite: InboxInvite) => Promise<void>;
  variant?: "sidebar" | "editor";
  onAfterNavigate?: () => void;
}) {
  const { t, locale } = useI18n();
  const { pendingInvites, inbox, setInbox, loading, loadError, loadInbox } = feed;
  const [open, setOpen] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const node = dialogRef.current;
    if (!open) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
  }, [open]);

  function openInbox() {
    setError("");
    setOpen(true);
    void loadInbox();
  }

  const fallbackInviteItems: NotificationItem[] = pendingInvites.map((inv) => ({
    id: `invite:${inv.id}`,
    kind: "invite",
    resourceType: inv.type,
    resourceId: inv.resourceId,
    inviteId: inv.id,
    inviteRole: inv.role,
    mapId: inv.type === "mindmap" ? inv.resourceId : undefined,
    mapTitle: inv.type === "mindmap" ? inv.name : undefined,
    workspaceId: inv.type === "workspace" ? inv.resourceId : undefined,
    workspaceName: inv.type === "workspace" ? inv.name : undefined,
    author: inv.inviterEmail,
    excerpt: inv.name,
    createdAt: inv.createdAt,
    read: false,
  }));

  const items = inbox ? inbox.items : fallbackInviteItems;
  const unreadCount = inbox ? inbox.unreadCount : pendingInvites.length;

  async function handleMarkAllRead() {
    if (markingAll) return;
    setMarkingAll(true);
    setError("");
    try {
      await markNotificationsRead({ all: true });
      setInbox((current) =>
        current
          ? {
              ...current,
              unreadMentions: 0,
              unreadReviews: 0,
              unreadCount: current.pendingInvites,
              items: current.items.map((item) => (item.kind === "invite" ? item : { ...item, read: true })),
            }
          : current,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.notifications.loadError);
    } finally {
      setMarkingAll(false);
    }
  }

  function resolveInvite(item: NotificationItem): InboxInvite | null {
    const id = invitationId(item);
    const matched = pendingInvites.find((inv) => inv.id === id);
    if (matched) return matched;
    if (item.kind !== "invite" || !item.resourceId || !item.resourceType) return null;
    return {
      id,
      type: item.resourceType,
      resourceId: item.resourceId,
      name: item.mapTitle || item.workspaceName || item.excerpt,
      role: item.inviteRole ?? "viewer",
      inviterEmail: item.author,
      createdAt: item.createdAt,
      expiresAt: item.createdAt,
    };
  }

  async function handleInviteDecision(item: NotificationItem, decision: "accept" | "decline") {
    const invite = resolveInvite(item);
    if (!invite) return;
    const handler = decision === "accept" ? onAcceptInvite : onDeclineInvite;
    if (!handler) return;
    setBusyInviteId(invite.id);
    setError("");
    try {
      await handler(invite);
      if (decision === "accept") {
        dialogRef.current?.close();
        onAfterNavigate?.();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.mapList.actionFailed);
    } finally {
      setBusyInviteId(null);
    }
  }

  function handleOpenNotification(item: NotificationItem) {
    const targetUrl = notificationTargetPath(item);
    if (!targetUrl || !item.mapId) return;
    void markNotificationsRead({ mapId: item.mapId }).catch(() => {});
    setInbox((current) =>
      current
        ? {
            ...current,
            items: current.items.map((entry) =>
              entry.mapId === item.mapId && entry.kind !== "invite" ? { ...entry, read: true } : entry,
            ),
            unreadCount: current.items.filter(
              (entry) => !entry.read && !(entry.mapId === item.mapId && entry.kind !== "invite"),
            ).length,
          }
        : current,
    );
    dialogRef.current?.close();
    onAfterNavigate?.();
    navigate(targetUrl);
  }

  const trigger =
    variant === "sidebar" ? (
      <button
        type="button"
        className="lm-nav-item lm-nav-notifications"
        aria-label={
          unreadCount > 0
            ? `${t.workspace.navNotifications} (${t.notifications.unreadCountAria(unreadCount)})`
            : t.workspace.navNotifications
        }
        onClick={openInbox}
      >
        <Bell size={14} aria-hidden="true" />
        <span>{t.workspace.navNotifications}</span>
        {unreadCount > 0 && (
          <span className="lm-invite-badge" data-testid="notifications-unread-badge">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>
    ) : (
      <button
        type="button"
        className="lm-editor-nav-btn lm-review-trigger-btn"
        title={t.notifications.title}
        aria-label={
          unreadCount > 0
            ? `${t.notifications.title} (${t.notifications.unreadCountAria(unreadCount)})`
            : t.notifications.title
        }
        onClick={openInbox}
      >
        <Bell size={13} aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="lm-review-unread-badge" data-testid="notifications-unread-badge" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>
    );

  return (
    <>
      {trigger}
      {open &&
        createPortal(
          <dialog
            ref={dialogRef}
            className="lm-modal lm-inbox-dialog lm-portal-scope"
            aria-labelledby="lm-notifications-title"
            aria-label={t.notifications.ariaLabel}
            onClick={(event) => {
              if (event.target === dialogRef.current) dialogRef.current?.close();
            }}
            onClose={() => setOpen(false)}
          >
            <div className="lm-modal-inner">
              <div className="lm-modal-heading">
                <div>
                  <span className="lm-eyebrow">INBOX</span>
                  <h2 id="lm-notifications-title">{t.notifications.title}</h2>
                </div>
                <div className="lm-inbox-dialog-tools">
                  {items.some((item) => !item.read && item.kind !== "invite") && (
                    <button
                      type="button"
                      className="lm-secondary-button lm-inbox-mark-all"
                      disabled={markingAll}
                      onClick={() => void handleMarkAllRead()}
                    >
                      <CheckCheck size={13} aria-hidden="true" />
                      <span>{markingAll ? t.notifications.markingRead : t.notifications.markAllRead}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="lm-icon-button-sm"
                    aria-label={t.common.close}
                    onClick={() => dialogRef.current?.close()}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              {(error || loadError) && (
                <p className="lm-form-error" role="alert">
                  {error || loadError}
                </p>
              )}

              {loading && !inbox ? (
                <p className="lm-muted" role="status">
                  {t.notifications.loading}
                </p>
              ) : items.length === 0 ? (
                <div className="lm-inbox-empty">
                  <Bell size={22} aria-hidden="true" />
                  <strong>{t.notifications.emptyTitle}</strong>
                  <p>{t.notifications.emptyDesc}</p>
                </div>
              ) : (
                <ul className="lm-notifications-list" role="list">
                  {items.map((item) => {
                    const kindLabel =
                      item.kind === "mention"
                        ? t.notifications.kindMention
                        : item.kind === "invite"
                          ? t.notifications.kindInvite
                          : t.notifications.kindReview;
                    const Icon = item.kind === "mention" ? AtSign : item.kind === "invite" ? Mail : MessageSquare;
                    const inviteId = invitationId(item);
                    const isBusyInvite = busyInviteId === inviteId;
                    return (
                      <li
                        key={item.id}
                        className={`lm-notification-row${item.read ? " is-read" : " is-unread"}`}
                        data-notification-kind={item.kind}
                      >
                        <div className="lm-notification-icon" aria-hidden="true">
                          <Icon size={14} />
                        </div>
                        <div className="lm-notification-body">
                          <div className="lm-notification-meta">
                            <span className={`lm-notification-kind is-${item.kind}`}>{kindLabel}</span>
                            <strong>{item.mapTitle || item.workspaceName || item.excerpt}</strong>
                            <small>{formatRelativeTime(item.createdAt, locale)}</small>
                          </div>
                          {item.kind === "invite" ? (
                            <>
                              <p className="lm-notification-excerpt">
                                {t.notifications.invitedBy(item.author)} ·{" "}
                                {item.inviteRole === "editor" ? t.common.canEdit : t.common.canView}
                              </p>
                              <div className="lm-notification-actions">
                                {onAcceptInvite && (
                                  <button
                                    type="button"
                                    className="lm-primary-button"
                                    disabled={isBusyInvite}
                                    onClick={() => void handleInviteDecision(item, "accept")}
                                  >
                                    <Check size={13} aria-hidden="true" /> {t.mapList.acceptInvite}
                                  </button>
                                )}
                                {onDeclineInvite && (
                                  <button
                                    type="button"
                                    className="lm-secondary-button"
                                    disabled={isBusyInvite}
                                    onClick={() => void handleInviteDecision(item, "decline")}
                                  >
                                    <X size={13} aria-hidden="true" /> {t.mapList.declineInvite}
                                  </button>
                                )}
                              </div>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="lm-notification-link"
                              onClick={() => handleOpenNotification(item)}
                            >
                              <span className="lm-notification-sub">
                                {item.author}
                                {item.topicTitle ? ` · ${item.topicTitle}` : ""}
                              </span>
                              <span className="lm-notification-excerpt">{item.excerpt}</span>
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </dialog>,
          document.body,
        )}
    </>
  );
}
