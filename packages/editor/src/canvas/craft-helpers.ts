import {
  findTopicLocation,
  type LayoutBox,
  type MindmapLayoutResult,
  type MindmapSheet,
} from "@loomind/core";
import type { AiProposalItem } from "@loomind/ai";

/**
 * Picks the best topic ID to focus after deleting `deletingIds` from `sheet`:
 * prefers the next remaining sibling, then previous sibling, then direct parent,
 * falling back to `sheet.rootTopic.id` only when no closer surviving topic exists.
 */
export function pickFocusTopicAfterDelete(
  sheet: MindmapSheet,
  deletingIds: readonly string[],
): string {
  const deleted = new Set(deletingIds);
  const primaryId = deletingIds[0];
  if (!primaryId) return sheet.rootTopic.id;

  const loc = findTopicLocation(sheet, primaryId);
  if (!loc) return sheet.rootTopic.id;

  if (loc.parent) {
    const siblings = loc.parent.children;
    for (let i = loc.index + 1; i < siblings.length; i++) {
      if (!deleted.has(siblings[i].id)) return siblings[i].id;
    }
    for (let i = loc.index - 1; i >= 0; i--) {
      if (!deleted.has(siblings[i].id)) return siblings[i].id;
    }
    // Walk up until we find a surviving ancestor
    let ancestorId: string | undefined = loc.parent.id;
    while (ancestorId) {
      if (!deleted.has(ancestorId)) return ancestorId;
      ancestorId = findTopicLocation(sheet, ancestorId)?.parent?.id;
    }
  } else if (loc.isFloatingRoot) {
    const remainingFloating = sheet.floatingTopics.find((t) => !deleted.has(t.id));
    if (remainingFloating) return remainingFloating.id;
  }

  return sheet.rootTopic.id;
}

export interface SpatialDiffPlacement {
  direction: "right" | "left" | "bottom" | "top";
  anchorX: number;
  anchorY: number;
  cardX: number;
  cardY: number;
  cardWidth: number;
  cardHeight: number;
  gapY: number;
  totalHeight: number;
}

function boxesOverlap(a: LayoutBox, b: LayoutBox, pad = 6): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

/**
 * Computes a collision-avoiding world-space placement for an `add` or `modify`
 * Spatial Diff preview card, supporting left/right/top/bottom layouts and nudging
 * away from existing sibling nodes and previously placed proposal cards.
 */
export function computeSpatialDiffPlacement(
  layout: MindmapLayoutResult,
  proposal: AiProposalItem,
  occupiedRects: readonly LayoutBox[],
): SpatialDiffPlacement | null {
  const anchor = layout.nodes.get(proposal.targetTopicId);
  if (!anchor) return null;

  const box = anchor.contentBox;
  const itemCount =
    proposal.kind === "add" && proposal.previewItems?.length ? proposal.previewItems.length : 1;
  const cardWidth = proposal.kind === "add" ? 236 : 264;
  const cardHeight = proposal.kind === "add" ? 44 : 108;
  const gapY = 10;
  const totalHeight = itemCount * cardHeight + Math.max(0, itemCount - 1) * gapY;
  const offset = 52;

  const existingBoxes: LayoutBox[] = [...occupiedRects];
  for (const [id, node] of layout.nodes) {
    if (id !== proposal.targetTopicId) {
      existingBoxes.push(node.contentBox);
    }
  }

  // Preferred direction based on anchor's layout side (supports org/timeline top-bottom too)
  const preferredOrder: Array<"right" | "left" | "bottom" | "top"> =
    proposal.kind !== "add"
      ? ["top", "bottom", "right", "left"]
      : anchor.side === "left"
        ? ["left", "bottom", "top", "right"]
        : anchor.side === "bottom"
          ? ["bottom", "right", "left", "top"]
          : anchor.side === "top"
            ? ["top", "right", "left", "bottom"]
            : ["right", "bottom", "top", "left"];

  const makeCandidate = (
    dir: "right" | "left" | "bottom" | "top",
    nudgeStep: number,
  ): SpatialDiffPlacement => {
    const nudge = nudgeStep * 42;
    if (dir === "left") {
      return {
        direction: "left",
        anchorX: box.x,
        anchorY: box.y + box.height / 2,
        cardX: box.x - offset - cardWidth,
        cardY: box.y + box.height / 2 - totalHeight / 2 + nudge,
        cardWidth,
        cardHeight,
        gapY,
        totalHeight,
      };
    }
    if (dir === "bottom") {
      return {
        direction: "bottom",
        anchorX: box.x + box.width / 2,
        anchorY: box.y + box.height,
        cardX: box.x + box.width / 2 - cardWidth / 2 + nudge,
        cardY: box.y + box.height + offset,
        cardWidth,
        cardHeight,
        gapY,
        totalHeight,
      };
    }
    if (dir === "top") {
      return {
        direction: "top",
        anchorX: box.x + box.width / 2,
        anchorY: box.y,
        cardX: box.x + box.width / 2 - cardWidth / 2 + nudge,
        cardY: box.y - offset - totalHeight,
        cardWidth,
        cardHeight,
        gapY,
        totalHeight,
      };
    }
    return {
      direction: "right",
      anchorX: box.x + box.width,
      anchorY: box.y + box.height / 2,
      cardX: box.x + box.width + offset,
      cardY: box.y + box.height / 2 - totalHeight / 2 + nudge,
      cardWidth,
      cardHeight,
      gapY,
      totalHeight,
    };
  };

  const countCollisions = (cand: SpatialDiffPlacement): number => {
    const rect: LayoutBox = {
      x: cand.cardX,
      y: cand.cardY - 32,
      width: cand.cardWidth,
      height: cand.totalHeight + 36,
    };
    let hits = 0;
    for (const b of existingBoxes) {
      if (boxesOverlap(rect, b, 6)) hits += 1;
    }
    return hits;
  };

  const nudgeSteps = [0, 1, -1, 2, -2, 3, -3];
  let best = makeCandidate(preferredOrder[0], 0);
  let bestScore = Infinity;

  for (let dirIdx = 0; dirIdx < preferredOrder.length; dirIdx++) {
    const dir = preferredOrder[dirIdx];
    for (const step of nudgeSteps) {
      const cand = makeCandidate(dir, step);
      const hits = countCollisions(cand);
      const score = hits * 100 + dirIdx * 12 + Math.abs(step) * 3;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
        if (hits === 0 && dirIdx === 0 && step === 0) return best;
      }
    }
  }

  return best;
}

/**
 * Decides whether streaming Auto-Fit should re-fit the growing mindmap bounds into the viewport.
 */
export function shouldAutoFitStreamingBounds(opts: {
  isStreaming: boolean;
  userMovedCamera: boolean;
  prevBounds: LayoutBox | null;
  nextBounds: LayoutBox;
  viewport: { width: number; height: number };
}): boolean {
  if (!opts.isStreaming || opts.userMovedCamera) return false;
  if (opts.viewport.width <= 0 || opts.viewport.height <= 0) return false;
  if (!opts.prevBounds) return true;
  const dw = Math.abs(opts.nextBounds.width - opts.prevBounds.width);
  const dh = Math.abs(opts.nextBounds.height - opts.prevBounds.height);
  const dx = Math.abs(opts.nextBounds.x - opts.prevBounds.x);
  const dy = Math.abs(opts.nextBounds.y - opts.prevBounds.y);
  return dw >= 16 || dh >= 16 || dx >= 16 || dy >= 16;
}
