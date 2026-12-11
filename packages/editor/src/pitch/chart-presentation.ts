import { projectPitchChart, type Locale, type PitchChartInput, type PitchChartProjection, type PitchSlideV2 } from "@loomind/core";
import { getEditorMessages } from "../i18n.js";

export function chartStatusText(projection: PitchChartProjection, locale: Locale): string | undefined {
  const messages = getEditorMessages(locale).pitch.chart;
  if (projection.status === "unavailable-range") return messages.unavailableRange;
  if (projection.status === "incomplete") {
    const reasons = {
      "missing-kind": messages.missingKind, "missing-categories": messages.missingCategories,
      "missing-series": messages.missingSeries, "blank-label": messages.blankLabel,
      "value-count": messages.valueCount, "non-finite": messages.nonFinite,
    };
    return `${messages.incomplete}: ${reasons[projection.reason]}`;
  }
  const notices = {
    "negative-doughnut": messages.negativeDoughnut,
    "multiple-series-doughnut": messages.multipleSeriesDoughnut,
    "negative-multiple-series-doughnut": messages.negativeMultipleSeriesDoughnut,
  };
  return projection.notice ? notices[projection.notice] : undefined;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Chart-only width guard; exact browser/native bounds remain delivery checks. */
export function chartTextWidth(text: string, fontSize = 13): number {
  let em = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (/\s/u.test(segment)) em += 0.38;
    else if (/^[ilI.,:;'!|]$/u.test(segment)) em += 0.42;
    else if (/^[MWmw@%&]$/u.test(segment)) em += 1.12;
    else if (/^[A-Z]$/u.test(segment)) em += 0.85;
    else if (/^[a-z0-9+\-/$€£¥]$/u.test(segment)) em += 0.72;
    else em += 1.12;
  }
  return em * fontSize;
}

export function fitChartLabel(text: string, width: number, fontSize = 13): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (chartTextWidth(clean, fontSize) <= width) return clean;
  let result = "";
  for (const { segment } of graphemes.segment(clean)) {
    if (chartTextWidth(result + segment + "…", fontSize) > width) break;
    result += segment;
  }
  return result.trimEnd() + "…";
}

/** Distinct source keys and suffixes survive long shared prefixes. */
export function fitChartName(text: string, width: number, fontSize: number, sourceIndex: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (chartTextWidth(clean, fontSize) <= width) return clean;
  const key = `${sourceIndex + 1} · `;
  const budget = width - chartTextWidth(key + "…", fontSize);
  if (budget <= fontSize) return String(sourceIndex + 1);
  const parts = [...graphemes.segment(clean)].map(part => part.segment);
  let head = "", tail = "";
  while (parts.length && chartTextWidth(head + parts[0], fontSize) <= budget * 0.4) head += parts.shift();
  while (parts.length && chartTextWidth(parts[parts.length - 1] + tail, fontSize) <= budget * 0.6) tail = parts.pop()! + tail;
  return `${key}${head.trimEnd()}…${tail.trimStart()}`;
}

/** Localized delivery text; raw names and values are never parsed or abbreviated. */
export function describeChartForDelivery(input: PitchChartInput, projection: PitchChartProjection, locale: Locale): string {
  const messages = getEditorMessages(locale).pitch.chart;
  const lines = [`${messages.kind}: ${input.chartType ? messages[input.chartType] : messages.notProvided}`];
  if (projection.status === "ready" && projection.renderType !== input.chartType) lines.push(`${messages.displayedAs}: ${messages[projection.renderType]}`);
  const status = chartStatusText(projection, locale);
  if (status) lines.push(status);
  if (input.unit !== undefined) lines.push(`${messages.unit}: ${input.unit}`);
  if (input.sampleNote !== undefined) lines.push(`${messages.sample}: ${input.sampleNote}`);
  const categories = input.categories ?? [], series = input.series ?? [];
  if (!categories.length) lines.push(messages.missingCategories);
  if (!series.length) lines.push(messages.missingSeries);
  categories.forEach((category, index) => {
    lines.push(`${messages.category} ${index + 1}: ${category}`);
    series.forEach((item, seriesIndex) => lines.push(`  ${messages.series} ${seriesIndex + 1} (${item.name}): ${index < item.values.length ? String(item.values[index]) : messages.missingValue}`));
  });
  series.forEach((item, seriesIndex) => {
    if (!categories.length || item.values.length > categories.length) lines.push(`${messages.series} ${seriesIndex + 1}: ${item.name}`);
    item.values.slice(categories.length).forEach((number, index) => lines.push(`  ${messages.extraValue} ${categories.length + index + 1}: ${String(number)}`));
  });
  return lines.join("\n");
}

export function wrapChartText(text: string, width: number, fontSize = 13, maxLines = 2): string[] {
  const parts = [...graphemes.segment(text.replace(/\s+/gu, " ").trim())].map(part => part.segment);
  const lines: string[] = [];
  while (parts.length && lines.length < maxLines) {
    while (parts[0] === " ") parts.shift();
    if (!parts.length) break;
    if (lines.length === maxLines - 1) { lines.push(fitChartLabel(parts.join(""), width, fontSize)); break; }
    let line = "";
    while (parts.length && chartTextWidth(line + parts[0], fontSize) <= width) line += parts.shift();
    if (!line && parts.length) line = parts.shift()!;
    if (parts.length && parts[0] !== " " && !line.endsWith(" ")) {
      const boundary = line.lastIndexOf(" ");
      const fragment = line.slice(boundary + 1);
      const word = fragment + parts.join("").split(" ", 1)[0];
      // Move a word intact when it fits; long unspaced text keeps grapheme fallback.
      if (boundary > 0 && chartTextWidth(word, fontSize) <= width) {
        parts.unshift(...[...graphemes.segment(fragment)].map(part => part.segment));
        line = line.slice(0, boundary);
      }
    }
    lines.push(line.trim());
  }
  return lines;
}

export function chartShowsValues(projection: Extract<PitchChartProjection, { status: "ready" }>): boolean {
  // Dense charts retain all marks; complete readable values live in Notes.
  return projection.categories.length * projection.series.length <= 12 &&
    (projection.renderType !== "line" || projection.series.length === 1);
}

export interface ChartDataSection { blockId: string; description: string }

/** Ephemeral detail, deliberately outside persisted/capped speaker-note fields. */
export function getSlideChartData(slide: PitchSlideV2, locale: Locale): ChartDataSection[] {
  return slide.blocks.filter(block => block.kind === "visual-media" && block.mediaKind === "chart").map(block => {
    if (block.kind !== "visual-media") throw new Error("Expected chart block");
    const projection = projectPitchChart(block);
    return { blockId: block.id, description: [describeChartForDelivery(block, projection, locale),
      block.caption?.text, ...(block.caption?.sourceRefs ?? []).map(ref => `${ref.topicId}${ref.locator ? ` — ${ref.locator}` : ""}`),
    ].filter(Boolean).join("\n") };
  });
}
