import { describe, expect, it } from "vitest";
import {
  contrastRatioHex,
  pickReadableTextColor,
  sanitizeSafeHref,
} from "../src/canvas/contrast.js";

describe("canvas contrast & safe link utilities", () => {
  it("accepts only safe http/https/mailto protocols and rejects unsafe URIs", () => {
    expect(sanitizeSafeHref("https://loomind.jeremyxie.com/docs")).toBe("https://loomind.jeremyxie.com/docs");
    expect(sanitizeSafeHref("http://example.com")).toBe("http://example.com/");
    expect(sanitizeSafeHref("mailto:team@example.com")).toBe("mailto:team@example.com");
    expect(sanitizeSafeHref("javascript:alert(1)")).toBeNull();
    expect(sanitizeSafeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeSafeHref("not a url")).toBeNull();
    expect(sanitizeSafeHref("")).toBeNull();
  });

  it("chooses dark ink on yellow highlight and light/neon boundary fills", () => {
    const highlightFg = pickReadableTextColor("#FEF08AFF", { backdropHex: "#101114" });
    expect(highlightFg).toBe("#0F172A");
    expect(contrastRatioHex(highlightFg, "#FEF08AFF", "#101114")).toBeGreaterThanOrEqual(4.5);

    const yellowBoundaryFg = pickReadableTextColor("#FACC15FF");
    expect(yellowBoundaryFg).toBe("#0F172A");
    expect(contrastRatioHex(yellowBoundaryFg, "#FACC15FF")).toBeGreaterThanOrEqual(4.5);

    const darkBoundaryFg = pickReadableTextColor("#1E293BFF");
    expect(darkBoundaryFg).toBe("#FFFFFF");
    expect(contrastRatioHex(darkBoundaryFg, "#1E293BFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("preserves preferred accent when readable and falls back when contrast is insufficient", () => {
    expect(
      pickReadableTextColor("#FFFFFF", {
        preferred: "#1D4ED8",
        dark: "#0F172A",
        light: "#F8FAFC",
        minContrast: 4.5,
      }),
    ).toBe("#1D4ED8");

    expect(
      pickReadableTextColor("#FFFFFF", {
        preferred: "#F59E0B",
        dark: "#0F172A",
        light: "#F8FAFC",
        minContrast: 4.5,
      }),
    ).toBe("#0F172A");
  });
});
