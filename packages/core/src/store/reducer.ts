import { enablePatches, isDraft, produceWithPatches, type Patch } from "immer";
import { getLocale, isChineseLocale } from "../i18n.js";
import {
  applyThemePatch,
  createRichText,
  createTopic,
  DEFAULT_FLOATING_POSITION,
  normalizeHexColor,
  quantizeCoord,
  richTextToPlainText,
  type InlineAsset,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapTask,
  type MindmapTopic,
  type SheetIntentProfile,
  type TopicProperty,
  type TopicShape,
  type TopicStyleOverride,
} from "../model/document.js";
import { MAX_EQUATION_LATEX_LENGTH } from "../model/invariants.js";
import { decodeBase64Utf8, isSafeExternalAssetUrl, isSafeSvgContent, sanitizeSafeHref } from "../model/svg-safety.js";
import { PitchDeckV2Schema } from "../pitch/schema.js";
import { EvidenceBindingSchema } from "../model/evidence-schema.js";
import { SheetSourceTaskSchema } from "../model/source-task-schema.js";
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
    | "INVALID_PITCH_DECK"
    | "STALE_PITCH_EDIT"
    | "INVALID_COMMAND";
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
const draftSheetTopicIndexCache = new WeakMap<MindmapSheet, Map<string, TopicLocation>>();

function buildDraftSheetTopicIndex(sheet: MindmapSheet): Map<string, TopicLocation> {
  const index = new Map<string, TopicLocation>();
  const walk = (
    topic: MindmapTopic,
    parent: MindmapTopic | null,
    container: MindmapTopic[],
    idx: number,
    isFloatingRoot = false,
    isSummaryRoot = false,
  ) => {
    index.set(topic.id, { topic, parent, container, index: idx, isFloatingRoot, isSummaryRoot });
    const kids = topic.children;
    for (let i = 0; i < kids.length; i++) {
      walk(kids[i], topic, kids, i);
    }
  };
  walk(sheet.rootTopic, null, [sheet.rootTopic], 0);
  for (let i = 0; i < sheet.floatingTopics.length; i++) {
    walk(sheet.floatingTopics[i], null, sheet.floatingTopics, i, true);
  }
  for (let i = 0; i < sheet.summaries.length; i++) {
    walk(sheet.summaries[i].topic, null, [sheet.summaries[i].topic], 0, false, true);
  }
  return index;
}

function invalidateDraftSheetIndex(sheet: MindmapSheet): void {
  draftSheetTopicIndexCache.delete(sheet);
}

function findTopicLocationOnDraft(sheet: MindmapSheet, topicId: string): TopicLocation | null {
  let index = draftSheetTopicIndexCache.get(sheet);
  if (!index) {
    index = buildDraftSheetTopicIndex(sheet);
    draftSheetTopicIndexCache.set(sheet, index);
  }
  const hit = index.get(topicId);
  if (hit && hit.topic.id === topicId && hit.container[hit.index] === hit.topic) {
    return hit;
  }
  // Draft structure was mutated since indexing; rebuild once so lookups stay 100% accurate.
  index = buildDraftSheetTopicIndex(sheet);
  draftSheetTopicIndexCache.set(sheet, index);
  return index.get(topicId) ?? null;
}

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

export function findTopicLocation(sheet: MindmapSheet, topicId: string): TopicLocation | null {
  if (!isDraft(sheet)) {
    return findTopicPathFast(sheet, topicId)?.loc ?? null;
  }
  return findTopicLocationOnDraft(sheet, topicId);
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

const VALID_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const VALID_FONT_FAMILY_RE = /^[\p{L}\p{M}\p{N} ,"'_-]{1,256}$/u;
const VALID_STROKE_DASHES = new Set<NonNullable<TopicStyleOverride["strokeDash"]>>(["solid", "dashed", "dotted"]);
const VALID_FONT_WEIGHTS = new Set<NonNullable<TopicStyleOverride["fontWeight"]>>([400, 500, 600, 700]);
const VALID_FILL_PATTERNS = new Set<NonNullable<TopicStyleOverride["fillPattern"]>>(["none", "solid", "hachure"]);
const VALID_LINE_KINDS = new Set<NonNullable<TopicStyleOverride["lineKind"]>>(["bezier", "elbow", "fold", "tapered"]);

function isValidEntityId(id: unknown): id is string {
  return typeof id === "string" && VALID_ID_RE.test(id);
}

const docEntityIdsCache = new WeakMap<MindmapDocument, Set<string>>();

function collectAllDocEntityIds(doc: MindmapDocument): Set<string> {
  const ids = new Set<string>(doc.deletedIds);
  for (const s of doc.sheets) {
    ids.add(s.id);
    collectSubtreeIds(s.rootTopic, ids);
    for (const f of s.floatingTopics) collectSubtreeIds(f, ids);
    for (const sum of s.summaries) {
      ids.add(sum.id);
      collectSubtreeIds(sum.topic, ids);
    }
    for (const b of s.boundaries) ids.add(b.id);
    for (const r of s.relationships) ids.add(r.id);
  }
  return ids;
}

function getCachedDocEntityIds(doc: MindmapDocument): Set<string> {
  if (isDraft(doc)) return collectAllDocEntityIds(doc);
  let ids = docEntityIdsCache.get(doc);
  if (!ids) {
    ids = collectAllDocEntityIds(doc);
    docEntityIdsCache.set(doc, ids);
  }
  return ids;
}

function validateNewIds(
  doc: MindmapDocument,
  newIds: Iterable<string>,
  workingEntityIds?: Set<string>,
): CommandRejection | null {
  const existing = workingEntityIds ?? getCachedDocEntityIds(doc);
  const seen = new Set<string>();
  for (const id of newIds) {
    if (!isValidEntityId(id)) {
      return {
        code: "INVALID_COMMAND",
        message: `无效的节点或元素 ID："${String(id)}"`,
      };
    }
    if (seen.has(id) || existing.has(id)) {
      return {
        code: "INVALID_COMMAND",
        message: `ID 冲突或已删除不可复用："${id}"`,
      };
    }
    seen.add(id);
  }
  return null;
}

function validateAssetSafety(asset: InlineAsset): CommandRejection | null {
  if (!isAllowedImageMimeType(asset.mimeType)) {
    return {
      code: "UNSUPPORTED_IMAGE_MIME",
      message: "仅支持 PNG、JPEG、WebP 或 SVG 图片格式。",
    };
  }
  if (asset.externalUrl && !isSafeExternalAssetUrl(asset.externalUrl)) {
    return {
      code: "INVALID_COMMAND",
      message: "非法的外部图片地址。",
    };
  }
  if (asset.mimeType === "image/svg+xml" && asset.dataBase64) {
    const decoded = decodeBase64Utf8(asset.dataBase64);
    if (!decoded || !isSafeSvgContent(decoded)) {
      return {
        code: "INVALID_COMMAND",
        message: "SVG 图片包含不安全的脚本或外部引用，已被拦截。",
      };
    }
  }
  return null;
}

function validateHref(href: NonNullable<MindmapTopic["href"]>): { normalized?: NonNullable<MindmapTopic["href"]>; rejection?: CommandRejection } {
  if (href.kind === "url") {
    const trimmed = href.target.trim();
    if (!sanitizeSafeHref(trimmed)) {
      return {
        rejection: {
          code: "INVALID_HREF",
          message: "仅支持 http://、https:// 或 mailto: 链接地址。",
        },
      };
    }
    return { normalized: { ...href, target: trimmed } };
  }
  if (!isValidEntityId(href.target)) {
    return {
      rejection: {
        code: "INVALID_HREF",
        message: "内部链接目标 ID 格式无效。",
      },
    };
  }
  if (href.kind === "mapTopic" && !isValidEntityId(href.mapId)) {
    return {
      rejection: {
        code: "INVALID_HREF",
        message: "跨图谱链接的 mapId 格式无效。",
      },
    };
  }
  return { normalized: href };
}

function appendDeletedIds(doc: MindmapDocument, ids: Iterable<string>): void {
  const iter = Array.isArray(ids) ? ids : Array.from(ids);
  if (iter.length === 0) return;
  const existing = new Set(doc.deletedIds);
  for (let i = 0; i < iter.length; i++) {
    const id = iter[i];
    if (!existing.has(id)) {
      doc.deletedIds.push(id);
      existing.add(id);
    }
  }
}

function normalizeStyle(style?: Partial<TopicStyleOverride>): Partial<TopicStyleOverride> | undefined {
  if (!style) return undefined;
  const out: Partial<TopicStyleOverride> = {};
  if (typeof style.fillColor === "string" && style.fillColor.trim()) {
    out.fillColor = normalizeHexColor(style.fillColor);
  }
  if (typeof style.strokeColor === "string" && style.strokeColor.trim()) {
    out.strokeColor = normalizeHexColor(style.strokeColor);
  }
  if (typeof style.lineColor === "string" && style.lineColor.trim()) {
    out.lineColor = normalizeHexColor(style.lineColor);
  }
  if (typeof style.textColor === "string" && style.textColor.trim()) {
    out.textColor = normalizeHexColor(style.textColor);
  }
  if (typeof style.strokeWidth === "number" && Number.isFinite(style.strokeWidth)) {
    out.strokeWidth = Math.max(0, Math.min(8, style.strokeWidth));
  }
  if (style.strokeDash && VALID_STROKE_DASHES.has(style.strokeDash)) {
    out.strokeDash = style.strokeDash;
  }
  if (typeof style.fontSize === "number" && Number.isFinite(style.fontSize)) {
    out.fontSize = Math.max(10, Math.min(48, Math.round(style.fontSize)));
  }
  if (style.fontWeight && VALID_FONT_WEIGHTS.has(style.fontWeight)) {
    out.fontWeight = style.fontWeight;
  }
  if (typeof style.fontFamily === "string") {
    const trimmed = style.fontFamily.trim();
    if (trimmed && VALID_FONT_FAMILY_RE.test(trimmed)) {
      out.fontFamily = trimmed;
    }
  }
  if (style.fillPattern && VALID_FILL_PATTERNS.has(style.fillPattern)) {
    out.fillPattern = style.fillPattern;
  }
  if (style.lineKind && VALID_LINE_KINDS.has(style.lineKind)) {
    out.lineKind = style.lineKind;
  }
  if (typeof style.lineWidth === "number" && Number.isFinite(style.lineWidth)) {
    out.lineWidth = Math.max(1, Math.min(8, style.lineWidth));
  }
  if (typeof style.cornerRadius === "number" && Number.isFinite(style.cornerRadius)) {
    out.cornerRadius = Math.max(0, Math.min(32, style.cornerRadius));
  }
  return Object.keys(out).length > 0 ? out : undefined;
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

  appendDeletedIds(doc, removed);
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
          } else if (block.kind === "cards") {
            for (const item of block.items) {
              if (item.imageResourceId) referenced.add(item.imageResourceId);
            }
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

function tryApplyFastCommand(
  doc: MindmapDocument,
  cmd: MindmapCommand,
  workingEntityIds?: Set<string>,
): ReduceResult | null {
  if (cmd.type === "sheet/switch") {
    if (doc.activeSheetId === cmd.sheetId || !doc.sheets.some((s) => s.id === cmd.sheetId)) {
      return emptyReduce(doc);
    }
    const nextDoc = { ...doc, activeSheetId: cmd.sheetId };
    if (!workingEntityIds) {
      const prevIds = docEntityIdsCache.get(doc);
      if (prevIds) docEntityIdsCache.set(nextDoc, prevIds);
    }
    return {
      nextDoc,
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
    const nextDoc = { ...doc, sheets: nextSheets };
    if (!workingEntityIds) {
      const prevIds = docEntityIdsCache.get(doc);
      if (prevIds) docEntityIdsCache.set(nextDoc, prevIds);
    }
    return {
      nextDoc,
      patches: [{ op: "replace", path: ["sheets", sheetIdx, "title"], value: cmd.title }],
      inversePatches: [{ op: "replace", path: ["sheets", sheetIdx, "title"], value: sheet.title }],
      dirtyTopicIds: new Set<string>(),
    };
  }

  // Only handle single-topic sheet commands on this fast path.
  // Pitch saves must report a removed target, not return a successful no-op.
  if (cmd.type === "sheet/setPitchDeck" || cmd.type === "sheet/updatePitchSlide" || cmd.type === "sheet/setSourceTask") return null;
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
    addedIds?: readonly string[],
    removedIds?: readonly string[],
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
    const hasAdded = Boolean(addedIds && addedIds.length > 0);
    const hasRemoved = Boolean(removedIds && removedIds.length > 0);
    if (workingEntityIds) {
      if (hasRemoved) {
        for (const id of removedIds!) workingEntityIds.delete(id);
      }
      if (hasAdded) {
        for (const id of addedIds!) workingEntityIds.add(id);
      }
    } else {
      const prevIds = docEntityIdsCache.get(doc);
      if (prevIds) {
        if (hasAdded || hasRemoved) {
          const nextIds = new Set(prevIds);
          if (hasRemoved) {
            for (const id of removedIds!) nextIds.delete(id);
          }
          if (hasAdded) {
            for (const id of addedIds!) nextIds.add(id);
          }
          docEntityIdsCache.set(nextDoc, nextIds);
        } else {
          docEntityIdsCache.set(nextDoc, prevIds);
        }
      }
    }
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
      const nextTopic = { ...found.loc.topic, title: cmd.title };
      if (nextTopic.illustrationHint && richTextToPlainText(found.loc.topic.title) !== richTextToPlainText(cmd.title)) {
        delete nextTopic.illustrationHint;
      }
      return finishSingleTopicEdit(found, nextTopic, ["title", "illustrationHint"], cmd.topicId);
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
      if (cmd.topicIds.length === 0) return emptyReduce(doc);
      if (cmd.topicIds.length === 1) {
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
          if (cmd.style) {
            const normalized = normalizeStyle(cmd.style);
            if (normalized) {
              nextTopic.style = { ...oldTopic.style, ...normalized };
            }
          }
        }
        return finishSingleTopicEdit(found, nextTopic, ["shape", "style"], id);
      }

      // Single-pass zero-Immer structural-sharing fast path for bulk multi-topic styling (e.g., 3k nodes).
      const targetIds = new Set<string>(cmd.topicIds);
      const normalized = !cmd.clear && cmd.style ? normalizeStyle(cmd.style) : undefined;
      if (!cmd.clear && cmd.shape === undefined && !normalized) {
        return emptyReduce(doc);
      }
      const patches: Patch[] = [];
      const inversePatches: Patch[] = [];
      const dirtyTopicIds = new Set<string>();
      const pathStack: (string | number)[] = ["sheets", sheetIdx];

      const applyStyleToTopic = (oldTopic: MindmapTopic): MindmapTopic => {
        let nextShape = oldTopic.shape;
        let hasNextShape = Object.hasOwn(oldTopic, "shape");
        let nextStyle = oldTopic.style;
        let hasNextStyle = Object.hasOwn(oldTopic, "style");

        if (cmd.clear) {
          hasNextShape = false;
          nextShape = undefined;
          hasNextStyle = false;
          nextStyle = undefined;
        } else {
          if (cmd.shape !== undefined) {
            hasNextShape = true;
            nextShape = cmd.shape;
          }
          if (normalized) {
            hasNextStyle = true;
            nextStyle = { ...oldTopic.style, ...normalized };
          }
        }

        const hadOldShape = Object.hasOwn(oldTopic, "shape");
        const hadOldStyle = Object.hasOwn(oldTopic, "style");
        const shapeChanged = hadOldShape !== hasNextShape || oldTopic.shape !== nextShape;
        const styleChanged = hadOldStyle !== hasNextStyle || oldTopic.style !== nextStyle;
        if (!shapeChanged && !styleChanged) return oldTopic;

        const nextTopic: MindmapTopic = { ...oldTopic };
        if (shapeChanged) {
          const shapePath = [...pathStack, "shape"];
          if (!hadOldShape && hasNextShape) {
            nextTopic.shape = nextShape;
            patches.push({ op: "add", path: shapePath, value: nextShape });
            inversePatches.push({ op: "remove", path: shapePath });
          } else if (hadOldShape && !hasNextShape) {
            delete nextTopic.shape;
            patches.push({ op: "remove", path: shapePath });
            inversePatches.push({ op: "add", path: shapePath, value: oldTopic.shape });
          } else {
            nextTopic.shape = nextShape;
            patches.push({ op: "replace", path: shapePath, value: nextShape });
            inversePatches.push({ op: "replace", path: shapePath, value: oldTopic.shape });
          }
        }
        if (styleChanged) {
          const stylePath = [...pathStack, "style"];
          if (!hadOldStyle && hasNextStyle) {
            nextTopic.style = nextStyle;
            patches.push({ op: "add", path: stylePath, value: nextStyle });
            inversePatches.push({ op: "remove", path: stylePath });
          } else if (hadOldStyle && !hasNextStyle) {
            delete nextTopic.style;
            patches.push({ op: "remove", path: stylePath });
            inversePatches.push({ op: "add", path: stylePath, value: oldTopic.style });
          } else {
            nextTopic.style = nextStyle;
            patches.push({ op: "replace", path: stylePath, value: nextStyle });
            inversePatches.push({ op: "replace", path: stylePath, value: oldTopic.style });
          }
        }
        dirtyTopicIds.add(oldTopic.id);
        return nextTopic;
      };

      const walkTree = (topic: MindmapTopic): MindmapTopic => {
        let updated = targetIds.has(topic.id) ? applyStyleToTopic(topic) : topic;
        const kids = updated.children;
        if (kids.length > 0) {
          let nextKids = kids;
          let kidsChanged = false;
          pathStack.push("children");
          for (let i = 0; i < kids.length; i++) {
            pathStack.push(i);
            const prevChild = kids[i];
            const nextChild = walkTree(prevChild);
            pathStack.pop();
            if (nextChild !== prevChild) {
              if (!kidsChanged) {
                nextKids = kids.slice();
                kidsChanged = true;
              }
              nextKids[i] = nextChild;
            }
          }
          pathStack.pop();
          if (kidsChanged) {
            updated = updated === topic ? { ...topic, children: nextKids } : { ...updated, children: nextKids };
          }
        }
        return updated;
      };

      pathStack.push("rootTopic");
      const nextRoot = walkTree(sheet.rootTopic);
      pathStack.pop();

      let nextFloating = sheet.floatingTopics;
      if (sheet.floatingTopics.length > 0) {
        let floatingChanged = false;
        pathStack.push("floatingTopics");
        for (let i = 0; i < sheet.floatingTopics.length; i++) {
          pathStack.push(i);
          const prevF = sheet.floatingTopics[i];
          const nextF = walkTree(prevF);
          pathStack.pop();
          if (nextF !== prevF) {
            if (!floatingChanged) {
              nextFloating = sheet.floatingTopics.slice();
              floatingChanged = true;
            }
            nextFloating[i] = nextF;
          }
        }
        pathStack.pop();
      }

      let nextSummaries = sheet.summaries;
      if (sheet.summaries.length > 0) {
        let summariesChanged = false;
        pathStack.push("summaries");
        for (let i = 0; i < sheet.summaries.length; i++) {
          pathStack.push(i, "topic");
          const prevSum = sheet.summaries[i];
          const nextSumTopic = walkTree(prevSum.topic);
          pathStack.pop();
          pathStack.pop();
          if (nextSumTopic !== prevSum.topic) {
            if (!summariesChanged) {
              nextSummaries = sheet.summaries.slice();
              summariesChanged = true;
            }
            nextSummaries[i] = { ...prevSum, topic: nextSumTopic };
          }
        }
        pathStack.pop();
      }

      if (patches.length === 0) return emptyReduce(doc);
      const nextSheet: MindmapSheet = {
        ...sheet,
        rootTopic: nextRoot,
        floatingTopics: nextFloating,
        summaries: nextSummaries,
      };
      const existingIndex = sheetPathIndexCache.get(sheet);
      if (existingIndex) sheetPathIndexCache.set(nextSheet, existingIndex);
      const nextSheets = doc.sheets.slice();
      nextSheets[sheetIdx] = nextSheet;
      const nextDoc: MindmapDocument = { ...doc, sheets: nextSheets };
      if (!workingEntityIds) {
        const prevIds = docEntityIdsCache.get(doc);
        if (prevIds) docEntityIdsCache.set(nextDoc, prevIds);
      }
      return { nextDoc, patches, inversePatches, dirtyTopicIds };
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
      const nextTopic: MindmapTopic =
        filtered.length > 0
          ? { ...found.loc.topic, markers: filtered }
          : omitField(found.loc.topic, "markers");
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
    case "topic/setIllustration": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = cmd.illustrationId
        ? { ...found.loc.topic, illustrationId: cmd.illustrationId }
        : omitField(found.loc.topic, "illustrationId");
      return finishSingleTopicEdit(found, nextTopic, ["illustrationId"], cmd.topicId);
    }
    case "topic/setIllustrationHint": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const nextTopic = cmd.illustrationHint
        ? { ...found.loc.topic, illustrationHint: cmd.illustrationHint }
        : omitField(found.loc.topic, "illustrationHint");
      return finishSingleTopicEdit(found, nextTopic, ["illustrationHint"], cmd.topicId);
    }
    case "topic/setLabels": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const cleaned = cmd.labels.map((l) => l.trim().slice(0, 24)).filter(Boolean).slice(0, 6);
      const nextTopic: MindmapTopic =
        cleaned.length > 0
          ? { ...found.loc.topic, labels: cleaned }
          : omitField(found.loc.topic, "labels");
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
      const prevCalloutId = found.loc.topic.callout?.id;
      if (!cmd.callout) {
        return finishSingleTopicEdit(
          found,
          omitField(found.loc.topic, "callout"),
          ["callout"],
          cmd.topicId,
          true,
          undefined,
          prevCalloutId ? [prevCalloutId] : undefined,
        );
      }
      if (!isValidEntityId(cmd.callout.id)) {
        return emptyReduce(doc, { code: "INVALID_COMMAND", message: `无效的标注 ID："${String(cmd.callout.id)}"` });
      }
      let addedCalloutId: string | undefined;
      let removedCalloutId: string | undefined;
      if (prevCalloutId !== cmd.callout.id) {
        const idErr = validateNewIds(doc, [cmd.callout.id], workingEntityIds);
        if (idErr) return emptyReduce(doc, idErr);
        addedCalloutId = cmd.callout.id;
        if (prevCalloutId) removedCalloutId = prevCalloutId;
      }
      const normStyle = normalizeStyle(cmd.callout.style);
      const nextCallout = normStyle
        ? { id: cmd.callout.id, title: cmd.callout.title, style: normStyle }
        : { id: cmd.callout.id, title: cmd.callout.title };
      const nextTopic: MindmapTopic = { ...found.loc.topic, callout: nextCallout };
      return finishSingleTopicEdit(
        found,
        nextTopic,
        ["callout"],
        cmd.topicId,
        true,
        addedCalloutId ? [addedCalloutId] : undefined,
        removedCalloutId ? [removedCalloutId] : undefined,
      );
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
      } else {
        const { normalized, rejection } = validateHref(cmd.href);
        if (rejection || !normalized) return emptyReduce(doc, rejection);
        nextTopic = { ...found.loc.topic, href: normalized };
      }
      return finishSingleTopicEdit(found, nextTopic, ["href"], cmd.topicId);
    }
    case "topic/setEquation": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const trimmed = cmd.latex?.trim() ?? "";
      if (trimmed.length > MAX_EQUATION_LATEX_LENGTH) {
        return emptyReduce(doc, {
          code: "INVALID_COMMAND",
          message: `公式长度不能超过 ${MAX_EQUATION_LATEX_LENGTH} 字符。`,
        });
      }
      const nextTopic =
        trimmed.length > 0
          ? { ...found.loc.topic, equation: { latex: trimmed } }
          : omitField(found.loc.topic, "equation");
      return finishSingleTopicEdit(found, nextTopic, ["equation"], cmd.topicId);
    }
    case "topic/setProvenance": {
      const found = findTopicPathFast(sheet, cmd.topicId);
      if (!found) return emptyReduce(doc);
      const requestedBinding = cmd.provenance ? cmd.provenance.evidenceBinding ?? found.loc.topic.provenance?.evidenceBinding : undefined;
      const binding = requestedBinding === undefined ? undefined : EvidenceBindingSchema.safeParse(requestedBinding);
      if (binding && !binding.success) return emptyReduce(doc, { code: "INVALID_COMMAND", message: "Invalid evidence binding." });
      if (cmd.provenance?.evidenceRequired !== undefined && typeof cmd.provenance.evidenceRequired !== "boolean") {
        return emptyReduce(doc, { code: "INVALID_COMMAND", message: "Invalid evidence requirement." });
      }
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
            ...(binding?.success ? { evidenceBinding: binding.data } : {}),
            ...((cmd.provenance.evidenceRequired ?? found.loc.topic.provenance?.evidenceRequired) !== undefined
              ? { evidenceRequired: cmd.provenance.evidenceRequired ?? found.loc.topic.provenance?.evidenceRequired } : {}),
          },
        };
      }
      return finishSingleTopicEdit(found, nextTopic, ["provenance"], cmd.topicId);
    }
    case "topic/addChild": {
      const found = findTopicPathFast(sheet, cmd.parentId);
      if (!found) return emptyReduce(doc);
      const idErr = validateNewIds(doc, [cmd.newId], workingEntityIds);
      if (idErr) return emptyReduce(doc, idErr);
      const inherited = inferChildVisualStyle(sheet, found.loc);
      const defaultTitle = isChineseLocale(getLocale()) ? "子主题" : "Subtopic";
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
      const nextIndexMap = new Map(found.indexMap);
      nextIndexMap.set(cmd.newId, {
        rootKind: found.path.rootKind,
        rootIndex: found.path.rootIndex,
        indices: [...found.path.indices, insertIdx],
      });
      const nextDoc = replaceTopicAtPath(doc, sheetIdx, found.path, nextTopic, nextIndexMap);
      if (workingEntityIds) {
        workingEntityIds.add(cmd.newId);
      } else {
        const prevIds = docEntityIdsCache.get(doc);
        if (prevIds) {
          const nextIds = new Set(prevIds);
          nextIds.add(cmd.newId);
          docEntityIdsCache.set(nextDoc, nextIds);
        }
      }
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
  sharedWorkingIds?: Set<string>,
): ReduceResult {
  if (cmd.commands.length === 0 || depth > MAX_BATCH_DEPTH) return emptyReduce(doc);
  let curDoc = doc;
  const allPatches: Patch[] = [];
  const inverseGroups: Patch[][] = [];
  const allDirty = new Set<string>();
  const workingEntityIds = sharedWorkingIds ?? new Set(getCachedDocEntityIds(doc));

  for (let i = 0; i < cmd.commands.length; i++) {
    const sub = cmd.commands[i];
    const res =
      sub.type === "batch"
        ? applyBatchCommand(curDoc, sub, depth + 1, workingEntityIds)
        : applyMindmapCommandInternal(curDoc, sub, workingEntityIds);
    if (res.rejected) {
      return emptyReduce(doc, res.rejected);
    }
    if (res.patches.length > 0) {
      curDoc = res.nextDoc;
      for (let j = 0; j < res.patches.length; j++) allPatches.push(res.patches[j]);
      if (res.inversePatches.length > 0) {
        inverseGroups.push(res.inversePatches);
      }
      for (const id of res.dirtyTopicIds) allDirty.add(id);
    }
  }

  // Assemble inverse patches in strict LIFO order in O(N) total time
  const allInversePatches: Patch[] = [];
  for (let g = inverseGroups.length - 1; g >= 0; g--) {
    const grp = inverseGroups[g];
    for (let j = 0; j < grp.length; j++) allInversePatches.push(grp[j]);
  }

  if (!sharedWorkingIds && curDoc !== doc) {
    docEntityIdsCache.set(curDoc, workingEntityIds);
  }

  return {
    nextDoc: curDoc,
    patches: allPatches,
    inversePatches: allInversePatches,
    dirtyTopicIds: allDirty,
  };
}

export function applyMindmapCommand(doc: MindmapDocument, cmd: MindmapCommand): ReduceResult {
  return applyMindmapCommandInternal(doc, cmd);
}

function applyMindmapCommandInternal(
  doc: MindmapDocument,
  cmd: MindmapCommand,
  workingEntityIds?: Set<string>,
): ReduceResult {
  ensureImmerPatches();
  if (cmd.type === "batch") {
    return applyBatchCommand(doc, cmd, 0, workingEntityIds);
  }
  const fast = tryApplyFastCommand(doc, cmd, workingEntityIds);
  if (fast !== null) return fast;

  const dirtyTopicIds = new Set<string>();
  let rejected: CommandRejection | undefined;
  const addedEntityIds: string[] = [];
  const removedEntityIds: string[] = [];
  let rebuildEntityIdsCache = false;

  const [nextDoc, patches, inversePatches] = produceWithPatches(doc, (draft) => {
    if (cmd.type === "sheet/add") {
      const sheetIds = new Set<string>([cmd.sheet.id]);
      collectSubtreeIds(cmd.sheet.rootTopic, sheetIds);
      for (const f of cmd.sheet.floatingTopics) collectSubtreeIds(f, sheetIds);
      for (const sum of cmd.sheet.summaries) {
        sheetIds.add(sum.id);
        collectSubtreeIds(sum.topic, sheetIds);
      }
      for (const b of cmd.sheet.boundaries) sheetIds.add(b.id);
      for (const r of cmd.sheet.relationships) sheetIds.add(r.id);
      const idErr = validateNewIds(doc, sheetIds, workingEntityIds);
      if (idErr) {
        rejected = idErr;
        return;
      }
      if (cmd.assets) {
        for (const asset of Object.values(cmd.assets)) {
          const assetErr = validateAssetSafety(asset);
          if (assetErr) {
            rejected = assetErr;
            return;
          }
        }
        for (const [resId, asset] of Object.entries(cmd.assets)) {
          draft.assets[resId] = asset;
        }
      }
      for (const id of sheetIds) addedEntityIds.push(id);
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
        if (s) s.theme = applyThemePatch(s.theme ?? {}, cmd.patch);
      } else {
        draft.theme = applyThemePatch(draft.theme, cmd.patch);
      }
      return;
    }

    const sheet = draft.sheets.find((s) => s.id === cmd.sheetId);
    if (!sheet) {
      if (cmd.type === "sheet/setPitchDeck" || cmd.type === "sheet/updatePitchSlide") {
        rejected = { code: "STALE_PITCH_EDIT", message: "The presentation sheet no longer exists." };
      }
      if (cmd.type === "sheet/setSourceTask") rejected = { code: "INVALID_COMMAND", message: "The source task sheet no longer exists." };
      return;
    }

    if ((cmd.type === "sheet/setPitchDeck" || cmd.type === "sheet/updatePitchSlide") &&
        cmd.expectedDeck !== undefined &&
        (doc.sheets.find((s) => s.id === cmd.sheetId)?.pitchDeck ?? null) !== cmd.expectedDeck) {
      rejected = { code: "STALE_PITCH_EDIT", message: "The presentation changed after this edit started." };
      return;
    }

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
      case "sheet/setSourceTask": {
        if (cmd.sourceTask === null) delete sheet.sourceTask;
        else {
          const parsed = SheetSourceTaskSchema.safeParse(cmd.sourceTask);
          if (!parsed.success) {
            rejected = { code: "INVALID_COMMAND", message: "Invalid source task restore marker." };
            break;
          }
          sheet.sourceTask = parsed.data;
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
        const removing = !cmd.pitchDeck || cmd.pitchDeck.slides?.length === 0;
        const parsed = removing ? undefined : PitchDeckV2Schema.safeParse(cmd.pitchDeck);
        if (parsed && !parsed.success) {
          rejected = { code: "INVALID_PITCH_DECK", message: parsed.error.issues[0]?.message ?? "Invalid PitchDeckV2 payload." };
          break;
        }
        // These are command-local source addresses, never persisted slide IDs.
        // A whole-deck reorder must carry each original CRDT entity with it.
        if (cmd.sourceSlideIndices) {
          const nextSlides = parsed?.data.slides ?? [];
          const used = new Set<number>();
          const valid = cmd.sourceSlideIndices.length === nextSlides.length && Array.from(cmd.sourceSlideIndices).every((index, i) => {
            if (index === null) return true;
            if (!Number.isInteger(index) || index < 0 || used.has(index) ||
                sheet.pitchDeck?.slides[index]?.slideId !== nextSlides[i].slideId) return false;
            used.add(index);
            return true;
          });
          if (!valid) {
            rejected = { code: "STALE_PITCH_EDIT", message: "The presentation source positions no longer match." };
            break;
          }
        }
        if (!parsed) {
          delete sheet.pitchDeck;
          gcUnreferencedAssets(draft);
        } else {
          if (cmd.assets) {
            for (const asset of Object.values(cmd.assets)) {
              const assetErr = validateAssetSafety(asset);
              if (assetErr) {
                rejected = assetErr;
                break;
              }
            }
            if (rejected) break;
            for (const [resId, asset] of Object.entries(cmd.assets)) {
              draft.assets[resId] = asset;
            }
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
        const matches = sheet.pitchDeck.slides.flatMap((s, i) => s.slideId === cmd.slideId ? [i] : []);
        const idx = cmd.slideIndex ?? (matches.length === 1 ? matches[0] : -1);
        if (!Number.isInteger(idx) || idx < 0 || sheet.pitchDeck.slides[idx]?.slideId !== cmd.slideId) {
          rejected = {
            code: "STALE_PITCH_EDIT",
            message: `Cannot update slide: source position for "${cmd.slideId}" is missing or ambiguous.`,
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
        if (cmd.asset) {
          const assetErr = validateAssetSafety(cmd.asset);
          if (assetErr) {
            rejected = assetErr;
            break;
          }
          draft.assets[cmd.asset.resourceId] = cmd.asset;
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
        const newRootIdsList: string[] = [];
        const walkNewRoot = (t: MindmapTopic) => {
          newRootIdsList.push(t.id);
          if (t.callout) newRootIdsList.push(t.callout.id);
          for (const c of t.children) walkNewRoot(c);
        };
        walkNewRoot(cmd.rootTopic);
        const existing = workingEntityIds ?? getCachedDocEntityIds(doc);
        const seen = new Set<string>();
        for (const id of newRootIdsList) {
          if (!isValidEntityId(id)) {
            rejected = { code: "INVALID_COMMAND", message: `无效的节点或元素 ID："${String(id)}"` };
            break;
          }
          if (seen.has(id) || (!oldRootIds.has(id) && existing.has(id))) {
            rejected = { code: "INVALID_COMMAND", message: `ID 冲突或已删除不可复用："${id}"` };
            break;
          }
          seen.add(id);
        }
        if (rejected) break;
        const vanishedIds = new Set<string>();
        for (const id of oldRootIds) {
          if (!seen.has(id)) vanishedIds.add(id);
        }
        for (const id of seen) {
          if (!oldRootIds.has(id)) addedEntityIds.push(id);
        }
        rebuildEntityIdsCache = true;
        sheet.rootTopic = cmd.rootTopic;
        if (vanishedIds.size > 0) {
          cascadeCleanup(draft, sheet, vanishedIds);
        }
        gcUnreferencedAssets(draft);
        dirtyTopicIds.add(cmd.rootTopic.id);
        break;
      }
      case "topic/addChild": {
        const loc = findTopicLocation(sheet, cmd.parentId);
        if (!loc) break;
        const idErr = validateNewIds(doc, [cmd.newId], workingEntityIds);
        if (idErr) {
          rejected = idErr;
          break;
        }
        addedEntityIds.push(cmd.newId);
        const inherited = inferChildVisualStyle(sheet, loc);
        const defaultTitle = isChineseLocale(getLocale()) ? "子主题" : "Subtopic";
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
        const idErr = validateNewIds(doc, [cmd.newId], workingEntityIds);
        if (idErr) {
          rejected = idErr;
          break;
        }
        addedEntityIds.push(cmd.newId);
        const inherited = extractCustomVisual(loc.topic);
        const defaultTitle = isChineseLocale(getLocale()) ? "分支主题" : "Branch Topic";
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
        const idErr = validateNewIds(doc, [cmd.newId], workingEntityIds);
        if (idErr) {
          rejected = idErr;
          break;
        }
        addedEntityIds.push(cmd.newId);
        const inherited = extractCustomVisual(loc.topic);
        const defaultTitle = isChineseLocale(getLocale()) ? "父主题" : "Parent Topic";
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
        const insertedIds: string[] = [];
        const walkInserted = (t: MindmapTopic) => {
          insertedIds.push(t.id);
          if (t.callout) insertedIds.push(t.callout.id);
          for (const c of t.children) walkInserted(c);
        };
        for (const t of cmd.topics) walkInserted(t);
        const idErr = validateNewIds(doc, insertedIds, workingEntityIds);
        if (idErr) {
          rejected = idErr;
          break;
        }
        for (const id of insertedIds) addedEntityIds.push(id);
        if (cmd.assets) {
          for (const asset of Object.values(cmd.assets)) {
            const assetErr = validateAssetSafety(asset);
            if (assetErr) {
              rejected = assetErr;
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
        const targetIds = new Set<string>();
        for (let i = 0; i < cmd.topicIds.length; i++) {
          const id = cmd.topicIds[i];
          if (id !== sheet.rootTopic.id) targetIds.add(id);
        }
        if (targetIds.size === 0) break;

        if (targetIds.size > 1) {
          // Single-pass deletion over the draft tree avoids O(K * N) rescans during bulk deletes.
          const pruneChildren = (parent: MindmapTopic) => {
            const kids = parent.children;
            let write = 0;
            for (let read = 0; read < kids.length; read++) {
              const child = kids[read];
              if (targetIds.has(child.id)) {
                collectSubtreeIds(child, removed);
                dirtyTopicIds.add(parent.id);
                for (const s of sheet.summaries) {
                  if (s.parentId === parent.id) {
                    if (write < s.startIndex) {
                      s.startIndex -= 1;
                      s.endIndex -= 1;
                    } else if (write <= s.endIndex) {
                      s.endIndex -= 1;
                    }
                  }
                }
                for (const b of sheet.boundaries) {
                  if (b.target.kind === "range" && b.target.parentId === parent.id) {
                    if (write < b.target.startIndex) {
                      b.target.startIndex -= 1;
                      b.target.endIndex -= 1;
                    } else if (write <= b.target.endIndex) {
                      b.target.endIndex -= 1;
                    }
                  }
                }
                continue;
              }
              if (write !== read) kids[write] = child;
              write += 1;
              pruneChildren(child);
            }
            if (write !== kids.length) kids.length = write;
          };
          pruneChildren(sheet.rootTopic);
          for (let i = sheet.floatingTopics.length - 1; i >= 0; i--) {
            const ft = sheet.floatingTopics[i];
            if (targetIds.has(ft.id)) {
              collectSubtreeIds(ft, removed);
              sheet.floatingTopics.splice(i, 1);
            } else {
              pruneChildren(ft);
            }
          }
          for (let i = sheet.summaries.length - 1; i >= 0; i--) {
            const sum = sheet.summaries[i];
            if (targetIds.has(sum.topic.id)) {
              removed.add(sum.id);
              collectSubtreeIds(sum.topic, removed);
              sheet.summaries.splice(i, 1);
            } else {
              pruneChildren(sum.topic);
            }
          }
          invalidateDraftSheetIndex(sheet);
          cascadeCleanup(draft, sheet, removed);
          gcUnreferencedAssets(draft);
          break;
        }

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
        invalidateDraftSheetIndex(sheet);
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
        const idErr = validateNewIds(doc, [cmd.newId], workingEntityIds);
        if (idErr) {
          rejected = idErr;
          break;
        }
        addedEntityIds.push(cmd.newId);
        const defaultTitle = isChineseLocale(getLocale()) ? "自由主题" : "Floating Topic";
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
          if (loc.topic.illustrationHint && richTextToPlainText(loc.topic.title) !== richTextToPlainText(cmd.title)) {
            delete loc.topic.illustrationHint;
          }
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
        const normalized = !cmd.clear && cmd.style ? normalizeStyle(cmd.style) : undefined;
        const draftIndex = buildDraftSheetTopicIndex(sheet);
        draftSheetTopicIndexCache.set(sheet, draftIndex);
        for (let i = 0; i < cmd.topicIds.length; i++) {
          const id = cmd.topicIds[i];
          const loc = draftIndex.get(id);
          if (!loc) continue;
          if (cmd.clear) {
            delete loc.topic.shape;
            delete loc.topic.style;
          } else {
            if (cmd.shape !== undefined) loc.topic.shape = cmd.shape;
            if (normalized) {
              loc.topic.style = { ...loc.topic.style, ...normalized };
            }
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
        if (filtered.length > 0) loc.topic.markers = filtered;
        else delete loc.topic.markers;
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
      case "topic/setIllustration": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.illustrationId) loc.topic.illustrationId = cmd.illustrationId;
          else delete loc.topic.illustrationId;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setIllustrationHint": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          if (cmd.illustrationHint) loc.topic.illustrationHint = cmd.illustrationHint;
          else delete loc.topic.illustrationHint;
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setLabels": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          const cleaned = cmd.labels.map((l) => l.trim().slice(0, 24)).filter(Boolean).slice(0, 6);
          if (cleaned.length > 0) loc.topic.labels = cleaned;
          else delete loc.topic.labels;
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
          const prevCalloutId = loc.topic.callout?.id;
          if (!cmd.callout) {
            if (prevCalloutId) removedEntityIds.push(prevCalloutId);
            delete loc.topic.callout;
          } else {
            if (!isValidEntityId(cmd.callout.id)) {
              rejected = { code: "INVALID_COMMAND", message: `无效的标注 ID："${String(cmd.callout.id)}"` };
              break;
            }
            if (prevCalloutId !== cmd.callout.id) {
              const idErr = validateNewIds(doc, [cmd.callout.id], workingEntityIds);
              if (idErr) {
                rejected = idErr;
                break;
              }
              if (prevCalloutId) removedEntityIds.push(prevCalloutId);
              addedEntityIds.push(cmd.callout.id);
            }
            const normStyle = normalizeStyle(cmd.callout.style);
            loc.topic.callout = normStyle
              ? { id: cmd.callout.id, title: cmd.callout.title, style: normStyle }
              : { id: cmd.callout.id, title: cmd.callout.title };
          }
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
          } else {
            const { normalized, rejection } = validateHref(cmd.href);
            if (rejection || !normalized) {
              rejected = rejection;
              break;
            }
            loc.topic.href = normalized;
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "topic/setEquation": {
        const loc = findTopicLocation(sheet, cmd.topicId);
        if (loc) {
          const trimmed = cmd.latex?.trim() ?? "";
          if (trimmed.length > MAX_EQUATION_LATEX_LENGTH) {
            rejected = {
              code: "INVALID_COMMAND",
              message: `公式长度不能超过 ${MAX_EQUATION_LATEX_LENGTH} 字符。`,
            };
            break;
          }
          if (trimmed.length > 0) {
            loc.topic.equation = { latex: trimmed };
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
          if (cmd.asset) {
            const assetErr = validateAssetSafety(cmd.asset);
            if (assetErr) {
              rejected = assetErr;
              break;
            }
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
          const requestedBinding = cmd.provenance ? cmd.provenance.evidenceBinding ?? loc.topic.provenance?.evidenceBinding : undefined;
          const binding = requestedBinding === undefined ? undefined : EvidenceBindingSchema.safeParse(requestedBinding);
          if (binding && !binding.success) {
            rejected = { code: "INVALID_COMMAND", message: "Invalid evidence binding." };
            break;
          }
          if (cmd.provenance?.evidenceRequired !== undefined && typeof cmd.provenance.evidenceRequired !== "boolean") {
            rejected = { code: "INVALID_COMMAND", message: "Invalid evidence requirement." };
            break;
          }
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
              ...(binding?.success ? { evidenceBinding: binding.data } : {}),
              ...((cmd.provenance.evidenceRequired ?? loc.topic.provenance?.evidenceRequired) !== undefined
                ? { evidenceRequired: cmd.provenance.evidenceRequired ?? loc.topic.provenance?.evidenceRequired } : {}),
            };
          }
          dirtyTopicIds.add(cmd.topicId);
        }
        break;
      }
      case "boundary/upsert": {
        const idx = sheet.boundaries.findIndex((b) => b.id === cmd.boundary.id);
        if (idx < 0) {
          const idErr = validateNewIds(doc, [cmd.boundary.id], workingEntityIds);
          if (idErr) {
            rejected = idErr;
            break;
          }
          addedEntityIds.push(cmd.boundary.id);
        }
        if (cmd.boundary.target.kind === "subtree") {
          if (!findTopicLocation(sheet, cmd.boundary.target.topicId)) {
            rejected = { code: "INVALID_COMMAND", message: "外框目标主题不存在。" };
            break;
          }
        } else {
          const parentLoc = findTopicLocation(sheet, cmd.boundary.target.parentId);
          const { startIndex, endIndex } = cmd.boundary.target;
          if (
            !parentLoc ||
            !Number.isInteger(startIndex) ||
            !Number.isInteger(endIndex) ||
            startIndex < 0 ||
            endIndex < startIndex ||
            endIndex >= parentLoc.topic.children.length
          ) {
            rejected = { code: "INVALID_COMMAND", message: "外框覆盖的子主题范围无效。" };
            break;
          }
        }
        const bStyle: NonNullable<typeof cmd.boundary.style> = {};
        if (cmd.boundary.style?.fillColor) bStyle.fillColor = normalizeHexColor(cmd.boundary.style.fillColor);
        if (cmd.boundary.style?.strokeColor) bStyle.strokeColor = normalizeHexColor(cmd.boundary.style.strokeColor);
        if (cmd.boundary.style?.badgeColor) bStyle.badgeColor = normalizeHexColor(cmd.boundary.style.badgeColor);
        const { style: _oldBStyle, ...restBoundary } = cmd.boundary;
        const normalized = Object.keys(bStyle).length > 0 ? { ...restBoundary, style: bStyle } : restBoundary;
        if (idx >= 0) sheet.boundaries[idx] = normalized;
        else sheet.boundaries.push(normalized);
        break;
      }
      case "boundary/remove": {
        const idx = sheet.boundaries.findIndex((b) => b.id === cmd.boundaryId);
        if (idx >= 0) {
          sheet.boundaries.splice(idx, 1);
          appendDeletedIds(draft, [cmd.boundaryId]);
        }
        break;
      }
      case "summary/upsert": {
        const idx = sheet.summaries.findIndex((s) => s.id === cmd.summary.id);
        const parentLoc = findTopicLocation(sheet, cmd.summary.parentId);
        if (
          !parentLoc ||
          !Number.isInteger(cmd.summary.startIndex) ||
          !Number.isInteger(cmd.summary.endIndex) ||
          cmd.summary.startIndex < 0 ||
          cmd.summary.endIndex < cmd.summary.startIndex ||
          cmd.summary.endIndex >= parentLoc.topic.children.length
        ) {
          rejected = { code: "SUMMARY_RANGE_BROKEN", message: "概要覆盖的子主题范围无效。" };
          break;
        }
        if (idx < 0) {
          const sumIds: string[] = [cmd.summary.id];
          const walkSum = (t: MindmapTopic) => {
            sumIds.push(t.id);
            if (t.callout) sumIds.push(t.callout.id);
            for (const c of t.children) walkSum(c);
          };
          walkSum(cmd.summary.topic);
          const idErr = validateNewIds(doc, sumIds, workingEntityIds);
          if (idErr) {
            rejected = idErr;
            break;
          }
          for (const id of sumIds) addedEntityIds.push(id);
          sheet.summaries.push(cmd.summary);
        } else {
          const oldSumIds = new Set<string>();
          collectSubtreeIds(sheet.summaries[idx].topic, oldSumIds);
          const newSumIdsList: string[] = [];
          const walkSum = (t: MindmapTopic) => {
            newSumIdsList.push(t.id);
            if (t.callout) newSumIdsList.push(t.callout.id);
            for (const c of t.children) walkSum(c);
          };
          walkSum(cmd.summary.topic);
          const seen = new Set<string>([cmd.summary.id]);
          const brandNewIds: string[] = [];
          for (const id of newSumIdsList) {
            if (!isValidEntityId(id)) {
              rejected = { code: "INVALID_COMMAND", message: `无效的节点或元素 ID："${String(id)}"` };
              break;
            }
            if (seen.has(id)) {
              rejected = { code: "INVALID_COMMAND", message: `ID 冲突或已删除不可复用："${id}"` };
              break;
            }
            seen.add(id);
            if (!oldSumIds.has(id)) brandNewIds.push(id);
          }
          if (rejected) break;
          if (brandNewIds.length > 0) {
            const idErr = validateNewIds(doc, brandNewIds, workingEntityIds);
            if (idErr) {
              rejected = idErr;
              break;
            }
            for (const id of brandNewIds) addedEntityIds.push(id);
          }
          const vanishedIds = new Set<string>();
          for (const id of oldSumIds) {
            if (!seen.has(id)) vanishedIds.add(id);
          }
          rebuildEntityIdsCache = true;
          sheet.summaries[idx] = cmd.summary;
          if (vanishedIds.size > 0) {
            cascadeCleanup(draft, sheet, vanishedIds);
            gcUnreferencedAssets(draft);
          }
        }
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
        if (idx < 0) {
          const idErr = validateNewIds(doc, [cmd.relationship.id], workingEntityIds);
          if (idErr) {
            rejected = idErr;
            break;
          }
          addedEntityIds.push(cmd.relationship.id);
        }
        if (!findTopicLocation(sheet, cmd.relationship.fromId) || !findTopicLocation(sheet, cmd.relationship.toId)) {
          rejected = { code: "INVALID_COMMAND", message: "关联线的起点或终点主题不存在。" };
          break;
        }
        const {
          control1Offset: c1,
          control2Offset: c2,
          style: relStyle,
          ...restRel
        } = cmd.relationship;
        const normRelStyle = relStyle
          ? (() => {
              const { strokeColor, ...restStyle } = relStyle;
              return strokeColor
                ? { ...restStyle, strokeColor: normalizeHexColor(strokeColor) }
                : restStyle;
            })()
          : undefined;
        const rel = {
          ...restRel,
          ...(c1 ? { control1Offset: { dx: quantizeCoord(c1.dx), dy: quantizeCoord(c1.dy) } } : {}),
          ...(c2 ? { control2Offset: { dx: quantizeCoord(c2.dx), dy: quantizeCoord(c2.dy) } } : {}),
          ...(normRelStyle && Object.keys(normRelStyle).length > 0 ? { style: normRelStyle } : {}),
        };
        if (idx >= 0) sheet.relationships[idx] = rel;
        else sheet.relationships.push(rel);
        break;
      }
      case "relationship/remove": {
        const idx = sheet.relationships.findIndex((r) => r.id === cmd.relationshipId);
        if (idx >= 0) {
          sheet.relationships.splice(idx, 1);
          appendDeletedIds(draft, [cmd.relationshipId]);
        }
        break;
      }
    }
  });

  if (rejected) {
    return { nextDoc: doc, patches: [], inversePatches: [], dirtyTopicIds: new Set(), rejected };
  }

  if (nextDoc !== doc) {
    if (workingEntityIds) {
      if (rebuildEntityIdsCache) {
        const freshIds = collectAllDocEntityIds(nextDoc);
        workingEntityIds.clear();
        for (const id of freshIds) workingEntityIds.add(id);
      } else {
        for (const id of removedEntityIds) workingEntityIds.delete(id);
        for (const id of addedEntityIds) workingEntityIds.add(id);
      }
    } else if (!rebuildEntityIdsCache) {
      const prevIds = docEntityIdsCache.get(doc);
      if (prevIds) {
        if (addedEntityIds.length > 0 || removedEntityIds.length > 0) {
          const nextIds = new Set(prevIds);
          for (const id of removedEntityIds) nextIds.delete(id);
          for (const id of addedEntityIds) nextIds.add(id);
          docEntityIdsCache.set(nextDoc, nextIds);
        } else {
          docEntityIdsCache.set(nextDoc, prevIds);
        }
      }
    }
  }

  return { nextDoc, patches, inversePatches, dirtyTopicIds };
}
