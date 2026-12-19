import { z } from "zod";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { PALETTE_IDS, SKELETON_IDS, THEME_ILLUSTRATION_IDS, type InlineAsset, type MindmapDocument, type MindmapTopic } from "./document.js";
import { PitchDeckV2Schema, PitchMeetingSchema } from "../pitch/schema.js";
import { TopicCitationSchema } from "./citation-schema.js";
export { TopicCitationSchema } from "./citation-schema.js";
import { EvidenceBindingSchema } from "./evidence-schema.js";
import { SheetSourceTaskSchema } from "./source-task-schema.js";
export { SheetSourceTaskSchema } from "./source-task-schema.js";
export { EvidenceBindingSchema, EvidenceSourceRefSchema } from "./evidence-schema.js";
import { decodeBase64Utf8, isSafeExternalAssetUrl, isSafeSvgContent, sanitizeSafeHref } from "./svg-safety.js";

const IdRegex = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const HexColorRegex = /^#[0-9A-F]{8}$/;

export const IdSchema = z.string().regex(IdRegex, "Invalid ID format");
export const HexColorSchema = z.string().regex(HexColorRegex, "Must be 8-digit uppercase hex RGBA");

export const MindmapStructureSchema = z.enum([
  "mindmap",
  "logic",
  "org",
  "brace",
  "indented",
  "timeline",
  "fishbone",
  "treeTable",
  "matrix",
]);

export const TopicShapeSchema = z.enum([
  "auto",
  "rounded",
  "pill",
  "capsule",
  "underline",
  "diamond",
  "hexagon",
  "cloud",
]);

export const SkeletonIdSchema = z.enum(SKELETON_IDS);
export const PaletteIdSchema = z.enum(PALETTE_IDS);
export const IllustrationChoiceSchema = z.enum([...THEME_ILLUSTRATION_IDS, "none"]);
export const IllustrationHintSchema = z.enum(THEME_ILLUSTRATION_IDS);

export const RichTextMarkSchema = z.object({
  type: z.enum(["bold", "italic", "strike", "code", "textStyle", "highlight", "link"]),
  attrs: z
    .object({
      color: HexColorSchema.optional(),
      backgroundColor: HexColorSchema.optional(),
      href: z
        .string()
        .refine((val) => sanitizeSafeHref(val) !== null, "Link href must use http, https, or mailto")
        .optional(),
    })
    .optional(),
});

export const RichTextNodeSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  marks: z.array(RichTextMarkSchema).optional(),
});

export const RichTextParagraphSchema = z.object({
  type: z.literal("paragraph"),
  content: z.array(RichTextNodeSchema).optional(),
});

export const RichTextDocSchema = z.object({
  type: z.literal("doc"),
  content: z.array(RichTextParagraphSchema).min(1),
});

export const TopicStyleOverrideSchema = z.object({
  fillColor: HexColorSchema.optional(),
  strokeColor: HexColorSchema.optional(),
  strokeWidth: z.number().min(0).max(8).optional(),
  strokeDash: z.enum(["solid", "dashed", "dotted"]).optional(),
  textColor: HexColorSchema.optional(),
  fontSize: z.number().min(10).max(48).optional(),
  fontWeight: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).optional(),
  fontFamily: z.string().min(1).max(256).regex(/^[\p{L}\p{M}\p{N} ,"'_-]+$/u).optional(),
  fillPattern: z.enum(["none", "solid", "hachure"]).optional(),
  lineKind: z.enum(["bezier", "elbow", "fold", "tapered"]).optional(),
  lineWidth: z.number().min(0).max(16).optional(),
  lineColor: HexColorSchema.optional(),
  cornerRadius: z.number().min(0).max(9999).optional(),
});

export const MindmapCalloutSchema = z.object({
  id: IdSchema,
  title: RichTextDocSchema,
  style: TopicStyleOverrideSchema.optional(),
});

export const TopicOriginSchema = z.enum(["source", "ai", "human"]);

export const MindmapTaskStatusSchema = z.enum(["todo", "in_progress", "done", "blocked"]);

export const MindmapTaskSchema = z.object({
  status: MindmapTaskStatusSchema,
  priority: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  owner: z.string().max(80).optional(),
  startDate: z.string().max(32).optional(),
  dueDate: z.string().max(32).optional(),
  progress: z.number().min(0).max(100).optional(),
});

export const TopicPropertyKindSchema = z.enum(["text", "number", "score", "tag", "date"]);

export const TopicPropertySchema = z.object({
  key: z.string().min(1).max(40),
  value: z.string().max(120),
  kind: TopicPropertyKindSchema.optional(),
});

export const RelationshipSemanticKindSchema = z.enum([
  "depends",
  "blocks",
  "supports",
  "contradicts",
  "relates",
]);

export const RelationshipArrowSchema = z.enum(["end", "both", "none"]);

export const SheetIntentGranularitySchema = z.enum(["executive", "standard", "deep_actionable"]);
export const SheetIntentToneSchema = z.enum(["analytical", "actionable", "pedagogical", "creative"]);

export const SheetIntentProfileSchema = z.object({
  goal: z.string().min(1).max(500),
  scenario: z.string().max(80).optional(),
  audience: z.string().max(160).optional(),
  tone: SheetIntentToneSchema.optional(),
  granularity: SheetIntentGranularitySchema.optional(),
  constraints: z.array(z.string().max(200)).max(24).optional(),
  criteria: z.array(z.string().max(200)).max(24).optional(),
  sourceSummary: z.string().max(1000).optional(),
  updatedAt: z.string().max(64).optional(),
});

export const TopicProvenanceSchema = z.object({
  origin: TopicOriginSchema,
  citations: z.array(TopicCitationSchema).max(12).optional(),
  evidenceBinding: EvidenceBindingSchema.optional(),
  evidenceRequired: z.boolean().optional(),
});

export const MindmapTopicSchema: z.ZodType<MindmapTopic> = z.lazy(() =>
  z.object({
    id: IdSchema,
    title: RichTextDocSchema,
    subtitle: z.string().optional(),
    structure: MindmapStructureSchema.optional(),
    direction: z.enum(["auto", "left", "right", "up", "down"]).optional(),
    collapsed: z.boolean().optional(),
    shape: TopicShapeSchema.optional(),
    style: TopicStyleOverrideSchema.optional(),
    manualOffset: z.object({ dx: z.number(), dy: z.number() }).optional(),
    customWidth: z.number().min(80).max(640).optional(),
    floatingPos: z.object({ x: z.number(), y: z.number() }).optional(),
    markers: z.array(z.string()).optional(),
    stickerId: z.string().optional(),
    illustrationId: IllustrationChoiceSchema.optional(),
    illustrationHint: IllustrationHintSchema.optional(),
    labels: z.array(z.string().max(24)).max(6).optional(),
    task: MindmapTaskSchema.optional(),
    properties: z.array(TopicPropertySchema).max(8).optional(),
    edgeLabel: z.string().max(60).optional(),
    callout: MindmapCalloutSchema.optional(),
    note: z.object({ format: z.literal("markdown"), text: z.string() }).optional(),
    href: z
      .union([
        z
          .object({
            kind: z.enum(["url", "topic", "sheet"]),
            target: z.string(),
            label: z.string().optional(),
          })
          .superRefine((val, ctx) => {
            if (val.kind === "url") {
              if (sanitizeSafeHref(val.target) === null) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["target"],
                  message: "Topic URL must use http, https, or mailto",
                });
              }
            } else if (!IdRegex.test(val.target)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["target"],
                message: "Invalid internal link target ID",
              });
            }
          }),
        z.object({
          kind: z.literal("mapTopic"),
          mapId: IdSchema,
          target: IdSchema,
          label: z.string().max(120).optional(),
        }),
      ])
      .optional(),
    equation: z.object({ latex: z.string() }).optional(),
    image: z
      .object({
        resourceId: z.string(),
        width: z.number().positive(),
        height: z.number().positive(),
        pos: z.enum(["top", "left", "right"]),
      })
      .optional(),
    provenance: TopicProvenanceSchema.optional(),
    pitchMeeting: PitchMeetingSchema.optional(),
    children: z.array(MindmapTopicSchema),
  }),
);

export const MindmapBoundarySchema = z.object({
  id: IdSchema,
  target: z.union([
    z.object({ kind: z.literal("subtree"), topicId: IdSchema }),
    z.object({
      kind: z.literal("range"),
      parentId: IdSchema,
      startIndex: z.number().int().min(0),
      endIndex: z.number().int().min(0),
    }),
  ]),
  shape: z.enum(["rounded", "cloud", "bracket", "waves"]),
  title: z.string().optional(),
  style: z
    .object({
      fillColor: HexColorSchema.optional(),
      strokeColor: HexColorSchema.optional(),
      badgeColor: HexColorSchema.optional(),
    })
    .optional(),
});

export const MindmapSummarySchema = z.object({
  id: IdSchema,
  parentId: IdSchema,
  startIndex: z.number().int().min(0),
  endIndex: z.number().int().min(0),
  brace: z.enum(["curly", "bracket", "angled", "round"]),
  topic: MindmapTopicSchema,
});

export const MindmapRelationshipSchema = z.object({
  id: IdSchema,
  fromId: IdSchema,
  toId: IdSchema,
  title: z.string().optional(),
  semanticKind: RelationshipSemanticKindSchema.optional(),
  arrow: RelationshipArrowSchema.optional(),
  control1Offset: z.object({ dx: z.number(), dy: z.number() }).optional(),
  control2Offset: z.object({ dx: z.number(), dy: z.number() }).optional(),
  style: z
    .object({
      strokeColor: HexColorSchema.optional(),
      strokeWidth: z.number().min(0.5).max(8).optional(),
      dash: z.enum(["dashed", "solid", "dotted"]).optional(),
    })
    .optional(),
});

const topicThemeStyle = TopicStyleOverrideSchema.extend({ shape: TopicShapeSchema.optional() }).optional();

export const MindmapThemeConfigSchema = z.object({
  skeletonId: SkeletonIdSchema,
  paletteId: PaletteIdSchema,
  handdrawn: z.boolean(),
  rainbowBranches: z.boolean(),
  showIllustrations: z.boolean().optional(),
  canvasColor: HexColorSchema.optional(),
  branchColors: z.array(HexColorSchema).min(1).max(64).optional(),
  topicStyles: z.object({ centralTopic: topicThemeStyle, mainTopic: topicThemeStyle, subTopic: topicThemeStyle,
    floatingTopic: topicThemeStyle, summaryTopic: topicThemeStyle }).optional(),
});

export const PitchStorySlideConfigSchema = z.object({
  id: IdSchema,
  topicId: IdSchema,
  hidden: z.boolean().optional(),
  customTitle: z.string().max(160).optional(),
  customNote: z.string().max(4000).optional(),
  includeDeepChildren: z.boolean().optional(),
});

export const PitchStorylineSchema = z.object({
  slides: z.array(PitchStorySlideConfigSchema).max(120),
});

export const MindmapSheetSchema = z.object({
  id: IdSchema,
  title: z.string(),
  structure: MindmapStructureSchema,
  direction: z.enum(["bilateral", "leftRight", "rightLeft", "topDown", "bottomUp"]),
  spacing: z.enum(["compact", "balanced", "spacious"]),
  branchOrder: z.literal("clockwise").optional(),
  theme: MindmapThemeConfigSchema.partial().optional(),
  intent: SheetIntentProfileSchema.optional(),
  sourceTask: SheetSourceTaskSchema.optional(),
  pitchPlan: PitchStorylineSchema.optional(),
  pitchDeck: PitchDeckV2Schema.optional(),
  rootTopic: MindmapTopicSchema,
  floatingTopics: z.array(MindmapTopicSchema),
  boundaries: z.array(MindmapBoundarySchema),
  summaries: z.array(MindmapSummarySchema),
  relationships: z.array(MindmapRelationshipSchema),
});

export const InlineAssetSchema = z.object({
  resourceId: z.string(),
  mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
  width: z.number().positive(),
  height: z.number().positive(),
  sha256: z.string(),
  dataBase64: z.string(),
  externalUrl: z.string().refine((val) => isSafeExternalAssetUrl(val), "Invalid external asset URL").optional(),
  sourceUrl: z.string().max(1024).refine((val) => isSafeExternalAssetUrl(val), "Invalid asset source URL").optional(),
  alt: z.string().max(160).optional(),
}).superRefine((asset, ctx) => {
  if (asset.mimeType !== "image/svg+xml" || !asset.dataBase64) return;
  const decoded = decodeBase64Utf8(asset.dataBase64);
  if (decoded === null || !isSafeSvgContent(decoded)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["dataBase64"],
      message: "SVG asset contains disallowed active or external content",
    });
  }
});

export const MindmapDocumentSchema: z.ZodType<MindmapDocument> = z.object({
  format: z.literal("mindmap-document"),
  version: z.literal(1),
  activeSheetId: IdSchema,
  theme: MindmapThemeConfigSchema,
  sheets: z.array(MindmapSheetSchema).min(1),
  assets: z.record(InlineAssetSchema),
  deletedIds: z.array(z.string()),
});

export { safeParseMindmapDocument, type FastParseResult } from "./fast-validate.js";

const QUOTED_KEY_CACHE = new Map<string, string>();
const MAX_QUOTED_KEY_CACHE = 512;

function quoteKey(key: string): string {
  let quoted = QUOTED_KEY_CACHE.get(key);
  if (quoted !== undefined) return quoted;
  quoted = JSON.stringify(key);
  if (QUOTED_KEY_CACHE.size < MAX_QUOTED_KEY_CACHE) {
    QUOTED_KEY_CACHE.set(key, quoted);
  }
  return quoted;
}

/**
 * Fast JSON string serializer for plain ASCII strings without quotes/backslashes/control chars
 * (covers 99%+ of mindmap IDs, enum values, titles, and keys without native JSON.stringify call overhead).
 */
function quoteStringFast(s: string): string {
  const len = s.length;
  if (len === 0) return '""';
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x22 || c === 0x5c || (c >= 0xd800 && c <= 0xdfff)) {
      return JSON.stringify(s);
    }
  }
  return `"${s}"`;
}

function sortKeysInPlace(keys: string[]): string[] {
  const len = keys.length;
  if (len <= 1) return keys;
  if (len === 2) {
    if (keys[0] > keys[1]) {
      const tmp = keys[0];
      keys[0] = keys[1];
      keys[1] = tmp;
    }
    return keys;
  }
  if (len === 3) {
    let a = keys[0];
    let b = keys[1];
    let c = keys[2];
    if (a > b) { const t = a; a = b; b = t; }
    if (b > c) { const t = b; b = c; c = t; if (a > b) { const t2 = a; a = b; b = t2; } }
    keys[0] = a;
    keys[1] = b;
    keys[2] = c;
    return keys;
  }
  // Insertion sort for small objects (4..16 keys) avoids V8 TimSort overhead and preserves JS UTF-16 lexicographic order
  if (len <= 16) {
    for (let i = 1; i < len; i++) {
      const key = keys[i];
      let j = i - 1;
      while (j >= 0 && keys[j] > key) {
        keys[j + 1] = keys[j];
        j -= 1;
      }
      keys[j + 1] = key;
    }
    return keys;
  }
  return keys.sort();
}

function writeCanonicalValue(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string") return quoteStringFast(value as string);
  if (t === "number") return Number.isFinite(value as number) ? String(value) : "null";
  if (t === "boolean") return value ? "true" : "false";
  if (t !== "object") return "null";

  if (Array.isArray(value)) {
    const len = value.length;
    if (len === 0) return "[]";
    let out = "[";
    for (let i = 0; i < len; i += 1) {
      if (i > 0) out += ",";
      const item = value[i];
      out += item === undefined || typeof item === "function" || typeof item === "symbol"
        ? "null"
        : writeCanonicalValue(item);
    }
    return `${out}]`;
  }

  const obj = value as Record<string, unknown>;
  const keys = sortKeysInPlace(Object.keys(obj));
  const len = keys.length;
  if (len === 0) return "{}";
  let out = "{";
  let first = true;
  for (let i = 0; i < len; i += 1) {
    const k = keys[i];
    const v = obj[k];
    if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
    if (!first) out += ",";
    first = false;
    out += `${quoteKey(k)}:${writeCanonicalValue(v)}`;
  }
  return `${out}}`;
}

export function canonicalJson(value: unknown): string {
  if (value === undefined || typeof value === "function" || typeof value === "symbol") {
    return JSON.stringify(value);
  }
  return writeCanonicalValue(value);
}

const utf8Encoder = new TextEncoder();
const assetBase64HashCache = new WeakMap<InlineAsset, { dataBase64: string; hash: string }>();
const HASH_FLUSH_THRESHOLD = 16_384;

function hashAssetBase64(asset: InlineAsset): string {
  const cached = assetBase64HashCache.get(asset);
  if (cached && cached.dataBase64 === asset.dataBase64) return cached.hash;
  const hasher = sha256.create();
  const raw = asset.dataBase64;
  for (let offset = 0; offset < raw.length; offset += HASH_FLUSH_THRESHOLD) {
    hasher.update(utf8Encoder.encode(raw.slice(offset, offset + HASH_FLUSH_THRESHOLD)));
  }
  const hash = bytesToHex(hasher.digest());
  assetBase64HashCache.set(asset, { dataBase64: raw, hash });
  return hash;
}

/**
 * Compute a deterministic SHA-256 digest of a MindmapDocument without cloning
 * object trees or concatenating multi-MiB image base64 payloads into a giant JSON string.
 */
export function documentDigest(doc: MindmapDocument): string {
  const hasher = sha256.create();
  let buffer = "";

  const push = (chunk: string) => {
    buffer += chunk;
    if (buffer.length >= HASH_FLUSH_THRESHOLD) {
      hasher.update(utf8Encoder.encode(buffer));
      buffer = "";
    }
  };

  const writeValue = (value: unknown) => {
    if (value === null) {
      push("null");
      return;
    }
    const t = typeof value;
    if (t === "string") {
      push(JSON.stringify(value));
      return;
    }
    if (t === "number") {
      push(Number.isFinite(value as number) ? String(value) : "null");
      return;
    }
    if (t === "boolean") {
      push(value ? "true" : "false");
      return;
    }
    if (t !== "object") {
      push(JSON.stringify(value) ?? "null");
      return;
    }
    if (Array.isArray(value)) {
      push("[");
      for (let i = 0; i < value.length; i += 1) {
        if (i > 0) push(",");
        const item = value[i];
        writeValue(item === undefined ? null : item);
      }
      push("]");
      return;
    }
    const obj = value as Record<string, unknown>;
    const keys = sortKeysInPlace(Object.keys(obj));
    push("{");
    let first = true;
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = obj[k];
      if (v === undefined) continue;
      if (!first) push(",");
      first = false;
      push(`${quoteKey(k)}:`);
      writeValue(v);
    }
    push("}");
  };

  const writeAssets = (assets: Record<string, InlineAsset>) => {
    const ids = sortKeysInPlace(Object.keys(assets));
    push("{");
    let first = true;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const asset = assets[id];
      if (!asset) continue;
      if (!first) push(",");
      first = false;
      push(`${JSON.stringify(id)}:{`);
      const assetObj = asset as unknown as Record<string, unknown>;
      const keys = sortKeysInPlace(Object.keys(assetObj));
      let firstField = true;
      for (let j = 0; j < keys.length; j += 1) {
        const k = keys[j];
        const v = assetObj[k];
        if (v === undefined) continue;
        if (!firstField) push(",");
        firstField = false;
        push(`${quoteKey(k)}:`);
        if (k === "dataBase64" && typeof v === "string") {
          push(JSON.stringify(hashAssetBase64(asset)));
        } else {
          writeValue(v);
        }
      }
      push("}");
    }
    push("}");
  };

  const docObj = doc as unknown as Record<string, unknown>;
  const topKeys = sortKeysInPlace(Object.keys(docObj));
  push("{");
  let firstTop = true;
  for (let i = 0; i < topKeys.length; i += 1) {
    const k = topKeys[i];
    const v = docObj[k];
    if (v === undefined) continue;
    if (!firstTop) push(",");
    firstTop = false;
    push(`${quoteKey(k)}:`);
    if (k === "assets" && v && typeof v === "object" && !Array.isArray(v)) {
      writeAssets(v as Record<string, InlineAsset>);
    } else {
      writeValue(v);
    }
  }
  push("}");

  if (buffer.length > 0) {
    hasher.update(utf8Encoder.encode(buffer));
  }
  return bytesToHex(hasher.digest());
}

export function sameDocument(first: MindmapDocument, second: MindmapDocument): boolean {
  return first === second || documentDigest(first) === documentDigest(second);
}
