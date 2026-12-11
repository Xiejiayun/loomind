import { normalizeHexColor } from "../model/document.js";
import { compositeHexOverBg, hexToRgba, mixHexWithAlpha, relativeLuminance } from "../theme/tokens.js";
import type { PresentationThemeId } from "./schema.js";

// ============================================================================
// Curated Presentation Theme System (Decoupled from Mindmap Canvas Palettes)
// ============================================================================

export type PitchHeaderRuleStyle = "none" | "left-bar" | "hairline-bottom" | "eyebrow-pill";
export type PitchBackdropStyle = "editorial-orb" | "atelier-mesh" | "boardroom-band" | "tech-grid" | "swiss-rule" | "warm-arch";

export interface PresentationThemeSpec {
  id: PresentationThemeId;
  name: string;
  nameZh: string;
  description: string;
  descriptionZh: string;
  isDark: boolean;
  /** 8-digit hex colors (#RRGGBBAA) for consistent web/SVG/PPTX conversion */
  bgCanvas: string;
  bgSurface: string;
  bgSurfaceAlt: string;
  bgAccentTint: string;
  /** Deep dramatic canvas for hero-cover and section-divider contrast pacing */
  bgHero: string;
  /** Primary text color guaranteed >= 7:1 contrast on bgHero */
  textOnHero: string;
  /** Secondary muted text color guaranteed >= 4.5:1 contrast on bgHero */
  textMutedOnHero: string;
  /** Luminous highlight accent tuned for bgHero */
  heroAccent: string;
  borderHairline: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textOnAccent: string;
  accentPrimary: string;
  accentSecondary: string;
  semanticOk: string;
  semanticWarn: string;
  semanticDanger: string;
  /** Ordered harmonious series accents for subtree branches / cards / charts */
  seriesColors: readonly string[];
  fontDisplay: string;
  fontBody: string;
  fontMono: string;
  /** Cross-platform PPTX font faces */
  pptxFontDisplayEn: string;
  pptxFontBodyEn: string;
  pptxFontZh: string;
  radiusCard: number;
  headerRuleStyle: PitchHeaderRuleStyle;
  backdropStyle: PitchBackdropStyle;
  shadowLevel: "none" | "subtle" | "elevated";
}

function contrastRatioHex(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function pickTextOnFill(fillHex8: string): string {
  const white = "#FFFFFFFF";
  const ink = "#0F172AFF";
  return contrastRatioHex(white, fillHex8) >= contrastRatioHex(ink, fillHex8) ? white : ink;
}

/**
 * Ensures a custom accent color meets minimum contrast (>= 3.0:1 for large UI / accents)
 * against the canvas background by nudging luminance if necessary.
 */
function guardAccentContrast(accentHex8: string, bgCanvas: string, isDark: boolean): string {
  // Always flatten translucent accents against bgCanvas (or force full opacity) so WCAG contrast is computed accurately.
  const effectiveHex = compositeHexOverBg(accentHex8, bgCanvas);
  const { r, g, b, a } = hexToRgba(accentHex8);
  const toHex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0").toUpperCase();
  const opaqueHex = `#${toHex(r)}${toHex(g)}${toHex(b)}FF`;

  if (a >= 0.99 && contrastRatioHex(opaqueHex, bgCanvas) >= 3.0) return opaqueHex;
  if (a < 0.99 && contrastRatioHex(effectiveHex, bgCanvas) >= 3.0) {
    // Still return an opaque composited accent so textOnAccent and borders stay crisp across SVG & PPTX
    return effectiveHex;
  }

  const baseRgb = hexToRgba(a < 0.5 ? opaqueHex : effectiveHex);
  const blend = (channel: number, target: number, factor: number) =>
    Math.round(channel + (target - channel) * factor);
  const target = isDark ? 245 : 18;

  for (const factor of [0.25, 0.45, 0.65, 0.8]) {
    const candidate = `#${toHex(blend(baseRgb.r, target, factor))}${toHex(blend(baseRgb.g, target, factor))}${toHex(
      blend(baseRgb.b, target, factor),
    )}FF`;
    if (contrastRatioHex(candidate, bgCanvas) >= 3.0) return candidate;
  }
  return isDark ? "#A5B4FCFF" : "#3730A3FF";
}

export const PITCH_THEMES: Record<PresentationThemeId, PresentationThemeSpec> = {
  "editorial-porcelain": {
    id: "editorial-porcelain",
    name: "Editorial Porcelain",
    nameZh: "杂志白纸",
    description: "Warm archival paper canvas with crisp obsidian ink and terracotta-indigo editorial accents.",
    descriptionZh: "温润白纸画布搭配黑曜墨色正文与克制的赤陶/靛蓝编辑级强调色。",
    isDark: false,
    bgCanvas: "#FAF9F6FF",
    bgSurface: "#FFFFFFFF",
    bgSurfaceAlt: "#F3F1ECFF",
    bgAccentTint: "#EEF2FFFF",
    bgHero: "#161828FF",
    textOnHero: "#FAF9F6FF",
    textMutedOnHero: "#BFC5D9FF",
    heroAccent: "#A5B4FCFF",
    borderHairline: "#E5E2DAFF",
    borderStrong: "#CBC5B9FF",
    textPrimary: "#11131AFF",
    textSecondary: "#3F4554FF",
    textMuted: "#6B7280FF",
    textOnAccent: "#FFFFFFFF",
    accentPrimary: "#3730A3FF",
    accentSecondary: "#C2410CFF",
    semanticOk: "#059669FF",
    semanticWarn: "#D97706FF",
    semanticDanger: "#DC2626FF",
    seriesColors: ["#3730A3FF", "#C2410CFF", "#0F766EFF", "#6D28D9FF", "#B45309FF", "#0369A1FF"],
    fontDisplay: '"Instrument Serif", "Noto Serif SC", Georgia, serif',
    fontBody: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    pptxFontDisplayEn: "Georgia",
    pptxFontBodyEn: "Segoe UI",
    pptxFontZh: "Microsoft YaHei",
    radiusCard: 14,
    headerRuleStyle: "hairline-bottom",
    backdropStyle: "editorial-orb",
    shadowLevel: "subtle",
  },
  "obsidian-atelier": {
    id: "obsidian-atelier",
    name: "Obsidian Atelier",
    nameZh: "黑曜工坊",
    description: "Signature dark studio canvas with specular hairline cards and luminous iris accents.",
    descriptionZh: "Loomind 标志性深邃黑曜画布，搭配精细描边卡片与鸢尾紫高光。",
    isDark: true,
    bgCanvas: "#0B0D13FF",
    bgSurface: "#131722FF",
    bgSurfaceAlt: "#1A2030FF",
    bgAccentTint: "#1E1F3BFF",
    bgHero: "#070912FF",
    textOnHero: "#F8FAFCFF",
    textMutedOnHero: "#94A3B8FF",
    heroAccent: "#A5B4FCFF",
    borderHairline: "#252C3FFF",
    borderStrong: "#3A4461FF",
    textPrimary: "#F8FAFCFF",
    textSecondary: "#CBD5E1FF",
    textMuted: "#94A3B8FF",
    textOnAccent: "#0B0D13FF",
    accentPrimary: "#818CF8FF",
    accentSecondary: "#38BDF8FF",
    semanticOk: "#34D399FF",
    semanticWarn: "#FBBF24FF",
    semanticDanger: "#F87171FF",
    seriesColors: ["#818CF8FF", "#38BDF8FF", "#34D399FF", "#F472B6FF", "#FBBF24FF", "#A78BFAFF"],
    fontDisplay: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontBody: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    pptxFontDisplayEn: "Segoe UI",
    pptxFontBodyEn: "Segoe UI",
    pptxFontZh: "Microsoft YaHei",
    radiusCard: 14,
    headerRuleStyle: "eyebrow-pill",
    backdropStyle: "atelier-mesh",
    shadowLevel: "elevated",
  },
  "executive-slate": {
    id: "executive-slate",
    name: "Executive Slate",
    nameZh: "商务岩灰",
    description: "Crisp boardroom white canvas with deep navy ink, structured slate surfaces, and cobalt highlights.",
    descriptionZh: "董事会级纯净白底搭配深海藏青主墨、冷灰结构卡片与钴蓝重点强调。",
    isDark: false,
    bgCanvas: "#FFFFFFFF",
    bgSurface: "#F8FAFCFF",
    bgSurfaceAlt: "#F1F5F9FF",
    bgAccentTint: "#EFF6FFFF",
    bgHero: "#0F172AFF",
    textOnHero: "#F8FAFCFF",
    textMutedOnHero: "#94A3B8FF",
    heroAccent: "#60A5FAFF",
    borderHairline: "#E2E8F0FF",
    borderStrong: "#CBD5E1FF",
    textPrimary: "#0F172AFF",
    textSecondary: "#334155FF",
    textMuted: "#64748BFF",
    textOnAccent: "#FFFFFFFF",
    accentPrimary: "#1D4ED8FF",
    accentSecondary: "#0284C7FF",
    semanticOk: "#047857FF",
    semanticWarn: "#B45309FF",
    semanticDanger: "#B91C1CFF",
    seriesColors: ["#1D4ED8FF", "#0284C7FF", "#0F766EFF", "#4F46E5FF", "#D97706FF", "#475569FF"],
    fontDisplay: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontBody: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    pptxFontDisplayEn: "Calibri",
    pptxFontBodyEn: "Calibri",
    pptxFontZh: "Microsoft YaHei",
    radiusCard: 10,
    headerRuleStyle: "left-bar",
    backdropStyle: "boardroom-band",
    shadowLevel: "none",
  },
  "midnight-tech": {
    id: "midnight-tech",
    name: "Midnight Tech",
    nameZh: "午夜科技",
    description: "Keynote dark slate canvas with crisp cyan and emerald telemetry accents and monospace eyebrow cues.",
    descriptionZh: "深邃蓝黑发布会画布，搭配冰青与翡翠数据高光及等宽眉标细节。",
    isDark: true,
    bgCanvas: "#070B14FF",
    bgSurface: "#101727FF",
    bgSurfaceAlt: "#172136FF",
    bgAccentTint: "#0B2938FF",
    bgHero: "#04070FFF",
    textOnHero: "#F8FAFCFF",
    textMutedOnHero: "#94A3B8FF",
    heroAccent: "#22D3EEFF",
    borderHairline: "#1E2C45FF",
    borderStrong: "#2E4266FF",
    textPrimary: "#F8FAFCFF",
    textSecondary: "#CBD5E1FF",
    textMuted: "#94A3B8FF",
    textOnAccent: "#070B14FF",
    accentPrimary: "#22D3EEFF",
    accentSecondary: "#34D399FF",
    semanticOk: "#34D399FF",
    semanticWarn: "#FBBF24FF",
    semanticDanger: "#F87171FF",
    seriesColors: ["#22D3EEFF", "#34D399FF", "#818CF8FF", "#38BDF8FF", "#FBBF24FF", "#F472B6FF"],
    fontDisplay: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontBody: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    pptxFontDisplayEn: "Segoe UI",
    pptxFontBodyEn: "Segoe UI",
    pptxFontZh: "Microsoft YaHei",
    radiusCard: 12,
    headerRuleStyle: "eyebrow-pill",
    backdropStyle: "tech-grid",
    shadowLevel: "elevated",
  },
  "minimal-ink": {
    id: "minimal-ink",
    name: "Minimal Ink",
    nameZh: "极简墨印",
    description: "Swiss monochrome layout with stark white canvas, sharp hairline rules, and print-ready legibility.",
    descriptionZh: "瑞士极简黑白排版，纯白画布配锐利细线与单点主色，兼顾屏幕与打印可读性。",
    isDark: false,
    bgCanvas: "#FFFFFFFF",
    bgSurface: "#F6F6F6FF",
    bgSurfaceAlt: "#ECECECFF",
    bgAccentTint: "#F3F4F6FF",
    bgHero: "#0A0A0AFF",
    textOnHero: "#FAFAFAFF",
    textMutedOnHero: "#A1A1AAFF",
    heroAccent: "#E4E4E7FF",
    borderHairline: "#D4D4D8FF",
    borderStrong: "#A1A1AAFF",
    textPrimary: "#0A0A0AFF",
    textSecondary: "#27272AFF",
    textMuted: "#52525BFF",
    textOnAccent: "#FFFFFFFF",
    accentPrimary: "#111827FF",
    accentSecondary: "#374151FF",
    semanticOk: "#15803DFF",
    semanticWarn: "#B45309FF",
    semanticDanger: "#B91C1CFF",
    seriesColors: ["#111827FF", "#374151FF", "#6B7280FF", "#0F766EFF", "#1D4ED8FF", "#9A3412FF"],
    fontDisplay: '"Helvetica Neue", "Inter", "PingFang SC", "Microsoft YaHei", sans-serif',
    fontBody: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    pptxFontDisplayEn: "Arial",
    pptxFontBodyEn: "Arial",
    pptxFontZh: "Microsoft YaHei",
    radiusCard: 6,
    headerRuleStyle: "hairline-bottom",
    backdropStyle: "swiss-rule",
    shadowLevel: "none",
  },
  "warm-studio": {
    id: "warm-studio",
    name: "Warm Studio",
    nameZh: "暖砂工坊",
    description: "Strategy workshop sand canvas with espresso ink and grounded sage and amber highlights.",
    descriptionZh: "温润暖砂战略工作坊画布，浓缩咖啡墨色搭配鼠尾草绿与琥珀重点。",
    isDark: false,
    bgCanvas: "#F7F3ECFF",
    bgSurface: "#FFFDF9FF",
    bgSurfaceAlt: "#EFE8DCFF",
    bgAccentTint: "#E7F1ECFF",
    bgHero: "#1F2A26FF",
    textOnHero: "#F7F3ECFF",
    textMutedOnHero: "#C4BEB3FF",
    heroAccent: "#86C8B6FF",
    borderHairline: "#DFD6C7FF",
    borderStrong: "#C8BBA6FF",
    textPrimary: "#241C18FF",
    textSecondary: "#4D4039FF",
    textMuted: "#74655CFF",
    textOnAccent: "#FFFFFFFF",
    accentPrimary: "#2F6F5EFF",
    accentSecondary: "#B45309FF",
    semanticOk: "#2F6F5EFF",
    semanticWarn: "#B45309FF",
    semanticDanger: "#B91C1CFF",
    seriesColors: ["#2F6F5EFF", "#B45309FF", "#9A3412FF", "#475569FF", "#0F766EFF", "#7C2D12FF"],
    fontDisplay: '"Instrument Serif", "Noto Serif SC", Georgia, serif',
    fontBody: '"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    pptxFontDisplayEn: "Georgia",
    pptxFontBodyEn: "Calibri",
    pptxFontZh: "Microsoft YaHei",
    radiusCard: 14,
    headerRuleStyle: "left-bar",
    backdropStyle: "warm-arch",
    shadowLevel: "subtle",
  },
};

export const PITCH_THEME_LIST: readonly PresentationThemeSpec[] = [
  PITCH_THEMES["editorial-porcelain"],
  PITCH_THEMES["obsidian-atelier"],
  PITCH_THEMES["executive-slate"],
  PITCH_THEMES["midnight-tech"],
  PITCH_THEMES["minimal-ink"],
  PITCH_THEMES["warm-studio"],
];

/**
 * Resolves a PresentationThemeSpec by themeId (or falls back smoothly based on
 * light/dark appearance), optionally applying a WCAG-guarded brand accent color.
 */
export function getPresentationTheme(
  themeId?: PresentationThemeId,
  appearance?: "light" | "dark",
  brandAccent?: string,
): PresentationThemeSpec {
  const resolvedId: PresentationThemeId =
    themeId && themeId in PITCH_THEMES
      ? themeId
      : appearance === "dark"
        ? "obsidian-atelier"
        : "editorial-porcelain";

  const base = PITCH_THEMES[resolvedId];
  if (!brandAccent) return base;

  const normalized = normalizeHexColor(brandAccent);
  const guarded = guardAccentContrast(normalized, base.bgCanvas, base.isDark);
  const guardedOnHero = guardAccentContrast(normalized, base.bgHero, true);
  return {
    ...base,
    accentPrimary: guarded,
    heroAccent: guardedOnHero,
    textOnAccent: pickTextOnFill(guarded),
    bgAccentTint: mixHexWithAlpha(guarded, base.isDark ? 0.16 : 0.1),
    seriesColors: [guarded, ...base.seriesColors.slice(1)],
  };
}
