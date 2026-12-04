export { sanitizeSafeHref } from "@loomind/core";

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseHexColor(hex: string): RgbaColor | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3 || clean.length === 4) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    const a = clean.length === 4 ? parseInt(clean[3] + clean[3], 16) / 255 : 1;
    return Number.isNaN(r + g + b + a) ? null : { r, g, b, a };
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
    return Number.isNaN(r + g + b + a) ? null : { r, g, b, a };
  }
  return null;
}

export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  };
}

function relativeLuminance(c: RgbaColor): number {
  const [r, g, b] = [c.r, c.g, c.b].map((channel) => {
    const s = Math.max(0, Math.min(255, channel)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatioHex(fgHex: string, bgHex: string, backdropHex = "#FFFFFF"): number {
  const fgRaw = parseHexColor(fgHex);
  const bgRaw = parseHexColor(bgHex);
  const backdrop = parseHexColor(backdropHex) ?? { r: 255, g: 255, b: 255, a: 1 };
  if (!fgRaw || !bgRaw) return 1;
  const effectiveBg = bgRaw.a < 1 ? compositeOver(bgRaw, backdrop) : bgRaw;
  const effectiveFg = fgRaw.a < 1 ? compositeOver(fgRaw, effectiveBg) : fgRaw;
  const l1 = Math.max(relativeLuminance(effectiveFg), relativeLuminance(effectiveBg));
  const l2 = Math.min(relativeLuminance(effectiveFg), relativeLuminance(effectiveBg));
  return (l1 + 0.05) / (l2 + 0.05);
}

const READABLE_TEXT_CACHE = new Map<string, string>();
const READABLE_TEXT_CACHE_MAX = 512;

/**
 * Picks a WCAG-readable foreground color against `bgHex` (composited over `backdropHex` when translucent).
 * Preserves `preferred` if it already meets `minContrast`; otherwise picks the higher-contrast option.
 */
export function pickReadableTextColor(
  bgHex: string,
  options?: {
    backdropHex?: string;
    preferred?: string;
    dark?: string;
    light?: string;
    minContrast?: number;
  },
): string {
  const dark = options?.dark ?? "#0F172A";
  const light = options?.light ?? "#FFFFFF";
  const backdropHex = options?.backdropHex ?? "#FFFFFF";
  const minContrast = options?.minContrast ?? 4.5;
  const preferred = options?.preferred ?? "";
  const key = `${bgHex}|${backdropHex}|${preferred}|${dark}|${light}|${minContrast}`;
  const hit = READABLE_TEXT_CACHE.get(key);
  if (hit !== undefined) return hit;

  let result: string;
  if (preferred && contrastRatioHex(preferred, bgHex, backdropHex) >= minContrast) {
    result = preferred;
  } else {
    const darkRatio = contrastRatioHex(dark, bgHex, backdropHex);
    const lightRatio = contrastRatioHex(light, bgHex, backdropHex);
    result = darkRatio >= lightRatio ? dark : light;
  }
  if (READABLE_TEXT_CACHE.size >= READABLE_TEXT_CACHE_MAX) READABLE_TEXT_CACHE.clear();
  READABLE_TEXT_CACHE.set(key, result);
  return result;
}
