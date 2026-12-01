import { describe, expect, it } from "vitest";
import {
  createTopic,
  HeadlessTextMeasurer,
  measureTopicBox,
  SKELETON_LIST,
  wrapTextLines,
} from "../src/index.js";

const SAMPLE_TOKEN = SKELETON_LIST[0].depth1;

describe("word-aware text wrapping and dynamic topic box sizing", () => {
  it("wraps English text at word boundaries instead of splitting words mid-character", () => {
    const lines = wrapTextLines("Alpha Beta Gamma Delta", 100, (s) => s.length * 10);
    expect(lines).toEqual(["Alpha Beta", "Gamma", "Delta"]);
  });

  it("wraps mixed CJK + Latin text and falls back to mid-word break only for oversized tokens", () => {
    const mixed = wrapTextLines("架构设计 Verification 方案", 100, (s) => s.length * 10);
    expect(mixed).toEqual(["架构设计", "Verificati", "on 方案"]);
  });

  it("grows box height dynamically when labels wrap to multiple rows or equations use fractions/multiline", () => {
    const measurer = new HeadlessTextMeasurer();
    const token = SAMPLE_TOKEN;

    const singleLabel = measureTopicBox(
      createTopic("t1", "Topic", { labels: ["Core"] }),
      token,
      measurer,
      false,
    );
    const manyLabels = measureTopicBox(
      createTopic("t2", "Topic", {
        labels: ["Architecture", "Accessibility", "Performance", "Collaboration", "Security", "Design", "Testing"],
      }),
      token,
      measurer,
      false,
    );
    expect(manyLabels.contentHeight).toBeGreaterThan(singleLabel.contentHeight + 16);

    const simpleEq = measureTopicBox(
      createTopic("t3", "Formula", { equation: { latex: "E = mc^2" } }),
      token,
      measurer,
      false,
    );
    const tallEq = measureTopicBox(
      createTopic("t4", "Formula", { equation: { latex: "\\frac{a+b}{c+d} \\\\ \\sum_{i=1}^n x_i" } }),
      token,
      measurer,
      false,
    );
    expect(tallEq.contentHeight).toBeGreaterThan(simpleEq.contentHeight + 30);
  });
});
