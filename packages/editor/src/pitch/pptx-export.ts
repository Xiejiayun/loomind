import {
  computeDeckLayout,
  fitPitchFooterText,
  formatPitchChartValue,
  getPitchChartNumberFormat,
  projectPitchChart,
  getLocale,
  getPresentationTheme,
  applyThemePatch,
  getThemePalette,
  guardStalePitchSlidesForDelivery,
  isAllowedImageMimeType,
  isChineseLocale,
  isSafeExternalAssetUrl,
  PITCH_STAGE_WIDTH_IN,
  pxToIn,
  pxToInY,
  renderSubtreeToSvg,
  type ComputedBlockRect,
  type ComputedPitchTextBox,
  type GroundedText,
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type MindmapTaskStatus,
  type PitchDeckV2,
  type PitchSlideV2,
  type PitchRect,
  type PresentationThemeId,
  type PresentationThemeSpec,
  type SlideBlock,
} from "@loomind/core";
import { getEditorMessages } from "../i18n.js";
import { resolveActivePitchDeck, type PitchSlide } from "./compiler.js";
import { denseSlotName, denseSurfaceHex, denseWarningInk, pitchCitationNumbers } from "./dense-content.js";
import { formatLatexForNativePptx } from "./equation-native.js";
import { chartShowsValues, chartStatusText, chartTextWidth, describeChartForDelivery, fitChartLabel, fitChartName, getSlideChartData, wrapChartText } from "./chart-presentation.js";

// ============================================================================
// Publication-Grade Native PPTX Exporter (Pitch v2 + Legacy PitchSlide compat)
// Uses LAYOUT_WIDE (13.333 × 7.5 in), defineSlideMaster, native shapes/tables/
// timelines, high-DPI transparent subtree PNGs, externalUrl fetching, CJK font
// safety (+15% height buffer), and rich speaker notes.
// ============================================================================

export interface PptxFailedImage {
  slideId: string;
  resourceId: string;
  externalUrl?: string;
  sourceUrl?: string;
  reason: string;
}

export interface PptxImageDeliveryReport {
  totalImages: number;
  embeddedImageCount: number;
  proxiedImageCount: number;
  failedImages: PptxFailedImage[];
}

export interface ExportPitchPptxOptions {
  sheetId?: string;
  locale?: Locale;
  appearance?: "light" | "dark";
  themeId?: PresentationThemeId;
  /** Optional custom deck override */
  deck?: PitchDeckV2;
  /** When true, returns ArrayBuffer / Uint8Array bytes instead of triggering browser download (useful for testing) */
  outputMode?: "download" | "uint8array";
  /** Optional same-origin proxy URL builder used as fallback when direct external image fetches fail (e.g. CORS). */
  proxyUrlBuilder?: (externalUrl: string) => string;
  /** Optional callback receiving image embedding & fallback delivery diagnostics after export completes. */
  onDeliveryReport?: (report: PptxImageDeliveryReport) => void;
  /** Export-only appendix, added after layout; never enters persisted deck notes. */
  sourceSnapshot?: { fingerprint: string; generatedAt: string; memo: string };
}

function hex6(hex8: string): string {
  return hex8.replace("#", "").slice(0, 6).toUpperCase();
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u9FFF\uF900-\uFAFF]/.test(text);
}

function pickFontFace(
  text: string,
  theme: PresentationThemeSpec,
  isDisplay: boolean,
  locale: Locale,
): string {
  if (isChineseLocale(locale) || hasCjk(text)) return theme.pptxFontZh;
  return isDisplay ? theme.pptxFontDisplayEn : theme.pptxFontBodyEn;
}

/** Match the fixed native format, including zeros that SVG display text trims. */
function nativeChartNumberText(value: number, format: ReturnType<typeof getPitchChartNumberFormat>, role: "value" | "tick"): string {
  const precision = role === "value" ? format.valuePrecision : format.tickPrecision;
  const number = value === 0 ? "0" : precision.notation === "scientific"
    ? value.toExponential(precision.decimals).replace(/e([+-])(\d+)$/, (_, sign: string, exponent: string) => `E${sign}${exponent.padStart(2, "0")}`)
    : value.toFixed(precision.decimals);
  const unit = format.unitMode === "inline" ? format.unit : undefined;
  if (!unit) return number;
  if (["$", "¥", "€", "£"].includes(unit)) return number.startsWith("-") ? `-${unit}${number.slice(1)}` : `${unit}${number}`;
  return `${number}${unit}`;
}

/** Budget actual native labels before Office lays them outside their marks. */
function nativeChartLabelLayout(projection: Extract<ReturnType<typeof projectPitchChart>, { status: "ready" }>,
  format: ReturnType<typeof getPitchChartNumberFormat>, chartW: number, chartH: number,
  plot: { x: number; y: number; w: number; h: number }, categoryGutter: number) {
  if (!projection.domain) return { showValue: false, majorUnit: undefined };
  const { domain, categories, series, renderType } = projection;
  const span = domain.max - domain.min, width = chartW * 72, plotLeft = width * plot.x, plotWidth = width * plot.w;
  const horizontal = renderType === "bar", categoryBand = (horizontal ? chartH * 72 * plot.h : plotWidth) / categories.length;
  // Native clustered bars use 150% gap width. Data-label boxes are about 16.3pt high.
  const markPitch = categoryBand / (series.length === 1 ? 1 : series.length + 1.5);
  const showValue = chartShowsValues(projection) && (!horizontal || markPitch >= 18) && series.every(item => item.values.every((value, index) => {
    const textWidth = chartTextWidth(nativeChartNumberText(value, format, "value"), 10);
    if (horizontal) {
      const position = (value - domain.min) / span * plotWidth;
      const room = value < 0 ? position + categoryGutter * 72 : width - plotLeft - position;
      return textWidth + 8 <= room;
    }
    const center = plotLeft + (index + 0.5) * categoryBand;
    const room = renderType === "line" ? Math.min(categoryBand, width - center) : markPitch;
    return textWidth + 8 <= room;
  }));
  let majorUnit = domain.majorUnit;
  if (horizontal) {
    const tickWidth = Math.max(...domain.ticks.map(value => chartTextWidth(nativeChartNumberText(value, format, "tick"), 10)));
    const spacing = plotWidth * (domain.majorUnit / span);
    // Integer multiples preserve the existing precision and zero-aligned scale.
    const maxStride = Math.max(1, Math.floor(Math.max(Math.abs(domain.min), Math.abs(domain.max)) / domain.majorUnit + 1e-10));
    const stride = Math.min(maxStride, Math.max(1, Math.ceil((tickWidth + 12) / spacing)));
    if (stride > 1) majorUnit = Number((domain.majorUnit * stride).toPrecision(14));
  }
  return { showValue, majorUnit };
}

/**
 * Adds a +15% vertical safety buffer for CJK text boxes so PowerPoint / WPS /
 * Keynote never clips tall CJK glyphs.
 */
function safeTextHeight(heightIn: number, text: string, locale: Locale): number {
  const factor = isChineseLocale(locale) || hasCjk(text) ? 1.15 : 1.0;
  return Math.round(heightIn * factor * 1000) / 1000;
}

function formatTaskStatusLabel(status: MindmapTaskStatus, locale: Locale): string {
  const pm = getEditorMessages(locale).pitch;
  switch (status) {
    case "done":
      return `[${pm.taskDone}]`;
    case "blocked":
      return `[${pm.taskBlocked}]`;
    case "in_progress":
      return `[${pm.taskInProgress}]`;
    default:
      return `[${pm.taskTodo}]`;
  }
}

function buildSpeakerNotesText(slide: PitchSlideV2): string {
  const parts: string[] = [];
  if (slide.speakerNotes.openingHook?.trim()) {
    parts.push(slide.speakerNotes.openingHook.trim());
  }
  if (slide.speakerNotes.talkingPoints.length > 0) {
    parts.push(slide.speakerNotes.talkingPoints.map((tp) => `• ${tp}`).join("\n"));
  }
  if (slide.speakerNotes.overflowText?.trim()) {
    parts.push(`--- Additional Detail ---\n${slide.speakerNotes.overflowText.trim()}`);
  }
  if (slide.speakerNotes.transitionToNext?.trim()) {
    parts.push(`Transition: ${slide.speakerNotes.transitionToNext.trim()}`);
  }
  if (slide.speakerNotes.caveatsAndSources.length > 0) {
    parts.push(`Sources & Caveats:\n${slide.speakerNotes.caveatsAndSources.join("\n")}`);
  }
  return parts.join("\n\n").trim();
}

const ASSET_FETCH_TIMEOUT_MS = 10_000;
const MAX_FETCHED_ASSET_BYTES = 10 * 1024 * 1024;
const ALLOWED_DATA_IMAGE_URI_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i;

function bytesToBase64(bytes: Uint8Array): string | null {
  if (typeof btoa !== "function") return null;
  const chunks: string[] = [];
  const CHUNK_SIZE = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + CHUNK_SIZE)));
  }
  return btoa(chunks.join(""));
}

function decodeBase64Utf8(base64: string): string | null {
  try {
    if (typeof atob !== "function") return null;
    const bin = atob(base64.replace(/\s+/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

async function readResponseBytesWithLimit(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declaredLen = Number(res.headers.get("content-length"));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    void res.body?.cancel();
    return null;
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) return null;
    return new Uint8Array(buf);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export interface ResolveAssetOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Optional same-origin proxy URL builder tried when direct fetch fails (e.g. due to CORS). */
  proxyUrlBuilder?: (externalUrl: string) => string;
}

export interface ResolveAssetDetailedResult {
  dataUrl: string | null;
  viaProxy: boolean;
  reason?: string;
}

/**
 * Resolves an InlineAsset into a `data:<mime>;base64,...` URI safe for `pptxgenjs`,
 * returning detailed delivery diagnostics (including whether proxy fallback was used).
 */
export async function resolveAssetToDataUrlDetailed(
  asset: Pick<InlineAsset, "mimeType" | "dataBase64" | "externalUrl"> | undefined,
  opts?: ResolveAssetOptions,
): Promise<ResolveAssetDetailedResult> {
  if (!asset) return { dataUrl: null, viaProxy: false, reason: "missing_asset" };
  const timeoutMs = opts?.timeoutMs ?? ASSET_FETCH_TIMEOUT_MS;
  const maxBytes = opts?.maxBytes ?? MAX_FETCHED_ASSET_BYTES;

  const finalizeDataUrl = async (mime: string, dataUrl: string, rawSvg?: string): Promise<string | null> => {
    const normalizedMime = mime.toLowerCase().split(";")[0].trim();
    if (!isAllowedImageMimeType(normalizedMime)) return null;
    if (normalizedMime === "image/svg+xml") {
      const svgText =
        rawSvg ??
        (() => {
          const comma = dataUrl.indexOf(",");
          return comma >= 0 ? decodeBase64Utf8(dataUrl.slice(comma + 1)) : null;
        })();
      if (!svgText) return null;
      const rasterized = await rasterizeSvgToPngDataUrl(svgText, 3);
      return rasterized?.dataUrl ?? null;
    }
    return dataUrl;
  };

  if (asset.dataBase64) {
    if (!isAllowedImageMimeType(asset.mimeType)) return { dataUrl: null, viaProxy: false, reason: "disallowed_mime" };
    const rawDataUrl = `data:${asset.mimeType};base64,${asset.dataBase64}`;
    const dataUrl = await finalizeDataUrl(asset.mimeType, rawDataUrl);
    return { dataUrl, viaProxy: false, ...(dataUrl ? {} : { reason: "svg_rasterize_failed" }) };
  }
  if (!asset.externalUrl) return { dataUrl: null, viaProxy: false, reason: "no_source_data" };
  if (asset.externalUrl.startsWith("data:")) {
    if (!ALLOWED_DATA_IMAGE_URI_RE.test(asset.externalUrl)) {
      return { dataUrl: null, viaProxy: false, reason: "disallowed_data_uri" };
    }
    const mimeMatch = /^data:(image\/[^;,]+)/i.exec(asset.externalUrl);
    if (!mimeMatch) return { dataUrl: null, viaProxy: false, reason: "invalid_data_uri" };
    const dataUrl = await finalizeDataUrl(mimeMatch[1], asset.externalUrl);
    return { dataUrl, viaProxy: false, ...(dataUrl ? {} : { reason: "svg_rasterize_failed" }) };
  }
  if (!isSafeExternalAssetUrl(asset.externalUrl)) {
    return { dataUrl: null, viaProxy: false, reason: "unsafe_url" };
  }

  if (typeof fetch !== "function") return { dataUrl: null, viaProxy: false, reason: "fetch_unavailable" };

  const attemptFetch = async (targetUrl: string): Promise<{ dataUrl: string | null; reason?: string }> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(targetUrl, {
        credentials: "same-origin",
        signal: ctrl.signal,
      });
      if (!res.ok) {
        void res.body?.cancel();
        return { dataUrl: null, reason: `http_${res.status}` };
      }
      const headerMime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const mime = headerMime || asset.mimeType || "image/png";
      if (!isAllowedImageMimeType(mime)) {
        void res.body?.cancel();
        return { dataUrl: null, reason: "disallowed_mime" };
      }
      const bytes = await readResponseBytesWithLimit(res, maxBytes);
      if (!bytes || bytes.byteLength === 0) return { dataUrl: null, reason: "empty_or_oversized" };
      if (mime === "image/svg+xml") {
        const svgText = new TextDecoder().decode(bytes);
        const dataUrl = await finalizeDataUrl(mime, "", svgText);
        return { dataUrl, ...(dataUrl ? {} : { reason: "svg_rasterize_failed" }) };
      }
      const b64 = bytesToBase64(bytes);
      if (!b64) return { dataUrl: null, reason: "encode_failed" };
      return { dataUrl: `data:${mime};base64,${b64}` };
    } catch {
      return { dataUrl: null, reason: "network_or_cors_error" };
    } finally {
      clearTimeout(timer);
    }
  };

  const direct = await attemptFetch(asset.externalUrl);
  if (direct.dataUrl) {
    return { dataUrl: direct.dataUrl, viaProxy: false };
  }

  // Fallback to same-origin authenticated proxy for remote http(s) assets blocked by CORS/hotlink rules
  if (opts?.proxyUrlBuilder && /^https?:\/\//i.test(asset.externalUrl)) {
    const proxyUrl = opts.proxyUrlBuilder(asset.externalUrl);
    if (proxyUrl && proxyUrl !== asset.externalUrl) {
      const proxied = await attemptFetch(proxyUrl);
      if (proxied.dataUrl) {
        return { dataUrl: proxied.dataUrl, viaProxy: true };
      }
      return { dataUrl: null, viaProxy: true, reason: proxied.reason ?? direct.reason ?? "proxy_fetch_failed" };
    }
  }

  return { dataUrl: null, viaProxy: false, reason: direct.reason ?? "fetch_failed" };
}

/**
 * Resolves an InlineAsset into a `data:<mime>;base64,...` URI safe for `pptxgenjs`.
 * Enforces URL protocol allowlist, MIME allowlist, fetch timeout, byte-size cap,
 * optional same-origin proxy fallback, and rasterizes `image/svg+xml` assets to PNG.
 */
export async function resolveAssetToDataUrl(
  asset: Pick<InlineAsset, "mimeType" | "dataBase64" | "externalUrl"> | undefined,
  opts?: ResolveAssetOptions,
): Promise<string | null> {
  const res = await resolveAssetToDataUrlDetailed(asset, opts);
  return res.dataUrl;
}

/**
 * Legacy helper alias for resolving a raw image URL / data URI into a pptxgenjs-safe
 * data URL using the same allowlist, timeout, size cap, and SVG rasterization rules.
 */
export async function resolveSlideImageForPptx(
  imageUrl: string | undefined,
  opts?: ResolveAssetOptions,
): Promise<string | null> {
  if (!imageUrl) return null;
  return resolveAssetToDataUrl(
    {
      mimeType: "image/png",
      dataBase64: "",
      externalUrl: imageUrl,
    },
    opts,
  );
}

/**
 * Rasterizes a Pitch-themed subtree SVG string into a crisp high-DPI transparent
 * PNG data URL using an offscreen `<canvas>`. Gracefully returns `null` in
 * headless / non-DOM environments (Node/Vitest) so PPTX export never crashes.
 */
async function rasterizeSvgToPngDataUrl(
  svgStr: string,
  scale = 3,
): Promise<{ dataUrl: string; aspect: number } | null> {
  if (
    !svgStr ||
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }

  let width = 800;
  let height = 500;
  try {
    const wMatch = svgStr.match(/\bwidth="([\d.]+)"/);
    const hMatch = svgStr.match(/\bheight="([\d.]+)"/);
    if (wMatch && hMatch) {
      const parsedW = Number(wMatch[1]);
      const parsedH = Number(hMatch[1]);
      if (Number.isFinite(parsedW) && parsedW > 0 && Number.isFinite(parsedH) && parsedH > 0) {
        width = parsedW;
        height = parsedH;
      }
    }
  } catch {
    // keep default aspect
  }

  const maxDim = 2800;
  const effScale = Math.min(scale, maxDim / Math.max(width, height));
  const pixelW = Math.max(1, Math.round(width * effScale));
  const pixelH = Math.max(1, Math.round(height * effScale));

  const svgBlob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  const img = new Image();
  const canvas = document.createElement("canvas");

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("SVG rasterization failed"));
      img.src = url;
    });
    canvas.width = pixelW;
    canvas.height = pixelH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.scale(effScale, effScale);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/png");
    if (!dataUrl || !dataUrl.startsWith("data:image/png")) return null;
    return { dataUrl, aspect: width / height };
  } catch {
    return null;
  } finally {
    img.onload = null;
    img.onerror = null;
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}

function fitContainedBox(
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  aspect: number,
): { x: number; y: number; w: number; h: number } {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : boxW / boxH;
  const boxAspect = boxW / boxH;
  const w = safeAspect >= boxAspect ? boxW : boxH * safeAspect;
  const h = safeAspect >= boxAspect ? boxW / safeAspect : boxH;
  return {
    x: Math.round((boxX + (boxW - w) / 2) * 1000) / 1000,
    y: Math.round((boxY + (boxH - h) / 2) * 1000) / 1000,
    w: Math.round(w * 1000) / 1000,
    h: Math.round(h * 1000) / 1000,
  };
}

/**
 * Exports a canonical PitchDeckV2 to a publication-grade natively editable `.pptx`
 * file (`LAYOUT_WIDE` 13.333×7.5in) matching `computeDeckLayout` geometry.
 */
export async function exportPitchV2ToPptx(
  doc: MindmapDocument,
  deck: PitchDeckV2,
  filename = "mindmap-pitch.pptx",
  opts?: ExportPitchPptxOptions,
): Promise<Uint8Array | void> {
  if (!deck.slides.some((slide) => !slide.hidden)) {
    throw new Error("Include at least one slide before exporting the presentation.");
  }
  const { default: PptxGenJS } = await import("pptxgenjs");
  const locale: Locale = opts?.locale ?? (deck.intent?.language as Locale | undefined) ?? getLocale();
  const isZh = isChineseLocale(locale);
  const sheet = doc.sheets.find((s) => s.id === (opts?.sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const deliveryDeck = sheet ? guardStalePitchSlidesForDelivery(deck, sheet) : deck;
  const theme = getPresentationTheme(opts?.themeId ?? deliveryDeck.theme.themeId, opts?.appearance, deliveryDeck.theme.brandAccent);
  const deckLayout = computeDeckLayout(deliveryDeck, theme);

  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13.333 × 7.5 in
  pptx.title = deliveryDeck.title;
  pptx.subject = deliveryDeck.subtitle ?? deliveryDeck.governingThought ?? "";
  pptx.author = "Loomind";

  const bgHex = hex6(theme.bgCanvas);
  const bgHeroHex = hex6(theme.bgHero);
  const textOnHeroHex = hex6(theme.textOnHero);
  const textMutedOnHeroHex = hex6(theme.textMutedOnHero);
  const heroAccentHex = hex6(theme.heroAccent);
  const surfaceHex = hex6(theme.bgSurface);
  const surfaceAltHex = hex6(theme.bgSurfaceAlt);
  const accentTintHex = hex6(theme.bgAccentTint);
  const borderHairHex = hex6(theme.borderHairline);
  const borderStrongHex = hex6(theme.borderStrong);
  const textPrimaryHex = hex6(theme.textPrimary);
  const textSecondaryHex = hex6(theme.textSecondary);
  const textMutedHex = hex6(theme.textMuted);
  const textOnAccentHex = hex6(theme.textOnAccent);
  const accentPrimaryHex = hex6(theme.accentPrimary);
  const accentSecondaryHex = hex6(theme.accentSecondary);
  const warnHex = hex6(theme.semanticWarn);
  const dangerHex = hex6(theme.semanticDanger);
  const okHex = hex6(theme.semanticOk);

  // Define reusable Slide Masters per theme (Content + Dramatic Hero/Divider)
  const masterName = `LOOMIND_${theme.id.toUpperCase().replace(/-/g, "_")}`;
  const heroMasterName = `${masterName}_HERO`;
  pptx.defineSlideMaster({
    title: masterName,
    background: { color: bgHex },
    objects: [
      {
        rect: {
          x: 0,
          y: 0,
          w: PITCH_STAGE_WIDTH_IN,
          h: 0.045,
          fill: { color: accentPrimaryHex },
        },
      },
      {
        line: {
          x: pxToIn(72),
          y: pxToInY(814),
          w: pxToIn(1456),
          h: 0,
          line: { color: borderHairHex, width: 0.75 },
        },
      },
    ],
  });
  pptx.defineSlideMaster({
    title: heroMasterName,
    background: { color: bgHeroHex },
    objects: [
      {
        rect: {
          x: 0,
          y: 0,
          w: PITCH_STAGE_WIDTH_IN,
          h: 0.06,
          fill: { color: heroAccentHex },
        },
      },
      {
        line: {
          x: pxToIn(72),
          y: pxToInY(814),
          w: pxToIn(1456),
          h: 0,
          line: { color: textMutedOnHeroHex, width: 0.5 },
        },
      },
    ],
  });

  const activeSheet =
    doc.sheets.find((s) => s.id === (opts?.sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  // Layout preserves source order; IDs may repeat, including on hidden slides.
  const visibleSlideLayouts = deckLayout.slides.map((layout, sourceIndex) => {
    const sourceSlide = deliveryDeck.slides[sourceIndex];
    if (!sourceSlide || sourceSlide.slideId !== layout.normalizedSlide.slideId) {
      throw new Error("Pitch layout is missing its source slide");
    }
    return { layout, sourceSlide };
  }).filter(({ layout }) => !layout.normalizedSlide.hidden);
  const totalSlides = visibleSlideLayouts.length;
  const deliveryReport: PptxImageDeliveryReport = {
    totalImages: 0,
    embeddedImageCount: 0,
    proxiedImageCount: 0,
    failedImages: [],
  };

  for (let slideIdx = 0; slideIdx < visibleSlideLayouts.length; slideIdx++) {
    const { layout: slLayout, sourceSlide } = visibleSlideLayouts[slideIdx];
    const s = slLayout.normalizedSlide;
    const typo = slLayout.typography;
    const isHero = s.archetype === "hero-cover";
    const isDivider = s.archetype === "section-divider";
    const isDramatic = isHero || isDivider;
    const slide = pptx.addSlide({ masterName: isDramatic ? heroMasterName : masterName });

    // Also set explicit background color on slide so strict XML parsers see <p:bg>
    slide.background = { color: isDramatic ? bgHeroHex : bgHex };
    const imageAttributionNotes: string[] = [];

    // Subtle right architectural accent shape on Hero / Section Divider slides
    if (isDramatic) {
      slide.addShape(pptx.ShapeType.rect, {
        x: PITCH_STAGE_WIDTH_IN - 2.6,
        y: 0.06,
        w: 2.6,
        h: 7.44,
        fill: { color: heroAccentHex, transparency: 92 },
        line: { color: heroAccentHex, transparency: 85, width: 0.5 },
      });
    }

    // Decorative left accent bar for executive-slate / warm-studio header style on content slides
    if (!isDramatic && theme.headerRuleStyle === "left-bar") {
      slide.addShape(pptx.ShapeType.rect, {
        x: slLayout.headerRect.xIn,
        y: slLayout.headerRect.yIn + 0.04,
        w: 0.06,
        h: Math.max(0.45, slLayout.headerRect.hIn - 0.12),
        fill: { color: accentPrimaryHex },
        line: { color: accentPrimaryHex, width: 0 },
      });
    }

    for (const field of ["eyebrow", "headline", "subheadline"] as const) {
      const slot = slLayout.headerLayout[field];
      if (!slot) continue;
      const color = field === "eyebrow" ? isDramatic ? heroAccentHex : accentPrimaryHex
        : field === "headline" ? isDramatic ? textOnHeroHex : textPrimaryHex
          : isDramatic ? textMutedOnHeroHex : textSecondaryHex;
      slide.addText(slot.lines.join("\n"), {
        x: slot.rect.xIn, y: slot.rect.yIn, w: slot.rect.wIn, h: slot.rect.hIn,
        objectName: denseSlotName(s.slideId, "header", field), fontSize: slot.fontPt, bold: slot.fontWeight >= 600,
        lineSpacing: slot.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
        fontFace: pickFontFace(slot.text, theme, field === "headline", locale), color, valign: "top", margin: 0, wrap: false,
      });
    }
    if (!isDramatic && theme.headerRuleStyle === "hairline-bottom") {
      slide.addShape(pptx.ShapeType.line, {
        x: slLayout.headerRect.xIn,
        y: slLayout.headerRect.yIn + slLayout.headerRect.hIn,
        w: slLayout.headerRect.wIn,
        h: 0,
        line: { color: borderHairHex, width: 0.75 },
      });
    }

    // Render all canonical blocks in exact layout-engine geometry
    for (const layoutInfo of slLayout.blockRects) {
      const blockIndex = layoutInfo.sourceIndex;
      const block = s.blocks[blockIndex];
      if (!block || block.kind !== layoutInfo.kind || block.id !== layoutInfo.blockId) throw new Error("Pitch layout points to a missing source block");
      // Density normalization retains an ordered prefix of the original blocks.
      const sourceBlock = sourceSlide.blocks[blockIndex];
      if (!sourceBlock || sourceBlock.id !== block.id || sourceBlock.kind !== block.kind) {
        throw new Error("Pitch layout is missing its source block");
      }

      await renderBlockToPptx({
        pptx,
        slide,
        doc,
        sheetId: activeSheet.id,
        block,
        sourceBlock,
        notesTruncated: slLayout.notesTruncated,
        layoutInfo,
        slideData: s,
        theme,
        typo,
        locale,
        isZh,
        colors: {
          surfaceHex,
          surfaceAltHex,
          accentTintHex,
          borderHairHex,
          borderStrongHex,
          textPrimaryHex,
          textSecondaryHex,
          textMutedHex,
          textOnAccentHex,
          accentPrimaryHex,
          accentSecondaryHex,
          warnHex,
          dangerHex,
          okHex,
          bgHeroHex,
          textOnHeroHex,
          textMutedOnHeroHex,
          heroAccentHex,
        },
        proxyUrlBuilder: opts?.proxyUrlBuilder,
        deliveryReport,
        imageAttributionNotes,
      });
    }

    const footerCitation = s.footerTakeaway?.sourceRefs[0] ? pitchCitationNumbers(s).get(s.footerTakeaway.sourceRefs[0].topicId) : undefined;
    if (footerCitation && s.footerTakeaway) imageAttributionNotes.push(`[${footerCitation}] ${s.footerTakeaway.text}\n${s.footerTakeaway.sourceRefs.map(ref => `${ref.topicId}${ref.locator ? ` — ${ref.locator}` : ""}`).join("\n")}`);

    // Speaker notes combining hook, talking points, overflowText, transition, caveats/sources, and image attributions
    const pm = getEditorMessages(locale).pitch;
    const baseNotesText = buildSpeakerNotesText(s);
    const verificationNotes = slLayout.grounding.hasWarnings
      ? `${pm.needsVerification}:\n${slLayout.grounding.warnings.map((warning) => `• ${warning.message}`).join("\n")}`
      : undefined;
    const chartDataNotes = getSlideChartData(sourceSlide, locale).map((section, index) =>
      `${pm.chart.data} ${index + 1}\n${section.description}`);
    const snapshotNotes = opts?.sourceSnapshot ? [
      `Loomind snapshot ${opts.sourceSnapshot.fingerprint}\n${opts.sourceSnapshot.generatedAt}`,
      // Use visible ordinal: a hidden cover must not hide the complete evidence.
      slideIdx === 0 ? opts.sourceSnapshot.memo : undefined,
    ].filter(Boolean).join("\n\n") : undefined;
    // Export-only notes retain full originals independently of the authored 2400-char overflow field.
    const sourceCitationNotes = (sourceSlide.sourceCitations ?? []).map((citation) => [
      `${pm.completeOriginalSource} [${citation.id}] ${citation.sourceName}`,
      citation.locator, citation.url, citation.quote,
    ].filter(Boolean).join("\n"));
    const excerptNotice = sourceSlide.blocks.some((block) => block.kind === "quote" && block.isExcerpt)
      ? pm.sourceExcerptNotesHint
      : undefined;
    const fullNotes = [baseNotesText, verificationNotes, ...imageAttributionNotes, ...chartDataNotes, excerptNotice, ...sourceCitationNotes, snapshotNotes].filter(Boolean).join("\n\n");
    if (fullNotes) {
      slide.addNotes(fullNotes);
    }

    // Footer takeaway + slide counter
    const footerText = slLayout.footerTakeaway ?? fitPitchFooterText(activeSheet.title, slLayout);
    slide.addText(footerText.lines.join("\n"), {
      x: footerText.rect.xIn, y: footerText.rect.yIn, w: footerText.rect.wIn, h: footerText.rect.hIn,
      objectName: denseSlotName(s.slideId, "footer", "takeaway"),
      fontSize: footerText.fontPt, lineSpacing: footerText.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
      fontFace: pickFontFace(footerText.text, theme, false, locale),
      color: isDramatic
        ? s.footerTakeaway
          ? textOnHeroHex
          : textMutedOnHeroHex
        : s.footerTakeaway
          ? textSecondaryHex
          : textMutedHex,
      bold: footerText.fontWeight >= 600,
      valign: "top",
      margin: 0,
      wrap: false,
    });
    if (footerCitation && slLayout.footerEvidenceRect) {
      const rect = slLayout.footerEvidenceRect;
      slide.addText(`[${footerCitation}]`, { x: rect.xIn, y: rect.yIn, w: rect.wIn, h: rect.hIn,
        objectName: denseSlotName(s.slideId, "footer", "evidence"), fontSize: 11, fontFace: theme.pptxFontBodyEn,
        lineSpacing: rect.h * 72 / 120, color: isDramatic ? textMutedOnHeroHex : textMutedHex, margin: 0, valign: "top", wrap: false });
    }

    if (slLayout.footerWarningRect) {
      const rect = slLayout.footerWarningRect;
      slide.addText(`!  ${pm.needsVerification}`, {
        x: rect.xIn, y: rect.yIn, w: rect.wIn, h: rect.hIn,
        fontSize: 11, bold: true, fontFace: pickFontFace(pm.needsVerification, theme, false, locale),
        color: "78350F", fill: { color: "FEF3C7" }, line: { color: "D97706", width: 0.75 },
        align: "center", valign: "middle", margin: 0,
      });
    }

    slide.addText(`${String(slideIdx + 1).padStart(2, "0")} / ${String(totalSlides).padStart(2, "0")}`, {
      x: slLayout.footerCounterTextRect.xIn, y: slLayout.footerCounterTextRect.yIn,
      w: slLayout.footerCounterTextRect.wIn, h: slLayout.footerCounterTextRect.hIn,
      objectName: denseSlotName(s.slideId, "footer", "counter"),
      fontSize: typo.captionPt,
      lineSpacing: slLayout.footerCounterTextRect.h * 72 / 120, paraSpaceAfter: 0,
      bold: true,
      align: "right",
      fontFace: theme.pptxFontBodyEn,
      color: isDramatic ? textMutedOnHeroHex : textMutedHex,
      valign: "top",
      // Match the browser's 8px right padding; Office's bold glyph bounds can
      // overhang a right-aligned zero-inset box even when the advance fits.
      margin: [0, 8 * 72 / 120, 0, 0],
      wrap: false,
    });
  }

  opts?.onDeliveryReport?.(deliveryReport);

  if (opts?.outputMode === "uint8array") {
    const out = await pptx.write({ outputType: "uint8array" });
    return out as Uint8Array;
  }

  await pptx.writeFile({ fileName: filename });
}

interface RenderBlockArgs {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pptx: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  slide: any;
  doc: MindmapDocument;
  sheetId: string;
  block: SlideBlock;
  sourceBlock?: SlideBlock;
  notesTruncated: boolean;
  layoutInfo: ComputedBlockRect;
  slideData: PitchSlideV2;
  theme: PresentationThemeSpec;
  typo: {
    headlinePt: number;
    subheadlinePt: number;
    bodyPt: number;
    cardTitlePt: number;
    captionPt: number;
  };
  locale: Locale;
  isZh: boolean;
  colors: {
    surfaceHex: string;
    surfaceAltHex: string;
    accentTintHex: string;
    borderHairHex: string;
    borderStrongHex: string;
    textPrimaryHex: string;
    textSecondaryHex: string;
    textMutedHex: string;
    textOnAccentHex: string;
    accentPrimaryHex: string;
    accentSecondaryHex: string;
    warnHex: string;
    dangerHex: string;
    okHex: string;
    bgHeroHex: string;
    textOnHeroHex: string;
    textMutedOnHeroHex: string;
    heroAccentHex: string;
  };
  proxyUrlBuilder?: (externalUrl: string) => string;
  deliveryReport: PptxImageDeliveryReport;
  imageAttributionNotes: string[];
}

async function renderDenseBlockToPptx(args: RenderBlockArgs): Promise<void> {
  const { pptx, slide, doc, sourceBlock: source, layoutInfo, slideData, theme, locale, colors,
    proxyUrlBuilder, deliveryReport, imageAttributionNotes } = args;
  const content = layoutInfo.contentLayout;
  if (!content || !source) throw new Error("Pitch dense layout is missing its source block");
  const citationNumbers = pitchCitationNumbers(slideData);
  const pm = getEditorMessages(locale).pitch;
  const box = (rect: PitchRect) => ({ x: rect.xIn, y: rect.yIn, w: rect.wIn, h: rect.hIn });
  const text = (slot: ComputedPitchTextBox, sourceId: number | string, field: string, color: string) => {
    slide.addText(slot.lines.join("\n"), {
      ...box(slot.rect), objectName: denseSlotName(layoutInfo.sourceIndex, sourceId, field),
      fontSize: slot.fontPt, bold: slot.fontWeight >= 600, fontFace: pickFontFace(slot.text, theme, false, locale),
      lineSpacing: slot.lineHeightPx * 72 / 120, paraSpaceAfter: 0, color,
      // The shared line plan already reserves this native right edge. Disable
      // Office reflow so an excerpt cannot acquire an ellipsis-only extra line.
      margin: [0, slot.maxLines > 1 ? 2 : 0, 0, 0], valign: "top", breakLine: false, wrap: false,
    });
  };
  const label = (value: string, rect: PitchRect, sourceId: number | string, field: string, color: string, fontPt = 11) => {
    slide.addText(value, { ...box(rect), objectName: denseSlotName(layoutInfo.sourceIndex, sourceId, field),
      fontSize: fontPt, fontFace: pickFontFace(value, theme, false, locale), lineSpacing: rect.h * 72 / 120,
      color, margin: 0, valign: "top", paraSpaceAfter: 0 });
  };
  const evidence = (grounded: GroundedText | undefined, rect: PitchRect | undefined, sourceId: number | string) => {
    if (!rect || !grounded) return;
    const ref = grounded.sourceRefs[0];
    if (ref) {
      // Keep native evidence separate from the fitted claim, just as on the slide stage.
      const marker = `[${citationNumbers.get(ref.topicId)}]`;
      label(marker, rect, sourceId, "evidence", colors.textMutedHex);
      imageAttributionNotes.push(`${marker} ${grounded.text}\n${grounded.sourceRefs.map(item => `${item.topicId}${item.locator ? ` — ${item.locator}` : ""}`).join("\n")}`);
    }
  };
  const surface = (rect: PitchRect, fill: string, border = colors.borderHairHex) => {
    slide.addShape(pptx.ShapeType.roundRect, { ...box(rect), rectRadius: 0.08,
      fill: { color: denseSurfaceHex(theme, fill) }, line: { color: border, width: 0.75 } });
  };

  if (content.kind === "bullets" && source.kind === "bullets") {
    for (const item of content.items) {
      const raw = source.items[item.sourceIndex];
      if (!raw) throw new Error("Pitch bullet layout points to a missing source item");
      const accent = hex6(theme.seriesColors[item.sourceIndex % theme.seriesColors.length]);
      surface(item.rect, theme.bgSurface);
      if (item.markerRect) label(slideData.archetype === "structured-list" || slideData.variant === "numbered-list"
        ? `${item.sourceIndex + 1}.` : "•", item.markerRect, item.sourceIndex, "marker", accent, 16);
      text(item.lead, item.sourceIndex, "lead", colors.textPrimaryHex);
      if (item.badge) text(item.badge, item.sourceIndex, "badge", accent);
      if (item.statusRect && raw.status) label(formatTaskStatusLabel(raw.status, locale), item.statusRect, item.sourceIndex, "status",
        raw.status === "done" ? colors.okHex : raw.status === "blocked" ? colors.dangerHex : raw.status === "in_progress" ? colors.accentPrimaryHex : colors.textMutedHex);
      if (item.detail && raw.detail) text(item.detail, item.sourceIndex, "detail",
        raw.detail.epistemic === "placeholder" ? hex6(denseWarningInk(theme, theme.bgSurface)) : colors.textSecondaryHex);
      evidence(raw.detail, item.evidenceRect, item.sourceIndex);
    }
  } else if (content.kind === "table" && source.kind === "table") {
    const cell = (slot: ComputedPitchTextBox, rect: PitchRect, fill: string, color: string) => ({
      // Native table cells keep PptxGenJS's body properties. Explicit shared
      // paragraphs and their reserved widths must also pass Office line checks.
      text: [{ text: slot.lines.join("\n"), options: { lineSpacing: slot.lineHeightPx * 72 / 120, paraSpaceAfter: 0 } }],
      options: {
        bold: slot.fontWeight >= 600, fontSize: slot.fontPt, fontFace: pickFontFace(slot.text, theme, false, locale),
        color, fill: { color: denseSurfaceHex(theme, fill) }, valign: "top",
        // pptxgenjs 3.x interprets all margins as points when the first is >= 1.
        // Explicit points retain the exact shared text slot, including evidence/control space.
        margin: [(slot.rect.y - rect.y) * 72 / 120, (rect.x + rect.w - slot.rect.x - slot.rect.w) * 72 / 120,
          (rect.y + rect.h - slot.rect.y - slot.rect.h) * 72 / 120, (slot.rect.x - rect.x) * 72 / 120],
      },
    });
    const header = content.columns.map(column => cell(column.header, column.rect, theme.bgSurfaceAlt,
      column.sourceIndex === 0 ? colors.accentPrimaryHex : colors.textSecondaryHex));
    const rows = content.rows.map(row => {
      const raw = source.rows[row.sourceIndex];
      if (!raw) throw new Error("Pitch table layout points to a missing source row");
      const fill = raw.highlight ? theme.bgAccentTint : row.sourceIndex % 2 ? theme.bgSurfaceAlt : theme.bgSurface;
      return row.cells.map(entry => {
        const grounded = raw.cells[entry.sourceColumnIndex];
        return cell(entry.text, entry.cellRect, fill, grounded?.epistemic === "placeholder" ? hex6(denseWarningInk(theme, fill))
          : entry.sourceColumnIndex === 0 ? colors.textPrimaryHex : colors.textSecondaryHex);
      });
    });
    slide.addTable([header, ...rows], {
      ...box(layoutInfo.rect), h: content.headerRect.hIn + content.rows.reduce((sum, row) => sum + row.rect.hIn, 0),
      objectName: denseSlotName(layoutInfo.sourceIndex, "table", "cells"), colW: content.columns.map(column => column.rect.wIn),
      rowH: [content.headerRect.hIn, ...content.rows.map(row => row.rect.hIn)],
      border: { type: "solid", pt: 0.5, color: colors.borderHairHex }, autoPage: false,
    });
    for (const row of content.rows) for (const entry of row.cells) {
      evidence(source.rows[row.sourceIndex].cells[entry.sourceColumnIndex], entry.evidenceRect, `${row.sourceIndex}-${entry.sourceColumnIndex}`);
    }
  } else if (content.kind === "cards" && source.kind === "cards") {
    const cover = slideData.archetype === "hero-cover";
    const kpi = slideData.archetype === "kpi-scorecard";
    for (const item of content.items) {
      const raw = source.items[item.sourceIndex];
      if (!raw) throw new Error("Pitch card layout points to a missing source card");
      const accent = hex6(cover ? theme.heroAccent : theme.seriesColors[item.sourceIndex % theme.seriesColors.length]);
      const featured = !cover && !kpi && item.sourceIndex === 0 && (slideData.variant === "bento-1+2" || slideData.variant === "bento-1+3" || raw.span === 2);
      const fill = featured ? theme.bgAccentTint : theme.bgSurface;
      if (cover) slide.addShape(pptx.ShapeType.roundRect, { ...box(item.rect), rectRadius: 0.08,
        fill: { color: "FFFFFF", transparency: 93.5 }, line: { color: "FFFFFF", transparency: 82, width: 0.75 } });
      else surface(item.rect, fill, featured ? accent : colors.borderHairHex);
      slide.addShape(pptx.ShapeType.rect, { x: item.rect.xIn, y: item.rect.yIn, w: item.rect.wIn, h: 3 / 120,
        fill: { color: accent }, line: { color: accent, width: 0 } });
      if (item.imageRect) {
        const asset = raw.imageResourceId ? doc.assets[raw.imageResourceId] : undefined;
        deliveryReport.totalImages++;
        let resolved = asset ? await resolveAssetToDataUrlDetailed(asset, { proxyUrlBuilder })
          : { dataUrl: null as string | null, viaProxy: false, reason: "missing_asset" };
        if (!resolved.dataUrl && raw.imageUrl) resolved = await resolveAssetToDataUrlDetailed(
          { mimeType: "image/png", dataBase64: "", externalUrl: raw.imageUrl }, { proxyUrlBuilder });
        const externalUrl = asset?.externalUrl ?? raw.imageUrl;
        const sourceUrl = asset?.sourceUrl ?? raw.imageSourceUrl;
        const attribution = [`Image: ${asset?.alt ?? raw.imageAlt ?? raw.title}`,
          sourceUrl ? `Source: ${sourceUrl}` : externalUrl ? `Image URL: ${externalUrl}` : ""].filter(Boolean).join(" — ");
        if (resolved.dataUrl) {
          deliveryReport.embeddedImageCount++;
          if (resolved.viaProxy) deliveryReport.proxiedImageCount++;
          slide.addImage({ data: resolved.dataUrl, ...box(item.imageRect),
            objectName: denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "image"),
            sizing: { type: "cover", w: item.imageRect.wIn, h: item.imageRect.hIn } });
          imageAttributionNotes.push(attribution);
        } else {
          const reason = resolved.reason ?? "unavailable";
          deliveryReport.failedImages.push({ slideId: slideData.slideId, resourceId: raw.imageResourceId ?? raw.id, externalUrl, sourceUrl, reason });
          imageAttributionNotes.push(`${pm.imageUnavailable} (${reason}): ${attribution}`);
          slide.addText(pm.imageUnavailable, { ...box(item.imageRect), objectName: denseSlotName(layoutInfo.sourceIndex, item.sourceIndex, "image-placeholder"),
            fontSize: 11, fontFace: pickFontFace(pm.imageUnavailable, theme, false, locale), color: colors.textMutedHex,
            fill: { color: denseSurfaceHex(theme, theme.bgSurfaceAlt) }, align: "center", valign: "middle", margin: 0 });
        }
      }
      if (item.iconRect && raw.icon) label(raw.icon, item.iconRect, item.sourceIndex, "icon", accent, 18);
      if (item.badge) text(item.badge, item.sourceIndex, "badge", accent);
      text(item.title, item.sourceIndex, "title", cover ? colors.textOnHeroHex : colors.textPrimaryHex);
      if (item.body) text(item.body, item.sourceIndex, "body", raw.body.epistemic === "placeholder" ? hex6(denseWarningInk(theme, fill)) : colors.textSecondaryHex);
      if (item.metric) {
        text(item.metric.value, item.sourceIndex, "metric-value", accent);
        if (item.metric.unit) text(item.metric.unit, item.sourceIndex, "metric-unit", colors.textSecondaryHex);
        if (item.metric.delta) text(item.metric.delta, item.sourceIndex, "metric-delta", raw.metric?.delta?.trim().startsWith("-") ? colors.dangerHex : colors.okHex);
        if (item.metric.sample) text(item.metric.sample, item.sourceIndex, "metric-sample", colors.textMutedHex);
      }
      evidence(raw.body, item.evidenceRect, item.sourceIndex);
    }
  } else throw new Error("Pitch dense layout does not match its source block kind");
  if (layoutInfo.excerptCueRect) label(args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue,
    layoutInfo.excerptCueRect, "block", "excerpt", colors.textMutedHex);
}

async function renderBlockToPptx(args: RenderBlockArgs): Promise<void> {
  if (args.layoutInfo.contentLayout) return renderDenseBlockToPptx(args);
  const {
    pptx,
    slide,
    doc,
    sheetId,
    block,
    layoutInfo,
    slideData,
    theme,
    typo,
    locale,
    isZh,
    colors,
    proxyUrlBuilder,
    deliveryReport,
    imageAttributionNotes,
  } = args;
  const { rect, itemRects } = layoutInfo;

  switch (block.kind) {
    case "cards":
    case "bullets":
    case "table":
      throw new Error("Pitch dense block has no computed content layout");

    case "callout": {
      const toneHex =
        block.tone === "warning"
          ? colors.dangerHex
          : block.tone === "gap"
            ? colors.warnHex
            : block.tone === "decision"
              ? colors.accentSecondaryHex
              : colors.accentPrimaryHex;

      slide.addShape(pptx.ShapeType.roundRect, {
        x: rect.xIn,
        y: rect.yIn,
        w: rect.wIn,
        h: rect.hIn,
        rectRadius: 0.08,
        fill: { color: colors.accentTintHex },
        line: { color: toneHex, width: 1.2 },
      });

      slide.addShape(pptx.ShapeType.rect, {
        x: rect.xIn,
        y: rect.yIn + 0.04,
        w: 0.08,
        h: Math.max(0.2, rect.hIn - 0.08),
        fill: { color: toneHex },
        line: { color: toneHex, width: 0 },
      });

      const cl = layoutInfo.calloutLayout;
      if (cl) {
        slide.addText(cl.label.lines.join("\n"), {
          x: cl.label.rect.xIn,
          y: cl.label.rect.yIn,
          w: cl.label.rect.wIn,
          h: cl.label.rect.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "callout", "label"),
          fontSize: cl.label.fontPt,
          bold: true,
          lineSpacing: cl.label.lineHeightPx * 72 / 120,
          paraSpaceAfter: 0,
          fontFace: pickFontFace(cl.label.text, theme, false, locale),
          color: toneHex,
          valign: "top",
          margin: 0,
          wrap: false,
        });
        slide.addText(cl.content.lines.join("\n"), {
          x: cl.content.rect.xIn,
          y: cl.content.rect.yIn,
          w: cl.content.rect.wIn,
          h: cl.content.rect.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "callout", "content"),
          fontSize: cl.content.fontPt,
          bold: true,
          lineSpacing: cl.content.lineHeightPx * 72 / 120,
          paraSpaceAfter: 0,
          fontFace: pickFontFace(cl.content.text, theme, false, locale),
          color: colors.textPrimaryHex,
          valign: "top",
          margin: [0, cl.content.maxLines > 1 ? 2 : 0, 0, 0],
          wrap: false,
        });
        if (layoutInfo.excerptCueRect) {
          const cue = layoutInfo.excerptCueRect;
          const pm = getEditorMessages(locale).pitch;
          const cueText = args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue;
          slide.addText(cueText, {
            x: cue.xIn, y: cue.yIn, w: cue.wIn, h: cue.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, "block", "excerpt"),
            fontSize: 11, fontFace: pickFontFace(cueText, theme, false, locale),
            color: colors.textMutedHex, lineSpacing: cue.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false,
          });
        }
        return;
      }

      slide.addText(block.label.toUpperCase(), {
        x: rect.xIn + 0.24,
        y: rect.yIn + 0.14,
        w: rect.wIn - 0.4,
        h: safeTextHeight(0.25, block.label, locale),
        fontSize: typo.captionPt,
        bold: true,
        fontFace: pickFontFace(block.label, theme, false, locale),
        color: toneHex,
        valign: "top",
        margin: 0,
      });

      slide.addText(block.content.text, {
        x: rect.xIn + 0.24,
        y: rect.yIn + 0.42,
        w: rect.wIn - 0.4,
        h: Math.max(0.4, rect.hIn - 0.52),
        fontSize: Math.max(16, typo.bodyPt + 1),
        bold: true,
        fontFace: pickFontFace(block.content.text, theme, false, locale),
        color: colors.textPrimaryHex,
        valign: "top",
        fit: "shrink",
        margin: 0,
      });
      return;
    }

    case "timeline": {
      const tlItems = layoutInfo.timelineLayout;
      const rects = tlItems ? tlItems.map((it) => it.rect) : (itemRects ?? []);
      const trackY = rect.yIn + 0.22;

      if (rects.length > 1) {
        const startX = rects[0].xIn + rects[0].wIn / 2;
        const endX = rects[rects.length - 1].xIn + rects[rects.length - 1].wIn / 2;
        slide.addShape(pptx.ShapeType.line, {
          x: startX,
          y: trackY,
          w: Math.max(0.1, endX - startX),
          h: 0,
          line: { color: colors.borderStrongHex, width: 2 },
        });
      }

      block.items.forEach((item, idx) => {
        const tl = tlItems?.[idx];
        const r = tl?.rect ?? rects[idx] ?? rect;
        const nodeHex = hex6(theme.seriesColors[idx % theme.seriesColors.length]);

        // Numbered milestone circle
        slide.addShape(pptx.ShapeType.ellipse, {
          x: r.xIn + r.wIn / 2 - 0.18,
          y: trackY - 0.18,
          w: 0.36,
          h: 0.36,
          fill: { color: nodeHex },
          line: { color: nodeHex, width: 0 },
        });
        slide.addText(item.step, {
          x: r.xIn + r.wIn / 2 - 0.18,
          y: trackY - 0.17,
          w: 0.36,
          h: 0.34,
          fontSize: 11,
          bold: true,
          align: "center",
          valign: "middle",
          fontFace: theme.pptxFontBodyEn,
          color: colors.textOnAccentHex,
          margin: 0,
        });

        // Editable milestone card
        slide.addShape(pptx.ShapeType.roundRect, {
          x: r.xIn,
          y: r.yIn,
          w: r.wIn,
          h: r.hIn,
          rectRadius: 0.08,
          fill: { color: colors.surfaceHex },
          line: { color: colors.borderHairHex, width: 1 },
        });
        slide.addShape(pptx.ShapeType.rect, {
          x: r.xIn + 0.04,
          y: r.yIn,
          w: Math.max(0.2, r.wIn - 0.08),
          h: 0.045,
          fill: { color: nodeHex },
          line: { color: nodeHex, width: 0 },
        });

        if (tl) {
          if (tl.meta) {
            const localizedMeta = [item.timeframe, item.status ? formatTaskStatusLabel(item.status, locale) : undefined].filter(Boolean).join(" ");
            slide.addText(localizedMeta || tl.meta.lines.join("\n"), {
              x: tl.meta.rect.xIn, y: tl.meta.rect.yIn, w: tl.meta.rect.wIn, h: tl.meta.rect.hIn,
              objectName: denseSlotName(layoutInfo.sourceIndex, idx, "meta"),
              fontSize: tl.meta.fontPt, bold: true,
              lineSpacing: tl.meta.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
              fontFace: pickFontFace(localizedMeta || tl.meta.text, theme, false, locale),
              color: nodeHex, valign: "top", margin: 0, wrap: false,
            });
          }
          slide.addText(tl.title.lines.join("\n"), {
            x: tl.title.rect.xIn, y: tl.title.rect.yIn, w: tl.title.rect.wIn, h: tl.title.rect.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, idx, "title"),
            fontSize: tl.title.fontPt, bold: true,
            lineSpacing: tl.title.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
            fontFace: pickFontFace(tl.title.text, theme, false, locale),
            color: colors.textPrimaryHex, valign: "top", margin: [0, tl.title.maxLines > 1 ? 2 : 0, 0, 0], wrap: false,
          });
          slide.addText(tl.detail.lines.join("\n"), {
            x: tl.detail.rect.xIn, y: tl.detail.rect.yIn, w: tl.detail.rect.wIn, h: tl.detail.rect.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, idx, "detail"),
            fontSize: tl.detail.fontPt,
            lineSpacing: tl.detail.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
            fontFace: pickFontFace(tl.detail.text, theme, false, locale),
            color: colors.textSecondaryHex, valign: "top", margin: [0, tl.detail.maxLines > 1 ? 2 : 0, 0, 0], wrap: false,
          });
          if (tl.owner) {
            slide.addText(tl.owner.lines.join("\n"), {
              x: tl.owner.rect.xIn, y: tl.owner.rect.yIn, w: tl.owner.rect.wIn, h: tl.owner.rect.hIn,
              objectName: denseSlotName(layoutInfo.sourceIndex, idx, "owner"),
              fontSize: tl.owner.fontPt, bold: true,
              lineSpacing: tl.owner.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
              fontFace: pickFontFace(tl.owner.text, theme, false, locale),
              color: colors.textMutedHex, valign: "top", margin: 0, wrap: false,
            });
          }
          return;
        }

        const padX = 0.14;
        const innerW = Math.max(0.4, r.wIn - padX * 2);
        let curY = r.yIn + 0.14;

        const metaLine = [
          item.timeframe,
          item.status ? formatTaskStatusLabel(item.status, locale) : undefined,
        ]
          .filter(Boolean)
          .join(" ");
        if (metaLine) {
          slide.addText(metaLine, {
            x: r.xIn + padX,
            y: curY,
            w: innerW,
            h: safeTextHeight(0.24, metaLine, locale),
            fontSize: 11,
            bold: true,
            fontFace: pickFontFace(metaLine, theme, false, locale),
            color: nodeHex,
            valign: "top",
            margin: 0,
          });
          curY += 0.28;
        }

        slide.addText(item.title, {
          x: r.xIn + padX,
          y: curY,
          w: innerW,
          h: safeTextHeight(0.55, item.title, locale),
          fontSize: Math.max(14, typo.cardTitlePt - 1),
          bold: true,
          fontFace: pickFontFace(item.title, theme, false, locale),
          color: colors.textPrimaryHex,
          valign: "top",
          fit: "shrink",
          margin: 0,
        });
        curY += 0.56;

        const detailH = Math.max(0.4, r.yIn + r.hIn - curY - (item.owner ? 0.34 : 0.12));
        slide.addText(item.detail.text, {
          x: r.xIn + padX,
          y: curY,
          w: innerW,
          h: detailH,
          fontSize: Math.max(13, typo.bodyPt - 2),
          fontFace: pickFontFace(item.detail.text, theme, false, locale),
          color: colors.textSecondaryHex,
          valign: "top",
          fit: "shrink",
          margin: 0,
        });

        if (item.owner) {
          slide.addText(`@${item.owner}`, {
            x: r.xIn + padX,
            y: r.yIn + r.hIn - 0.3,
            w: innerW,
            h: 0.24,
            fontSize: 11,
            bold: true,
            fontFace: pickFontFace(item.owner, theme, false, locale),
            color: colors.textMutedHex,
            valign: "top",
            margin: 0,
          });
        }
      });
      if (layoutInfo.excerptCueRect) {
        const cue = layoutInfo.excerptCueRect;
        const pm = getEditorMessages(locale).pitch;
        const cueText = args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue;
        slide.addText(cueText, {
          x: cue.xIn, y: cue.yIn, w: cue.wIn, h: cue.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "block", "excerpt"),
          fontSize: 11, fontFace: pickFontFace(cueText, theme, false, locale),
          color: colors.textMutedHex, lineSpacing: cue.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false,
        });
      }
      return;
    }

    case "subtree-diagram": {
      slide.addShape(pptx.ShapeType.roundRect, {
        x: rect.xIn,
        y: rect.yIn,
        w: rect.wIn,
        h: rect.hIn,
        rectRadius: 0.08,
        fill: { color: colors.surfaceHex },
        line: { color: colors.borderHairHex, width: 1 },
      });

      const subLayout = layoutInfo.subtreeLayout;
      const innerX = subLayout ? subLayout.diagramRect.xIn : rect.xIn + 0.14;
      const innerY = subLayout ? subLayout.diagramRect.yIn : rect.yIn + 0.14;
      const innerW = subLayout ? subLayout.diagramRect.wIn : Math.max(0.5, rect.wIn - 0.28);
      const captionH = block.caption ? 0.34 : 0;
      const innerH = subLayout ? subLayout.diagramRect.hIn : Math.max(0.5, rect.hIn - 0.28 - captionH);

      let svgStr = "";
      try {
        svgStr = renderSubtreeToSvg(doc, block.rootTopicId, {
          sheetId,
          theme,
          maxDepth: block.maxDepth,
          structureOverride: block.structureOverride,
          highlightTopicIds: block.highlightTopicIds,
          transparentBg: true,
          padding: 18,
          externalImages: "omit",
        });
      } catch {
        // Fallback text rendered below when subtree SVG generation fails
      }

      const raster = svgStr ? await rasterizeSvgToPngDataUrl(svgStr, 3) : null;
      if (raster) {
        const fitted = fitContainedBox(innerX, innerY, innerW, innerH, raster.aspect);
        slide.addImage({
          data: raster.dataUrl,
          x: fitted.x,
          y: fitted.y,
          w: fitted.w,
          h: fitted.h,
        });
      } else {
        // Safe non-canvas / headless fallback text box
        const fallbackLabel = block.caption?.text ?? (isZh ? "聚焦导图结构视图" : "Focused Mindmap Subtree");
        slide.addText(fallbackLabel, {
          x: innerX,
          y: innerY,
          w: innerW,
          h: innerH,
          fontSize: 15,
          align: "center",
          valign: "middle",
          fontFace: pickFontFace(fallbackLabel, theme, false, locale),
          color: colors.textMutedHex,
        });
      }

      if (subLayout?.caption) {
        const cap = subLayout.caption;
        slide.addText(cap.lines.join("\n"), {
          x: cap.rect.xIn,
          y: cap.rect.yIn,
          w: cap.rect.wIn,
          h: cap.rect.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "subtree", "caption"),
          fontSize: cap.fontPt,
          lineSpacing: cap.lineHeightPx * 72 / 120,
          paraSpaceAfter: 0,
          fontFace: pickFontFace(cap.text, theme, false, locale),
          color: colors.textMutedHex,
          valign: "top",
          margin: [0, cap.maxLines > 1 ? 2 : 0, 0, 0],
          wrap: false,
        });
      } else if (block.caption) {
        slide.addText(block.caption.text, {
          x: innerX,
          y: rect.yIn + rect.hIn - 0.32,
          w: innerW,
          h: safeTextHeight(0.26, block.caption.text, locale),
          fontSize: typo.captionPt,
          fontFace: pickFontFace(block.caption.text, theme, false, locale),
          color: colors.textMutedHex,
          valign: "top",
          margin: 0,
        });
      }
      if (layoutInfo.excerptCueRect) {
        const cue = layoutInfo.excerptCueRect;
        const pm = getEditorMessages(locale).pitch;
        const cueText = args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue;
        slide.addText(cueText, {
          x: cue.xIn, y: cue.yIn, w: cue.wIn, h: cue.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "block", "excerpt"),
          fontSize: 11, fontFace: pickFontFace(cueText, theme, false, locale),
          color: colors.textMutedHex, lineSpacing: cue.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false,
        });
      }
      return;
    }

    case "quote": {
      const pm = getEditorMessages(locale).pitch;
      slide.addShape(pptx.ShapeType.roundRect, {
        x: rect.xIn,
        y: rect.yIn,
        w: rect.wIn,
        h: rect.hIn,
        rectRadius: 0.08,
        fill: { color: colors.surfaceHex },
        line: { color: colors.borderHairHex, width: 1 },
      });
      slide.addShape(pptx.ShapeType.rect, {
        x: rect.xIn,
        y: rect.yIn + 0.06,
        w: 0.09,
        h: Math.max(0.2, rect.hIn - 0.12),
        fill: { color: colors.accentPrimaryHex },
        line: { color: colors.accentPrimaryHex, width: 0 },
      });

      const ql = layoutInfo.quoteLayout;
      if (ql) {
        slide.addText("“", {
          x: ql.markRect.xIn,
          y: ql.markRect.yIn,
          w: ql.markRect.wIn,
          h: ql.markRect.hIn,
          fontSize: 32,
          bold: true,
          fontFace: theme.pptxFontDisplayEn,
          color: colors.accentPrimaryHex,
          valign: "top",
          margin: 0,
        });
        slide.addText(ql.verbatim.text, {
          x: ql.verbatim.rect.xIn,
          y: ql.verbatim.rect.yIn,
          w: ql.verbatim.rect.wIn,
          h: ql.verbatim.rect.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "quote", "verbatim"),
          fontSize: ql.verbatim.fontPt,
          italic: true,
          lineSpacing: ql.verbatim.lineHeightPx * 72 / 120,
          paraSpaceAfter: 0,
          fontFace: pickFontFace(ql.verbatim.text, theme, true, locale),
          color: colors.textPrimaryHex,
          valign: "top",
          margin: [0, ql.verbatim.maxLines > 1 ? 2 : 0, 0, 0],
        });
        const attrLines = block.isExcerpt
          ? ql.attribution.lines.map((line, i, arr) => i === arr.length - 1 ? `${line} · ${pm.sourceExcerpt}` : line)
          : ql.attribution.lines;
        slide.addText(attrLines.join("\n"), {
          x: ql.attribution.rect.xIn,
          y: ql.attribution.rect.yIn,
          w: ql.attribution.rect.wIn,
          h: ql.attribution.rect.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "quote", "attribution"),
          fontSize: ql.attribution.fontPt,
          bold: true,
          lineSpacing: ql.attribution.lineHeightPx * 72 / 120,
          paraSpaceAfter: 0,
          fontFace: pickFontFace(attrLines.join(" "), theme, false, locale),
          color: colors.accentPrimaryHex,
          valign: "top",
          margin: 0,
          wrap: false,
        });
        if (ql.implication) {
          slide.addText(ql.implication.lines.join("\n"), {
            x: ql.implication.rect.xIn,
            y: ql.implication.rect.yIn,
            w: ql.implication.rect.wIn,
            h: ql.implication.rect.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, "quote", "implication"),
            fontSize: ql.implication.fontPt,
            lineSpacing: ql.implication.lineHeightPx * 72 / 120,
            paraSpaceAfter: 0,
            fontFace: pickFontFace(ql.implication.text, theme, false, locale),
            color: colors.textSecondaryHex,
            valign: "top",
            margin: [0, ql.implication.maxLines > 1 ? 2 : 0, 0, 0],
            wrap: false,
          });
        }
        if (layoutInfo.excerptCueRect) {
          const cue = layoutInfo.excerptCueRect;
          const cueText = args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue;
          slide.addText(cueText, {
            x: cue.xIn, y: cue.yIn, w: cue.wIn, h: cue.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, "block", "excerpt"),
            fontSize: 11, fontFace: pickFontFace(cueText, theme, false, locale),
            color: colors.textMutedHex, lineSpacing: cue.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false,
          });
        }
        return;
      }

      // Fallback when quoteLayout is absent
      slide.addText("“", {
        x: rect.xIn + 0.28,
        y: rect.yIn + 0.1,
        w: 0.65,
        h: 0.6,
        fontSize: 48,
        bold: true,
        fontFace: theme.pptxFontDisplayEn,
        color: colors.accentPrimaryHex,
        margin: 0,
      });

      const quoteText = `“${block.verbatim}”`;
      slide.addText(quoteText, {
        x: rect.xIn + 0.35,
        y: rect.yIn + 0.62,
        w: rect.wIn - 0.65,
        h: safeTextHeight(Math.max(0.8, rect.hIn * 0.48), quoteText, locale),
        fontSize: 21,
        italic: true,
        fontFace: pickFontFace(quoteText, theme, true, locale),
        color: colors.textPrimaryHex,
        valign: "top",
        fit: "shrink",
      });

      const attr = `— ${block.attribution}${block.locator ? ` (${block.locator})` : ""}${block.isExcerpt ? ` · ${pm.sourceExcerpt}` : ""}`;
      slide.addText(attr, {
        x: rect.xIn + 0.35,
        y: rect.yIn + rect.hIn * 0.66,
        w: rect.wIn - 0.65,
        h: safeTextHeight(0.32, attr, locale),
        fontSize: 15,
        bold: true,
        fontFace: pickFontFace(attr, theme, false, locale),
        color: colors.accentPrimaryHex,
        valign: "top",
      });

      if (block.implication && slideData.archetype !== "evidence-quote") {
        slide.addText(block.implication.text, {
          x: rect.xIn + 0.35,
          y: rect.yIn + rect.hIn * 0.77,
          w: rect.wIn - 0.65,
          h: safeTextHeight(0.45, block.implication.text, locale),
          fontSize: typo.bodyPt,
          fontFace: pickFontFace(block.implication.text, theme, false, locale),
          color: colors.textSecondaryHex,
          valign: "top",
          fit: "shrink",
        });
      }
      return;
    }

    case "visual-media": {
      const isHeroMedia = slideData.archetype === "hero-cover";
      const mediaLayout = layoutInfo.mediaLayout;
      if (block.mediaKind !== "image" && !mediaLayout) throw new Error("Pitch media layout is missing its shared geometry");
      slide.addShape(pptx.ShapeType.roundRect, {
        objectName: denseSlotName(layoutInfo.sourceIndex, "media", "card"),
        x: rect.xIn,
        y: rect.yIn,
        w: rect.wIn,
        h: rect.hIn,
        rectRadius: 0.08,
        fill: isHeroMedia ? { color: "FFFFFF", transparency: 92 } : { color: colors.surfaceHex },
        line: isHeroMedia
          ? { color: "FFFFFF", transparency: 78, width: 1 }
          : { color: colors.borderHairHex, width: 1 },
      });

      const innerX = mediaLayout?.mediaRect.xIn ?? rect.xIn + (isHeroMedia ? 0.1 : 0.18);
      const innerY = mediaLayout?.mediaRect.yIn ?? rect.yIn + (isHeroMedia ? 0.1 : 0.18);
      const innerW = mediaLayout?.mediaRect.wIn ?? Math.max(0.5, rect.wIn - (isHeroMedia ? 0.2 : 0.36));
      const innerH = mediaLayout?.mediaRect.hIn ?? Math.max(0.5, rect.hIn - (block.caption ? (isHeroMedia ? 0.44 : 0.64) : isHeroMedia ? 0.2 : 0.36));

      if (block.mediaKind === "image" && (block.resourceId || block.imageUrl)) {
        const asset = block.resourceId ? doc.assets[block.resourceId] : undefined;
        deliveryReport.totalImages += 1;
        let resolved = asset
          ? await resolveAssetToDataUrlDetailed(asset, { proxyUrlBuilder })
          : { dataUrl: null as string | null, viaProxy: false, reason: "missing_asset" };
        if (!resolved.dataUrl && block.imageUrl) {
          resolved = await resolveAssetToDataUrlDetailed(
            { mimeType: "image/png", dataBase64: "", externalUrl: block.imageUrl },
            { proxyUrlBuilder },
          );
        }
        const effectiveAlt = asset?.alt ?? block.caption?.text;
        const effectiveSourceUrl = asset?.sourceUrl ?? block.imageSourceUrl;
        const effectiveExternalUrl = asset?.externalUrl ?? block.imageUrl;
        const attributionParts = [
          effectiveAlt ? `Image: ${effectiveAlt}` : "",
          effectiveSourceUrl ? `Source: ${effectiveSourceUrl}` : effectiveExternalUrl ? `Image URL: ${effectiveExternalUrl}` : "",
        ].filter(Boolean);
        if (resolved.dataUrl) {
          deliveryReport.embeddedImageCount += 1;
          if (resolved.viaProxy) deliveryReport.proxiedImageCount += 1;
          if (attributionParts.length > 0) {
            imageAttributionNotes.push(attributionParts.join(" — "));
          }
          if (block.imageFit === "cover" || isHeroMedia) {
            slide.addImage({
              data: resolved.dataUrl,
              x: innerX,
              y: innerY,
              w: innerW,
              h: innerH,
              sizing: { type: "cover", w: innerW, h: innerH },
            });
          } else {
            const aspect = asset && asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 4 / 3;
            const fitted = fitContainedBox(innerX, innerY, innerW, innerH, aspect);
            slide.addImage({
              data: resolved.dataUrl,
              x: fitted.x,
              y: fitted.y,
              w: fitted.w,
              h: fitted.h,
            });
          }
        } else {
          const reason = resolved.reason ?? "unavailable";
          deliveryReport.failedImages.push({
            slideId: slideData.slideId,
            resourceId: block.resourceId ?? block.id,
            externalUrl: effectiveExternalUrl,
            sourceUrl: effectiveSourceUrl,
            reason,
          });
          if (attributionParts.length > 0) {
            imageAttributionNotes.push(
              `${isZh ? "外链图片导出失败" : "External image could not be embedded"} (${reason}): ${attributionParts.join(" — ")}`,
            );
          }
          const baseFallback =
            block.caption?.text ??
            effectiveAlt ??
            (isZh ? "外链图片无法内联（已记录图源链接至演讲备注）" : "External image unavailable (source URL saved in speaker notes)");
          const fallback = effectiveSourceUrl ? `${baseFallback}\n${effectiveSourceUrl}` : baseFallback;
          slide.addText(fallback, {
            x: innerX,
            y: innerY,
            w: innerW,
            h: innerH,
            fontSize: 13,
            align: "center",
            valign: "middle",
            fontFace: pickFontFace(fallback, theme, false, locale),
            color: isHeroMedia ? colors.textMutedOnHeroHex : colors.textMutedHex,
            fit: "shrink",
          });
        }
      } else if (block.mediaKind === "chart") {
        const chartInput = args.sourceBlock?.kind === "visual-media" ? args.sourceBlock : block;
        const projection = projectPitchChart(chartInput);
        const messages = getEditorMessages(locale).pitch.chart;
        const status = chartStatusText(projection, locale);
        const addLabel = (text: string, field: string, x: number, y: number, w: number, fontSize = 10,
          align: "left" | "right" | "center" = "left", color = colors.textSecondaryHex) => {
          slide.addText(text, { x, y, w, h: Math.max(0.2, fontSize * 1.5 / 72), objectName: denseSlotName(layoutInfo.sourceIndex, "chart", field),
            fontSize, fontFace: pickFontFace(text, theme, false, locale), color, align, valign: "top",
            margin: [0, 2, 0, 0], lineSpacing: fontSize * 1.5, paraSpaceAfter: 0, wrap: false });
        };
        if (projection.status !== "ready") {
          wrapChartText(status!, innerW * 72 - 12, 14, 3).forEach((line, index) =>
            addLabel(line, `status-${index}`, innerX, innerY + innerH * 0.32 + index * 0.3, innerW, 14, "center", colors.textPrimaryHex));
          addLabel(fitChartLabel(messages.detailsCue, innerW * 72 - 8, 10), "details", innerX, innerY + innerH - 0.22, innerW);
        } else {
          const isDoughnut = projection.renderType === "doughnut";
          const format = getPitchChartNumberFormat([
            ...projection.series.flatMap(item => item.values), ...(projection.doughnut ? [projection.doughnut.total] : []),
          ], projection.domain?.ticks ?? [], projection.unit);
          const meta = [
            ...(status ? wrapChartText(status, innerW * 72 - 8, 10, 2) : []),
            ...(format.unitMode === "once" && chartInput.unit ? wrapChartText(`${messages.unit}: ${chartInput.unit}`, innerW * 72 - 8, 10, 1) : []),
            ...(projection.doughnut ? [`${messages.total}: ${formatPitchChartValue(projection.doughnut.total, format)}`] : []),
          ];
          meta.forEach((text, index) => addLabel(text, `meta-${index}`, innerX, innerY + index * 0.22, innerW));
          const samples = chartInput.sampleNote ? wrapChartText(chartInput.sampleNote, innerW * 72 - 8, 10, 2) : [];
          samples.forEach((text, index) => addLabel(text, `sample-${index}`, innerX,
            innerY + innerH - 0.22 * (samples.length + 1 - index), innerW));
          addLabel(fitChartLabel(messages.detailsCue, innerW * 72 - 8, 10), "details", innerX, innerY + innerH - 0.22, innerW);
          const legendRows = !isDoughnut && projection.series.length > 1 ? Math.ceil(projection.series.length / 3) : 0;
          if (legendRows) projection.series.forEach((item, index) => {
            const x = innerX + (index % 3) * innerW / 3, y = innerY + meta.length * 0.22 + Math.floor(index / 3) * 0.24;
            slide.addShape(pptx.ShapeType.rect, { x, y: y + 0.025, w: 0.1, h: 0.1,
              fill: { color: hex6(theme.seriesColors[item.sourceIndex % theme.seriesColors.length]) }, line: { transparency: 100 } });
            addLabel(fitChartName(item.name, (innerW / 3 - 0.17) * 72 - 4, 10, item.sourceIndex), `legend-${index}`, x + 0.15, y, innerW / 3 - 0.17);
          });
          const chartY = innerY + meta.length * 0.22 + legendRows * 0.24;
          const chartH = Math.max(0.5, innerY + innerH - (samples.length + 1) * 0.22 - chartY);
          const chartW = isDoughnut ? innerW * 0.49 : innerW;
          const horizontal = projection.renderType === "bar";
          const plot = { x: horizontal ? 0.24 : 0.18, y: 0.07, w: horizontal ? 0.7 : 0.76, h: 0.78 };
          const categoryGutter = 0.3;
          const nativeLabels = nativeChartLabelLayout(projection, format, chartW, chartH, plot, categoryGutter);
          const chartMap = { bar: pptx.ChartType.bar, col: pptx.ChartType.bar, line: pptx.ChartType.line, doughnut: pptx.ChartType.doughnut };
          const chartData = projection.series.map(item => ({ name: item.name,
            labels: projection.categories.map(category => category.label), values: [...item.values] }));
          slide.addChart(chartMap[projection.renderType], chartData, {
            x: innerX, y: chartY, w: chartW, h: chartH, objectName: denseSlotName(layoutInfo.sourceIndex, "chart", "data"),
            altText: describeChartForDelivery(chartInput, projection, locale),
            barDir: projection.renderType === "bar" ? "bar" : "col", barGrouping: "clustered", barGapWidthPct: 150,
            chartColors: (isDoughnut ? projection.categories : projection.series).map(item => hex6(theme.seriesColors[item.sourceIndex % theme.seriesColors.length])),
            showLegend: false, showTitle: false, showPercent: false, showValue: nativeLabels.showValue,
            dataLabelFormatCode: format.nativeValueFormatCode, valAxisLabelFormatCode: format.nativeTickFormatCode,
            dataLabelColor: colors.textPrimaryHex, dataLabelFontSize: 10,
            dataLabelFontFace: pickFontFace(projection.unit ?? "", theme, false, locale),
            chartArea: { fill: { color: colors.surfaceHex }, border: { color: colors.surfaceHex, pt: 0 } },
            plotArea: { fill: { color: colors.surfaceHex }, border: { color: colors.surfaceHex, pt: 0 } },
            ...(!isDoughnut ? {
              // Keep original category strings in the editable chart data. The
              // bounded labels below use its explicit native plot geometry.
              layout: plot, catAxisLabelPos: "none", catAxisOrientation: horizontal ? "maxMin" : "minMax",
              valAxisMinVal: projection.domain!.min, valAxisMaxVal: projection.domain!.max, valAxisMajorUnit: nativeLabels.majorUnit,
              dataLabelPosition: projection.renderType === "line" ? "r" : "outEnd",
              catAxisLabelColor: colors.textSecondaryHex, catAxisLabelFontSize: 10,
              catAxisLabelFontFace: pickFontFace(projection.categories.map(item => item.label).join(""), theme, false, locale),
              catAxisLineColor: colors.borderStrongHex, catAxisLabelRotate: 0,
              valAxisLabelColor: colors.textSecondaryHex, valAxisLabelFontSize: 10,
              valAxisLabelFontFace: theme.pptxFontBodyEn, valAxisLineColor: colors.borderHairHex,
              valGridLine: { color: colors.borderHairHex, style: "dash", size: 0.75 }, catGridLine: { style: "none" },
            } : {}),
          });
          if (!isDoughnut) {
            const categoryBand = (horizontal ? chartH * plot.h : chartW * plot.w) / projection.categories.length;
            const stride = Math.max(1, Math.ceil((horizontal ? 16 : 48) / (categoryBand * 72)));
            projection.categories.forEach((category, index) => {
              if (index % stride) return;
              if (horizontal) {
                const width = chartW * plot.x - categoryGutter;
                const y = chartY + chartH * plot.y + (index + 0.5) * categoryBand - 0.1;
                addLabel(fitChartName(category.label, width * 72 - 4, 10, category.sourceIndex), `category-label-${index}`, innerX, y, width, 10, "right");
              } else {
                const width = Math.min(categoryBand * stride - 0.04, chartW * 0.3);
                const center = innerX + chartW * plot.x + (index + 0.5) * categoryBand;
                const x = Math.min(innerX + chartW - width, Math.max(innerX, center - width / 2));
                addLabel(fitChartName(category.label, width * 72 - 4, 10, category.sourceIndex), `category-label-${index}`, x,
                  chartY + chartH * (plot.y + plot.h) + 0.02, width, 10, "center");
              }
            });
          }
          if (projection.doughnut) {
            const listX = innerX + innerW * 0.53, listW = innerW * 0.47;
            projection.categories.forEach((category, index) => {
              const y = chartY + chartH * (index + 0.5) / projection.categories.length - 0.08;
              slide.addShape(pptx.ShapeType.rect, { x: listX, y: y + 0.025, w: 0.1, h: 0.1,
                fill: { color: hex6(theme.seriesColors[category.sourceIndex % theme.seriesColors.length]) }, line: { transparency: 100 } });
              addLabel(fitChartName(category.label, (listW * 0.57 - 0.16) * 72 - 4, 10, category.sourceIndex), `category-${index}`, listX + 0.15, y, listW * 0.57 - 0.15);
              addLabel(formatPitchChartValue(projection.series[0].values[index], format), `value-${index}`,
                listX + listW * 0.57, y, listW * 0.43, 10, "right", colors.textPrimaryHex);
            });
            if (projection.doughnut.allZero) {
              const diameter = Math.min(chartW * 0.75, chartH * 0.65), x = innerX + (chartW - diameter) / 2, y = chartY + (chartH - diameter) / 2 - 0.12;
              slide.addShape(pptx.ShapeType.ellipse, { x, y, w: diameter, h: diameter, fill: { color: colors.borderHairHex }, line: { transparency: 100 } });
              slide.addShape(pptx.ShapeType.ellipse, { x: x + diameter * 0.2, y: y + diameter * 0.2, w: diameter * 0.6, h: diameter * 0.6,
                fill: { color: colors.surfaceHex }, line: { transparency: 100 } });
              addLabel(formatPitchChartValue(0, format), "zero-total", innerX, y + diameter / 2 - 0.08, chartW, 14, "center", colors.textPrimaryHex);
              addLabel(fitChartLabel(messages.allZero, chartW * 72 - 8, 10), "zero-status", innerX, y + diameter + 0.12, chartW, 10, "center");
            }
          }
        }
      } else if (block.mediaKind === "equation" && block.latex) {
        // A shared media region can be shorter than the former minimum frame.
        // Center the preferred sizes within that region so annotations stay clear.
        const formatted = formatLatexForNativePptx(block.latex);
        const frameH = Math.min(innerH, Math.max(0.8, innerH * (formatted.displayLines.length > 1 ? 0.78 : 0.56)));
        const equationH = Math.min(frameH, Math.max(0.6, frameH - 0.16));
        slide.addShape(pptx.ShapeType.roundRect, {
          objectName: denseSlotName(layoutInfo.sourceIndex, "media", "equation-frame"),
          x: innerX + 0.15,
          y: innerY + (innerH - frameH) / 2,
          w: Math.max(0.5, innerW - 0.3),
          h: frameH,
          rectRadius: 0.08,
          fill: { color: colors.surfaceAltHex },
          line: { color: colors.accentPrimaryHex, width: 1.2 },
        });
        const fontSize = formatted.displayLines.length > 2 ? 15 : formatted.displayLines.length === 2 ? 17 : 20;
        const textRuns = formatted.runs.map((run) => ({
          text: run.text,
          options: {
            fontSize,
            bold: true,
            fontFace: "Cambria Math",
            color: colors.textPrimaryHex,
            ...(run.superscript ? { superscript: true } : {}),
            ...(run.subscript ? { subscript: true } : {}),
          },
        }));
        slide.addText(textRuns, {
          objectName: denseSlotName(layoutInfo.sourceIndex, "media", "equation"),
          x: innerX + 0.25,
          y: innerY + (innerH - equationH) / 2,
          w: Math.max(0.5, innerW - 0.5),
          h: equationH,
          fontSize,
          bold: true,
          align: "center",
          valign: "middle",
          fontFace: "Cambria Math",
          color: colors.textPrimaryHex,
          fit: "shrink",
        });
        // Preserve exact original LaTeX in speaker notes for editing & provenance.
        imageAttributionNotes.push(`Equation (LaTeX): ${formatted.sourceLatex}`);
      }

      if (mediaLayout) {
        const annotationColor = isHeroMedia ? colors.textMutedOnHeroHex : colors.textMutedHex;
        const mediaText = (slot: ComputedPitchTextBox, field: string) => slide.addText(slot.lines.join("\n"), {
          x: slot.rect.xIn, y: slot.rect.yIn, w: slot.rect.wIn, h: slot.rect.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "media", field),
          fontSize: slot.fontPt, bold: slot.fontWeight >= 600, fontFace: pickFontFace(slot.text, theme, false, locale),
          lineSpacing: slot.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
          color: annotationColor,
          margin: [0, slot.maxLines > 1 ? 2 : 0, 0, 0], valign: "top", wrap: false,
        });
        if (mediaLayout.caption) mediaText(mediaLayout.caption, "caption");
        if (mediaLayout.sampleNote) mediaText(mediaLayout.sampleNote, "sample-note");
        if (mediaLayout.evidenceRect && block.caption?.sourceRefs[0]) {
          const marker = `[${pitchCitationNumbers(slideData).get(block.caption.sourceRefs[0].topicId)}]`;
          const evidence = mediaLayout.evidenceRect;
          slide.addText(marker, { x: evidence.xIn, y: evidence.yIn, w: evidence.wIn, h: evidence.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, "media", "caption-evidence"),
            fontSize: 11, fontFace: theme.pptxFontBodyEn, color: annotationColor,
            lineSpacing: evidence.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false });
          imageAttributionNotes.push(`${marker} ${block.caption.text}\n${block.caption.sourceRefs.map(ref => `${ref.topicId}${ref.locator ? ` — ${ref.locator}` : ""}`).join("\n")}`);
        }
        if (layoutInfo.excerptCueRect) {
          const cue = layoutInfo.excerptCueRect; const pm = getEditorMessages(locale).pitch;
          const text = args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue;
          slide.addText(text, { x: cue.xIn, y: cue.yIn, w: cue.wIn, h: cue.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, "block", "excerpt"), fontSize: 11,
            fontFace: pickFontFace(text, theme, false, locale), color: annotationColor,
            lineSpacing: cue.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false });
        }
      } else if (block.caption) {
        slide.addText(block.caption.text, {
          x: innerX,
          y: rect.yIn + rect.hIn - 0.34,
          w: innerW,
          h: safeTextHeight(0.28, block.caption.text, locale),
          fontSize: typo.captionPt,
          fontFace: pickFontFace(block.caption.text, theme, false, locale),
          color: isHeroMedia ? colors.textMutedOnHeroHex : colors.textMutedHex,
          valign: "top",
          margin: 0,
        });
      }
      break;
    }

    case "quadrant": {
      const ql = layoutInfo.quadrantLayout;
      const cells = ql ? ql.cells : (itemRects && itemRects.length === 4 ? itemRects : []);
      const fallbackCells = (() => {
        const yGutterIn = 0.8;
        const xGutterIn = 0.36;
        const gapIn = 0.14;
        const px = rect.xIn + yGutterIn;
        const py = rect.yIn;
        const pw = Math.max(1.5, rect.wIn - yGutterIn);
        const ph = Math.max(1.2, rect.hIn - xGutterIn);
        const cw = (pw - gapIn) / 2;
        const ch = (ph - gapIn) / 2;
        return [
          { xIn: px + cw + gapIn, yIn: py, wIn: cw, hIn: ch },
          { xIn: px, yIn: py, wIn: cw, hIn: ch },
          { xIn: px, yIn: py + ch + gapIn, wIn: cw, hIn: ch },
          { xIn: px + cw + gapIn, yIn: py + ch + gapIn, wIn: cw, hIn: ch },
        ];
      })();
      const resolvedCells = cells.length === 4 ? cells : fallbackCells;
      const quadrantOrder = ["q1", "q2", "q3", "q4"] as const;
      const pm = getEditorMessages(locale).pitch;
      const quadLabels = block.quadrantLabels ?? pm.quadrantDefaultLabels;

      // Y-axis line + X-axis line for crisp 2x2 plot axes
      const plotLeftIn = resolvedCells[1].xIn;
      const plotTopIn = resolvedCells[1].yIn;
      const plotBottomIn = resolvedCells[2].yIn + resolvedCells[2].hIn;
      const plotWidthIn = resolvedCells[0].xIn + resolvedCells[0].wIn - plotLeftIn;
      const plotHeightIn = plotBottomIn - plotTopIn;

      slide.addShape(pptx.ShapeType.line, {
        x: plotLeftIn - 0.04,
        y: plotTopIn,
        w: 0,
        h: plotHeightIn,
        line: { color: colors.borderStrongHex, width: 1.5 },
      });
      slide.addShape(pptx.ShapeType.line, {
        x: plotLeftIn - 0.04,
        y: plotBottomIn + 0.02,
        w: plotWidthIn + 0.04,
        h: 0,
        line: { color: colors.borderStrongHex, width: 1.5 },
      });

      if (ql) {
        const axisText = (slot: ComputedPitchTextBox, field: string, align: "left" | "right" | "center") => {
          slide.addText(slot.lines.join("\n"), {
            x: slot.rect.xIn, y: slot.rect.yIn, w: slot.rect.wIn, h: slot.rect.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, "quadrant", field),
            fontSize: slot.fontPt, bold: true,
            lineSpacing: slot.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
            fontFace: pickFontFace(slot.text, theme, false, locale),
            color: colors.textMutedHex, align, valign: "top", margin: 0, wrap: false,
          });
        };
        axisText(ql.yAxisHigh, "y-high", "left");
        axisText(ql.yAxisLow, "y-low", "left");
        axisText(ql.xAxisLeft, "x-left", "left");
        axisText(ql.xAxisRight, "x-right", "right");
      } else {
        // Fallback Y-axis top (high) & bottom (low) labels
        const yAxisW = Math.max(0.68, resolvedCells[1].xIn - rect.xIn - 0.08);
        slide.addText(`↑ ${block.yAxis[1]}`, {
          x: rect.xIn,
          y: resolvedCells[1].yIn,
          w: yAxisW,
          h: safeTextHeight(0.36, block.yAxis[1], locale),
          fontSize: Math.max(10, typo.captionPt - 1),
          bold: true,
          fontFace: pickFontFace(block.yAxis[1], theme, false, locale),
          color: colors.textMutedHex,
          align: "left",
          valign: "top",
          margin: 0,
        });
        slide.addText(`↓ ${block.yAxis[0]}`, {
          x: rect.xIn,
          y: resolvedCells[2].yIn + resolvedCells[2].hIn - 0.38,
          w: yAxisW,
          h: safeTextHeight(0.36, block.yAxis[0], locale),
          fontSize: Math.max(10, typo.captionPt - 1),
          bold: true,
          fontFace: pickFontFace(block.yAxis[0], theme, false, locale),
          color: colors.textMutedHex,
          align: "left",
          valign: "bottom",
          margin: 0,
        });

        slide.addText(`← ${block.xAxis[0]}`, {
          x: plotLeftIn,
          y: plotBottomIn + 0.06,
          w: plotWidthIn / 2,
          h: safeTextHeight(0.28, block.xAxis[0], locale),
          fontSize: Math.max(10, typo.captionPt - 1),
          bold: true,
          fontFace: pickFontFace(block.xAxis[0], theme, false, locale),
          color: colors.textMutedHex,
          align: "left",
          valign: "middle",
          margin: 0,
        });
        slide.addText(`${block.xAxis[1]} →`, {
          x: plotLeftIn + plotWidthIn / 2,
          y: plotBottomIn + 0.06,
          w: plotWidthIn / 2,
          h: safeTextHeight(0.28, block.xAxis[1], locale),
          fontSize: Math.max(10, typo.captionPt - 1),
          bold: true,
          fontFace: pickFontFace(block.xAxis[1], theme, false, locale),
          color: colors.textMutedHex,
          align: "right",
          valign: "middle",
          margin: 0,
        });
      }

      // Render each of the 4 quadrant cells
      quadrantOrder.forEach((pos, qIdx) => {
        const cell = resolvedCells[qIdx];
        const qAccentHex = hex6(theme.seriesColors[qIdx % theme.seriesColors.length]);
        const isPrimary = pos === "q1";
        slide.addShape(pptx.ShapeType.roundRect, {
          x: cell.xIn,
          y: cell.yIn,
          w: cell.wIn,
          h: cell.hIn,
          rectRadius: 0.08,
          fill: { color: isPrimary ? colors.accentTintHex : colors.surfaceHex },
          line: { color: isPrimary ? qAccentHex : colors.borderHairHex, width: isPrimary ? 1.5 : 1 },
        });
        slide.addShape(pptx.ShapeType.rect, {
          x: cell.xIn + 0.06,
          y: cell.yIn,
          w: Math.max(0.2, cell.wIn - 0.12),
          h: 0.05,
          fill: { color: qAccentHex },
          line: { transparency: 100 },
        });

        const qEntry = ql?.quadrantItems[qIdx];
        const headingText = `${quadLabels[qIdx]} (${pos.toUpperCase()})`;
        if (qEntry) {
          slide.addText(headingText, {
            x: qEntry.heading.rect.xIn,
            y: qEntry.heading.rect.yIn,
            w: qEntry.heading.rect.wIn,
            h: qEntry.heading.rect.hIn,
            objectName: denseSlotName(layoutInfo.sourceIndex, pos, "heading"),
            fontSize: qEntry.heading.fontPt,
            bold: true,
            lineSpacing: qEntry.heading.lineHeightPx * 72 / 120,
            paraSpaceAfter: 0,
            fontFace: pickFontFace(headingText, theme, true, locale),
            color: qAccentHex,
            valign: "top",
            margin: 0,
            wrap: false,
          });
          for (const fitItem of qEntry.items) {
            slide.addText(fitItem.label.lines.join("\n"), {
              x: fitItem.label.rect.xIn, y: fitItem.label.rect.yIn, w: fitItem.label.rect.wIn, h: fitItem.label.rect.hIn,
              objectName: denseSlotName(layoutInfo.sourceIndex, fitItem.sourceIndex, "label"),
              fontSize: fitItem.label.fontPt, bold: true,
              lineSpacing: fitItem.label.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
              fontFace: pickFontFace(fitItem.label.text, theme, false, locale),
              color: colors.textPrimaryHex, valign: "top", margin: 0, wrap: false,
            });
            if (fitItem.rationale) {
              slide.addText(fitItem.rationale.lines.join("\n"), {
                x: fitItem.rationale.rect.xIn, y: fitItem.rationale.rect.yIn, w: fitItem.rationale.rect.wIn, h: fitItem.rationale.rect.hIn,
                objectName: denseSlotName(layoutInfo.sourceIndex, fitItem.sourceIndex, "rationale"),
                fontSize: fitItem.rationale.fontPt,
                lineSpacing: fitItem.rationale.lineHeightPx * 72 / 120, paraSpaceAfter: 0,
                fontFace: pickFontFace(fitItem.rationale.text, theme, false, locale),
                color: colors.textSecondaryHex, valign: "top", margin: [0, fitItem.rationale.maxLines > 1 ? 2 : 0, 0, 0], wrap: false,
              });
            }
          }
        } else {
          slide.addText(headingText, {
            x: cell.xIn + 0.14,
            y: cell.yIn + 0.1,
            w: Math.max(0.4, cell.wIn - 0.28),
            h: safeTextHeight(0.26, headingText, locale),
            fontSize: Math.max(11, typo.captionPt),
            bold: true,
            fontFace: pickFontFace(headingText, theme, true, locale),
            color: qAccentHex,
            valign: "top",
            margin: 0,
          });

          const qItems = block.items.filter((it) => it.quadrant === pos);
          if (qItems.length > 0) {
            const lines = qItems.map((it) => {
              const badgePrefix = it.badge ? `[${it.badge}] ` : "";
              const detail = it.rationale.text ? ` — ${it.rationale.text}` : "";
              return `• ${badgePrefix}${it.label}${detail}`;
            });
            const bodyStr = lines.join("\n");
            slide.addText(bodyStr, {
              x: cell.xIn + 0.14,
              y: cell.yIn + 0.4,
              w: Math.max(0.4, cell.wIn - 0.28),
              h: Math.max(0.4, cell.hIn - 0.5),
              fontSize: Math.max(12, typo.bodyPt - 2),
              fontFace: pickFontFace(bodyStr, theme, false, locale),
              color: colors.textPrimaryHex,
              valign: "top",
              breakLine: true,
              margin: 0,
            });
          }
        }
      });
      if (layoutInfo.excerptCueRect) {
        const cue = layoutInfo.excerptCueRect;
        const cueText = args.notesTruncated ? pm.excerptLimitedCue : pm.excerptCue;
        slide.addText(cueText, {
          x: cue.xIn, y: cue.yIn, w: cue.wIn, h: cue.hIn,
          objectName: denseSlotName(layoutInfo.sourceIndex, "block", "excerpt"),
          fontSize: 11, fontFace: pickFontFace(cueText, theme, false, locale),
          color: colors.textMutedHex, lineSpacing: cue.h * 72 / 120, paraSpaceAfter: 0, margin: 0, valign: "top", wrap: false,
        });
      }
      break;
    }
  }
}

/**
 * Legacy PitchSlide[] exporter (used only when an external caller explicitly
 * passes a legacy `PitchSlide[]` array as the 3rd argument to `exportPitchToPptx`).
 */
async function exportLegacyPitchSlidesToPptx(
  doc: MindmapDocument,
  filename: string,
  slides: PitchSlide[],
): Promise<void> {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const palette = getThemePalette(applyThemePatch(doc.theme, sheet.theme));
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";

  const bg = hex6(palette.canvasBg);
  const titleColor = hex6(palette.textPrimary);
  const mutedColor = hex6(palette.textMuted);

  for (const s of slides) {
    const slide = pptx.addSlide();
    slide.background = { color: bg };
    const accent = hex6(palette.branches[s.accentIndex % palette.branches.length]);
    if (s.note) slide.addNotes(s.note);

    if (s.layout === "cover") {
      slide.addText(s.title, {
        x: 1.0,
        y: 2.3,
        w: 11.333,
        h: 1.4,
        fontSize: 42,
        bold: true,
        color: titleColor,
        align: "center",
      });
      if (s.subtitle) {
        slide.addText(s.subtitle, {
          x: 1.6,
          y: 3.85,
          w: 10.133,
          h: 0.7,
          fontSize: 20,
          color: mutedColor,
          align: "center",
        });
      }
      continue;
    }

    slide.addShape(pptx.ShapeType.rect, { x: 0.7, y: 0.6, w: 0.12, h: 0.6, fill: { color: accent } });
    slide.addText(s.title, { x: 0.96, y: 0.54, w: 11.6, h: 0.75, fontSize: 28, bold: true, color: titleColor });

    if (s.layout === "toc-grid") {
      const cols = Math.min(3, Math.max(1, s.bullets.length));
      const cardW = (11.9 - (cols - 1) * 0.3) / cols;
      s.bullets.forEach((b, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const x = 0.7 + col * (cardW + 0.3);
        const y = 1.65 + row * 2.15;
        const branchIndex = (s.tocStartIndex ?? 0) + i;
        const bAccent = hex6(palette.branches[branchIndex % palette.branches.length]);
        slide.addShape(pptx.ShapeType.roundRect, {
          x,
          y,
          w: cardW,
          h: 1.85,
          fill: { color: hex6(palette.cardBg) },
          line: { color: bAccent, width: 1.5 },
        });
        slide.addText(`${branchIndex + 1}. ${b.text}`, {
          x: x + 0.18,
          y: y + 0.18,
          w: cardW - 0.36,
          h: 0.5,
          fontSize: 16,
          bold: true,
          color: titleColor,
        });
        if (b.subItems.length > 0) {
          slide.addText(b.subItems.map((item) => `• ${item}`).join("\n"), {
            x: x + 0.18,
            y: y + 0.74,
            w: cardW - 0.36,
            h: 0.95,
            fontSize: 12,
            color: mutedColor,
          });
        }
      });
      continue;
    }

    const bulletW = s.layout === "split-media" ? 6.4 : 11.8;
    if (s.bullets.length > 0) {
      const items = s.bullets.flatMap((b) => [
        {
          text: `${b.text}${b.taskStatus ? ` [${b.taskStatus}]` : ""}`,
          options: { bullet: true, bold: true, fontSize: 18, color: titleColor, breakLine: true },
        },
        ...b.subItems.map((sub) => ({
          text: `   ${sub}`,
          options: { fontSize: 14, color: mutedColor, breakLine: true },
        })),
      ]);
      slide.addText(items, { x: 0.8, y: 1.65, w: bulletW, h: 5.1, valign: "top", fit: "shrink" });
    }

    if (s.layout === "split-media" && s.imageDataUrl) {
      const dataUrl = await resolveSlideImageForPptx(s.imageDataUrl);
      if (dataUrl) {
        const fitted = fitContainedBox(7.6, 1.65, 5.0, 4.6, s.imageAspect ?? 4 / 3);
        slide.addImage({ data: dataUrl, x: fitted.x, y: fitted.y, w: fitted.w, h: fitted.h });
      }
    }
  }

  await pptx.writeFile({ fileName: filename });
}

/**
 * Unified PPTX export entry point.
 * - Backward compatible: `exportPitchToPptx(doc, filename, legacySlides)` continues to work.
 * - Modern Pitch v2 path: `exportPitchToPptx(doc, filename, opts)` resolves the active
 *   `PitchDeckV2` (persisted `sheet.pitchDeck` or offline `compileSmartPitchDeck`) and
 *   exports via `exportPitchV2ToPptx`.
 */
export async function exportPitchToPptx(
  doc: MindmapDocument,
  filename = "mindmap-pitch.pptx",
  slidesOrOptions?: PitchSlide[] | ExportPitchPptxOptions,
): Promise<Uint8Array | void> {
  if (Array.isArray(slidesOrOptions)) {
    return exportLegacyPitchSlidesToPptx(doc, filename, slidesOrOptions);
  }
  const opts = slidesOrOptions;
  const deck =
    opts?.deck ??
    resolveActivePitchDeck(doc, {
      sheetId: opts?.sheetId,
      locale: opts?.locale,
      appearance: opts?.appearance,
      themeId: opts?.themeId,
    });
  return exportPitchV2ToPptx(doc, deck, filename, opts);
}
