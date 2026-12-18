import type { MindmapThemeConfig, MindmapTopic, TopicShape } from "../model/document.js";
import {
  compositeHexOverBg, isDarkFill, mixHexWithAlpha, relativeLuminance,
  type DepthStyleToken, type PaletteSpec,
} from "./tokens.js";

function readableInk(preferred: string, background: string): string {
  const luminance = relativeLuminance(background);
  const contrast = (color: string) => {
    const ink = relativeLuminance(color);
    return (Math.max(ink, luminance) + 0.05) / (Math.min(ink, luminance) + 0.05);
  };
  const opaque = compositeHexOverBg(preferred, background);
  if (contrast(opaque) >= 4.5) return opaque;
  const target = luminance > 0.179 ? "#000000FF" : "#FFFFFFFF";
  for (const strength of [0.68, 0.46, 0.24]) {
    const ink = compositeHexOverBg(mixHexWithAlpha(opaque, strength), target);
    if (contrast(ink) >= 4.5) return ink;
  }
  return target;
}

function explicitRadius(shape: TopicShape): number {
  if (shape === "rounded") return 6;
  if (shape === "capsule") return 18;
  return shape === "pill" ? 9999 : 0;
}

export function resolveTopicAppearance(
  token: DepthStyleToken,
  palette: PaletteSpec,
  theme: MindmapThemeConfig,
  depth: number,
  branchIndex: number,
  topic?: Pick<MindmapTopic, "style" | "shape">,
) {
  const style = topic?.style;
  const branchColor = style?.lineColor ?? palette.branches[theme.rainbowBranches ? branchIndex % palette.branches.length : 0];
  const tone = palette.branchTones?.[branchColor];
  const explicitShape = topic?.shape && topic.shape !== "auto" ? topic.shape : undefined;
  const shape = explicitShape ?? token.shape;
  const underlineMode = shape === "underline" || (topic?.shape === undefined && token.underlineMode);
  const explicitBox = explicitShape && !underlineMode;
  const neonGlow = token.surface ? false : palette.neonGlow;

  let defaultFill = palette.cardBg;
  if (token.surface === "bare" && !explicitBox) {
    defaultFill = "#00000000";
  } else if (depth === 0) {
    defaultFill = palette.rootFill;
  } else if (underlineMode) {
    defaultFill = "#00000000";
  } else if (token.surface === "tinted") {
    const paper = isDarkFill(palette.cardBg) === palette.isDark ? palette.cardBg : palette.canvasBg;
    defaultFill = compositeHexOverBg(mixHexWithAlpha(tone?.pigment ?? branchColor, token.softFillAlpha), paper);
  } else if (token.softFillAlpha > 0 || explicitBox) {
    defaultFill = mixHexWithAlpha(branchColor, token.softFillAlpha || (palette.isDark ? 0.22 : 0.12));
  }

  let defaultStrokeWidth = token.strokeWidth;
  if (explicitBox && defaultStrokeWidth === 0) {
    defaultStrokeWidth = shape === "capsule" || shape === "diamond" || shape === "hexagon" || shape === "cloud" ? 1.6 : 1.2;
  } else if (explicitBox && token.underlineMode) {
    defaultStrokeWidth = 1.5;
  }
  const defaultStroke = depth === 0 ? palette.rootStroke : underlineMode || defaultStrokeWidth > 0 ? branchColor : palette.cardBorder;
  const fillPattern = style?.fillPattern;
  const fillColor = fillPattern === "none" ? "#00000000" : style?.fillColor ?? (fillPattern ? branchColor : defaultFill);
  const background = underlineMode ? palette.canvasBg : compositeHexOverBg(fillColor, palette.canvasBg);
  const isDarkBg = isDarkFill(background);
  const preferredInk = token.surface
    ? depth === 0 ? palette.rootFill : tone?.ink ?? branchColor
    : depth === 0 && fillColor === palette.rootFill ? palette.rootText
    : isDarkBg ? "#FFFFFFFF" : palette.isDark ? "#0F172AFF" : palette.textPrimary;

  return {
    accentColor: depth === 0 ? palette.rootStroke : branchColor,
    fillColor,
    strokeColor: style?.strokeColor ?? defaultStroke,
    strokeWidth: style?.strokeWidth ?? (neonGlow && depth === 0 ? 2 : defaultStrokeWidth),
    ...(style?.strokeDash && { strokeDash: style.strokeDash }),
    textColor: style?.textColor ?? readableInk(preferredInk, background),
    fontSize: style?.fontSize ?? token.fontSize,
    fontWeight: style?.fontWeight ?? token.fontWeight,
    fontFamily: style?.fontFamily,
    fillPattern,
    lineKind: style?.lineKind,
    lineWidth: style?.lineWidth ?? token.lineWidth,
    flatStyle: Boolean(theme.topicStyles || fillPattern || token.surface),
    centerContent: token.surface === "bare",
    paddingX: token.paddingX,
    paddingY: token.paddingY,
    cornerRadius: style?.cornerRadius ?? (explicitShape ? explicitRadius(shape) : token.cornerRadius),
    shape,
    underlineMode,
    isDarkBg,
    neonGlow,
  };
}
