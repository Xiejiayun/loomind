import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, BookCopy, Check, Copy, FilePlus2, GitBranch, LogOut, Mail, MoveRight, Pencil, Search, Share2, Trash2, Users, X } from "lucide-react";
import { getIntlLocale, getLocale, type Locale } from "@mindmap/core";
import { saveTeamTemplate, type InboxInvite, type WorkspaceSummary } from "./api.js";
import type { MindmapSummary } from "./drafts/shared.js";
import { getWebMessages, useI18n } from "./i18n.js";
import { AppLink } from "./navigation.js";
import { RecentMapThumbnail } from "./RecentMapThumbnail.js";
import { TeamTemplates, type OpenTemplateCopy } from "./TeamTemplates.js";
import type { UiTheme } from "./ui.js";
import { isSharedWorkspace, PERSONAL, SHARED, type WorkspaceGroup } from "./workspace-groups.js";

function LazyMapThumbnail({ owner, map, appearance, bootstrapPending }: {
  owner: string; map: MindmapSummary; appearance: UiTheme; bootstrapPending: boolean;
}) {
  const { t } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (visible) return;
    const element = host.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: element.closest(".lm-main-area"), rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  return (
    <div ref={host} className="lm-recent-thumb">
      {visible ? (
        <RecentMapThumbnail owner={owner} map={map} appearance={appearance} bootstrapPending={bootstrapPending} />
      ) : (
        <span className="lm-thumb-status">{t.home.loadingPreview}</span>
      )}
    </div>
  );
}

export function formatRelativeTime(value: string, locale: Locale = getLocale()) {
  const t = getWebMessages(locale).mapList;
  if (!value) return t.localOnly;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t.recent;
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return t.justNow;
  if (diffMin < 60) return t.minutesAgo(diffMin);
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t.hoursAgo(diffHr);
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return t.daysAgo(diffDay);
  return new Intl.DateTimeFormat(getIntlLocale(locale), { month: "short", day: "numeric" }).format(date);
}

export function WorkspaceMapsView({ owner, theme, group, workspaces, bootstrapPending, paging, pendingInvites = [], onAcceptInvite, onDeclineInvite, onShare, onRenameSpace, onShareSpace, onOpenActivity, onDuplicate, onMove, onDelete, onTemplateCopy, onDeleteSpace, onLeaveSpace }: {
  owner: string;
  theme: UiTheme;
  group: WorkspaceGroup;
  bootstrapPending: boolean;
  paging: { busy: boolean; refresh: () => void; more?: () => void };
  workspaces: WorkspaceSummary[];
  pendingInvites?: InboxInvite[];
  onAcceptInvite?: (invite: InboxInvite) => Promise<void>;
  onDeclineInvite?: (invite: InboxInvite) => Promise<void>;
  onShare: (map: MindmapSummary) => void;
  onRenameSpace?: (space: WorkspaceSummary) => void;
  onShareSpace?: (space: WorkspaceSummary) => void;
  onOpenActivity?: (space: WorkspaceSummary) => void;
  onDuplicate?: (map: MindmapSummary, workspaceId: string | null) => Promise<void>;
  onMove: (map: MindmapSummary, workspaceId: string) => Promise<void>;
  onDelete: (map: MindmapSummary) => void;
  onTemplateCopy: OpenTemplateCopy;
  onDeleteSpace?: (space: WorkspaceSummary) => void;
  onLeaveSpace?: (space: WorkspaceSummary) => void;
}) {
  const { locale, t } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"recent" | "title">("recent");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inviteBusyId, setInviteBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [templateVersion, setTemplateVersion] = useState(0);
  const space = group.workspace;
  const visibleInvites = group.id === SHARED ? pendingInvites : [];

  async function runInviteAction(invite: InboxInvite, action: () => Promise<void>) {
    setInviteBusyId(invite.id);
    setNotice("");
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t.mapList.actionFailed); }
    finally { setInviteBusyId(null); }
  }

  const needle = query.trim().toLocaleLowerCase(intlLocale);
  const canCreate = group.id !== SHARED && group.workspace?.role !== "viewer";
  const visible = useMemo(() => {
    const items = group.maps.filter((map) => map.title.toLocaleLowerCase(intlLocale).includes(needle));
    return items.sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title, intlLocale)
        : (b.updatedAt || "").localeCompare(a.updatedAt || ""),
    );
  }, [group.maps, needle, sort, intlLocale]);

  const spaceStatusBadge = space
    ? space.role === "owner"
      ? (isSharedWorkspace(space) ? t.mapList.spaceSharedBadge((space.memberCount ?? 0) + 1) : t.mapList.spacePrivateBadge)
      : t.mapList.spaceJoinedBadge(space.role === "viewer" ? t.common.readOnly : t.common.canEdit)
    : null;
  const spaceShared = space ? isSharedWorkspace(space) : false;

  async function perform(map: MindmapSummary, action: () => Promise<void>) {
    setBusyId(map.id);
    setNotice("");
    setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : t.mapList.actionFailed); }
    finally { setBusyId(null); }
  }

  return <div className="lm-content-wide lm-library-page">
    <div className="lm-library-header">
      <div className="lm-library-heading">
        <h1>{group.name}{!group.partial && <span className="lm-library-count">{visible.length}</span>}</h1>
        {spaceStatusBadge && (
          <span className={`lm-space-status-pill${spaceShared ? " is-shared" : ""}`}>
            {spaceShared && <Users size={12} aria-hidden="true"/>}
            {spaceStatusBadge}
          </span>
        )}
      </div>
      <div className="lm-library-header-actions">
        {space && onOpenActivity && (
          <button
            type="button"
            className="lm-secondary-button"
            onClick={() => onOpenActivity(space)}
          >
            <Activity size={14}/> {t.mapList.activityBtn}
          </button>
        )}
        {space && space.role === "owner" && onRenameSpace && (
          <button
            type="button"
            className="lm-secondary-button"
            aria-label={t.workspace.renameSpaceAria(space.name)}
            onClick={() => onRenameSpace(space)}
          >
            <Pencil size={14}/> {t.mapList.renameSpace}
          </button>
        )}
        {space && space.role === "owner" && onShareSpace && (
          <button
            type="button"
            className="lm-secondary-button"
            onClick={() => onShareSpace(space)}
          >
            <Share2 size={14}/> {t.mapList.shareSpace}
          </button>
        )}
        {space && space.role === "owner" && onDeleteSpace && (
          <button
            type="button"
            className="lm-danger-button"
            onClick={() => onDeleteSpace(space)}
          >
            <Trash2 size={14}/> {t.mapList.deleteSpace}
          </button>
        )}
        {space && space.role !== "owner" && onLeaveSpace && (
          <button
            type="button"
            className="lm-secondary-button"
            onClick={() => onLeaveSpace(space)}
          >
            <LogOut size={14}/> {t.mapList.leaveSpace}
          </button>
        )}
        {canCreate && <AppLink href="/app" className="lm-primary-button"><FilePlus2 size={14}/> {t.mapList.newMap}</AppLink>}
      </div>
    </div>

    <div className="lm-library-toolbar">
      <div className="lm-library-right-controls">
        <label className="lm-library-search">
          <Search size={14}/>
          <input id="lm-library-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.mapList.searchPlaceholder} aria-label={t.mapList.searchAria}/>
        </label>
        <div className="lm-segmented-control" role="group" aria-label={t.mapList.sortTitle}>
          <button
            type="button"
            className={sort === "recent" ? "is-active" : ""}
            aria-pressed={sort === "recent"}
            onClick={() => setSort("recent")}
          >
            {t.mapList.sortRecent}
          </button>
          <button
            type="button"
            className={sort === "title" ? "is-active" : ""}
            aria-pressed={sort === "title"}
            onClick={() => setSort("title")}
          >
            {t.mapList.sortByName}
          </button>
        </div>
      </div>
      <div className="lm-library-pager" aria-busy={paging.busy}>
        <button type="button" className="lm-secondary-button" disabled={paging.busy} onClick={paging.refresh}>{t.workspace.refreshMaps}</button>
        {paging.more && <button type="button" className="lm-secondary-button" disabled={paging.busy} onClick={paging.more}>{t.workspace.loadMoreMaps}</button>}
      </div>
    </div>

    {group.partial && <p className="lm-library-page-note" role="status">{t.workspace.partialList}</p>}
    {error && <p className="lm-form-error" role="alert">{error}</p>}

    {notice && <p role="status">{notice}</p>}
    {visibleInvites.length > 0 && (
      <section className="lm-inbox-section" aria-labelledby="lm-inbox-heading">
        <div className="lm-inbox-heading-row">
          <Mail size={14} aria-hidden="true"/>
          <h2 id="lm-inbox-heading">{t.mapList.pendingInvitesHeading(visibleInvites.length)}</h2>
        </div>
        <div className="lm-inbox-list" role="list">
          {visibleInvites.map((invite) => (
            <div key={invite.id} className="lm-inbox-card" role="listitem">
              <div className="lm-inbox-card-main">
                <div className="lm-inbox-card-title">
                  <span className="lm-access-tag">{invite.type === "workspace" ? t.mapList.inviteKindWorkspace : t.mapList.inviteKindMap}</span>
                  <strong>{invite.name}</strong>
                </div>
                <p className="lm-inbox-card-meta">
                  {t.mapList.invitedBy(invite.inviterEmail)} · {invite.role === "editor" ? t.common.canEdit : t.common.canView} · {t.shareDialog.expiresOn(new Date(invite.expiresAt).toLocaleDateString(intlLocale))}
                </p>
              </div>
              <div className="lm-inbox-card-actions">
                {onAcceptInvite && (
                  <button
                    type="button"
                    className="lm-primary-button"
                    disabled={inviteBusyId === invite.id}
                    onClick={() => void runInviteAction(invite, () => onAcceptInvite(invite))}
                  >
                    <Check size={14}/> {t.mapList.acceptInvite}
                  </button>
                )}
                {onDeclineInvite && (
                  <button
                    type="button"
                    className="lm-secondary-button"
                    disabled={inviteBusyId === invite.id}
                    onClick={() => void runInviteAction(invite, () => onDeclineInvite(invite))}
                  >
                    <X size={14}/> {t.mapList.declineInvite}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>
    )}
    {space && <TeamTemplates key={space.id} space={space} refresh={templateVersion} onCopy={onTemplateCopy}/>}
    {visible.length > 0 && (
      <div className="lm-recent-grid lm-library-grid" role="list" aria-label={t.mapList.listAria}>
        {visible.map((map) => {
          const moveTargets = [
            ...(map.workspaceId ? [{ id: PERSONAL, name: t.common.myMaps }] : []),
            ...workspaces.filter((target) => target.role !== "viewer" && target.id !== map.workspaceId),
          ];
          const copyTargets = [
            { id: PERSONAL, name: t.common.myMaps },
            ...workspaces.filter((target) => target.role !== "viewer"),
          ];
          const canSaveTemplate = Boolean(space && !map.localOnly && space.role !== "viewer" && map.access !== "viewer");
          const canDuplicate = Boolean(onDuplicate && !map.localOnly);
          const hasActions = canSaveTemplate || canDuplicate || map.access === "owner";
          return (
            <div key={map.id} className="lm-recent-card lm-library-card" role="listitem">
              <LazyMapThumbnail owner={owner} map={map} appearance={theme} bootstrapPending={bootstrapPending} />
              {hasActions && (
                <div className="lm-library-actions">
                  {canSaveTemplate && space && (
                    <button
                      type="button"
                      title={t.mapList.teamSave(map.title)}
                      aria-label={t.mapList.teamSave(map.title)}
                      disabled={busyId === map.id}
                      onClick={() => void perform(map, async () => {
                        await saveTeamTemplate(space.id, map.id);
                        setTemplateVersion((value) => value + 1);
                        setNotice(t.mapList.teamSaved(map.title));
                      })}
                    >
                      <BookCopy size={14} />
                    </button>
                  )}
                  {canDuplicate && onDuplicate && (
                    <label className="lm-move-select" title={t.mapList.duplicateTitle}>
                      <Copy size={14} />
                      <select
                        title={t.mapList.duplicateTitle}
                        aria-label={t.mapList.duplicateAria(map.title)}
                        value=""
                        disabled={busyId === map.id}
                        onChange={(event) => {
                          const targetVal = event.target.value;
                          if (!targetVal) return;
                          const targetSpaceId = targetVal === PERSONAL ? null : targetVal;
                          void perform(map, async () => {
                            await onDuplicate(map, targetSpaceId);
                            setNotice(t.mapList.duplicateSuccess(map.title));
                          });
                        }}
                      >
                        <option value="">{t.mapList.duplicatePlaceholder}</option>
                        {copyTargets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
                      </select>
                    </label>
                  )}
                  {map.access === "owner" && (
                    <>
                      <button
                        type="button"
                        title={t.mapList.shareTitle}
                        aria-label={t.mapList.shareAria(map.title)}
                        onClick={() => onShare(map)}
                      >
                        <Share2 size={14} />
                      </button>
                      {!!moveTargets.length && (
                        <label className="lm-move-select" title={t.mapList.moveTitle}>
                          <MoveRight size={14} />
                          <select
                            title={t.mapList.moveTitle}
                            aria-label={t.mapList.moveAria(map.title)}
                            value=""
                            disabled={busyId === map.id}
                            onChange={(event) => {
                              if (event.target.value) void perform(map, () => onMove(map, event.target.value));
                            }}
                          >
                            <option value="">{t.mapList.movePlaceholder}</option>
                            {moveTargets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
                          </select>
                        </label>
                      )}
                      <button
                        type="button"
                        className="is-danger"
                        title={t.mapList.deleteTitle}
                        aria-label={t.mapList.deleteAria(map.title)}
                        disabled={busyId === map.id}
                        onClick={() => onDelete(map)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="lm-recent-card-meta">
                <AppLink href={`/app/mindmaps/${map.id}`} className="lm-library-card-link">
                  <strong>{map.title}</strong>
                </AppLink>
                <div className="lm-library-card-meta-right">
                  {map.access !== "owner" && (
                    <span className="lm-access-tag">{map.access === "viewer" ? t.common.readOnly : t.common.canEdit}</span>
                  )}
                  <span>{formatRelativeTime(map.updatedAt, locale)}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    )}
    {!group.partial && !visible.length && !visibleInvites.length && (
      <div className="lm-library-empty">
        <span className="lm-empty-icon"><GitBranch size={18}/></span>
        <h2>{needle ? t.mapList.emptyFilteredTitle : group.id === SHARED ? t.mapList.emptySharedTitle : t.mapList.emptyTitle}</h2>
        {(needle || group.id === SHARED || canCreate) && <p>{needle ? t.mapList.emptyFilteredDesc : group.id === SHARED ? t.mapList.emptyShared : t.mapList.emptyDesc}</p>}
        {needle ? <button type="button" className="lm-secondary-button" onClick={() => setQuery("")}>{t.mapList.clearSearch}</button>
          : canCreate && <AppLink href="/app" className="lm-primary-button">{t.mapList.startCreating}</AppLink>}
      </div>
    )}
  </div>;
}
