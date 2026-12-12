import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AtSign, Bell, Check, CheckCheck, Mail, MessageSquare, X } from "lucide-react";
import type { InboxInvite } from "./api.js";
import {
  listNotifications,
  markNotificationsRead,
  type NotificationInboxResponse,
  type NotificationItem,
} from "./collab-api.js";
import { notificationTargetPath } from "./collab-ui-helpers.js";
import { useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { formatRelativeTime } from "./WorkspaceMapsView.js";

export function NotificationInbox({
  pendingInvites = [],
  onAcceptInvite,
  onDeclineInvite,
  variant = "sidebar",
  onAfterNavigate,
}: {
  pendingInvites?: InboxInvite[];
  onAcceptInvite?: (invite: InboxInvite) => Promise<void>;
  onDeclineInvite?: (invite: InboxInvite) => Promise<void>;
  variant?: "sidebar" | "editor";
  onAfterNavigate?: () => void;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [inbox, setInbox] = useState<NotificationInboxResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);

  const loadInbox = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const data = await listNotifications({ limit: 40 });
      setInbox(data);
    } catch (reason) {
      if (!silent) {
        setError(reason instanceof Error ? reason.message : t.notifications.loadError);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [t.notifications.loadError]);

  // Initial lightweight fetch + refresh on window focus (throttled)
  useEffect(() => {
    let active = true;
    let lastFetchedAt = Date.now();
    void listNotifications({ limit: 40 })
      .then((data) => {
        if (active) setInbox(data);
      })
      .catch(() => {});
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFetchedAt < 15_000) return;
      lastFetchedAt = now;
      void listNotifications({ limit: 40 })
        .then((data) => {
          if (active) setInbox(data);
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  useEffect(() => {
    const node = dialogRef.current;
    if (!open) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
    void loadInbox(false);
  }, [open, loadInbox]);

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
    const id = item.inviteId ?? item.id.replace(/^invite:/, "");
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
      setInbox((current) => {
        if (!current) return current;
        const nextItems = current.items.filter((entry) => entry.id !== item.id);
        const nextPending = Math.max(0, current.pendingInvites - 1);
        return {
          ...current,
          items: nextItems,
          pendingInvites: nextPending,
          unreadCount: Math.max(0, current.unreadCount - 1),
        };
      });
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
        onClick={() => setOpen(true)}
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
        onClick={() => setOpen(true)}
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

              {error && (
                <p className="lm-form-error" role="alert">
                  {error}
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
                    const inviteId = item.inviteId ?? item.id.replace(/^invite:/, "");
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
