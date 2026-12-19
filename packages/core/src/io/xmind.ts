/**
 * XMind (.xmind) import/export codec.
 *
 * Compatibility boundary:
 * 1. Native XMind fields first (`structureClass`, per-parent `summaries`/`children.summary`,
 *    `notes`, `labels`, `markers`, `children.detached`, `children.callout`, `relationships`, multi-sheet).
 * 2. Versioned `loomind:v1` extension namespace for Loomind-specific properties that XMind native JSON
 *    cannot losslessly represent (e.g., `spacing`, `task`, summary `brace`, `subtree` boundaries).
 * 3. Fidelity is guaranteed for Loomind self export <-> import on declared fields only; lossless
 *    preservation after editing in third-party XMind clients is not claimed, and native XMind desktop
 *    client compatibility is unverified.
 * 4. Every imported document passes `MindmapDocumentSchema.safeParse` and `validateDocumentInvariants`.
 */
import { strFromU8, strToU8, Unzip, UnzipInflate, UnzipPassThrough, zipSync } from "fflate";
import { getLocale, isChineseLocale, type Locale } from "../i18n.js";
import {
  createDocument,
  createRichText,
  createSheet,
  createTopic,
  generateId,
  richTextToPlainText,
  type InlineAsset,
  type MindmapBoundary,
  type MindmapDocument,
  type MindmapRelationship,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapSummary,
  type MindmapTask,
  type MindmapTopic,
  type SheetIntentProfile,
  type TopicProperty,
  type TopicProvenance,
  type TopicStyleOverride,
} from "../model/document.js";
import { MAX_DOCUMENT_TOPICS, MAX_SHEETS_PER_DOCUMENT, MAX_TOPIC_DEPTH, validateDocumentInvariants } from "../model/invariants.js";
import {
  IllustrationChoiceSchema,
  IllustrationHintSchema,
  MindmapBoundarySchema,
  MindmapRelationshipSchema,
  MindmapStructureSchema,
  MindmapTaskSchema,
  MindmapThemeConfigSchema,
  MindmapTopicSchema,
  PitchStorylineSchema,
  safeParseMindmapDocument,
  SheetIntentProfileSchema,
  TopicPropertySchema,
  TopicProvenanceSchema,
  TopicStyleOverrideSchema,
} from "../model/schema.js";
import { isSafeExternalAssetUrl } from "../model/svg-safety.js";
import { PitchDeckV2Schema, type SlideBlock } from "../pitch/schema.js";
import { imageReader, imageWriter, readTitle, titleRuns, type XMindImage } from "./xmind-content.js";
import { readSheetAppearance, readTopicAppearance, writeSheetAppearance, writeTopicAppearance, type XMindStyle, type XMindTheme } from "./xmind-appearance.js";

const LOOMIND_EXT_PROVIDER = "loomind:v1";
const ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

interface XMindExtension {
  provider: string;
  content: Record<string, unknown> | Array<{ name: string; content: string }>;
}

interface XMindTopicJson {
  class?: string;
  id: string;
  title: string;
  attributedTitle?: ReturnType<typeof titleRuns>;
  image?: XMindImage;
  structureClass?: string;
  style?: XMindStyle;
  notes?: { plain?: { content?: string } };
  labels?: string[];
  markers?: Array<{ markerId: string }>;
  children?: {
    attached?: XMindTopicJson[];
    detached?: XMindTopicJson[];
    summary?: XMindTopicJson[];
    callout?: XMindTopicJson[];
  };
  position?: { x: number; y: number };
  summaries?: Array<{ id: string; range: string; topicId: string; brace?: MindmapSummary["brace"] }>;
  boundaries?: Array<{ id: string; range: string; title?: string }>;
  extensions?: XMindExtension[];
}

interface XMindSheetJson {
  id: string;
  title: string;
  rootTopic: XMindTopicJson;
  theme?: XMindTheme;
  style?: XMindStyle;
  relationships?: Array<{ id: string; end1Id: string; end2Id: string; title?: string }>;
  extensions?: XMindExtension[];
}

function toStructureClass(structure: MindmapStructure, direction: MindmapSheet["direction"]): string {
  switch (structure) {
    case "mindmap":
      return "org.xmind.ui.map.unbalanced";
    case "logic":
      return direction === "rightLeft" ? "org.xmind.ui.logic.left" : "org.xmind.ui.logic.right";
    case "org":
      return direction === "bottomUp" ? "org.xmind.ui.org-chart.up" : "org.xmind.ui.org-chart.down";
    case "brace":
      return direction === "rightLeft" ? "org.xmind.ui.brace.left" : "org.xmind.ui.brace.right";
    case "indented":
      return "org.xmind.ui.tree.right";
    case "timeline":
      return "org.xmind.ui.timeline.horizontal";
    case "fishbone":
      return "org.xmind.ui.fishbone.leftHeaded";
    case "treeTable":
      return "org.xmind.ui.treetable.toptitle";
    case "matrix":
      return "org.xmind.ui.matrix.row";
  }
}

function fromStructureClass(
  structureClass?: string,
): { structure?: MindmapStructure; direction?: MindmapSheet["direction"] } {
  if (!structureClass) return {};
  if (structureClass.includes("logic.left")) return { structure: "logic", direction: "rightLeft" };
  if (structureClass.includes("logic")) return { structure: "logic", direction: "leftRight" };
  if (structureClass.includes("org-chart.up")) return { structure: "org", direction: "bottomUp" };
  if (structureClass.includes("org-chart")) return { structure: "org", direction: "topDown" };
  if (structureClass.includes("brace.left")) return { structure: "brace", direction: "rightLeft" };
  if (structureClass.includes("brace")) return { structure: "brace", direction: "leftRight" };
  if (structureClass.includes("treetable")) return { structure: "treeTable", direction: "topDown" };
  if (structureClass.includes("tree")) return { structure: "indented", direction: "leftRight" };
  if (structureClass.includes("timeline")) return { structure: "timeline", direction: "leftRight" };
  if (structureClass.includes("fishbone")) return { structure: "fishbone", direction: "leftRight" };
  if (structureClass.includes("matrix")) return { structure: "matrix", direction: "topDown" };
  if (structureClass.includes("map")) return { structure: "mindmap", direction: "bilateral" };
  return {};
}

function readObjectExt(extensions?: XMindExtension[], provider = LOOMIND_EXT_PROVIDER): Record<string, unknown> | null {
  if (!Array.isArray(extensions)) return null;
  const content = extensions.find((entry) => entry?.provider === provider)?.content;
  return content && typeof content === "object" && !Array.isArray(content) ? content : null;
}

const UNBALANCED = "org.xmind.ui.map.unbalanced";
const CLOCKWISE = "org.xmind.ui.map.clockwise";

function nativeRightCount(root: XMindTopicJson, length: number): number | undefined {
  if ((root.structureClass !== UNBALANCED && root.structureClass !== CLOCKWISE) || !Array.isArray(root.extensions)) return;
  const content = root.extensions.find((entry) => entry?.provider === UNBALANCED)?.content;
  const count = Array.isArray(content) ? content.find((field) => field?.name === "right-number")?.content : undefined;
  if ((typeof count !== "string" && typeof count !== "number") || !/^\d+$/.test(String(count))) return;
  const right = Number(count);
  return Number.isSafeInteger(right) && right <= length ? right : undefined;
}

function topicToXMind(
  topic: MindmapTopic,
  summariesByParent: Map<string, MindmapSummary[]>,
  rangeBoundariesByParent: Map<string, MindmapBoundary[]>,
  images: ReturnType<typeof imageWriter>,
  isRoot = false,
  sheet?: MindmapSheet,
): XMindTopicJson {
  const attached = topic.children.map((c) =>
    topicToXMind(c, summariesByParent, rangeBoundariesByParent, images),
  );
  const out: XMindTopicJson = {
    class: "topic",
    id: topic.id,
    title: richTextToPlainText(topic.title),
  };

  if (isRoot && sheet) {
    out.structureClass = toStructureClass(sheet.structure, sheet.direction);
    if (sheet.structure === "mindmap" && sheet.direction === "bilateral" && sheet.branchOrder === "clockwise") {
      const count = topic.children.findIndex((child) => child.direction !== "right");
      const right = count === -1 ? topic.children.length : count;
      if (topic.children.length && topic.children.slice(right).every((child) => child.direction === "left")) {
        out.extensions = [{ provider: UNBALANCED, content: [{ name: "right-number", content: String(right) }] }];
      } else out.structureClass = CLOCKWISE;
    }
  }
  if (topic.style || topic.shape) out.style = writeTopicAppearance({ ...topic.style, shape: topic.shape });
  if (topic.note?.text) {
    out.notes = { plain: { content: topic.note.text } };
  }
  if (topic.labels && topic.labels.length > 0) {
    out.labels = topic.labels;
  }
  if (topic.markers && topic.markers.length > 0) {
    out.markers = topic.markers.map((markerId) => ({ markerId }));
  }
  if (topic.floatingPos) {
    out.position = { ...topic.floatingPos };
  }

  const extContent: Record<string, unknown> = {};
  const runs = titleRuns(topic.title);
  if (runs) {
    out.attributedTitle = runs;
    extContent.richTitle = topic.title;
  }
  if (topic.image) {
    const image = images.write(topic.image);
    if (image) {
      out.image = image.native;
      extContent.image = image.meta;
    }
  }
  if (topic.task) extContent.task = topic.task;
  if (topic.subtitle) extContent.subtitle = topic.subtitle;
  if (topic.collapsed) extContent.collapsed = true;
  if (topic.direction) extContent.direction = topic.direction;
  if (!isRoot && topic.structure) extContent.structure = topic.structure;
  if (topic.manualOffset) extContent.manualOffset = topic.manualOffset;
  if (topic.customWidth !== undefined) extContent.customWidth = topic.customWidth;
  if (topic.stickerId) extContent.stickerId = topic.stickerId;
  if (topic.illustrationId) extContent.illustrationId = topic.illustrationId;
  if (topic.illustrationHint) extContent.illustrationHint = topic.illustrationHint;
  if (topic.href) extContent.href = topic.href;
  if (topic.provenance) extContent.provenance = topic.provenance;
  if (topic.properties?.length) extContent.properties = topic.properties;
  if (topic.edgeLabel) extContent.edgeLabel = topic.edgeLabel;
  if (topic.callout?.style) extContent.calloutStyle = topic.callout.style;
  if (Object.keys(extContent).length > 0) {
    (out.extensions ??= []).push({ provider: LOOMIND_EXT_PROVIDER, content: extContent });
  }
  if (topic.equation) (out.extensions ??= []).push({ provider: "org.xmind.ui.mathJax", content: { content: topic.equation.latex } });

  const childrenObj: NonNullable<XMindTopicJson["children"]> = {};
  if (attached.length > 0) childrenObj.attached = attached;
  if (topic.callout) {
    childrenObj.callout = [
      { id: topic.callout.id, title: richTextToPlainText(topic.callout.title) },
    ];
  }
  if (isRoot && sheet && sheet.floatingTopics.length > 0) {
    childrenObj.detached = sheet.floatingTopics.map((f) =>
      topicToXMind(f, summariesByParent, rangeBoundariesByParent, images),
    );
  }

  // Attach summaries onto their ACTUAL parentId topic (root, nested branch, floating, or summary topic)
  const ownSummaries = summariesByParent.get(topic.id) ?? [];
  if (ownSummaries.length > 0) {
    childrenObj.summary = ownSummaries.map((s) =>
      topicToXMind(s.topic, summariesByParent, rangeBoundariesByParent, images),
    );
    out.summaries = ownSummaries.map((s) => ({
      id: s.id,
      range: `(${s.startIndex},${s.endIndex})`,
      topicId: s.topic.id,
      brace: s.brace,
    }));
  }

  const ownBoundaries = rangeBoundariesByParent.get(topic.id) ?? [];
  if (ownBoundaries.length > 0) {
    out.boundaries = ownBoundaries.map((b) => ({
      id: b.id,
      range:
        b.target.kind === "range"
          ? `(${b.target.startIndex},${b.target.endIndex})`
          : "(0,0)",
      title: b.title,
    }));
  }

  if (Object.keys(childrenObj).length > 0) out.children = childrenObj;
  return out;
}

class IdAllocator {
  private used = new Set<string>();
  private map = new Map<string, string>();

  allocate(rawId: unknown, prefix: string): string {
    const rawStr = typeof rawId === "string" ? rawId.trim() : "";
    if (rawStr && ID_REGEX.test(rawStr) && !this.used.has(rawStr)) {
      this.used.add(rawStr);
      this.map.set(rawStr, rawStr);
      return rawStr;
    }
    const sanitized = rawStr
      .replace(/[^A-Za-z0-9._:-]/g, "-")
      .replace(/^[^A-Za-z0-9]+/, "")
      .slice(0, 56);
    let candidate = sanitized && ID_REGEX.test(sanitized) ? sanitized : generateId(prefix, this.used);
    while (this.used.has(candidate)) {
      candidate = generateId(prefix, this.used);
    }
    this.used.add(candidate);
    if (rawStr && !this.map.has(rawStr)) {
      this.map.set(rawStr, candidate);
    }
    return candidate;
  }

  resolve(rawId: unknown): string | null {
    if (typeof rawId !== "string") return null;
    const trimmed = rawId.trim();
    return this.map.get(trimmed) ?? (this.used.has(trimmed) ? trimmed : null);
  }
}

function parseTaskFromRaw(raw: XMindTopicJson): MindmapTask | undefined {
  const ext = readObjectExt(raw.extensions);
  if (ext?.task && typeof ext.task === "object") {
    const parsed = MindmapTaskSchema.safeParse(ext.task);
    if (parsed.success) return parsed.data;
  }
  const markers = raw.markers ?? [];
  for (const m of markers) {
    if (m.markerId === "task-done") return { status: "done" };
    if (m.markerId === "task-start" || m.markerId === "task-oct" || m.markerId === "task-quarter" || m.markerId === "task-half") {
      return { status: "todo" };
    }
  }
  return undefined;
}

function parseTopicProperties(raw: unknown): TopicProperty[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed: TopicProperty[] = [];
  for (const item of raw) {
    const res = TopicPropertySchema.safeParse(item);
    if (res.success) {
      parsed.push(res.data);
      if (parsed.length >= 8) break;
    }
  }
  return parsed.length > 0 ? parsed : undefined;
}

function parseTopicHref(raw: unknown): MindmapTopic["href"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const res = MindmapTopicSchema.safeParse({
    id: "probe",
    title: createRichText("probe"),
    children: [],
    href: raw,
  });
  return res.success ? res.data.href : undefined;
}

function parseTopicProvenance(raw: unknown): TopicProvenance | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const res = TopicProvenanceSchema.safeParse(raw);
  return res.success ? res.data : undefined;
}

function parseCalloutStyle(raw: unknown): TopicStyleOverride | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const res = TopicStyleOverrideSchema.safeParse(raw);
  return res.success && Object.keys(res.data).length > 0 ? res.data : undefined;
}

interface XMindParseCounter {
  topics: number;
}

function xmindToTopic(
  raw: XMindTopicJson,
  ids: IdAllocator,
  collectedSummaries: MindmapSummary[],
  collectedBoundaries: MindmapBoundary[],
  images: ReturnType<typeof imageReader>,
  counter: XMindParseCounter,
  depth = 0,
): MindmapTopic {
  if (depth > MAX_TOPIC_DEPTH) {
    throw new Error(`Invalid .xmind archive: topic nesting exceeds maximum depth of ${MAX_TOPIC_DEPTH}`);
  }
  counter.topics += 1;
  if (counter.topics > MAX_DOCUMENT_TOPICS) {
    throw new Error(`Invalid .xmind archive: topic count exceeds maximum of ${MAX_DOCUMENT_TOPICS}`);
  }
  const topicId = ids.allocate(raw.id, "xm");
  const children = (raw.children?.attached ?? []).map((c) =>
    xmindToTopic(c, ids, collectedSummaries, collectedBoundaries, images, counter, depth + 1),
  );
  const calloutRaw = raw.children?.callout?.[0];
  const ext = readObjectExt(raw.extensions);
  const task = parseTaskFromRaw(raw);

  const sanitizedLabels = Array.isArray(raw.labels)
    ? raw.labels
        .filter((l): l is string => typeof l === "string" && l.length > 0)
        .slice(0, 6)
        .map((l) => l.slice(0, 24))
    : undefined;

  const markers = Array.isArray(raw.markers)
    ? raw.markers.map((m) => m?.markerId).filter((id): id is string => typeof id === "string" && id.length > 0)
    : undefined;

  const latex = readObjectExt(raw.extensions, "org.xmind.ui.mathJax")?.content;
  const { shape, ...style } = readTopicAppearance(raw.style) ?? {};
  const direction = ext?.direction;
  const branchStructureParsed = ext?.structure !== undefined ? MindmapStructureSchema.safeParse(ext.structure) : null;
  const branchStructure = branchStructureParsed?.success ? branchStructureParsed.data : undefined;
  const href = parseTopicHref(ext?.href);
  const provenance = parseTopicProvenance(ext?.provenance);
  const properties = parseTopicProperties(ext?.properties);
  const edgeLabel = typeof ext?.edgeLabel === "string" && ext.edgeLabel.trim() ? ext.edgeLabel.trim().slice(0, 60) : undefined;
  const calloutStyle = parseCalloutStyle(ext?.calloutStyle);
  const rawManualOffset = ext?.manualOffset as { dx?: unknown; dy?: unknown } | undefined;
  const manualOffset =
    rawManualOffset &&
    typeof rawManualOffset === "object" &&
    typeof rawManualOffset.dx === "number" &&
    Number.isFinite(rawManualOffset.dx) &&
    typeof rawManualOffset.dy === "number" &&
    Number.isFinite(rawManualOffset.dy)
      ? { dx: rawManualOffset.dx, dy: rawManualOffset.dy }
      : undefined;
  const customWidth =
    typeof ext?.customWidth === "number" && Number.isFinite(ext.customWidth)
      ? Math.max(80, Math.min(640, ext.customWidth))
      : undefined;
  const stickerId =
    typeof ext?.stickerId === "string" && ext.stickerId.trim().length > 0
      ? ext.stickerId.trim().slice(0, 64)
      : undefined;
  const illustration = ext?.illustrationId !== undefined ? IllustrationChoiceSchema.safeParse(ext.illustrationId) : undefined;
  const hint = ext?.illustrationHint !== undefined ? IllustrationHintSchema.safeParse(ext.illustrationHint) : undefined;
  const title = readTitle(typeof raw.title === "string" ? raw.title : "", raw.attributedTitle, ext?.richTitle);
  const topic = createTopic(topicId, title, {
    children,
    ...(shape && { shape }),
    ...(Object.keys(style).length && { style }),
    ...(branchStructure ? { structure: branchStructure } : {}),
    ...(direction === "left" || direction === "right" || direction === "auto" || direction === "up" || direction === "down" ? { direction } : {}),
    ...(manualOffset ? { manualOffset } : {}),
    ...(customWidth !== undefined ? { customWidth } : {}),
    ...(stickerId ? { stickerId } : {}),
    ...(illustration?.success ? { illustrationId: illustration.data } : {}),
    ...(hint?.success ? { illustrationHint: hint.data } : {}),
    ...(typeof latex === "string" ? { equation: { latex } } : {}),
    ...(raw.image && !(raw.image.isMathJaxImage && typeof latex === "string") ? { image: images.read(raw.image, ext?.image) } : {}),
    ...(raw.notes?.plain?.content ? { note: { format: "markdown", text: raw.notes.plain.content } } : {}),
    ...(sanitizedLabels && sanitizedLabels.length > 0 ? { labels: sanitizedLabels } : {}),
    ...(markers && markers.length > 0 ? { markers } : {}),
    ...(raw.position && typeof raw.position.x === "number" && typeof raw.position.y === "number"
      ? { floatingPos: { x: raw.position.x, y: raw.position.y } }
      : {}),
    ...(calloutRaw
      ? {
          callout: {
            id: ids.allocate(calloutRaw.id, "co"),
            title: createRichText(typeof calloutRaw.title === "string" ? calloutRaw.title : ""),
            ...(calloutStyle ? { style: calloutStyle } : {}),
          },
        }
      : {}),
    ...(task ? { task } : {}),
    ...(href ? { href } : {}),
    ...(provenance ? { provenance } : {}),
    ...(properties ? { properties } : {}),
    ...(edgeLabel ? { edgeLabel } : {}),
    ...(typeof ext?.subtitle === "string" ? { subtitle: ext.subtitle } : {}),
    ...(ext?.collapsed === true ? { collapsed: true } : {}),
  });

  // Restore summaries attached to THIS topic (preserving actual parentId, including nested branches!)
  if (Array.isArray(raw.summaries) && raw.summaries.length > 0 && children.length > 0) {
    const summaryTopicsByRawId = new Map<string, MindmapTopic>();
    for (const st of raw.children?.summary ?? []) {
      const converted = xmindToTopic(st, ids, collectedSummaries, collectedBoundaries, images, counter, 0);
      if (typeof st.id === "string" && st.id.trim()) {
        summaryTopicsByRawId.set(st.id.trim(), converted);
      }
      summaryTopicsByRawId.set(converted.id, converted);
    }

    for (const s of raw.summaries) {
      const m = /\((\d+),(\d+)\)/.exec(s.range ?? "");
      const summaryTopic = s.topicId ? summaryTopicsByRawId.get(s.topicId.trim()) : undefined;
      if (!m || !summaryTopic) continue;
      const startIndex = Number(m[1]);
      const endIndex = Number(m[2]);
      if (startIndex < 0 || endIndex < startIndex || endIndex >= children.length) continue;
      const brace: MindmapSummary["brace"] =
        s.brace === "curly" || s.brace === "bracket" || s.brace === "angled" || s.brace === "round"
          ? s.brace
          : "curly";
      collectedSummaries.push({
        id: ids.allocate(s.id, "sum"),
        parentId: topic.id,
        startIndex,
        endIndex,
        brace,
        topic: summaryTopic,
      });
    }
  }

  // Restore range boundaries attached to THIS topic
  if (Array.isArray(raw.boundaries) && raw.boundaries.length > 0 && children.length > 0) {
    for (const b of raw.boundaries) {
      const m = /\((\d+),(\d+)\)/.exec(b.range ?? "");
      if (!m) continue;
      const startIndex = Number(m[1]);
      const endIndex = Number(m[2]);
      if (startIndex < 0 || endIndex < startIndex || endIndex >= children.length) continue;
      collectedBoundaries.push({
        id: ids.allocate(b.id, "bnd"),
        target: { kind: "range", parentId: topic.id, startIndex, endIndex },
        shape: "rounded",
        ...(typeof b.title === "string" ? { title: b.title } : {}),
      });
    }
  }

  return topic;
}

export function exportToXMind(doc: MindmapDocument): Uint8Array {
  const images = imageWriter(doc.assets);
  const contentJson: XMindSheetJson[] = doc.sheets.map((sheet) => {
    const summariesByParent = new Map<string, MindmapSummary[]>();
    for (const s of sheet.summaries) {
      const list = summariesByParent.get(s.parentId) ?? [];
      list.push(s);
      summariesByParent.set(s.parentId, list);
    }

    const rangeBoundariesByParent = new Map<string, MindmapBoundary[]>();
    const subtreeBoundaries: MindmapBoundary[] = [];
    for (const b of sheet.boundaries) {
      if (b.target.kind === "range") {
        const list = rangeBoundariesByParent.get(b.target.parentId) ?? [];
        list.push(b);
        rangeBoundariesByParent.set(b.target.parentId, list);
      } else {
        subtreeBoundaries.push(b);
      }
    }

    const rangeBoundaryMeta: Record<string, { shape: MindmapBoundary["shape"]; style?: MindmapBoundary["style"] }> = {};
    for (const b of sheet.boundaries) {
      if (b.target.kind === "range") {
        rangeBoundaryMeta[b.id] = { shape: b.shape, ...(b.style ? { style: b.style } : {}) };
      }
    }
    const relationshipMeta: Record<
      string,
      {
        semanticKind?: MindmapRelationship["semanticKind"];
        arrow?: MindmapRelationship["arrow"];
        control1Offset?: MindmapRelationship["control1Offset"];
        control2Offset?: MindmapRelationship["control2Offset"];
        style?: MindmapRelationship["style"];
      }
    > = {};
    for (const rel of sheet.relationships) {
      if (rel.semanticKind || rel.arrow || rel.control1Offset || rel.control2Offset || rel.style) {
        relationshipMeta[rel.id] = {
          ...(rel.semanticKind ? { semanticKind: rel.semanticKind } : {}),
          ...(rel.arrow ? { arrow: rel.arrow } : {}),
          ...(rel.control1Offset ? { control1Offset: rel.control1Offset } : {}),
          ...(rel.control2Offset ? { control2Offset: rel.control2Offset } : {}),
          ...(rel.style ? { style: rel.style } : {}),
        };
      }
    }

    const pitchAssets: Record<string, { src: string; width: number; height: number; externalUrl?: string }> = {};
    if (sheet.pitchDeck) {
      const collectPitchResource = (resourceId: string | undefined) => {
        if (!resourceId || Object.hasOwn(pitchAssets, resourceId)) return;
        const asset = doc.assets[resourceId];
        if (!asset) return;
        const written = images.writeAsset(resourceId);
        if (written) {
          pitchAssets[resourceId] = {
            src: `xap:${written.path}`,
            width: asset.width,
            height: asset.height,
            ...(asset.externalUrl ? { externalUrl: asset.externalUrl } : {}),
          };
        } else if (asset.externalUrl) {
          pitchAssets[resourceId] = {
            src: "",
            width: asset.width,
            height: asset.height,
            externalUrl: asset.externalUrl,
          };
        }
      };
      for (const slide of sheet.pitchDeck.slides) {
        for (const block of slide.blocks) {
          if (block.kind === "visual-media" && block.mediaKind === "image") {
            collectPitchResource(block.resourceId);
          } else if (block.kind === "cards") {
            for (const item of block.items) {
              collectPitchResource(item.imageResourceId);
            }
          }
        }
      }
    }

    const sheetExt: Record<string, unknown> = {
      structure: sheet.structure,
      ...(sheet.id === doc.activeSheetId ? { active: true, documentTheme: doc.theme } : {}),
      direction: sheet.direction,
      spacing: sheet.spacing,
      ...(sheet.theme ? { theme: sheet.theme } : {}),
      ...(sheet.intent ? { intent: sheet.intent } : {}),
      ...(sheet.pitchPlan ? { pitchPlan: sheet.pitchPlan } : {}),
      ...(sheet.pitchDeck ? { pitchDeck: sheet.pitchDeck } : {}),
      ...(Object.keys(pitchAssets).length > 0 ? { pitchAssets } : {}),
      ...(subtreeBoundaries.length > 0 ? { subtreeBoundaries } : {}),
      ...(Object.keys(rangeBoundaryMeta).length > 0 ? { rangeBoundaryMeta } : {}),
      ...(Object.keys(relationshipMeta).length > 0 ? { relationshipMeta } : {}),
    };

    return {
      id: sheet.id,
      class: "sheet",
      title: sheet.title,
      theme: writeSheetAppearance(sheet.theme),
      rootTopic: topicToXMind(sheet.rootTopic, summariesByParent, rangeBoundariesByParent, images, true, sheet),
      relationships: sheet.relationships.map((r) => ({
        id: r.id,
        end1Id: r.fromId,
        end2Id: r.toId,
        title: r.title,
      })),
      extensions: [{ provider: LOOMIND_EXT_PROVIDER, content: sheetExt }],
    };
  });

  const manifest = {
    "file-entries": {
      "content.json": {},
      "metadata.json": {},
      ...Object.fromEntries(Object.keys(images.resources).map((path) => [path, {}])),
    },
  };

  return zipSync({
    ...images.resources,
    "content.json": strToU8(JSON.stringify(contentJson, null, 2)),
    "metadata.json": strToU8(JSON.stringify({ creator: { name: "Loomind", version: "2.0" }, dataStructureVersion: "2" })),
    "manifest.json": strToU8(JSON.stringify(manifest)),
  });
}

function collectSheetTopicIds(sheet: { rootTopic: MindmapTopic; floatingTopics: MindmapTopic[]; summaries: MindmapSummary[] }): Set<string> {
  const out = new Set<string>();
  const walk = (t: MindmapTopic) => {
    out.add(t.id);
    for (const c of t.children) walk(c);
  };
  walk(sheet.rootTopic);
  for (const f of sheet.floatingTopics) walk(f);
  for (const s of sheet.summaries) walk(s.topic);
  return out;
}

const MAX_XMIND_ZIP_BYTES = 32 * 1024 * 1024;
const MAX_XMIND_ENTRIES = 500;
const MAX_XMIND_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_XMIND_UNCOMPRESSED_BYTES = 48 * 1024 * 1024;

function isRelevantXMindEntry(name: string): boolean {
  return (
    name === "content.json" ||
    name === "content.xml" ||
    name === "manifest.json" ||
    name === "metadata.json" ||
    name.startsWith("resources/")
  );
}

function unzipXMindBounded(zipBytes: Uint8Array): Record<string, Uint8Array> {
  if (zipBytes.byteLength < 22 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
    throw new Error("Invalid .xmind archive: failed to unzip");
  }
  if (zipBytes.byteLength > MAX_XMIND_ZIP_BYTES) {
    throw new Error("Invalid .xmind archive: archive exceeds 32 MiB limit");
  }
  const entries: Record<string, Uint8Array> = Object.create(null);
  let entryCount = 0;
  let totalBytes = 0;
  let failure: Error | null = null;

  const unzipper = new Unzip((file) => {
    if (failure) return;
    entryCount += 1;
    if (entryCount > MAX_XMIND_ENTRIES) {
      failure = new Error("Invalid .xmind archive: too many entries");
      return;
    }
    if (!isRelevantXMindEntry(file.name)) return;
    if (file.originalSize !== undefined && file.originalSize > MAX_XMIND_ENTRY_BYTES) {
      failure = new Error("Invalid .xmind archive: entry exceeds size limit");
      return;
    }
    const chunks: Uint8Array[] = [];
    let fileBytes = 0;
    file.ondata = (err, chunk, final) => {
      if (failure) return;
      if (err) {
        failure = new Error("Invalid .xmind archive: failed to unzip", { cause: err });
        return;
      }
      fileBytes += chunk.byteLength;
      totalBytes += chunk.byteLength;
      if (fileBytes > MAX_XMIND_ENTRY_BYTES || totalBytes > MAX_XMIND_UNCOMPRESSED_BYTES) {
        failure = new Error("Invalid .xmind archive: decompressed content exceeds size limit");
        file.terminate();
        return;
      }
      chunks.push(chunk);
      if (final) {
        const merged = new Uint8Array(fileBytes);
        let offset = 0;
        for (const part of chunks) {
          merged.set(part, offset);
          offset += part.byteLength;
        }
        entries[file.name] = merged;
      }
    };
    file.start();
  });
  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);
  try {
    unzipper.push(zipBytes, true);
  } catch (err) {
    if (failure) throw failure;
    throw new Error("Invalid .xmind archive: failed to unzip", { cause: err });
  }
  if (failure) throw failure;
  return entries;
}

function safeXmlCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    return "\uFFFD";
  }
  return String.fromCodePoint(cp);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeXmlCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => safeXmlCodePoint(parseInt(num, 10)))
    .replace(/&amp;/g, "&");
}

function parseLegacyXMindXmlSheets(xml: string): XMindSheetJson[] {
  const sheets: XMindSheetJson[] = [];
  const sheetRe = /<sheet\b([^>]*)>([\s\S]*?)<\/sheet>/gi;
  let sheetMatch: RegExpExecArray | null;

  const readAttr = (attrs: string, name: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
    return m ? decodeXmlEntities(m[1] ?? m[2] ?? "") : undefined;
  };

  const parseTopicsFromXml = (segment: string): XMindTopicJson[] => {
    const stack: Array<{ topic: XMindTopicJson; isDetached: boolean }> = [];
    const roots: XMindTopicJson[] = [];
    let currentContainerType = "attached";
    const tokenRe = /<(\/?)(topics|topic|title|plain|label)\b([^>]*)>([^<]*)/gi;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(segment)) !== null) {
      const closing = m[1] === "/";
      const tag = m[2].toLowerCase();
      const attrs = m[3] ?? "";
      const text = decodeXmlEntities((m[4] ?? "").trim());
      if (tag === "topics" && !closing) {
        currentContainerType = readAttr(attrs, "type") ?? "attached";
      } else if (tag === "topic" && !closing) {
        const id = readAttr(attrs, "id") || `xml-t-${roots.length + stack.length + 1}`;
        const structureClass = readAttr(attrs, "structure-class");
        const node: XMindTopicJson = {
          class: "topic",
          id,
          title: "",
          ...(structureClass ? { structureClass } : {}),
        };
        const isDetached = currentContainerType === "detached";
        if (stack.length === 0) {
          roots.push(node);
        } else {
          const parent = stack[stack.length - 1].topic;
          parent.children ??= {};
          if (isDetached) (parent.children.detached ??= []).push(node);
          else (parent.children.attached ??= []).push(node);
        }
        if (!attrs.trim().endsWith("/")) {
          stack.push({ topic: node, isDetached });
        }
      } else if (tag === "topic" && closing) {
        stack.pop();
      } else if (tag === "title" && !closing && text && stack.length > 0) {
        if (!stack[stack.length - 1].topic.title) stack[stack.length - 1].topic.title = text;
      } else if (tag === "plain" && !closing && text && stack.length > 0) {
        stack[stack.length - 1].topic.notes = { plain: { content: text } };
      } else if (tag === "label" && !closing && text && stack.length > 0) {
        const top = stack[stack.length - 1].topic;
        (top.labels ??= []).push(text.slice(0, 24));
      }
    }
    return roots;
  };

  let idx = 0;
  while ((sheetMatch = sheetRe.exec(xml)) !== null) {
    idx += 1;
    const attrs = sheetMatch[1] ?? "";
    const body = sheetMatch[2] ?? "";
    const sheetId = readAttr(attrs, "id") || `xml-sheet-${idx}`;
    const parsedTopics = parseTopicsFromXml(body);
    if (parsedTopics.length === 0) continue;
    const rootTopic = parsedTopics[0];
    if (!rootTopic.title) rootTopic.title = `Sheet ${idx}`;
    const titleMatch = /<title\b[^>]*>([^<]*)<\/title>/i.exec(body);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1].trim()) : rootTopic.title;
    sheets.push({ id: sheetId, title: title || rootTopic.title, rootTopic });
  }
  return sheets;
}

export interface XMindDiagnosticsReport {
  format: "xmind-json" | "xmind-xml-legacy";
  sheetCount: number;
  topicCount: number;
  imageCount: number;
  preserved: string[];
  downgraded: Array<{ feature: string; count: number; advice: string }>;
  warnings: string[];
}

/**
 * Inspects an `.xmind` archive before importing to give users a transparent migration report
 * (detected format, preserved elements, and downgraded/legacy constructs).
 */
export function analyzeXMindImport(zipBytes: Uint8Array, locale: Locale = getLocale()): XMindDiagnosticsReport {
  const isEn = !isChineseLocale(locale);
  const entries = unzipXMindBounded(zipBytes);
  const isLegacyXml = !entries["content.json"] && Boolean(entries["content.xml"]);
  if (!entries["content.json"] && !entries["content.xml"]) {
    throw new Error("Invalid .xmind archive: missing content.json");
  }

  let rawSheets: XMindSheetJson[];
  if (isLegacyXml) {
    rawSheets = parseLegacyXMindXmlSheets(strFromU8(entries["content.xml"]));
  } else {
    try {
      rawSheets = JSON.parse(strFromU8(entries["content.json"])) as XMindSheetJson[];
    } catch {
      throw new Error("Invalid .xmind archive: malformed content.json");
    }
  }
  if (!Array.isArray(rawSheets) || rawSheets.length === 0) {
    throw new Error("Invalid .xmind archive: content.json must contain at least one sheet");
  }

  if (rawSheets.length > MAX_SHEETS_PER_DOCUMENT) {
    throw new Error(`Invalid .xmind archive: sheet count exceeds maximum of ${MAX_SHEETS_PER_DOCUMENT}`);
  }

  let topicCount = 0;
  let notesCount = 0;
  let labelsOverflow = 0;
  let summariesCount = 0;
  let relationshipsCount = 0;
  const imageCount = Object.keys(entries).filter((k) => k.startsWith("resources/")).length;

  const walk = (t: XMindTopicJson, depth: number) => {
    if (depth > MAX_TOPIC_DEPTH) {
      throw new Error(`Invalid .xmind archive: topic nesting exceeds maximum depth of ${MAX_TOPIC_DEPTH}`);
    }
    topicCount += 1;
    if (topicCount > MAX_DOCUMENT_TOPICS) {
      throw new Error(`Invalid .xmind archive: topic count exceeds maximum of ${MAX_DOCUMENT_TOPICS}`);
    }
    if (t.notes?.plain?.content?.trim()) notesCount += 1;
    if (Array.isArray(t.labels) && t.labels.length > 6) labelsOverflow += 1;
    if (Array.isArray(t.summaries)) summariesCount += t.summaries.length;
    for (const c of t.children?.attached ?? []) walk(c, depth + 1);
    for (const d of t.children?.detached ?? []) walk(d, 0);
  };
  for (const s of rawSheets) {
    if (s?.rootTopic) walk(s.rootTopic, 0);
    if (Array.isArray(s?.relationships)) relationshipsCount += s.relationships.length;
  }

  const preserved: string[] = [
    isEn ? `${rawSheets.length} sheet(s), ${topicCount} topic(s)` : `${rawSheets.length} 张画布，共 ${topicCount} 个主题`,
  ];
  if (notesCount > 0) preserved.push(isEn ? `${notesCount} plain-text note(s)` : `${notesCount} 条节点备注`);
  if (imageCount > 0) preserved.push(isEn ? `${imageCount} embedded resource image(s)` : `${imageCount} 张嵌入图片资源`);
  if (summariesCount > 0) preserved.push(isEn ? `${summariesCount} summary brace(s)` : `${summariesCount} 处分支概要`);
  if (relationshipsCount > 0) preserved.push(isEn ? `${relationshipsCount} relationship arrow(s)` : `${relationshipsCount} 条关系连线`);

  const downgraded: Array<{ feature: string; count: number; advice: string }> = [];
  const warnings: string[] = [];

  if (isLegacyXml) {
    downgraded.push({
      feature: isEn ? "Legacy XMind 8 XML format" : "旧版 XMind 8 XML 格式",
      count: rawSheets.length,
      advice: isEn
        ? "Topics, hierarchy, notes, and labels are imported; visual theme styles default to Loomind palette."
        : "已导入完整层级、标题、备注与标签；旧版专属视觉样式将使用 Loomind 默认配色。",
    });
  }
  if (labelsOverflow > 0) {
    downgraded.push({
      feature: isEn ? "Topics with >6 labels" : "超过 6 个标签的主题",
      count: labelsOverflow,
      advice: isEn
        ? "Loomind keeps up to 6 labels per topic (max 24 chars each)."
        : "Loomind 单节点最多保留 6 个标签（每个不超过 24 字）。",
    });
  }
  if (warnings.length === 0 && !isLegacyXml) {
    warnings.push(
      isEn
        ? "Keep your original .xmind file if you plan to round-trip back to Xmind desktop with custom proprietary styles."
        : "如需再回写至 Xmind 桌面端并保留其私有样式，建议保留原 .xmind 文件备份。",
    );
  }

  return {
    format: isLegacyXml ? "xmind-xml-legacy" : "xmind-json",
    sheetCount: rawSheets.length,
    topicCount,
    imageCount,
    preserved,
    downgraded,
    warnings,
  };
}

export function importFromXMind(zipBytes: Uint8Array): MindmapDocument {
  const entries = unzipXMindBounded(zipBytes);
  const contentEntry = entries["content.json"];
  const legacyXmlEntry = entries["content.xml"];
  if (!contentEntry && !legacyXmlEntry) {
    throw new Error("Invalid .xmind archive: missing content.json");
  }

  let rawSheets: unknown;
  if (contentEntry) {
    try {
      rawSheets = JSON.parse(strFromU8(contentEntry));
    } catch {
      throw new Error("Invalid .xmind archive: malformed content.json");
    }
  } else {
    rawSheets = parseLegacyXMindXmlSheets(strFromU8(legacyXmlEntry!));
  }
  if (!Array.isArray(rawSheets) || rawSheets.length === 0) {
    throw new Error("Invalid .xmind archive: content.json must contain at least one sheet");
  }
  if (rawSheets.length > MAX_SHEETS_PER_DOCUMENT) {
    throw new Error(`Invalid .xmind archive: sheet count exceeds maximum of ${MAX_SHEETS_PER_DOCUMENT}`);
  }

  const ids = new IdAllocator();
  const images = imageReader(entries);
  const parseCounter: XMindParseCounter = { topics: 0 };
  let activeSheetId: string | undefined;
  let documentTheme: MindmapDocument["theme"] | undefined;
  const sheets: MindmapSheet[] = (rawSheets as XMindSheetJson[]).map((rs, idx) => {
    if (!rs || typeof rs !== "object" || !rs.rootTopic || typeof rs.rootTopic !== "object") {
      throw new Error(`Invalid .xmind sheet at index ${idx}: missing rootTopic`);
    }

    const sheetId = ids.allocate(rs.id, `sheet-${idx + 1}`);
    const summaries: MindmapSummary[] = [];
    const boundaries: MindmapBoundary[] = [];

    const rootTopic = xmindToTopic(rs.rootTopic, ids, summaries, boundaries, images, parseCounter, 0);
    const floatingTopics = (rs.rootTopic.children?.detached ?? []).map((f) =>
      xmindToTopic(f, ids, summaries, boundaries, images, parseCounter, 0),
    );

  const sheetTopicIds = collectSheetTopicIds({ rootTopic, floatingTopics, summaries });

    // Restore subtree boundaries from loomind:v1 extension if valid
    const sheetExt = readObjectExt(rs.extensions);
    if (sheetExt?.active === true && !activeSheetId) {
      activeSheetId = sheetId;
      const theme = MindmapThemeConfigSchema.safeParse(sheetExt.documentTheme);
      if (theme.success) documentTheme = theme.data;
    }
    const sheetTheme = MindmapThemeConfigSchema.partial().safeParse(sheetExt?.theme);
    const nativeTheme = readSheetAppearance(rs.theme, rs.style);
    const rightCount = nativeRightCount(rs.rootTopic, rootTopic.children.length);
    if (rightCount !== undefined) rootTopic.children.forEach((topic, index) => { topic.direction = index < rightCount ? "right" : "left"; });
    const rangeMetaMap =
      sheetExt?.rangeBoundaryMeta && typeof sheetExt.rangeBoundaryMeta === "object" && !Array.isArray(sheetExt.rangeBoundaryMeta)
        ? (sheetExt.rangeBoundaryMeta as Record<string, Record<string, unknown>>)
        : undefined;
    if (rangeMetaMap) {
      for (const b of boundaries) {
        const meta = rangeMetaMap[b.id] ?? Object.entries(rangeMetaMap).find(([rawId]) => ids.resolve(rawId) === b.id)?.[1];
        if (!meta || typeof meta !== "object") continue;
        const probe = MindmapBoundarySchema.safeParse({
          ...b,
          shape: meta.shape ?? b.shape,
          ...(meta.style ? { style: meta.style } : {}),
        });
        if (probe.success) {
          b.shape = probe.data.shape;
          if (probe.data.style) b.style = probe.data.style;
        }
      }
    }

    if (Array.isArray(sheetExt?.subtreeBoundaries)) {
      for (const rawB of sheetExt.subtreeBoundaries as MindmapBoundary[]) {
        if (rawB?.target?.kind === "subtree") {
          const resolvedTarget = ids.resolve(rawB.target.topicId);
          if (resolvedTarget && sheetTopicIds.has(resolvedTarget)) {
            const candidate = {
              id: ids.allocate(rawB.id, "bnd"),
              target: { kind: "subtree" as const, topicId: resolvedTarget },
              shape: rawB.shape ?? "rounded",
              ...(rawB.title ? { title: rawB.title } : {}),
              ...(rawB.style ? { style: rawB.style } : {}),
            };
            const parsedB = MindmapBoundarySchema.safeParse(candidate);
            if (parsedB.success) {
              boundaries.push(parsedB.data);
            } else {
              boundaries.push({
                id: candidate.id,
                target: candidate.target,
                shape: "rounded",
                ...(rawB.title ? { title: rawB.title } : {}),
              });
            }
          }
        }
      }
    }

    const relMetaMap =
      sheetExt?.relationshipMeta && typeof sheetExt.relationshipMeta === "object" && !Array.isArray(sheetExt.relationshipMeta)
        ? (sheetExt.relationshipMeta as Record<string, Record<string, unknown>>)
        : undefined;
    const relationships: MindmapRelationship[] = [];
    for (const r of rs.relationships ?? []) {
      const fromId = ids.resolve(r.end1Id);
      const toId = ids.resolve(r.end2Id);
      if (!fromId || !toId || !sheetTopicIds.has(fromId) || !sheetTopicIds.has(toId)) continue;
      const allocId = ids.allocate(r.id, "rel");
      const meta = relMetaMap?.[r.id] ?? relMetaMap?.[allocId];
      const baseRel: MindmapRelationship = {
        id: allocId,
        fromId,
        toId,
        ...(typeof r.title === "string" ? { title: r.title } : {}),
      };
      if (meta && typeof meta === "object") {
        const probe = MindmapRelationshipSchema.safeParse({
          ...baseRel,
          ...(meta.semanticKind !== undefined ? { semanticKind: meta.semanticKind } : {}),
          ...(meta.arrow !== undefined ? { arrow: meta.arrow } : {}),
          ...(meta.control1Offset !== undefined ? { control1Offset: meta.control1Offset } : {}),
          ...(meta.control2Offset !== undefined ? { control2Offset: meta.control2Offset } : {}),
          ...(meta.style !== undefined ? { style: meta.style } : {}),
        });
        if (probe.success) {
          relationships.push(probe.data);
          continue;
        }
      }
      relationships.push(baseRel);
    }

    const intentParsed =
      sheetExt?.intent !== undefined ? SheetIntentProfileSchema.safeParse(sheetExt.intent) : null;
    const intent: SheetIntentProfile | undefined = intentParsed?.success ? intentParsed.data : undefined;

    const pitchPlanParsed =
      sheetExt?.pitchPlan !== undefined ? PitchStorylineSchema.safeParse(sheetExt.pitchPlan) : null;
    const pitchPlan = pitchPlanParsed?.success ? pitchPlanParsed.data : undefined;

    const pitchDeckParsed =
      sheetExt?.pitchDeck !== undefined ? PitchDeckV2Schema.safeParse(sheetExt.pitchDeck) : null;
    let pitchDeck = pitchDeckParsed?.success ? pitchDeckParsed.data : undefined;
    if (pitchDeck) {
      const pitchAssetsMap =
        sheetExt?.pitchAssets && typeof sheetExt.pitchAssets === "object" && !Array.isArray(sheetExt.pitchAssets)
          ? (sheetExt.pitchAssets as Record<string, Record<string, unknown>>)
          : undefined;
      if (pitchAssetsMap) {
        const resolvePitchAsset = (resourceId: string | undefined) => {
          if (!resourceId || images.assets[resourceId]) return;
          const entry = pitchAssetsMap[resourceId];
          if (!entry || typeof entry !== "object") return;
          const src = typeof entry.src === "string" ? entry.src : "";
          const width = typeof entry.width === "number" && Number.isFinite(entry.width) && entry.width > 0 ? entry.width : 180;
          const height = typeof entry.height === "number" && Number.isFinite(entry.height) && entry.height > 0 ? entry.height : 120;
          if (src) {
            images.read({ src, width, height }, { src, resourceId, width, height });
            const createdAsset = (images.assets as Record<string, InlineAsset | undefined>)[resourceId];
            if (typeof entry.externalUrl === "string" && isSafeExternalAssetUrl(entry.externalUrl) && createdAsset) {
              createdAsset.externalUrl = entry.externalUrl;
            }
          }
        };
        for (const slide of pitchDeck.slides) {
          for (const block of slide.blocks) {
            if (block.kind === "visual-media" && block.mediaKind === "image") {
              resolvePitchAsset(block.resourceId);
            } else if (block.kind === "cards") {
              for (const item of block.items) {
                resolvePitchAsset(item.imageResourceId);
              }
            }
          }
        }
      }
      // Drop any unresolvable resourceId pointers (e.g. external-only images omitted from .xmind) so backup/invariants stay valid
      pitchDeck = {
        ...pitchDeck,
        slides: pitchDeck.slides.map((slide) => ({
          ...slide,
          blocks: slide.blocks.flatMap((block): SlideBlock[] => {
            if (block.kind === "visual-media" && block.mediaKind === "image" && block.resourceId && !images.assets[block.resourceId]) {
              if (!block.imageUrl) return [];
              const { resourceId: _omitted, ...rest } = block;
              return [rest];
            }
            if (block.kind === "cards") {
              return [
                {
                  ...block,
                  items: block.items.map((item) => {
                    if (item.imageResourceId && !images.assets[item.imageResourceId]) {
                      const { imageResourceId: _omitted, ...restItem } = item;
                      return restItem;
                    }
                    return item;
                  }),
                },
              ];
            }
            return [block];
          }),
        })),
      };
    }

    const fromNativeClass = fromStructureClass(rs.rootTopic.structureClass);
    const validStructures = new Set<MindmapStructure>([
      "mindmap", "logic", "org", "brace", "indented", "timeline", "fishbone", "treeTable", "matrix",
    ]);
    const validDirections = new Set<MindmapSheet["direction"]>([
      "bilateral", "leftRight", "rightLeft", "topDown", "bottomUp",
    ]);
    const validSpacings = new Set<MindmapSheet["spacing"]>(["compact", "balanced", "spacious"]);

    const structure: MindmapStructure =
      typeof sheetExt?.structure === "string" && validStructures.has(sheetExt.structure as MindmapStructure)
        ? (sheetExt.structure as MindmapStructure)
        : fromNativeClass.structure ?? "mindmap";
    const direction: MindmapSheet["direction"] =
      typeof sheetExt?.direction === "string" && validDirections.has(sheetExt.direction as MindmapSheet["direction"])
        ? (sheetExt.direction as MindmapSheet["direction"])
        : fromNativeClass.direction ?? "bilateral";
    const spacing: MindmapSheet["spacing"] =
      typeof sheetExt?.spacing === "string" && validSpacings.has(sheetExt.spacing as MindmapSheet["spacing"])
        ? (sheetExt.spacing as MindmapSheet["spacing"])
        : "balanced";

    return createSheet(sheetId, typeof rs.title === "string" && rs.title ? rs.title : `画布 ${idx + 1}`, rootTopic, {
      structure,
      direction,
      spacing,
      ...((rs.rootTopic.structureClass === CLOCKWISE || rightCount !== undefined) && { branchOrder: "clockwise" }),
      ...((nativeTheme || sheetTheme.success) && { theme: { ...(sheetTheme.success ? sheetTheme.data : {}), ...nativeTheme } }),
      ...(intent ? { intent } : {}),
      ...(pitchPlan ? { pitchPlan } : {}),
      ...(pitchDeck ? { pitchDeck } : {}),
      floatingTopics,
      summaries,
      boundaries,
      relationships,
    });
  });

  const doc = createDocument(sheets, documentTheme);
  if (activeSheetId) doc.activeSheetId = activeSheetId;
  doc.assets = images.assets;
  const parsed = safeParseMindmapDocument(doc);
  if (!parsed.success) {
    throw new Error(`Imported .xmind failed schema validation: ${parsed.error.message}`);
  }
  const violations = validateDocumentInvariants(parsed.data);
  if (violations.length > 0) {
    throw new Error(`Imported .xmind failed invariant validation: ${violations.map((v) => v.message).join("; ")}`);
  }
  return parsed.data;
}
