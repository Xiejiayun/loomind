import { describe, expect, it } from "vitest";
import {
  formatLabelsInput,
  isImeComposingEvent,
  labelsEqual,
  parseLabelsInput,
} from "../src/chrome/input-guards.js";

describe("editor input guards and labels parsing", () => {
  it("preserves multiple labels separated by ASCII or full-width commas and trims whitespace", () => {
    expect(parseLabelsInput("alpha, beta")).toEqual(["alpha", "beta"]);
    expect(parseLabelsInput("规划，设计, , 发布 ")).toEqual(["规划", "设计", "发布"]);
    expect(parseLabelsInput("   ")).toEqual([]);
    expect(formatLabelsInput(["alpha", "beta"])).toBe("alpha, beta");
    expect(labelsEqual(["alpha", "beta"], ["alpha", "beta"])).toBe(true);
    expect(labelsEqual(["alpha"], ["alpha", "beta"])).toBe(false);
  });

  it("detects IME composition across nativeEvent.isComposing, keyCode 229, and explicit composing flag", () => {
    expect(isImeComposingEvent({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposingEvent({ isComposing: true })).toBe(true);
    expect(isImeComposingEvent({ keyCode: 229 })).toBe(true);
    expect(isImeComposingEvent({ nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposingEvent({ nativeEvent: { isComposing: false, keyCode: 13 } }, true)).toBe(true);
    expect(isImeComposingEvent({ nativeEvent: { isComposing: false, keyCode: 13 } }, false)).toBe(false);
  });
});
