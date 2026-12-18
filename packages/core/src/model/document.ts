import { fluentIds } from "../generated/illustrations/ids.js";
import type { PitchDeckV2, PitchMeeting } from "../pitch/schema.js";

export type MindmapStructure =
  | "mindmap"
  | "logic"
  | "org"
  | "brace"
  | "indented"
  | "timeline"
  | "fishbone"
  | "treeTable"
  | "matrix";

export type TopicShape =
  | "auto"
  | "rounded"
  | "pill"
  | "capsule"
  | "underline"
  | "diamond"
  | "hexagon"
  | "cloud";

export const SKELETON_IDS = [
  "xmind-organic", "classic-cards", "minimal-pill", "editorial-underline", "technical-elbow", "illustrated-journal",
  "block-print",
] as const;
export type SkeletonId = (typeof SKELETON_IDS)[number];

export const PALETTE_IDS = [
  "xmind-rainbow", "aurora", "warm-paper", "midnight-neon", "obsidian-gold", "minimal-ink",
  "workspace", "prism-vibrant", "forest-calm", "sunset-coral", "blueprint", "apricot-paper",
  "alpine-mist", "deep-space", "cobalt-pop",
] as const;
export type PaletteId = (typeof PALETTE_IDS)[number];

export const JOURNAL_ILLUSTRATION_IDS = [
  "sketchbook", "calendar", "coffee", "plane", "satchel", "camera", "sprout",
  "target", "bulb", "checklist", "chart", "coins", "team", "laptop", "book", "palette", "music",
  "heart", "clock", "tools", "search", "medal",
  "summit", "compass", "tent", "canoe", "meadow", "binoculars", "cabin",
  "saturn", "rocket", "moon", "satellite", "comet", "telescope", "constellation",
] as const;
export type JournalIllustrationId = (typeof JOURNAL_ILLUSTRATION_IDS)[number];
export type FluentIllustrationId = (typeof fluentIds)[number];
export type ThemeIllustrationId = JournalIllustrationId | FluentIllustrationId;
export const THEME_ILLUSTRATION_IDS: readonly [ThemeIllustrationId, ...ThemeIllustrationId[]] = [
  ...JOURNAL_ILLUSTRATION_IDS, ...fluentIds,
];

export interface RichTextMark {
  type: "bold" | "italic" | "strike" | "code" | "textStyle" | "highlight" | "link";
  attrs?: {
    color?: string; // 8-digit uppercase hex RGBA, e.g. "#EF4444FF"
    backgroundColor?: string;
    href?: string;
  };
}

export interface RichTextNode {
  type: "text";
  text: string;
  marks?: RichTextMark[];
}

export interface RichTextParagraph {
  type: "paragraph";
  content?: RichTextNode[];
}

/** TipTap / ProseMirror deterministic compact JSON document */
export interface RichTextDoc {
  type: "doc";
  content: RichTextParagraph[];
}

export interface TopicStyleOverride {
  fillColor?: string; // "#RRGGBBAA"
  strokeColor?: string;
  strokeWidth?: number; // 0..8
  strokeDash?: "solid" | "dashed" | "dotted";
  textColor?: string;
  fontSize?: number; // 10..48
  fontWeight?: 400 | 500 | 600 | 700;
  fontFamily?: string;
  fillPattern?: "none" | "solid" | "hachure";
  lineKind?: "bezier" | "elbow" | "fold" | "tapered";
  lineWidth?: number;
  lineColor?: string;
  cornerRadius?: number;
}

export type TopicThemeRole = "centralTopic" | "mainTopic" | "subTopic" | "floatingTopic" | "summaryTopic";
export type TopicThemeStyle = TopicStyleOverride & { shape?: TopicShape };

export interface MindmapCallout {
  id: string;
  title: RichTextDoc;
  style?: TopicStyleOverride;
}

export type TopicOrigin = "source" | "ai" | "human";

export type MindmapTaskStatus = "todo" | "in_progress" | "done" | "blocked";

export interface MindmapTask {
  status: MindmapTaskStatus;
  priority?: 1 | 2 | 3 | 4;
  owner?: string;
  startDate?: string;
  dueDate?: string;
  progress?: number; // 0..100
}

export type TopicPropertyKind = "text" | "number" | "score" | "tag" | "date";

export interface TopicProperty {
  key: string;
  value: string;
  kind?: TopicPropertyKind;
}

export type RelationshipSemanticKind = "depends" | "blocks" | "supports" | "contradicts" | "relates";
export type RelationshipArrow = "end" | "both" | "none";

export type SheetIntentGranularity = "executive" | "standard" | "deep_actionable";
export type SheetIntentTone = "analytical" | "actionable" | "pedagogical" | "creative";

export interface SheetIntentProfile {
  goal: string;
  scenario?: string;
  audience?: string;
  tone?: SheetIntentTone;
  granularity?: SheetIntentGranularity;
  constraints?: string[];
  criteria?: string[];
  sourceSummary?: string;
  updatedAt?: string;
}

export interface TopicCitation {
  id: string;
  sourceName: string;
  sourceKind: "pdf" | "web" | "text" | "search";
  locator?: string;
  quote?: string;
  url?: string;
  page?: number;
  paragraph?: number;
  firstLine?: number;
  lastLine?: number;
}

/** Identity of a selected source passage, never an assertion that it proves a claim. */
export interface EvidenceSourceRef {
  citationId: string;
  sourceId: string;
  versionId: string;
  passageId: string;
}

/** A content comparison checkpoint; imported/client-written bindings are not attestations. */
export interface EvidenceBinding {
  version: 1;
  contentHash: string;
  citationsHash: string;
  contextHash: string;
  kind: "generated" | "reviewed";
  sources?: EvidenceSourceRef[];
  /** Local review time, not an authenticated reviewer identity or verification certificate. */
  reviewedAt?: string;
}

export interface TopicProvenance {
  origin: TopicOrigin;
  citations?: TopicCitation[];
  evidenceBinding?: EvidenceBinding;
  /** Explicit claim-selection for evidence coverage, independent of review/freshness. */
  evidenceRequired?: boolean;
}

export interface MindmapTopic {
  id: string; // ^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$
  title: RichTextDoc;
  subtitle?: string;
  structure?: MindmapStructure;
  direction?: "auto" | "left" | "right" | "up" | "down";
  collapsed?: boolean;
  shape?: TopicShape;
  style?: TopicStyleOverride;

  /** Freeform positioning & custom sizing */
  manualOffset?: { dx: number; dy: number };
  customWidth?: number; // 80..640
  floatingPos?: { x: number; y: number }; // Only valid on floatingTopics roots

  /** Rich XMind elements */
  markers?: string[]; // e.g. ["priority:1", "progress:half", "flag:red"]
  stickerId?: string; // e.g. "rocket", "lightbulb"
  illustrationId?: ThemeIllustrationId | "none";
  illustrationHint?: ThemeIllustrationId;
  labels?: string[]; // max 6, each <= 24 chars
  task?: MindmapTask;
  properties?: TopicProperty[]; // max 8 structured key-value items
  edgeLabel?: string; // optional parent->child conditional/semantic edge label
  callout?: MindmapCallout;
  note?: { format: "markdown"; text: string };
  href?:
    | { kind: "url" | "topic" | "sheet"; target: string; label?: string }
    | { kind: "mapTopic"; mapId: string; target: string; label?: string };
  equation?: { latex: string };
  image?: { resourceId: string; width: number; height: number; pos: "top" | "left" | "right" };
  provenance?: TopicProvenance;
  pitchMeeting?: PitchMeeting;

  children: MindmapTopic[];
}

export interface MindmapBoundary {
  id: string;
  target:
    | { kind: "subtree"; topicId: string }
    | { kind: "range"; parentId: string; startIndex: number; endIndex: number };
  shape: "rounded" | "cloud" | "bracket" | "waves";
  title?: string;
  style?: { fillColor?: string; strokeColor?: string; badgeColor?: string };
}

export interface MindmapSummary {
  id: string;
  parentId: string;
  startIndex: number;
  endIndex: number; // 0 <= startIndex <= endIndex < parent.children.length
  brace: "curly" | "bracket" | "angled" | "round";
  topic: MindmapTopic; // Full Topic supporting child branches
}

export interface MindmapRelationship {
  id: string;
  fromId: string;
  toId: string;
  title?: string;
  semanticKind?: RelationshipSemanticKind;
  arrow?: RelationshipArrow;
  control1Offset?: { dx: number; dy: number };
  control2Offset?: { dx: number; dy: number };
  style?: { strokeColor?: string; strokeWidth?: number; dash?: "dashed" | "solid" | "dotted" };
}

export interface MindmapThemeConfig {
  skeletonId: SkeletonId;
  paletteId: PaletteId;
  handdrawn: boolean;
  rainbowBranches: boolean;
  showIllustrations?: boolean;
  canvasColor?: string;
  branchColors?: string[];
  topicStyles?: Partial<Record<TopicThemeRole, TopicThemeStyle>>;
}

export interface PitchStorySlideConfig {
  id: string;
  topicId: string;
  hidden?: boolean;
  customTitle?: string;
  customNote?: string;
  includeDeepChildren?: boolean;
}

export interface PitchStoryline {
  slides: PitchStorySlideConfig[];
}

/** Restore marker only: original passages and continuation credentials stay local. */
export interface SheetSourceTask {
  version: 1;
  taskId: string;
  selectionHash: string;
  mode: "sources_only" | "sources_plus_web";
}

export interface MindmapSheet {
  id: string;
  title: string;
  structure: MindmapStructure;
  direction: "bilateral" | "leftRight" | "rightLeft" | "topDown" | "bottomUp";
  spacing: "compact" | "balanced" | "spacious";
  branchOrder?: "clockwise";
  theme?: Partial<MindmapThemeConfig>;
  intent?: SheetIntentProfile;
  sourceTask?: SheetSourceTask;
  pitchPlan?: PitchStoryline;
  pitchDeck?: PitchDeckV2;
  rootTopic: MindmapTopic;
  floatingTopics: MindmapTopic[];
  boundaries: MindmapBoundary[];
  summaries: MindmapSummary[];
  relationships: MindmapRelationship[];
}

export interface InlineAsset {
  resourceId: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  width: number;
  height: number;
  sha256: string;
  dataBase64: string; // <= 3 MiB (empty when offloaded to externalUrl)
  externalUrl?: string;
  /** Optional origin page URL where this image was sourced. */
  sourceUrl?: string;
  /** Optional human-readable caption or alt text describing the image. */
  alt?: string;
}

export interface MindmapDocument {
  format: "mindmap-document";
  version: 1;
  activeSheetId: string;
  theme: MindmapThemeConfig;
  sheets: MindmapSheet[];
  assets: Record<string, InlineAsset>;
  deletedIds: string[]; // Monotonic identity ledger
}

export function createRichText(text: string): RichTextDoc {
  const lines = text.split("\n");
  return {
    type: "doc",
    content: lines.map((line) => ({
      type: "paragraph",
      ...(line.length > 0 ? { content: [{ type: "text", text: line }] } : {}),
    })),
  };
}

function sameRichTextMarks(a: RichTextMark[] | undefined, b: RichTextMark[] | undefined): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA === 0 && lenB === 0) return true;
  if (lenA !== lenB || !a || !b) return false;
  for (let i = 0; i < lenA; i++) {
    if (a[i].type !== b[i].type) return false;
    const attrsA = a[i].attrs;
    const attrsB = b[i].attrs;
    if (
      attrsA?.color !== attrsB?.color ||
      attrsA?.backgroundColor !== attrsB?.backgroundColor ||
      attrsA?.href !== attrsB?.href
    ) {
      return false;
    }
  }
  return true;
}

function cloneMarks(marks: RichTextMark[] | undefined): RichTextMark[] | undefined {
  if (!marks || marks.length === 0) return undefined;
  return marks.map((m) => (m.attrs ? { type: m.type, attrs: { ...m.attrs } } : { type: m.type }));
}

function updateParagraphRuns(runs: RichTextNode[] | undefined, nextLine: string): RichTextNode[] | undefined {
  if (nextLine.length === 0) return undefined;
  if (!runs || runs.length === 0) return [{ type: "text", text: nextLine }];

  let prevLine = "";
  for (let i = 0; i < runs.length; i++) prevLine += runs[i].text;
  if (prevLine === nextLine) {
    return runs.map((r) => ({
      type: "text",
      text: r.text,
      ...(r.marks?.length ? { marks: cloneMarks(r.marks) } : {}),
    }));
  }

  // Uniform marks across all non-empty runs: apply to the entire updated line
  const nonEmptyRuns = runs.filter((r) => r.text.length > 0);
  if (nonEmptyRuns.length === 0) {
    const fallbackMarks = cloneMarks(runs[0].marks);
    return [{ type: "text", text: nextLine, ...(fallbackMarks ? { marks: fallbackMarks } : {}) }];
  }
  const firstMarks = nonEmptyRuns[0].marks;
  if (nonEmptyRuns.every((r) => sameRichTextMarks(r.marks, firstMarks))) {
    const cloned = cloneMarks(firstMarks);
    return [{ type: "text", text: nextLine, ...(cloned ? { marks: cloned } : {}) }];
  }

  // Mixed inline marks: preserve exact marks on unchanged prefix and suffix, and inherit
  // adjacent marks for the edited middle span so bold/italic/color/links survive plain-text edits.
  let prefixLen = 0;
  const maxPrefix = Math.min(prevLine.length, nextLine.length);
  while (prefixLen < maxPrefix && prevLine.charCodeAt(prefixLen) === nextLine.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }
  // Avoid splitting surrogate pairs
  if (
    prefixLen > 0 &&
    prevLine.charCodeAt(prefixLen - 1) >= 0xd800 &&
    prevLine.charCodeAt(prefixLen - 1) <= 0xdbff
  ) {
    prefixLen -= 1;
  }

  let suffixLen = 0;
  const maxSuffix = Math.min(prevLine.length - prefixLen, nextLine.length - prefixLen);
  while (
    suffixLen < maxSuffix &&
    prevLine.charCodeAt(prevLine.length - 1 - suffixLen) ===
      nextLine.charCodeAt(nextLine.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }
  if (
    suffixLen > 0 &&
    prevLine.charCodeAt(prevLine.length - suffixLen) >= 0xdc00 &&
    prevLine.charCodeAt(prevLine.length - suffixLen) <= 0xdfff
  ) {
    suffixLen -= 1;
  }

  const prevCutEnd = prevLine.length - suffixLen;
  const inserted = nextLine.slice(prefixLen, nextLine.length - suffixLen);

  // Build per-character mark references for prevLine
  const charMarks: Array<RichTextMark[] | undefined> = new Array(prevLine.length);
  let cursor = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    for (let j = 0; j < r.text.length; j++) {
      charMarks[cursor++] = r.marks;
    }
  }

  // Choose marks for inserted text: prefer deleted span's uniform marks, else left neighbor, else right neighbor
  let insertedMarks: RichTextMark[] | undefined;
  if (prevCutEnd > prefixLen) {
    const spanFirst = charMarks[prefixLen];
    let uniformDeleted = true;
    for (let k = prefixLen + 1; k < prevCutEnd; k++) {
      if (!sameRichTextMarks(charMarks[k], spanFirst)) {
        uniformDeleted = false;
        break;
      }
    }
    insertedMarks = uniformDeleted ? spanFirst : (prefixLen > 0 ? charMarks[prefixLen - 1] : spanFirst);
  } else if (prefixLen > 0) {
    insertedMarks = charMarks[prefixLen - 1];
  } else if (prevCutEnd < prevLine.length) {
    insertedMarks = charMarks[prevCutEnd];
  }

  const out: RichTextNode[] = [];
  const pushSegment = (segmentText: string, marks: RichTextMark[] | undefined) => {
    if (!segmentText) return;
    const prev = out[out.length - 1];
    if (prev && sameRichTextMarks(prev.marks, marks)) {
      prev.text += segmentText;
      return;
    }
    const cloned = cloneMarks(marks);
    out.push({ type: "text", text: segmentText, ...(cloned ? { marks: cloned } : {}) });
  };

  for (let i = 0; i < prefixLen; i++) {
    pushSegment(nextLine[i], charMarks[i]);
  }
  if (inserted.length > 0) {
    pushSegment(inserted, insertedMarks);
  }
  for (let i = 0; i < suffixLen; i++) {
    pushSegment(nextLine[nextLine.length - suffixLen + i], charMarks[prevCutEnd + i]);
  }

  return out.length > 0 ? out : [{ type: "text", text: nextLine }];
}

/**
 * Updates the plain-text content of a `RichTextDoc` while preserving inline formatting marks
 * (`bold`, `italic`, `strike`, `code`, `textStyle`, `highlight`, `link`).
 * Returns `doc` by reference when `richTextToPlainText(doc) === nextText`.
 */
export function updateRichTextPlainText(doc: RichTextDoc | undefined, nextText: string): RichTextDoc {
  if (!doc || !Array.isArray(doc.content) || doc.content.length === 0) {
    return createRichText(nextText);
  }
  if (richTextToPlainText(doc) === nextText) {
    return doc;
  }

  const nextLines = nextText.split("\n");
  const prevParagraphs = doc.content;

  // Check if entire document shares uniform marks across all non-empty text runs
  const allNonEmptyRuns: RichTextNode[] = [];
  for (let i = 0; i < prevParagraphs.length; i++) {
    const runs = prevParagraphs[i].content;
    if (!runs) continue;
    for (let j = 0; j < runs.length; j++) {
      if (runs[j].text.length > 0) allNonEmptyRuns.push(runs[j]);
    }
  }
  const uniformDocMarks =
    allNonEmptyRuns.length > 0 &&
    allNonEmptyRuns.every((r) => sameRichTextMarks(r.marks, allNonEmptyRuns[0].marks))
      ? allNonEmptyRuns[0].marks
      : undefined;

  return {
    type: "doc",
    content: nextLines.map((line, idx) => {
      if (line.length === 0) return { type: "paragraph" };
      const sourcePara = prevParagraphs[idx];
      if (sourcePara) {
        const content = updateParagraphRuns(sourcePara.content, line);
        return content ? { type: "paragraph", content } : { type: "paragraph" };
      }
      const fallbackMarks = cloneMarks(uniformDocMarks);
      return {
        type: "paragraph",
        content: [{ type: "text", text: line, ...(fallbackMarks ? { marks: fallbackMarks } : {}) }],
      };
    }),
  };
}

export function richTextToPlainText(doc: RichTextDoc): string {
  const paragraphs = doc.content;
  const pLen = paragraphs.length;
  if (pLen === 0) return "";
  if (pLen === 1) {
    const runs = paragraphs[0].content;
    if (!runs || runs.length === 0) return "";
    if (runs.length === 1) return runs[0].text;
    let out = "";
    for (let i = 0; i < runs.length; i++) out += runs[i].text;
    return out;
  }
  let out = "";
  for (let i = 0; i < pLen; i++) {
    if (i > 0) out += "\n";
    const runs = paragraphs[i].content;
    if (runs) {
      for (let j = 0; j < runs.length; j++) out += runs[j].text;
    }
  }
  return out;
}

export function normalizeHexColor(input: string): string {
  const trimmed = input.trim().toUpperCase();
  if (/^#[0-9A-F]{8}$/.test(trimmed)) return trimmed;
  if (/^#[0-9A-F]{6}$/.test(trimmed)) return `${trimmed}FF`;
  if (/^#[0-9A-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}FF`;
  }
  if (/^#[0-9A-F]{4}$/.test(trimmed)) {
    const [, r, g, b, a] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}${a}${a}`;
  }
  return "#0F172AFF";
}

export function quantizeCoord(v: number): number {
  return Math.round(v * 10) / 10;
}

let idCounter = 0;

export function generateId(prefix = "t", deletedIds?: ReadonlySet<string>): string {
  let candidate: string;
  do {
    idCounter += 1;
    const rand = Math.random().toString(36).slice(2, 7);
    candidate = `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}${rand}`;
  } while (deletedIds?.has(candidate));
  return candidate;
}

export function createTopic(
  id: string,
  title: string | RichTextDoc,
  partial?: Partial<Omit<MindmapTopic, "id" | "title">>,
): MindmapTopic {
  return {
    id,
    title: typeof title === "string" ? createRichText(title) : title,
    children: [],
    ...partial,
  };
}

export const DEFAULT_FLOATING_POSITION = { x: 260, y: -160 } as const;

export const DEFAULT_THEME_CONFIG: MindmapThemeConfig = {
  skeletonId: "xmind-organic",
  paletteId: "workspace",
  handdrawn: false,
  rainbowBranches: true,
};

export function applyThemePatch(previous: MindmapThemeConfig, patch?: Partial<MindmapThemeConfig>): MindmapThemeConfig;
export function applyThemePatch(previous: Partial<MindmapThemeConfig>, patch?: Partial<MindmapThemeConfig>): Partial<MindmapThemeConfig>;
export function applyThemePatch(previous: Partial<MindmapThemeConfig>, patch: Partial<MindmapThemeConfig> = {}) {
  const next = { ...previous, ...patch };
  if (patch.paletteId) {
    if (!("canvasColor" in patch)) delete next.canvasColor;
    if (!("branchColors" in patch)) delete next.branchColors;
  }
  if (patch.skeletonId && !("topicStyles" in patch)) delete next.topicStyles;
  return next;
}

export function createSheet(
  id: string,
  title: string,
  rootTopic?: MindmapTopic,
  partial?: Partial<Omit<MindmapSheet, "id" | "title" | "rootTopic">>,
): MindmapSheet {
  return {
    id,
    title,
    structure: "mindmap",
    direction: "bilateral",
    spacing: "balanced",
    rootTopic:
      rootTopic ??
      createTopic(`${id}-root`, title, {
        children: [
          createTopic(`${id}-b1`, "分支主题 1"),
          createTopic(`${id}-b2`, "分支主题 2"),
          createTopic(`${id}-b3`, "分支主题 3"),
        ],
      }),
    floatingTopics: [],
    boundaries: [],
    summaries: [],
    relationships: [],
    ...partial,
  };
}

export function createDocument(sheets?: MindmapSheet[], theme?: Partial<MindmapThemeConfig>): MindmapDocument {
  const finalSheets = sheets && sheets.length > 0 ? sheets : [createSheet("sheet-1", "中心主题")];
  return {
    format: "mindmap-document",
    version: 1,
    activeSheetId: finalSheets[0].id,
    theme: { ...DEFAULT_THEME_CONFIG, ...theme },
    sheets: finalSheets,
    assets: {},
    deletedIds: [],
  };
}
