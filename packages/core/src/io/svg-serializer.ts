import { artworkNotices } from "../generated/illustrations/metadata.js";
import { LayoutEngine } from "../layout/engine.js";
import { EDGE_LABEL_LINE_HEIGHT, measureEdgeLabel } from "../layout/edge-label.js";
import { HeadlessTextMeasurer, type TextMeasurer } from "../layout/measurer.js";
import {
  CALLOUT_MAX_TEXT_WIDTH,
  isSingleLineTitle,
  isTopicContentCentered,
} from "../layout/box-anatomy.js";
import { buildTopicShapePath } from "../layout/svg-paths.js";
import type { MindmapLayoutResult } from "../layout/types.js";
import {
  applyThemePatch,
  richTextToPlainText,
  type MindmapDocument,
  type MindmapTopic,
} from "../model/document.js";
import { collectAllTopics } from "../model/invariants.js";
import { isSafeExternalAssetUrl, sanitizeSafeHref } from "../model/svg-safety.js";
import { getThemePalette } from "../theme/palettes.js";
import { getThemePaper } from "../theme/paper.js";
import { isFluentIllustration } from "../theme/illustration-data.js";
import { getThemeIllustration } from "../theme/illustrations.js";
import { hex8ToCss } from "../theme/tokens.js";

const STICKER_EMOJI_BY_ID = new Map<string, string>([
  ["rocket", "🚀"],
  ["lightbulb", "💡"],
  ["target", "🎯"],
  ["fire", "🔥"],
  ["trophy", "🏆"],
  ["chart", "📈"],
  ["brain", "🧠"],
  ["sparkles", "✨"],
  ["gear", "⚙️"],
  ["shield", "🛡️"],
  ["book", "📚"],
  ["clock", "⏱️"],
]);

function formatLatexForVector(latex: string): string {
  const replacements: Array<[RegExp, string]> = [
    [/\\alpha(?![A-Za-z])/g, "α"], [/\\beta(?![A-Za-z])/g, "β"], [/\\gamma(?![A-Za-z])/g, "γ"], [/\\delta(?![A-Za-z])/g, "δ"],
    [/\\Delta(?![A-Za-z])/g, "Δ"], [/\\theta(?![A-Za-z])/g, "θ"], [/\\lambda(?![A-Za-z])/g, "λ"], [/\\mu(?![A-Za-z])/g, "μ"],
    [/\\pi(?![A-Za-z])/g, "π"], [/\\sigma(?![A-Za-z])/g, "σ"], [/\\Sigma(?![A-Za-z])/g, "Σ"], [/\\omega(?![A-Za-z])/g, "ω"],
    [/\\Omega(?![A-Za-z])/g, "Ω"], [/\\infty(?![A-Za-z])/g, "∞"], [/\\sum(?![A-Za-z])/g, "∑"], [/\\prod(?![A-Za-z])/g, "∏"],
    [/\\int(?![A-Za-z])/g, "∫"], [/\\sqrt(?![A-Za-z])/g, "√"], [/\\pm(?![A-Za-z])/g, "±"], [/\\times(?![A-Za-z])/g, "×"],
    [/\\cdot(?![A-Za-z])/g, "·"], [/\\div(?![A-Za-z])/g, "÷"], [/\\leq?(?![A-Za-z])/g, "≤"], [/\\geq?(?![A-Za-z])/g, "≥"],
    [/\\neq?(?![A-Za-z])/g, "≠"], [/\\approx(?![A-Za-z])/g, "≈"], [/\\(?:rightarrow|to)(?![A-Za-z])/g, "→"],
    [/\\leftarrow(?![A-Za-z])/g, "←"], [/\\Rightarrow(?![A-Za-z])/g, "⇒"], [/\\in(?![A-Za-z])/g, "∈"], [/\\forall(?![A-Za-z])/g, "∀"],
    [/\\exists(?![A-Za-z])/g, "∃"], [/\\partial(?![A-Za-z])/g, "∂"],
  ];
  let out = latex.trim();
  // Convert simple \frac{a}{b} into (a)/(b) for crisp readable vector typography
  out = out.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
  for (const [pattern, sym] of replacements) {
    out = out.replace(pattern, sym);
  }
  return out;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function textBlock(lines: string[], x: number, y: number, fontSize: number, attributes: string): string {
  const lineHeight = Math.round(fontSize * 1.42);
  return `<text x="${x}" y="${y + fontSize}" font-size="${fontSize}" ${attributes}>` +
    lines.map((line, index) => `<tspan x="${x}" dy="${index ? lineHeight : 0}">${escapeXml(line)}</tspan>`).join("") + `</text>`;
}

function richTextHasMarks(topic: MindmapTopic): boolean {
  return topic.title.content.some((p) => p.content?.some((run) => Boolean(run.marks?.length)));
}

function formatRunAttrs(marks: NonNullable<NonNullable<MindmapTopic["title"]["content"][number]["content"]>[number]["marks"]>): { attrs: string[]; href?: string } {
  const attrs: string[] = [];
  const decorations: string[] = [];
  let href: string | undefined;
  let hasExplicitColor = false;
  for (const m of marks) {
    if (m.type === "bold") attrs.push('font-weight="700"');
    else if (m.type === "italic") attrs.push('font-style="italic"');
    else if (m.type === "strike") decorations.push("line-through");
    else if (m.type === "code") attrs.push('font-family="monospace"');
    else if (m.type === "textStyle" && m.attrs?.color) {
      hasExplicitColor = true;
      attrs.push(`fill="${hex8ToCss(m.attrs.color)}"`);
    } else if (m.type === "link") {
      decorations.push("underline");
      const safe = sanitizeSafeHref(m.attrs?.href);
      if (safe) href = safe;
    }
  }
  if (decorations.length > 0) {
    attrs.push(`text-decoration="${Array.from(new Set(decorations)).join(" ")}"`);
  }
  if (href && !hasExplicitColor) {
    attrs.push('fill="#2563EB"');
  }
  return { attrs, ...(href ? { href } : {}) };
}

function richTextBlock(
  topic: MindmapTopic,
  measurer: TextMeasurer,
  measureOpts: { fontSize: number; fontWeight: number; fontFamily?: string; maxWidth: number },
  x: number,
  y: number,
  attributes: string,
): string {
  const lineHeight = Math.round(measureOpts.fontSize * 1.42);
  const renderedLines: string[] = [];

  for (const p of topic.title.content) {
    const runs = p.content ?? [];
    const plain = runs.map((r) => r.text).join("");
    if (!plain) {
      renderedLines.push(" ");
      continue;
    }
    const wrapped = measurer.measurePlainText(plain, measureOpts).lines;
    const segments: Array<{ start: number; end: number; attrs: string[]; href?: string }> = [];
    let offset = 0;
    for (const run of runs) {
      const formatted = run.marks?.length ? formatRunAttrs(run.marks) : { attrs: [] };
      segments.push({ start: offset, end: offset + run.text.length, attrs: formatted.attrs, href: formatted.href });
      offset += run.text.length;
    }

    let cursor = 0;
    for (const line of wrapped) {
      if (!line) {
        renderedLines.push(" ");
        continue;
      }
      while (cursor < plain.length && plain[cursor] === " " && !line.startsWith(" ")) cursor += 1;
      const found = plain.indexOf(line, cursor);
      const lineStart = found >= 0 ? found : cursor;
      const lineEnd = lineStart + line.length;
      cursor = lineEnd;

      const parts: string[] = [];
      for (const seg of segments) {
        if (seg.end <= lineStart || seg.start >= lineEnd) continue;
        const slice = plain.slice(Math.max(seg.start, lineStart), Math.min(seg.end, lineEnd));
        if (!slice) continue;
        const inner = seg.attrs.length ? `<tspan ${seg.attrs.join(" ")}>${escapeXml(slice)}</tspan>` : escapeXml(slice);
        parts.push(seg.href ? `<a href="${escapeXml(seg.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : inner);
      }
      renderedLines.push(parts.join("") || escapeXml(line));
    }
  }

  return `<text x="${x}" y="${y + measureOpts.fontSize}" font-size="${measureOpts.fontSize}" ${attributes}>` +
    renderedLines.map((line, idx) => `<tspan x="${x}" dy="${idx ? lineHeight : 0}">${line}</tspan>`).join("") +
    `</text>`;
}

export interface SvgExternalImagePlacement {
  topicId: string;
  resourceId: string;
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  viewBox: { x: number; y: number; width: number; height: number };
}

function thumbnailImage(
  doc: MindmapDocument,
  topic: MindmapTopic,
  refs: Map<string, string>,
  svg: string[],
  externalImages: "embed" | "omit",
) {
  const image = topic.image;
  const asset = image && doc.assets[image.resourceId];
  if (!image || !asset) return;
  const top = image.pos === "top";
  const scale = Math.min(1, Math.min(image.width, top ? 220 : 160) / asset.width, Math.min(image.height, top ? 140 : 120) / asset.height);
  const width = asset.width * scale;
  const height = asset.height * scale;

  if (asset.dataBase64) {
    const href = `data:${asset.mimeType};base64,${escapeXml(asset.dataBase64)}`;
    let ref = refs.get(image.resourceId);
    if (!ref) {
      ref = `thumbnail-image-${refs.size}`;
      refs.set(image.resourceId, ref);
      svg.push(`<defs><symbol id="${ref}" viewBox="0 0 ${asset.width} ${asset.height}"><image width="${asset.width}" height="${asset.height}" href="${href}" /></symbol></defs>`);
    }
    return { ref, pos: image.pos, width, height };
  }

  const externalUrl = asset.externalUrl && isSafeExternalAssetUrl(asset.externalUrl) ? asset.externalUrl : null;
  if (!externalUrl) return;
  if (externalImages === "omit") {
    return {
      ref: null as string | null,
      externalSrc: externalUrl,
      resourceId: image.resourceId,
      pos: image.pos,
      width,
      height,
    };
  }
  let ref = refs.get(image.resourceId);
  if (!ref) {
    ref = `thumbnail-image-${refs.size}`;
    refs.set(image.resourceId, ref);
    svg.push(`<defs><symbol id="${ref}" viewBox="0 0 ${asset.width} ${asset.height}"><image width="${asset.width}" height="${asset.height}" href="${escapeXml(externalUrl)}" /></symbol></defs>`);
  }
  return { ref, pos: image.pos, width, height };
}

export function getSvgViewBox(bounds: MindmapLayoutResult["bounds"], padding = 48) {
  return {
    x: Math.floor(bounds.x - padding), y: Math.floor(bounds.y - padding),
    width: Math.ceil(bounds.width + padding * 2), height: Math.ceil(bounds.height + padding * 2),
  };
}

/**
 * Pure vector SVG serializer with ZERO <foreignObject>.
 * All text is emitted as native <text>/<tspan> elements so svg2pdf.js produces
 * crisp, searchable, selectable vector PDFs.
 */
export function serializeToSvg(doc: MindmapDocument, opts?: {
  sheetId?: string;
  layout?: MindmapLayoutResult;
  transparentBg?: boolean;
  padding?: number;
  appearance?: "light" | "dark";
  measurer?: TextMeasurer;
  thumbnailSize?: { width: number; height: number };
  embedImages?: boolean;
  /**
   * Controls how `externalUrl`-only assets (empty `dataBase64`) are serialized.
   * - `"embed"` (default): emit `<image href="...">` directly into the SVG.
   * - `"omit"`: omit `<image href="...">` (browsers block external subresources inside
   *   `<img src="...svg">` and paint broken-image icons), while preserving topic box
   *   spacing and reporting exact placement coordinates via `onExternalImage`.
   */
  externalImages?: "embed" | "omit";
  onExternalImage?: (placement: SvgExternalImagePlacement) => void;
}): string {
  const sheet =
    doc.sheets.find((s) => s.id === (opts?.sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const measurer = opts?.measurer ?? new HeadlessTextMeasurer();
  const layout = opts?.layout ?? new LayoutEngine(measurer).compute(doc, sheet.id, { appearance: opts?.appearance });
  const theme = applyThemePatch(doc.theme, sheet.theme);
  const palette = getThemePalette(theme, opts?.appearance);
  const topicMap = collectAllTopics(sheet);
  const imageRefs = new Map<string, string>();
  const illustrationRefs = new Map<string, string>();
  let hasArtworkNotices = false;

  const { x: vx, y: vy, width: vw, height: vh } = getSvgViewBox(layout.bounds, opts?.padding);
  const minStroke = opts?.thumbnailSize ? 0.8 * Math.max(vw / Math.max(1, opts.thumbnailSize.width), vh / Math.max(1, opts.thumbnailSize.height)) : 0;
  const strokeWidth = (width: number) => width > 0 ? Math.max(width, minStroke) : 0;

  const lines: string[] = [];
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="${vx} ${vy} ${vw} ${vh}">`,
  );

  if (!opts?.transparentBg) {
    lines.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${hex8ToCss(palette.canvasBg)}" />`);
    const paper = getThemePaper(theme);
    if (paper) {
      lines.push(`<defs><pattern id="theme-paper" width="${paper.width}" height="${paper.height}" patternUnits="userSpaceOnUse">${paper.body}</pattern></defs>`);
      lines.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="url(#theme-paper)" />`);
    }
  }
  if (Array.from(layout.nodes.values()).some((node) => node.fillPattern === "hachure")) {
    lines.push('<defs><pattern id="topic-hachure" width="13" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M 0 0 V 13" stroke="white" stroke-opacity="0.38" stroke-width="2"/></pattern></defs>');
  }

  // Boundaries
  for (const b of layout.boundaries) {
    lines.push(
      `<path d="${b.svgPath}" fill="${hex8ToCss(b.fillColor)}" stroke="${hex8ToCss(b.strokeColor)}" stroke-width="1.6" stroke-dasharray="6 4" />`,
    );
    if (b.badgeBox && b.title) {
      lines.push(
        `<rect x="${b.badgeBox.x}" y="${b.badgeBox.y}" width="${b.badgeBox.width}" height="${b.badgeBox.height}" rx="6" fill="${hex8ToCss(b.badgeColor)}" />`,
      );
      lines.push(
        `<text x="${b.badgeBox.x + b.badgeBox.width / 2}" y="${b.badgeBox.y + 15}" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="600" fill="#FFFFFF">${escapeXml(b.title)}</text>`,
      );
    }
  }

  // Edges
  for (const e of layout.edges) {
    if (e.fillPath) {
      const outline = minStroke > 1 && e.strokeWidth > 0 ? ` stroke="${hex8ToCss(e.color)}" stroke-width="${minStroke * 0.5}" stroke-linejoin="round"` : "";
      lines.push(`<path d="${e.fillPath}" fill="${hex8ToCss(e.color)}"${outline} />`);
    } else {
      lines.push(
        `<path d="${e.svgPath}" fill="none" stroke="${hex8ToCss(e.color)}" stroke-width="${strokeWidth(e.strokeWidth)}" stroke-linecap="round" stroke-linejoin="round" />`,
      );
    }
  }

  // Edge label pills drawn in a dedicated second pass after all edge strokes so later sibling
  // edge paths never draw on top of earlier label pills.
  if (!opts?.thumbnailSize) {
    const labelTextCss = hex8ToCss(palette.textPrimary);
    const labelBgCss = hex8ToCss(palette.canvasBg);
    for (const e of layout.edges) {
      if (!e.label || (!e.labelBox && !e.labelPos)) continue;
      const measuredEdge = e.labelBox && e.labelLines?.length ? null : measureEdgeLabel(e.label, measurer);
      const box = e.labelBox ?? {
        x: e.labelPos!.x - measuredEdge!.width / 2,
        y: e.labelPos!.y - measuredEdge!.height / 2,
        width: measuredEdge!.width,
        height: measuredEdge!.height,
      };
      const labelLines = e.labelLines?.length ? e.labelLines : (measuredEdge?.lines ?? [e.label]);
      const cx = e.labelPos ? e.labelPos.x : box.x + box.width / 2;
      const cy = e.labelPos ? e.labelPos.y : box.y + box.height / 2;
      const colorCss = hex8ToCss(e.color);
      lines.push(
        `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="5" fill="${labelBgCss}" stroke="${colorCss}" stroke-width="1" />`,
      );
      if (labelLines.length <= 1) {
        lines.push(
          `<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="600" fill="${labelTextCss}">${escapeXml(labelLines[0] ?? e.label)}</text>`,
        );
      } else {
        const firstBaselineY =
          cy - ((labelLines.length - 1) * EDGE_LABEL_LINE_HEIGHT) / 2 + 3.5;
        lines.push(
          `<text x="${cx}" y="${firstBaselineY}" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="600" fill="${labelTextCss}">` +
            labelLines
              .map(
                (line, idx) =>
                  `<tspan x="${cx}" dy="${idx === 0 ? 0 : EDGE_LABEL_LINE_HEIGHT}">${escapeXml(line)}</tspan>`,
              )
              .join("") +
            `</text>`,
        );
      }
    }
  }

  // Tree-table column headers and aligned property cells (when present)
  if (layout.tableHeaders?.length && !opts?.thumbnailSize) {
    const hdrTextCss = hex8ToCss(palette.textPrimary);
    for (const h of layout.tableHeaders) {
      lines.push(
        `<text x="${h.box.x + 12}" y="${h.box.y + h.box.height / 2 + 4}" font-family="sans-serif" font-size="11" font-weight="600" fill="${hdrTextCss}">${escapeXml(h.label)}</text>`,
      );
    }
  }
  if (layout.tableCells?.length && !opts?.thumbnailSize) {
    const cellTextCss = hex8ToCss(palette.textPrimary);
    for (const c of layout.tableCells) {
      if (!c.value) continue;
      lines.push(
        `<text x="${c.box.x + 12}" y="${c.box.y + c.box.height / 2 + 4}" font-family="sans-serif" font-size="11" fill="${cellTextCss}" fill-opacity="0.88">${escapeXml(c.value)}</text>`,
      );
    }
  }

  // Summaries
  for (const s of layout.summaries) {
    lines.push(
      `<path d="${s.bracePath}" fill="none" stroke="${hex8ToCss(s.color)}" stroke-width="2" stroke-linecap="round" />`,
    );
  }

  // Relationships
  const relColors = Array.from(new Set(layout.relationships.map((r) => hex8ToCss(r.color))));
  if (relColors.length > 0) {
    lines.push("<defs>");
    relColors.forEach((css, idx) => {
      lines.push(
        `<marker id="rel-arrow-${idx}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="${css}" /></marker>`,
      );
    });
    lines.push("</defs>");
  }
  for (const r of layout.relationships) {
    const colorCss = hex8ToCss(r.color);
    const dash = r.dash === "dashed" ? ` stroke-dasharray="6 4"` : r.dash === "dotted" ? ` stroke-dasharray="2 4"` : "";
    const arrowIdx = relColors.indexOf(colorCss);
    const arrowMode = r.arrow ?? "end";
    const markerAttrs =
      arrowMode === "none"
        ? ""
        : arrowMode === "both"
          ? ` marker-start="url(#rel-arrow-${arrowIdx})" marker-end="url(#rel-arrow-${arrowIdx})"`
          : ` marker-end="url(#rel-arrow-${arrowIdx})"`;
    lines.push(
      `<path d="${r.svgPath}" fill="none" stroke="${colorCss}" stroke-width="${r.strokeWidth}"${dash}${markerAttrs} />`,
    );
    const relLabelText =
      r.semanticKind && r.title
        ? `${r.semanticKind} · ${r.title}`
        : r.title || r.semanticKind || "";
    if (r.labelPos && relLabelText) {
      const measuredRel = measurer.measurePlainText(relLabelText, {
        fontSize: 10.5,
        fontWeight: 500,
        maxWidth: 260,
      });
      const pillW = Math.max(44, Math.ceil(measuredRel.width) + 16);
      const relBg = palette.isDark ? "#0F172A" : "#FFFFFF";
      const relText = palette.isDark ? "#E2E8F0" : "#0F172A";
      lines.push(
        `<rect x="${r.labelPos.x - pillW / 2}" y="${r.labelPos.y - 10}" width="${pillW}" height="20" rx="6" fill="${relBg}" fill-opacity="0.92" stroke="${colorCss}" stroke-opacity="0.65" stroke-width="1" />`,
      );
      lines.push(
        `<text x="${r.labelPos.x}" y="${r.labelPos.y + 3.5}" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="${relText}">${escapeXml(relLabelText)}</text>`,
      );
    }
  }

  // Topics (pure SVG rect/line + <text>/<tspan>)
  for (const [id, node] of layout.nodes) {
    const topic: MindmapTopic | undefined = topicMap.get(id);
    if (!topic) continue;
    const b = node.contentBox;
    const fillCss = node.underlineMode ? "none" : hex8ToCss(node.fillColor);
    const strokeCss = hex8ToCss(node.strokeColor);
    const textCss = hex8ToCss(node.textColor);

    if (topic.callout && node.calloutBox) {
      const cb = node.calloutBox;
      const coStyle = topic.callout.style;
      const coFill = coStyle?.fillColor ? hex8ToCss(coStyle.fillColor) : "#FEF3C7";
      const coStroke = coStyle?.strokeColor ? hex8ToCss(coStyle.strokeColor) : "#FCD34D";
      const coText = coStyle?.textColor ? hex8ToCss(coStyle.textColor) : "#78350F";
      const coStrokeWidth = coStyle?.strokeWidth ?? 1;
      const coPlain = richTextToPlainText(topic.callout.title);
      const coMeasured = measurer.measurePlainText(coPlain, {
        fontSize: 12,
        fontWeight: 500,
        maxWidth: Math.min(CALLOUT_MAX_TEXT_WIDTH, Math.max(40, cb.width - 16)),
      });
      const coLines = coMeasured.lines.length > 0 ? coMeasured.lines : [coPlain];
      const coLineHeight = Math.round(12 * 1.42);
      const coTextStartY = cb.y + (cb.height - coLines.length * coLineHeight) / 2 + 12;
      lines.push(
        `<rect x="${cb.x}" y="${cb.y}" width="${cb.width}" height="${cb.height}" rx="8" fill="${coFill}" stroke="${coStroke}" stroke-width="${coStrokeWidth}" />`,
      );
      if (coLines.length <= 1) {
        lines.push(
          `<text x="${cb.x + cb.width / 2}" y="${cb.y + cb.height / 2 + 4}" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="500" fill="${coText}">${escapeXml(coLines[0] ?? coPlain)}</text>`,
        );
      } else {
        lines.push(
          `<text x="${cb.x + cb.width / 2}" y="${coTextStartY}" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="500" fill="${coText}">` +
            coLines
              .map(
                (line, idx) =>
                  `<tspan x="${cb.x + cb.width / 2}" dy="${idx === 0 ? 0 : coLineHeight}">${escapeXml(line)}</tspan>`,
              )
              .join("") +
            `</text>`,
        );
      }
    }

    const shapePath = buildTopicShapePath(node.shape, b.width, b.height);
    const dashAttr =
      node.strokeDash === "dashed"
        ? ' stroke-dasharray="6 4"'
        : node.strokeDash === "dotted"
          ? ' stroke-dasharray="2 3"'
          : "";
    if (shapePath) {
      lines.push(`<path d="${shapePath}" transform="translate(${b.x} ${b.y})" fill="${fillCss}" stroke="${strokeCss}" stroke-width="${Math.max(1.5, node.strokeWidth)}"${dashAttr} stroke-linejoin="round" />`);
    } else if (node.underlineMode) {
      if (!node.underlineDrawnByEdge) {
        lines.push(
          `<line x1="${b.x}" y1="${b.y + b.height - 1}" x2="${b.x + b.width}" y2="${b.y + b.height - 1}" stroke="${strokeCss}" stroke-width="${strokeWidth(Math.max(1.2, node.strokeWidth))}"${dashAttr} />`,
        );
      }
    } else {
      const rx = Math.min(node.cornerRadius, b.height / 2);
      const sw = node.strokeWidth > 0 ? ` stroke="${strokeCss}" stroke-width="${node.strokeWidth}"${dashAttr}` : "";
      lines.push(
        `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${rx}" fill="${fillCss}"${sw} />`,
      );
      if (node.fillPattern === "hachure") lines.push(`<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${rx}" fill="url(#topic-hachure)" />`);
    }

    const externalImages = opts?.externalImages ?? "embed";
    const image = (opts?.thumbnailSize || opts?.embedImages)
      ? thumbnailImage(doc, topic, imageRefs, lines, externalImages)
      : undefined;
    const hasTaskIcon = Boolean(node.taskSummary || topic.task);
    const taskIconWidth = hasTaskIcon ? 20 : 0;
    const showBadges = !opts?.thumbnailSize;
    const markerCount = showBadges && topic.markers?.length ? topic.markers.length : 0;
    const markersWidth = markerCount > 0 ? markerCount * 16 + 4 : 0;
    const stickerEmoji = showBadges && topic.stickerId
      ? (STICKER_EMOJI_BY_ID.get(topic.stickerId) ?? topic.stickerId.slice(0, 2))
      : undefined;
    const stickerWidth = topic.stickerId ? (showBadges ? 30 : 0) : 0;
    const hasNoteBadge = Boolean(showBadges && topic.note?.text.trim());
    const hasHrefBadge = Boolean(showBadges && topic.href);
    const hasProvenanceBadge = Boolean(showBadges && topic.provenance?.citations?.length);
    const provenanceCountText = hasProvenanceBadge ? String(topic.provenance!.citations!.length) : "";
    const provenancePillW = hasProvenanceBadge ? Math.max(13, provenanceCountText.length * 5.5 + 8) : 0;
    const trailingBadgesWidth =
      (hasNoteBadge ? 16 : 0) + (hasHrefBadge ? 16 : 0) + (hasProvenanceBadge ? provenancePillW + 4 : 0);
    const sideWidth =
      (image && image.pos !== "top" ? image.width + 8 : 0) +
      taskIconWidth +
      markersWidth +
      stickerWidth +
      trailingBadgesWidth;
    const illustration = node.illustration ? getThemeIllustration(node.illustration, node.depth === 0) : undefined;
    const topHeight = illustration ? illustration.height + 8 : image?.pos === "top" ? image.height + 8 : 0;
    const maxWidth = b.width - 2 * node.paddingX;
    const titleMeasureOpts = {
      fontSize: node.fontSize,
      fontWeight: node.fontWeight,
      fontFamily: node.fontFamily,
      maxWidth: isSingleLineTitle(topic) ? Infinity : Math.max(24, maxWidth - sideWidth),
    };
    const title = measurer.measureRichText(topic.title, titleMeasureOpts);
    const subtitle = topic.subtitle ? measurer.measurePlainText(topic.subtitle, { fontSize: 11, fontWeight: 400, maxWidth }) : null;
    const hasLabels = Boolean(topic.labels?.length && !opts?.thumbnailSize);
    const hasProps = Boolean(topic.properties?.length && !opts?.thumbnailSize && !node.propertiesInTable);
    const hasEquation = Boolean(topic.equation?.latex && !opts?.thumbnailSize);
    const labelRows: Array<Array<{ label: string; width: number }>> = [];
    if (hasLabels && topic.labels) {
      const maxLabelLineW = Math.max(80, b.width - node.paddingX * 2);
      let currentRow: Array<{ label: string; width: number }> = [];
      let currentRowW = 0;
      for (const label of topic.labels) {
        const measured = measurer.measurePlainText(label, { fontSize: 10, fontWeight: 500, maxWidth: maxLabelLineW });
        const lw = Math.min(maxLabelLineW, Math.max(24, measured.width + 12));
        if (currentRow.length > 0 && currentRowW + 4 + lw > maxLabelLineW) {
          labelRows.push(currentRow);
          currentRow = [{ label, width: lw }];
          currentRowW = lw;
        } else {
          currentRow.push({ label, width: lw });
          currentRowW = currentRowW === 0 ? lw : currentRowW + 4 + lw;
        }
      }
      if (currentRow.length > 0) labelRows.push(currentRow);
    }
    const labelsHeight = labelRows.length > 0 ? labelRows.length * 16 + (labelRows.length - 1) * 4 + 4 : 0;
    const propRows: Array<Array<{ text: string; width: number }>> = [];
    if (hasProps && topic.properties) {
      const maxPropLineW = Math.max(100, b.width - node.paddingX * 2);
      let currentRow: Array<{ text: string; width: number }> = [];
      let currentRowW = 0;
      for (const prop of topic.properties) {
        const text = prop.value ? `${prop.key}: ${prop.value}` : prop.key;
        const measured = measurer.measurePlainText(text, { fontSize: 9.5, fontWeight: 500, maxWidth: maxPropLineW });
        const pw = Math.min(maxPropLineW, Math.max(28, measured.width + 10));
        if (currentRow.length > 0 && currentRowW + 4 + pw > maxPropLineW) {
          propRows.push(currentRow);
          currentRow = [{ text, width: pw }];
          currentRowW = pw;
        } else {
          currentRow.push({ text, width: pw });
          currentRowW = currentRowW === 0 ? pw : currentRowW + 4 + pw;
        }
      }
      if (currentRow.length > 0) propRows.push(currentRow);
    }
    const propsHeight = propRows.length > 0 ? propRows.length * 16 + (propRows.length - 1) * 4 + 4 : 0;
    const equationLines = hasEquation && topic.equation
      ? measurer.measurePlainText(formatLatexForVector(topic.equation.latex), {
          fontSize: 10.5,
          fontWeight: 500,
          fontFamily: "serif",
          maxWidth: Math.max(80, b.width - node.paddingX * 2 - 12),
        }).lines
      : [];
    const equationHeight = equationLines.length > 0 ? equationLines.length * 15 + 8 : 0;
    const rowHeight = Math.max(
      title.height,
      image && image.pos !== "top" ? image.height : 0,
      hasTaskIcon ? 16 : 0,
      stickerWidth > 0 ? 24 : 0,
    );
    const totalInnerHeight =
      rowHeight +
      topHeight +
      (subtitle ? subtitle.height + 4 : 0) +
      labelsHeight +
      propsHeight +
      equationHeight;
    const top = b.y + Math.max(node.paddingY / 2, (b.height - totalInnerHeight) / 2);
    const centered = isTopicContentCentered(node);
    const rowX = b.x + (centered ? (b.width - title.width - sideWidth) / 2 : node.paddingX);
    const rowMidY = top + topHeight + rowHeight / 2;
    if (node.illustration && illustration) {
      const key = `${node.illustration}:${illustration.height}`;
      let ref = illustrationRefs.get(key);
      if (!ref) {
        if (!hasArtworkNotices && isFluentIllustration(node.illustration)) {
          lines.push(`<metadata>${escapeXml(artworkNotices)}</metadata>`);
          hasArtworkNotices = true;
        }
        ref = `theme-art-${illustrationRefs.size}`;
        illustrationRefs.set(key, ref);
        lines.push(`<defs><g id="${ref}">${illustration.body}</g></defs>`);
      }
      lines.push(`<use href="#${ref}" x="${b.x + (b.width - illustration.width) / 2}" y="${top}" />`);
    }
    if (image) {
      const imageX =
        image.pos === "top"
          ? b.x + (b.width - image.width) / 2
          : image.pos === "left"
            ? rowX
            : rowX + taskIconWidth + markersWidth + stickerWidth + title.width + trailingBadgesWidth + 8;
      const imageY = image.pos === "top" ? top : top + (rowHeight - image.height) / 2;
      if (image.ref) {
        lines.push(`<use href="#${image.ref}" x="${imageX}" y="${imageY}" width="${image.width}" height="${image.height}" />`);
      } else if (image.externalSrc && opts?.onExternalImage) {
        opts.onExternalImage({
          topicId: topic.id,
          resourceId: image.resourceId,
          src: image.externalSrc,
          x: imageX,
          y: imageY,
          width: image.width,
          height: image.height,
          viewBox: { x: vx, y: vy, width: vw, height: vh },
        });
      }
    }
    const leftOffset = (image?.pos === "left" ? image.width + 8 : 0);
    if (node.taskSummary) {
      const cx = rowX + leftOffset + 8;
      const cy = rowMidY;
      const progress = (node.taskSummary.done / Math.max(1, node.taskSummary.total)) * 37.7;
      lines.push(`<circle cx="${cx}" cy="${cy}" r="6" fill="none" stroke="${textCss}" stroke-opacity="0.25" stroke-width="2" />`);
      lines.push(`<circle cx="${cx}" cy="${cy}" r="6" fill="none" stroke="#10B981" stroke-width="2" stroke-dasharray="${progress.toFixed(1)} 37.7" transform="rotate(-90 ${cx} ${cy})" />`);
    } else if (topic.task) {
      const tx = rowX + leftOffset + 1;
      const ty = rowMidY - 7;
      if (topic.task.status === "done") {
        lines.push(`<rect x="${tx}" y="${ty}" width="14" height="14" rx="3" fill="#10B981" stroke="#10B981" stroke-width="1.2" />`);
        lines.push(`<path d="M ${tx + 3.5} ${ty + 7.2} L ${tx + 6} ${ty + 9.8} L ${tx + 10.5} ${ty + 4.4}" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />`);
      } else if (topic.task.status === "in_progress") {
        lines.push(`<rect x="${tx}" y="${ty}" width="14" height="14" rx="3" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.2" />`);
        lines.push(`<circle cx="${tx + 7}" cy="${ty + 7}" r="3" fill="#F59E0B" />`);
      } else if (topic.task.status === "blocked") {
        lines.push(`<rect x="${tx}" y="${ty}" width="14" height="14" rx="3" fill="#FEE2E2" stroke="#EF4444" stroke-width="1.2" />`);
        lines.push(`<path d="M ${tx + 4} ${ty + 4} L ${tx + 10} ${ty + 10} M ${tx + 10} ${ty + 4} L ${tx + 4} ${ty + 10}" fill="none" stroke="#EF4444" stroke-width="1.5" stroke-linecap="round" />`);
      } else {
        lines.push(`<rect x="${tx}" y="${ty}" width="14" height="14" rx="3" fill="none" stroke="${textCss}" stroke-opacity="0.55" stroke-width="1.2" />`);
      }
    }

    // Marker badges (e.g. priority:1, flag:red)
    if (markerCount > 0 && topic.markers) {
      let mx = rowX + leftOffset + taskIconWidth;
      for (const marker of topic.markers) {
        const [group, val = ""] = marker.split(":");
        const label = group === "priority" ? `P${val}` : (val || group).slice(0, 2).toUpperCase();
        const badgeFill =
          group === "priority" && val === "1"
            ? "#EF4444"
            : group === "priority" && val === "2"
              ? "#F59E0B"
              : group === "flag" && val === "red"
                ? "#EF4444"
                : group === "flag" && val === "green"
                  ? "#10B981"
                  : hex8ToCss(node.accentColor);
        lines.push(
          `<g data-badge="marker"><circle cx="${mx + 7}" cy="${rowMidY}" r="6.5" fill="${badgeFill}" /><text x="${mx + 7}" y="${rowMidY + 3}" text-anchor="middle" font-family="sans-serif" font-size="8" font-weight="700" fill="#FFFFFF">${escapeXml(label)}</text></g>`,
        );
        mx += 16;
      }
    }

    if (stickerWidth > 0 && stickerEmoji) {
      const sx = rowX + leftOffset + taskIconWidth + markersWidth + 12;
      lines.push(
        `<text data-badge="sticker" x="${sx}" y="${rowMidY + 5.5}" text-anchor="middle" font-family="sans-serif" font-size="16" fill="${textCss}">${escapeXml(stickerEmoji)}</text>`,
      );
    }

    const textStartX = rowX + leftOffset + taskIconWidth + markersWidth + stickerWidth;
    const textX = textStartX + (centered ? title.width / 2 : 0);
    const titleAttrs = `text-anchor="${centered ? "middle" : "start"}" font-family="${escapeXml(node.fontFamily ?? "sans-serif")}" font-weight="${node.fontWeight}" fill="${textCss}"`;
    const titleY = top + topHeight + (rowHeight - title.height) / 2;
    if (richTextHasMarks(topic)) {
      lines.push(richTextBlock(topic, measurer, titleMeasureOpts, textX, titleY, titleAttrs));
    } else {
      lines.push(textBlock(title.lines, textX, titleY, node.fontSize, titleAttrs));
    }

    // Trailing compact metadata badges: note, href, provenance citations
    if (trailingBadgesWidth > 0) {
      let bx = textStartX + title.width + 4;
      const by = rowMidY - 6;
      if (hasNoteBadge) {
        lines.push(
          `<g data-badge="note"><rect x="${bx}" y="${by}" width="12" height="12" rx="2.5" fill="${textCss}" fill-opacity="0.12" stroke="${textCss}" stroke-opacity="0.45" stroke-width="0.9" /><path d="M ${bx + 3} ${by + 4} H ${bx + 9} M ${bx + 3} ${by + 6.5} H ${bx + 9} M ${bx + 3} ${by + 9} H ${bx + 7}" stroke="${textCss}" stroke-opacity="0.8" stroke-width="0.9" stroke-linecap="round" /></g>`,
        );
        bx += 16;
      }
      if (hasHrefBadge) {
        lines.push(
          `<g data-badge="href"><circle cx="${bx + 6}" cy="${by + 6}" r="6" fill="${hex8ToCss(node.accentColor)}" fill-opacity="0.18" /><path d="M ${bx + 3.5} ${by + 8.5} L ${bx + 8.5} ${by + 3.5} M ${bx + 5} ${by + 3.5} H ${bx + 8.5} V ${by + 7}" fill="none" stroke="${hex8ToCss(node.accentColor)}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" /></g>`,
        );
        bx += 16;
      }
      if (hasProvenanceBadge && topic.provenance?.citations) {
        const count = topic.provenance.citations.length;
        lines.push(
          `<g data-badge="provenance"><rect x="${bx}" y="${by}" width="${provenancePillW}" height="12" rx="6" fill="#0EA5E9" fill-opacity="0.18" stroke="#0EA5E9" stroke-width="0.9" /><text x="${bx + provenancePillW / 2}" y="${by + 9}" text-anchor="middle" font-family="sans-serif" font-size="8" font-weight="700" fill="#0284C7">${count}</text></g>`,
        );
      }
    }
    let cursorY = top + topHeight + rowHeight;
    if (subtitle) {
      const subtitleX = centered ? b.x + (b.width - subtitle.width) / 2 : rowX;
      lines.push(textBlock(subtitle.lines, subtitleX, cursorY + 4, 11,
        `font-family="sans-serif" fill="${textCss}" fill-opacity="0.75"`));
      cursorY += subtitle.height + 4;
    }
    if (equationLines.length > 0) {
      const pillW = Math.max(60, b.width - node.paddingX * 2);
      const pillH = equationLines.length * 15 + 4;
      const pillX = b.x + (b.width - pillW) / 2;
      const pillY = cursorY + 3;
      lines.push(`<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="5" fill="${textCss}" fill-opacity="0.08" stroke="${textCss}" stroke-opacity="0.18" stroke-width="0.8" />`);
      if (equationLines.length === 1) {
        lines.push(
          `<text x="${pillX + 6}" y="${pillY + 13}" font-family="serif" font-style="italic" font-size="10.5" fill="${textCss}" fill-opacity="0.92">${escapeXml(equationLines[0])}</text>`,
        );
      } else {
        lines.push(
          `<text x="${pillX + 6}" y="${pillY + 13}" font-family="serif" font-style="italic" font-size="10.5" fill="${textCss}" fill-opacity="0.92">` +
          equationLines.map((eqLine, idx) => `<tspan x="${pillX + 6}" dy="${idx ? 15 : 0}">${escapeXml(eqLine)}</tspan>`).join("") +
          `</text>`,
        );
      }
      cursorY += equationHeight;
    }
    if (labelRows.length > 0) {
      const baseX = b.x + node.paddingX;
      let ly = cursorY + 4;
      for (const row of labelRows) {
        let lx = baseX;
        for (const item of row) {
          lines.push(`<rect x="${lx}" y="${ly}" width="${item.width}" height="15" rx="4" fill="${hex8ToCss(node.accentColor)}" fill-opacity="0.16" />`);
          lines.push(`<text x="${lx + item.width / 2}" y="${ly + 11}" text-anchor="middle" font-family="sans-serif" font-size="9.5" fill="${textCss}">${escapeXml(item.label)}</text>`);
          lx += item.width + 4;
        }
        ly += 20;
      }
      cursorY = ly - 4;
    }
    if (propRows.length > 0) {
      const baseX = b.x + node.paddingX;
      let py = cursorY + 4;
      for (const row of propRows) {
        let px = baseX;
        for (const item of row) {
          lines.push(`<rect x="${px}" y="${py}" width="${item.width}" height="15" rx="4" fill="${textCss}" fill-opacity="0.08" stroke="${textCss}" stroke-opacity="0.18" stroke-width="0.7" />`);
          lines.push(`<text x="${px + item.width / 2}" y="${py + 11}" text-anchor="middle" font-family="sans-serif" font-size="9" fill="${textCss}" fill-opacity="0.88">${escapeXml(item.text)}</text>`);
          px += item.width + 4;
        }
        py += 18;
      }
    }
  }

  lines.push(`</svg>`);
  return lines.join("\n");
}
