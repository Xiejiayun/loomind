import { richTextToPlainText, type MindmapTopic } from "../model/document.js";
import { getThemeIllustrationSize, type ThemeIllustrationId } from "../theme/illustrations.js";
import type { DepthStyleToken } from "../theme/tokens.js";
import type { TextMeasurer } from "./measurer.js";
import type { LayoutNode, NodeMeasurement } from "./types.js";

export const CALLOUT_GAP = 10;
export const PROVENANCE_BADGE_MAX_WIDTH = 130;
export const PROVENANCE_BADGE_FONT_SIZE = 9.5;
export const PROVENANCE_BADGE_FONT_WEIGHT = 600;
export const CALLOUT_MAX_TEXT_WIDTH = 220;

export interface ProvenanceBadgeInfo {
  label: string;
  extraCount: number;
  fullText: string;
}

export function formatProvenanceBadge(
  provenance: NonNullable<MindmapTopic["provenance"]>,
): ProvenanceBadgeInfo {
  const firstCite = provenance.citations?.[0];
  const citeCount = provenance.citations?.length ?? 0;
  const label = firstCite?.locator?.trim()
    ? firstCite.locator.trim()
    : firstCite?.page
      ? `p.${firstCite.page}`
      : firstCite?.paragraph
        ? `§${firstCite.paragraph}`
        : firstCite?.firstLine
          ? firstCite.lastLine && firstCite.lastLine !== firstCite.firstLine
            ? `L${firstCite.firstLine}-${firstCite.lastLine}`
            : `L${firstCite.firstLine}`
          : citeCount > 0
            ? `${citeCount}`
            : provenance.origin === "source"
              ? "SRC"
              : provenance.origin === "ai"
                ? "AI"
                : "HUMAN";
  const extraCount = citeCount > 1 ? citeCount - 1 : 0;
  const fullText = extraCount > 0 ? `${label} +${extraCount}` : label;
  return { label, extraCount, fullText };
}

function measureWeightedLength(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      units += 2;
    } else {
      units += 1;
    }
  }
  return units;
}

export function isSingleLineTitle(topic: MindmapTopic): boolean {
  const text = richTextToPlainText(topic.title);
  if (topic.customWidth || text.includes("\n") || text.length > 24) return false;
  // Keep short Latin titles (<=24 chars) and concise CJK titles (<=15 CJK chars / <=30 weighted units)
  // single-line while wrapping long 18..24 CJK titles cleanly instead of blowing cards past 450px.
  return measureWeightedLength(text) <= 30;
}

function fitProportionalImage(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const scale = Math.min(1, maxWidth / safeW, maxHeight / safeH);
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

export interface MeasureTopicBoxOptions {
  illustration?: ThemeIllustrationId;
  central?: boolean;
  /** Omit inline property chips when rendered in aligned treeTable columns. */
  omitInlineProperties?: boolean;
}

export function isTopicContentCentered(node: LayoutNode): boolean {
  return !node.underlineMode && Boolean(node.centerContent || !node.fillColor.endsWith("00") || (node.flatStyle && node.depth === 0));
}

export function measureTopicBox(
  topic: MindmapTopic,
  token: DepthStyleToken,
  measurer: TextMeasurer,
  hasTaskSummary: boolean,
  options?: MeasureTopicBoxOptions,
): NodeMeasurement {
  const fontSize = topic.style?.fontSize ?? token.fontSize;
  const fontWeight = topic.style?.fontWeight ?? token.fontWeight;
  const padX = token.paddingX;
  const padY = token.paddingY;

  const strokeW = topic.style?.strokeWidth ?? token.strokeWidth;
  const effShape = topic.shape && topic.shape !== "auto" ? topic.shape : token.shape;
  const isUnderline = effShape === "underline" || (topic.shape === undefined && token.underlineMode);
  const borderExtra = Math.ceil(strokeW * (isUnderline ? 1 : 2));
  const shapeExtraX =
    effShape === "diamond" ? 32 : effShape === "hexagon" ? 22 : effShape === "cloud" ? 20 : effShape === "pill" ? 12 : 0;
  const shapeExtraY =
    effShape === "diamond" ? 16 : effShape === "cloud" ? 12 : 0;

  const maxTextWidth = topic.customWidth
    ? Math.max(48, topic.customWidth - padX * 2 - borderExtra - shapeExtraX)
    : 280;

  const measuredTitle = measurer.measureRichText(topic.title, {
    fontFamily: topic.style?.fontFamily,
    fontSize,
    fontWeight,
    maxWidth: isSingleLineTitle(topic) ? Infinity : maxTextWidth,
  });

  // Main row horizontal extras (each sibling item inside the flex row also adds `gap-1.5` = 6px)
  let mainRowExtras = 0;
  if (hasTaskSummary || topic.task) mainRowExtras += 22;
  if (topic.markers && topic.markers.length > 0) mainRowExtras += topic.markers.length * 22;
  if (topic.stickerId) mainRowExtras += 30;
  if (topic.href) mainRowExtras += 20;
  if (topic.note) mainRowExtras += 24;
  if (topic.provenance) {
    const badge = formatProvenanceBadge(topic.provenance);
    const measuredBadge = measurer.measurePlainText(badge.fullText, {
      fontSize: PROVENANCE_BADGE_FONT_SIZE,
      fontWeight: PROVENANCE_BADGE_FONT_WEIGHT,
      maxWidth: Infinity,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    });
    // Badge chrome: px-1.5 (12px) + 6px dot + 4px gap (+4px gap if +N) + 6px row gap = 28..32px
    const badgeChrome = badge.extraCount > 0 ? 32 : 28;
    const badgeOuterW = Math.max(
      32,
      Math.min(PROVENANCE_BADGE_MAX_WIDTH, Math.ceil(measuredBadge.width) + badgeChrome - 6),
    );
    mainRowExtras += badgeOuterW + 6;
  }

  let mainRowWidth = measuredTitle.width + mainRowExtras;
  let mainRowHeight = Math.max(measuredTitle.height, topic.stickerId ? 24 : 18);

  // Side image (proportional scaling matching CSS object-contain & SVG export)
  let sideImgW = 0;
  if (topic.image && (topic.image.pos === "left" || topic.image.pos === "right")) {
    const fitted = fitProportionalImage(topic.image.width, topic.image.height, 160, 120);
    sideImgW = fitted.width;
    mainRowWidth += fitted.width + 8;
    mainRowHeight = Math.max(mainRowHeight, fitted.height);
  }

  // When a user sets customWidth on a topic that also has badges/icons/side images, the title
  // column shares the inner width with those extras. Re-measure wrapped title height if needed.
  if (topic.customWidth && (mainRowExtras > 0 || sideImgW > 0)) {
    const sideImgExtra = sideImgW > 0 ? sideImgW + 8 : 0;
    const availableTitleW = Math.max(48, maxTextWidth - mainRowExtras - sideImgExtra);
    if (availableTitleW < maxTextWidth) {
      const constrainedTitle = measurer.measureRichText(topic.title, {
        fontFamily: topic.style?.fontFamily,
        fontSize,
        fontWeight,
        maxWidth: availableTitleW,
      });
      mainRowWidth = constrainedTitle.width + mainRowExtras + sideImgExtra;
      mainRowHeight = Math.max(
        mainRowHeight,
        constrainedTitle.height,
        topic.stickerId ? 24 : 18,
      );
    }
  }

  let bodyWidth = mainRowWidth;
  let bodyHeight = mainRowHeight;

  // Top image (proportional scaling matching CSS object-contain & SVG export)
  if (topic.image && topic.image.pos === "top") {
    const fitted = fitProportionalImage(topic.image.width, topic.image.height, 220, 140);
    bodyWidth = Math.max(bodyWidth, fitted.width);
    bodyHeight += fitted.height + 8;
  } else if (options?.illustration) {
    const illustration = getThemeIllustrationSize(options.illustration, options.central);
    bodyWidth = Math.max(bodyWidth, illustration.width);
    bodyHeight += illustration.height + 8;
  }

  // Labels row(s) — simulate flex-wrap row packing so multi-label topics never overflow vertically
  if (topic.labels && topic.labels.length > 0) {
    const maxLabelLineW = topic.customWidth
      ? Math.max(80, maxTextWidth)
      : Math.max(120, maxTextWidth + 40);
    let labelRows = 1;
    let curRowW = 0;
    let maxRowW = 0;
    for (const label of topic.labels) {
      const measured = measurer.measurePlainText(label, {
        fontSize: 10,
        fontWeight: 500,
        maxWidth: maxLabelLineW,
      });
      const pillW = Math.min(maxLabelLineW, measured.width + 12);
      if (curRowW > 0 && curRowW + 4 + pillW > maxLabelLineW) {
        maxRowW = Math.max(maxRowW, curRowW);
        labelRows += 1;
        curRowW = pillW;
      } else {
        curRowW = curRowW === 0 ? pillW : curRowW + 4 + pillW;
      }
    }
    maxRowW = Math.max(maxRowW, curRowW);
    bodyWidth = Math.max(bodyWidth, maxRowW);
    bodyHeight += labelRows * 20 + (labelRows - 1) * 4 + 4;
  }

  // Structured properties chips (key: value) — skipped when rendered as aligned treeTable columns
  if (!options?.omitInlineProperties && topic.properties && topic.properties.length > 0) {
    const maxPropLineW = topic.customWidth
      ? Math.max(80, maxTextWidth)
      : Math.max(140, maxTextWidth + 40);
    let propRows = 1;
    let curRowW = 0;
    let maxRowW = 0;
    for (const prop of topic.properties) {
      const text = prop.value ? `${prop.key}: ${prop.value}` : prop.key;
      const measured = measurer.measurePlainText(text, {
        fontSize: 10,
        fontWeight: 600,
        maxWidth: maxPropLineW,
      });
      // Chip chrome: px-1.5 (12px) + border (2px) + gap-1 (4px when value present) = 14..18px
      const chipW = Math.min(maxPropLineW, measured.width + (prop.value ? 18 : 14));
      if (curRowW > 0 && curRowW + 4 + chipW > maxPropLineW) {
        maxRowW = Math.max(maxRowW, curRowW);
        propRows += 1;
        curRowW = chipW;
      } else {
        curRowW = curRowW === 0 ? chipW : curRowW + 4 + chipW;
      }
    }
    maxRowW = Math.max(maxRowW, curRowW);
    bodyWidth = Math.max(bodyWidth, maxRowW);
    bodyHeight += propRows * 19 + (propRows - 1) * 4 + 4;
  }

  // Subtitle
  if (topic.subtitle) {
    const sub = measurer.measurePlainText(topic.subtitle, {
      fontSize: 11,
      fontWeight: 400,
      maxWidth: maxTextWidth,
    });
    bodyWidth = Math.max(bodyWidth, sub.width);
    bodyHeight += sub.height + 4;
  }

  // Equation — scale height for fractions, tall operators, and multiline environments
  if (topic.equation?.latex) {
    const latex = topic.equation.latex;
    const eqW = Math.min(320, Math.max(48, latex.length * 8.5 + 16));
    const hasTallOp = /\\(?:d?frac|sum|int|prod|lim|binom|begin\{)/i.test(latex);
    const extraBreaks = (latex.match(/\\\\/g) ?? []).length;
    const eqH = Math.min(180, 30 + (hasTallOp ? 18 : 0) + extraBreaks * 24);
    bodyWidth = Math.max(bodyWidth, eqW);
    bodyHeight += eqH;
  }

  const contentWidth = topic.customWidth
    ? Math.max(topic.customWidth, bodyWidth + padX * 2 + borderExtra + 8 + shapeExtraX)
    : Math.max(64, bodyWidth + padX * 2 + borderExtra + 10 + shapeExtraX);
  const contentHeight = Math.max(token.minHeight ?? 30, bodyHeight + padY * 2 + borderExtra + 2 + shapeExtraY);

  let calloutWidth = 0;
  let calloutHeight = 0;
  if (topic.callout) {
    const co = measurer.measureRichText(topic.callout.title, {
      fontSize: 12,
      fontWeight: 500,
      maxWidth: CALLOUT_MAX_TEXT_WIDTH,
    });
    calloutWidth = Math.max(48, co.width + 24);
    calloutHeight = Math.max(24, co.height + 10);
  }

  const totalWidth = Math.max(contentWidth, calloutWidth);
  const totalHeight = calloutHeight > 0 ? contentHeight + calloutHeight + CALLOUT_GAP : contentHeight;

  return {
    ...(options?.illustration && { illustration: options.illustration }),
    width: Math.ceil(totalWidth),
    height: Math.ceil(totalHeight),
    contentWidth: Math.ceil(contentWidth),
    contentHeight: Math.ceil(contentHeight),
    calloutWidth: Math.ceil(calloutWidth),
    calloutHeight: Math.ceil(calloutHeight),
  };
}
