import {
  computeDeckLayout,
  getLocale,
  getPresentationTheme,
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
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type MindmapTaskStatus,
  type PitchDeckV2,
  type PitchSlideV2,
  type PresentationThemeId,
  type PresentationThemeSpec,
  type SlideBlock,
} from "@loomind/core";
import { getEditorMessages } from "../i18n.js";
import { resolveActivePitchDeck, type PitchSlide } from "./compiler.js";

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
  const visibleSlideLayouts = deckLayout.slides.filter((sl) => !sl.normalizedSlide.hidden);
  const totalSlides = visibleSlideLayouts.length;
  const deliveryReport: PptxImageDeliveryReport = {
    totalImages: 0,
    embeddedImageCount: 0,
    proxiedImageCount: 0,
    failedImages: [],
  };

  for (let slideIdx = 0; slideIdx < visibleSlideLayouts.length; slideIdx++) {
    const slLayout = visibleSlideLayouts[slideIdx];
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

    const headerOffsetX = !isDramatic && theme.headerRuleStyle === "left-bar" ? 0.16 : 0;
    let cursorY = slLayout.headerRect.yIn;

    if (s.eyebrow) {
      slide.addText(s.eyebrow.toUpperCase(), {
        x: slLayout.headerRect.xIn + headerOffsetX,
        y: cursorY,
        w: slLayout.headerRect.wIn - headerOffsetX,
        h: safeTextHeight(0.28, s.eyebrow, locale),
        fontSize: isDivider ? 16 : typo.captionPt,
        bold: true,
        fontFace: pickFontFace(s.eyebrow, theme, false, locale),
        color: isDramatic ? heroAccentHex : accentPrimaryHex,
        valign: "top",
        margin: 0,
      });
      cursorY += isDramatic ? 0.42 : 0.28;
    }

    const headlineH = isDramatic ? 1.5 : Math.min(1.15, slLayout.headerRect.hIn - (s.subheadline ? 0.45 : 0.1));
    slide.addText(s.headline, {
      x: slLayout.headerRect.xIn + headerOffsetX,
      y: cursorY,
      w: slLayout.headerRect.wIn - headerOffsetX,
      h: safeTextHeight(Math.max(0.45, headlineH), s.headline, locale),
      fontSize: isHero ? 46 : isDivider ? 42 : typo.headlinePt,
      bold: true,
      fontFace: pickFontFace(s.headline, theme, true, locale),
      color: isDramatic ? textOnHeroHex : textPrimaryHex,
      valign: "top",
      fit: "shrink",
      margin: 0,
    });

    if (isDramatic) {
      slide.addShape(pptx.ShapeType.rect, {
        x: slLayout.headerRect.xIn + headerOffsetX,
        y: cursorY + 1.48,
        w: 0.85,
        h: 0.045,
        fill: { color: heroAccentHex },
        line: { color: heroAccentHex, width: 0 },
      });
    }

    if (s.subheadline) {
      const subY = cursorY + (isDramatic ? 1.66 : Math.max(0.55, headlineH * 0.72));
      slide.addText(s.subheadline, {
        x: slLayout.headerRect.xIn + headerOffsetX,
        y: Math.min(slLayout.headerRect.yIn + slLayout.headerRect.hIn - 0.25, subY),
        w: slLayout.headerRect.wIn - headerOffsetX,
        h: safeTextHeight(0.52, s.subheadline, locale),
        fontSize: isDramatic ? 19 : typo.subheadlinePt,
        fontFace: pickFontFace(s.subheadline, theme, false, locale),
        color: isDramatic ? textMutedOnHeroHex : textSecondaryHex,
        valign: "top",
        fit: "shrink",
        margin: 0,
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
    for (const block of s.blocks) {
      const layoutInfo: ComputedBlockRect | undefined = slLayout.blockRects.find((br) => br.blockId === block.id);
      if (!layoutInfo) continue;

      await renderBlockToPptx({
        pptx,
        slide,
        doc,
        sheetId: activeSheet.id,
        block,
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

    // Speaker notes combining hook, talking points, overflowText, transition, caveats/sources, and image attributions
    const baseNotesText = buildSpeakerNotesText(s);
    const verificationNotes = slLayout.grounding.hasWarnings
      ? `${isZh ? "需核实" : "Needs verification"}:\n${slLayout.grounding.warnings.map((warning) => `• ${warning.message}`).join("\n")}`
      : undefined;
    const fullNotes = [baseNotesText, verificationNotes, ...imageAttributionNotes].filter(Boolean).join("\n\n");
    if (fullNotes) {
      slide.addNotes(fullNotes);
    }

    // Footer takeaway + slide counter
    const footerText = s.footerTakeaway?.text ?? activeSheet.title;
    slide.addText(footerText, {
      x: slLayout.footerTextRect.xIn,
      y: slLayout.footerTextRect.yIn + 0.05,
      w: slLayout.footerTextRect.wIn,
      h: safeTextHeight(0.3, footerText, locale),
      fontSize: typo.captionPt,
      fontFace: pickFontFace(footerText, theme, false, locale),
      color: isDramatic
        ? s.footerTakeaway
          ? textOnHeroHex
          : textMutedOnHeroHex
        : s.footerTakeaway
          ? textSecondaryHex
          : textMutedHex,
      bold: Boolean(s.footerTakeaway),
      valign: "top",
      margin: 0,
    });

    if (slLayout.footerWarningRect) {
      const rect = slLayout.footerWarningRect;
      slide.addText(`!  ${isZh ? "需核实" : "Needs verification"}`, {
        x: rect.xIn, y: rect.yIn, w: rect.wIn, h: rect.hIn,
        fontSize: 11, bold: true, fontFace: pickFontFace(isZh ? "需核实" : "Needs verification", theme, false, locale),
        color: "78350F", fill: { color: "FEF3C7" }, line: { color: "D97706", width: 0.75 },
        align: "center", valign: "middle", margin: 0,
      });
    }

    slide.addText(`${String(slideIdx + 1).padStart(2, "0")} / ${String(totalSlides).padStart(2, "0")}`, {
      x: slLayout.footerCounterRect.xIn,
      y: slLayout.footerCounterRect.yIn + 0.05,
      w: slLayout.footerCounterRect.wIn,
      h: 0.28,
      fontSize: typo.captionPt,
      bold: true,
      align: "right",
      fontFace: theme.pptxFontBodyEn,
      color: isDramatic ? textMutedOnHeroHex : textMutedHex,
      valign: "top",
      margin: 0,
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

async function renderBlockToPptx(args: RenderBlockArgs): Promise<void> {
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
    case "cards": {
      const rects = itemRects ?? [];
      const isCover = slideData.archetype === "hero-cover";
      const isKpi = slideData.archetype === "kpi-scorecard";
      for (let idx = 0; idx < block.items.length; idx++) {
        const item = block.items[idx];
        const r = rects[idx] ?? rect;
        const seriesHex = hex6(theme.seriesColors[idx % theme.seriesColors.length]);

        // Native rounded card surface (translucent dark-glass tile on Hero Cover)
        slide.addShape(pptx.ShapeType.roundRect, {
          x: r.xIn,
          y: r.yIn,
          w: r.wIn,
          h: r.hIn,
          rectRadius: 0.08,
          fill: isCover ? { color: "FFFFFF", transparency: 92 } : { color: colors.surfaceHex },
          line: isCover
            ? { color: "FFFFFF", transparency: 82, width: 0.75 }
            : { color: colors.borderHairHex, width: 1 },
        });

        // Optional Visual Card Top Image Banner (non-cover, non-KPI cards)
        let cardVisualDataUrl: string | null = null;
        if (!isCover && !isKpi && (item.imageResourceId || item.imageUrl)) {
          const cardAsset = item.imageResourceId ? doc.assets[item.imageResourceId] : undefined;
          deliveryReport.totalImages += 1;
          let resolvedCard = cardAsset
            ? await resolveAssetToDataUrlDetailed(cardAsset, { proxyUrlBuilder })
            : { dataUrl: null as string | null, viaProxy: false, reason: "missing_asset" };
          if (!resolvedCard.dataUrl && item.imageUrl) {
            resolvedCard = await resolveAssetToDataUrlDetailed(
              { mimeType: "image/png", dataBase64: "", externalUrl: item.imageUrl },
              { proxyUrlBuilder },
            );
          }
          if (resolvedCard.dataUrl) {
            cardVisualDataUrl = resolvedCard.dataUrl;
            deliveryReport.embeddedImageCount += 1;
            if (resolvedCard.viaProxy) deliveryReport.proxiedImageCount += 1;
            const attrParts = [
              (cardAsset?.alt || item.imageAlt) ? `Image: ${cardAsset?.alt || item.imageAlt}` : "",
              (cardAsset?.sourceUrl || item.imageSourceUrl)
                ? `Source: ${cardAsset?.sourceUrl || item.imageSourceUrl}`
                : (cardAsset?.externalUrl || item.imageUrl)
                  ? `Image URL: ${cardAsset?.externalUrl || item.imageUrl}`
                  : "",
            ].filter(Boolean);
            if (attrParts.length > 0) imageAttributionNotes.push(attrParts.join(" — "));
          } else {
            deliveryReport.failedImages.push({
              slideId: slideData.slideId,
              resourceId: item.imageResourceId ?? item.id,
              externalUrl: cardAsset?.externalUrl ?? item.imageUrl,
              sourceUrl: cardAsset?.sourceUrl ?? item.imageSourceUrl,
              reason: resolvedCard.reason ?? "unavailable",
            });
          }
        }

        if (!cardVisualDataUrl) {
          // Top series accent strip
          slide.addShape(pptx.ShapeType.rect, {
            x: r.xIn + 0.06,
            y: r.yIn,
            w: Math.max(0.2, r.wIn - 0.12),
            h: isKpi ? 0.06 : isCover ? 0.035 : 0.045,
            fill: { color: isCover ? colors.heroAccentHex : seriesHex },
            line: { color: isCover ? colors.heroAccentHex : seriesHex, width: 0 },
          });
        }

        const padX = 0.2;
        let innerY = r.yIn + 0.16;
        const innerW = Math.max(0.5, r.wIn - padX * 2);

        if (cardVisualDataUrl) {
          const bannerH = Math.max(0.85, Math.min(1.65, r.hIn * 0.44));
          slide.addImage({
            data: cardVisualDataUrl,
            x: r.xIn + 0.04,
            y: r.yIn + 0.04,
            w: Math.max(0.4, r.wIn - 0.08),
            h: bannerH,
            sizing: { type: "cover", w: Math.max(0.4, r.wIn - 0.08), h: bannerH },
          });
          innerY = r.yIn + bannerH + 0.14;
        }

        if (isCover) {
          if (item.badge) {
            slide.addText(item.badge.toUpperCase(), {
              x: r.xIn + padX,
              y: innerY,
              w: innerW,
              h: safeTextHeight(0.24, item.badge, locale),
              fontSize: 10.5,
              bold: true,
              fontFace: pickFontFace(item.badge, theme, false, locale),
              color: colors.heroAccentHex,
              valign: "top",
              margin: 0,
            });
            innerY += 0.28;
          }
          slide.addText(item.title, {
            x: r.xIn + padX,
            y: innerY,
            w: innerW,
            h: Math.max(0.4, r.hIn - (innerY - r.yIn) - 0.12),
            fontSize: 15,
            bold: true,
            fontFace: pickFontFace(item.title, theme, false, locale),
            color: colors.textOnHeroHex,
            valign: "top",
            fit: "shrink",
            margin: 0,
          });
          continue;
        }

        if (isKpi && item.metric) {
          // Hero KPI numeral strip (32–38pt bold numeral + unit + delta + sample)
          const kpiRuns: Array<{ text: string; options: Record<string, unknown> }> = [
            {
              text: item.metric.value,
              options: {
                fontSize: 34,
                bold: true,
                fontFace: pickFontFace(item.metric.value, theme, true, locale),
                color: seriesHex,
              },
            },
          ];
          if (item.metric.unit) {
            kpiRuns.push({
              text: ` ${item.metric.unit}`,
              options: {
                fontSize: 16,
                bold: true,
                fontFace: pickFontFace(item.metric.unit, theme, false, locale),
                color: colors.textSecondaryHex,
              },
            });
          }
          if (item.metric.delta) {
            kpiRuns.push({
              text: `   ${item.metric.delta}`,
              options: {
                fontSize: 13,
                bold: true,
                fontFace: pickFontFace(item.metric.delta, theme, false, locale),
                color: colors.okHex,
              },
            });
          }
          slide.addText(kpiRuns, {
            x: r.xIn + padX,
            y: innerY,
            w: innerW,
            h: 0.78,
            valign: "top",
            fit: "shrink",
            margin: 0,
          });
          innerY += 0.84;
        } else if (item.badge || item.metric) {
          const headerLine = [
            item.badge ?? "",
            item.metric ? `${item.metric.value}${item.metric.unit ? ` ${item.metric.unit}` : ""}` : "",
          ]
            .filter(Boolean)
            .join("   ");
          slide.addText(headerLine, {
            x: r.xIn + padX,
            y: innerY,
            w: innerW,
            h: safeTextHeight(0.28, headerLine, locale),
            fontSize: item.metric ? 16 : typo.captionPt,
            bold: true,
            fontFace: pickFontFace(headerLine, theme, false, locale),
            color: seriesHex,
            valign: "top",
            margin: 0,
          });
          innerY += item.metric ? 0.36 : 0.26;
        }

        const titleH = isCover
          ? Math.max(0.45, r.hIn - (innerY - r.yIn) - 0.12)
          : Math.min(cardVisualDataUrl ? 0.45 : 0.65, r.hIn * 0.34);
        slide.addText(item.title, {
          x: r.xIn + padX,
          y: innerY,
          w: innerW,
          h: safeTextHeight(titleH, item.title, locale),
          fontSize: cardVisualDataUrl ? Math.max(15, typo.cardTitlePt - 1) : typo.cardTitlePt,
          bold: true,
          fontFace: pickFontFace(item.title, theme, false, locale),
          color: colors.textPrimaryHex,
          valign: "top",
          fit: "shrink",
          margin: 0,
        });

        if (!isCover && item.body.text) {
          const bodyY = innerY + Math.max(0.32, titleH * 0.82);
          const sampleReserve = isKpi && item.metric?.sample ? 0.34 : 0.12;
          const availBodyH = Math.max(0.35, r.yIn + r.hIn - bodyY - sampleReserve);
          slide.addText(item.body.text, {
            x: r.xIn + padX,
            y: bodyY,
            w: innerW,
            h: Math.min(availBodyH, safeTextHeight(availBodyH * 0.92, item.body.text, locale)),
            fontSize: Math.max(13, typo.bodyPt - (cardVisualDataUrl ? 2 : 1)),
            fontFace: pickFontFace(item.body.text, theme, false, locale),
            color: item.body.epistemic === "placeholder" ? colors.warnHex : colors.textSecondaryHex,
            valign: "top",
            fit: "shrink",
            margin: 0,
          });
        }

        if (isKpi && item.metric?.sample) {
          slide.addText(item.metric.sample, {
            x: r.xIn + padX,
            y: r.yIn + r.hIn - 0.3,
            w: innerW,
            h: safeTextHeight(0.24, item.metric.sample, locale),
            fontSize: 11,
            fontFace: pickFontFace(item.metric.sample, theme, false, locale),
            color: colors.textMutedHex,
            valign: "top",
            margin: 0,
          });
        }
      }
      return;
    }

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

    case "table": {
      const colCount = Math.max(1, block.columns.length);
      const firstColW = colCount >= 3 ? rect.wIn * 0.26 : rect.wIn / colCount;
      const otherColW = colCount >= 3 ? (rect.wIn - firstColW) / (colCount - 1) : rect.wIn / colCount;
      const colW = Array.from({ length: colCount }, (_, i) =>
        Math.round((i === 0 ? firstColW : otherColW) * 1000) / 1000,
      );

      const headerRow = block.columns.map((col, ci) => ({
        text: col.toUpperCase(),
        options: {
          bold: true,
          fontSize: Math.max(12, typo.captionPt + 1),
          fontFace: pickFontFace(col, theme, false, locale),
          color: ci === 0 ? colors.accentPrimaryHex : colors.textSecondaryHex,
          fill: { color: colors.surfaceAltHex },
          border: [
            { pt: 0, color: colors.borderHairHex },
            { pt: 0, color: colors.borderHairHex },
            { pt: 2, color: colors.accentPrimaryHex },
            { pt: 0, color: colors.borderHairHex },
          ] as Array<{ pt: number; color: string }>,
          valign: "middle" as const,
          margin: [8, 10, 8, 10] as [number, number, number, number],
        },
      }));

      const dataRows = block.rows.map((row, ri) => {
        const rowBg = row.highlight
          ? colors.accentTintHex
          : ri % 2 === 1
            ? colors.surfaceAltHex
            : colors.surfaceHex;
        return block.columns.map((_, ci) => {
          const cell = row.cells[ci];
          const text = cell?.text ?? "—";
          return {
            text,
            options: {
              bold: ci === 0,
              fontSize: Math.max(12, typo.bodyPt - 2),
              fontFace: pickFontFace(text, theme, false, locale),
              color:
                cell?.epistemic === "placeholder"
                  ? colors.warnHex
                  : ci === 0
                    ? colors.textPrimaryHex
                    : colors.textSecondaryHex,
              fill: { color: rowBg },
              valign: "top" as const,
              margin: [6, 10, 6, 10] as [number, number, number, number],
            },
          };
        });
      });

      const rowCount = 1 + dataRows.length;
      const estRowH = Math.min(0.75, Math.max(0.38, (rect.hIn / Math.max(1, rowCount)) * (isChineseLocale(locale) ? 1.05 : 1)));

      slide.addTable([headerRow, ...dataRows], {
        x: rect.xIn,
        y: rect.yIn,
        w: rect.wIn,
        colW,
        rowH: estRowH,
        border: { type: "solid", pt: 0.75, color: colors.borderHairHex },
        autoPage: false,
      });
      return;
    }

    case "timeline": {
      const rects = itemRects ?? [];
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
        const r = rects[idx] ?? rect;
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
      return;
    }

    case "bullets": {
      const count = Math.max(1, block.items.length);
      const gapIn = 0.14;
      const itemH = Math.min(1.1, Math.max(0.55, (rect.hIn - gapIn * (count - 1)) / count));

      block.items.forEach((item, idx) => {
        const y = rect.yIn + idx * (itemH + gapIn);
        const dotHex = hex6(theme.seriesColors[idx % theme.seriesColors.length]);

        slide.addShape(pptx.ShapeType.roundRect, {
          x: rect.xIn,
          y,
          w: rect.wIn,
          h: itemH,
          rectRadius: 0.07,
          fill: { color: colors.surfaceHex },
          line: { color: colors.borderHairHex, width: 0.9 },
        });

        slide.addShape(pptx.ShapeType.rect, {
          x: rect.xIn,
          y: y + 0.06,
          w: 0.065,
          h: Math.max(0.2, itemH - 0.12),
          fill: { color: dotHex },
          line: { color: dotHex, width: 0 },
        });

        const runs: Array<{ text: string; options: Record<string, unknown> }> = [
          {
            text: item.lead,
            options: {
              bold: true,
              fontSize: Math.max(15, typo.cardTitlePt - 1),
              fontFace: pickFontFace(item.lead, theme, false, locale),
              color: colors.textPrimaryHex,
            },
          },
        ];

        if (item.status) {
          const statusColor =
            item.status === "done"
              ? colors.okHex
              : item.status === "blocked"
                ? colors.dangerHex
                : item.status === "in_progress"
                  ? colors.accentPrimaryHex
                  : colors.textMutedHex;
          runs.push({
            text: `  ${formatTaskStatusLabel(item.status, locale)}`,
            options: {
              bold: true,
              fontSize: 11,
              fontFace: pickFontFace(formatTaskStatusLabel(item.status, locale), theme, false, locale),
              color: statusColor,
            },
          });
        }

        if (item.badge) {
          runs.push({
            text: `  [${item.badge}]`,
            options: {
              bold: true,
              fontSize: 11,
              fontFace: pickFontFace(item.badge, theme, false, locale),
              color: colors.accentPrimaryHex,
            },
          });
        }

        if (item.detail?.text) {
          runs.push({
            text: `\n${item.detail.text}`,
            options: {
              fontSize: Math.max(13, typo.bodyPt - 1),
              fontFace: pickFontFace(item.detail.text, theme, false, locale),
              color: item.detail.epistemic === "placeholder" ? colors.warnHex : colors.textSecondaryHex,
            },
          });
        }

        slide.addText(runs, {
          x: rect.xIn + 0.18,
          y: y + 0.08,
          w: rect.wIn - 0.3,
          h: Math.max(0.36, itemH - 0.14),
          valign: "top",
          fit: "shrink",
          margin: 0,
        });
      });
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

      const innerX = rect.xIn + 0.14;
      const innerY = rect.yIn + 0.14;
      const innerW = Math.max(0.5, rect.wIn - 0.28);
      const captionH = block.caption ? 0.34 : 0;
      const innerH = Math.max(0.5, rect.hIn - 0.28 - captionH);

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

      if (block.caption) {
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
      return;
    }

    case "quote": {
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

      // Large editorial quotation mark accent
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

      const attr = `— ${block.attribution}${block.locator ? ` (${block.locator})` : ""}`;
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
      slide.addShape(pptx.ShapeType.roundRect, {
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

      const innerX = rect.xIn + (isHeroMedia ? 0.1 : 0.18);
      const innerY = rect.yIn + (isHeroMedia ? 0.1 : 0.18);
      const innerW = Math.max(0.5, rect.wIn - (isHeroMedia ? 0.2 : 0.36));
      const innerH = Math.max(0.5, rect.hIn - (block.caption ? (isHeroMedia ? 0.44 : 0.64) : isHeroMedia ? 0.2 : 0.36));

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
      } else if (block.mediaKind === "chart" && block.chartType && block.categories && block.series) {
        const chartMap = {
          bar: pptx.ChartType.bar,
          col: pptx.ChartType.bar,
          line: pptx.ChartType.line,
          doughnut: pptx.ChartType.doughnut,
        };
        const chartData = block.series.map((s) => ({
          name: s.name,
          labels: block.categories ?? [],
          values: s.values,
        }));
        const isCartesian = block.chartType !== "doughnut";
        slide.addChart(chartMap[block.chartType], chartData, {
          x: innerX,
          y: innerY,
          w: innerW,
          h: innerH,
          barDir: block.chartType === "bar" ? "bar" : "col",
          chartColors: theme.seriesColors.map(hex6),
          showLegend: block.series.length > 1 || block.chartType === "doughnut",
          legendPos: "b",
          legendColor: colors.textSecondaryHex,
          legendFontSize: 10,
          showValue: true,
          dataLabelColor: colors.textPrimaryHex,
          dataLabelFontSize: 10,
          titleColor: colors.textPrimaryHex,
          showTitle: Boolean(block.sampleNote),
          ...(block.sampleNote ? { title: block.sampleNote, titleFontSize: 10 } : {}),
          ...(isCartesian
            ? {
                catAxisLabelColor: colors.textSecondaryHex,
                catAxisLabelFontSize: 10,
                catAxisLineColor: colors.borderStrongHex,
                valAxisLabelColor: colors.textSecondaryHex,
                valAxisLabelFontSize: 10,
                valAxisLineColor: colors.borderHairHex,
                valGridLine: { color: colors.borderHairHex, style: "dash", size: 0.75 },
                catGridLine: { style: "none" },
              }
            : {}),
        });
      } else if (block.mediaKind === "equation" && block.latex) {
        slide.addShape(pptx.ShapeType.roundRect, {
          x: innerX + 0.15,
          y: innerY + innerH * 0.22,
          w: Math.max(0.5, innerW - 0.3),
          h: Math.max(0.8, innerH * 0.56),
          rectRadius: 0.08,
          fill: { color: colors.surfaceAltHex },
          line: { color: colors.accentPrimaryHex, width: 1.2 },
        });
        slide.addText(block.latex, {
          x: innerX + 0.25,
          y: innerY + innerH * 0.26,
          w: Math.max(0.5, innerW - 0.5),
          h: Math.max(0.6, innerH * 0.48),
          fontSize: 20,
          bold: true,
          align: "center",
          valign: "middle",
          fontFace: "Cambria Math",
          color: colors.textPrimaryHex,
          fit: "shrink",
        });
      }

      if (block.caption) {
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
      const cells = itemRects && itemRects.length === 4 ? itemRects : [];
      const fallbackCells = (() => {
        const yGutterIn = 0.48;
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
      const defaultLabels: [string, string, string, string] = isZh
        ? ["高优先 / 速赢", "战略重点", "观察评估", "常规优化"]
        : ["Quick Wins", "Strategic Bets", "Monitor", "Fill-Ins"];
      const quadLabels = block.quadrantLabels ?? defaultLabels;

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

      // Y-axis top (high) & bottom (low) labels
      const yAxisW = Math.max(0.36, resolvedCells[1].xIn - rect.xIn - 0.08);
      slide.addText(`↑ ${block.yAxis[1]}`, {
        x: rect.xIn,
        y: resolvedCells[1].yIn,
        w: yAxisW,
        h: safeTextHeight(0.36, block.yAxis[1], locale),
        fontSize: Math.max(10, typo.captionPt - 1),
        bold: true,
        fontFace: pickFontFace(block.yAxis[1], theme, false, locale),
        color: colors.textMutedHex,
        align: "center",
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
        align: "center",
        valign: "bottom",
        margin: 0,
      });

      // X-axis left (low) & right (high) labels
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

        const headingText = `${quadLabels[qIdx]} (${pos.toUpperCase()})`;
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
      });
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
  const palette = getThemePalette({ ...doc.theme, ...sheet.theme });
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
