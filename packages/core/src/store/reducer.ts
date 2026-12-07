import { enablePatches, isDraft, produceWithPatches, type Patch } from "immer";
import { getLocale } from "../i18n.js";
import {
  createRichText,
  createTopic,
  DEFAULT_FLOATING_POSITION,
  normalizeHexColor,
  quantizeCoord,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapTask,
  type MindmapThemeConfig,
  type MindmapTopic,
  type SheetIntentProfile,
  type TopicProperty,
  type TopicShape,
  type TopicStyleOverride,
} from "../model/document.js";
import { sanitizeSafeHref } from "../model/svg-safety.js";
import { PitchDeckV2Schema } from "../pitch/schema.js";
import type { MindmapCommand } from "./commands.js";

let patchesEnabled = false;
function ensureImmerPatches(): void {
  if (!patchesEnabled) {
    enablePatches();
    patchesEnabled = true;
  }
}

export const ALLOWED_IMAGE_MIME_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

export function isAllowedImageMimeType(
  mime: string,
): mime is "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml" {
  return ALLOWED_IMAGE_MIME_TYPES.has(mime);
}

export interface CommandRejection {
  code:
    | "SUMMARY_RANGE_BROKEN"
    | "SUMMARY_CANNOT_DETACH"
    | "UNSUPPORTED_IMAGE_MIME"
    | "INVALID_HREF"
    | "BRANCH_LAYOUT_UNSUPPORTED"
    | "BRANCH_SET_MISMATCH"
    | "BRANCH_RANGE_BROKEN"
    | "INVALID_PITCH_DECK";
  message: string;
}

export interface ReduceResult {
  nextDoc: MindmapDocument;
  patches: Patch[];
  inversePatches: Patch[];
  dirtyTopicIds: Set<string>;
  rejected?: CommandRejection;
}

interface TopicLocation {
  topic: MindmapTopic;
  parent: MindmapTopic | null;
  container: MindmapTopic[];
  index: number;
  isFloatingRoot: boolean;
  isSummaryRoot: boolean;
}

interface TopicPath {
  rootKind: "root" | "floating" | "summary";
  rootIndex: number;
  indices: readonly number[];
}

const sheetPathIndexCache = new WeakMap<MindmapSheet, Map<string, TopicPath>>();

function buildSheetPathIndex(sheet: MindmapSheet): Map<string, TopicPath> {
  const index = new Map<string, TopicPath>();
  const walk = (
    topic: MindmapTopic,
    rootKind: TopicPath["rootKind"],
    rootIndex: number,
    indices: number[],
  ) => {
    index.set(topic.id, { rootKind, rootIndex, indices });
    const kids = topic.children;
    for (let i = 0; i < kids.length; i++) {
      walk(kids[i], rootKind, rootIndex, indices.length === 0 ? [i] : [...indices, i]);
    }
  };
  walk(sheet.rootTopic, "root", 0, []);
  for (let i = 0; i < sheet.floatingTopics.length; i++) {
    walk(sheet.floatingTopics[i], "floating", i, []);
  }
  for (let i = 0; i < sheet.summaries.length; i++) {
    walk(sheet.summaries[i].topic, "summary", i, []);
  }
  return index;
}

function resolvePathOnSheet(sheet: MindmapSheet, path: TopicPath): TopicLocation | null {
  let root: MindmapTopic | undefined;
  let container: MindmapTopic[];
  let index = 0;
  let isFloatingRoot = false;
  let isSummaryRoot = false;

  if (path.rootKind === "root") {
    root = sheet.rootTopic;
    container = [root];
  } else if (path.rootKind === "floating") {
    root = sheet.floatingTopics[path.rootIndex];
    if (!root) return null;
    container = sheet.floatingTopics;
    index = path.rootIndex;
    isFloatingRoot = true;
  } else {
    const sum = sheet.summaries[path.rootIndex];
    if (!sum) return null;
    root = sum.topic;
    container = [root];
    isSummaryRoot = true;
  }

  let cur = root;
  let parent: MindmapTopic | null = null;
  const indices = path.indices;
  for (let d = 0; d < indices.length; d++) {
    const childIdx = indices[d];
    const next = cur.children[childIdx];
    if (!next) return null;
    parent = cur;
    container = cur.children;
    index = childIdx;
    cur = next;
    isFloatingRoot = false;
    isSummaryRoot = false;
  }
  return { topic: cur, parent, container, index, isFloatingRoot, isSummaryRoot };
}

function findTopicPathFast(
  sheet: MindmapSheet,
  topicId: string,
): { path: TopicPath; loc: TopicLocation; indexMap: Map<string, TopicPath> } | null {
  let indexMap = sheetPathIndexCache.get(sheet);
  let rebuilt = false;
  if (!indexMap) {
    indexMap = buildSheetPathIndex(sheet);
    sheetPathIndexCache.set(sheet, indexMap);
    rebuilt = true;
  }
  let path = indexMap.get(topicId);
  if (path) {
    const loc = resolvePathOnSheet(sheet, path);
    if (loc && loc.topic.id === topicId) {
      return { path, loc, indexMap };
    }
  }
  // If sheet was mutated in place by an external caller, rebuild once to stay 100% accurate.
  if (!rebuilt) {
    indexMap = buildSheetPathIndex(sheet);
    sheetPathIndexCache.set(sheet, indexMap);
    path = indexMap.get(topicId);
    if (path) {
      const loc = resolvePathOnSheet(sheet, path);
      if (loc && loc.topic.id === topicId) {
        return { path, loc, indexMap };
      }
    }
  }
  return null;
}

function findTopicInTree(
  root: MindmapTopic,
  targetId: string,
  parent: MindmapTopic | null,
  container: MindmapTopic[],
  index: number,
  isFloatingRoot = false,
  isSummaryRoot = false,
): TopicLocation | null {
  if (root.id === targetId) {
    return { topic: root, parent, container, index, isFloatingRoot, isSummaryRoot };
  }
  for (let i = 0; i < root.children.length; i++) {
    const found = findTopicInTree(root.children[i], targetId, root, root.children, i);
    if (found) return found;
  }
  return null;
}

export function findTopicLocation(sheet: MindmapSheet, topicId: string): TopicLocation | null {
  if (!isDraft(sheet)) {
    return findTopicPathFast(sheet, topicId)?.loc ?? null;
  }
  const rootRes = findTopicInTree(sheet.rootTopic, topicId, null, [sheet.rootTopic], 0);
  if (rootRes) return rootRes;
  for (let i = 0; i < sheet.floatingTopics.length; i++) {
    const res = findTopicInTree(sheet.floatingTopics[i], topicId, null, sheet.floatingTopics, i, true);
    if (res) return res;
  }
  for (let i = 0; i < sheet.summaries.length; i++) {
    const res = findTopicInTree(sheet.summaries[i].topic, topicId, null, [sheet.summaries[i].topic], 0, false, true);
    if (res) return res;
  }
  return null;
}

function isDescendant(root: MindmapTopic, targetId: string): boolean {
  if (root.id === targetId) return true;
  return root.children.some((c) => isDescendant(c, targetId));
}

function collectSubtreeIds(topic: MindmapTopic, out: Set<string>): void {
  out.add(topic.id);
  if (topic.callout) out.add(topic.callout.id);
  for (const c of topic.children) collectSubtreeIds(c, out);
}

function normalizeStyle(style?: Partial<TopicStyleOverride>): Partial<TopicStyleOverride> | undefined {
  if (!style) return undefined;
  const out: Partial<TopicStyleOverride> = { ...style };
  if (out.fillColor) out.fillColor = normalizeHexColor(out.fillColor);
  if (out.strokeColor) out.strokeColor = normalizeHexColor(out.strokeColor);
  if (out.lineColor) out.lineColor = normalizeHexColor(out.lineColor);
  if (out.textColor) out.textColor = normalizeHexColor(out.textColor);
  return out;
}

const VALID_TASK_STATUSES = new Set<MindmapTask["status"]>(["todo", "in_progress", "done", "blocked"]);
const VALID_PROPERTY_KINDS = new Set<NonNullable<TopicProperty["kind"]>>(["text", "number", "score", "tag", "date"]);
const VALID_INTENT_TONES = new Set<NonNullable<SheetIntentProfile["tone"]>>([
  "analytical",
  "actionable",
  "pedagogical",
  "creative",
]);
const VALID_INTENT_GRANULARITIES = new Set<NonNullable<SheetIntentProfile["granularity"]>>([
  "executive",
  "standard",
  "deep_actionable",
]);

function sanitizeTask(task: MindmapTask | null | undefined): MindmapTask | undefined {
  if (!task || !VALID_TASK_STATUSES.has(task.status)) return undefined;
  const out: MindmapTask = { status: task.status };
  if (task.priority === 1 || task.priority === 2 || task.priority === 3 || task.priority === 4) {
    out.priority = task.priority;
  }
  const owner = typeof task.owner === "string" ? task.owner.trim().slice(0, 80) : "";
  if (owner) out.owner = owner;
  const startDate = typeof task.startDate === "string" ? task.startDate.trim().slice(0, 32) : "";
  if (startDate) out.startDate = startDate;
  const dueDate = typeof task.dueDate === "string" ? task.dueDate.trim().slice(0, 32) : "";
  if (dueDate) out.dueDate = dueDate;
  if (typeof task.progress === "number" && Number.isFinite(task.progress)) {
    out.progress = Math.max(0, Math.min(100, Math.round(task.progress)));
  }
  return out;
}

function sanitizeProperties(properties: TopicProperty[] | null | undefined): TopicProperty[] | undefined {
  if (!properties || properties.length === 0) return undefined;
  const cleaned: TopicProperty[] = [];
  for (const item of properties) {
    if (!item || typeof item.key !== "string") continue;
    const key = item.key.trim().slice(0, 40);
    if (!key) continue;
    const value = typeof item.value === "string" ? item.value.trim().slice(0, 120) : "";
    const prop: TopicProperty = { key, value };
    if (item.kind && VALID_PROPERTY_KINDS.has(item.kind)) {
      prop.kind = item.kind;
    }
    cleaned.push(prop);
    if (cleaned.length >= 8) break;
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeEdgeLabel(label: string | null | undefined): string | undefined {
  if (typeof label !== "string") return undefined;
  const trimmed = label.trim().slice(0, 60);
  return trimmed.length > 0 ? trimmed : undefined;
}

function sanitizeSheetIntent(intent: SheetIntentProfile | null | undefined): SheetIntentProfile | undefined {
  if (!intent || typeof intent.goal !== "string") return undefined;
  const goal = intent.goal.trim().slice(0, 500);
  if (!goal) return undefined;
  const out: SheetIntentProfile = { goal };
  const scenario = typeof intent.scenario === "string" ? intent.scenario.trim().slice(0, 80) : "";
  if (scenario) out.scenario = scenario;
  const audience = typeof intent.audience === "string" ? intent.audience.trim().slice(0, 160) : "";
  if (audience) out.audience = audience;
  if (intent.tone && VALID_INTENT_TONES.has(intent.tone)) out.tone = intent.tone;
  if (intent.granularity && VALID_INTENT_GRANULARITIES.has(intent.granularity)) {
    out.granularity = intent.granularity;
  }
  if (Array.isArray(intent.constraints)) {
    const cleaned = intent.constraints
      .filter((c): c is string => typeof c === "string")
      .map((c) => c.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 24);
    if (cleaned.length > 0) out.constraints = cleaned;
  }
  if (Array.isArray(intent.criteria)) {
    const cleaned = intent.criteria
      .filter((c): c is string => typeof c === "string")
      .map((c) => c.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 24);
    if (cleaned.length > 0) out.criteria = cleaned;
  }
  const sourceSummary = typeof intent.sourceSummary === "string" ? intent.sourceSummary.trim().slice(0, 1000) : "";
  if (sourceSummary) out.sourceSummary = sourceSummary;
  const updatedAt = typeof intent.updatedAt === "string" ? intent.updatedAt.trim().slice(0, 64) : "";
  if (updatedAt) out.updatedAt = updatedAt;
  return out;
}

function updateTheme<T extends Partial<MindmapThemeConfig>>(previous: T, patch: Partial<MindmapThemeConfig>): T {
  const next = { ...previous, ...patch };
  if (patch.paletteId) {
    if (!("canvasColor" in patch)) delete next.canvasColor;
    if (!("branchColors" in patch)) delete next.branchColors;
  }
  if (patch.skeletonId && !("topicStyles" in patch)) delete next.topicStyles;
  return next;
}

interface InheritedTopicVisual {
  shape?: TopicShape;
  style?: TopicStyleOverride;
}

function extractCustomVisual(topic: MindmapTopic): InheritedTopicVisual | null {
  const hasShape = topic.shape !== undefined && topic.shape !== "auto";
  const hasStyle = topic.style !== undefined && Object.keys(topic.style).length > 0;
  if (!hasShape && !hasStyle) return null;
  return {
    ...(hasShape ? { shape: topic.shape } : {}),
    ...(hasStyle ? { style: { ...topic.style } } : {}),
  };
}

function findTopicDepthInTree(root: MindmapTopic, targetId: string, depth = 0): number {
  if (root.id === targetId) return depth;
  for (const child of root.children) {
    const found = findTopicDepthInTree(child, targetId, depth + 1);
    if (found >= 0) return found;
  }
  return -1;
}

function collectTopicsAtDepth(root: MindmapTopic, targetDepth: number, depth = 0, out: MindmapTopic[] = []): MindmapTopic[] {
  if (depth === targetDepth) {
    out.push(root);
    return out;
  }
  for (const child of root.children) {
    collectTopicsAtDepth(child, targetDepth, depth + 1, out);
  }
  return out;
}

function pickMostFrequentVisual(topics: MindmapTopic[]): InheritedTopicVisual | null {
  const counts = new Map<string, { count: number; visual: InheritedTopicVisual }>();
  for (const topic of topics) {
    const visual = extractCustomVisual(topic);
    if (!visual) continue;
    const key = JSON.stringify(visual);
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { count: 1, visual });
  }
  let best: { count: number; visual: InheritedTopicVisual } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  return best ? best.visual : null;
}

/**
 * Infers custom shape/style to inherit for a newly added child so `Tab` matches
 * sibling / same-level styling (e.g. FormatPanel "Same Level" or "All Nodes").
 */
function inferChildVisualStyle(sheet: MindmapSheet, parentLoc: TopicLocation): InheritedTopicVisual | null {
  const siblings = parentLoc.topic.children;
  if (siblings.length > 0) {
    const styled = siblings.filter((c) => extractCustomVisual(c) !== null);
    if (styled.length > 0 && styled.length * 2 >= siblings.length) {
      return extractCustomVisual(styled[styled.length - 1]);
    }
    return null;
  }

  // First child under this parent: check same-depth peers across the sheet
  const parentDepth = findTopicDepthInTree(sheet.rootTopic, parentLoc.topic.id);
  if (parentDepth >= 0) {
    const sameDepth = collectTopicsAtDepth(sheet.rootTopic, parentDepth + 1);
    if (sameDepth.length > 0) {
      const styled = sameDepth.filter((t) => extractCustomVisual(t) !== null);
      if (styled.length > 0 && styled.length * 2 >= sameDepth.length) {
        return pickMostFrequentVisual(styled);
      }
      return null;
    }

    // Brand-new depth level: only inherit from parent when parent & grandparent share identical custom style ("All Nodes")
    if (parentLoc.parent) {
      const parentVis = extractCustomVisual(parentLoc.topic);
      const grandVis = extractCustomVisual(parentLoc.parent);
      if (parentVis && grandVis && JSON.stringify(parentVis) === JSON.stringify(grandVis)) {
        return parentVis;
      }
    }
  }

  return null;
}

function cascadeCleanup(doc: MindmapDocument, sheet: MindmapSheet, initialRemovedIds: Set<string>): void {
  const removed = new Set<string>(initialRemovedIds);
  let changed = true;

  while (changed) {
    changed = false;
    const prevSize = removed.size;

    sheet.summaries = sheet.summaries.filter((s) => {
      const parentLoc = findTopicLocation(sheet, s.parentId);
      const invalidParent = !parentLoc || removed.has(s.parentId) || removed.has(s.topic.id);
      const invalidRange =
        !parentLoc ||
        s.startIndex < 0 ||
        s.endIndex < s.startIndex ||
        s.endIndex >= parentLoc.topic.children.length;
      if (invalidParent || invalidRange) {
        removed.add(s.id);
        collectSubtreeIds(s.topic, removed);
        return false;
      }
      return true;
    });

    sheet.relationships = sheet.relationships.filter((r) => {
      const drop = removed.has(r.fromId) || removed.has(r.toId);
      if (drop) removed.add(r.id);
      return !drop;
    });

    sheet.boundaries = sheet.boundaries.filter((b) => {
      let drop: boolean;
      if (b.target.kind === "subtree") {
        drop = removed.has(b.target.topicId) || !findTopicLocation(sheet, b.target.topicId);
      } else {
        const parentLoc = findTopicLocation(sheet, b.target.parentId);
        drop =
          !parentLoc ||
          removed.has(b.target.parentId) ||
          b.target.startIndex < 0 ||
          b.target.endIndex < b.target.startIndex ||
          b.target.endIndex >= parentLoc.topic.children.length;
      }
      if (drop) removed.add(b.id);
      return !drop;
    });

    if (removed.size > prevSize) {
      changed = true;
    }
  }

  for (const id of removed) {
    if (!doc.deletedIds.includes(id)) doc.deletedIds.push(id);
  }
}

/**
 * Validates and applies a same-parent reorder while preserving summary contiguity.
 * Rejects atomically if any summary on `parent` would become non-contiguous.
 */
function reorderWithinParentWithSummaries(
  sheet: MindmapSheet,
  parent: MindmapTopic,
  fromIdx: number,
  toIdx: number,
): CommandRejection | null {
  if (fromIdx === toIdx) return null;
  const childIds = parent.children.map((c) => c.id);
  const reorderedIds = [...childIds];
  const [movedId] = reorderedIds.splice(fromIdx, 1);
  reorderedIds.splice(toIdx, 0, movedId);

  const summaryUpdates: Array<{ index: number; startIndex: number; endIndex: number }> = [];
  for (let i = 0; i < sheet.summaries.length; i++) {
    const s = sheet.summaries[i];
    if (s.parentId !== parent.id) continue;
    const covered = childIds.slice(s.startIndex, s.endIndex + 1);
    const newPositions = covered.map((id) => reorderedIds.indexOf(id)).sort((a, b) => a - b);
    const minPos = newPositions[0];
    const maxPos = newPositions[newPositions.length - 1];
    if (maxPos - minPos + 1 !== covered.length) {
      return {
        code: "SUMMARY_RANGE_BROKEN",
        message: "无法移动：该操作会打断概要覆盖的连续范围。",
      };
    }
    summaryUpdates.push({ index: i, startIndex: minPos, endIndex: maxPos });
  }

  const boundaryUpdates: Array<{ index: number; startIndex: number; endIndex: number }> = [];
  for (let i = 0; i < sheet.boundaries.length; i++) {
    const b = sheet.boundaries[i];
    if (b.target.kind !== "range" || b.target.parentId !== parent.id) continue;
    const covered = childIds.slice(b.target.startIndex, b.target.endIndex + 1);
    const newPositions = covered.map((id) => reorderedIds.indexOf(id)).sort((a, bPos) => a - bPos);
    const minPos = newPositions[0];
    const maxPos = newPositions[newPositions.length - 1];
    if (maxPos - minPos + 1 !== covered.length) {
      return {
        code: "SUMMARY_RANGE_BROKEN",
        message: "无法移动：该操作会打断概要或外框覆盖的连续范围。",
      };
    }
    boundaryUpdates.push({ index: i, startIndex: minPos, endIndex: maxPos });
  }

  const [item] = parent.children.splice(fromIdx, 1);
  parent.children.splice(toIdx, 0, item);
  for (const u of summaryUpdates) {
    sheet.summaries[u.index].startIndex = u.startIndex;
    sheet.summaries[u.index].endIndex = u.endIndex;
  }
  for (const u of boundaryUpdates) {
    const target = sheet.boundaries[u.index].target;
    if (target.kind === "range") {
      target.startIndex = u.startIndex;
      target.endIndex = u.endIndex;
    }
  }
  return null;
}

/**
 * Validates and applies a cross-parent move (reparent / indent / outdent) while maintaining summaries
 * and range-targeted boundaries:
 * - Rejects atomically if inserting an existing subtree splits a destination summary or range boundary's interior range.
 * - Shrinks multi-member source summaries/range boundaries when one member moves out.
 * - Migrates single-member source summaries/range boundaries to the new regular parent at `dstIdx`.
 */
function moveAcrossParentsWithSummaries(
  sheet: MindmapSheet,
  src: TopicLocation,
  dstParent: MindmapTopic,
  dstIdx: number,
): CommandRejection | null {
  // Check destination summaries & range boundaries: inserting strictly inside (startIndex, endIndex] splits the range
  for (const s of sheet.summaries) {
    if (s.parentId === dstParent.id && dstIdx > s.startIndex && dstIdx <= s.endIndex) {
      return {
        code: "SUMMARY_RANGE_BROKEN",
        message: "无法移入：不能将已有节点插入概要覆盖的连续范围中间。",
      };
    }
  }
  for (const b of sheet.boundaries) {
    if (b.target.kind === "range" && b.target.parentId === dstParent.id && dstIdx > b.target.startIndex && dstIdx <= b.target.endIndex) {
      return {
        code: "SUMMARY_RANGE_BROKEN",
        message: "无法移入：不能将已有节点插入概要或外框覆盖的连续范围中间。",
      };
    }
  }

  // Perform the tree move
  const [moved] = src.container.splice(src.index, 1);
  delete moved.floatingPos;
  delete moved.manualOffset;
  dstParent.collapsed = false;
  dstParent.children.splice(dstIdx, 0, moved);

  // Update destination summaries & range boundaries first (before migrating any source range to dstParent)
  for (const s of sheet.summaries) {
    if (s.parentId === dstParent.id && dstIdx <= s.startIndex) {
      s.startIndex += 1;
      s.endIndex += 1;
    }
  }
  for (const b of sheet.boundaries) {
    if (b.target.kind === "range" && b.target.parentId === dstParent.id && dstIdx <= b.target.startIndex) {
      b.target.startIndex += 1;
      b.target.endIndex += 1;
    }
  }

  // Update source summaries & range boundaries (shrink, shift, or migrate single-member range)
  if (src.parent) {
    const srcParentId = src.parent.id;
    for (const s of sheet.summaries) {
      if (s.parentId !== srcParentId) continue;
      if (src.index < s.startIndex) {
        s.startIndex -= 1;
        s.endIndex -= 1;
      } else if (src.index >= s.startIndex && src.index <= s.endIndex) {
        if (s.startIndex === s.endIndex) {
          // Single-member summary migrates with its sole covered topic to dstParent
          s.parentId = dstParent.id;
          s.startIndex = dstIdx;
          s.endIndex = dstIdx;
        } else {
          // Multi-member summary shrinks to remaining contiguous members
          s.endIndex -= 1;
        }
      }
    }
    for (const b of sheet.boundaries) {
      if (b.target.kind !== "range" || b.target.parentId !== srcParentId) continue;
      if (src.index < b.target.startIndex) {
        b.target.startIndex -= 1;
        b.target.endIndex -= 1;
      } else if (src.index >= b.target.startIndex && src.index <= b.target.endIndex) {
        if (b.target.startIndex === b.target.endIndex) {
          b.target.parentId = dstParent.id;
          b.target.startIndex = dstIdx;
          b.target.endIndex = dstIdx;
        } else {
          b.target.endIndex -= 1;
        }
      }
    }
  }

  return null;
}

function arrangeRootBranches(
  sheet: MindmapSheet, cmd: Extract<MindmapCommand, { type: "sheet/arrangeRootBranches" }>, dirty: Set<string>,
): CommandRejection | undefined {
  const root = sheet.rootTopic;
  if ((root.structure ?? sheet.structure) !== "mindmap" || sheet.direction !== "bilateral") {
    return { code: "BRANCH_LAYOUT_UNSUPPORTED", message: "只有双向思维导图支持按左右两侧排列一级分支。" };
  }
  const byId = new Map(root.children.map(child => [child.id, child]));
  const ids = [...cmd.right, ...cmd.left];
  if (root.id !== cmd.targetTopicId || !ids.length || ids.length !== root.children.length ||
      new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) {
    return { code: "BRANCH_SET_MISMATCH", message: "排序名单与当前一级分支不一致，未调整分支。请根据最新导图重试。" };
  }

  const left = new Set(cmd.left);
  let leftIndex = 0, rightIndex = 0;
  // XMind reads the left side bottom-up; native bilateral sheets keep their interleaved outline slots.
  const ordered = sheet.branchOrder === "clockwise"
    ? [...cmd.right, ...[...cmd.left].reverse()]
    : root.children.map(child => left.has(child.id) ? cmd.left[leftIndex++] : cmd.right[rightIndex++]);
  const positions = new Map(ordered.map((id, index) => [id, index]));
  const ranges = [
    ...sheet.summaries.filter(summary => summary.parentId === root.id),
    ...sheet.boundaries.flatMap(({ target }) => target.kind === "range" && target.parentId === root.id ? [target] : []),
  ];
  const rangeError: CommandRejection = { code: "BRANCH_RANGE_BROKEN", message: "未调整分支：概要或外框覆盖的主题必须保持相邻。" };
  for (const range of ranges) {
    if (!Number.isInteger(range.startIndex) || !Number.isInteger(range.endIndex) || range.startIndex < 0 ||
        range.endIndex >= ordered.length || range.startIndex > range.endIndex) return rangeError;
    let first = ordered.length, last = -1;
    for (let index = range.startIndex; index <= range.endIndex; index++) {
      const position = positions.get(root.children[index].id)!;
      first = Math.min(first, position);
      last = Math.max(last, position);
    }
    if (last - first !== range.endIndex - range.startIndex) return rangeError;
    range.startIndex = first;
    range.endIndex = last;
  }
  ordered.forEach((id, index) => {
    const child = byId.get(id)!;
    const side = left.has(id) ? "left" : "right";
    if (child.direction !== side || root.children[index].id !== id || child.manualOffset) {
      child.direction = side;
      delete child.manualOffset;
      root.children[index] = child;
      dirty.add(id);
    }
  });
  if (dirty.size) dirty.add(root.id);
}

function gcUnreferencedAssets(doc: MindmapDocument): void {
  const assetKeys = Object.keys(doc.assets);
  if (assetKeys.length === 0) return;

  const referenced = new Set<string>();
  const walkTopic = (topic: MindmapTopic) => {
    if (topic.image?.resourceId) referenced.add(topic.image.resourceId);
    for (const c of topic.children) walkTopic(c);
  };

  for (const s of doc.sheets) {
    walkTopic(s.rootTopic);
    for (const f of s.floatingTopics) walkTopic(f);
    for (const sum of s.summaries) walkTopic(sum.topic);
    if (s.pitchDeck) {
      for (const slide of s.pitchDeck.slides) {
        for (const block of slide.blocks) {
          if (block.kind === "visual-media" && block.mediaKind === "image" && block.resourceId) {
            referenced.add(block.resourceId);
          }
        }
      }
    }
  }

  for (const key of assetKeys) {
    if (!referenced.has(key)) {
      delete doc.assets[key];
    }
  }
}

function buildTopicPatchBase(sheetIdx: number, path: TopicPath): (string | number)[] {
  const base: (string | number)[] = ["sheets", sheetIdx];
  if (path.rootKind === "root") {
    base.push("rootTopic");
  } else if (path.rootKind === "floating") {
    base.push("floatingTopics", path.rootIndex);
  } else {
    base.push("summaries", path.rootIndex, "topic");
  }
  for (let i = 0; i < path.indices.length; i++) {
    base.push("children", path.indices[i]);
  }
  return base;
}

function cloneTreeWithUpdatedTopic(
  root: MindmapTopic,
  indices: readonly number[],
  depth: number,
  replacement: MindmapTopic,
): MindmapTopic {
  if (depth === indices.length) return replacement;
  const idx = indices[depth];
  const nextChildren = root.children.slice();
  nextChildren[idx] = cloneTreeWithUpdatedTopic(root.children[idx], indices, depth + 1, replacement);
  return { ...root, children: nextChildren };
}

function replaceTopicAtPath(
  doc: MindmapDocument,
  sheetIdx: number,
  path: TopicPath,
  nextTopic: MindmapTopic,
  preserveIndexMap?: Map<string, TopicPath>,
): MindmapDocument {
  const sheet = doc.sheets[sheetIdx];
  let nextSheet: MindmapSheet;
  if (path.rootKind === "root") {
    nextSheet = {
      ...sheet,
      rootTopic: cloneTreeWithUpdatedTopic(sheet.rootTopic, path.indices, 0, nextTopic),
    };
  } else if (path.rootKind === "floating") {
    const nextFloating = sheet.floatingTopics.slice();
    nextFloating[path.rootIndex] = cloneTreeWithUpdatedTopic(
      sheet.floatingTopics[path.rootIndex],
      path.indices,
      0,
      nextTopic,
    );
    nextSheet = { ...sheet, floatingTopics: nextFloating };
  } else {
    const nextSummaries = sheet.summaries.slice();
    const prevSum = sheet.summaries[path.rootIndex];
    nextSummaries[path.rootIndex] = {
      ...prevSum,
      topic: cloneTreeWithUpdatedTopic(prevSum.topic, path.indices, 0, nextTopic),
    };
    nextSheet = { ...sheet, summaries: nextSummaries };
  }
  if (preserveIndexMap) {
    sheetPathIndexCache.set(nextSheet, preserveIndexMap);
  }
  const nextSheets = doc.sheets.slice();
  nextSheets[sheetIdx] = nextSheet;
  return { ...doc, sheets: nextSheets };
}

function buildFieldPatches(
  basePath: (string | number)[],
  oldTopic: MindmapTopic,
  nextTopic: MindmapTopic,
  fields: readonly (keyof MindmapTopic)[],
): { patches: Patch[]; inversePatches: Patch[] } {
  const patches: Patch[] = [];
  const inversePatches: Patch[] = [];
  const oldRec = oldTopic as unknown as Record<string, unknown>;
  const newRec = nextTopic as unknown as Record<string, unknown>;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i] as string;
    const hadOld = Object.hasOwn(oldRec, field);
    const hasNew = Object.hasOwn(newRec, field);
    const oldVal = oldRec[field];
    const newVal = newRec[field];
    if (hadOld === hasNew && oldVal === newVal) continue;
    const fieldPath = [...basePath, field];
    if (!hadOld && hasNew) {
      patches.push({ op: "add", path: fieldPath, value: newVal });
      inversePatches.push({ op: "remove", path: fieldPath });
    } else if (hadOld && !hasNew) {
      patches.push({ op: "remove", path: fieldPath });
      inversePatches.push({ op: "add", path: fieldPath, value: oldVal });
    } else {
      patches.push({ op: "replace", path: fieldPath, value: newVal });
      inversePatches.push({ op: "replace", path: fieldPath, value: oldVal });
    }
  }
  return { patches, inversePatches };
}

function omitField<T extends object, K extends keyof T>(obj: T, key: K): T {
  if (!Object.hasOwn(obj, key)) return obj;
  const copy = { ...obj };
  delete copy[key];
  return copy;
}

function emptyReduce(doc: MindmapDocument, rejected?: CommandRejection): ReduceResult {
  return {
    nextDoc: doc,
    patches: [],
    inversePatches: [],
    dirtyTopicIds: new Set<string>(),
    ...(rejected ? { rejected } : {}),
  };
}

function tryApplyFastCommand(doc: MindmapDocument, cmd: MindmapCommand): ReduceResult | null {
  if (cmd.type === "sheet/switch") {
    if (doc.activeSheetId === cmd.sheetId || !doc.sheets.some((s) => s.id === cmd.sheetId)) {
      return emptyReduce(doc);
    }
    return {
      nextDoc: { ...doc, activeSheetId: cmd.sheetId },
      patches: [{ op: "replace", path: ["activeSheetId"], value: cmd.sheetId }],
      inversePatches: [{ op: "replace", path: ["activeSheetId"], value: doc.activeSheetId }],
      dirtyTopicIds: new Set<string>(),
    };
  }

  if (cmd.type === "sheet/rename") {
    const sheetIdx = doc.sheets.findIndex((s) => s.id === cmd.sheetId);
    if (sheetIdx === -1) return emptyReduce(doc);
    const sheet = doc.sheets[sheetIdx];
    if (sheet.title === cmd.title) return emptyReduce(doc);
    const nextSheet: MindmapSheet = { ...sheet, title: cmd.title };
    const existingIndex = sheetPathIndexCache.get(sheet);
    if (existingIndex) sheetPathIndexCache.set(nextSheet, existingIndex);
    const nextSheets = doc.sheets.slice();
    nextSheets[sheetIdx] = nextSheet;
    return {
      nextDoc: { ...doc, sheets: nextSheets },
      patches: [{ op: "replace", path: ["sheets", sheetIdx, "title"], value: cmd.title }],
      inversePatches: [{ op: "replace", path: ["sheets", sheetIdx, "title"], value: sheet.title }],
      dirtyTopicIds: new Set<string>(),
    };
  }

  // Only handle single-topic sheet commands on this fast path.
  if (!("sheetId" in cmd) || typeof cmd.sheetId !== "string") return null;
  const sheetIdx = doc.sheets.findIndex((s) => s.id === cmd.sheetId);
  if (sheetIdx === -1) return emptyReduce(doc);
  const sheet = doc.sheets[sheetIdx];

  const finishSingleTopicEdit = (
    found: { path: TopicPath; loc: TopicLocation; indexMap: Map<string, TopicPath> },
    nextTopic: MindmapTopic,
    changedFields: readonly (keyof MindmapTopic)[],
    topicId: string,
    preserveTopology = true,
  ): ReduceResult => {
    const basePath = buildTopicPatchBase(sheetIdx, found.path);
    const { patches, inversePatches } = buildFieldPatches(basePath, found.loc.topic, nextTopic, changedFields);
    if (patches.length === 0) return emptyReduce(doc);
    const nextDoc = replaceTopicAtPath(
      doc,
      sheetIdx,
      found.path,
      nextTopic,
      preserveTopology ? found.indexMap : undefined,
    );
    return {
      nextDoc,
      patches,
      inversePatches,
      dirtyTopicIds: new Set<string>([topicId]),
    };
  };

  switch (cmd.type) {
    case "topic/setTitle": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      if (found.loc.topic.title === cmd.title) return emptyReduce(doc);
      return finishSingleTopicEdit(found, { ...found.loc.topic, title: cmd.title }, ["title"], cmd.topicId);
    }
    case "topic/setSubtitle": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = cmd.subtitle
        ? { ...found.loc.topic, subtitle: cmd.subtitle }
        : omitField(found.loc.topic, "subtitle");
      return finishSingleTopicEdit(found, nextTopic, ["subtitle"], cmd.topicId);
    }
    case "topic/toggleCollapse": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found || found.loc.topic.children.length === 0) return emptyReduce(doc);
      const nextCollapsed = cmd.collapsed ?? !found.loc.topic.collapsed;
      if (found.loc.topic.collapsed === nextCollapsed && Object.hasOwn(found.loc.topic, "collapsed")) {
        return emptyReduce(doc);
      }
      return finishSingleTopicEdit(found, { ...found.loc.topic, collapsed: nextCollapsed }, ["collapsed"], cmd.topicId);
    }
    case "topic/setStructure": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = cmd.structure
        ? { ...found.loc.topic, structure: cmd.structure }
        : omitField(found.loc.topic, "structure");
      return finishSingleTopicEdit(found, nextTopic, ["structure"], cmd.topicId);
    }
    case "topic/setStyle": {
      if (cmd.topicIds.length !== 1) return null;
      const id = cmd.topicIds[0];
      const found = findTopicPathFast(sheet, id);
      if (!found) return emptyReduce(doc);
      const oldTopic = found.loc.topic;
      let nextTopic: MindmapTopic;
      if (cmd.clear) {
        nextTopic = omitField(omitField(oldTopic, "shape"), "style");
      } else {
        nextTopic = { ...oldTopic };
        if (cmd.shape !== undefined) nextTopic.shape = cmd.shape;
        if (cmd.style) nextTopic.style = { ...oldTopic.style, ...normalizeStyle(cmd.style) };
      }
      return finishSingleTopicEdit(found, nextTopic, ["shape", "style"], id);
    }
    case "topic/moveBy": {
      if (
        cmd.topicId === sheet.rootTopic.id ||
        !Number.isFinite(cmd.dx) ||
        !Number.isFinite(cmd.dy) ||
        (!cmd.dx && !cmd.dy)
      ) {
        return emptyReduce(doc);
      }
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const oldTopic = found.loc.topic;
      const dx = (oldTopic.manualOffset?.dx ?? 0) + cmd.dx;
      const dy = (oldTopic.manualOffset?.dy ?? 0) + cmd.dy;
      if (found.loc.isFloatingRoot) {
        const pos = oldTopic.floatingPos ?? DEFAULT_FLOATING_POSITION;
        const nextTopic = omitField(
          { ...oldTopic, floatingPos: { x: quantizeCoord(pos.x + dx), y: quantizeCoord(pos.y + dy) } },
          "manualOffset",
        );
        return finishSingleTopicEdit(found, nextTopic, ["floatingPos", "manualOffset"], cmd.topicId);
      }
      const nextTopic = { ...oldTopic, manualOffset: { dx: quantizeCoord(dx), dy: quantizeCoord(dy) } };
      return finishSingleTopicEdit(found, nextTopic, ["manualOffset"], cmd.topicId);
    }
    case "topic/setManualOffset": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = cmd.offset
        ? {
            ...found.loc.topic,
            manualOffset: { dx: quantizeCoord(cmd.offset.dx), dy: quantizeCoord(cmd.offset.dy) },
          }
        : omitField(found.loc.topic, "manualOffset");
      return finishSingleTopicEdit(found, nextTopic, ["manualOffset"], cmd.topicId);
    }
    case "topic/setCustomWidth": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic =
        cmd.width !== undefined
          ? { ...found.loc.topic, customWidth: Math.max(80, Math.min(640, Math.round(cmd.width))) }
          : omitField(found.loc.topic, "customWidth");
      return finishSingleTopicEdit(found, nextTopic, ["customWidth"], cmd.topicId);
    }
    case "topic/toggleMarker": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const list = found.loc.topic.markers ?? [];
      const [group] = cmd.marker.split(":");
      const exists = list.includes(cmd.marker);
      const filtered = list.filter((m) => !m.startsWith(`${group}:`));
      if (!exists) filtered.push(cmd.marker);
      const nextTopic: MindmapTopic = {
        ...found.loc.topic,
        markers: filtered.length > 0 ? filtered : undefined,
      };
      return finishSingleTopicEdit(found, nextTopic, ["markers"], cmd.topicId);
    }
    case "topic/setSticker": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = cmd.stickerId
        ? { ...found.loc.topic, stickerId: cmd.stickerId }
        : omitField(found.loc.topic, "stickerId");
      return finishSingleTopicEdit(found, nextTopic, ["stickerId"], cmd.topicId);
    }
    case "topic/setLabels": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const cleaned = cmd.labels.map((l) => l.trim().slice(0, 24)).filter(Boolean).slice(0, 6);
      const nextTopic: MindmapTopic = {
        ...found.loc.topic,
        labels: cleaned.length > 0 ? cleaned : undefined,
      };
      return finishSingleTopicEdit(found, nextTopic, ["labels"], cmd.topicId);
    }
    case "topic/toggleTask": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const oldTopic = found.loc.topic;
      let nextTopic: MindmapTopic;
      if (cmd.status === null) {
        nextTopic = omitField(oldTopic, "task");
      } else if (cmd.status) {
        nextTopic = { ...oldTopic, task: { ...oldTopic.task, status: cmd.status } };
      } else {
        const nextStatus: MindmapTask["status"] = !oldTopic.task
          ? "todo"
          : oldTopic.task.status === "done"
            ? "todo"
            : "done";
        nextTopic = {
          ...oldTopic,
          task: oldTopic.task ? { ...oldTopic.task, status: nextStatus } : { status: nextStatus },
        };
      }
      return finishSingleTopicEdit(found, nextTopic, ["task"], cmd.topicId);
    }
    case "topic/setTask": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const cleaned = sanitizeTask(cmd.task);
      const nextTopic = cleaned ? { ...found.loc.topic, task: cleaned } : omitField(found.loc.topic, "task");
      return finishSingleTopicEdit(found, nextTopic, ["task"], cmd.topicId);
    }
    case "topic/setProperties": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const cleaned = sanitizeProperties(cmd.properties);
      const nextTopic = cleaned
        ? { ...found.loc.topic, properties: cleaned }
        : omitField(found.loc.topic, "properties");
      return finishSingleTopicEdit(found, nextTopic, ["properties"], cmd.topicId);
    }
    case "topic/setEdgeLabel": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const cleaned = sanitizeEdgeLabel(cmd.edgeLabel);
      const nextTopic = cleaned
        ? { ...found.loc.topic, edgeLabel: cleaned }
        : omitField(found.loc.topic, "edgeLabel");
      return finishSingleTopicEdit(found, nextTopic, ["edgeLabel"], cmd.topicId);
    }
    case "topic/setCallout": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = !cmd.callout
        ? omitField(found.loc.topic, "callout")
        : { ...found.loc.topic, callout: cmd.callout };
      return finishSingleTopicEdit(found, nextTopic, ["callout"], cmd.topicId);
    }
    case "topic/setNote": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic =
        cmd.text && cmd.text.trim().length > 0
          ? { ...found.loc.topic, note: { format: "markdown" as const, text: cmd.text } }
          : omitField(found.loc.topic, "note");
      return finishSingleTopicEdit(found, nextTopic, ["note"], cmd.topicId);
    }
    case "topic/setHref": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      let nextTopic: MindmapTopic;
      if (!cmd.href) {
        nextTopic = omitField(found.loc.topic, "href");
      } else if (cmd.href.kind === "url") {
        const trimmed = cmd.href.target.trim();
        if (!sanitizeSafeHref(trimmed)) {
          return emptyReduce(doc, {
            code: "INVALID_HREF",
            message: "仅支持 http://、https:// 或 mailto: 链接地址。",
          });
        }
        nextTopic = { ...found.loc.topic, href: { ...cmd.href, target: trimmed } };
      } else {
        nextTopic = { ...found.loc.topic, href: cmd.href };
      }
      return finishSingleTopicEdit(found, nextTopic, ["href"], cmd.topicId);
    }
    case "topic/setEquation": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic =
        cmd.latex && cmd.latex.trim().length > 0
          ? { ...found.loc.topic, equation: { latex: cmd.latex.trim() } }
          : omitField(found.loc.topic, "equation");
      return finishSingleTopicEdit(found, nextTopic, ["equation"], cmd.topicId);
    }
    case "topic/setProvenance": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      let nextTopic: MindmapTopic;
      if (!cmd.provenance) {
        nextTopic = omitField(found.loc.topic, "provenance");
      } else {
        const sanitizedCitations = cmd.provenance.citations
          ?.map((citation) => {
            const safeUrl = citation.url ? sanitizeSafeHref(citation.url) : undefined;
            return {
              ...citation,
              sourceName: citation.sourceName.trim().slice(0, 200),
              ...(citation.locator ? { locator: citation.locator.trim().slice(0, 120) } : {}),
              ...(citation.quote ? { quote: citation.quote.slice(0, 2000) } : {}),
              ...(safeUrl ? { url: safeUrl } : { url: undefined }),
            };
          })
          .filter((citation) => citation.id.trim().length > 0 && citation.sourceName.length > 0)
          .slice(0, 12)
          .map((citation) => {
            if (citation.url === undefined) {
              const { url: _unused, ...rest } = citation;
              return rest;
            }
            return citation;
          });
        nextTopic = {
          ...found.loc.topic,
          provenance: {
            origin: cmd.provenance.origin,
            ...(sanitizedCitations && sanitizedCitations.length > 0 ? { citations: sanitizedCitations } : {}),
          },
        };
      }
      return finishSingleTopicEdit(found, nextTopic, ["provenance"], cmd.topicId);
    }
    case "topic/addChild": {
      const found = findTopicPathFast(sheet, cmd.parentId);
      if (!found) return emptyReduce(doc);
      const inherited = inferChildVisualStyle(sheet, found.loc);
      const defaultTitle = getLocale() === "en" ? "Subtopic" : "子主题";
      const child = createTopic(cmd.newId, cmd.title ?? createRichText(defaultTitle), inherited ?? undefined);
      const oldTopic = found.loc.topic;
      const insertIdx = oldTopic.children.length;
      const nextTopic: MindmapTopic = {
        ...oldTopic,
        collapsed: false,
        children: [...oldTopic.children, child],
      };
      const basePath = buildTopicPatchBase(sheetIdx, found.path);
      const patches: Patch[] = [];
      const inversePatches: Patch[] = [];
      if (!Object.hasOwn(oldTopic, "collapsed")) {
        patches.push({ op: "add", path: [...basePath, "collapsed"], value: false });
        inversePatches.push({ op: "remove", path: [...basePath, "collapsed"] });
      } else if (oldTopic.collapsed !== false) {
        patches.push({ op: "replace", path: [...basePath, "collapsed"], value: false });
        inversePatches.push({ op: "replace", path: [...basePath, "collapsed"], value: oldTopic.collapsed });
      }
      patches.push({ op: "add", path: [...basePath, "children", insertIdx], value: child });
      inversePatches.push({ op: "replace", path: [...basePath, "children", "length"], value: insertIdx });
      const nextDoc = replaceTopicAtPath(doc, sheetIdx, found.path, nextTopic);
      return {
        nextDoc,
        patches,
        inversePatches,
        dirtyTopicIds: new Set<string>([cmd.parentId, cmd.newId]),
      };
    }
    default:
      return null;
  }
}

const MAX_BATCH_DEPTH = 8;

function applyBatchCommand(
  doc: MindmapDocument,
  cmd: Extract<MindmapCommand, { type: "batch" }>,
  depth: number,
): ReduceResult {
  if (cmd.commands.length === 0 || depth > MAX_BATCH_DEPTH) return emptyReduce(doc);
  let curDoc = doc;
  const allPatches: Patch[] = [];
  const allInversePatches: Patch[] = [];
  const allDirty = new Set<string>();

  for (let i = 0; i < cmd.commands.length; i++) {
    const sub = cmd.commands[i];
    const res =
      sub.type === "batch"
        ? applyBatchCommand(curDoc, sub, depth + 1)
        : applyMindmapCommand(curDoc, sub);
    if (res.rejected) {
      return emptyReduce(doc, res.rejected);
    }
    if (res.patches.length > 0) {
      curDoc = res.nextDoc;
      for (let j = 0; j < res.patches.length; j++) allPatches.push(res.patches[j]);
      // Prepend sub-command inverse patches so undo reverses commands in strict LIFO order
      if (allInversePatches.length === 0) {
        for (let j = 0; j < res.inversePatches.length; j++) allInversePatches.push(res.inversePatches[j]);
      } else {
        allInversePatches.unshift(...res.inversePatches);
      }
      for (const id of res.dirtyTopicIds) allDirty.add(id);
    }
  }

  return {
    nextDoc: curDoc,
    patches: allPatches,
    inversePatches: allInversePatches,
    dirtyTopicIds: allDirty,
  };
}

export function applyMindmapCommand(doc: MindmapDocument, cmd: MindmapCommand): ReduceResult {
  ensureImmerPatches();
  if (cmd.type === "batch") {
    return applyBatchCommand(doc, cmd, 0);
  }
  const fast = tryApplyFastCommand(doc, cmd);
  if (fast !== null) return fast;

  const dirtyTopicIds = new Set<string>();
  let rejected: CommandRejection | undefined;

  const [nextDoc, patches, inversePatches] = produceWithPatches(doc, (draft) => {
    if (cmd.type === "sheet/add") {
      draft.sheets.push(cmd.sheet);
      draft.activeSheetId = cmd.sheet.id;
      return;
    }
    if (cmd.type === "sheet/switch") {
      if (draft.sheets.some((s) => s.id === cmd.sheetId)) {
        draft.activeSheetId = cmd.sheetId;
      }
      return;
    }
    if (cmd.type === "sheet/rename") {
      const s = draft.sheets.find((x) => x.id === cmd.sheetId);
      if (s) s.title = cmd.title;
      return;
    }
    if (cmd.type === "sheet/remove") {
      if (draft.sheets.length <= 1) return;
      const idx = draft.sheets.findIndex((x) => x.id === cmd.sheetId);
      if (idx === -1) return;
      const removedSheet = draft.sheets[idx];
      const removedIds = new Set<string>([cmd.sheetId]);
      collectSubtreeIds(removedSheet.rootTopic, removedIds);
      for (const f of removedSheet.floatingTopics) collectSubtreeIds(f, removedIds);
      for (const s of removedSheet.summaries) {
        removedIds.add(s.id);
        collectSubtreeIds(s.topic, removedIds);
      }
      for (const b of removedSheet.boundaries) removedIds.add(b.id);
      for (const r of removedSheet.relationships) removedIds.add(r.id);
      const existingDeleted = new Set(draft.deletedIds);
      for (const id of removedIds) {
        if (!existingDeleted.has(id)) {
          draft.deletedIds.push(id);
          existingDeleted.add(id);
        }
      }
      draft.sheets.splice(idx, 1);
      if (draft.activeSheetId === cmd.sheetId) {
        draft.activeSheetId = draft.sheets[Math.max(0, idx - 1)].id;
      }
      gcUnreferencedAssets(draft);
      return;
    }
    if (cmd.type === "theme/set") {
      if (cmd.sheetId) {
        const s = draft.sheets.find((x) => x.id === cmd.sheetId);
        if (s) s.theme = updateTheme(s.theme ?? {}, cmd.patch);
      } else {
        draft.theme = updateTheme(draft.theme, cmd.patch);
      }
      return;
    }

    const sheet = draft.sheets.find((s) => s.id === cmd.sheetId);
    if (!sheet) return;

    switch (cmd.type) {
      case "sheet/arrangeRootBranches": {
        rejected = arrangeRootBranches(sheet, cmd, dirtyTopicIds);
        break;
      }
      case "sheet/setLayout": {
        if (cmd.structure) sheet.structure = cmd.structure;
        if (cmd.direction) sheet.direction = cmd.direction;
        if (cmd.spacing) sheet.spacing = cmd.spacing;
        dirtyTopicIds.add(sheet.rootTopic.id);
        break;
      }
      case "sheet/setIntent": {
        const cleaned = sanitizeSheetIntent(cmd.intent);
        if (!cleaned) {
          delete sheet.intent;
        } else {
          sheet.intent = cleaned;
        }
        break;
      }
      case "sheet/setPitchPlan": {
        if (!cmd.pitchPlan || cmd.pitchPlan.slides.length === 0) {
          delete sheet.pitchPlan;
        } else {
          sheet.pitchPlan = cmd.pitchPlan;
        }
        break;
      }
      case "sheet/setPitchDeck": {
        if (!cmd.pitchDeck || cmd.pitchDeck.slides.length === 0) {
          delete sheet.pitchDeck;
          gcUnreferencedAssets(draft);
        } else {
          const parsed = PitchDeckV2Schema.safeParse(cmd.pitchDeck);
          if (!parsed.success) {
            rejected = {
              code: "INVALID_PITCH_DECK",
              message: parsed.error.issues[0]?.message ?? "Invalid PitchDeckV2 payload.",
            };
            break;
          }
          sheet.pitchDeck = parsed.data;
          gcUnreferencedAssets(draft);
        }
        break;
      }
      case "sheet/updatePitchSlide": {
        if (!sheet.pitchDeck) {
          rejected = {
            code: "INVALID_PITCH_DECK",
            message: "Cannot update slide: sheet has no PitchDeckV2.",
          };
          break;
        }
        const idx = sheet.pitchDeck.slides.findIndex((s) => s.slideId === cmd.slideId);
        if (idx < 0) {
          rejected = {
            code: "INVALID_PITCH_DECK",
            message: `Cannot update slide: slideId "${cmd.slideId}" not found.`,
          };
          break;
        }
        const current = sheet.pitchDeck.slides[idx];
        const patchKeys = Object.keys(cmd.patch).filter(
          (k) => (cmd.patch as Record<string, unknown>)[k] !== undefined,
        );
        const isVisibilityOnlyPatch =
          patchKeys.length > 0 && patchKeys.every((k) => k === "hidden" || k === "userEdited");
        const nextUserEdited =
          cmd.patch.userEdited !== undefined
            ? cmd.patch.userEdited
            : isVisibilityOnlyPatch
              ? current.userEdited
              : true;
        const merged = {
          ...current,
          ...cmd.patch,
          slideId: current.slideId,
          ...(nextUserEdited !== undefined ? { userEdited: nextUserEdited } : {}),
        };
        const nextMode =
          !isVisibilityOnlyPatch && sheet.pitchDeck.mode === "ai_synthesized"
            ? ("hybrid_edited" as const)
            : sheet.pitchDeck.mode;
        const nextUpdatedAt =
          cmd.updatedAt !== undefined ? cmd.updatedAt : sheet.pitchDeck.updatedAt;
        const candidateDeck = {
          ...sheet.pitchDeck,
          mode: nextMode,
          ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
          slides: sheet.pitchDeck.slides.map((s, i) => (i === idx ? merged : s)),
        };
        const parsed = PitchDeckV2Schema.safeParse(candidateDeck);
        if (!parsed.success) {
          rejected = {
            code: "INVALID_PITCH_DECK",
            message: parsed.error.issues[0]?.message ?? "Invalid PitchSlideV2 patch.",
          };
          break;
        }
        // Preserve untouched slide object references so Immer patches & Loro per-slide sync only touch the edited slide
        sheet.pitchDeck = {
          ...parsed.data,
          slides: sheet.pitchDeck.slides.map((s, i) => (i === idx ? parsed.data.slides[idx] : s)),
        };
        gcUnreferencedAssets(draft);
        break;
      }
      case "doc/replaceSheetRoot": {
        const oldRootIds = new Set<string>();
        collectSubtreeIds(sheet.rootTopic, oldRootIds);
        const newRootIds = new Set<string>();
        collectSubtreeIds(cmd.rootTopic, newRootIds);
        const vanishedIds = new Set<string>();
        for (const id of oldRootIds) {
          if (!newRootIds.has(id)) vanishedIds.add(id);
        }
        sheet.rootTopic = cmd.rootTopic;
        cascadeCleanup(draft, sheet, vanishedIds);
        gcUnreferencedAssets(draft);
        dirtyTopicIds.add(cmd.rootTopic.id);
        break;
      }
      case "topic/addChild": {
        const loc = findTopicLocation(sheet, cmd.parentId);
        if (!loc) break;
        const inherited = inferChildVisualStyle(sheet, loc);
        const defaultTitle = getLocale() === "en" ? "Subtopic" : "子主题";
        loc.topic.collapsed = false;
        loc.topic.children.push(
          createTopic(cmd.newId, cmd.title ?? createRichText(defaultTitle), inherited ?? undefined),
        );
        dirtyTopicIds.add(cmd.parentId);
        dirtyTopicIds.add(cmd.newId);
        break;
      }
      case "topic/addSibling": {
        const loc = findTopicLocation(sheet, cmd.targetId);
        if (!loc || !loc.parent) break;
        const inherited = extractCustomVisual(loc.topic);
        const defaultTitle = getLocale() === "en" ? "Branch Topic" : "分支主题";
        const insertIdx = cmd.position === "before" ? loc.index : loc.index + 1;
        loc.container.splice(
          insertIdx,
          0,
          createTopic(cmd.newId, cmd.title ?? createRichText(defaultTitle), inherited ?? undefined),
        );
        for (const s of sheet.summaries) {
          if (s.parentId === loc.parent.id) {
            if (insertIdx <= s.startIndex) {
              s.startIndex += 1;
              s.endIndex += 1;
            } else if (insertIdx <= s.endIndex) {
              s.endIndex += 1;
            }
          }
        }
        for (const b of sheet.boundaries) {
          if (b.target.kind === "range" && b.target.parentId === loc.parent.id) {
            if (insertIdx <= b.target.startIndex) {
              b.target.startIndex += 1;
              b.target.endIndex += 1;
            } else if (insertIdx <= b.target.endIndex) {
              b.target.endIndex += 1;
            }
          }
        }
        dirtyTopicIds.add(loc.parent.id);
        dirtyTopicIds.add(cmd.newId);
        break;
      }
      case "topic/addParent": {
        const loc = findTopicLocation(sheet, cmd.targetId);
        if (!loc || !loc.parent) break;
        const inherited = extractCustomVisual(loc.topic);
        const defaultTitle = getLocale() === "en" ? "Parent Topic" : "父主题";
        const wrapped = createTopic(cmd.newId, cmd.title ?? createRichText(defaultTitle), {
          ...inherited,
          children: [loc.topic],
        });
        loc.container.splice(loc.index, 1, wrapped);
        dirtyTopicIds.add(loc.parent.id);
        dirtyTopicIds.add(cmd.newId);
        break;
      }
      case "topic/insertSubtrees": {
        if (cmd.topics.length === 0) break;
        const loc = findTopicLocation(sheet, cmd.parentId);
        if (!loc) break;
        if (cmd.assets) {
          for (const asset of Object.values(cmd.assets)) {
            if (!isAllowedImageMimeType(asset.mimeType)) {
              rejected = {
                code: "UNSUPPORTED_IMAGE_MIME",
                message: "仅支持 PNG、JPEG、WebP 或 SVG 图片格式。",
              };
              break;
            }
          }
          if (rejected) break;
        }
        const insertIdx =
          cmd.index !== undefined
            ? Math.max(0, Math.min(cmd.index, loc.topic.children.length))
            : loc.topic.children.length;
        loc.topic.collapsed = false;
        loc.topic.children.splice(insertIdx, 0, ...cmd.topics);
        const count = cmd.topics.length;
        for (const s of sheet.summaries) {
          if (s.parentId === loc.topic.id) {
            if (insertIdx <= s.startIndex) {
              s.startIndex += count;
              s.endIndex += count;
            } else if (insertIdx <= s.endIndex) {
              s.endIndex += count;
            }
          }
        }
        for (const b of sheet.boundaries) {
          if (b.target.kind === "range" && b.target.parentId === loc.topic.id) {
            if (insertIdx <= b.target.startIndex) {
              b.target.startIndex += count;
              b.target.endIndex += count;
            } else if (insertIdx <= b.target.endIndex) {
              b.target.endIndex += count;
            }
          }
        }
        if (cmd.assets) {
          for (const [resId, asset] of Object.entries(cmd.assets)) {
            draft.assets[resId] = asset;
          }
        }
        dirtyTopicIds.add(cmd.parentId);
        for (const inserted of cmd.topics) {
          dirtyTopicIds.add(inserted.id);
        }
        break;
      }
      case "topic/delete": {
        const removed = new Set<string>();
        for (const id of cmd.topicIds) {
          if (id === sheet.rootTopic.id) continue;
          const loc = findTopicLocation(sheet, id);
          if (!loc) continue;
          if (loc.isSummaryRoot) {
            const sumIdx = sheet.summaries.findIndex((s) => s.topic.id === id);
            if (sumIdx !== -1) {
              removed.add(sheet.summaries[sumIdx].id);
              collectSubtreeIds(sheet.summaries[sumIdx].topic, removed);
              sheet.summaries.splice(sumIdx, 1);
            }
            continue;
          }
          collectSubtreeIds(loc.topic, removed);
          loc.container.splice(loc.index, 1);
          if (loc.parent) {
            dirtyTopicIds.add(loc.parent.id);
            for (const s of sheet.summaries) {
              if (s.parentId === loc.parent.id) {
                if (loc.index < s.startIndex) {
                  s.startIndex -= 1;
                  s.endIndex -= 1;
                } else if (loc.index <= s.endIndex) {
                  s.endIndex -= 1;
                }
              }
            }
            for (const b of sheet.boundaries) {
              if (b.target.kind === "range" && b.target.parentId === loc.parent.id) {
                if (loc.index < b.target.startIndex) {
                  b.target.startIndex -= 1;
                  b.target.endIndex -= 1;
                } else if (loc.index <= b.target.endIndex) {
                  b.target.endIndex -= 1;
                }
              }
            }
          }
        }
        cascadeCleanup(draft, sheet, removed);
        gcUnreferencedAssets(draft);
        break;
      }
      case "topic/reparent": {
        if (cmd.topicId === sheet.rootTopic.id || cmd.topicId === cmd.newParentId) break;
        const src = findTopicLocation(sheet, cmd.topicId);
        const dst = findTopicLocation(sheet, cmd.newParentId);
        if (!src || !dst || src.isSummaryRoot) break;
        if (isDescendant(src.topic, cmd.newParentId)) break;

        if (src.parent && src.parent.id === dst.topic.id) {
          const maxTarget = dst.topic.children.length - 1;
          const rawIdx = cmd.index !== undefined ? cmd.index : maxTarget;
          const targetIdx = Math.max(0, Math.min(rawIdx, maxTarget));
          const err = reorderWithinParentWithSummaries(sheet, dst.topic, src.index, targetIdx);
          if (err) {
            rejected = err;
            break;
          }
          delete src.topic.manualOffset;
          dirtyTopicIds.add(dst.topic.id);
          dirtyTopicIds.add(cmd.topicId);
          break;
        }

        const idx =
          cmd.index !== undefined
            ? Math.max(0, Math.min(cmd.index, dst.topic.children.length))
            : dst.topic.children.length;
        const err = moveAcrossParentsWithSummaries(sheet, src, dst.topic, idx);
        if (err) {
          rejected = err;
          break;
        }
        if (src.parent) dirtyTopicIds.add(src.parent.id);
        dirtyTopicIds.add(cmd.newParentId);
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/reorder": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc || !loc.parent) break;
        const nextIdx = loc.index + cmd.delta;
        if (nextIdx < 0 || nextIdx >= loc.container.length) break;
        const err = reorderWithinParentWithSummaries(sheet, loc.parent, loc.index, nextIdx);
        if (err) {
          rejected = err;
          break;
        }
        dirtyTopicIds.add(loc.parent.id);
        break;
      }
      case "topic/indent": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc || !loc.parent || loc.index === 0) break;
        const prevSibling = loc.container[loc.index - 1];
        const err = moveAcrossParentsWithSummaries(sheet, loc, prevSibling, prevSibling.children.length);
        if (err) {
          rejected = err;
          break;
        }
        dirtyTopicIds.add(loc.parent.id);
        dirtyTopicIds.add(prevSibling.id);
        break;
      }
      case "topic/outdent": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc || !loc.parent) break;
        const parentLoc = findTopicLocation(sheet, loc.parent.id);
        if (!parentLoc || !parentLoc.parent) break;
        const err = moveAcrossParentsWithSummaries(sheet, loc, parentLoc.parent, parentLoc.index + 1);
        if (err) {
          rejected = err;
          break;
        }
        dirtyTopicIds.add(parentLoc.parent.id);
        dirtyTopicIds.add(loc.parent.id);
        break;
      }
      case "topic/addFloating": {
        const defaultTitle = getLocale() === "en" ? "Floating Topic" : "自由主题";
        sheet.floatingTopics.push(
          createTopic(cmd.newId, cmd.title ?? createRichText(defaultTitle), {
            floatingPos: { x: quantizeCoord(cmd.pos.x), y: quantizeCoord(cmd.pos.y) },
          }),
        );
        dirtyTopicIds.add(cmd.newId);
        break;
      }
      case "topic/detachToFloating": {
        if (cmd.topicId === sheet.rootTopic.id) break;
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc || loc.isSummaryRoot) break;
        if (!loc.isFloatingRoot) {
          if (loc.parent) {
            const blocksDetach = sheet.summaries.some(
              (s) => s.parentId === loc.parent!.id && s.startIndex === loc.index && s.endIndex === loc.index,
            );
            if (blocksDetach) {
              rejected = {
                code: "SUMMARY_CANNOT_DETACH",
                message: "无法脱离为自由主题：该节点是独立概要的唯一成员。",
              };
              break;
            }
          }
          const [detached] = loc.container.splice(loc.index, 1);
          sheet.floatingTopics.push(detached);
          if (loc.parent) {
            for (const s of sheet.summaries) {
              if (s.parentId !== loc.parent.id) continue;
              if (loc.index < s.startIndex) {
                s.startIndex -= 1;
                s.endIndex -= 1;
              } else if (loc.index <= s.endIndex) {
                s.endIndex -= 1;
              }
            }
            for (const b of sheet.boundaries) {
              if (b.target.kind !== "range" || b.target.parentId !== loc.parent.id) continue;
              if (loc.index < b.target.startIndex) {
                b.target.startIndex -= 1;
                b.target.endIndex -= 1;
              } else if (loc.index <= b.target.endIndex) {
                if (b.target.startIndex === b.target.endIndex) {
                  b.target = { kind: "subtree", topicId: loc.topic.id };
                } else {
                  b.target.endIndex -= 1;
                }
              }
            }
            dirtyTopicIds.add(loc.parent.id);
          }
        }
        delete loc.topic.manualOffset;
        loc.topic.floatingPos = { x: quantizeCoord(cmd.pos.x), y: quantizeCoord(cmd.pos.y) };
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setTitle": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          loc.topic.title = cmd.title;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setSubtitle": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.subtitle) loc.topic.subtitle = cmd.subtitle;
          else delete loc.topic.subtitle;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/toggleCollapse": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc && loc.topic.children.length > 0) {
          loc.topic.collapsed = cmd.collapsed ?? !loc.topic.collapsed;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setStructure": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.structure) loc.topic.structure = cmd.structure;
          else delete loc.topic.structure;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setStyle": {
        for (const id of cmd.topicIds) {
          const loc = findTopicLocation(sheet, id);
          if (!loc) continue;
          if (cmd.clear) {
            delete loc.topic.shape;
            delete loc.topic.style;
          } else {
            if (cmd.shape !== undefined) loc.topic.shape = cmd.shape;
            if (cmd.style) loc.topic.style = { ...loc.topic.style, ...normalizeStyle(cmd.style) };
          }
          dirtyTopicIds.add(id);
        }
        break;
      }
      case "topic/moveBy": {
        if (cmd.topicId === sheet.rootTopic.id || !Number.isFinite(cmd.dx) || !Number.isFinite(cmd.dy) || (!cmd.dx && !cmd.dy)) break;
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc) break;
        const dx = (loc.topic.manualOffset?.dx ?? 0) + cmd.dx;
        const dy = (loc.topic.manualOffset?.dy ?? 0) + cmd.dy;
        if (loc.isFloatingRoot) {
          const pos = loc.topic.floatingPos ?? DEFAULT_FLOATING_POSITION;
          loc.topic.floatingPos = { x: quantizeCoord(pos.x + dx), y: quantizeCoord(pos.y + dy) };
          delete loc.topic.manualOffset;
        } else {
          loc.topic.manualOffset = { dx: quantizeCoord(dx), dy: quantizeCoord(dy) };
        }
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setManualOffset": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.offset) {
            loc.topic.manualOffset = {
              dx: quantizeCoord(cmd.offset.dx),
              dy: quantizeCoord(cmd.offset.dy),
            };
          } else {
            delete loc.topic.manualOffset;
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setCustomWidth": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.width !== undefined) {
            loc.topic.customWidth = Math.max(80, Math.min(640, Math.round(cmd.width)));
          } else {
            delete loc.topic.customWidth;
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/toggleMarker": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc) break;
        const list = loc.topic.markers ?? [];
        const [group] = cmd.marker.split(":");
        const exists = list.includes(cmd.marker);
        const filtered = list.filter((m) => !m.startsWith(`${group}:`));
        if (!exists) filtered.push(cmd.marker);
        loc.topic.markers = filtered.length > 0 ? filtered : undefined;
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setSticker": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.stickerId) loc.topic.stickerId = cmd.stickerId;
          else delete loc.topic.stickerId;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setLabels": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          const cleaned = cmd.labels.map((l) => l.trim().slice(0, 24)).filter(Boolean).slice(0, 6);
          loc.topic.labels = cleaned.length > 0 ? cleaned : undefined;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/toggleTask": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc) break;
        if (cmd.status === null) {
          delete loc.topic.task;
        } else if (cmd.status) {
          loc.topic.task = { ...loc.topic.task, status: cmd.status };
        } else {
          const nextStatus: MindmapTask["status"] = !loc.topic.task
            ? "todo"
            : loc.topic.task.status === "done"
              ? "todo"
              : "done";
          loc.topic.task = loc.topic.task ? { ...loc.topic.task, status: nextStatus } : { status: nextStatus };
        }
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setTask": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc) break;
        const cleaned = sanitizeTask(cmd.task);
        if (cleaned) loc.topic.task = cleaned;
        else delete loc.topic.task;
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setProperties": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc) break;
        const cleaned = sanitizeProperties(cmd.properties);
        if (cleaned) loc.topic.properties = cleaned;
        else delete loc.topic.properties;
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setEdgeLabel": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (!loc) break;
        const cleaned = sanitizeEdgeLabel(cmd.edgeLabel);
        if (cleaned) loc.topic.edgeLabel = cleaned;
        else delete loc.topic.edgeLabel;
        dirtyTopicIds.add(cmd.topicId);
        break;
      }
      case "topic/setCallout": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (!cmd.callout) delete loc.topic.callout;
          else loc.topic.callout = cmd.callout;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setNote": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.text && cmd.text.trim().length > 0) {
            loc.topic.note = { format: "markdown", text: cmd.text };
          } else {
            delete loc.topic.note;
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setHref": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (!cmd.href) {
            delete loc.topic.href;
          } else if (cmd.href.kind === "url") {
            const trimmed = cmd.href.target.trim();
            if (!sanitizeSafeHref(trimmed)) {
              rejected = {
                code: "INVALID_HREF",
                message: "仅支持 http://、https:// 或 mailto: 链接地址。",
              };
              break;
            }
            loc.topic.href = { ...cmd.href, target: trimmed };
          } else {
            loc.topic.href = cmd.href;
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setEquation": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.latex && cmd.latex.trim().length > 0) {
            loc.topic.equation = { latex: cmd.latex.trim() };
          } else {
            delete loc.topic.equation;
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setImage": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.asset && !isAllowedImageMimeType(cmd.asset.mimeType)) {
            rejected = {
              code: "UNSUPPORTED_IMAGE_MIME",
              message: "仅支持 PNG、JPEG、WebP 或 SVG 图片格式。",
            };
            break;
          }
          if (cmd.asset) draft.assets[cmd.asset.resourceId] = cmd.asset;
          if (cmd.image) loc.topic.image = cmd.image;
          else delete loc.topic.image;
          gcUnreferencedAssets(draft);
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setProvenance": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (!cmd.provenance) {
            delete loc.topic.provenance;
          } else {
            const sanitizedCitations = cmd.provenance.citations
              ?.map((citation) => {
                const safeUrl = citation.url ? sanitizeSafeHref(citation.url) : undefined;
                return {
                  ...citation,
                  sourceName: citation.sourceName.trim().slice(0, 200),
                  ...(citation.locator ? { locator: citation.locator.trim().slice(0, 120) } : {}),
                  ...(citation.quote ? { quote: citation.quote.slice(0, 2000) } : {}),
                  ...(safeUrl ? { url: safeUrl } : { url: undefined }),
                };
              })
              .filter((citation) => citation.id.trim().length > 0 && citation.sourceName.length > 0)
              .slice(0, 12)
              .map((citation) => {
                if (citation.url === undefined) {
                  const { url: _unused, ...rest } = citation;
                  return rest;
                }
                return citation;
              });
            loc.topic.provenance = {
              origin: cmd.provenance.origin,
              ...(sanitizedCitations && sanitizedCitations.length > 0 ? { citations: sanitizedCitations } : {}),
            };
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "boundary/upsert": {
        const idx = sheet.boundaries.findIndex((b) => b.id === cmd.boundary.id);
        const normalized = {
          ...cmd.boundary,
          style: cmd.boundary.style
            ? {
                fillColor: cmd.boundary.style.fillColor ? normalizeHexColor(cmd.boundary.style.fillColor) : undefined,
                strokeColor: cmd.boundary.style.strokeColor
                  ? normalizeHexColor(cmd.boundary.style.strokeColor)
                  : undefined,
                badgeColor: cmd.boundary.style.badgeColor
                  ? normalizeHexColor(cmd.boundary.style.badgeColor)
                  : undefined,
              }
            : undefined,
        };
        if (idx >= 0) sheet.boundaries[idx] = normalized;
        else sheet.boundaries.push(normalized);
        break;
      }
      case "boundary/remove": {
        const idx = sheet.boundaries.findIndex((b) => b.id === cmd.boundaryId);
        if (idx >= 0) {
          sheet.boundaries.splice(idx, 1);
          draft.deletedIds.push(cmd.boundaryId);
        }
        break;
      }
      case "summary/upsert": {
        const idx = sheet.summaries.findIndex((s) => s.id === cmd.summary.id);
        if (idx >= 0) sheet.summaries[idx] = cmd.summary;
        else sheet.summaries.push(cmd.summary);
        dirtyTopicIds.add(cmd.summary.parentId);
        break;
      }
      case "summary/remove": {
        const idx = sheet.summaries.findIndex((s) => s.id === cmd.summaryId);
        if (idx >= 0) {
          const removed = new Set<string>([cmd.summaryId]);
          collectSubtreeIds(sheet.summaries[idx].topic, removed);
          sheet.summaries.splice(idx, 1);
          cascadeCleanup(draft, sheet, removed);
          gcUnreferencedAssets(draft);
        }
        break;
      }
      case "relationship/upsert": {
        const idx = sheet.relationships.findIndex((r) => r.id === cmd.relationship.id);
        const rel = {
          ...cmd.relationship,
          control1Offset: cmd.relationship.control1Offset
            ? {
                dx: quantizeCoord(cmd.relationship.control1Offset.dx),
                dy: quantizeCoord(cmd.relationship.control1Offset.dy),
              }
            : undefined,
          control2Offset: cmd.relationship.control2Offset
            ? {
                dx: quantizeCoord(cmd.relationship.control2Offset.dx),
                dy: quantizeCoord(cmd.relationship.control2Offset.dy),
              }
            : undefined,
          style: cmd.relationship.style
            ? {
                ...cmd.relationship.style,
                strokeColor: cmd.relationship.style.strokeColor
                  ? normalizeHexColor(cmd.relationship.style.strokeColor)
                  : undefined,
              }
            : undefined,
        };
        if (idx >= 0) sheet.relationships[idx] = rel;
        else sheet.relationships.push(rel);
        break;
      }
      case "relationship/remove": {
        const idx = sheet.relationships.findIndex((r) => r.id === cmd.relationshipId);
        if (idx >= 0) {
          sheet.relationships.splice(idx, 1);
          draft.deletedIds.push(cmd.relationshipId);
        }
        break;
      }
    }
  });

  if (rejected) {
    return { nextDoc: doc, patches: [], inversePatches: [], dirtyTopicIds: new Set(), rejected };
  }

  return { nextDoc, patches, inversePatches, dirtyTopicIds };
}
