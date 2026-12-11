import type { VisualMediaSlideBlock } from "./schema.js";

export type PitchChartKind = NonNullable<VisualMediaSlideBlock["chartType"]>;

/** Existing source fields; delivery never persists or rewrites this input. */
export interface PitchChartInput {
  chartType?: PitchChartKind;
  categories?: readonly string[];
  series?: readonly { name: string; values: readonly number[] }[];
  unit?: string;
  sampleNote?: string;
}

export type PitchChartIncompleteReason = "missing-kind" | "missing-categories" | "missing-series"
  | "blank-label" | "value-count" | "non-finite";
export type PitchChartRangeReason = "value-range" | "domain-range" | "total-range";
export type PitchChartProjectionNotice = "negative-doughnut" | "multiple-series-doughnut" | "negative-multiple-series-doughnut";

export interface PitchChartDomain {
  min: number;
  max: number;
  ticks: number[];
  majorUnit: number;
}

export interface PitchChartReadyProjection {
  status: "ready";
  requestedType: PitchChartKind;
  renderType: PitchChartKind;
  notice?: PitchChartProjectionNotice;
  categories: Array<{ sourceIndex: number; label: string }>;
  series: Array<{ sourceIndex: number; name: string; values: number[] }>;
  unit?: string;
  sampleNote?: string;
  domain?: PitchChartDomain;
  doughnut?: { total: number; allZero: boolean; fractions: number[] };
}

export type PitchChartProjection = PitchChartReadyProjection
  | { status: "incomplete"; reason: PitchChartIncompleteReason }
  | { status: "unavailable-range"; reason: PitchChartRangeReason };

// Excel-compatible numeric limits. Values outside this range stay in textual
// delivery; exporting them as chart/workbook numbers can overflow or become 0.
const MAX_OFFICE_NUMBER = 9.99999999999999e307;
const MIN_OFFICE_NUMBER = 2.2250738585072014e-308;
const inOfficeRange = (value: number) => Number.isFinite(value) &&
  (value === 0 || (Math.abs(value) >= MIN_OFFICE_NUMBER && Math.abs(value) <= MAX_OFFICE_NUMBER));
const cleanTick = (value: number) => value === 0 ? 0 : Number(value.toPrecision(14));

function chartDomain(values: readonly number[]): PitchChartDomain | undefined {
  const rawMin = Math.min(0, ...values);
  const rawMax = Math.max(0, ...values);
  if (rawMin === 0 && rawMax === 0) return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1], majorUnit: 0.25 };
  const lower = rawMin * 1.1;
  const upper = rawMax * 1.1;
  const span = upper - lower;
  if (!Number.isFinite(span) || span <= 0) return undefined;
  const targetStep = span / 4;
  const power = 10 ** Math.floor(Math.log10(targetStep));
  if (!Number.isFinite(power) || power <= 0) return undefined;
  const fraction = targetStep / power;
  const step = cleanTick((fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * power);
  if (!inOfficeRange(step) || step <= 0) return undefined;
  const first = Math.floor(lower / step);
  const last = Math.ceil(upper / step);
  const count = last - first;
  if (!Number.isFinite(count) || count < 1 || count > 12) return undefined;
  const ticks = Array.from({ length: count + 1 }, (_, index) => cleanTick((first + index) * step));
  if (ticks.some((value, index) => !inOfficeRange(value) || (index > 0 && value <= ticks[index - 1]))) return undefined;
  const min = ticks[0];
  const max = ticks[ticks.length - 1];
  const domainSpan = max - min;
  if (!Number.isFinite(domainSpan) || min > rawMin || max < rawMax ||
    values.some(value => value !== 0 && Math.abs(value) / domainSpan === 0)) return undefined;
  return { min, max, ticks, majorUnit: step };
}

/** One non-mutating mathematical projection for SVG and native PowerPoint. */
export function projectPitchChart(input: PitchChartInput): PitchChartProjection {
  const { chartType, categories, series } = input;
  if (!chartType || !["bar", "col", "line", "doughnut"].includes(chartType)) return { status: "incomplete", reason: "missing-kind" };
  if (!categories?.length) return { status: "incomplete", reason: "missing-categories" };
  if (!series?.length) return { status: "incomplete", reason: "missing-series" };
  if (categories.some(label => !label.trim()) || series.some(item => !item.name.trim())) return { status: "incomplete", reason: "blank-label" };
  if (series.some(item => item.values.length !== categories.length)) return { status: "incomplete", reason: "value-count" };
  const values = series.flatMap(item => [...item.values]);
  if (values.some(value => !Number.isFinite(value))) return { status: "incomplete", reason: "non-finite" };
  if (values.some(value => !inOfficeRange(value))) return { status: "unavailable-range", reason: "value-range" };
  const negative = values.some(value => value < 0);
  const multiple = series.length > 1;
  const fallback = chartType === "doughnut" && (negative || multiple);
  const renderType = fallback ? "bar" : chartType;
  const projection: PitchChartReadyProjection = {
    status: "ready", requestedType: chartType, renderType,
    categories: categories.map((label, sourceIndex) => ({ sourceIndex, label })),
    series: series.map((item, sourceIndex) => ({ sourceIndex, name: item.name, values: [...item.values] })),
    unit: input.unit, sampleNote: input.sampleNote,
  };
  if (fallback) projection.notice = negative && multiple ? "negative-multiple-series-doughnut"
    : negative ? "negative-doughnut" : "multiple-series-doughnut";
  if (renderType === "doughnut") {
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!inOfficeRange(total)) return { status: "unavailable-range", reason: "total-range" };
    const fractions = values.map(value => total === 0 ? 0 : value / total);
    if (fractions.some((fraction, index) => values[index] !== 0 && fraction === 0)) return { status: "unavailable-range", reason: "domain-range" };
    projection.doughnut = { total, allZero: total === 0, fractions };
  } else {
    const domain = chartDomain(values);
    if (!domain) return { status: "unavailable-range", reason: "domain-range" };
    projection.domain = domain;
  }
  return projection;
}

export interface PitchChartPrecision {
  notation: "decimal" | "scientific";
  decimals: number;
}

export interface PitchChartNumberFormat {
  unitMode: "inline" | "once";
  /** Display spacing only; the original unit is retained in the input/description. */
  unit?: string;
  valuePrecision: PitchChartPrecision;
  tickPrecision: PitchChartPrecision;
  nativeValueFormatCode: string;
  nativeTickFormatCode: string;
}

function decimalPlaces(value: number): number {
  const [coefficient, exponent = "0"] = Math.abs(value).toString().toLowerCase().split("e");
  return Math.max(0, (coefficient.split(".")[1]?.length ?? 0) - Number(exponent));
}

function numberPrecision(values: readonly number[]): PitchChartPrecision {
  const magnitudes = values.filter(value => value !== 0 && Number.isFinite(value)).map(Math.abs);
  if (magnitudes.some(value => value < 1e-6 || value >= 1e9)) {
    const coefficientDecimals = magnitudes.map(value => value.toExponential().split("e")[0].split(".")[1]?.length ?? 0);
    return { notation: "scientific", decimals: Math.min(5, Math.max(0, ...coefficientDecimals)) };
  }
  return { notation: "decimal", decimals: Math.min(6, Math.max(0, ...values.filter(Number.isFinite).map(decimalPlaces))) };
}

function numberText(value: number, precision: PitchChartPrecision): string {
  if (!Number.isFinite(value)) throw new RangeError("Chart display formatting requires a finite value");
  if (value === 0) return "0";
  if (precision.notation === "scientific") {
    const [coefficient, exponent] = value.toExponential(precision.decimals).split("e");
    const trimmed = coefficient.includes(".") ? coefficient.replace(/\.?0+$/, "") : coefficient;
    const power = Number(exponent);
    return `${trimmed}E${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  }
  const rounded = value.toFixed(precision.decimals);
  return rounded.includes(".") ? rounded.replace(/\.?0+$/, "") : rounded;
}

const currencyUnit = (unit?: string) => Boolean(unit && ["$", "¥", "€", "£"].includes(unit));
const nativeLiteral = (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function nativeNumberFormat(precision: PitchChartPrecision, unit?: string): string {
  // PowerPoint retains the decimal separator for optional fractional digits ("45.%").
  // Fixed native precision avoids that artifact; SVG labels still trim trailing zeros.
  const base = `0${precision.decimals ? `.${"0".repeat(precision.decimals)}` : ""}${precision.notation === "scientific" ? "E+00" : ""}`;
  const prefix = currencyUnit(unit) ? nativeLiteral(unit!) : "";
  const suffix = unit && !currencyUnit(unit) ? nativeLiteral(unit) : "";
  // Explicit sections keep 0 as 0 even when other values use scientific notation.
  // Literal units never activate Excel's percentage scaling or other format codes.
  return `${prefix}${base}${suffix};-${prefix}${base}${suffix};${prefix}0${suffix}`;
}

/** Shared raw-value/tick formatting; derived part-of-total shares are separate. */
export function getPitchChartNumberFormat(values: readonly number[], ticks: readonly number[], unit?: string): PitchChartNumberFormat {
  const displayUnit = unit?.trim() || undefined;
  const unitMode = displayUnit && (displayUnit.length > 2 || /\s/u.test(displayUnit)) ? "once" : "inline";
  const valuePrecision = numberPrecision(values);
  const tickPrecision = numberPrecision(ticks);
  const inlineUnit = unitMode === "inline" ? displayUnit : undefined;
  return { unitMode, unit: displayUnit, valuePrecision, tickPrecision,
    nativeValueFormatCode: nativeNumberFormat(valuePrecision, inlineUnit),
    nativeTickFormatCode: nativeNumberFormat(tickPrecision, inlineUnit) };
}

function unitText(text: string, format: PitchChartNumberFormat): string {
  const unit = format.unitMode === "inline" ? format.unit : undefined;
  if (!unit) return text;
  if (currencyUnit(unit)) return text.startsWith("-") ? `-${unit}${text.slice(1)}` : `${unit}${text}`;
  return `${text}${unit}`;
}

export function formatPitchChartValue(value: number, format: PitchChartNumberFormat): string {
  return unitText(numberText(value, format.valuePrecision), format);
}

export function formatPitchChartTick(value: number, format: PitchChartNumberFormat): string {
  return unitText(numberText(value, format.tickPrecision), format);
}

/** A fraction formatter only; consumers must label this separately as share/of-total. */
export function formatPitchChartShare(fraction: number): string {
  const percentage = fraction * 100;
  return `${numberText(percentage, numberPrecision([percentage]))}%`;
}

const rawNumberText = (value: number) => Object.is(value, -0) ? "-0" : String(value);
const chartNames: Record<PitchChartKind, string> = { bar: "Horizontal bars", col: "Columns", line: "Line", doughnut: "Doughnut" };
const incompleteDescriptions: Record<PitchChartIncompleteReason, string> = {
  "missing-kind": "A chart type has not been selected.",
  "missing-categories": "Category labels are missing.",
  "missing-series": "No data series were supplied.",
  "blank-label": "One or more categories or series have no name.",
  "value-count": "The number of values does not match the number of categories.",
  "non-finite": "One or more source values are not finite numbers.",
};
const rangeDescriptions: Record<PitchChartRangeReason, string> = {
  "value-range": "Some source values are outside the range that charts and PowerPoint can represent reliably.",
  "domain-range": "These values cannot share a reliable numeric scale without losing a value or its proportion.",
  "total-range": "The total is outside the range that charts and PowerPoint can represent reliably.",
};
const noticeDescriptions: Record<PitchChartProjectionNotice, string> = {
  "negative-doughnut": "Shown as grouped bars because a doughnut cannot represent negative values.",
  "multiple-series-doughnut": "Shown as grouped bars so that every data series is included.",
  "negative-multiple-series-doughnut": "Shown as grouped bars to retain all data series and their negative values.",
};

/** Complete data for accessible SVG descriptions and native/read-only delivery notes. */
export function describePitchChartData(input: PitchChartInput, projection: PitchChartProjection = projectPitchChart(input)): string {
  const lines = [`Requested chart: ${input.chartType ? chartNames[input.chartType] : "Not specified"}`];
  if (projection.status === "ready") {
    lines.push(`Displayed chart: ${projection.renderType === "bar" && (projection.notice || projection.series.length > 1)
      ? "Grouped horizontal bars" : chartNames[projection.renderType]}`);
    if (projection.notice) lines.push(`Display note: ${noticeDescriptions[projection.notice]}`);
    if (projection.doughnut) lines.push(`Total: ${rawNumberText(projection.doughnut.total)}${projection.doughnut.allZero ? " (all values are zero)" : ""}`);
  } else if (projection.status === "incomplete") lines.push(`Incomplete chart data: ${incompleteDescriptions[projection.reason]}`);
  else lines.push(`Chart unavailable: ${rangeDescriptions[projection.reason]}`);
  if (input.unit !== undefined) lines.push(`Unit: ${input.unit}`);
  if (input.sampleNote !== undefined) lines.push(`Sample: ${input.sampleNote}`);
  const categories = input.categories ?? [];
  const series = input.series ?? [];
  if (!categories.length) lines.push("Categories: missing");
  if (!series.length) lines.push("Series: missing");
  series.forEach((item, index) => lines.push(`Series ${index + 1}: ${item.name || "(empty label)"} (${item.values.length} values)`));
  categories.forEach((category, categoryIndex) => {
    lines.push(`Category ${categoryIndex + 1}: ${category || "(empty label)"}`);
    series.forEach((item, seriesIndex) => {
      const value = item.values[categoryIndex];
      lines.push(`  Series ${seriesIndex + 1} ${item.name || "(empty label)"}: ${value === undefined ? "missing" : rawNumberText(value)}`);
    });
  });
  series.forEach((item, seriesIndex) => {
    item.values.slice(categories.length).forEach((value, extraIndex) => {
      lines.push(`Extra value ${categories.length + extraIndex + 1} without category, series ${seriesIndex + 1} ${item.name || "(empty label)"}: ${rawNumberText(value)}`);
    });
  });
  return lines.join("\n");
}
