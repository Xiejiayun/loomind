import { describe, expect, it } from "vitest";
import {
  describePitchChartData, formatPitchChartShare, formatPitchChartTick, formatPitchChartValue,
  getPitchChartNumberFormat, projectPitchChart, VisualMediaSlideBlockSchema,
  type PitchChartInput, type PitchChartReadyProjection,
} from "../src/index.js";

const chart = (values: number[], chartType: PitchChartInput["chartType"] = "doughnut"): PitchChartInput => ({
  chartType, categories: values.map((_, index) => `Category ${index + 1}`), series: [{ name: "Observed", values }],
});

function ready(input: PitchChartInput): PitchChartReadyProjection {
  const projection = projectPitchChart(input);
  expect(projection.status).toBe("ready");
  if (projection.status !== "ready") throw new Error(`Unexpected ${projection.status}`);
  return projection;
}

describe("pure Pitch chart delivery", () => {
  it("keeps all-zero and mixed-zero doughnuts mathematically empty where their values are zero", () => {
    const empty = ready(chart([0, 0]));
    expect(empty.renderType).toBe("doughnut");
    expect(empty.doughnut).toEqual({ total: 0, allZero: true, fractions: [0, 0] });
    expect(empty.series[0].values).toEqual([0, 0]);
    const mixed = ready(chart([0, 2, 3]));
    expect(mixed.doughnut).toEqual({ total: 5, allZero: false, fractions: [0, 0.4, 0.6] });
    expect(mixed.categories.map(category => category.sourceIndex)).toEqual([0, 1, 2]);
    const fractional = ready(chart([0.2, 0.3]));
    expect(fractional.doughnut).toEqual({ total: 0.5, allZero: false, fractions: [0.4, 0.6] });
  });

  it.each([
    { series: [{ name: "Signed", values: [-2, 3] }], notice: "negative-doughnut" },
    { series: [{ name: "First", values: [2, 3] }, { name: "Second", values: [5, 6] }], notice: "multiple-series-doughnut" },
    { series: [{ name: "First", values: [-2, 3] }, { name: "Second", values: [5, -6] }], notice: "negative-multiple-series-doughnut" },
  ])("projects $notice as signed grouped bars without changing saved type or any series", ({ series, notice }) => {
    const input: PitchChartInput = { chartType: "doughnut", categories: ["North", "South"], series, unit: "%" };
    const original = structuredClone(input);
    const projection = ready(input);
    expect(projection.requestedType).toBe("doughnut");
    expect(projection.renderType).toBe("bar");
    expect(projection.notice).toBe(notice);
    expect(projection.doughnut).toBeUndefined();
    expect(projection.series.map(({ sourceIndex, ...item }) => { expect(sourceIndex).toBeGreaterThanOrEqual(0); return item; })).toEqual(series);
    expect(projection.categories.map(category => category.label)).toEqual(input.categories);
    expect(projection.domain!.min).toBeLessThanOrEqual(Math.min(0, ...series.flatMap(item => item.values)));
    expect(projection.domain!.max).toBeGreaterThanOrEqual(Math.max(0, ...series.flatMap(item => item.values)));
    expect(input).toEqual(original);
  });

  it.each(["bar", "col", "line"] as const)("keeps a finite signed zero-inclusive domain for %s", chartType => {
    const projection = ready(chart([0, 0.001, -0.001, 2], chartType));
    const domain = projection.domain!;
    expect(projection.renderType).toBe(chartType);
    expect(projection.series[0].values).toEqual([0, 0.001, -0.001, 2]);
    expect(domain.min).toBeLessThanOrEqual(-0.001);
    expect(domain.max).toBeGreaterThanOrEqual(2);
    expect(domain.ticks).toContain(0);
    expect(domain.majorUnit).toBeGreaterThan(0);
    for (let index = 1; index < domain.ticks.length; index++) {
      expect(domain.ticks[index] - domain.ticks[index - 1]).toBeCloseTo(domain.majorUnit, 10);
    }
    expect(Object.values(domain).flat().every(Number.isFinite)).toBe(true);
    const format = getPitchChartNumberFormat(projection.series[0].values, domain.ticks);
    expect(formatPitchChartValue(0.001, format)).toBe("0.001");
    expect(formatPitchChartValue(-0.001, format)).toBe("-0.001");
    expect(new Set(domain.ticks.map(value => formatPitchChartTick(value, format))).size).toBe(domain.ticks.length);
    expect(ready(chart([0, 0], chartType)).domain).toEqual({ min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1], majorUnit: 0.25 });
    expect(ready(chart([3], chartType)).series[0].values).toEqual([3]);
  });

  it("returns incomplete data without manufacturing zero values or dropping extra source values", () => {
    const incomplete: PitchChartInput = { chartType: "line", categories: ["A", "B"],
      series: [{ name: "Short", values: [0.001] }, { name: "Long", values: [2, 3, 4] }], unit: "ms", sampleNote: "Measured observations" };
    const original = structuredClone(incomplete);
    expect(VisualMediaSlideBlockSchema.safeParse({ kind: "visual-media", id: "legacy", mediaKind: "chart", ...incomplete }).success).toBe(true);
    expect(projectPitchChart(incomplete)).toEqual({ status: "incomplete", reason: "value-count" });
    const description = describePitchChartData(incomplete);
    expect(description).toContain("Series 1 Short: 0.001");
    expect(description).toContain("Series 1 Short: missing");
    expect(description).toContain("Extra value 3 without category, series 2 Long: 4");
    expect(description).toContain("Unit: ms");
    expect(description).toContain("Sample: Measured observations");
    expect(description).toContain("Incomplete chart data: The number of values does not match the number of categories.");
    expect(description).not.toContain("value-count");
    expect(incomplete).toEqual(original);
    expect(projectPitchChart({ ...incomplete, categories: [] })).toEqual({ status: "incomplete", reason: "missing-categories" });
    expect(projectPitchChart({ ...incomplete, series: [] })).toEqual({ status: "incomplete", reason: "missing-series" });
    expect(projectPitchChart({ ...incomplete, chartType: undefined })).toEqual({ status: "incomplete", reason: "missing-kind" });
    expect(projectPitchChart({ ...chart([1]), categories: [""] })).toEqual({ status: "incomplete", reason: "blank-label" });
    for (const invalid of [NaN, Infinity, -Infinity]) expect(projectPitchChart(chart([invalid]))).toEqual({ status: "incomplete", reason: "non-finite" });
    expect(describePitchChartData({ chartType: "bar", categories: [], series: [{ name: "Empty observations", values: [] }] })).toContain("Series 1: Empty observations (0 values)");
  });

  it("keeps unsupported finite ranges as explicit text-only delivery, including domain and total overflow", () => {
    for (const value of [1e308, -1e308, Number.MIN_VALUE]) {
      const input = chart([value]);
      expect(projectPitchChart(input)).toEqual({ status: "unavailable-range", reason: "value-range" });
      expect(describePitchChartData(input)).toContain(String(value));
      expect(describePitchChartData(input)).toContain("Chart unavailable:");
      expect(describePitchChartData(input)).not.toContain("value-range");
      expect(input.series![0].values[0]).toBe(value);
    }
    expect(projectPitchChart(chart([-9e307, 9e307], "bar"))).toEqual({ status: "unavailable-range", reason: "domain-range" });
    expect(projectPitchChart(chart([6e307, 6e307]))).toEqual({ status: "unavailable-range", reason: "total-range" });
    for (const kind of ["doughnut", "bar"] as const) {
      expect(projectPitchChart(chart([1e-300, 1e300], kind))).toEqual({ status: "unavailable-range", reason: "domain-range" });
    }
    const tiny = ready(chart([1e-300, 2e-300], "col"));
    expect(tiny.domain!.ticks.every(Number.isFinite)).toBe(true);
    const format = getPitchChartNumberFormat(tiny.series[0].values, tiny.domain!.ticks);
    expect(formatPitchChartValue(1e-300, format)).toBe("1E-300");
    expect(new Set(tiny.domain!.ticks.map(value => formatPitchChartTick(value, format))).size).toBe(tiny.domain!.ticks.length);
  });

  it("separates literal supplied units from derived shares and preserves nonzero formatting", () => {
    const percent = getPitchChartNumberFormat([45, 0.45, 0.001], [0, 0.25, 0.5, 0.75, 1], "%");
    expect(percent.unitMode).toBe("inline");
    expect(formatPitchChartValue(45, percent)).toBe("45%");
    expect(formatPitchChartValue(0.45, percent)).toBe("0.45%");
    expect(formatPitchChartValue(0.001, percent)).toBe("0.001%");
    expect(formatPitchChartTick(0.25, percent)).toBe("0.25%");
    expect(percent.nativeValueFormatCode).toContain('"%"');
    expect(percent.nativeTickFormatCode).toContain('"%"');
    expect(percent.nativeValueFormatCode).not.toContain("0%");
    expect(formatPitchChartShare(0.45)).toBe("45%");
    expect(formatPitchChartShare(0.4)).toBe("40%");
    expect(formatPitchChartShare(0)).toBe("0%");
    const currency = getPitchChartNumberFormat([-0.01, 2], [-1, 0, 1, 2], "$");
    expect(formatPitchChartValue(-0.01, currency)).toBe("-$0.01");
    expect(currency.nativeValueFormatCode).toContain('-"$"0.00');
    const longUnit = getPitchChartNumberFormat([0.001], [0, 0.001], "milliseconds per successful request");
    expect(longUnit.unitMode).toBe("once");
    expect(formatPitchChartValue(0.001, longUnit)).toBe("0.001");
    expect(longUnit.nativeValueFormatCode).not.toContain("milliseconds");
    const scientific = getPitchChartNumberFormat([1e-8, -2e-8], [0, 1e-8, 2e-8], "ms");
    expect(formatPitchChartValue(1e-8, scientific)).toBe("1E-08ms");
    expect(formatPitchChartValue(-2e-8, scientific)).toBe("-2E-08ms");
    expect(formatPitchChartValue(0, scientific)).toBe("0ms");
    expect(scientific.nativeValueFormatCode).toContain('E+00"ms"');
    expect(scientific.nativeValueFormatCode.endsWith(';0"ms"')).toBe(true);
    const quote = getPitchChartNumberFormat([1], [0, 1], '"');
    expect(quote.nativeValueFormatCode).toContain('\\"');
  });

  it("uses fixed native decimals without changing trimmed SVG values or literal units", () => {
    // Actual PowerPoint renders optional 0.### digits as 45.%, 1.ms or 1.x for integers.
    // These codes retain explicit precision; final text still needs native-render review.
    const percent = getPitchChartNumberFormat([45, 0.45, 0.001, 0], [0, 20, 40, 60], "%");
    expect(percent.nativeValueFormatCode).toBe('0.000"%";-0.000"%";0"%"');
    expect(percent.nativeTickFormatCode).toBe('0"%";-0"%";0"%"');
    expect([45, 0.45, 0.001, 0].map(value => formatPitchChartValue(value, percent)))
      .toEqual(["45%", "0.45%", "0.001%", "0%"]);

    const milliseconds = getPitchChartNumberFormat([0.25, 0.75], [0, 0.25, 0.5, 0.75, 1], "ms");
    expect(milliseconds.nativeTickFormatCode).toBe('0.00"ms";-0.00"ms";0"ms"');
    expect(formatPitchChartTick(1, milliseconds)).toBe("1ms");
    const multiplier = getPitchChartNumberFormat([0, 0.001, 1.25], [0, 0.5, 1, 1.5], "x");
    expect(multiplier.nativeValueFormatCode).toBe('0.000"x";-0.000"x";0"x"');
    expect(multiplier.nativeTickFormatCode).toBe('0.0"x";-0.0"x";0"x"');
    expect(formatPitchChartTick(1, multiplier)).toBe("1x");

    const currency = getPitchChartNumberFormat([-12.5, 0, 24.125], [-20, 0, 20, 40], "$");
    expect(currency.nativeValueFormatCode).toBe('"$"0.000;-"$"0.000;"$"0');
    expect(formatPitchChartValue(-12.5, currency)).toBe("-$12.5");
    const scientific = getPitchChartNumberFormat([1e-8, -2e-8, 0], [0, 1e-8, 2e-8], "ms");
    expect(scientific.nativeValueFormatCode).toBe('0E+00"ms";-0E+00"ms";0"ms"');
    expect(formatPitchChartValue(1e-8, scientific)).toBe("1E-08ms");
    expect(formatPitchChartValue(0, scientific)).toBe("0ms");
  });

  it("keeps only needed scientific coefficient decimals up to six significant digits", () => {
    const integerCoefficients = getPitchChartNumberFormat([-2e-8, 0, 1e-8], [-3e-8, -2e-8, -1e-8, 0, 1e-8, 2e-8], "ms");
    expect(integerCoefficients.valuePrecision).toEqual({ notation: "scientific", decimals: 0 });
    expect(integerCoefficients.tickPrecision).toEqual({ notation: "scientific", decimals: 0 });
    expect(integerCoefficients.nativeValueFormatCode).toBe('0E+00"ms";-0E+00"ms";0"ms"');
    expect([-2e-8, 0, 1e-8].map(value => formatPitchChartValue(value, integerCoefficients)))
      .toEqual(["-2E-08ms", "0ms", "1E-08ms"]);

    const large = getPitchChartNumberFormat([-1e9, 0, 1.5e9], [-2e9, -1e9, 0, 1e9, 2e9], "$");
    expect(large.valuePrecision).toEqual({ notation: "scientific", decimals: 1 });
    expect(large.tickPrecision).toEqual({ notation: "scientific", decimals: 0 });
    expect(large.nativeValueFormatCode).toBe('"$"0.0E+00;-"$"0.0E+00;"$"0');
    expect(formatPitchChartValue(1.5e9, large)).toBe("$1.5E+09");
    expect(formatPitchChartValue(-1e9, large)).toBe("-$1E+09");

    const precise = getPitchChartNumberFormat([-2.12345e-8, 0, 1.12345e-8], [0, 1e-8, 2e-8], "ms");
    expect(precise.valuePrecision).toEqual({ notation: "scientific", decimals: 5 });
    expect(precise.nativeValueFormatCode).toBe('0.00000E+00"ms";-0.00000E+00"ms";0"ms"');
    expect([-2.12345e-8, 0, 1.12345e-8].map(value => formatPitchChartValue(value, precise)))
      .toEqual(["-2.12345E-08ms", "0ms", "1.12345E-08ms"]);

    const mixed = getPitchChartNumberFormat([1e-8, 1.2345], [0, 5e-9, 1.5e-8]);
    expect(mixed.valuePrecision).toEqual({ notation: "scientific", decimals: 4 });
    expect(mixed.tickPrecision).toEqual({ notation: "scientific", decimals: 1 });
    expect(formatPitchChartValue(1e-8, mixed)).toBe("1E-08");
    expect(formatPitchChartValue(1.2345, mixed)).toBe("1.2345E+00");
    expect(formatPitchChartTick(1.5e-8, mixed)).toBe("1.5E-08");
    const capped = getPitchChartNumberFormat([1.123456e-8], []);
    expect(capped.valuePrecision.decimals).toBe(5);
    expect(formatPitchChartValue(1.123456e-8, capped)).toBe("1.12346E-08");
  });

  it("keeps complete original data descriptions outside the bounded speaker-notes projection", () => {
    const input: PitchChartInput = { chartType: "doughnut", categories: Array.from({ length: 16 }, (_, index) => `Original category ${index + 1} ${"完整名称".repeat(10)}`),
      series: Array.from({ length: 6 }, (_, index) => ({ name: `Original series ${index + 1} ${"Full source name ".repeat(3)}`, values: Array.from({ length: 16 }, (_, value) => (index + 1) * 100 + value + 0.000001) })),
      unit: "original unit", sampleNote: "Original sample note" };
    const original = structuredClone(input);
    Object.freeze(input.categories);
    for (const item of input.series!) { Object.freeze(item.values); Object.freeze(item); }
    Object.freeze(input.series); Object.freeze(input);
    const projection = ready(input);
    const description = describePitchChartData(input, projection);
    expect(description.length).toBeGreaterThan(2400);
    expect(description).toContain(input.categories![15]);
    expect(description).toContain(input.series![5].name);
    expect(description).toContain(String(input.series![5].values[15]));
    expect(description).toContain("Requested chart: Doughnut");
    expect(description).toContain("Displayed chart: Grouped horizontal bars");
    expect(description).toContain("Shown as grouped bars so that every data series is included.");
    expect(description).not.toContain("State:");
    expect(description).not.toContain("multiple-series-doughnut");
    projection.series[0].values[0] = 999;
    projection.categories[0].label = "Changed projection only";
    expect(input).toEqual(original);
    expect(describePitchChartData(chart([-0], "bar"))).toContain("Series 1 Observed: -0");
  });
});
