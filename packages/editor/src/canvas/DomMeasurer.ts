import {
  richTextToPlainText,
  wrapTextLines,
  type MeasuredText,
  type RichTextDoc,
  type TextMeasureOptions,
  type TextMeasurer,
} from "@loomind/core";

export class DomTextMeasurer implements TextMeasurer {
  private ctx: CanvasRenderingContext2D | null = null;
  private fontFamily: string;

  constructor(fontFamily?: string) {
    if (typeof document !== "undefined") {
      const computed = window.getComputedStyle(document.body).fontFamily;
      this.fontFamily =
        fontFamily ??
        (computed && computed.length > 0
          ? computed
          : 'ui-sans-serif, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif');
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

    if (this.ctx) {
      this.ctx.font = `${opts.fontWeight} ${opts.fontSize}px ${opts.fontFamily ?? this.fontFamily}`;
    }

    const measureStr = (s: string) => {
      if (this.ctx) return this.ctx.measureText(s).width * 1.04;
      return s.length * opts.fontSize * 0.78;
    };

    const finalLines = wrapTextLines(text, maxW, measureStr);
    const width = Math.min(maxW, Math.max(24, ...finalLines.map(measureStr)));
    const lineHeight = Math.round(opts.fontSize * 1.42);
    const height = Math.max(lineHeight, finalLines.length * lineHeight);
    return { width: Math.ceil(width) + 4, height: Math.ceil(height), lines: finalLines };
  }
}
