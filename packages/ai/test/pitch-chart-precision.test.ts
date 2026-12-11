import { describe, expect, it } from "vitest";
import {
  compileSmartPitchDeck,
  createDocument,
  createSheet,
  createTopic,
  extractPitchSignals,
} from "@loomind/core";
import { verifyPitchSlide } from "../src/index.js";

function chartFixture(values: string[]) {
  const doc = createDocument([
    createSheet(
      "tiny-metrics",
      "Sensor measurements",
      createTopic("root", "Sensor measurements", {
        children: [
          createTopic("measurements", "Sensor comparison", {
            children: values.map((value, index) =>
              createTopic(`sensor-${index}`, `Sensor ${index + 1}`, {
                properties: [{ key: "Difference", value: `${value}ms`, kind: "number" }],
              }),
            ),
          }),
        ],
      }),
    ),
  ]);
  const deck = compileSmartPitchDeck(doc, { locale: "en" });
  const slide = deck.slides.find((entry) =>
    entry.blocks.some((block) => block.kind === "visual-media" && block.mediaKind === "chart"),
  );
  if (!slide) throw new Error("Expected the fixture's grounded chart slide");
  return { slide, digest: extractPitchSignals(doc, "tiny-metrics") };
}

describe("Pitch chart numeric grounding precision", () => {
  it("keeps grounded micro-values unchanged through verification", () => {
    const { slide, digest } = chartFixture(["0.0000001", "0.0000002"]);
    const result = verifyPitchSlide(slide, digest);
    expect(result.issues.some((issue) => issue.code === "chart_gate_repaired")).toBe(false);
    expect(result.slide.blocks).toEqual(slide.blocks);
  });

  it("quarantines an invented micro-value even when it is within the old absolute tolerance", () => {
    const { slide, digest } = chartFixture(["0.0000001", "0.0000002"]);
    const chart = slide.blocks.find(
      (block) => block.kind === "visual-media" && block.mediaKind === "chart",
    );
    if (chart?.kind !== "visual-media" || !chart.series) throw new Error("Expected chart series");
    chart.series[0].values[1] = 0.0000009;

    const result = verifyPitchSlide(slide, digest);
    expect(result.issues.some((issue) => issue.code === "chart_gate_repaired")).toBe(true);
    expect(
      result.slide.blocks.some((block) => block.kind === "visual-media" && block.mediaKind === "chart"),
    ).toBe(false);
  });

  it("still permits ordinary floating-point arithmetic noise", () => {
    const { slide, digest } = chartFixture(["0.3", "0.6"]);
    const chart = slide.blocks.find(
      (block) => block.kind === "visual-media" && block.mediaKind === "chart",
    );
    if (chart?.kind !== "visual-media" || !chart.series) throw new Error("Expected chart series");
    chart.series[0].values[0] = 0.1 + 0.2;

    const result = verifyPitchSlide(slide, digest);
    expect(result.issues.some((issue) => issue.code === "chart_gate_repaired")).toBe(false);
    expect(result.slide.blocks).toEqual(slide.blocks);
  });
});
