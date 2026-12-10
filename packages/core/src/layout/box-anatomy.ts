import { richTextToPlainText, type MindmapTopic } from "../model/document.js";
import type { DepthStyleToken } from "../theme/tokens.js";
import type { TextMeasurer } from "./measurer.js";
import type { NodeMeasurement } from "./types.js";

export const CALLOUT_GAP = 10;

export function isSingleLineTitle(topic: MindmapTopic): boolean {
  const text = richTextToPlainText(topic.title);
  return !topic.customWidth && text.length <= 24 && !text.includes("\n");
}

export function measureTopicBox(
  topic: MindmapTopic,
  token: DepthStyleToken,
  measurer: TextMeasurer,
  hasTaskSummary: boolean,
): NodeMeasurement {
  const fontSize = topic.style?.fontSize ?? token.fontSize;
  const fontWeight = topic.style?.fontWeight ?? token.fontWeight;
  const padX = token.paddingX;
  const padY = token.paddingY;

  const maxTextWidth = topic.customWidth
    ? Math.max(48, topic.customWidth - padX * 2)
    : 280;

  const measuredTitle = measurer.measureRichText(topic.title, {
    fontFamily: topic.style?.fontFamily,
    fontSize,
    fontWeight,
    maxWidth: isSingleLineTitle(topic) ? Infinity : maxTextWidth,
  });

  // Main row horizontal extras
  let mainRowExtras = 0;
  if (hasTaskSummary || topic.task) mainRowExtras += 22;
  if (topic.markers && topic.markers.length > 0) mainRowExtras += topic.markers.length * 20 + 4;
  if (topic.stickerId) mainRowExtras += 30;
  if (topic.href) mainRowExtras += 18;
  if (topic.note) mainRowExtras += 18;
  if (topic.provenance) {
    const firstCite = topic.provenance.citations?.[0];
    const citeCount = topic.provenance.citations?.length ?? 0;
    const badgeLabel = firstCite?.locator
      ? firstCite.locator
      : firstCite?.page
        ? `p.${firstCite.page}`
        : firstCite?.paragraph
          ? `§${firstCite.paragraph}`
          : citeCount > 0
            ? `${citeCount}`
            : topic.provenance.origin === "source"
              ? "SRC"
              : topic.provenance.origin === "ai"
                ? "AI"
                : "OK";
    const fullBadgeText = citeCount > 1 ? `${badgeLabel} +${citeCount - 1}` : badgeLabel;
    const measuredBadge = measurer.measurePlainText(fullBadgeText, {
      fontSize: 10,
      fontWeight: 600,
      maxWidth: 160,
    });
    mainRowExtras += Math.max(30, Math.min(130, Math.ceil(measuredBadge.width) + 24));
  }

  let mainRowWidth = measuredTitle.width + mainRowExtras;
  let mainRowHeight = Math.max(measuredTitle.height, topic.stickerId ? 24 : 18);

  // Side image
  if (topic.image && (topic.image.pos === "left" || topic.image.pos === "right")) {
    const imgW = Math.min(topic.image.width, 160);
    const imgH = Math.min(topic.image.height, 120);
    mainRowWidth += imgW + 8;
    mainRowHeight = Math.max(mainRowHeight, imgH);
  }

  let bodyWidth = mainRowWidth;
  let bodyHeight = mainRowHeight;

  // Top image
  if (topic.image && topic.image.pos === "top") {
    const imgW = Math.min(topic.image.width, 220);
    const imgH = Math.min(topic.image.height, 140);
    bodyWidth = Math.max(bodyWidth, imgW);
    bodyHeight += imgH + 8;
  }

  // Labels row(s) — simulate flex-wrap row packing so multi-label topics never overflow vertically
  if (topic.labels && topic.labels.length > 0) {
    const maxLabelLineW = Math.max(120, maxTextWidth + 40);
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

  // Structured properties chips (key: value)
  if (topic.properties && topic.properties.length > 0) {
    const maxPropLineW = Math.max(140, maxTextWidth + 40);
    let propRows = 1;
    let curRowW = 0;
    let maxRowW = 0;
    for (const prop of topic.properties) {
      const text = prop.value ? `${prop.key}: ${prop.value}` : prop.key;
      const measured = measurer.measurePlainText(text, {
        fontSize: 10,
        fontWeight: 500,
        maxWidth: maxPropLineW,
      });
      const chipW = Math.min(maxPropLineW, measured.width + 12);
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
    bodyHeight += propRows * 18 + (propRows - 1) * 4 + 4;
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

  const strokeW = topic.style?.strokeWidth ?? token.strokeWidth;
  const borderExtra = Math.ceil(strokeW * (topic.shape === "underline" ? 1 : 2));
  const effShape = topic.shape && topic.shape !== "auto" ? topic.shape : token.shape;
  const shapeExtraX =
    effShape === "diamond" ? 32 : effShape === "hexagon" ? 22 : effShape === "cloud" ? 20 : effShape === "pill" ? 12 : 0;
  const shapeExtraY =
    effShape === "diamond" ? 16 : effShape === "cloud" ? 12 : 0;

  const contentWidth = topic.customWidth
    ? Math.max(topic.customWidth, bodyWidth + padX * 2 + borderExtra + 8 + shapeExtraX)
    : Math.max(64, bodyWidth + padX * 2 + borderExtra + 10 + shapeExtraX);
  const contentHeight = Math.max(30, bodyHeight + padY * 2 + borderExtra + 2 + shapeExtraY);

  let calloutWidth = 0;
  let calloutHeight = 0;
  if (topic.callout) {
    const co = measurer.measureRichText(topic.callout.title, {
      fontSize: 12,
      fontWeight: 500,
      maxWidth: 220,
    });
    calloutWidth = Math.max(48, co.width + 24);
    calloutHeight = Math.max(24, co.height + 10);
  }

  const totalWidth = Math.max(contentWidth, calloutWidth);
  const totalHeight = calloutHeight > 0 ? contentHeight + calloutHeight + CALLOUT_GAP : contentHeight;

  return {
    width: Math.ceil(totalWidth),
    height: Math.ceil(totalHeight),
    contentWidth: Math.ceil(contentWidth),
    contentHeight: Math.ceil(contentHeight),
    calloutWidth: Math.ceil(calloutWidth),
    calloutHeight: Math.ceil(calloutHeight),
  };
}
