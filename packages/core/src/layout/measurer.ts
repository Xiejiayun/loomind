import { richTextToPlainText, type RichTextDoc } from "../model/document.js";

export interface MeasuredText {
  width: number;
  height: number;
  lines: string[];
}

export interface TextMeasureOptions {
  fontSize: number;
  fontWeight: number;
  maxWidth: number;
  fontFamily?: string;
}

export interface TextMeasurer {
  measureRichText(
    doc: RichTextDoc,
    opts: TextMeasureOptions,
  ): MeasuredText;
  measurePlainText(
    text: string,
    opts: TextMeasureOptions,
  ): MeasuredText;
}

function isWideChar(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x3400 && code <= 0x4dbf)
  );
}

function estimateStringWidth(text: string, fontSize: number, fontWeight: number): number {
  const weightFactor = fontWeight >= 600 ? 1.05 : 1.0;
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isWideChar(code)) {
      w += fontSize * 1.02;
    } else if (text[i] === " ") {
      w += fontSize * 0.32;
    } else {
      w += fontSize * 0.58;
    }
  }
  return w * weightFactor;
}

const WRAP_TOKEN_RE =
  /[\u3000-\u303F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]|\s+|[^\s\u3000-\u303F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF/-]+[/-]?|[/-]/g;

/**
 * Wraps plain text into lines matching CSS `whitespace-pre-wrap break-words`:
 * keeps Latin words intact across line breaks, wraps CJK per character, and
 * falls back to mid-word breaking only when a single token exceeds `maxWidth`.
 */
export function wrapTextLines(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
): string[] {
  const rawLines = (text || " ").split("\n");
  const lines: string[] = [];
  const maxW = Math.max(40, maxWidth);

  for (const raw of rawLines) {
    if (raw.length === 0) {
      lines.push("");
      continue;
    }
    if (!Number.isFinite(maxW) || measureWidth(raw) <= maxW) {
      lines.push(raw);
      continue;
    }

    const tokens = raw.match(WRAP_TOKEN_RE) ?? [raw];
    let current = "";
    for (const token of tokens) {
      const isSpace = /^\s+$/.test(token);
      if (current.length === 0) {
        if (measureWidth(token) <= maxW) {
          current = token;
        } else {
          // Single token wider than maxW: break mid-word like CSS `break-words`.
          let chunk = "";
          for (const ch of token) {
            const next = chunk + ch;
            if (chunk.length > 0 && measureWidth(next) > maxW) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk = next;
            }
          }
          current = chunk;
        }
        continue;
      }

      if (measureWidth(current + token) <= maxW) {
        current += token;
      } else {
        const committed = current.trimEnd();
        lines.push(committed.length > 0 ? committed : current);
        if (isSpace) {
          current = "";
        } else if (measureWidth(token) <= maxW) {
          current = token;
        } else {
          let chunk = "";
          for (const ch of token) {
            const next = chunk + ch;
            if (chunk.length > 0 && measureWidth(next) > maxW) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk = next;
            }
          }
          current = chunk;
        }
      }
    }
    if (current.length > 0) lines.push(current);
  }

  return lines.length > 0 ? lines : [" "];
}

export class HeadlessTextMeasurer implements TextMeasurer {
  private cache = new Map<string, MeasuredText>();
  private static readonly MAX_CACHE = 8192;

  measureRichText(
    doc: RichTextDoc,
    opts: { fontSize: number; fontWeight: number; maxWidth: number },
  ): MeasuredText {
    return this.measurePlainText(richTextToPlainText(doc), opts);
  }

  measurePlainText(
    text: string,
    opts: { fontSize: number; fontWeight: number; maxWidth: number },
  ): MeasuredText {
    const maxW = Math.max(40, opts.maxWidth);
    const cacheable = text.length <= 512;
    const key = cacheable ? `${opts.fontSize}\0${opts.fontWeight}\0${maxW}\0${text}` : "";
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit) {
        // Refresh LRU recency on hit so hot labels/badges never thrash out on huge maps
        this.cache.delete(key);
        this.cache.set(key, hit);
        return hit;
      }
    }
    const measure = (s: string) => estimateStringWidth(s, opts.fontSize, opts.fontWeight);
    const finalLines = wrapTextLines(text, maxW, measure);
    let maxLineW = 24;
    for (let i = 0; i < finalLines.length; i++) {
      const lw = measure(finalLines[i]);
      if (lw > maxLineW) maxLineW = lw;
    }
    const width = Math.min(maxW, maxLineW);
    const lineHeight = Math.round(opts.fontSize * 1.42);
    const height = Math.max(lineHeight, finalLines.length * lineHeight);
    const result: MeasuredText = { width: Math.ceil(width), height: Math.ceil(height), lines: finalLines };
    if (cacheable) {
      if (this.cache.size >= HeadlessTextMeasurer.MAX_CACHE) {
        const firstKey = this.cache.keys().next().value;
        if (firstKey !== undefined) this.cache.delete(firstKey);
      }
      this.cache.set(key, result);
    }
    return result;
  }
}
