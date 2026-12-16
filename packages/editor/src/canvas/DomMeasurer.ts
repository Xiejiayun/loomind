import {
  richTextToPlainText,
  wrapTextLines,
  type MeasuredText,
  type RichTextDoc,
  type TextMeasureOptions,
  type TextMeasurer,
} from "@loomind/core";

const DEFAULT_EDITOR_FONT_FAMILY =
  'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

function isWideFallbackChar(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x3400 && code <= 0x4dbf)
  );
}

function estimateDomFallbackWidth(text: string, fontSize: number, fontWeight: number): number {
  const weightFactor = fontWeight >= 600 ? 1.05 : 1.0;
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isWideFallbackChar(code)) {
      width += fontSize * 1.04;
    } else if (text[i] === " ") {
      width += fontSize * 0.34;
    } else {
      width += fontSize * 0.62;
    }
  }
  return width * weightFactor;
}

function normalizeFontFamilyStack(value: string): string {
  return value
    .split(",")
    .map((part) => part.trim().replace(/^["']+|["']+$/g, "").replace(/\s+/g, " ").toLowerCase())
    .filter(Boolean)
    .join(",");
}

function readRootDefaultFontFamily(): string | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const docEl = document.documentElement;
  if (!docEl || typeof window.getComputedStyle !== "function") return null;
  const style = window.getComputedStyle(docEl);
  const customProp = typeof style.getPropertyValue === "function"
    ? style.getPropertyValue("--default-font-family").trim()
    : "";
  return customProp || null;
}

export class DomTextMeasurer implements TextMeasurer {
  private ctx: CanvasRenderingContext2D | null = null;
  private fontFamily: string;
  private explicitFontFamily: boolean;
  private rootElement: Element | null;
  private resolvedFromDom = false;
  private lastFont = "";
  private cache = new Map<string, MeasuredText>();
  private static readonly MAX_CACHE = 16_384;

  constructor(fontFamily?: string, rootElement?: Element | null) {
    this.explicitFontFamily = Boolean(fontFamily);
    this.rootElement = rootElement ?? null;
    if (typeof document !== "undefined") {
      this.fontFamily = fontFamily ?? readRootDefaultFontFamily() ?? DEFAULT_EDITOR_FONT_FAMILY;
      if (!this.explicitFontFamily) {
        this.syncFontFamilyFromDom();
      }
      const canvas = document.createElement("canvas");
      this.ctx = canvas.getContext("2d");
    } else {
      this.fontFamily = fontFamily ?? "sans-serif";
    }
  }

  private syncFontFamilyFromDom(): void {
    if (this.explicitFontFamily || this.resolvedFromDom || typeof document === "undefined") return;
    const fontHost = this.rootElement ?? document.querySelector(".lm-editor-theme");
    if (!fontHost) return;
    const computed = window.getComputedStyle(fontHost).fontFamily;
    this.resolvedFromDom = true;
    if (computed && computed.length > 0 && computed !== this.fontFamily) {
      const normalizedChanged =
        normalizeFontFamilyStack(computed) !== normalizeFontFamilyStack(this.fontFamily);
      this.fontFamily = computed;
      this.lastFont = "";
      if (normalizedChanged) {
        this.cache.clear();
      }
    }
  }

  measureRichText(
    doc: RichTextDoc,
    opts: TextMeasureOptions,
  ): MeasuredText {
    return this.measurePlainText(richTextToPlainText(doc), opts);
  }

  measurePlainText(
    text: string,
    opts: TextMeasureOptions,
  ): MeasuredText {
    if (!opts.fontFamily && !this.resolvedFromDom) {
      this.syncFontFamilyFromDom();
    }
    const maxW = Math.max(40, opts.maxWidth);
    const font = `${opts.fontWeight} ${opts.fontSize}px ${opts.fontFamily ?? this.fontFamily}`;
    const cacheable = text.length <= 512;
    const key = cacheable ? `${font}\0${maxW}\0${text}` : "";
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit) {
        // Refresh LRU recency so hot canvas labels are never evicted during zoom/pan sweeps.
        this.cache.delete(key);
        this.cache.set(key, hit);
        return hit;
      }
    }

    if (this.ctx && this.lastFont !== font) {
      this.ctx.font = font;
      this.lastFont = font;
    }

    const ctx = this.ctx;
    const fontSize = opts.fontSize;
    const fontWeight = opts.fontWeight;
    const measureStr = (s: string) => {
      if (ctx) return ctx.measureText(s).width * 1.04;
      return estimateDomFallbackWidth(s, fontSize, fontWeight);
    };

    // Fast path for short single-line strings without newlines (common case for mindmap titles/labels)
    let finalLines: string[];
    let maxLineWidth = 24;
    if (text.length === 0) {
      finalLines = [""];
    } else if (!text.includes("\n")) {
      const singleW = measureStr(text);
      if (singleW <= maxW) {
        finalLines = [text];
        if (singleW > maxLineWidth) maxLineWidth = singleW;
      } else {
        finalLines = wrapTextLines(text, maxW, measureStr);
        for (let i = 0; i < finalLines.length; i++) {
          const w = measureStr(finalLines[i]);
          if (w > maxLineWidth) maxLineWidth = w;
        }
      }
    } else {
      finalLines = wrapTextLines(text, maxW, measureStr);
      for (let i = 0; i < finalLines.length; i++) {
        const w = measureStr(finalLines[i]);
        if (w > maxLineWidth) maxLineWidth = w;
      }
    }
    const width = Math.min(maxW, maxLineWidth);
    const lineHeight = Math.round(fontSize * 1.42);
    const height = Math.max(lineHeight, finalLines.length * lineHeight);
    const result: MeasuredText = { width: Math.ceil(width) + 4, height: Math.ceil(height), lines: finalLines };
    if (cacheable) {
      if (this.cache.size >= DomTextMeasurer.MAX_CACHE) {
        const firstKey = this.cache.keys().next().value;
        if (firstKey !== undefined) this.cache.delete(firstKey);
      }
      this.cache.set(key, result);
    }
    return result;
  }
}
