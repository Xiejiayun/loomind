import {
  serializeToSvg,
  type MindmapDocument,
  type MindmapLayoutResult,
  type SvgExternalImagePlacement,
  type TextMeasurer,
} from "@loomind/core";
import { preparePdfFonts, type PdfFontCache } from "./pdf-fonts.js";

// Bound the output bitmap to 64 MiB of RGBA pixels, before canvas allocation.
// Browser/device limits can be lower; encoding failures still remain retryable.
const MAX_PNG_PIXELS = 16_777_216;
const MAX_PNG_DIMENSION = 16_384;
const EXTERNAL_IMAGE_FETCH_TIMEOUT_MS = 6_000;
export class PngExportLimitError extends Error {
  constructor() { super("PNG dimensions exceed the bitmap budget"); }
}

export interface PngExportOptions {
  measurer?: TextMeasurer;
  scale?: number;
  transparentBg?: boolean;
  filename?: string;
  /** When true, automatically steps down `scale` to fit `MAX_PNG_PIXELS` / `MAX_PNG_DIMENSION` instead of throwing. */
  allowScaleFallback?: boolean;
  minFallbackScale?: number;
  /** Optional same-origin proxy URL builder for CORS-blocked external HTTPS images (e.g. `/api/assets/proxy?url=...`). */
  assetProxyUrlBuilder?: (externalUrl: string) => string;
}

export interface PngExportOutcome {
  appliedScale: number;
  autoScaled: boolean;
}

async function loadExternalImageForCanvas(
  src: string,
  proxyUrlBuilder?: (externalUrl: string) => string,
): Promise<HTMLImageElement | null> {
  const candidates: string[] = [src];
  if (proxyUrlBuilder && /^https:\/\//i.test(src)) {
    const proxied = proxyUrlBuilder(src);
    if (proxied && proxied !== src) candidates.push(proxied);
  }
  for (const url of candidates) {
    try {
      const resp = await fetch(url, {
        mode: "cors",
        credentials: url.startsWith("/") ? "same-origin" : "omit",
        signal: AbortSignal.timeout(EXTERNAL_IMAGE_FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) continue;
      const blob = await resp.blob();
      if (!blob.size || (blob.type && !blob.type.startsWith("image/"))) continue;
      const objUrl = URL.createObjectURL(blob);
      try {
        const loaded = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error("decode failed"));
          el.src = objUrl;
        });
        return loaded;
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    } catch {
      // Try next candidate (proxy fallback) or skip cleanly
    }
  }
  return null;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  try {
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function exportToSvgFile(
  doc: MindmapDocument,
  layout: MindmapLayoutResult,
  filename = "mindmap.svg",
  transparentBg = false,
  measurer?: TextMeasurer,
): void {
  const svg = serializeToSvg(doc, { layout, measurer, transparentBg, embedImages: true });
  downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), filename);
}

export async function exportToPngFile(
  doc: MindmapDocument,
  layout: MindmapLayoutResult,
  opts?: PngExportOptions,
): Promise<PngExportOutcome | void> {
  const requestedScale = opts?.scale ?? 2;
  const externalPlacements: SvgExternalImagePlacement[] = [];
  const svgStr = serializeToSvg(doc, {
    layout,
    measurer: opts?.measurer,
    transparentBg: opts?.transparentBg,
    embedImages: true,
    externalImages: "omit",
    onExternalImage: (placement) => {
      externalPlacements.push(placement);
    },
  });
  const parser = new DOMParser();
  const svgEl = parser.parseFromString(svgStr, "image/svg+xml").documentElement;
  const width = Number(svgEl.getAttribute("width") ?? 1200);
  const height = Number(svgEl.getAttribute("height") ?? 800);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("Cannot export a PNG with invalid dimensions");
  }
  const fitsBudget = (s: number) => {
    const pw = Math.ceil(width * s);
    const ph = Math.ceil(height * s);
    return (
      Number.isFinite(pw * ph) &&
      pw > 0 &&
      ph > 0 &&
      pw <= MAX_PNG_DIMENSION &&
      ph <= MAX_PNG_DIMENSION &&
      pw * ph <= MAX_PNG_PIXELS
    );
  };

  let scale = requestedScale;
  if (!fitsBudget(scale)) {
    if (!opts?.allowScaleFallback) {
      throw new PngExportLimitError();
    }
    const maxByDim = Math.min(MAX_PNG_DIMENSION / width, MAX_PNG_DIMENSION / height);
    const maxByArea = Math.sqrt(MAX_PNG_PIXELS / (width * height));
    const safeContinuous = Math.floor(Math.min(maxByDim, maxByArea) * 100) / 100;
    const minimum = Math.max(0.2, opts.minFallbackScale ?? 0.2);
    const candidates = [2, 1.5, 1, safeContinuous].filter(candidate => candidate < requestedScale && candidate >= minimum);
    const matched = candidates.find((c) => fitsBudget(c));
    if (!matched) {
      throw new PngExportLimitError();
    }
    scale = matched;
  }
  const pixelWidth = Math.ceil(width * scale), pixelHeight = Math.ceil(height * scale);

  const defaultProxyBuilder =
    opts?.assetProxyUrlBuilder ??
    (typeof window !== "undefined" && /^https?:$/i.test(window.location.protocol)
      ? (externalUrl: string) => `/api/assets/proxy?url=${encodeURIComponent(externalUrl)}`
      : undefined);

  const img = new Image();
  const canvas = document.createElement("canvas");
  const svgBlob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Could not load the SVG for PNG export"));
      img.src = url;
    });

    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not create a canvas for PNG export");
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    if (externalPlacements.length > 0) {
      const uniqueSrcs = Array.from(new Set(externalPlacements.map((p) => p.src)));
      const loadedEntries = await Promise.all(
        uniqueSrcs.map(async (src) => [src, await loadExternalImageForCanvas(src, defaultProxyBuilder)] as const),
      );
      const imageBySrc = new Map<string, HTMLImageElement | null>(loadedEntries);
      for (const placement of externalPlacements) {
        const externalImg = imageBySrc.get(placement.src);
        if (!externalImg) continue;
        const drawX = placement.x - placement.viewBox.x;
        const drawY = placement.y - placement.viewBox.y;
        ctx.drawImage(externalImg, drawX, drawY, placement.width, placement.height);
      }
    }

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Could not encode the PNG image");
    downloadBlob(blob, opts?.filename ?? `mindmap-${scale}x.png`);
    if (opts?.allowScaleFallback) {
      return { appliedScale: scale, autoScaled: scale !== requestedScale };
    }
  } finally {
    img.onload = null;
    img.onerror = null;
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * True vector searchable PDF export using jsPDF + svg2pdf.js on pure SVG (zero foreignObject).
 */
export async function exportToVectorPdf(
  doc: MindmapDocument,
  layout: MindmapLayoutResult,
  filename = "mindmap.pdf",
  measurer?: TextMeasurer,
  fontCache?: PdfFontCache,
): Promise<void> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([
    import("jspdf"),
    import("svg2pdf.js"),
  ]);
  const svgStr = serializeToSvg(doc, { layout, measurer, transparentBg: false, embedImages: true });
  const parser = new DOMParser();
  const svgEl = parser.parseFromString(svgStr, "image/svg+xml").documentElement;
  const width = Number(svgEl.getAttribute("width") ?? 1200);
  const height = Number(svgEl.getAttribute("height") ?? 800);

  const pdf = new jsPDF({
    orientation: width >= height ? "landscape" : "portrait",
    unit: "pt",
    format: [width, height],
    putOnlyUsedFonts: true,
    compress: true,
  });

  await preparePdfFonts(svgEl, pdf, fontCache);
  await svg2pdf(svgEl, pdf, { x: 0, y: 0, width, height });
  pdf.save(filename);
}
