import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, RefreshCw, X } from "lucide-react";
import { getIntlLocale } from "@mindmap/core";
import { listMindmapActivity, listWorkspaceActivity, type ActivityItem } from "./collab-api.js";
import { useI18n } from "./i18n.js";
import type { WebMessages } from "./locales/types.js";
import { formatRelativeTime } from "./WorkspaceMapsView.js";

export type ActivityFeedTarget =
  | { type: "workspace"; id: string; name: string }
  | { type: "mindmap"; id: string; name: string };

function describeActivityAction(action: string, msg: WebMessages["activity"]): string {
  switch (action) {
    case "map_created":
    case "mindmap_created":
      return msg.actionMapCreated;
    case "map_moved":
    case "mindmap_moved":
      return msg.actionMapMoved;
    case "map_duplicated":
    case "mindmap_duplicated":
    case "map_copied":
      return msg.actionMapDuplicated;
    case "member_invited":
    case "invite_created":
    case "direct_invite_sent":
    case "share_created":
      return msg.actionMemberInvited;
    case "member_joined":
    case "invite_accepted":
      return msg.actionMemberJoined;
    case "member_role_changed":
    case "member_role_updated":
    case "role_changed":
      return msg.actionMemberRoleChanged;
    case "member_removed":
    case "member_left":
      return msg.actionMemberRemoved;
    case "milestone_created":
    case "milestone_updated":
      return msg.actionMilestoneCreated;
    case "revision_restored":
    case "map_restored":
      return msg.actionRevisionRestored;
    case "template_published":
    case "template_created":
      return msg.actionTemplatePublished;
    case "ownership_transferred":
    case "workspace_ownership_transferred":
      return msg.actionOwnershipTransferred;
    case "comment_resolved":
    case "review_resolved":
      return msg.actionCommentResolved;
    default:
      return msg.actionGeneric(action.replace(/_/g, " "));
  }
}

export function ActivityFeedDialog({
  target,
  onClose,
}: {
  target: ActivityFeedTarget | null;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const targetType = target?.type;
  const targetId = target?.id;

  useEffect(() => {
    const node = dialogRef.current;
    if (!targetType || !targetId) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
    let active = true;
    setLoading(true);
    setError("");
    const request =
      targetType === "workspace" ? listWorkspaceActivity(targetId, 50) : listMindmapActivity(targetId, 50);
    void request
      .then((list) => {
        if (active) setItems(list);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : t.activity.loadError);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [targetType, targetId, reloadTick, t.activity.loadError]);

  if (!target) return null;

  return createPortal(
    <dialog
      ref={dialogRef}
      className="lm-modal lm-activity-dialog lm-portal-scope"
      aria-labelledby="lm-activity-title"
      onClick={(event) => {
        if (event.target === dialogRef.current) dialogRef.current?.close();
      }}
      onClose={onClose}
    >
      <div className="lm-modal-inner">
        <div className="lm-modal-heading">
          <div>
            <span className="lm-eyebrow">{t.activity.eyebrow}</span>
            <h2 id="lm-activity-title">{t.activity.title}</h2>
          </div>
          <div className="lm-review-actions">
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={t.common.retry}
              disabled={loading}
              onClick={() => setReloadTick((tick) => tick + 1)}
            >
              <RefreshCw size={14} />
            </button>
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
        <p className="lm-modal-description">
          {target.type === "workspace" ? t.activity.workspaceDesc(target.name) : t.activity.mapDesc(target.name)}
        </p>

        {error && (
          <p className="lm-form-error" role="alert">
            {error}
          </p>
        )}

        {loading && items.length === 0 ? (
          <p className="lm-muted" role="status">
            {t.activity.loading}
          </p>
        ) : items.length === 0 ? (
          <div className="lm-inbox-empty">
            <Activity size={20} aria-hidden="true" />
            <p>{t.activity.empty}</p>
          </div>
        ) : (
          <ol className="lm-activity-list">
            {items.map((item) => {
              const actor = item.actorEmail || t.activity.unknownActor;
              const fullTimestamp = (() => {
                try {
                  return new Date(item.createdAt).toLocaleString(getIntlLocale(locale));
                } catch {
                  return item.createdAt;
                }
              })();
              return (
                <li key={item.id} className="lm-activity-item">
                  <span className="lm-activity-avatar" aria-hidden="true">
                    {actor.slice(0, 1).toUpperCase()}
                  </span>
                  <div className="lm-activity-copy">
                    <p>
                      <strong>{actor}</strong> {describeActivityAction(item.action, t.activity)}
                      {item.targetName ? <span className="lm-activity-target"> · {item.targetName}</span> : null}
                    </p>
                    <time dateTime={item.createdAt} title={fullTimestamp}>
                      {formatRelativeTime(item.createdAt, locale)}
                    </time>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
