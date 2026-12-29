import React from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  CheckSquare,
  CornerDownRight,
  FileText,
  MoreHorizontal,
  Sparkles,
} from "lucide-react";
import type { CameraState, LayoutNode, MindmapLayoutResult, MindmapTopic } from "@loomind/core";
import type { NodeAiActionKind } from "@loomind/ai";
import { useEditorI18n } from "../i18n.js";

const FLOATING_AI_ACTIONS: NodeAiActionKind[] = [
  "expand",
  "deepDive",
  "diverge",
  "tasks",
  "elaborateNote",
  "critique",
  "summarize",
];

const PILL_HEIGHT = 46;
const PILL_GAP = 6;
const MIN_SHARED_DOCK_WIDTH = 480;
const MIN_FLOATING_HEIGHT = 200;

export interface TopicQuickPillProps {
  topic: MindmapTopic;
  layoutNode: LayoutNode;
  spatialIndex: MindmapLayoutResult["spatialIndex"];
  dockInset: number;
  camera: CameraState;
  viewportSize: { width: number; height: number };
  isDark: boolean;
  onRunAiAction?: (topicId: string, action: NodeAiActionKind) => void;
  onAddChild: (topicId: string) => void;
  onToggleTask: (topicId: string) => void;
  onOpenNote: (topicId: string) => void;
  onOpenMoreMenu: (topicId: string, pos: { x: number; y: number }) => void;
}

/**
 * Low-noise floating action pill anchored neatly above (or below near top edge)
 * the currently selected single topic in screen space so it stays readable at any zoom level
 * and unlocks touch-friendly access to AI actions, notes, tasks, and context menus.
 */
export const TopicQuickPill: React.FC<TopicQuickPillProps> = ({
  topic,
  layoutNode,
  spatialIndex,
  dockInset,
  camera,
  viewportSize,
  isDark,
  onRunAiAction,
  onAddChild,
  onToggleTask,
  onOpenNote,
  onOpenMoreMenu,
}) => {
  const { t } = useEditorI18n();
  const pillRef = React.useRef<HTMLDivElement>(null);
  const [taskAnchor, setTaskAnchor] = React.useState<{ camera: CameraState; centerX: number; halfWidth: number }>();
  if (viewportSize.width <= 0 || viewportSize.height <= 0) return null;

  const box = layoutNode.contentBox;
  const topAnchorWorldY = layoutNode.calloutBox ? Math.min(box.y, layoutNode.calloutBox.y) : box.y;
  const centerX = (box.x + box.width / 2) * camera.scale + camera.x;
  const topY = topAnchorWorldY * camera.scale + camera.y;
  const bottomY = (box.y + box.height) * camera.scale + camera.y;

  // Hide when node is completely scrolled outside the viewport
  if (
    centerX < -80 ||
    centerX > viewportSize.width + 80 ||
    bottomY < -40 ||
    topY > viewportSize.height + 40
  ) {
    return null;
  }

  const halfPillMargin = Math.min(116, Math.max(88, Math.floor((viewportSize.width - 16) / 2)));
  const anchor = topic.task && taskAnchor?.camera === camera && Math.abs(taskAnchor.centerX - centerX) <= halfPillMargin
    ? taskAnchor
    : undefined;
  const clampedX = Math.max(halfPillMargin, Math.min(viewportSize.width - halfPillMargin, anchor?.centerX ?? centerX));
  const halfWidth = anchor?.halfWidth ?? halfPillMargin;
  const minX = (clampedX - halfWidth - camera.x) / camera.scale;
  const maxX = (clampedX + halfWidth - camera.x) / camera.scale;
  const maxTop = viewportSize.height - dockInset - PILL_HEIGHT - PILL_GAP;
  const above = topY - PILL_HEIGHT - PILL_GAP;
  const below = bottomY + PILL_GAP;

  function clearTop(start: number, direction: "above" | "below") {
    let top = start;
    while (top >= PILL_GAP && top <= maxTop && Math.abs(top - start) <= 2 * PILL_HEIGHT) {
      const hits = spatialIndex.search({
        minX, maxX,
        minY: (top - camera.y) / camera.scale,
        maxY: (top + PILL_HEIGHT - camera.y) / camera.scale,
      });
      if (!hits.length) return top;
      for (const hit of hits) {
        top = direction === "above"
          ? Math.min(top, hit.minY * camera.scale + camera.y - PILL_HEIGHT - PILL_GAP)
          : Math.max(top, hit.maxY * camera.scale + camera.y + PILL_GAP);
      }
    }
  }

  const docked = dockInset > 0 && viewportSize.width >= MIN_SHARED_DOCK_WIDTH && viewportSize.height - dockInset < MIN_FLOATING_HEIGHT;
  const fallback = above >= PILL_GAP ? above : Math.min(below, viewportSize.height - PILL_HEIGHT - PILL_GAP);
  const posY = docked ? undefined : clearTop(above, "above") ?? clearTop(below, "below") ?? Math.max(0, fallback);
  const placeBelow = posY !== undefined && posY >= bottomY;

  const btnCls =
    "inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[11.5px] font-medium text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-9 max-md:px-2.5";

  return (
    <div
      ref={pillRef}
      data-topic-quick-pill="true"
      data-docked={docked || undefined}
      role="toolbar"
      aria-label={t.topic.quickMoreTitle}
      className="pointer-events-auto absolute z-30 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-1 rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] px-2 py-1 text-[var(--lm-text-primary)] shadow-[0_10px_28px_rgba(0,0,0,0.22)] backdrop-blur-xl"
      style={docked ? undefined : { left: clampedX, top: posY }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {onRunAiAction && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              title={t.topic.quickAiTitle}
              aria-label={t.topic.quickAiTitle}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--lm-iris-soft)] px-2.5 text-[11.5px] font-semibold text-[var(--lm-text-primary)] transition hover:brightness-110 max-md:h-9 max-md:px-3"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--lm-iris)]" />
              <span className="hidden sm:inline">AI</span>
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              side={placeBelow ? "bottom" : "top"}
              sideOffset={6}
              collisionPadding={8}
              data-editor-theme={isDark ? "dark" : "light"}
              className="lm-editor-theme z-50 grid min-w-36 rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-1 text-xs text-[var(--lm-text-primary)] shadow-2xl backdrop-blur-xl"
            >
              {FLOATING_AI_ACTIONS.map((action) => (
                <Popover.Close asChild key={action}>
                  <button
                    type="button"
                    onClick={() => onRunAiAction(topic.id, action)}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:min-h-10"
                  >
                    <Sparkles className="h-3 w-3 shrink-0 text-[var(--lm-iris)]" />
                    <span>{t.aiChat.quickActions[action].label}</span>
                  </button>
                </Popover.Close>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}

      <button
        type="button"
        onClick={() => onAddChild(topic.id)}
        title={t.dock.addChildTitle}
        aria-label={t.dock.addChildTitle}
        className={btnCls}
      >
        <CornerDownRight className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={() => {
          if (!topic.task && pillRef.current) {
            setTaskAnchor({ camera, centerX, halfWidth: pillRef.current.getBoundingClientRect().width / 2 });
          }
          onToggleTask(topic.id);
        }}
        title={t.topic.toggleTaskTitle}
        aria-label={t.topic.toggleTaskTitle}
        className={`${btnCls} ${topic.task ? "text-emerald-500" : ""}`}
      >
        <CheckSquare className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={() => onOpenNote(topic.id)}
        title={t.topic.editNoteTitle}
        aria-label={t.topic.editNoteTitle}
        className={`${btnCls} ${topic.note?.text ? "text-[var(--lm-iris)]" : ""}`}
      >
        <FileText className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          onOpenMoreMenu(topic.id, { x: rect.left, y: rect.bottom + 6 });
        }}
        title={t.topic.quickMoreTitle}
        aria-label={t.topic.quickMoreTitle}
        className={btnCls}
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
