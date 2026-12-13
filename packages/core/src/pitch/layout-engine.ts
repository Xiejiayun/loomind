import { HeadlessTextMeasurer, type TextMeasurer } from "../layout/measurer.js";
import type {
  BulletsSlideBlock,
  CalloutSlideBlock,
  CardsSlideBlock,
  GroundedText,
  PitchDeckV2,
  PitchSlideV2,
  QuadrantSlideBlock,
  SlideBlock,
  TableSlideBlock,
  TimelineSlideBlock,
  VisualMediaSlideBlock,
} from "./schema.js";
import { getPresentationTheme, type PresentationThemeSpec } from "./themes.js";
import { collectPitchSlideGrounding, getPitchGroundedTextEntries, getPitchTextSurfaceEntries, limitPitchGroundingWarnings, type PitchSlideGroundingSummary } from "./grounding.js";

// ============================================================================
// Canonical 16:9 Presentation Layout Solver (13.333 × 7.5 in / 1600 × 900 px)
// Single source of truth for Web Preview, PPTX Export, and Vector PDF Export
// ============================================================================

export const PITCH_STAGE_WIDTH_IN = 13.333;
export const PITCH_STAGE_HEIGHT_IN = 7.5;
export const PITCH_PX_PER_INCH = 120;
export const PITCH_STAGE_WIDTH_PX = 1600;
export const PITCH_STAGE_HEIGHT_PX = 900;

export const PITCH_MIN_BODY_FONT_PT = 15;
export const PITCH_MIN_FOOTNOTE_FONT_PT = 11;

export type LayoutDensityTier = "spacious" | "balanced" | "compact";

/**
 * Dual-unit rectangle so web preview (virtual 1600×900 px) and pptxgenjs
 * (LAYOUT_WIDE 13.333×7.5 in) consume identical geometry with zero drift.
 */
export interface PitchRect {
  /** Virtual canvas pixels (1600 × 900) */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Inches on 13.333 × 7.5 in wide stage */
  xIn: number;
  yIn: number;
  wIn: number;
  hIn: number;
}

export interface ComputedQuoteLayout {
  markRect: PitchRect;
  verbatim: ComputedPitchTextBox;
  attribution: ComputedPitchTextBox;
  implication?: ComputedPitchTextBox;
  evidenceRect?: PitchRect;
}

export interface ComputedCalloutLayout {
  label: ComputedPitchTextBox;
  content: ComputedPitchTextBox;
  evidenceRect?: PitchRect;
}

export interface ComputedTimelineItem {
  sourceIndex: number;
  rect: PitchRect;
  stepRect: PitchRect;
  meta?: ComputedPitchTextBox;
  title: ComputedPitchTextBox;
  detail: ComputedPitchTextBox;
  owner?: ComputedPitchTextBox;
  evidenceRect?: PitchRect;
}

export interface ComputedSubtreeLayout {
  diagramRect: PitchRect;
  caption?: ComputedPitchTextBox;
}

export interface ComputedQuadrantLayout {
  cells: PitchRect[];
  yAxisHigh: ComputedPitchTextBox;
  yAxisLow: ComputedPitchTextBox;
  xAxisLeft: ComputedPitchTextBox;
  xAxisRight: ComputedPitchTextBox;
  quadrantItems: Array<{
    pos: "q1" | "q2" | "q3" | "q4";
    heading: ComputedPitchTextBox;
    bodyRect: PitchRect;
    items: Array<{
      sourceIndex: number;
      label: ComputedPitchTextBox;
      rationale?: ComputedPitchTextBox;
    }>;
    omittedSourceIndices: number[];
  }>;
}

export interface ComputedBlockRect {
  blockId: string;
  /** Original slide.blocks position; IDs need not be unique. */
  sourceIndex: number;
  kind: SlideBlock["kind"];
  rect: PitchRect;
  /** Sub-item rects (e.g. grid cards or timeline milestone columns) */
  itemRects?: PitchRect[];
  /** Display-only content; source indexes always address the original slide. */
  contentLayout?: ComputedDenseContent;
  /** Shared chart/equation/image media and annotation regions. */
  mediaLayout?: ComputedPitchMediaLayout;
  /** Shared quote block slot geometry. */
  quoteLayout?: ComputedQuoteLayout;
  /** Shared callout block slot geometry. */
  calloutLayout?: ComputedCalloutLayout;
  /** Shared timeline milestone card geometry. */
  timelineLayout?: ComputedTimelineItem[];
  /** Shared subtree diagram and caption geometry. */
  subtreeLayout?: ComputedSubtreeLayout;
  /** Shared quadrant axis and cell geometry. */
  quadrantLayout?: ComputedQuadrantLayout;
  excerptCueRect?: PitchRect;
}

export interface ComputedPitchTextBox {
  rect: PitchRect;
  text: string;
  /** Display-only wrapping. `text` retains author newlines and semantic excerpt text. */
  lines: string[];
  fontPt: number;
  fontWeight: number;
  lineHeightPx: number;
  maxLines: number;
  excerpted: boolean;
}

export interface ComputedPitchMediaLayout {
  mediaRect: PitchRect;
  caption?: ComputedPitchTextBox;
  /** Equation-only annotation; charts own their sample note inside the chart. */
  sampleNote?: ComputedPitchTextBox;
  evidenceRect?: PitchRect;
}

export interface ComputedBulletItem {
  sourceIndex: number;
  rect: PitchRect;
  markerRect?: PitchRect;
  lead: ComputedPitchTextBox;
  detail?: ComputedPitchTextBox;
  badge?: ComputedPitchTextBox;
  statusRect?: PitchRect;
  evidenceRect?: PitchRect;
  controlsRect?: PitchRect;
}

export interface ComputedTableColumn {
  sourceIndex: number;
  rect: PitchRect;
  header: ComputedPitchTextBox;
}

export interface ComputedTableRow {
  sourceIndex: number;
  rect: PitchRect;
  controlsRect?: PitchRect;
  cells: Array<{
    sourceColumnIndex: number;
    cellRect: PitchRect;
    text: ComputedPitchTextBox;
    evidenceRect?: PitchRect;
  }>;
}

export interface ComputedCardItem {
  sourceIndex: number;
  cardId: string;
  rect: PitchRect;
  imageRect?: PitchRect;
  badge?: ComputedPitchTextBox;
  iconRect?: PitchRect;
  title: ComputedPitchTextBox;
  /** Cover metadata cards intentionally show a title only. */
  body?: ComputedPitchTextBox;
  metric?: {
    value: ComputedPitchTextBox;
    unit?: ComputedPitchTextBox;
    delta?: ComputedPitchTextBox;
    sample?: ComputedPitchTextBox;
  };
  evidenceRect?: PitchRect;
  controlsRect?: PitchRect;
}

export type ComputedDenseContent =
  | { kind: "bullets"; items: ComputedBulletItem[]; omittedSourceIndices: number[] }
  | { kind: "table"; headerRect: PitchRect; columns: ComputedTableColumn[]; rows: ComputedTableRow[];
      omittedSourceRowIndices: number[]; omittedSourceColumnIndices: number[] }
  | { kind: "cards"; items: ComputedCardItem[]; omittedSourceIndices: number[] };

export interface ComputedSlideTypography {
  headlinePt: number;
  subheadlinePt: number;
  bodyPt: number;
  cardTitlePt: number;
  captionPt: number;
}

export interface ComputedSlideLayout {
  slideId: string;
  stageWidthPx: number;
  stageHeightPx: number;
  stageWidthIn: number;
  stageHeightIn: number;
  headerRect: PitchRect;
  headerLayout: {
    eyebrow?: ComputedPitchTextBox;
    headline: ComputedPitchTextBox;
    subheadline?: ComputedPitchTextBox;
  };
  bodyRect: PitchRect;
  footerRect: PitchRect;
  footerTextRect: PitchRect;
  footerTakeaway?: ComputedPitchTextBox;
  footerEvidenceRect?: PitchRect;
  footerCounterRect: PitchRect;
  footerCounterTextRect: PitchRect;
  footerWarningRect?: PitchRect;
  grounding: PitchSlideGroundingSummary;
  blockRects: ComputedBlockRect[];
  densityTier: LayoutDensityTier;
  typography: ComputedSlideTypography;
  /** Non-mutating normalized slide with overflow safely moved into speakerNotes.overflowText */
  normalizedSlide: PitchSlideV2;
  overflowMovedToNotes: boolean;
  /** Some original detail did not fit the bounded delivery notes projection. */
  notesTruncated: boolean;
  estimatedWhitespaceRatio: number;
}

export interface ComputedDeckLayout {
  theme: PresentationThemeSpec;
  slides: ComputedSlideLayout[];
  overflowSlideCount: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function pxToIn(px: number): number {
  return round3((px / PITCH_STAGE_WIDTH_PX) * PITCH_STAGE_WIDTH_IN);
}

export function pxToInY(px: number): number {
  return round3((px / PITCH_STAGE_HEIGHT_PX) * PITCH_STAGE_HEIGHT_IN);
}

function makeRect(x: number, y: number, w: number, h: number): PitchRect {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const rw = Math.max(1, Math.round(w));
  const rh = Math.max(1, Math.round(h));
  return {
    x: rx,
    y: ry,
    w: rw,
    h: rh,
    xIn: pxToIn(rx),
    yIn: pxToInY(ry),
    wIn: pxToIn(rw),
    hIn: pxToInY(rh),
  };
}

function cloneGrounded(g: GroundedText, text?: string): GroundedText {
  return {
    ...g,
    text: text ?? g.text,
    sourceRefs: g.sourceRefs.map((r) => ({ ...r })),
  };
}

function cloneBlock(block: SlideBlock): SlideBlock {
  switch (block.kind) {
    case "cards":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          body: cloneGrounded(item.body),
          metric: item.metric ? { ...item.metric } : undefined,
        })),
      };
    case "table":
      return {
        ...block,
        columns: [...block.columns],
        rows: block.rows.map((row) => ({
          ...row,
          cells: row.cells.map((c) => cloneGrounded(c)),
        })),
      };
    case "timeline":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          detail: cloneGrounded(item.detail),
        })),
      };
    case "callout":
      return {
        ...block,
        content: cloneGrounded(block.content),
      };
    case "bullets":
      return {
        ...block,
        items: block.items.map((item) => ({
          ...item,
          detail: item.detail ? cloneGrounded(item.detail) : undefined,
        })),
      };
    case "subtree-diagram":
      return {
        ...block,
        highlightTopicIds: block.highlightTopicIds ? [...block.highlightTopicIds] : undefined,
        caption: block.caption ? cloneGrounded(block.caption) : undefined,
      };
    case "quote":
      return {
        ...block,
        implication: block.implication ? cloneGrounded(block.implication) : undefined,
      };
    case "visual-media":
      return {
        ...block,
        categories: block.categories ? [...block.categories] : undefined,
        series: block.series?.map((s) => ({ name: s.name, values: [...s.values] })),
        caption: block.caption ? cloneGrounded(block.caption) : undefined,
      };
    case "quadrant":
      return {
        ...block,
        xAxis: [block.xAxis[0], block.xAxis[1]],
        yAxis: [block.yAxis[0], block.yAxis[1]],
        quadrantLabels: block.quadrantLabels
          ? [block.quadrantLabels[0], block.quadrantLabels[1], block.quadrantLabels[2], block.quadrantLabels[3]]
          : undefined,
        items: block.items.map((item) => ({
          ...item,
          rationale: cloneGrounded(item.rationale),
        })),
      };
  }
}

function cloneSlide(slide: PitchSlideV2): PitchSlideV2 {
  return {
    ...slide,
    blocks: slide.blocks.map(cloneBlock),
    footerTakeaway: slide.footerTakeaway ? cloneGrounded(slide.footerTakeaway) : undefined,
    groundingWarnings: slide.groundingWarnings?.map((warning) => ({ ...warning })),
    speakerNotes: {
      ...slide.speakerNotes,
      talkingPoints: [...slide.speakerNotes.talkingPoints],
      caveatsAndSources: [...slide.speakerNotes.caveatsAndSources],
    },
    sourceTopicIds: [...slide.sourceTopicIds],
    sourceHashes: { ...slide.sourceHashes },
  };
}

function isMostlyCjk(text: string): boolean {
  const cjk = (text.match(/[\u3400-\u9FFF\uF900-\uFAFF]/g) ?? []).length;
  return cjk > text.length * 0.25;
}

function formatGroundedOverflow(text: GroundedText): string {
  const refs = text.sourceRefs.map((ref) =>
    `${ref.topicId}${ref.field ? `.${ref.field}` : ""}${ref.citationId ? ` / ${ref.citationId}` : ""}${ref.locator ? ` (${ref.locator})` : ""}`,
  );
  return [
    text.text,
    text.epistemic !== "source" ? `Evidence: ${text.epistemic}` : undefined,
    text.groundingWarning ? `Warning: ${text.groundingWarning}` : undefined,
    text.placeholderPrompt ? `Verify: ${text.placeholderPrompt}` : undefined,
    refs.length ? `Sources: ${[...new Set(refs)].join("; ")}` : undefined,
  ].filter(Boolean).join(" | ");
}

function formatTableRowOverflow(block: TableSlideBlock, rowIndex: number, fromColumn = 0): string {
  const row = block.rows[rowIndex];
  const cells = row.cells.slice(fromColumn).map((cell, index) =>
    `${block.columns[fromColumn + index] ?? `Column ${fromColumn + index + 1}`}: ${formatGroundedOverflow(cell)}`,
  );
  return `Row ${rowIndex + 1}${row.highlight ? " [highlighted]" : ""}: ${cells.join(" | ")}`;
}

/** Preserve substantive fields and their evidence context when a block leaves the stage. */
function appendBlockOverflow(block: SlideBlock, chunks: string[]): void {
  switch (block.kind) {
    case "cards":
      for (const item of block.items) {
        chunks.push([
          `${item.badge ? `[${item.badge}] ` : ""}${item.title}: ${formatGroundedOverflow(item.body)}`,
          item.metric ? `Metric: ${item.metric.value}${item.metric.unit ?? ""}` : undefined,
          item.metric?.delta ? `Change: ${item.metric.delta}` : undefined,
          item.metric?.sample ? `Sample: ${item.metric.sample}` : undefined,
          item.imageResourceId ? `Image: ${item.imageResourceId}` : undefined,
          item.imageUrl,
          item.imageAlt,
          item.imageSourceUrl ? `Image source: ${item.imageSourceUrl}` : undefined,
        ].filter(Boolean).join(" | "));
      }
      break;
    case "bullets":
      for (const item of block.items) {
        chunks.push(`${[item.badge, item.status].filter(Boolean).map((value) => `[${value}] `).join("")}${item.lead}${item.detail ? ` — ${formatGroundedOverflow(item.detail)}` : ""}`);
      }
      break;
    case "timeline":
      for (const item of block.items) {
        chunks.push([
          `${item.step} ${item.title}${item.timeframe ? ` (${item.timeframe})` : ""}: ${formatGroundedOverflow(item.detail)}`,
          item.owner ? `Owner: ${item.owner}` : undefined,
          item.status ? `Status: ${item.status}` : undefined,
        ].filter(Boolean).join(" | "));
      }
      break;
    case "table":
      chunks.push(`Table${block.tableRole ? ` (${block.tableRole})` : ""}: ${block.columns.join(" | ")}`);
      block.rows.forEach((_, index) => chunks.push(formatTableRowOverflow(block, index)));
      break;
    case "callout":
      chunks.push(`${block.label} [${block.tone}]: ${formatGroundedOverflow(block.content)}`);
      break;
    case "quote":
      chunks.push([
        `"${block.verbatim}" — ${block.attribution}`,
        block.citationId ? `Citation: ${block.citationId}` : undefined,
        block.locator,
        block.implication ? `Implication: ${formatGroundedOverflow(block.implication)}` : undefined,
      ].filter(Boolean).join(" | "));
      break;
    case "subtree-diagram":
      chunks.push([
        `Subtree diagram: ${block.rootTopicId} (depth ${block.maxDepth})`,
        block.structureOverride,
        block.highlightTopicIds?.length ? `Highlights: ${block.highlightTopicIds.join(", ")}` : undefined,
        block.caption ? formatGroundedOverflow(block.caption) : undefined,
      ].filter(Boolean).join(" | "));
      break;
    case "visual-media":
      chunks.push([
        `Visual media: ${block.mediaKind}${block.chartType ? ` (${block.chartType})` : ""}`,
        block.caption ? formatGroundedOverflow(block.caption) : undefined,
        block.categories?.length ? `Categories: ${block.categories.join(", ")}` : undefined,
        ...(block.series ?? []).map((series) => `${series.name}: ${series.values.join(", ")}`),
        block.unit ? `Unit: ${block.unit}` : undefined,
        block.sampleNote ? `Sample: ${block.sampleNote}` : undefined,
        block.latex,
        block.resourceId ? `Image: ${block.resourceId}` : undefined,
        block.imageUrl,
        block.imageSourceUrl ? `Image source: ${block.imageSourceUrl}` : undefined,
      ].filter(Boolean).join(" | "));
      break;
    case "quadrant":
      chunks.push(`Quadrant axes: X ${block.xAxis.join(" → ")}; Y ${block.yAxis.join(" → ")}${block.quadrantLabels ? ` | Labels: ${block.quadrantLabels.join(", ")}` : ""}`);
      for (const item of block.items) {
        chunks.push(`[${item.quadrant.toUpperCase()}] ${item.label}${item.badge ? ` [${item.badge}]` : ""}: ${formatGroundedOverflow(item.rationale)}`);
      }
      break;
  }
}

/**
 * Splits overly verbose on-slide text at a clean boundary and returns
 * `{ kept, overflow }` so detail moves to `speakerNotes.overflowText` cleanly.
 */
function trimWithOverflow(
  text: string,
  maxLatinChars: number,
  maxCjkChars: number,
  label: string,
  overflowChunks: string[],
  grounding?: GroundedText,
): string {
  const clean = text.trim();
  const limit = isMostlyCjk(clean) ? maxCjkChars : maxLatinChars;
  if (clean.length <= limit) return clean;

  // Try to cut cleanly at sentence or word boundary
  const slice = clean.slice(0, limit);
  const sentenceBreak = Math.max(
    slice.lastIndexOf("。"),
    slice.lastIndexOf("；"),
    slice.lastIndexOf(". "),
    slice.lastIndexOf("; "),
  );
  let kept: string;
  if (sentenceBreak >= Math.floor(limit * 0.55)) {
    kept = slice.slice(0, sentenceBreak + 1).trim();
  } else {
    const spaceBreak = slice.lastIndexOf(" ");
    kept = (spaceBreak >= Math.floor(limit * 0.65) ? slice.slice(0, spaceBreak) : slice).trim();
    if (!/[。！？.!?…]$/.test(kept)) kept += "…";
  }

  overflowChunks.push(`${label}: ${grounding ? formatGroundedOverflow({ ...grounding, text: clean }) : clean}`);
  return kept;
}

function measureTextLineCount(
  measurer: TextMeasurer,
  text: string,
  fontPt: number,
  fontWeight: number,
  maxWidthPx: number,
): number {
  if (!text.trim()) return 0;
  // Convert pt to virtual 1600x900 px (120 DPI => 1 pt = 120/72 ≈ 1.667 px)
  const fontSizePx = fontPt * (PITCH_PX_PER_INCH / 72);
  return measurer.measurePlainText(text, {
    fontSize: fontSizePx,
    fontWeight,
    maxWidth: Math.max(80, maxWidthPx),
  }).lines.length;
}

/**
 * Enforces hard per-archetype density caps without mutating the caller's slide.
 * Excess items or long prose are cleanly preserved in `speakerNotes.overflowText`.
 */
function enforceDensityCaps(
  slide: PitchSlideV2,
  measurer: TextMeasurer,
): { normalized: PitchSlideV2; overflowMovedToNotes: boolean; headerPressure: boolean; itemPressure: number;
  headerOverflow: string[]; blockOverflow: Map<number, string[]> } {
  const normalized = cloneSlide(slide);
  const overflowChunks: string[] = [];
  const blockOverflow = new Map<number, string[]>();

  // Retain the existing typography pressure without discarding header source
  // before the final two-line geometry is known.
  const headlineLines = measureTextLineCount(measurer, normalized.headline, 32, 700, 1456);
  const headlineLimit = isMostlyCjk(normalized.headline.trim()) ? 40 : 86;
  const subtitleLimit = isMostlyCjk(normalized.subheadline?.trim() ?? "") ? 60 : 130;
  const headerPressure = ((headlineLines > 2 || normalized.headline.length > 110) && normalized.headline.trim().length > headlineLimit) ||
    (normalized.subheadline?.trim().length ?? 0) > subtitleLimit;

  let totalItems = 0;

  // Preserve any 4th+ block cleanly in speakerNotes.overflowText rather than silently dropping it
  const droppedBlocks = normalized.blocks.slice(3);
  for (const [index, dropped] of droppedBlocks.entries()) {
    const chunks: string[] = [];
    appendBlockOverflow(dropped, chunks);
    blockOverflow.set(index + 3, chunks);
  }

  normalized.blocks = normalized.blocks.slice(0, 3).map((block, index) => {
    const overflowChunks: string[] = [];
    blockOverflow.set(index, overflowChunks);
    switch (block.kind) {
      case "cards": {
        const cap = slide.archetype === "kpi-scorecard" ? 4 : slide.archetype === "executive-thesis" ? 4 : 6;
        const keptItems = block.items.slice(0, cap);
        const droppedItems = block.items.slice(cap);
        appendBlockOverflow({ ...block, items: droppedItems }, overflowChunks);
        const trimmedItems = keptItems.map((card) => ({
          ...card,
          title: trimWithOverflow(card.title, 54, 24, card.title, overflowChunks),
          body: {
            ...card.body,
            text: trimWithOverflow(card.body.text, 145, 72, card.title, overflowChunks, card.body),
          },
        }));
        totalItems += trimmedItems.length;
        return { ...block, items: trimmedItems } satisfies CardsSlideBlock;
      }

      case "bullets": {
        const cap = 5;
        const keptItems = block.items.slice(0, cap);
        const droppedItems = block.items.slice(cap);
        appendBlockOverflow({ ...block, items: droppedItems }, overflowChunks);
        const trimmedItems = keptItems.map((item) => ({
          ...item,
          lead: trimWithOverflow(item.lead, 90, 42, item.lead, overflowChunks),
          detail: item.detail
            ? {
                ...item.detail,
                text: trimWithOverflow(item.detail.text, 130, 64, item.lead, overflowChunks, item.detail),
              }
            : undefined,
        }));
        totalItems += trimmedItems.length;
        return { ...block, items: trimmedItems } satisfies BulletsSlideBlock;
      }

      case "timeline": {
        const cap = 5;
        const keptItems = block.items.slice(0, cap);
        const droppedItems = block.items.slice(cap);
        appendBlockOverflow({ ...block, items: droppedItems }, overflowChunks);
        const trimmedItems = keptItems.map((item) => ({
          ...item,
          title: trimWithOverflow(item.title, 48, 22, item.title, overflowChunks),
          detail: {
            ...item.detail,
            text: trimWithOverflow(item.detail.text, 110, 54, item.title, overflowChunks, item.detail),
          },
        }));
        totalItems += trimmedItems.length;
        return { ...block, items: trimmedItems } satisfies TimelineSlideBlock;
      }

      case "table": {
        const maxCols = 5;
        const maxRows = 6;
        const cols = block.columns.slice(0, maxCols);
        const keptRows = block.rows.slice(0, maxRows);
        if (block.columns.length > maxCols) {
          overflowChunks.push(`Additional table columns: ${block.columns.slice(maxCols).join(" | ")}`);
        }
        block.rows.forEach((row, index) => {
          if (index >= maxRows) overflowChunks.push(formatTableRowOverflow(block, index));
          else if (row.cells.length > maxCols) overflowChunks.push(formatTableRowOverflow(block, index, maxCols));
        });
        const trimmedRows = keptRows.map((row) => ({
          ...row,
          cells: row.cells.slice(0, maxCols).map((cell, ci) => ({
            ...cell,
            text: trimWithOverflow(cell.text, 90, 44, cols[ci] ?? `Col ${ci + 1}`, overflowChunks, cell),
          })),
        }));
        totalItems += trimmedRows.length;
        return { ...block, columns: cols, rows: trimmedRows } satisfies TableSlideBlock;
      }

      case "callout": {
        totalItems += 1;
        return {
          ...block,
          content: {
            ...block.content,
            text: trimWithOverflow(block.content.text, 220, 110, block.label, overflowChunks, block.content),
          },
        } satisfies CalloutSlideBlock;
      }

      case "quadrant": {
        const cap = 12;
        const keptItems = block.items.slice(0, cap);
        const droppedItems = block.items.slice(cap);
        if (droppedItems.length) appendBlockOverflow({ ...block, items: droppedItems }, overflowChunks);
        const trimmedItems = keptItems.map((item) => ({
          ...item,
          label: trimWithOverflow(item.label, 48, 22, item.label, overflowChunks),
          rationale: {
            ...item.rationale,
            text: trimWithOverflow(item.rationale.text, 96, 46, item.label, overflowChunks, item.rationale),
          },
        }));
        totalItems += Math.min(4, trimmedItems.length);
        return { ...block, items: trimmedItems } satisfies QuadrantSlideBlock;
      }

      case "subtree-diagram":
      case "quote":
      case "visual-media":
      default:
        totalItems += 1;
        return block;
    }
  });

  return {
    normalized,
    headerPressure,
    overflowMovedToNotes: overflowChunks.length > 0 || [...blockOverflow.values()].some(chunks => chunks.length > 0),
    itemPressure: totalItems,
    headerOverflow: overflowChunks,
    blockOverflow,
  };
}

function assignDeliveryOverflow(slide: PitchSlideV2, chunks: string[]): boolean {
  if (!chunks.length) return false;
  const existing = slide.speakerNotes.overflowText?.trim() ?? "";
  const existingLines = new Set(existing.split("\n"));
  const entries = [existing, ...chunks.filter(chunk => !existingLines.has(chunk))].filter(Boolean);
  const combined = entries.join("\n");
  if (combined.length <= 2400) {
    slide.speakerNotes.overflowText = combined;
    return false;
  }
  const notice = isMostlyCjk(slide.headline)
    ? "[部分内容超过备注容量，请核对原始资料后再交付。]"
    : "[Some detail exceeds the notes limit. Review the original material before delivery.]";
  const budget = 2400 - notice.length - 1;
  const kept: string[] = [];
  let length = 0;
  for (const entry of entries) {
    const available = budget - length - (kept.length ? 1 : 0);
    if (entry.length <= available) {
      kept.push(entry);
      length += entry.length + (kept.length > 1 ? 1 : 0);
    } else {
      // Keep ordered complete records where possible; a first oversized record
      // gets a Unicode-safe prefix followed by an explicit capacity notice.
      if (!kept.length && available > 0) {
        let prefix = "";
        for (const char of entry) {
          if (prefix.length + char.length > available) break;
          prefix += char;
        }
        kept.push(prefix);
      }
      break;
    }
  }
  slide.speakerNotes.overflowText = [...kept, notice].join("\n");
  return true;
}

function layoutCardGrid(
  body: PitchRect,
  items: CardsSlideBlock["items"],
  variant?: string,
  archetype?: PitchSlideV2["archetype"],
): PitchRect[] {
  const n = items.length;
  const gap = 22;
  if (n <= 0) return [];
  if (n === 1) return [makeRect(body.x, body.y, body.w, body.h)];

  // Hero Cover metadata cards: crisp single-row glass metadata strip (max 4 cols)
  if (archetype === "hero-cover") {
    const cols = Math.min(4, n);
    const colW = (body.w - gap * (cols - 1)) / cols;
    const stripH = Math.min(136, body.h);
    const stripY = body.y + Math.max(0, body.h - stripH);
    return Array.from({ length: cols }, (_, col) =>
      makeRect(body.x + col * (colW + gap), stripY, colW, stripH),
    );
  }

  // KPI scorecard: single horizontal hero strip (2-up, 3-up, or 4-up) for high visual impact
  if (archetype === "kpi-scorecard" && n <= 4) {
    const colW = (body.w - gap * (n - 1)) / n;
    return Array.from({ length: n }, (_, col) =>
      makeRect(body.x + col * (colW + gap), body.y, colW, body.h),
    );
  }

  // Executive thesis supporting pillars: horizontal 2-up, 3-up, or 4-up row beneath the governing thesis
  if (archetype === "executive-thesis" && n <= 4 && variant !== "decision-brief") {
    const colW = (body.w - gap * (n - 1)) / n;
    return Array.from({ length: n }, (_, col) =>
      makeRect(body.x + col * (colW + gap), body.y, colW, body.h),
    );
  }

  // Asymmetric 1+2 bento when 3 cards and variant requests bento-1+2
  if (n === 3 && (variant === "bento-1+2" || items[0]?.span === 2)) {
    const leftW = Math.round((body.w - gap) * 0.46);
    const rightW = body.w - gap - leftW;
    const rightH = Math.round((body.h - gap) / 2);
    return [
      makeRect(body.x, body.y, leftW, body.h),
      makeRect(body.x + leftW + gap, body.y, rightW, rightH),
      makeRect(body.x + leftW + gap, body.y + rightH + gap, rightW, body.h - rightH - gap),
    ];
  }

  // Asymmetric 1+3 feature-first bento when 4 cards and variant requests bento-1+3 or first card spans 2
  if (n === 4 && (variant === "bento-1+3" || items[0]?.span === 2)) {
    const leftW = Math.round((body.w - gap) * 0.42);
    const rightW = body.w - gap - leftW;
    const rightH = Math.round((body.h - gap * 2) / 3);
    return [
      makeRect(body.x, body.y, leftW, body.h),
      makeRect(body.x + leftW + gap, body.y, rightW, rightH),
      makeRect(body.x + leftW + gap, body.y + rightH + gap, rightW, rightH),
      makeRect(body.x + leftW + gap, body.y + (rightH + gap) * 2, rightW, body.h - (rightH + gap) * 2),
    ];
  }

  const cols = n === 2 ? 2 : n === 3 ? 3 : n === 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const cellW = (body.w - gap * (cols - 1)) / cols;
  const cellH = (body.h - gap * (rows - 1)) / rows;

  const rects: PitchRect[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const isLastRow = row === rows - 1;
    const itemsInRow = isLastRow ? n - row * cols : cols;
    const rowCellW =
      itemsInRow < cols ? (body.w - gap * (itemsInRow - 1)) / itemsInRow : cellW;
    rects.push(
      makeRect(
        body.x + col * (rowCellW + gap),
        body.y + row * (cellH + gap),
        rowCellW,
        cellH,
      ),
    );
  }
  return rects;
}

/**
 * Computes canonical 2×2 quadrant plot cell rects ordered as `[q1, q2, q3, q4]`
 * where q1=top-right, q2=top-left, q3=bottom-left, q4=bottom-right, leaving
 * clean gutters for Y-axis (left) and X-axis (bottom) labels.
 */
function layoutQuadrantCells(body: PitchRect): PitchRect[] {
  const yAxisGutter = 58;
  const xAxisGutter = 44;
  const gap = 16;
  const plotX = body.x + yAxisGutter;
  const plotY = body.y;
  const plotW = Math.max(200, body.w - yAxisGutter);
  const plotH = Math.max(160, body.h - xAxisGutter);
  const cellW = (plotW - gap) / 2;
  const cellH = (plotH - gap) / 2;

  return [
    makeRect(plotX + cellW + gap, plotY, cellW, cellH), // q1: top-right
    makeRect(plotX, plotY, cellW, cellH), // q2: top-left
    makeRect(plotX, plotY + cellH + gap, cellW, cellH), // q3: bottom-left
    makeRect(plotX + cellW + gap, plotY + cellH + gap, cellW, cellH), // q4: bottom-right
  ];
}

function layoutBlockItems(
  blk: SlideBlock,
  rect: PitchRect,
  variant?: string,
  archetype?: PitchSlideV2["archetype"],
): PitchRect[] | undefined {
  if (blk.kind === "cards") return layoutCardGrid(rect, blk.items, variant, archetype);
  if (blk.kind === "timeline") return layoutTimelineItems(rect, blk.items.length);
  if (blk.kind === "quadrant") return layoutQuadrantCells(rect);
  return undefined;
}

function layoutTimelineItems(body: PitchRect, count: number): PitchRect[] {
  if (count <= 0) return [];
  const gap = 18;
  const colW = (body.w - gap * (count - 1)) / count;
  const topOffset = 52; // leaves clean room for the horizontal timeline connector track
  const cardH = Math.max(140, body.h - topOffset);
  return Array.from({ length: count }, (_, idx) =>
    makeRect(body.x + idx * (colW + gap), body.y + topOffset, colW, cardH),
  );
}

const DENSE_CAPTION_PT = 11;
const DENSE_CHROME_H = 26;
const DENSE_CUE_H = 28;
const denseLineHeight = (fontPt: number) => fontPt === DENSE_CAPTION_PT ? DENSE_CHROME_H
  : Math.ceil(fontPt * PITCH_PX_PER_INCH / 72 * 1.45);
const pitchGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const hasEvidence = (text?: GroundedText) => Boolean(text &&
  (text.sourceRefs.length || text.epistemic !== "source" || text.groundingWarning));

function pitchTextWidth(value: string, fontPt: number, fontWeight: number, measurer: TextMeasurer): number {
  if (!value) return 0;
  const fontSize = fontPt * PITCH_PX_PER_INCH / 72;
  // The generic map measurer uses an average 0.58em for Latin characters. That
  // underestimates runs such as W/M (about 1em in Inter/YaHei/Segoe UI), even with
  // horizontal tolerance. Keep a conservative glyph-width floor for delivery
  // fonts without changing mind-map sizing or depending on browser-only APIs.
  let em = 0;
  for (const char of value) {
    if (char === "\u200C" || char === "\u200D" || /\p{Mark}/u.test(char)) continue;
    if (char === "\t") em += 8 * 0.36;
    else if (char === " ") em += 0.36;
    else if (/[MWmw@%&]/u.test(char)) em += 1.12;
    else if (/[A-Z]/u.test(char)) em += 0.84;
    else if (/[a-z0-9]/u.test(char)) em += 0.65;
    else if (/[\u0021-\u007E]/u.test(char)) em += 0.6;
    else em += 1.1; // CJK/full-width glyphs, ellipsis and fallback symbols.
  }
  // Canonically equivalent combining sequences occupy the same painted glyphs;
  // normalize only this measurement input, never the source or delivered text.
  const measured = measurer.measurePlainText(value.normalize("NFC"), { fontSize, fontWeight, maxWidth: Number.POSITIVE_INFINITY }).width;
  return Math.max(measured, em * fontSize * (fontWeight >= 600 ? 1.05 : 1));
}

/** Tokenize only at grapheme boundaries, including long URLs and joined emoji. */
function pitchTextTokens(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let space = false;
  for (const { segment } of pitchGraphemes.segment(text)) {
    const nextSpace = /^\s+$/u.test(segment);
    const wide = /^[\u3000-\u303F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/u.test(segment);
    if (current && (nextSpace !== space || wide)) { tokens.push(current); current = ""; }
    current += segment;
    space = nextSpace;
    if (wide || segment === "/" || segment === "-") { tokens.push(current); current = ""; }
  }
  if (current) tokens.push(current);
  return tokens;
}

interface PitchTextLinePlan {
  lines: string[];
  widthFits: boolean;
}

function wrapPitchText(text: string, width: number, measure: (value: string) => number): PitchTextLinePlan {
  const lines: string[] = [];
  if (!text) return { lines, widthFits: true };
  for (const paragraph of text.split(/\r\n|[\r\n\u2028\u2029]/u)) {
    const wrapped: string[] = [];
    let current = "";
    for (const token of pitchTextTokens(paragraph)) {
      if (measure(current + token) <= width) { current += token; continue; }
      if (current) { wrapped.push(current.trimEnd()); current = ""; }
      if (/^\s+$/u.test(token)) continue;
      if (measure(token) <= width) { current = token; continue; }
      for (const { segment } of pitchGraphemes.segment(token)) {
        if (current && measure(current + segment) > width) { wrapped.push(current); current = ""; }
        current += segment;
      }
    }
    if (current || !wrapped.length) wrapped.push(current);
    lines.push(...wrapped);
  }
  return { lines, widthFits: lines.every(line => measure(line) <= width) };
}

function pitchTextWidthBudget(width: number, multiline: boolean): number {
  // Keep the native 2pt right inset in addition to the delivery-font guard.
  return Math.max(1, (width - (multiline ? 2 * PITCH_PX_PER_INCH / 72 : 0)) * 0.9);
}

function pitchTextLineCount(text: string, width: number, fontPt: number, fontWeight: number, measurer: TextMeasurer): number {
  const plan = wrapPitchText(text, pitchTextWidthBudget(width, true), value => pitchTextWidth(value, fontPt, fontWeight, measurer));
  return plan.widthFits ? plan.lines.length : Number.POSITIVE_INFINITY;
}

function fitPitchText(text: string, width: number, maxLines: number, fontPt: number, fontWeight: number, measurer: TextMeasurer) {
  const clean = text.trim();
  const widths = new Map<string, number>();
  const measure = (value: string) => {
    let result = widths.get(value);
    if (result === undefined) { result = pitchTextWidth(value, fontPt, fontWeight, measurer); widths.set(value, result); }
    return result;
  };
  const wrap = (value: string) => wrapPitchText(value, pitchTextWidthBudget(width, maxLines > 1), measure);
  const fits = (plan: PitchTextLinePlan) => plan.widthFits && plan.lines.length <= maxLines;
  let visible = clean;
  let plan = wrap(visible);
  if (!fits(plan)) {
    const graphemes = [...pitchGraphemes.segment(clean)].map(part => part.segment);
    let low = 0;
    let high = graphemes.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(wrap(graphemes.slice(0, mid).join("").trimEnd() + "…"))) low = mid;
      else high = mid - 1;
    }
    let prefix = graphemes.slice(0, low).join("").trimEnd();
    const boundary = Math.max(prefix.lastIndexOf(" "), prefix.lastIndexOf("。"), prefix.lastIndexOf("; "));
    if (boundary >= prefix.length * 0.65) prefix = prefix.slice(0, boundary).trimEnd();
    const kept = [...pitchGraphemes.segment(prefix)].map(part => part.segment);
    visible = "";
    plan = wrap(visible);
    while (kept.length) {
      const candidate = kept.join("").trimEnd() + "…";
      const candidatePlan = wrap(candidate);
      // Fitting the total box is insufficient: never deliver an ellipsis-only
      // final line after either an authored newline or a soft wrap.
      if (fits(candidatePlan) && candidatePlan.lines.at(-1)?.trim() !== "…") {
        visible = candidate;
        plan = candidatePlan;
        break;
      }
      kept.pop();
    }
  }
  return { text: visible, lines: plan.lines, excerpted: visible !== clean };
}

function fittedText(text: string, rect: PitchRect, fontPt: number, fontWeight: number,
  measurer: TextMeasurer, lineLimit = Number.POSITIVE_INFINITY): ComputedPitchTextBox {
  const lineHeightPx = denseLineHeight(fontPt);
  const maxLines = Math.max(0, Math.min(lineLimit, Math.floor(rect.h / lineHeightPx)));
  const fitted = fitPitchText(text, rect.w, maxLines, fontPt, fontWeight, measurer);
  return { rect, text: fitted.text, lines: fitted.lines, fontPt, fontWeight, lineHeightPx, maxLines, excerpted: fitted.excerpted };
}

function textRect(x: number, y: number, w: number, h: number): PitchRect {
  return makeRect(x, y, Math.max(1, w), Math.max(1, h));
}

/** Fits a footer takeaway or sheet-title fallback to the same single-line slot. */
export function fitPitchFooterText(text: string,
  layout: Pick<ComputedSlideLayout, "footerTextRect" | "footerEvidenceRect" | "typography">,
  fontWeight = 400, measurer: TextMeasurer = new HeadlessTextMeasurer()): ComputedPitchTextBox {
  const { footerTextRect: rect, footerEvidenceRect, typography } = layout;
  const lineHeight = denseLineHeight(typography.captionPt);
  const width = footerEvidenceRect ? footerEvidenceRect.x - rect.x - 12 : rect.w;
  return fittedText(text, textRect(rect.x, rect.y + (rect.h - lineHeight) / 2, width, lineHeight),
    typography.captionPt, fontWeight, measurer, 1);
}

function headerLineCount(text: string, width: number, fontPt: number, weight: number, measurer: TextMeasurer): number {
  return Math.max(1, Math.min(2, pitchTextLineCount(text, width, fontPt, weight, measurer)));
}

function layoutHeader(slide: PitchSlideV2, rect: PitchRect, typography: ComputedSlideTypography,
  theme: PresentationThemeSpec, measurer: TextMeasurer): ComputedSlideLayout["headerLayout"] {
  const dramatic = slide.archetype === "hero-cover" || slide.archetype === "section-divider";
  const inset = !dramatic && theme.headerRuleStyle === "left-bar" ? 20 : 0;
  const x = rect.x + inset;
  const width = rect.w - inset;
  let y = rect.y;
  const eyebrowPt = slide.archetype === "section-divider" ? 16 : typography.captionPt;
  const eyebrow = slide.eyebrow ? fittedText(slide.eyebrow,
    textRect(x, y, width, denseLineHeight(eyebrowPt)), eyebrowPt, 700, measurer, 1) : undefined;
  if (eyebrow) y += eyebrow.rect.h + (dramatic ? 12 : 8);
  const gap = dramatic ? 18 : 12;
  const subtitleReserve = slide.subheadline ? denseLineHeight(typography.subheadlinePt) + gap : 0;
  const headlineH = Math.min(headerLineCount(slide.headline, width, typography.headlinePt, 700, measurer) * denseLineHeight(typography.headlinePt),
    rect.y + rect.h - y - subtitleReserve);
  const headline = fittedText(slide.headline, textRect(x, y, width, headlineH), typography.headlinePt, 700, measurer, 2);
  y += headline.rect.h + gap;
  const subheadline = slide.subheadline ? fittedText(slide.subheadline,
    textRect(x, y, width, rect.y + rect.h - y), typography.subheadlinePt, 400, measurer, 2) : undefined;
  return { eyebrow, headline, subheadline };
}

function layoutDenseBullets(source: BulletsSlideBlock, candidate: BulletsSlideBlock,
  rect: PitchRect, typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedDenseContent {
  const gap = 10;
  const titleH = denseLineHeight(typography.cardTitlePt);
  const bodyH = denseLineHeight(typography.bodyPt);
  let count = candidate.items.length;
  const required = (index: number) => 16 + titleH + (source.items[index].detail ? bodyH + 5 : 0) +
    (source.items[index].badge || source.items[index].status ? DENSE_CHROME_H + 4 : 0) +
    (hasEvidence(source.items[index].detail) ? DENSE_CHROME_H + 4 : 0);
  while (count > 0 && source.items.slice(0, count).some((_, index) => required(index) > (rect.h - gap * (count - 1)) / count)) count--;
  const height = count ? (rect.h - gap * (count - 1)) / count : 0;
  const items = source.items.slice(0, count).map((item, sourceIndex): ComputedBulletItem => {
    const r = makeRect(rect.x, rect.y + sourceIndex * (height + gap), rect.w, height);
    const x = r.x + 60;
    const width = r.w - 76;
    let y = r.y + 8;
    const controlsRect = makeRect(r.x + r.w - 42, y, 26, 26);
    const lead = fittedText(item.lead, textRect(x, y, width - 34, titleH), typography.cardTitlePt, 700, measurer, 1);
    y += titleH + 5;
    let statusRect: PitchRect | undefined;
    let badge: ComputedPitchTextBox | undefined;
    if (item.status || item.badge) {
      if (item.status) statusRect = makeRect(x, y, Math.min(160, width), DENSE_CHROME_H);
      if (item.badge) badge = fittedText(item.badge,
        textRect(x + (statusRect ? statusRect.w + 8 : 0), y, width - (statusRect ? statusRect.w + 8 : 0), DENSE_CHROME_H),
        DENSE_CAPTION_PT, 600, measurer, 1);
      y += DENSE_CHROME_H + 4;
    }
    const evidenceRect = hasEvidence(item.detail) ? makeRect(x, r.y + r.h - 8 - DENSE_CHROME_H, width, DENSE_CHROME_H) : undefined;
    const detailBottom = evidenceRect ? evidenceRect.y - 4 : r.y + r.h - 8;
    const detail = item.detail ? fittedText(item.detail.text, textRect(x, y, width, detailBottom - y), typography.bodyPt, 400, measurer) : undefined;
    return { sourceIndex, rect: r, markerRect: makeRect(r.x + 16, r.y + 8, 32, 32), lead, detail, badge, statusRect, evidenceRect, controlsRect };
  });
  return { kind: "bullets", items, omittedSourceIndices: source.items.map((_, index) => index).slice(count) };
}

function makeTableRect(left: number, top: number, right: number, bottom: number): PitchRect {
  const x = Math.round(left), y = Math.round(top);
  const endX = Math.round(right), endY = Math.round(bottom);
  const rect = makeRect(x, y, endX - x, endY - y);
  // Native tables accumulate cell sizes; HTML positions each cell absolutely.
  // Derive both units from shared edges so neither pixel nor inch rounding accumulates.
  return { ...rect, wIn: round3(pxToIn(endX) - rect.xIn), hIn: round3(pxToInY(endY) - rect.yIn) };
}

function layoutDenseTable(source: TableSlideBlock, candidate: TableSlideBlock,
  rect: PitchRect, typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedDenseContent {
  const columnCount = Math.min(candidate.columns.length, Math.max(2, Math.floor(rect.w / 140)));
  const headerH = Math.min(rect.h, denseLineHeight(DENSE_CAPTION_PT) * 2 + 16);
  const headerRect = makeTableRect(rect.x, rect.y, rect.x + rect.w, rect.y + headerH);
  const widths = candidate.columns.slice(0, columnCount).map((_, index) => columnCount >= 3
    ? rect.w * (index === 0 ? 0.26 : 0.74 / (columnCount - 1)) : rect.w / columnCount);
  let columnX = rect.x;
  const columns = widths.map((width, sourceIndex): ComputedTableColumn => {
    const r = makeTableRect(columnX, rect.y, columnX + width, rect.y + headerH);
    columnX += width;
    return { sourceIndex, rect: r, header: fittedText(source.columns[sourceIndex],
      textRect(r.x + 14, r.y + 8, r.w - 28, r.h - 16), DENSE_CAPTION_PT, 700, measurer, 2) };
  });
  const bodyH = Math.max(0, rect.h - headerH);
  let count = candidate.rows.length;
  const required = (index: number) => denseLineHeight(typography.bodyPt) + 16 +
    (source.rows[index].cells.some(hasEvidence) ? DENSE_CHROME_H + 4 : 0);
  while (count > 0 && source.rows.slice(0, count).some((_, index) => required(index) > bodyH / count)) count--;
  const rowH = count ? bodyH / count : 0;
  const rows = source.rows.slice(0, count).map((row, sourceIndex): ComputedTableRow => {
    const rowRect = makeTableRect(rect.x, rect.y + headerH + sourceIndex * rowH,
      rect.x + rect.w, rect.y + headerH + (sourceIndex + 1) * rowH);
    const controlsRect = makeRect(rowRect.x + rowRect.w - 30, rowRect.y + 4, 26, 26);
    return { sourceIndex, rect: rowRect, controlsRect, cells: columns.map((column, sourceColumnIndex) => {
      const cell = row.cells[sourceColumnIndex];
      const cellRect = makeTableRect(column.rect.x, rowRect.y, column.rect.x + column.rect.w, rowRect.y + rowRect.h);
      const width = cellRect.w - 28 - (sourceColumnIndex === columnCount - 1 ? 30 : 0);
      const evidenceRect = hasEvidence(cell)
        ? makeRect(cellRect.x + 14, cellRect.y + cellRect.h - 8 - DENSE_CHROME_H, width, DENSE_CHROME_H) : undefined;
      return { sourceColumnIndex, cellRect, evidenceRect, text: fittedText(cell?.text ?? "", textRect(cellRect.x + 14, cellRect.y + 8,
        width, (evidenceRect ? evidenceRect.y - 4 : cellRect.y + cellRect.h - 8) - (cellRect.y + 8)),
        typography.bodyPt, sourceColumnIndex === 0 ? 700 : 400, measurer) };
    }) };
  });
  return { kind: "table", headerRect, columns, rows,
    omittedSourceRowIndices: source.rows.map((_, index) => index).slice(count),
    omittedSourceColumnIndices: source.columns.map((_, index) => index).slice(columnCount) };
}

function layoutDenseCards(source: CardsSlideBlock, candidate: CardsSlideBlock, rect: PitchRect,
  slide: PitchSlideV2, typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedDenseContent {
  const cover = slide.archetype === "hero-cover";
  const kpi = slide.archetype === "kpi-scorecard";
  const titlePt = cover ? 16 : typography.cardTitlePt;
  const titleLine = denseLineHeight(titlePt);
  const bodyLine = denseLineHeight(typography.bodyPt);
  let count = Math.min(candidate.items.length, cover ? 4 : 6);
  let rects: PitchRect[] = [];
  while (count > 0) {
    rects = layoutCardGrid(rect, source.items.slice(0, count), slide.variant, slide.archetype);
    const fits = rects.every((r, index) => {
      const item = source.items[index];
      const image = !cover && !kpi && Boolean(item.imageResourceId || item.imageUrl);
      const minHeight = 32 + (cover ? 0 : DENSE_CHROME_H + 4) + (item.badge ? DENSE_CHROME_H + 4 : 0) +
        titleLine + (cover ? 0 : bodyLine + 6) + (hasEvidence(item.body) && !cover ? DENSE_CHROME_H + 4 : 0) + (image ? 80 : 0);
      return r.h >= minHeight && r.w >= (cover ? 180 : 220);
    });
    if (fits) break;
    count--;
  }
  const items = source.items.slice(0, count).map((item, sourceIndex): ComputedCardItem => {
    const r = rects[sourceIndex];
    const x = r.x + 16;
    const width = r.w - 32;
    let y = r.y + 16;
    const controlsRect = cover ? undefined : makeRect(x, y, width, DENSE_CHROME_H);
    if (controlsRect) y += DENSE_CHROME_H + 4;
    const hasImage = !cover && !kpi && Boolean(item.imageResourceId || item.imageUrl);
    const evidenceRect = hasEvidence(item.body) && !cover ? makeRect(x, r.y + r.h - 16 - DENSE_CHROME_H, width, DENSE_CHROME_H) : undefined;
    const bottom = evidenceRect ? evidenceRect.y - 4 : r.y + r.h - 16;
    let imageRect: PitchRect | undefined;
    if (hasImage) {
      const maximum = bottom - y - titleLine - bodyLine - 12 - (item.badge ? DENSE_CHROME_H + 4 : 0);
      const imageH = Math.min(180, Math.max(72, Math.floor(r.h * 0.3)), maximum);
      imageRect = makeRect(x, y, width, imageH);
      y += imageH + 8;
    }
    let badge: ComputedPitchTextBox | undefined;
    if (item.badge) {
      badge = fittedText(item.badge, textRect(x, y, width, DENSE_CHROME_H), DENSE_CAPTION_PT, 700, measurer, 1);
      y += DENSE_CHROME_H + 4;
    }
    let metric: ComputedCardItem["metric"];
    if (item.metric && !cover) {
      // Reserve primary metric room before secondary prose so short KPI values
      // are never omitted while body text still has lines; keep title + floor >= 15pt.
      const kpiReserveBody = kpi ? 0 : bodyLine + 6;
      const available = Math.max(0, bottom - y - titleLine - kpiReserveBody - 6);
      const valueWidth = item.metric.unit ? width * 0.62 : width;
      for (let fontPt = kpi ? 34 : 23; fontPt >= 15; fontPt--) {
        const lineH = denseLineHeight(fontPt);
        const height = Math.min(available, lineH * 2);
        if (height < lineH) continue;
        const value = fittedText(item.metric.value, textRect(x, y, valueWidth, height), fontPt, 800, measurer, 2);
        const unit = item.metric.unit ? fittedText(item.metric.unit,
          textRect(x + valueWidth + 6, y, width - valueWidth - 6, height), DENSE_CAPTION_PT, 600, measurer) : undefined;
        if (value.excerpted || unit?.excerpted) continue;
        const requiredHeight = (box: ComputedPitchTextBox) => box.lineHeightPx * Math.max(1, box.lines.length);
        const needed = Math.max(requiredHeight(value), unit ? requiredHeight(unit) : 0);
        metric = { value: { ...value, rect: makeRect(value.rect.x, value.rect.y, value.rect.w, needed), maxLines: Math.floor(needed / value.lineHeightPx) },
          ...(unit ? { unit: { ...unit, rect: makeRect(unit.rect.x, unit.rect.y, unit.rect.w, needed), maxLines: Math.floor(needed / unit.lineHeightPx) } } : {}) };
        y += needed + 6;
        for (const field of ["delta", "sample"] as const) {
          if (!item.metric[field] || bottom - y - titleLine - bodyLine - 12 < DENSE_CHROME_H) continue;
          const box = fittedText(item.metric[field], textRect(x, y, width, DENSE_CHROME_H), DENSE_CAPTION_PT, field === "delta" ? 700 : 400, measurer, 1);
          if (field === "delta" && box.excerpted) continue;
          metric[field] = box;
          y += DENSE_CHROME_H + 4;
        }
        break;
      }
      // If value+unit could not fit together at 15pt, still preserve the complete
      // primary value without truncating numbers (unit overflows honestly to notes).
      if (!metric && item.metric.unit) {
        const lineH = denseLineHeight(15);
        const height = Math.min(available, lineH * 2);
        if (height >= lineH) {
          const value = fittedText(item.metric.value, textRect(x, y, width, height), 15, 800, measurer, 2);
          if (!value.excerpted) {
            const needed = value.lineHeightPx * Math.max(1, value.lines.length);
            metric = {
              value: { ...value, rect: makeRect(value.rect.x, value.rect.y, value.rect.w, needed), maxLines: Math.floor(needed / value.lineHeightPx) },
            };
            y += needed + 6;
          }
        }
      }
    }
    const titleH = cover ? bottom - y : Math.min(titleLine * 2, Math.max(titleLine, bottom - y - (bottom - y >= titleLine + bodyLine + 6 ? bodyLine + 6 : 0)));
    const title = fittedText(item.title, textRect(x, y, width, Math.max(titleLine, titleH)), titlePt, 700, measurer, 2);
    if (!cover) {
      const needed = Math.max(1, title.lines.length) * title.lineHeightPx;
      title.rect = makeRect(title.rect.x, title.rect.y, title.rect.w, needed);
      title.maxLines = Math.floor(needed / title.lineHeightPx);
    }
    y += title.rect.h + 6;
    const body = cover || bottom - y < bodyLine ? undefined : fittedText(item.body.text, textRect(x, y, width, bottom - y), typography.bodyPt, 400, measurer);
    return { sourceIndex, cardId: item.id, rect: r, imageRect, badge, title, body, metric, evidenceRect, controlsRect };
  });
  return { kind: "cards", items, omittedSourceIndices: source.items.map((_, index) => index).slice(count) };
}

function denseOverflow(source: SlideBlock, candidate: SlideBlock, content: ComputedDenseContent, includeLegacy = true): string[] {
  const chunks: string[] = [];
  if (source.kind === "bullets" && candidate.kind === "bullets" && content.kind === "bullets") {
    source.items.forEach((item, index) => {
      const visible = content.items.find(entry => entry.sourceIndex === index);
      const old = candidate.items[index];
      if (!visible || visible.lead.excerpted || visible.detail?.excerpted || visible.badge?.excerpted ||
        (includeLegacy && (old?.lead !== item.lead || old?.detail?.text !== item.detail?.text))) appendBlockOverflow({ ...source, items: [item] }, chunks);
    });
  } else if (source.kind === "cards" && candidate.kind === "cards" && content.kind === "cards") {
    source.items.forEach((item, index) => {
      const visible = content.items.find(entry => entry.sourceIndex === index);
      const old = candidate.items[index];
      if (!visible || visible.title.excerpted || visible.body?.excerpted || visible.badge?.excerpted ||
        (!visible.body && Boolean(item.body.text)) || (includeLegacy && (old?.title !== item.title || old?.body.text !== item.body.text)) ||
        (item.metric && (!visible.metric || ["unit", "delta", "sample"].some(field =>
          Boolean(item.metric?.[field as "unit" | "delta" | "sample"]) &&
          (!visible.metric?.[field as "unit" | "delta" | "sample"] || visible.metric[field as "unit" | "delta" | "sample"]?.excerpted))))) {
        appendBlockOverflow({ ...source, items: [item] }, chunks);
      }
    });
  } else if (source.kind === "table" && candidate.kind === "table" && content.kind === "table") {
    if (content.omittedSourceColumnIndices.length || content.columns.some(column => column.header.excerpted)) {
      chunks.push(`Table columns: ${source.columns.join(" | ")}`);
    }
    source.rows.forEach((row, index) => {
      const visible = content.rows.find(entry => entry.sourceIndex === index);
      if (!visible || row.cells.length > content.columns.length || visible.cells.some(cell => cell.text.excerpted) ||
        (includeLegacy && row.cells.some((cell, ci) => candidate.rows[index]?.cells[ci]?.text !== cell.text))) chunks.push(formatTableRowOverflow(source, index));
    });
  }
  return chunks;
}

function applyDenseLayout(source: SlideBlock, candidate: SlideBlock, layout: ComputedBlockRect,
  slide: PitchSlideV2, typography: ComputedSlideTypography, measurer: TextMeasurer): string[] | undefined {
  const build = (rect: PitchRect): ComputedDenseContent | undefined => {
    if (source.kind === "bullets" && candidate.kind === "bullets") return layoutDenseBullets(source, candidate, rect, typography, measurer);
    if (source.kind === "table" && candidate.kind === "table") return layoutDenseTable(source, candidate, rect, typography, measurer);
    if (source.kind === "cards" && candidate.kind === "cards") return layoutDenseCards(source, candidate, rect, slide, typography, measurer);
    return undefined;
  };
  let content = build(layout.rect);
  if (!content) return undefined;
  if (denseOverflow(source, candidate, content, false).length) {
    layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
    content = build(makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6))!;
  }
  layout.contentLayout = content;
  if (content.kind !== "table") layout.itemRects = content.items.map(item => item.rect);
  return denseOverflow(source, candidate, content);
}

function layoutMedia(source: VisualMediaSlideBlock, rect: PitchRect,
  typography: ComputedSlideTypography, measurer: TextMeasurer, isHeroCover = false): ComputedPitchMediaLayout {
  const sampleText = source.mediaKind === "equation" ? source.sampleNote : undefined;
  const hasCaption = Boolean(source.caption);
  const padX = source.mediaKind === "image" ? (isHeroCover ? 12 : 20) : 24;
  const defaultPadY = source.mediaKind === "image" ? (isHeroCover ? 12 : 16) : 20;
  if (!hasCaption && !sampleText) {
    return { mediaRect: makeRect(rect.x + padX, rect.y + defaultPadY, rect.w - padX * 2, rect.h - defaultPadY * 2) };
  }
  const fontPt = typography.captionPt;
  const lineHeight = denseLineHeight(fontPt);
  const captionHasEvidence = hasCaption && hasEvidence(source.caption);
  const annotationCount = (hasCaption ? 1 : 0) + (sampleText ? 1 : 0);
  const minimumAnnotationHeight = lineHeight * annotationCount + 10 +
    (captionHasEvidence ? DENSE_CHROME_H + 4 : 0) + (hasCaption && sampleText ? 4 : 0);
  const mediaFloor = source.mediaKind === "equation" ? 48 : 32;
  // Superscripts need vertical room even beside a one-line caption. Reclaim
  // card padding before reducing annotations; ordinary media keeps defaultPadY.
  const paddingY = source.mediaKind === "equation"
    ? Math.max(12, Math.min(20, Math.floor((rect.h - minimumAnnotationHeight - mediaFloor) / 2))) : defaultPadY;
  const inner = makeRect(rect.x + padX, rect.y + paddingY, rect.w - padX * 2, rect.h - paddingY * 2);
  const evidenceRect = captionHasEvidence
    ? makeRect(inner.x, inner.y + inner.h - DENSE_CHROME_H, inner.w, DENSE_CHROME_H) : undefined;
  // Keep a useful media region before allocating bounded annotation lines.
  // The actual line counts then return unused caption space to the media.
  // A half-height preference must not remove a caption that otherwise fits.
  // Keep the media floor when both annotations genuinely cannot fit.
  const mediaMinimum = Math.max(mediaFloor, Math.min(160, Math.floor(inner.h / 2),
    inner.h - minimumAnnotationHeight));
  const textBudget = Math.max(0, Math.floor((inner.h - mediaMinimum - 10 -
    (evidenceRect ? DENSE_CHROME_H + 4 : 0) - (hasCaption && sampleText ? 4 : 0)) / lineHeight));
  const captionLimit = hasCaption ? Math.min(3, Math.max(0, textBudget - (sampleText ? 1 : 0))) : 0;
  const caption = hasCaption && source.caption ? fittedText(source.caption.text, textRect(inner.x, inner.y, inner.w, captionLimit * lineHeight),
    fontPt, 400, measurer, captionLimit) : undefined;
  const sampleLimit = sampleText ? Math.min(2, Math.max(0, textBudget - (caption?.lines.length ?? 0))) : 0;
  const sampleNote = sampleText ? fittedText(sampleText, textRect(inner.x, inner.y, inner.w, sampleLimit * lineHeight),
    fontPt, 400, measurer, sampleLimit) : undefined;
  let bottom = evidenceRect ? evidenceRect.y - 4 : inner.y + inner.h;
  const position = (box: ComputedPitchTextBox) => {
    const height = Math.max(1, box.lines.length * box.lineHeightPx);
    box.rect = makeRect(inner.x, bottom - height, inner.w, height);
    box.maxLines = box.lines.length;
    bottom = box.rect.y;
  };
  if (sampleNote) { position(sampleNote); if (caption) bottom -= 4; }
  if (caption) position(caption);
  return { mediaRect: makeRect(inner.x, inner.y, inner.w, Math.max(mediaFloor, bottom - 10 - inner.y)), caption, sampleNote, evidenceRect };
}

function applyMediaLayout(source: SlideBlock, layout: ComputedBlockRect,
  slide: PitchSlideV2, typography: ComputedSlideTypography, measurer: TextMeasurer): string[] | undefined {
  if (source.kind !== "visual-media") return undefined;
  const isHeroCover = slide.archetype === "hero-cover";
  // Hero cover images render caption inside a bottom dark scrim over the artwork,
  // while non-hero images, charts, and equations allocate shared annotation slots.
  if (source.mediaKind === "image" && !source.caption) return undefined;
  let media = layoutMedia(source, layout.rect, typography, measurer, isHeroCover);
  const chunks: string[] = [];
  if (media.caption?.excerpted || media.sampleNote?.excerpted) {
    layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
    media = layoutMedia(source, makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6), typography, measurer, isHeroCover);
    appendBlockOverflow(source, chunks);
  }
  layout.mediaLayout = media;
  return chunks;
}

function layoutQuoteBlock(source: Extract<SlideBlock, { kind: "quote" }>, rect: PitchRect,
  slide: PitchSlideV2, typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedQuoteLayout {
  const padX = 36;
  const padY = 24;
  const x = rect.x + padX;
  const w = Math.max(80, rect.w - padX * 2);
  const markRect = makeRect(x, rect.y + padY, 56, 44);
  const quoteTop = markRect.y + markRect.h + 6;
  const showImplication = Boolean(source.implication && slide.archetype !== "evidence-quote");
  const hasImplEvidence = showImplication && hasEvidence(source.implication);
  const evidenceRect = hasImplEvidence
    ? makeRect(x, rect.y + rect.h - padY - DENSE_CHROME_H, w, DENSE_CHROME_H)
    : undefined;
  let bottom = evidenceRect ? evidenceRect.y - 6 : rect.y + rect.h - padY;

  let implication: ComputedPitchTextBox | undefined;
  if (showImplication && source.implication) {
    const implLine = denseLineHeight(typography.bodyPt);
    const maxImplH = Math.min(implLine * 2, Math.max(implLine, Math.floor((rect.h - padY * 2) * 0.24)));
    const implBox = fittedText(source.implication.text, textRect(x, bottom - maxImplH, w, maxImplH), typography.bodyPt, 400, measurer, 2);
    const actualH = Math.max(implLine, implBox.lines.length * implBox.lineHeightPx);
    implBox.rect = makeRect(x, bottom - actualH, w, actualH);
    implBox.maxLines = Math.max(1, implBox.lines.length);
    implication = implBox;
    bottom = implBox.rect.y - 12;
  }

  const attrPt = Math.max(13, typography.captionPt + 2);
  const attrLine = denseLineHeight(attrPt);
  const attrRaw = `— ${source.attribution}${source.locator ? ` (${source.locator})` : ""}`;
  const attrBox = fittedText(attrRaw, textRect(x, bottom - attrLine * 2, w, attrLine * 2), attrPt, 700, measurer, 2);
  const attrH = Math.max(attrLine, attrBox.lines.length * attrBox.lineHeightPx);
  attrBox.rect = makeRect(x, bottom - attrH, w, attrH);
  attrBox.maxLines = Math.max(1, attrBox.lines.length);
  bottom = attrBox.rect.y - 12;

  const quoteAvailH = Math.max(denseLineHeight(PITCH_MIN_BODY_FONT_PT), bottom - quoteTop);
  const quotedText = `“${source.verbatim}”`;
  // Pick the largest comfortable display size (22 -> 15pt) that fits without clipping;
  // if maximum legal quote still exceeds the box at 15pt, honestly excerpt with notes cue.
  let verbatim: ComputedPitchTextBox = fittedText(quotedText, textRect(x, quoteTop, w, quoteAvailH), PITCH_MIN_BODY_FONT_PT, 400, measurer);
  for (const candidatePt of [22, 20, 18, 16, PITCH_MIN_BODY_FONT_PT]) {
    const attempt = fittedText(quotedText, textRect(x, quoteTop, w, quoteAvailH), candidatePt, 400, measurer);
    if (!attempt.excerpted) {
      verbatim = attempt;
      break;
    }
    if (candidatePt === PITCH_MIN_BODY_FONT_PT) {
      verbatim = attempt;
    }
  }
  const actualQuoteH = Math.min(quoteAvailH, Math.max(verbatim.lineHeightPx, verbatim.lines.length * verbatim.lineHeightPx));
  verbatim.rect = makeRect(x, quoteTop, w, actualQuoteH);
  verbatim.maxLines = Math.max(1, Math.floor(actualQuoteH / verbatim.lineHeightPx));
  return { markRect, verbatim, attribution: attrBox, implication, evidenceRect };
}

function layoutCalloutBlock(source: CalloutSlideBlock, rect: PitchRect,
  typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedCalloutLayout {
  const padX = 28;
  const padY = 16;
  const x = rect.x + padX;
  const w = Math.max(80, rect.w - padX * 2);
  const labelLine = denseLineHeight(typography.captionPt);
  const label = fittedText(source.label.toUpperCase(), textRect(x, rect.y + padY, w, labelLine), typography.captionPt, 700, measurer, 1);
  const evidenceRect = hasEvidence(source.content)
    ? makeRect(x, rect.y + rect.h - padY - DENSE_CHROME_H, w, DENSE_CHROME_H)
    : undefined;
  const contentTop = label.rect.y + label.rect.h + 6;
  const contentBottom = evidenceRect ? evidenceRect.y - 4 : rect.y + rect.h - padY;
  const availH = Math.max(denseLineHeight(PITCH_MIN_BODY_FONT_PT), contentBottom - contentTop);
  let content = fittedText(source.content.text, textRect(x, contentTop, w, availH), PITCH_MIN_BODY_FONT_PT, 600, measurer);
  for (const candidatePt of [Math.max(16, typography.bodyPt + 1), typography.bodyPt, PITCH_MIN_BODY_FONT_PT]) {
    const attempt = fittedText(source.content.text, textRect(x, contentTop, w, availH), candidatePt, 600, measurer);
    if (!attempt.excerpted) {
      content = attempt;
      break;
    }
    if (candidatePt === PITCH_MIN_BODY_FONT_PT) content = attempt;
  }
  return { label, content, evidenceRect };
}

function layoutTimelineBlock(source: TimelineSlideBlock, candidate: TimelineSlideBlock, rect: PitchRect,
  typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedTimelineItem[] {
  const count = candidate.items.length;
  const cardRects = layoutTimelineItems(rect, count);
  const lineY = rect.y + 24;
  return source.items.slice(0, count).map((item, sourceIndex) => {
    const r = cardRects[sourceIndex] ?? rect;
    const stepRect = makeRect(r.x + r.w / 2 - 22, lineY - 20, 44, 44);
    const padX = 16;
    const padY = 16;
    const x = r.x + padX;
    const w = Math.max(60, r.w - padX * 2);
    let y = r.y + padY;
    const metaText = [item.timeframe, item.status].filter(Boolean).join(" · ");
    let meta: ComputedPitchTextBox | undefined;
    if (metaText) {
      meta = fittedText(metaText, textRect(x, y, w, DENSE_CHROME_H), DENSE_CAPTION_PT, 700, measurer, 1);
      y += DENSE_CHROME_H + 6;
    }
    const evidenceRect = hasEvidence(item.detail)
      ? makeRect(x, r.y + r.h - padY - DENSE_CHROME_H, w, DENSE_CHROME_H)
      : undefined;
    let bottom = evidenceRect ? evidenceRect.y - 4 : r.y + r.h - padY;
    let owner: ComputedPitchTextBox | undefined;
    if (item.owner) {
      const ownerH = DENSE_CHROME_H;
      owner = fittedText(`@${item.owner}`, textRect(x, bottom - ownerH, w, ownerH), DENSE_CAPTION_PT, 600, measurer, 1);
      bottom = owner.rect.y - 4;
    }
    const titlePt = Math.max(15, typography.cardTitlePt - 1);
    const titleLine = denseLineHeight(titlePt);
    const detailPt = Math.max(PITCH_MIN_BODY_FONT_PT, typography.bodyPt - 1);
    const detailLine = denseLineHeight(detailPt);
    const titleMaxH = Math.min(titleLine * 2, Math.max(titleLine, bottom - y - detailLine - 6));
    const title = fittedText(item.title, textRect(x, y, w, titleMaxH), titlePt, 700, measurer, 2);
    const actualTitleH = Math.max(titleLine, title.lines.length * title.lineHeightPx);
    title.rect = makeRect(x, y, w, actualTitleH);
    title.maxLines = Math.max(1, title.lines.length);
    y += actualTitleH + 6;
    const detail = fittedText(item.detail.text, textRect(x, y, w, Math.max(detailLine, bottom - y)), detailPt, 400, measurer);
    return { sourceIndex, rect: r, stepRect, meta, title, detail, owner, evidenceRect };
  });
}

function layoutSubtreeBlock(source: Extract<SlideBlock, { kind: "subtree-diagram" }>, rect: PitchRect,
  typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedSubtreeLayout {
  const padX = 20;
  const padY = 18;
  const innerW = Math.max(80, rect.w - padX * 2);
  if (!source.caption) {
    return { diagramRect: makeRect(rect.x + padX, rect.y + padY, innerW, Math.max(60, rect.h - padY * 2)) };
  }
  const lineH = denseLineHeight(typography.captionPt);
  const maxCapH = Math.min(lineH * 2, Math.max(lineH, Math.floor((rect.h - padY * 2) * 0.25)));
  const cap = fittedText(source.caption.text, textRect(rect.x + padX, rect.y + rect.h - padY - maxCapH, innerW, maxCapH), typography.captionPt, 400, measurer, 2);
  const capH = Math.max(lineH, cap.lines.length * cap.lineHeightPx);
  cap.rect = makeRect(rect.x + padX, rect.y + rect.h - padY - capH, innerW, capH);
  cap.maxLines = Math.max(1, cap.lines.length);
  const diagramH = Math.max(60, cap.rect.y - 12 - (rect.y + padY));
  return { diagramRect: makeRect(rect.x + padX, rect.y + padY, innerW, diagramH), caption: cap };
}

function layoutQuadrantBlock(source: QuadrantSlideBlock, rect: PitchRect,
  typography: ComputedSlideTypography, measurer: TextMeasurer): ComputedQuadrantLayout {
  // Reserve axis gutters wide enough for two-word vertical labels on a single line
  // without fragmenting ("High Impact", "Low Impact") across narrow columns.
  const yAxisGutter = 216;
  const xAxisGutter = 44;
  const gap = 16;
  const plotX = rect.x + yAxisGutter;
  const plotY = rect.y;
  const plotW = Math.max(200, rect.w - yAxisGutter);
  const plotH = Math.max(160, rect.h - xAxisGutter);
  const cellW = (plotW - gap) / 2;
  const cellH = (plotH - gap) / 2;
  const cells = [
    makeRect(plotX + cellW + gap, plotY, cellW, cellH), // q1 top-right
    makeRect(plotX, plotY, cellW, cellH), // q2 top-left
    makeRect(plotX, plotY + cellH + gap, cellW, cellH), // q3 bottom-left
    makeRect(plotX + cellW + gap, plotY + cellH + gap, cellW, cellH), // q4 bottom-right
  ];
  const axisPt = DENSE_CAPTION_PT;
  const axisLine = denseLineHeight(axisPt);
  const yLabelW = Math.max(208, yAxisGutter - 8);
  const yAxisHigh = fittedText(`↑ ${source.yAxis[1]}`, textRect(rect.x, plotY, yLabelW, axisLine * 2), axisPt, 700, measurer, 2);
  const yAxisLow = fittedText(`↓ ${source.yAxis[0]}`, textRect(rect.x, plotY + plotH - axisLine * 2, yLabelW, axisLine * 2), axisPt, 700, measurer, 2);
  const xHalfW = Math.max(80, Math.floor(plotW / 2) - 8);
  const xAxisLeft = fittedText(`← ${source.xAxis[0]}`, textRect(plotX, plotY + plotH + 8, xHalfW, axisLine), axisPt, 700, measurer, 1);
  const xAxisRight = fittedText(`${source.xAxis[1]} →`, textRect(plotX + plotW - xHalfW, plotY + plotH + 8, xHalfW, axisLine), axisPt, 700, measurer, 1);

  const quadrantOrder = ["q1", "q2", "q3", "q4"] as const;
  const defaultLabels: [string, string, string, string] = ["Quick Wins", "Strategic Bets", "Monitor", "Fill-Ins"];
  const labels = source.quadrantLabels ?? defaultLabels;
  const itemPt = Math.max(11, typography.captionPt);
  const itemLine = denseLineHeight(itemPt);
  const quadrantItems = quadrantOrder.map((pos, qIdx) => {
    const cell = cells[qIdx];
    const padX = 16;
    const padY = 12;
    const innerW = Math.max(60, cell.w - padX * 2);
    const heading = fittedText(`${labels[qIdx]} (${pos.toUpperCase()})`, textRect(cell.x + padX, cell.y + padY, innerW, DENSE_CHROME_H), DENSE_CAPTION_PT, 700, measurer, 1);
    const bodyTop = heading.rect.y + heading.rect.h + 6;
    const bodyRect = makeRect(cell.x + padX, bodyTop, innerW, Math.max(itemLine, cell.y + cell.h - padY - bodyTop));
    const qSourceItems = source.items.map((item, sourceIndex) => ({ item, sourceIndex })).filter(({ item }) => item.quadrant === pos);
    const fittedItems: ComputedQuadrantLayout["quadrantItems"][number]["items"] = [];
    const omittedSourceIndices: number[] = [];
    let curY = bodyRect.y;
    for (const { item, sourceIndex } of qSourceItems) {
      const remaining = bodyRect.y + bodyRect.h - curY;
      if (remaining < itemLine) {
        omittedSourceIndices.push(sourceIndex);
        continue;
      }
      const badgePrefix = item.badge ? `[${item.badge}] ` : "";
      const labelBox = fittedText(`• ${badgePrefix}${item.label}`, textRect(bodyRect.x, curY, innerW, itemLine), itemPt, 700, measurer, 1);
      curY += itemLine + 2;
      let rationaleBox: ComputedPitchTextBox | undefined;
      if (item.rationale.text && bodyRect.y + bodyRect.h - curY >= itemLine) {
        const ratH = Math.min(itemLine * 2, bodyRect.y + bodyRect.h - curY);
        rationaleBox = fittedText(item.rationale.text, textRect(bodyRect.x + 12, curY, Math.max(40, innerW - 12), ratH), itemPt, 400, measurer, 2);
        const usedH = Math.max(itemLine, rationaleBox.lines.length * rationaleBox.lineHeightPx);
        rationaleBox.rect = makeRect(bodyRect.x + 12, curY, Math.max(40, innerW - 12), usedH);
        rationaleBox.maxLines = Math.max(1, rationaleBox.lines.length);
        curY += usedH + 4;
      }
      fittedItems.push({ sourceIndex, label: labelBox, rationale: rationaleBox });
    }
    return { pos, heading, bodyRect, items: fittedItems, omittedSourceIndices };
  });

  return { cells, yAxisHigh, yAxisLow, xAxisLeft, xAxisRight, quadrantItems };
}

function applyStructuredBlockLayout(source: SlideBlock, candidate: SlideBlock, layout: ComputedBlockRect,
  slide: PitchSlideV2, typography: ComputedSlideTypography, measurer: TextMeasurer): string[] | undefined {
  const chunks: string[] = [];
  if (source.kind === "quote") {
    let ql = layoutQuoteBlock(source, layout.rect, slide, typography, measurer);
    if (ql.verbatim.excerpted || ql.attribution.excerpted || ql.implication?.excerpted) {
      layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
      ql = layoutQuoteBlock(source, makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6), slide, typography, measurer);
      appendBlockOverflow(source, chunks);
    }
    layout.quoteLayout = ql;
    return chunks;
  }
  if (source.kind === "callout") {
    let cl = layoutCalloutBlock(source, layout.rect, typography, measurer);
    if (cl.label.excerpted || cl.content.excerpted) {
      layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
      cl = layoutCalloutBlock(source, makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6), typography, measurer);
      appendBlockOverflow(source, chunks);
    }
    layout.calloutLayout = cl;
    return chunks;
  }
  if (source.kind === "timeline" && candidate.kind === "timeline") {
    let tl = layoutTimelineBlock(source, candidate, layout.rect, typography, measurer);
    const hasOverflow = source.items.length > tl.length || tl.some((item) => item.title.excerpted || item.detail.excerpted || item.meta?.excerpted || item.owner?.excerpted);
    if (hasOverflow) {
      layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
      tl = layoutTimelineBlock(source, candidate, makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6), typography, measurer);
      appendBlockOverflow(source, chunks);
    }
    layout.timelineLayout = tl;
    layout.itemRects = tl.map((item) => item.rect);
    return chunks;
  }
  if (source.kind === "subtree-diagram") {
    let sl = layoutSubtreeBlock(source, layout.rect, typography, measurer);
    if (sl.caption?.excerpted) {
      layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
      sl = layoutSubtreeBlock(source, makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6), typography, measurer);
      appendBlockOverflow(source, chunks);
    }
    layout.subtreeLayout = sl;
    return chunks;
  }
  if (source.kind === "quadrant") {
    let ql = layoutQuadrantBlock(source, layout.rect, typography, measurer);
    const hasOverflow = ql.yAxisHigh.excerpted || ql.yAxisLow.excerpted || ql.xAxisLeft.excerpted || ql.xAxisRight.excerpted ||
      ql.quadrantItems.some((q) => q.omittedSourceIndices.length > 0 || q.heading.excerpted || q.items.some((it) => it.label.excerpted || it.rationale?.excerpted));
    if (hasOverflow) {
      layout.excerptCueRect = makeRect(layout.rect.x, layout.rect.y + layout.rect.h - DENSE_CUE_H, layout.rect.w, DENSE_CUE_H);
      ql = layoutQuadrantBlock(source, makeRect(layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h - DENSE_CUE_H - 6), typography, measurer);
      appendBlockOverflow(source, chunks);
    }
    layout.quadrantLayout = ql;
    layout.itemRects = ql.cells;
    return chunks;
  }
  return undefined;
}

/**
 * Computes exact deterministic 16:9 presentation coordinates (`13.333 × 7.5 in`
 * and `1600 × 900` virtual px) for a single PitchSlideV2.
 */
export function computeSlideLayout(
  slide: PitchSlideV2,
  theme?: PresentationThemeSpec,
  measurer?: TextMeasurer,
): ComputedSlideLayout {
  const activeTheme = theme ?? getPresentationTheme();
  const activeMeasurer = measurer ?? new HeadlessTextMeasurer();
  const grounding = collectPitchSlideGrounding(slide);
  const { normalized, overflowMovedToNotes, headerPressure, itemPressure, headerOverflow, blockOverflow } = enforceDensityCaps(slide, activeMeasurer);
  const originalKeys = new Set(getPitchGroundedTextEntries(slide).map((entry) => entry.key));
  const retainedKeys = new Set(getPitchGroundedTextEntries(normalized).map((entry) => entry.key));
  const originalSurfaces = new Map(getPitchTextSurfaceEntries(slide).map((entry) => [entry.key, entry.text]));
  const retainedSurfaces = new Map(getPitchTextSurfaceEntries(normalized).map((entry) => [entry.key, entry.text]));
  const removedWarnings = grounding.warnings.filter((warning) =>
    (originalKeys.has(warning.key) && !retainedKeys.has(warning.key)) ||
    (warning.key.startsWith("surface:") && originalSurfaces.has(warning.key) && originalSurfaces.get(warning.key) !== retainedSurfaces.get(warning.key)),
  );
  if (removedWarnings.length) {
    const removedKeys = new Set(removedWarnings.map((warning) => warning.key));
    normalized.groundingWarnings = limitPitchGroundingWarnings([
      ...(normalized.groundingWarnings ?? []).filter((warning) => !removedKeys.has(warning.key)),
      ...removedWarnings.map((warning) => ({ ...warning, key: `overflow:${warning.key}` })),
    ]);
  }

  // Determine density tier & typography (strictly enforcing >= 15pt body, >= 11pt caption)
  let densityTier: LayoutDensityTier = "balanced";
  if (normalized.archetype === "hero-cover" || normalized.archetype === "section-divider") {
    densityTier = "spacious";
  } else if (itemPressure >= 6 || overflowMovedToNotes || headerPressure || normalized.blocks.length >= 3) {
    densityTier = "compact";
  } else if (itemPressure <= 3 && normalized.blocks.length <= 1) {
    densityTier = "spacious";
  }

  const typography: ComputedSlideTypography =
    normalized.archetype === "hero-cover"
      ? { headlinePt: 48, subheadlinePt: 20, bodyPt: 16, cardTitlePt: 18, captionPt: 12 }
      : normalized.archetype === "section-divider"
        ? { headlinePt: 44, subheadlinePt: 20, bodyPt: 16, cardTitlePt: 18, captionPt: 12 }
        : densityTier === "compact"
          ? { headlinePt: 28, subheadlinePt: 16, bodyPt: PITCH_MIN_BODY_FONT_PT, cardTitlePt: 17, captionPt: PITCH_MIN_FOOTNOTE_FONT_PT }
          : densityTier === "spacious"
            ? { headlinePt: 34, subheadlinePt: 18, bodyPt: 17, cardTitlePt: 19, captionPt: 12 }
            : { headlinePt: 32, subheadlinePt: 17, bodyPt: 16, cardTitlePt: 18, captionPt: 12 };

  const marginX = activeTheme.headerRuleStyle === "left-bar" ? 80 : 72; // 0.60 - 0.67 in
  const marginTop = 54; // 0.45 in
  const marginBottom = 42; // 0.35 in
  const contentW = PITCH_STAGE_WIDTH_PX - marginX * 2; // 1456 px

  // Header, body, footer regions by archetype
  let headerRect: PitchRect;
  let bodyRect: PitchRect;
  const footerH = 44;
  const footerRect = makeRect(
    marginX,
    PITCH_STAGE_HEIGHT_PX - marginBottom - footerH,
    contentW,
    footerH,
  );
  const footerCounterRect = makeRect(footerRect.x + footerRect.w - 184, footerRect.y, 184, footerH);
  const footerLineHeight = denseLineHeight(typography.captionPt);
  // Reserve the HTML progress rule and keep native right-aligned glyphs clear of the edge.
  const footerCounterTextRect = makeRect(footerCounterRect.x + 66, footerRect.y + (footerH - footerLineHeight) / 2,
    footerCounterRect.w - 74, footerLineHeight);
  const footerWarningRect = grounding.hasWarnings
    ? makeRect(footerCounterRect.x - 280, footerRect.y + 6, 264, 32)
    : undefined;
  const footerTextRect = makeRect(footerRect.x, footerRect.y, (footerWarningRect?.x ?? footerCounterRect.x) - footerRect.x - 16, footerH);
  const footerEvidenceRect = hasEvidence(slide.footerTakeaway)
    ? makeRect(footerTextRect.x + footerTextRect.w - 160, footerRect.y + (footerH - DENSE_CHROME_H) / 2, 160, DENSE_CHROME_H)
    : undefined;
  const footerTakeaway = slide.footerTakeaway ? fitPitchFooterText(slide.footerTakeaway.text,
    { footerTextRect, footerEvidenceRect, typography }, 600, activeMeasurer) : undefined;
  const footerOverflow = footerTakeaway?.excerpted && slide.footerTakeaway
    ? [`Footer takeaway: ${formatGroundedOverflow(slide.footerTakeaway)}`] : [];

  const hasHeroVisual =
    normalized.archetype === "hero-cover" &&
    normalized.blocks.some(
      (b) => b.kind === "visual-media" && b.mediaKind === "image" && Boolean(b.resourceId || b.imageUrl),
    );

  if (normalized.archetype === "hero-cover") {
    if (hasHeroVisual) {
      // Split editorial typography (left 54%) + gallery artwork frame (right 42%) above bottom metadata strip
      headerRect = makeRect(marginX, 118, Math.round(contentW * 0.54), 456);
      bodyRect = makeRect(marginX, 616, contentW, 168);
    } else {
      headerRect = makeRect(marginX, 132, Math.round(contentW * 0.88), 410);
      bodyRect = makeRect(marginX, 608, contentW, 176);
    }
  } else if (normalized.archetype === "section-divider") {
    headerRect = makeRect(marginX, 220, Math.round(contentW * 0.86), 350);
    bodyRect = makeRect(marginX, 590, contentW, 180);
  } else {
    const textW = contentW - (activeTheme.headerRuleStyle === "left-bar" ? 20 : 0);
    const headlineLines = headerLineCount(normalized.headline, textW, typography.headlinePt, 700, activeMeasurer);
    const headerH = (normalized.eyebrow ? denseLineHeight(typography.captionPt) + 8 : 0) +
      headlineLines * denseLineHeight(typography.headlinePt) +
      (normalized.subheadline ? 12 + headerLineCount(normalized.subheadline, textW, typography.subheadlinePt, 400, activeMeasurer) * denseLineHeight(typography.subheadlinePt) : 0);
    headerRect = makeRect(marginX, marginTop, contentW, headerH);
    const bodyTop = headerRect.y + headerRect.h + 24;
    const bodyH = Math.max(260, footerRect.y - 20 - bodyTop);
    bodyRect = makeRect(marginX, bodyTop, contentW, bodyH);
  }
  const headerLayout = layoutHeader(normalized, headerRect, typography, activeTheme, activeMeasurer);
  for (const [field, label] of [["eyebrow", "Eyebrow"], ["headline", "Headline"], ["subheadline", "Subtitle"]] as const) {
    if (headerLayout[field]?.excerpted && slide[field]) {
      const entry = `${label}: ${slide[field]!.trim()}`;
      if (!headerOverflow.includes(entry)) headerOverflow.push(entry);
    }
  }

  // Compute block rects based on archetype + blocks composition
  const blockRects: ComputedBlockRect[] = [];
  const blocks = normalized.blocks;

  if (hasHeroVisual) {
    const visualX = marginX + Math.round(contentW * 0.58);
    const visualW = contentW - Math.round(contentW * 0.58);
    const visualRect = makeRect(visualX, 92, visualW, 492);
    const visualIndices: number[] = [];
    const metaIndices: number[] = [];
    blocks.forEach((blk, idx) => {
      if (blk.kind === "visual-media") visualIndices.push(idx);
      else metaIndices.push(idx);
    });
    const gap = 18;
    const visualRectMap = new Map<number, PitchRect>();
    if (visualIndices.length === 1) {
      visualRectMap.set(visualIndices[0], visualRect);
    } else if (visualIndices.length > 1) {
      const eachH = (visualRect.h - gap * (visualIndices.length - 1)) / visualIndices.length;
      visualIndices.forEach((idx, slot) => {
        visualRectMap.set(idx, makeRect(visualRect.x, visualRect.y + slot * (eachH + gap), visualRect.w, eachH));
      });
    }
    const metaRectMap = new Map<number, PitchRect>();
    if (metaIndices.length === 1) {
      metaRectMap.set(metaIndices[0], bodyRect);
    } else if (metaIndices.length > 1) {
      const eachW = (bodyRect.w - gap * (metaIndices.length - 1)) / metaIndices.length;
      metaIndices.forEach((idx, slot) => {
        metaRectMap.set(idx, makeRect(bodyRect.x + slot * (eachW + gap), bodyRect.y, eachW, bodyRect.h));
      });
    }
    for (const [sourceIndex, blk] of blocks.entries()) {
      const rect = blk.kind === "visual-media"
        ? (visualRectMap.get(sourceIndex) ?? visualRect)
        : (metaRectMap.get(sourceIndex) ?? bodyRect);
      const itemRects = blk.kind === "visual-media" ? undefined : layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
      blockRects.push({ blockId: blk.id, sourceIndex, kind: blk.kind, rect, itemRects });
    }
  } else if (blocks.length === 1) {
    const blk = blocks[0];
    const itemRects = layoutBlockItems(blk, bodyRect, normalized.variant, normalized.archetype);
    blockRects.push({ blockId: blk.id, sourceIndex: 0, kind: blk.kind, rect: bodyRect, itemRects });
  } else if (blocks.length >= 2) {
    const gap = 24;
    const isSubtreeSpotlight =
      normalized.archetype === "subtree-spotlight" ||
      blocks.some((b) => b.kind === "subtree-diagram");
    const isSplitVisual = normalized.archetype === "split-insight-visual";
    const isKpiScorecard = normalized.archetype === "kpi-scorecard";
    const isEvidenceQuote = normalized.archetype === "evidence-quote";
    const isQuadrant = normalized.archetype === "quadrant-2x2" || blocks.some((b) => b.kind === "quadrant");

    if (isSubtreeSpotlight || isSplitVisual) {
      const diagramLeft = normalized.variant === "diagram-left-60" || normalized.variant === "media-left";
      const diagramIdx = blocks.findIndex(
        (b) => b.kind === "subtree-diagram" || b.kind === "visual-media",
      );
      const primaryIdx = diagramIdx >= 0 ? diagramIdx : 1;

      const primaryRatio = isSplitVisual
        ? normalized.variant === "chart-dominant" || normalized.variant === "visual-focus"
          ? 0.62
          : 0.55
        : 0.58;
      const wideW = Math.round((bodyRect.w - gap) * primaryRatio);
      const narrowW = bodyRect.w - gap - wideW;

      const primaryRect = diagramLeft
        ? makeRect(bodyRect.x, bodyRect.y, wideW, bodyRect.h)
        : makeRect(bodyRect.x + narrowW + gap, bodyRect.y, wideW, bodyRect.h);
      const secondaryRect = diagramLeft
        ? makeRect(bodyRect.x + wideW + gap, bodyRect.y, narrowW, bodyRect.h)
        : makeRect(bodyRect.x, bodyRect.y, narrowW, bodyRect.h);

      const secondaryIndices = blocks
        .map((_, i) => i)
        .filter((i) => i !== primaryIdx);
      const secondaryRectMap = new Map<number, PitchRect>();
      if (secondaryIndices.length === 1) {
        secondaryRectMap.set(secondaryIndices[0], secondaryRect);
      } else if (secondaryIndices.length > 1) {
        const eachH = (secondaryRect.h - gap * (secondaryIndices.length - 1)) / secondaryIndices.length;
        secondaryIndices.forEach((secIdx, slot) => {
          secondaryRectMap.set(
            secIdx,
            makeRect(secondaryRect.x, secondaryRect.y + slot * (eachH + gap), secondaryRect.w, eachH),
          );
        });
      }

      blocks.forEach((blk, idx) => {
        const rect = idx === primaryIdx ? primaryRect : (secondaryRectMap.get(idx) ?? secondaryRect);
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
      });
    } else if (isKpiScorecard) {
      // KPI hero card strip on top (~54%) + commentary/callout/bullets below (~42%)
      const cardsIdx = blocks.findIndex((b) => b.kind === "cards");
      const topIdx = cardsIdx >= 0 ? cardsIdx : 0;
      const topH = Math.round((bodyRect.h - gap) * 0.54);
      const restTop = bodyRect.y + topH + gap;
      const restH = Math.max(140, bodyRect.y + bodyRect.h - restTop);
      const otherIndices = blocks.map((_, i) => i).filter((i) => i !== topIdx);
      const eachW = (bodyRect.w - gap * Math.max(0, otherIndices.length - 1)) / Math.max(1, otherIndices.length);

      blocks.forEach((blk, idx) => {
        const rect =
          idx === topIdx
            ? makeRect(bodyRect.x, bodyRect.y, bodyRect.w, topH)
            : makeRect(bodyRect.x + otherIndices.indexOf(idx) * (eachW + gap), restTop, eachW, restH);
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
      });
    } else if (isEvidenceQuote) {
      // Hero pull-quote (left 58%) + implication/evidence callout or bullets (right 42%)
      const quoteIdx = blocks.findIndex((b) => b.kind === "quote");
      const primaryIdx = quoteIdx >= 0 ? quoteIdx : 0;
      const quoteW = Math.round((bodyRect.w - gap) * 0.58);
      const sideW = bodyRect.w - gap - quoteW;
      const otherIndices = blocks.map((_, i) => i).filter((i) => i !== primaryIdx);
      const eachH = (bodyRect.h - gap * Math.max(0, otherIndices.length - 1)) / Math.max(1, otherIndices.length);

      blocks.forEach((blk, idx) => {
        const rect =
          idx === primaryIdx
            ? makeRect(bodyRect.x, bodyRect.y, quoteW, bodyRect.h)
            : makeRect(
                bodyRect.x + quoteW + gap,
                bodyRect.y + otherIndices.indexOf(idx) * (eachH + gap),
                sideW,
                eachH,
              );
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
      });
    } else if (isQuadrant) {
      // 2×2 quadrant plot (left 66%) + strategic takeaway callout/bullets (right 34%)
      const quadIdx = blocks.findIndex((b) => b.kind === "quadrant");
      const primaryIdx = quadIdx >= 0 ? quadIdx : 0;
      const quadW = Math.round((bodyRect.w - gap) * 0.66);
      const sideW = bodyRect.w - gap - quadW;
      const otherIndices = blocks.map((_, i) => i).filter((i) => i !== primaryIdx);
      const eachH = (bodyRect.h - gap * Math.max(0, otherIndices.length - 1)) / Math.max(1, otherIndices.length);

      blocks.forEach((blk, idx) => {
        const rect =
          idx === primaryIdx
            ? makeRect(bodyRect.x, bodyRect.y, quadW, bodyRect.h)
            : makeRect(
                bodyRect.x + quadW + gap,
                bodyRect.y + otherIndices.indexOf(idx) * (eachH + gap),
                sideW,
                eachH,
              );
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
      });
    } else if (normalized.archetype === "executive-thesis" || blocks[0].kind === "callout") {
      // Top callout banner + bottom pillars/cards/bullets (or side-by-side if variant === "decision-brief")
      if (normalized.variant === "decision-brief" && blocks.length === 2) {
        const leftW = Math.round((bodyRect.w - gap) * 0.42);
        const rightW = bodyRect.w - gap - leftW;
        const leftRect = makeRect(bodyRect.x, bodyRect.y, leftW, bodyRect.h);
        const rightRect = makeRect(bodyRect.x + leftW + gap, bodyRect.y, rightW, bodyRect.h);
        blocks.forEach((blk, idx) => {
          const rect = idx === 0 ? leftRect : rightRect;
          const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
          blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
        });
      } else {
        const calloutH = Math.min(168, Math.round(bodyRect.h * 0.3));
        const topRect = makeRect(bodyRect.x, bodyRect.y, bodyRect.w, calloutH);
        const restTop = bodyRect.y + calloutH + gap;
        const restH = Math.max(160, bodyRect.y + bodyRect.h - restTop);
        const bottomBlocks = blocks.slice(1);
        blockRects.push({ blockId: blocks[0].id, sourceIndex: 0, kind: blocks[0].kind, rect: topRect });
        const eachH = (restH - gap * (bottomBlocks.length - 1)) / bottomBlocks.length;
        bottomBlocks.forEach((blk, idx) => {
          const rect = makeRect(bodyRect.x, restTop + idx * (eachH + gap), bodyRect.w, eachH);
          const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
          blockRects.push({ blockId: blk.id, sourceIndex: idx + 1, kind: blk.kind, rect, itemRects });
        });
      }
    } else if (normalized.archetype === "risk-action-plan" && blocks.length === 2) {
      // Primary table/cards (~68% height) + bottom CTA/gap callout (~28% height)
      const isCalloutSecond = blocks[1].kind === "callout";
      const topH = isCalloutSecond
        ? Math.round((bodyRect.h - gap) * 0.72)
        : Math.round((bodyRect.h - gap) * 0.56);
      const bottomH = bodyRect.h - gap - topH;
      const topRect = makeRect(bodyRect.x, bodyRect.y, bodyRect.w, topH);
      const bottomRect = makeRect(bodyRect.x, bodyRect.y + topH + gap, bodyRect.w, bottomH);
      blocks.forEach((blk, idx) => {
        const rect = idx === 0 ? topRect : bottomRect;
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
      });
    } else {
      // Balanced 2-column horizontal split for general multi-block slides
      const colW = (bodyRect.w - gap * (blocks.length - 1)) / blocks.length;
      blocks.forEach((blk, idx) => {
        const rect = makeRect(bodyRect.x + idx * (colW + gap), bodyRect.y, colW, bodyRect.h);
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, sourceIndex: idx, kind: blk.kind, rect, itemRects });
      });
    }
  }

  // Dense fields are fitted from original source, never from earlier excerpts.
  // The normalized slide remains a compatibility display projection, not storage.
  for (const layout of blockRects) {
    const source = slide.blocks[layout.sourceIndex];
    const candidate = normalized.blocks[layout.sourceIndex];
    if (!source || !candidate || source.id !== layout.blockId || candidate.id !== layout.blockId ||
      source.kind !== layout.kind || candidate.kind !== layout.kind) continue;
    const chunks = applyDenseLayout(source, candidate, layout, normalized, typography, activeMeasurer) ??
      applyMediaLayout(source, layout, normalized, typography, activeMeasurer) ??
      applyStructuredBlockLayout(source, candidate, layout, normalized, typography, activeMeasurer);
    if (chunks) blockOverflow.set(layout.sourceIndex, chunks);
  }
  const overflowChunks = [...headerOverflow, ...footerOverflow, ...slide.blocks.flatMap((_, index) => blockOverflow.get(index) ?? [])];
  const notesTruncated = assignDeliveryOverflow(normalized, overflowChunks);

  // Approximate whitespace ratio (stage negative space outside tight content regions)
  const stageArea = PITCH_STAGE_WIDTH_PX * PITCH_STAGE_HEIGHT_PX;
  const occupied =
    headerRect.w * headerRect.h * 0.55 +
    blockRects.reduce((sum, br) => sum + br.rect.w * br.rect.h * 0.72, 0) +
    footerRect.w * footerRect.h * 0.4;
  const estimatedWhitespaceRatio = round3(Math.max(0.15, Math.min(0.85, 1 - occupied / stageArea)));

  return {
    slideId: normalized.slideId,
    stageWidthPx: PITCH_STAGE_WIDTH_PX,
    stageHeightPx: PITCH_STAGE_HEIGHT_PX,
    stageWidthIn: PITCH_STAGE_WIDTH_IN,
    stageHeightIn: PITCH_STAGE_HEIGHT_IN,
    headerRect,
    headerLayout,
    bodyRect,
    footerRect,
    footerTextRect,
    footerTakeaway,
    footerEvidenceRect,
    footerCounterRect,
    footerCounterTextRect,
    footerWarningRect,
    grounding,
    blockRects,
    densityTier,
    typography,
    normalizedSlide: normalized,
    overflowMovedToNotes: overflowChunks.length > 0,
    notesTruncated,
    estimatedWhitespaceRatio,
  };
}

/**
 * Computes canonical 16:9 layouts for an entire PitchDeckV2 without mutating it.
 */
export function computeDeckLayout(
  deck: PitchDeckV2,
  theme?: PresentationThemeSpec,
  measurer?: TextMeasurer,
): ComputedDeckLayout {
  const resolvedTheme =
    theme ?? getPresentationTheme(deck.theme.themeId, undefined, deck.theme.brandAccent);
  const sharedMeasurer = measurer ?? new HeadlessTextMeasurer();
  const slides = deck.slides.map((slide) => computeSlideLayout(slide, resolvedTheme, sharedMeasurer));
  const overflowSlideCount = slides.filter((s) => s.overflowMovedToNotes).length;
  return {
    theme: resolvedTheme,
    slides,
    overflowSlideCount,
  };
}
