import {
  collectAllTopics,
  createRichText,
  createTopic,
  findTopicLocation,
  generateId,
  illustrationFromEmoji,
  isSafeExternalAssetUrl,
  richTextToPlainText,
  type InlineAsset,
  type MindmapCommand,
  type MindmapTask,
  type MindmapTopic,
  type SyncAdapter,
  type TopicCitation,
  type TopicProperty,
  type TopicProvenance,
} from "@loomind/core";
import { AI_LIMITS, coerceTaskPriority, isValidStructure } from "./protocol.js";
import type {
  AiStreamBoundary,
  AiStreamRelationship,
  AiStreamSummary,
  AiTopicImage,
  AiTopicNode,
  AiTopicTaskInput,
  DeepPartial,
} from "./schema.js";

export interface ReconcileOptions {
  coalesceKey?: string;
  coalesceWindowMs?: number | null;
  maxNodes?: number;
  maxDepth?: number;
  maxChildrenPerNode?: number;
  /** When true (final post-stream Stage 3 repair pass), clear stale fields removed during repair. */
  pruneRemoved?: boolean;
}

export interface ReconcileBranchSummary {
  topicId: string;
  title: string;
  childCount: number;
}

export interface ReconcileResult {
  addedNodes: number;
  updatedNodes: number;
  branches: ReconcileBranchSummary[];
  pathToTopicId: Map<string, string>;
}

const VALID_MARKER_RE = /^[a-z]+:[a-z0-9_-]{1,20}$/;

function inferExternalImageMimeType(url: string): InlineAsset["mimeType"] {
  const lower = url.toLowerCase();
  if (/\.png(?:$|[?#])/.test(lower)) return "image/png";
  if (/\.webp(?:$|[?#])/.test(lower)) return "image/webp";
  return "image/jpeg";
}

function stableShortHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function buildExternalImageAttachment(
  image: DeepPartial<AiTopicImage> | undefined,
): { image: NonNullable<MindmapTopic["image"]>; asset: InlineAsset } | null {
  const url = typeof image?.url === "string" ? image.url.trim() : "";
  if (!url || !/^https:\/\//i.test(url) || !isSafeExternalAssetUrl(url)) {
    return null;
  }
  const rawSourceUrl = typeof image?.sourceUrl === "string" ? image.sourceUrl.trim() : "";
  const sourceUrl =
    rawSourceUrl &&
    rawSourceUrl.length <= 1024 &&
    /^https?:\/\//i.test(rawSourceUrl) &&
    isSafeExternalAssetUrl(rawSourceUrl)
      ? rawSourceUrl
      : undefined;
  const rawAlt = typeof image?.alt === "string" ? image.alt.replace(/\s+/g, " ").trim() : "";
  const alt = rawAlt ? rawAlt.slice(0, 160) : undefined;
  const hash = stableShortHash(url);
  const resourceId = `img-web-${hash}`;
  const pos = image?.pos === "left" || image?.pos === "right" ? image.pos : "top";
  const width = pos === "top" ? 200 : 140;
  const height = pos === "top" ? 120 : 96;
  return {
    image: { resourceId, width, height, pos },
    asset: {
      resourceId,
      mimeType: inferExternalImageMimeType(url),
      width,
      height,
      sha256: hash,
      dataBase64: "",
      externalUrl: url,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(alt ? { alt } : {}),
    },
  };
}

function buildSafeCalloutId(nodeId: string, usedIds: Set<string>): string {
  const candidate = `${nodeId}-callout`;
  if (candidate.length <= 64 && !usedIds.has(candidate)) {
    usedIds.add(candidate);
    return candidate;
  }
  // Keep deterministic prefix within 64 chars if possible, falling back to generateId
  const prefix = nodeId.slice(0, 55).replace(/[^A-Za-z0-9._:-]/g, "");
  const trimmed = prefix ? `${prefix}-co` : "";
  if (trimmed.length > 0 && trimmed.length <= 64 && /^[A-Za-z0-9]/.test(trimmed) && !usedIds.has(trimmed)) {
    usedIds.add(trimmed);
    return trimmed;
  }
  const fresh = generateId("co", usedIds);
  usedIds.add(fresh);
  return fresh;
}

function normalizeTaskInput(input: AiTopicTaskInput | DeepPartial<AiTopicTaskInput> | undefined): MindmapTask | null {
  if (!input) return null;
  if (typeof input === "string") {
    if (input === "todo" || input === "in_progress" || input === "done" || input === "blocked") {
      return { status: input };
    }
    return null;
  }
  if (typeof input === "object" && input.status) {
    const status = input.status;
    if (status !== "todo" && status !== "in_progress" && status !== "done" && status !== "blocked") {
      return null;
    }
    const coercedPriority = coerceTaskPriority(input.priority);
    return {
      status,
      ...(coercedPriority !== undefined ? { priority: coercedPriority } : {}),
      ...(typeof input.owner === "string" && input.owner.trim() ? { owner: input.owner.trim().slice(0, 80) } : {}),
      ...(typeof input.startDate === "string" && input.startDate.trim() ? { startDate: input.startDate.trim().slice(0, 32) } : {}),
      ...(typeof input.dueDate === "string" && input.dueDate.trim() ? { dueDate: input.dueDate.trim().slice(0, 32) } : {}),
      ...(typeof input.progress === "number" && Number.isFinite(input.progress)
        ? { progress: Math.max(0, Math.min(100, Math.round(input.progress))) }
        : {}),
    };
  }
  return null;
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a) return b.length === 0;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameTask(a: MindmapTask | undefined, b: MindmapTask): boolean {
  if (!a) return false;
  return (
    a.status === b.status &&
    a.priority === b.priority &&
    a.owner === b.owner &&
    a.startDate === b.startDate &&
    a.dueDate === b.dueDate &&
    a.progress === b.progress
  );
}

function sameProperties(a: readonly TopicProperty[] | undefined, b: readonly TopicProperty[]): boolean {
  if (!a) return b.length === 0;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].key !== b[i].key || a[i].value !== b[i].value || a[i].kind !== b[i].kind) return false;
  }
  return true;
}

function sameCitations(a: readonly TopicCitation[] | undefined, b: readonly TopicCitation[] | undefined): boolean {
  const la = a?.length ?? 0;
  const lb = b?.length ?? 0;
  if (la !== lb) return false;
  if (la === 0) return true;
  for (let i = 0; i < la; i++) {
    const ca = a![i];
    const cb = b![i];
    if (
      ca.id !== cb.id ||
      ca.sourceName !== cb.sourceName ||
      ca.sourceKind !== cb.sourceKind ||
      ca.locator !== cb.locator ||
      ca.quote !== cb.quote ||
      ca.url !== cb.url ||
      ca.page !== cb.page ||
      ca.paragraph !== cb.paragraph ||
      ca.firstLine !== cb.firstLine ||
      ca.lastLine !== cb.lastLine
    ) {
      return false;
    }
  }
  return true;
}

function sameProvenance(a: TopicProvenance | undefined, b: TopicProvenance | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.origin === b.origin && sameCitations(a.citations, b.citations);
}

/**
 * Reconciles a streaming partial AI tree against the live document via
 * deterministic path IDs (e.g. `ai-0-1-2`), emitting a single batched command
 * per frame (avoiding O(N²) document scans and per-node Immer clones) while
 * applying and cleanly reconciling full rich semantics (markers, notes,
 * callouts, properties, edgeLabels, tasks, provenance/citations).
 */
export function reconcileStreamingTree(
  adapter: SyncAdapter,
  sheetId: string,
  targetRootId: string,
  partialRoot: DeepPartial<AiTopicNode> | undefined,
  idPrefix = "ai",
  options?: ReconcileOptions,
): ReconcileResult {
  const pathToTopicId = new Map<string, string>();
  const empty: ReconcileResult = { addedNodes: 0, updatedNodes: 0, branches: [], pathToTopicId };
  if (!partialRoot) return empty;

  const doc = adapter.getDocument();
  const sheet = doc.sheets.find((s) => s.id === sheetId);
  if (!sheet) return empty;

  // Build O(N) topic lookup map ONCE per reconciliation frame instead of O(N²) findTopicLocation scans
  const existingTopics = collectAllTopics(sheet);
  const usedIds = new Set<string>(doc.deletedIds);
  for (const t of existingTopics.values()) {
    usedIds.add(t.id);
    if (t.callout) usedIds.add(t.callout.id);
  }

  const coalesceKey = options?.coalesceKey ?? `ai-stream:${idPrefix}`;
  const cmdOpts = {
    coalesceKey,
    ...(options?.coalesceWindowMs !== undefined ? { coalesceWindowMs: options.coalesceWindowMs } : {}),
  };
  const maxNodes = options?.maxNodes ?? AI_LIMITS.MAX_NODES;
  const maxDepth = options?.maxDepth ?? AI_LIMITS.MAX_DEPTH;
  const maxChildren = options?.maxChildrenPerNode ?? AI_LIMITS.MAX_CHILDREN_PER_NODE;
  let visited = 0;
  let addedNodes = 0;
  let updatedNodes = 0;
  const branches: ReconcileBranchSummary[] = [];
  const commands: MindmapCommand[] = [];

  const countSubtree = (node: DeepPartial<AiTopicNode> | undefined): number => {
    if (!node?.children?.length) return 0;
    let total = 0;
    for (const c of node.children) {
      if (!c) continue;
      total += 1 + countSubtree(c);
    }
    return total;
  };

  const walk = (
    node: DeepPartial<AiTopicNode> | undefined,
    nodeId: string,
    parentId: string | null,
    path: string,
    depth: number,
  ) => {
    if (!node || visited >= maxNodes || depth > maxDepth) return;
    visited += 1;

    const existingTopic: MindmapTopic | undefined = existingTopics.get(nodeId);
    const titleStr = node.title?.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS);
    const renamed = existingTopic && titleStr && richTextToPlainText(existingTopic.title) !== titleStr;
    let topicExists = Boolean(existingTopic);

    if (!existingTopic && parentId) {
      if (!titleStr) return;
      commands.push({
        type: "topic/addChild",
        sheetId,
        parentId,
        newId: nodeId,
        title: createRichText(titleStr),
      });
      addedNodes += 1;
      topicExists = true;
    } else if (renamed && titleStr) {
      commands.push({
        type: "topic/setTitle",
        sheetId,
        topicId: nodeId,
        title: createRichText(titleStr),
      });
      updatedNodes += 1;
    }

    pathToTopicId.set(path, nodeId);

    if (depth === 1 && titleStr) {
      branches.push({
        topicId: nodeId,
        title: titleStr,
        childCount: countSubtree(node),
      });
    }

    if (topicExists) {
      const topic = existingTopic;

      const pruneRemoved = Boolean(options?.pruneRemoved);

      if (depth <= 1) {
        const illustrationHint = illustrationFromEmoji(node.illustrationHint);
        const previous = renamed ? undefined : topic?.illustrationHint;
        if ((illustrationHint || pruneRemoved) && previous !== illustrationHint) {
          commands.push({ type: "topic/setIllustrationHint", sheetId, topicId: nodeId, illustrationHint });
          if (topic) updatedNodes += 1;
        }
      }

      if (node.subtitle) {
        const cleanSub = node.subtitle.trim().slice(0, AI_LIMITS.MAX_SUBTITLE_CHARS);
        if (cleanSub && topic?.subtitle !== cleanSub) {
          commands.push({ type: "topic/setSubtitle", sheetId, topicId: nodeId, subtitle: cleanSub });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (pruneRemoved && topic?.subtitle) {
        commands.push({ type: "topic/setSubtitle", sheetId, topicId: nodeId, subtitle: "" });
        updatedNodes += 1;
      }

      if (depth >= 1 && isValidStructure(node.structure) && topic?.structure !== node.structure) {
        commands.push({ type: "topic/setStructure", sheetId, topicId: nodeId, structure: node.structure });
        if (existingTopic) updatedNodes += 1;
      }

      const normalizedTask = normalizeTaskInput(node.task);
      if (normalizedTask && !sameTask(topic?.task, normalizedTask)) {
        commands.push({ type: "topic/setTask", sheetId, topicId: nodeId, task: normalizedTask });
        if (existingTopic) updatedNodes += 1;
      }

      if (node.labels && node.labels.length > 0) {
        const clean = node.labels
          .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
          .map((l) => l.trim().slice(0, AI_LIMITS.MAX_LABEL_CHARS))
          .slice(0, AI_LIMITS.MAX_LABELS);
        if (clean.length > 0 && !sameStringArray(topic?.labels, clean)) {
          commands.push({ type: "topic/setLabels", sheetId, topicId: nodeId, labels: clean });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (pruneRemoved && topic?.labels?.length) {
        commands.push({ type: "topic/setLabels", sheetId, topicId: nodeId, labels: [] });
        updatedNodes += 1;
      }

      const existingHasMarkers = Boolean(topic?.markers && topic.markers.length > 0);
      if (Array.isArray(node.markers) || existingHasMarkers) {
        const desiredMarkers: string[] = [];
        const desiredByGroup = new Map<string, string>();
        for (const marker of node.markers ?? []) {
          if (typeof marker !== "string") continue;
          const cleanMarker = marker.trim();
          if (!cleanMarker || !VALID_MARKER_RE.test(cleanMarker)) continue;
          const [group] = cleanMarker.split(":");
          desiredByGroup.set(group, cleanMarker);
        }
        for (const m of desiredByGroup.values()) desiredMarkers.push(m);
        const desiredSet = new Set(desiredMarkers);
        const currentList = topic?.markers ?? [];
        const currentSet = new Set(currentList);
        // Remove markers that are no longer desired (and whose group isn't being replaced by a new marker in that group)
        for (const existing of currentList) {
          if (!desiredSet.has(existing)) {
            const [group] = existing.split(":");
            if (!desiredByGroup.has(group)) {
              commands.push({ type: "topic/toggleMarker", sheetId, topicId: nodeId, marker: existing });
            }
          }
        }
        // Add or update desired markers
        for (const cleanMarker of desiredMarkers) {
          if (!currentSet.has(cleanMarker)) {
            commands.push({ type: "topic/toggleMarker", sheetId, topicId: nodeId, marker: cleanMarker });
          }
        }
      }

      if (typeof node.note === "string" && node.note.trim()) {
        const cleanNote = node.note.trim().slice(0, AI_LIMITS.MAX_NOTE_CHARS);
        if (topic?.note?.text !== cleanNote) {
          commands.push({ type: "topic/setNote", sheetId, topicId: nodeId, text: cleanNote });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (pruneRemoved && topic?.note?.text) {
        commands.push({ type: "topic/setNote", sheetId, topicId: nodeId, text: "" });
        updatedNodes += 1;
      }

      if (typeof node.callout === "string" && node.callout.trim()) {
        const cleanCallout = node.callout.trim().slice(0, AI_LIMITS.MAX_CALLOUT_CHARS);
        const existingCallout = topic?.callout ? richTextToPlainText(topic.callout.title) : "";
        if (existingCallout !== cleanCallout) {
          const calloutId = topic?.callout?.id ?? buildSafeCalloutId(nodeId, usedIds);
          commands.push({
            type: "topic/setCallout",
            sheetId,
            topicId: nodeId,
            callout: {
              id: calloutId,
              title: createRichText(cleanCallout),
            },
          });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (pruneRemoved && topic?.callout) {
        commands.push({ type: "topic/setCallout", sheetId, topicId: nodeId, callout: null });
        updatedNodes += 1;
      }

      if (typeof node.edgeLabel === "string" && node.edgeLabel.trim()) {
        const cleanEdge = node.edgeLabel.trim().slice(0, AI_LIMITS.MAX_EDGE_LABEL_CHARS);
        if (topic?.edgeLabel !== cleanEdge) {
          commands.push({ type: "topic/setEdgeLabel", sheetId, topicId: nodeId, edgeLabel: cleanEdge });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (pruneRemoved && topic?.edgeLabel) {
        commands.push({ type: "topic/setEdgeLabel", sheetId, topicId: nodeId, edgeLabel: null });
        updatedNodes += 1;
      }

      if (Array.isArray(node.properties) && node.properties.length > 0) {
        const cleanProps: TopicProperty[] = node.properties
          .filter((p): p is NonNullable<typeof p> & { key: string; value: string } =>
            Boolean(p && typeof p.key === "string" && p.key.trim().length > 0 && typeof p.value === "string"),
          )
          .slice(0, AI_LIMITS.MAX_PROPERTIES)
          .map((p) => ({
            key: p.key.trim().slice(0, 40),
            value: p.value.trim().slice(0, 120),
            ...(p.kind ? { kind: p.kind } : {}),
          }));
        if (cleanProps.length > 0 && !sameProperties(topic?.properties, cleanProps)) {
          commands.push({ type: "topic/setProperties", sheetId, topicId: nodeId, properties: cleanProps });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (pruneRemoved && topic?.properties?.length) {
        commands.push({ type: "topic/setProperties", sheetId, topicId: nodeId, properties: [] });
        updatedNodes += 1;
      }

      const imageAttachment = buildExternalImageAttachment(node.image);
      if (imageAttachment) {
        const currentAsset = topic?.image?.resourceId ? doc.assets[topic.image.resourceId] : undefined;
        if (
          topic?.image?.resourceId !== imageAttachment.image.resourceId ||
          currentAsset?.externalUrl !== imageAttachment.asset.externalUrl ||
          currentAsset?.sourceUrl !== imageAttachment.asset.sourceUrl ||
          currentAsset?.alt !== imageAttachment.asset.alt
        ) {
          commands.push({
            type: "topic/setImage",
            sheetId,
            topicId: nodeId,
            image: imageAttachment.image,
            asset: imageAttachment.asset,
          });
          if (existingTopic) updatedNodes += 1;
        }
      } else if (topic?.image?.resourceId?.startsWith("img-web-") && node.image === undefined) {
        // Clear previously streamed external image if Stage 3 quality repair stripped an unverified URL.
        commands.push({ type: "topic/setImage", sheetId, topicId: nodeId, image: undefined });
        if (existingTopic) updatedNodes += 1;
      }

      // Reconcile provenance & citations — including clearing previously applied citations
      // when Stage 3 quality repair strips fabricated citations (even if `node.origin` was omitted).
      const hasExplicitProvenance = Boolean(node.origin) || Array.isArray(node.citations);
      const existingHasCitations = Boolean(topic?.provenance?.citations && topic.provenance.citations.length > 0);
      if (hasExplicitProvenance || existingHasCitations) {
        const validCitations: TopicCitation[] | undefined = Array.isArray(node.citations)
          ? node.citations
              .filter((c): c is NonNullable<typeof c> & { id: string; sourceName: string; sourceKind: "pdf" | "web" | "text" | "search" } =>
                Boolean(c && typeof c.id === "string" && typeof c.sourceName === "string" && c.sourceName.trim().length > 0),
              )
              .slice(0, 12)
              .map((c) => ({
                id: c.id,
                sourceName: c.sourceName,
                sourceKind: c.sourceKind ?? "text",
                ...(c.locator ? { locator: c.locator } : {}),
                ...(c.quote ? { quote: c.quote } : {}),
                ...(c.url ? { url: c.url } : {}),
                ...(typeof c.page === "number" ? { page: c.page } : {}),
                ...(typeof c.paragraph === "number" ? { paragraph: c.paragraph } : {}),
                ...(typeof c.firstLine === "number" ? { firstLine: c.firstLine } : {}),
                ...(typeof c.lastLine === "number" ? { lastLine: c.lastLine } : {}),
              }))
          : undefined;
        const nextOrigin =
          node.origin === "source" || node.origin === "human" || node.origin === "ai"
            ? node.origin
            : validCitations?.length
              ? "source"
              : "ai";
        const provenance: TopicProvenance = {
          origin: nextOrigin,
          ...(validCitations && validCitations.length > 0 ? { citations: validCitations } : {}),
        };
        if (!sameProvenance(topic?.provenance, provenance)) {
          commands.push({ type: "topic/setProvenance", sheetId, topicId: nodeId, provenance });
          if (existingTopic && !hasExplicitProvenance) updatedNodes += 1;
        }
      }
    }

    const children = (node.children ?? []).slice(0, maxChildren);
    for (let i = 0; i < children.length; i++) {
      if (visited >= maxNodes) break;
      const child = children[i];
      if (!child) continue;
      const childPath = `${path}-${i}`;
      const childId = `${idPrefix}-${childPath}`;
      walk(child, childId, nodeId, childPath, depth + 1);
    }
  };

  walk(partialRoot, targetRootId, null, "0", 0);

  if (commands.length === 1) {
    adapter.applyCommand(commands[0], cmdOpts);
  } else if (commands.length > 1) {
    adapter.applyCommand({ type: "batch", commands }, cmdOpts);
  }

  return { addedNodes, updatedNodes, branches, pathToTopicId };
}

/**
 * Resolves deterministic path references (`"0-1"`, `"0-2-0"`) into live topic IDs
 * and applies top-level summaries, boundaries, and relationships at the end of a
 * `generate_map` stream.
 */
export function applyStreamingDecorations(
  adapter: SyncAdapter,
  sheetId: string,
  pathToTopicId: ReadonlyMap<string, string>,
  decorations: {
    summaries?: ReadonlyArray<DeepPartial<AiStreamSummary> | undefined>;
    boundaries?: ReadonlyArray<DeepPartial<AiStreamBoundary> | undefined>;
    relationships?: ReadonlyArray<DeepPartial<AiStreamRelationship> | undefined>;
  },
  options?: { coalesceKey?: string; coalesceWindowMs?: number | null; maxRelationships?: number },
): number {
  let applied = 0;
  const cmdOpts = {
    ...(options?.coalesceKey ? { coalesceKey: options.coalesceKey } : {}),
    ...(options?.coalesceWindowMs !== undefined ? { coalesceWindowMs: options.coalesceWindowMs } : {}),
  };

  const doc = adapter.getDocument();
  const sheet = doc.sheets.find((s) => s.id === sheetId);
  if (!sheet) return 0;
  const deletedSet = new Set(doc.deletedIds);
  const commands: MindmapCommand[] = [];

  if (Array.isArray(decorations.summaries)) {
    const seenSummaryKeys = new Set<string>();
    for (const raw of decorations.summaries.slice(0, 12)) {
      if (!raw?.parentPath || !raw.title?.trim()) continue;
      const parentId = pathToTopicId.get(raw.parentPath.trim());
      if (!parentId) continue;
      const loc = findTopicLocation(sheet, parentId);
      if (!loc || loc.topic.children.length === 0) continue;
      const maxIdx = loc.topic.children.length - 1;
      const startIndex = Math.max(0, Math.min(maxIdx, raw.startIndex ?? 0));
      const endIndex = Math.max(startIndex, Math.min(maxIdx, raw.endIndex ?? maxIdx));
      const sumKey = `${parentId}:${startIndex}:${endIndex}`;
      if (seenSummaryKeys.has(sumKey)) continue;
      seenSummaryKeys.add(sumKey);
      const sumId = generateId("sum", deletedSet);
      deletedSet.add(sumId);
      const sumTopicId = generateId("sumt", deletedSet);
      deletedSet.add(sumTopicId);
      commands.push({
        type: "summary/upsert",
        sheetId,
        summary: {
          id: sumId,
          parentId,
          startIndex,
          endIndex,
          brace: raw.brace ?? "curly",
          topic: createTopic(sumTopicId, raw.title.trim().slice(0, AI_LIMITS.MAX_TITLE_CHARS), {
            ...(raw.note?.trim()
              ? { note: { format: "markdown", text: raw.note.trim().slice(0, 2000) } }
              : {}),
          }),
        },
      });
      applied += 1;
    }
  }

  if (Array.isArray(decorations.boundaries)) {
    const seenBoundaryTargets = new Set<string>();
    for (const raw of decorations.boundaries.slice(0, 12)) {
      if (!raw?.targetPath) continue;
      const targetId = pathToTopicId.get(raw.targetPath.trim());
      if (!targetId || seenBoundaryTargets.has(targetId)) continue;
      seenBoundaryTargets.add(targetId);
      if (!findTopicLocation(sheet, targetId)) continue;
      const bndId = generateId("bnd", deletedSet);
      deletedSet.add(bndId);
      commands.push({
        type: "boundary/upsert",
        sheetId,
        boundary: {
          id: bndId,
          target: { kind: "subtree", topicId: targetId },
          shape: raw.shape ?? "rounded",
          ...(raw.title?.trim() ? { title: raw.title.trim().slice(0, 60) } : {}),
        },
      });
      applied += 1;
    }
  }

  if (Array.isArray(decorations.relationships)) {
    const maxRels = Math.max(0, Math.min(20, options?.maxRelationships ?? 8));
    const seenPairs = new Set<string>();
    for (const raw of decorations.relationships.slice(0, maxRels)) {
      if (!raw?.fromPath || !raw.toPath) continue;
      const fromId = pathToTopicId.get(raw.fromPath.trim());
      const toId = pathToTopicId.get(raw.toPath.trim());
      if (!fromId || !toId || fromId === toId) continue;
      const pairKey = `${fromId}->${toId}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      if (!findTopicLocation(sheet, fromId) || !findTopicLocation(sheet, toId)) {
        continue;
      }
      const relId = generateId("rel", deletedSet);
      deletedSet.add(relId);
      const trimmedTitle = raw.title?.trim();
      const conciseTitle = trimmedTitle
        ? trimmedTitle.length > 24
          ? `${trimmedTitle.slice(0, 22).trimEnd()}…`
          : trimmedTitle
        : undefined;
      commands.push({
        type: "relationship/upsert",
        sheetId,
        relationship: {
          id: relId,
          fromId,
          toId,
          ...(conciseTitle ? { title: conciseTitle } : {}),
          ...(raw.semanticKind ? { semanticKind: raw.semanticKind } : {}),
          ...(raw.arrow ? { arrow: raw.arrow } : {}),
        },
      });
      applied += 1;
    }
  }

  if (commands.length === 1) {
    adapter.applyCommand(commands[0], cmdOpts);
  } else if (commands.length > 1) {
    adapter.applyCommand({ type: "batch", commands }, cmdOpts);
  }

  return applied;
}
