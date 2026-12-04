import React, { useMemo } from "react";
import type {
  CameraState,
  InlineAsset,
  MindmapLayoutResult,
  MindmapTopic,
  PeerPresence,
  RichTextDoc,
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
  onOpenEvidence?: (topicId: string) => void;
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
    onOpenEvidence,
    onUpdateCallout,
    onStartDrag,
    onStartResizeWidth,
    onContextMenu,
  }) => {
    // RBush viewport culling (+600px world buffer so panning stays smooth without frequent re-culling)
    const visibleTopicIds = useMemo(() => {
      if (
        !Number.isFinite(camera.x) ||
        !Number.isFinite(camera.y) ||
        !Number.isFinite(camera.scale) ||
        camera.scale <= 0 ||
        viewportSize.width <= 0 ||
        viewportSize.height <= 0
      ) {
        return Array.from(layout.nodes.keys());
      }
      const safeScale = Math.max(0.15, camera.scale);
      const buffer = 600 / safeScale;
      const minX = -camera.x / safeScale - buffer;
      const minY = -camera.y / safeScale - buffer;
      const maxX = (viewportSize.width - camera.x) / safeScale + buffer;
      const maxY = (viewportSize.height - camera.y) / safeScale + buffer;

      const hits = layout.spatialIndex.search({ minX, minY, maxX, maxY });
      const ids = hits.map((h) => h.topicId);
      if (editingTopicId && layout.nodes.has(editingTopicId) && !ids.includes(editingTopicId)) {
        ids.push(editingTopicId);
      }
      return ids;
    }, [layout, camera, viewportSize, editingTopicId]);

    const lodLow = Number.isFinite(camera.scale) && camera.scale < 0.22;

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

          return (
            <div
              key={id}
              className="mindmap-node-motion pointer-events-auto absolute"
              style={{
                transform: `translate(${layoutNode.box.x}px, ${layoutNode.box.y}px)`,
                zIndex: isEditing ? 40 : draggedTopicId === id || previewW ? 35 : isSelected ? 20 : 10,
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
                onOpenEvidence={onOpenEvidence}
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
