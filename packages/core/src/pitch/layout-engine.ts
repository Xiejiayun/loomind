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

export interface ComputedBlockRect {
  blockId: string;
  kind: SlideBlock["kind"];
  rect: PitchRect;
  /** Sub-item rects (e.g. grid cards or timeline milestone columns) */
  itemRects?: PitchRect[];
}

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
  bodyRect: PitchRect;
  footerRect: PitchRect;
  footerTextRect: PitchRect;
  footerCounterRect: PitchRect;
  footerWarningRect?: PitchRect;
  grounding: PitchSlideGroundingSummary;
  blockRects: ComputedBlockRect[];
  densityTier: LayoutDensityTier;
  typography: ComputedSlideTypography;
  /** Non-mutating normalized slide with overflow safely moved into speakerNotes.overflowText */
  normalizedSlide: PitchSlideV2;
  overflowMovedToNotes: boolean;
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
): { normalized: PitchSlideV2; overflowMovedToNotes: boolean; itemPressure: number } {
  const normalized = cloneSlide(slide);
  const overflowChunks: string[] = [];

  // Headline cap (2 lines max at 32pt on 1456px width)
  const headlineLines = measureTextLineCount(measurer, normalized.headline, 32, 700, 1456);
  if (headlineLines > 2 || normalized.headline.length > 110) {
    normalized.headline = trimWithOverflow(normalized.headline, 86, 40, "Headline", overflowChunks);
  }
  if (normalized.subheadline) {
    normalized.subheadline = trimWithOverflow(normalized.subheadline, 130, 60, "Subtitle", overflowChunks);
  }

  let totalItems = 0;

  // Preserve any 4th+ block cleanly in speakerNotes.overflowText rather than silently dropping it
  const droppedBlocks = normalized.blocks.slice(3);
  for (const dropped of droppedBlocks) {
    appendBlockOverflow(dropped, overflowChunks);
  }

  normalized.blocks = normalized.blocks.slice(0, 3).map((block) => {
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

  if (overflowChunks.length > 0) {
    const existing = normalized.speakerNotes.overflowText?.trim();
    const existingLines = new Set((existing ?? "").split("\n"));
    const appended = [...new Set(overflowChunks)].filter((chunk) => !existingLines.has(chunk)).join("\n");
    const combined = [existing, appended].filter(Boolean).join("\n");
    const limitNotice = isMostlyCjk(normalized.headline)
      ? "[部分内容超过备注容量，请核对原始资料后再交付。]"
      : "[Some detail exceeds the notes limit. Review the original material before delivery.]";
    normalized.speakerNotes.overflowText = combined.length <= 2400
      ? combined
      : `${combined.slice(0, 2400 - limitNotice.length - 1)}\n${limitNotice}`;
  }

  return {
    normalized,
    overflowMovedToNotes: overflowChunks.length > 0,
    itemPressure: totalItems,
  };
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
  const { normalized, overflowMovedToNotes, itemPressure } = enforceDensityCaps(slide, activeMeasurer);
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
  } else if (itemPressure >= 6 || overflowMovedToNotes || normalized.blocks.length >= 3) {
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
  const footerWarningRect = grounding.hasWarnings
    ? makeRect(footerCounterRect.x - 280, footerRect.y + 6, 264, 32)
    : undefined;
  const footerTextRect = makeRect(footerRect.x, footerRect.y, (footerWarningRect?.x ?? footerCounterRect.x) - footerRect.x - 16, footerH);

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
    const headlineLines = measureTextLineCount(
      activeMeasurer,
      normalized.headline,
      typography.headlinePt,
      700,
      contentW,
    );
    const hasEyebrow = Boolean(normalized.eyebrow);
    const hasSub = Boolean(normalized.subheadline);
    const headerH = Math.min(
      210,
      (hasEyebrow ? 30 : 0) +
        Math.max(1, Math.min(2, headlineLines)) * Math.round(typography.headlinePt * 2.15) +
        (hasSub ? 44 : 16),
    );
    headerRect = makeRect(marginX, marginTop, contentW, headerH);
    const bodyTop = headerRect.y + headerRect.h + 24;
    const bodyH = Math.max(260, footerRect.y - 20 - bodyTop);
    bodyRect = makeRect(marginX, bodyTop, contentW, bodyH);
  }

  // Compute block rects based on archetype + blocks composition
  const blockRects: ComputedBlockRect[] = [];
  const blocks = normalized.blocks;

  if (hasHeroVisual) {
    const visualX = marginX + Math.round(contentW * 0.58);
    const visualW = contentW - Math.round(contentW * 0.58);
    const visualRect = makeRect(visualX, 92, visualW, 492);
    for (const blk of blocks) {
      if (blk.kind === "visual-media") {
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect: visualRect });
      } else {
        const itemRects = layoutBlockItems(blk, bodyRect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect: bodyRect, itemRects });
      }
    }
  } else if (blocks.length === 1) {
    const blk = blocks[0];
    const itemRects = layoutBlockItems(blk, bodyRect, normalized.variant, normalized.archetype);
    blockRects.push({ blockId: blk.id, kind: blk.kind, rect: bodyRect, itemRects });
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
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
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
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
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
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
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
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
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
          blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
        });
      } else {
        const calloutH = Math.min(168, Math.round(bodyRect.h * 0.3));
        const topRect = makeRect(bodyRect.x, bodyRect.y, bodyRect.w, calloutH);
        const restTop = bodyRect.y + calloutH + gap;
        const restH = Math.max(160, bodyRect.y + bodyRect.h - restTop);
        const bottomBlocks = blocks.slice(1);
        blockRects.push({ blockId: blocks[0].id, kind: blocks[0].kind, rect: topRect });
        const eachH = (restH - gap * (bottomBlocks.length - 1)) / bottomBlocks.length;
        bottomBlocks.forEach((blk, idx) => {
          const rect = makeRect(bodyRect.x, restTop + idx * (eachH + gap), bodyRect.w, eachH);
          const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
          blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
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
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
      });
    } else {
      // Balanced 2-column horizontal split for general multi-block slides
      const colW = (bodyRect.w - gap * (blocks.length - 1)) / blocks.length;
      blocks.forEach((blk, idx) => {
        const rect = makeRect(bodyRect.x + idx * (colW + gap), bodyRect.y, colW, bodyRect.h);
        const itemRects = layoutBlockItems(blk, rect, normalized.variant, normalized.archetype);
        blockRects.push({ blockId: blk.id, kind: blk.kind, rect, itemRects });
      });
    }
  }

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
    bodyRect,
    footerRect,
    footerTextRect,
    footerCounterRect,
    footerWarningRect,
    grounding,
    blockRects,
    densityTier,
    typography,
    normalizedSlide: normalized,
    overflowMovedToNotes,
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
