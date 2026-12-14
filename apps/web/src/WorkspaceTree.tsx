import { useEffect, useRef, useState, type ReactNode } from "react";
import { DndContext, MouseSensor, pointerWithin, TouchSensor, useDndContext, useDndMonitor, useSensor, useSensors, type UniqueIdentifier } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ChevronRight, Eye, GitBranch, Layers, LogOut, Pencil, Share2, Trash2, Users } from "lucide-react";
import type { MindmapSummary } from "./drafts/shared.js";
import { useI18n } from "./i18n.js";
import { AppLink } from "./navigation.js";
import { isSharedWorkspace, PERSONAL, SHARED, spacePath, type WorkspaceGroup, type WorkspaceSummary } from "./workspace-groups.js";

const MAP_LIMIT = 10;

export function WorkspaceTree({ groups, selectedId, mapId, pendingInviteCount = 0, onNavigate, onOpenMap, onRenameSpace, onShare, onDeleteSpace, onLeaveSpace, onDeleteMap, onReorder }: {
  groups: WorkspaceGroup[];
  selectedId: string | undefined;
  mapId: string | null;
  pendingInviteCount?: number;
  onNavigate: () => void;
  onOpenMap?: (mapId: string) => void;
  onRenameSpace?: (space: WorkspaceSummary) => void;
  onShare?: (space: WorkspaceSummary) => void;
  onDeleteSpace?: (space: WorkspaceSummary) => void;
  onLeaveSpace?: (space: WorkspaceSummary) => void;
  onDeleteMap?: (map: MindmapSummary) => void;
  onReorder?: (order: string[]) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [announcement, setAnnouncement] = useState("");
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }));
  const hasSelected = Boolean(selectedId && groups.some((group) => group.id === selectedId));
  useEffect(() => {
    if (selectedId && hasSelected) setExpanded((prev) => ({ ...prev, [selectedId]: true }));
  }, [selectedId, hasSelected, mapId]);

  if (!groups.length) return null;

  async function move(source: UniqueIdentifier, target: UniqueIdentifier) {
    const from = groups.findIndex((group) => group.id === source);
    const to = groups.findIndex((group) => group.id === target);
    if (!onReorder || from < 0 || to < 0 || from === to) return;
    const sorted = arrayMove(groups, from, to);
    setAnnouncement("");
    if (await onReorder(sorted.map((group) => group.id))) {
      setAnnouncement(t.workspace.orderPosition(groups[from].name, to + 1, groups.length));
    }
  }

  return <>
    <DndContext sensors={sensors} collisionDetection={pointerWithin}>
      <WorkspaceDropList groups={groups} onMove={move}>
        {groups.map((group, index) => <WorkspaceBranch key={group.id} group={group} current={group.id === selectedId}
          open={!!expanded[group.id]} mapId={mapId} pendingInviteCount={group.id === SHARED ? pendingInviteCount : 0}
          onNavigate={onNavigate} onOpenMap={onOpenMap} onRenameSpace={onRenameSpace} onShare={onShare}
          onDeleteSpace={onDeleteSpace} onLeaveSpace={onLeaveSpace} onDeleteMap={onDeleteMap}
          onToggle={() => setExpanded((prev) => ({ ...prev, [group.id]: !prev[group.id] }))}
          onStep={onReorder && groups.length > 1 ? (offset) => {
            const target = groups[index + offset];
            if (target) void move(group.id, target.id);
          } : undefined}/>)}
      </WorkspaceDropList>
    </DndContext>
    <span className="lm-sr-only" role="status">{announcement}</span>
  </>;
}

function WorkspaceDropList({ groups, onMove, children }: {
  groups: WorkspaceGroup[]; onMove: (source: UniqueIdentifier, target: UniqueIdentifier) => void; children: ReactNode;
}) {
  const { active, droppableRects } = useDndContext();
  const releasedOver = useRef<UniqueIdentifier | null>(null);
  useDndMonitor({
    onDragStart() { releasedOver.current = null; },
    onDragEnd({ active }) { if (releasedOver.current !== null) onMove(active.id, releasedOver.current); },
  });
  // A fast release can precede the last drag-over render. Use the actual release point and the unshifted sibling slots.
  function captureRelease(point: { clientX: number; clientY: number } | undefined) {
    if (!active || !point) return;
    for (const [id, rect] of droppableRects) {
      if (point.clientX >= rect.left && point.clientX <= rect.right && point.clientY >= rect.top && point.clientY <= rect.bottom) {
        releasedOver.current = id;
        break;
      }
    }
  }
  return <SortableContext items={groups} strategy={verticalListSortingStrategy}>
    <div className="lm-space-list" onMouseUpCapture={captureRelease}
      onTouchEndCapture={(event) => captureRelease(event.changedTouches[0])}>{children}</div>
  </SortableContext>;
}

function WorkspaceBranch({ group, current, open, mapId, pendingInviteCount = 0, onToggle, onNavigate, onOpenMap, onRenameSpace, onShare, onDeleteSpace, onLeaveSpace, onDeleteMap, onStep }: {
  group: WorkspaceGroup; current: boolean; open: boolean; mapId: string | null; pendingInviteCount?: number;
  onToggle: () => void; onNavigate: () => void; onOpenMap?: (mapId: string) => void;
  onRenameSpace?: (space: WorkspaceSummary) => void;
  onShare?: (space: WorkspaceSummary) => void;
  onDeleteSpace?: (space: WorkspaceSummary) => void;
  onLeaveSpace?: (space: WorkspaceSummary) => void;
  onDeleteMap?: (map: MindmapSummary) => void;
  onStep?: (offset: number) => void;
}) {
  const { t } = useI18n();
  const { id, name, maps, workspace } = group;
  const suppressPointerClick = useRef(false);
  useDndMonitor({
    onDragStart({ active }) { if (active.id === id) suppressPointerClick.current = true; },
  });
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging, isOver } = useSortable({ id, disabled: !onStep });
  const count = maps.length;
  const visible = maps.slice(0, MAP_LIMIT);
  if (current && mapId && maps.length > MAP_LIMIT && !visible.some((map) => map.id === mapId)) {
    const active = maps.find((map) => map.id === mapId);
    if (active) visible[MAP_LIMIT - 1] = active;
  }
  const hint = onStep ? t.workspace.orderHint : undefined;
  const shared = workspace ? isSharedWorkspace(workspace) : false;
  const sharedTooltip = !workspace || !shared ? undefined
    : workspace.role === "owner" ? t.workspace.sharedMembersTooltip((workspace.memberCount ?? 0) + 1)
    : workspace.role === "viewer" ? t.workspace.joinedViewerTooltip
    : t.workspace.joinedEditorTooltip;
  return <div ref={setNodeRef} className={`lm-space-group${isDragging ? " is-dragging" : isOver ? " is-drop-target" : ""}`}
    style={{ transform: transform ? `translateY(${transform.y}px)` : undefined, transition }}>
    <div className={`lm-space-row ${current ? "is-selected" : ""}`}>
      <button ref={setActivatorNodeRef} {...listeners} type="button" className="lm-space-item" data-sortable={onStep ? true : undefined}
        aria-expanded={open} aria-label={t.workspace.toggleSpaceMapsAria(name)} aria-description={hint} title={hint}
        aria-keyshortcuts={onStep ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
        onPointerDownCapture={(event) => { if (event.isPrimary) suppressPointerClick.current = false; }}
        onClick={(event) => {
          // Escape can end a drag long before pointer release. Suppress that gesture's
          // click even after dnd-kit's short guard expires; new presses and keyboard activation still work.
          if (suppressPointerClick.current && event.detail > 0) {
            suppressPointerClick.current = false;
            event.preventDefault();
            return;
          }
          onToggle();
        }} onKeyDown={(event) => {
          if (!onStep || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
          event.preventDefault();
          event.stopPropagation();
          const button = event.currentTarget;
          onStep(event.key === "ArrowUp" ? -1 : 1);
          requestAnimationFrame(() => button.focus());
        }}>
        <ChevronRight size={12} className="lm-space-chevron" aria-hidden="true"/>
        {id === PERSONAL ? <Layers size={13} className="lm-space-icon"/> : id === SHARED ? <Share2 size={13} className="lm-space-icon"/>
          : <span className={`lm-space-glyph${shared ? " is-shared" : ""}`} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>}
        <span className="lm-space-name">{name}</span>
        {sharedTooltip && <span className="lm-space-meta-icon" title={sharedTooltip} aria-label={sharedTooltip}>
          {workspace?.role === "viewer" ? <Eye size={11} aria-hidden="true"/> : <Users size={11} aria-hidden="true"/>}
        </span>}
        {pendingInviteCount > 0 && <span className="lm-invite-badge" title={t.mapList.inboxBanner(pendingInviteCount)}>{pendingInviteCount}</span>}
        {count > 0 && !group.partial && <span className="lm-space-count">{count}</span>}
        {current && <span className="lm-space-active-dot" aria-hidden="true"/>}
      </button>
      {((workspace?.role === "owner" && (onRenameSpace || onShare || onDeleteSpace)) || (workspace && workspace.role !== "owner" && onLeaveSpace)) && (
        <div className="lm-space-row-actions">
          {workspace.role === "owner" && onRenameSpace && (
            <button type="button" className="lm-space-action-btn" title={t.workspace.renameSpace}
              aria-label={t.workspace.renameSpaceAria(name)} onClick={() => onRenameSpace(workspace)}><Pencil size={12}/></button>
          )}
          {workspace.role === "owner" && onShare && (
            <button type="button" className="lm-space-share-btn lm-space-action-btn" title={t.workspace.shareSpace}
              aria-label={`${t.workspace.shareSpace}: ${name}`} onClick={() => onShare(workspace)}><Share2 size={12}/></button>
          )}
          {workspace.role === "owner" && onDeleteSpace && (
            <button type="button" className="lm-space-action-btn is-danger" title={t.mapList.deleteSpace}
              aria-label={t.workspace.deleteSpaceAria(name)} onClick={() => onDeleteSpace(workspace)}><Trash2 size={12}/></button>
          )}
          {workspace.role !== "owner" && onLeaveSpace && (
            <button type="button" className="lm-space-action-btn is-danger" title={t.mapList.leaveSpace}
              aria-label={t.workspace.leaveSpaceAria(name)} onClick={() => onLeaveSpace(workspace)}><LogOut size={12}/></button>
          )}
        </div>
      )}
    </div>
    {open && <div className="lm-space-maps">
      {visible.map((map) => <div key={map.id} className={`lm-space-map-row${map.id === mapId ? " is-active" : ""}`}>
        <AppLink href={`/app/mindmaps/${map.id}`} title={map.title} onClick={(event) => {
          onNavigate();
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          onOpenMap?.(map.id);
        }}
          className={`lm-space-map-item ${map.id === mapId ? "is-active" : ""}`} aria-current={map.id === mapId ? "page" : undefined}>
          <GitBranch size={12} className="lm-space-map-icon" aria-hidden="true"/><span>{map.title}</span>
        </AppLink>
        {map.access === "owner" && onDeleteMap && (
          <button type="button" className="lm-space-map-delete-btn" title={t.mapList.deleteTitle}
            aria-label={t.mapList.deleteAria(map.title)} onClick={() => onDeleteMap(map)}><Trash2 size={12}/></button>
        )}
      </div>)}
      {!count && !group.partial && <div className="lm-space-maps-empty">{t.workspace.emptySpaceMaps}</div>}
      <AppLink className="lm-space-map-more" href={spacePath(id)} onClick={onNavigate}>
        {!group.partial && maps.length > MAP_LIMIT ? t.workspace.viewAllInSpace(maps.length) : t.workspace.openSpaceList}
      </AppLink>
    </div>}
  </div>;
}
