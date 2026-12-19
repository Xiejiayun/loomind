import React, { useMemo, useRef } from "react";
import {
  hex8ToCss,
  richTextToPlainText,
  type CameraState,
  type InlineAsset,
  type MindmapLayoutResult,
  type MindmapTopic,
  type PeerPresence,
  type RichTextDoc,
} from "@loomind/core";
import { TopicCard } from "./TopicCard.js";

interface NodeLayerProps {
  sheetTitle: string;
  readOnly: boolean;
  isDarkCanvas: boolean;
  layout: MindmapLayoutResult;
  topicMap: Map<string, MindmapTopic>;
  assets: Record<string, InlineAsset>;
  camera: CameraState;
  viewportSize: { width: number; height: number };
  selectedIds: Set<string>;
  remotePeers?: PeerPresence[];
  searchMatchedIds?: ReadonlySet<string>;
  activeSearchMatchId?: string | null;
  draggedTopicId?: string;
  draggedSubtreeIds?: ReadonlySet<string>;
  dragGhostOffset?: { dx: number; dy: number } | null;
  widthPreview?: { topicId: string; width: number } | null;
  editingTopicId: string | null;
  initialEditChar?: string;
  onSelectTopic: (topicId: string, e: React.MouseEvent) => void;
  onStartEdit: (topicId: string) => void;
  onCommitEdit: (topicId: string, doc: RichTextDoc) => void;
  onCancelEdit: () => void;
  onToggleCollapse: (topicId: string) => void;
  onToggleTask: (topicId: string) => void;
  onNavigateHref?: (href: NonNullable<MindmapTopic["href"]>) => void;
  onPlayVideo?: (video: { videoId: string; startSeconds: number; title?: string; topicId?: string }, opener?: HTMLElement | null) => void;
  onOpenEvidence?: (topicId: string) => void;
  onOpenNote?: (topicId: string) => void;
  onOpenArtwork?: (topicId: string) => void;
  onUpdateCallout: (topicId: string, text: string | null) => void;
  onStartDrag: (topicId: string, e: React.PointerEvent) => void;
  onStartResizeWidth: (topicId: string, e: React.PointerEvent) => void;
  onContextMenu: (topicId: string, e: React.MouseEvent) => void;
}

export const NodeLayer: React.FC<NodeLayerProps> = React.memo(
  ({
    sheetTitle,
    readOnly,
    isDarkCanvas,
    layout,
    topicMap,
    assets,
    camera,
    viewportSize,
    selectedIds,
    remotePeers,
    searchMatchedIds,
    activeSearchMatchId,
    draggedTopicId,
    draggedSubtreeIds,
    dragGhostOffset,
    widthPreview,
    editingTopicId,
    initialEditChar,
    onSelectTopic,
    onStartEdit,
    onCommitEdit,
    onCancelEdit,
    onToggleCollapse,
    onToggleTask,
    onNavigateHref,
    onPlayVideo,
    onOpenEvidence,
    onOpenNote,
    onOpenArtwork,
    onUpdateCallout,
    onStartDrag,
    onStartResizeWidth,
    onContextMenu,
  }) => {
    // RBush viewport culling with hysteresis (+600px world buffer; skips re-query while viewport stays inside safe margin)
    const cullCacheRef = useRef<{
      layout: MindmapLayoutResult;
      editingTopicId: string | null;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      ids: string[];
    } | null>(null);

    const visibleTopicIds = useMemo(() => {
      if (
        !Number.isFinite(camera.x) ||
        !Number.isFinite(camera.y) ||
        !Number.isFinite(camera.scale) ||
        camera.scale <= 0 ||
        viewportSize.width <= 0 ||
        viewportSize.height <= 0
      ) {
        cullCacheRef.current = null;
        return Array.from(layout.nodes.keys());
      }
      const safeScale = Math.max(0.15, camera.scale);
      const vMinX = -camera.x / safeScale;
      const vMinY = -camera.y / safeScale;
      const vMaxX = (viewportSize.width - camera.x) / safeScale;
      const vMaxY = (viewportSize.height - camera.y) / safeScale;
      const margin = 180 / safeScale;

      const prev = cullCacheRef.current;
      if (
        prev &&
        prev.layout === layout &&
        prev.editingTopicId === editingTopicId &&
        vMinX - margin >= prev.minX &&
        vMinY - margin >= prev.minY &&
        vMaxX + margin <= prev.maxX &&
        vMaxY + margin <= prev.maxY
      ) {
        return prev.ids;
      }

      const buffer = Math.min(2400, 600 / safeScale);
      const minX = vMinX - buffer;
      const minY = vMinY - buffer;
      const maxX = vMaxX + buffer;
      const maxY = vMaxY + buffer;

      const hits = layout.spatialIndex.search({ minX, minY, maxX, maxY });
      const ids = hits.map((h) => h.topicId);
      if (editingTopicId && layout.nodes.has(editingTopicId) && !ids.includes(editingTopicId)) {
        ids.push(editingTopicId);
      }
      cullCacheRef.current = { layout, editingTopicId, minX, minY, maxX, maxY, ids };
      return ids;
    }, [layout, camera, viewportSize, editingTopicId]);

    const lodLow =
      Number.isFinite(camera.scale) &&
      (camera.scale < 0.28 || (camera.scale <= 0.4 && (visibleTopicIds.length > 180 || layout.nodes.size > 500)));
    const ultraZoomedOut =
      Number.isFinite(camera.scale) &&
      ((camera.scale < 0.18 && visibleTopicIds.length > 300) ||
        (camera.scale <= 0.36 &&
          (visibleTopicIds.length > 500 || (layout.nodes.size >= 800 && visibleTopicIds.length > 120)) &&
          !editingTopicId));

    const peerByTopicId = useMemo(() => {
      if (!remotePeers || remotePeers.length === 0) return null;
      const map = new Map<string, PeerPresence>();
      for (const peer of remotePeers) {
        for (const tid of peer.selectedTopicIds) {
          if (!map.has(tid)) map.set(tid, peer);
        }
      }
      return map;
    }, [remotePeers]);

    return (
      <div
        role="tree"
        aria-label={sheetTitle}
        aria-multiselectable="true"
        className="pointer-events-none absolute inset-0"
      >
        {visibleTopicIds.map((id) => {
          const layoutNode = layout.nodes.get(id);
          const topic = topicMap.get(id);
          if (!layoutNode || !topic) return null;

          const isEditing = editingTopicId === id;
          const isSelected = selectedIds.has(id);
          const previewW = widthPreview?.topicId === id ? widthPreview.width : undefined;
          const isGhostDragged = Boolean(dragGhostOffset && draggedSubtreeIds?.has(id));
          const tx = isGhostDragged ? layoutNode.box.x + dragGhostOffset!.dx : layoutNode.box.x;
          const ty = isGhostDragged ? layoutNode.box.y + dragGhostOffset!.dy : layoutNode.box.y;

          // Ultra-zoomed-out overview LOD for huge maps (>400 visible topics at <16% zoom):
          // mount a minimal 1-element color chip for unselected, non-root, non-matched nodes to avoid 30k-90k DOM nodes.
          const isSearchHit = activeSearchMatchId === id || Boolean(searchMatchedIds?.has(id));
          if (
            ultraZoomedOut &&
            !isSelected &&
            !isEditing &&
            !isSearchHit &&
            !isGhostDragged &&
            layoutNode.depth > 1 &&
            !peerByTopicId?.has(id)
          ) {
            const chipX = tx + (layoutNode.contentBox.x - layoutNode.box.x);
            const chipY = ty + (layoutNode.contentBox.y - layoutNode.box.y);
            const chipLabel = richTextToPlainText(topic.title) || sheetTitle;
            return (
              <div
                key={id}
                data-topic-id={id}
                data-lod-chip="true"
                role="treeitem"
                tabIndex={-1}
                aria-selected={false}
                aria-level={layoutNode.depth + 1}
                aria-expanded={topic.children.length > 0 ? !topic.collapsed : undefined}
                aria-label={chipLabel}
                className="mindmap-node-motion pointer-events-auto absolute cursor-pointer rounded"
                style={{
                  transform: `translate(${chipX}px, ${chipY}px)`,
                  width: layoutNode.contentBox.width,
                  height: layoutNode.contentBox.height,
                  backgroundColor:
                    layoutNode.underlineMode || layoutNode.fillColor.endsWith("00")
                      ? "transparent"
                      : hex8ToCss(layoutNode.fillColor),
                  borderBottom: layoutNode.underlineMode
                    ? `2px solid ${hex8ToCss(layoutNode.accentColor)}`
                    : undefined,
                  border: !layoutNode.underlineMode
                    ? `1px solid ${hex8ToCss(layoutNode.strokeColor)}`
                    : undefined,
                  borderRadius: layoutNode.underlineMode ? 0 : layoutNode.cornerRadius,
                  zIndex: 10,
                }}
                onClick={(e) => onSelectTopic(id, e)}
                onDoubleClick={readOnly ? undefined : (e) => {
                  e.stopPropagation();
                  onStartEdit(id);
                }}
                onPointerDown={readOnly ? undefined : (e) => {
                  if (e.button === 0) onStartDrag(id, e);
                }}
                onContextMenu={(e) => onContextMenu(id, e)}
              />
            );
          }

          return (
            <div
              key={id}
              className={`mindmap-node-motion pointer-events-auto absolute${isGhostDragged ? " mindmap-drag-ghost" : ""}`}
              style={{
                transform: `translate(${tx}px, ${ty}px)`,
                zIndex: isEditing ? 40 : isGhostDragged || draggedTopicId === id || previewW ? 35 : isSelected ? 20 : 10,
              }}
            >
              <TopicCard
                topic={topic}
                readOnly={readOnly}
                layoutNode={layoutNode}
                isDarkCanvas={isDarkCanvas}
                previewWidth={previewW}
                selected={isSelected}
                remotePeer={peerByTopicId?.get(id)}
                searchHighlight={
                  activeSearchMatchId === id ? "active" : searchMatchedIds?.has(id) ? "match" : undefined
                }
                editing={isEditing}
                initialEditChar={isEditing ? initialEditChar : undefined}
                lodLow={lodLow}
                asset={topic.image ? assets[topic.image.resourceId] : undefined}
                onSelect={onSelectTopic}
                onStartEdit={onStartEdit}
                onCommitEdit={onCommitEdit}
                onCancelEdit={onCancelEdit}
                onToggleCollapse={onToggleCollapse}
                onToggleTask={onToggleTask}
                onNavigateHref={onNavigateHref}
                onPlayVideo={onPlayVideo}
                onOpenEvidence={onOpenEvidence}
                onOpenNote={onOpenNote}
                onOpenArtwork={onOpenArtwork}
                onUpdateCallout={onUpdateCallout}
                onStartDrag={onStartDrag}
                onStartResizeWidth={onStartResizeWidth}
                onContextMenu={onContextMenu}
              />
            </div>
          );
        })}
      </div>
    );
  },
);
NodeLayer.displayName = "NodeLayer";
