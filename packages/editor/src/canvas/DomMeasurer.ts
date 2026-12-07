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

export class DomTextMeasurer implements TextMeasurer {
  private ctx: CanvasRenderingContext2D | null = null;
  private fontFamily: string;
  private lastFont = "";
  private cache = new Map<string, MeasuredText>();
  private static readonly MAX_CACHE = 4096;

  constructor(fontFamily?: string, rootElement?: Element | null) {
    if (typeof document !== "undefined") {
      if (fontFamily) {
        this.fontFamily = fontFamily;
      } else {
        const fontHost = rootElement ?? document.querySelector(".lm-editor-theme");
        const computed = fontHost ? window.getComputedStyle(fontHost).fontFamily : "";
        this.fontFamily = computed && computed.length > 0 ? computed : DEFAULT_EDITOR_FONT_FAMILY;
      }
      const canvas = document.createElement("canvas");
      this.ctx = canvas.getContext("2d");
    } else {
      this.fontFamily = fontFamily ?? "sans-serif";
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
    const maxW = Math.max(40, opts.maxWidth);
    const font = `${opts.fontWeight} ${opts.fontSize}px ${opts.fontFamily ?? this.fontFamily}`;
    const cacheable = text.length <= 512;
    const key = cacheable ? `${font}\0${maxW}\0${text}` : "";
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit) return hit;
    }

    if (this.ctx && this.lastFont !== font) {
      this.ctx.font = font;
      this.lastFont = font;
    }

    const measureStr = (s: string) => {
      if (this.ctx) return this.ctx.measureText(s).width * 1.04;
      return s.length * opts.fontSize * 0.78;
    };

    const finalLines = wrapTextLines(text, maxW, measureStr);
    const width = Math.min(maxW, Math.max(24, ...finalLines.map(measureStr)));
    const lineHeight = Math.round(opts.fontSize * 1.42);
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
