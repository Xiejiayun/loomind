import type {
  LayoutNode,
  MindmapLayoutResult,
  MindmapSheet,
  MindmapStructure,
  MindmapTopic,
} from "@loomind/core";

export type DropMode = "child" | "before" | "after" | "position";
export type DropIndicatorSide = "around" | "top" | "bottom" | "left" | "right";

export interface DropTargetResolution {
  dropTargetId: string | null;
  dropMode: DropMode;
  indicatorSide: DropIndicatorSide;
}

export const positionDrop: DropTargetResolution = { dropTargetId: null, dropMode: "position", indicatorSide: "around" };

interface TopicDropEntry {
  topic: MindmapTopic;
  parent: MindmapTopic | null;
  effectiveStructure: MindmapStructure;
  isFloatingRoot: boolean;
  isSummaryRoot: boolean;
  tin: number;
  tout: number;
}

interface SheetDropIndex {
  rootRef: MindmapTopic;
  floatingRef: readonly MindmapTopic[];
  summariesRef: MindmapSheet["summaries"];
  structure: MindmapStructure;
  entries: Map<string, TopicDropEntry>;
}

const sheetDropIndexCache = new WeakMap<MindmapSheet, SheetDropIndex>();

export function getSheetDropIndex(sheet: MindmapSheet): SheetDropIndex {
  const cached = sheetDropIndexCache.get(sheet);
  if (
    cached &&
    cached.rootRef === sheet.rootTopic &&
    cached.floatingRef === sheet.floatingTopics &&
    cached.summariesRef === sheet.summaries &&
    cached.structure === sheet.structure
  ) {
    return cached;
  }

  const entries = new Map<string, TopicDropEntry>();
  let clock = 0;

  const walk = (
    topic: MindmapTopic,
    parent: MindmapTopic | null,
    inheritedStructure: MindmapStructure,
    isFloatingRoot: boolean,
    isSummaryRoot: boolean,
  ) => {
    const tin = ++clock;
    const effectiveStructure = topic.structure ?? inheritedStructure;
    for (let i = 0; i < topic.children.length; i++) {
      walk(topic.children[i], topic, effectiveStructure, false, false);
    }
    const tout = ++clock;
    entries.set(topic.id, {
      topic,
      parent,
      effectiveStructure,
      isFloatingRoot,
      isSummaryRoot,
      tin,
      tout,
    });
  };

  walk(sheet.rootTopic, null, sheet.structure, false, false);
  for (let i = 0; i < sheet.floatingTopics.length; i++) {
    walk(sheet.floatingTopics[i], null, sheet.structure, true, false);
  }
  for (let i = 0; i < sheet.summaries.length; i++) {
    walk(sheet.summaries[i].topic, null, sheet.structure, false, true);
  }

  const built: SheetDropIndex = {
    rootRef: sheet.rootTopic,
    floatingRef: sheet.floatingTopics,
    summariesRef: sheet.summaries,
    structure: sheet.structure,
    entries,
  };
  sheetDropIndexCache.set(sheet, built);
  return built;
}

export function isTopicSelfOrDescendant(sheet: MindmapSheet, ancestorId: string, candidateId: string): boolean {
  if (ancestorId === candidateId) return true;
  const index = getSheetDropIndex(sheet);
  const anc = index.entries.get(ancestorId);
  const cand = index.entries.get(candidateId);
  if (!anc || !cand) return false;
  return cand.tin >= anc.tin && cand.tout <= anc.tout;
}

/**
 * Determines whether the siblings of `targetId` are ordered horizontally (left/right)
 * or vertically (top/bottom), along with whether horizontal order runs right-to-left (fishbone).
 */
export function resolveSiblingDropOrientation(
  sheet: MindmapSheet,
  layout: MindmapLayoutResult,
  targetId: string,
): { axis: "horizontal" | "vertical"; reverseHorizontal: boolean } {
  const index = getSheetDropIndex(sheet);
  const loc = index.entries.get(targetId);
  const node = layout.nodes.get(targetId);
  if (!loc?.parent || !node) {
    return { axis: "vertical", reverseHorizontal: false };
  }

  const parentEntry = index.entries.get(loc.parent.id);
  const parentStructure = parentEntry?.effectiveStructure ?? sheet.structure;
  const isHorizontalStructure =
    parentStructure === "org" ||
    parentStructure === "timeline" ||
    (parentStructure === "fishbone" && node.depth === 1) ||
    node.side === "top" ||
    node.side === "bottom";

  // Verify order direction against actual sibling layout when >= 2 siblings are visible
  const siblings = loc.parent.children
    .map((c) => layout.nodes.get(c.id))
    .filter((n): n is LayoutNode => n !== undefined);

  if (siblings.length >= 2) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of siblings) {
      const cx = s.contentBox.x + s.contentBox.width / 2;
      const cy = s.contentBox.y + s.contentBox.height / 2;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
    }
    const horizontalByGeometry = maxX - minX > (maxY - minY) * 1.15;
    if (isHorizontalStructure || horizontalByGeometry) {
      const firstX = siblings[0].contentBox.x + siblings[0].contentBox.width / 2;
      const lastX = siblings[siblings.length - 1].contentBox.x + siblings[siblings.length - 1].contentBox.width / 2;
      return { axis: "horizontal", reverseHorizontal: firstX > lastX };
    }
    return { axis: "vertical", reverseHorizontal: false };
  }

  return {
    axis: isHorizontalStructure ? "horizontal" : "vertical",
    reverseHorizontal: parentStructure === "fishbone" && node.depth === 1,
  };
}

/**
 * Resolves the drag-and-drop target, insertion mode (`before`/`after`/`child`/`position`),
 * and indicator placement for a dragged topic across all 9 mindmap structures.
 */
export function resolveDropTarget(
  sheet: MindmapSheet,
  layout: MindmapLayoutResult,
  draggedTopicId: string,
  worldPoint: { x: number; y: number },
): DropTargetResolution {
  const index = getSheetDropIndex(sheet);
  const draggedEntry = index.entries.get(draggedTopicId);

  const hits = layout.spatialIndex.search({
    minX: worldPoint.x,
    minY: worldPoint.y,
    maxX: worldPoint.x,
    maxY: worldPoint.y,
  });

  if (hits.length === 0) {
    return positionDrop;
  }

  // Pick hit whose contentBox center is closest to the pointer (excluding self & descendants in O(1))
  let bestTargetId: string | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < hits.length; i++) {
    const candidateId = hits[i].topicId;
    if (candidateId === draggedTopicId) continue;
    if (draggedEntry) {
      const candEntry = index.entries.get(candidateId);
      if (candEntry && candEntry.tin >= draggedEntry.tin && candEntry.tout <= draggedEntry.tout) {
        continue;
      }
    }
    const n = layout.nodes.get(candidateId);
    if (!n) continue;
    const box = n.contentBox;
    if (worldPoint.x < box.x || worldPoint.x > box.x + box.width || worldPoint.y < box.y || worldPoint.y > box.y + box.height) continue;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const d = Math.hypot(worldPoint.x - cx, worldPoint.y - cy);
    if (d < bestDist) {
      bestDist = d;
      bestTargetId = candidateId;
    }
  }

  if (!bestTargetId) return positionDrop;
  const targetNode = layout.nodes.get(bestTargetId);
  const targetLoc = index.entries.get(bestTargetId);
  if (!targetNode || !targetLoc) {
    return positionDrop;
  }

  // Root, floating roots, and summary roots can only accept children (no sibling insertion)
  if (bestTargetId === sheet.rootTopic.id || !targetLoc.parent || targetLoc.isFloatingRoot || targetLoc.isSummaryRoot) {
    return { dropTargetId: bestTargetId, dropMode: "child", indicatorSide: "around" };
  }

  const { axis, reverseHorizontal } = resolveSiblingDropOrientation(sheet, layout, bestTargetId);
  const box = targetNode.contentBox;

  if (axis === "horizontal") {
    const relX = (worldPoint.x - box.x) / Math.max(1, box.width);
    if (relX < 0.25) {
      return {
        dropTargetId: bestTargetId,
        dropMode: reverseHorizontal ? "after" : "before",
        indicatorSide: "left",
      };
    }
    if (relX > 0.75) {
      return {
        dropTargetId: bestTargetId,
        dropMode: reverseHorizontal ? "before" : "after",
        indicatorSide: "right",
      };
    }
    return { dropTargetId: bestTargetId, dropMode: "child", indicatorSide: "around" };
  }

  const relY = (worldPoint.y - box.y) / Math.max(1, box.height);
  if (relY < 0.25) {
    return { dropTargetId: bestTargetId, dropMode: "before", indicatorSide: "top" };
  }
  if (relY > 0.75) {
    return { dropTargetId: bestTargetId, dropMode: "after", indicatorSide: "bottom" };
  }
  return { dropTargetId: bestTargetId, dropMode: "child", indicatorSide: "around" };
}
