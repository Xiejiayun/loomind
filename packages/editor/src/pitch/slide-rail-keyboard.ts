import { useEffect, useRef, type RefObject } from "react";
import {
  defaultAnnouncements, defaultCoordinates, KeyboardSensor, useSensor,
  type Announcements, type KeyboardSensorOptions, type Over, type SensorProps,
} from "@dnd-kit/core";
import { hasSortableData } from "@dnd-kit/sortable";
import { isImeComposingEvent } from "../chrome/input-guards.js";

interface KeyboardDrag {
  cancel: () => void;
  target: Over | null;
  targetHandle?: HTMLElement | null;
}

type SlideRailOptions = KeyboardSensorOptions & { drag: RefObject<KeyboardDrag | null> };

class SlideRailKeyboardSensor {
  static activators = KeyboardSensor.activators;
  readonly autoScrollEnabled = false;

  constructor({ activeNode, context, options, onStart, onMove, onEnd, onCancel }: SensorProps<SlideRailOptions>) {
    const handle = activeNode.activatorNode.current;
    if (!handle || !hasSortableData(activeNode)) {
      onCancel();
      return;
    }

    const { items, index } = activeNode.data.current.sortable;
    let targetIndex = index;
    let originTop: number | undefined;
    let initialScrollTop: number | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (commit: boolean) => {
      controller.abort();
      if (commit) onEnd();
      else onCancel();
      options.drag.current = null;
    };
    const cancel = () => finish(false);
    const drag: KeyboardDrag = { cancel, target: null };
    options.drag.current = drag;
    handle.addEventListener("blur", cancel, { signal });
    handle.ownerDocument.addEventListener("visibilitychange", cancel, { signal });
    handle.ownerDocument.defaultView?.addEventListener("resize", cancel, { signal });
    handle.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) return;
      const { code } = event;
      if (code === "Space" || code === "Enter" || code === "Tab" || code === "Escape") {
        event.preventDefault();
        const rail = context.current.scrollableAncestors[0];
        if (code === "Escape" && rail && initialScrollTop !== undefined) rail.scrollTop = initialScrollTop;
        finish(code !== "Escape");
        return;
      }
      if (code !== "ArrowUp" && code !== "ArrowDown") return;
      event.preventDefault();
      const nextIndex = targetIndex + (code === "ArrowUp" ? -1 : 1);
      const { droppableContainers, draggingNodeRect, scrollableAncestors } = context.current;
      const slot = droppableContainers.get(items[nextIndex]);
      const target = slot?.rect.current;
      if (!slot || slot.disabled || !target || !draggingNodeRect) return;

      originTop ??= draggingNodeRect.top;
      targetIndex = nextIndex;
      drag.target = { id: slot.id, data: slot.data, rect: target, disabled: slot.disabled };
      drag.targetHandle = context.current.draggableNodes.get(slot.id)?.activatorNode.current;
      const rail = scrollableAncestors[0];
      if (rail) {
        initialScrollTop ??= rail.scrollTop;
        const bounds = rail.getBoundingClientRect();
        if (target.top < bounds.top) rail.scrollTop += target.top - bounds.top;
        else if (target.bottom > bounds.bottom) rail.scrollTop += target.bottom - bounds.bottom;
      }
      onMove({ x: 0, y: target.top - originTop + (target.height - draggingNodeRect.height) / 2 });
    }, { signal });
    onStart(defaultCoordinates);
  }
}

export function useSlideRailKeyboardSensor(enabled: boolean) {
  const drag = useRef<KeyboardDrag | null>(null);
  useEffect(() => () => drag.current?.cancel(), [enabled]);
  const sensor = useSensor<SlideRailOptions>(SlideRailKeyboardSensor, { drag });
  const dropTarget = (over: Over | null) => drag.current ? drag.current.target : over;
  const focusDropTarget = () => drag.current?.targetHandle?.focus({ preventScroll: true });
  const announcements: Announcements = {
    ...defaultAnnouncements,
    onDragEnd: ({ active, over }) => defaultAnnouncements.onDragEnd({ active, over: dropTarget(over) }),
  };
  return { sensor, dropTarget, focusDropTarget, announcements };
}
