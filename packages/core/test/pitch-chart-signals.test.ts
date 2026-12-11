import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck,
  createDocument,
  createSheet,
  createTopic,
  extractComparableChartCandidates,
  type MindmapSheet,
} from "../src/index.js";

function metricSheet(values: string[], unit: string): MindmapSheet {
  return createSheet(
    "chart-precision",
    "Measured sensor differences",
    createTopic("root", "Measured sensor differences", {
      children: [
        createTopic("measurements", "Sensor observations", {
          children: values.map((value, index) =>
            createTopic(`sensor-${index}`, `Sensor ${index + 1}`, {
              properties: [{ key: "Difference", value: `${value}${unit}`, kind: "number" }],
            }),
          ),
        }),
      ],
    }),
  );
}

describe("Pitch chart source precision", () => {
  it.each(["", "ms", "%"])("keeps tiny signed values and source references for unit %s", (unit) => {
    const values = ["0", "0.001", "-0.001", "1.23456789"];
    const sheet = metricSheet(values, unit);
    const original = JSON.stringify(sheet);
    const candidates = extractComparableChartCandidates(sheet);

    expect(candidates).toHaveLength(1);
    expect(candidates[0].series).toEqual([
      { name: "Difference", values: [0, 0.001, -0.001, 1.23456789] },
    ]);
    expect(candidates[0].unit).toBe(unit || undefined);
    expect(candidates[0].categories).toEqual(["Sensor 1", "Sensor 2", "Sensor 3", "Sensor 4"]);
    expect(candidates[0].sourceRefs).toEqual(
      values.map((_, index) => ({ topicId: `sensor-${index}`, field: "property" })),
    );
    expect(JSON.stringify(sheet)).toBe(original);
  });

  it("keeps extracted precision in the compiled chart block", () => {
    const sheet = metricSheet(["0.001", "0.002", "0.003"], "ms");
    const deck = compileSmartPitchDeck(createDocument([sheet]), { locale: "en" });
    const charts = deck.slides.flatMap((slide) =>
      slide.blocks.filter((block) => block.kind === "visual-media" && block.mediaKind === "chart"),
    );

    expect(charts).toHaveLength(1);
    expect(charts[0]).toMatchObject({
      unit: "ms",
      series: [{ name: "Difference", values: [0.001, 0.002, 0.003] }],
    });
  });

  it("still rejects incompatible units on the same measurement", () => {
    const sheet = metricSheet(["0.001ms", "0.002%"], "");
    expect(extractComparableChartCandidates(sheet)).toEqual([]);
  });

  it.each([
    { inputs: ["1.5k", "2.25k"], values: [1500, 2250], unit: undefined },
    { inputs: ["1.5M", "2.25M"], values: [1500000, 2250000], unit: undefined },
    { inputs: ["1.5MB", "2.25MB"], values: [1.5, 2.25], unit: "MB" },
    { inputs: ["$0.001", "$0.002"], values: [0.001, 0.002], unit: "$" },
  ])("retains explicit magnitude and unit semantics for $inputs", ({ inputs, values, unit }) => {
    const candidates = extractComparableChartCandidates(metricSheet(inputs, ""));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].series[0].values).toEqual(values);
    expect(candidates[0].unit).toBe(unit);
  });

  it.each(["", "$"])("rejects a magnitude that overflows the finite source range (%s)", (prefix) => {
    const finiteBase = "1" + "0".repeat(308);
    const sheet = metricSheet([`${prefix}${finiteBase}M`, `${prefix}1M`], "");
    expect(extractComparableChartCandidates(sheet)).toEqual([]);
  });

  it.each([
    { prefix: "", suffix: "ms" },
    { prefix: "$", suffix: "" },
    { prefix: "", suffix: "/10" },
  ])("rejects nonzero decimal underflow for $prefix and $suffix without rejecting actual zero", ({ prefix, suffix }) => {
    const tiny = `0.${"0".repeat(399)}1`;
    const unrepresentable = metricSheet([`${prefix}${tiny}${suffix}`, `${prefix}1${suffix}`], "");
    expect(extractComparableChartCandidates(unrepresentable)).toEqual([]);
    const zero = metricSheet([`${prefix}0.000${suffix}`, `${prefix}1${suffix}`], "");
    expect(extractComparableChartCandidates(zero)[0].series[0].values).toEqual([0, 1]);
  });
});
