import { afterEach, describe, expect, it, vi } from "vitest";
import { BLOCK_PRINT_THEME, DEFAULT_THEME_CONFIG, JOURNAL_THEME, THEME_PRESETS } from "@loomind/core";
import { readFavoriteThemes, themeCards, themeKey, toggleFavoriteTheme } from "../src/chrome/theme-studio.js";

it("keeps one card per style and the active mix in both galleries, even beyond the quick slots", () => {
  const mix = { ...JOURNAL_THEME, paletteId: "blueprint" as const, canvasColor: "#123456FF" };
  for (const current of [mix, BLOCK_PRINT_THEME]) {
    for (const limit of [6, THEME_PRESETS.length]) {
      const cards = themeCards(current, limit);
      expect(cards).toHaveLength(limit);
      expect(new Set(cards.map(card => card.skeletonId)).size).toBe(limit);
      expect(cards).toContain(current);
    }
  }
  expect(THEME_PRESETS[0]).toBe(JOURNAL_THEME);
});

function storage(initial: string | null = null) {
  let value = initial;
  const localStorage = { getItem: () => value, setItem: vi.fn((_key: string, next: string) => { value = next; }) };
  vi.stubGlobal("window", { localStorage });
  return localStorage;
}

describe("local theme favorites", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves only validated theme fields and toggles equivalent favorites without duplicates", () => {
    const local = storage();
    const custom = { ...JOURNAL_THEME, canvasColor: "#123456FF", branchColors: ["#AABBCCFF"] };
    const input = { ...custom, title: "Private title", illustrationId: "moon", children: ["private"] };
    expect(readFavoriteThemes()).toEqual([]);
    expect(toggleFavoriteTheme(input)).toEqual([custom]);
    expect(local.getItem()).not.toContain("Private title");
    expect(readFavoriteThemes()).toEqual([custom]);
    expect(themeKey({ ...custom, showIllustrations: undefined })).toBe(themeKey(custom));
    expect(toggleFavoriteTheme({ ...custom, showIllustrations: false })).toHaveLength(2);
    expect(toggleFavoriteTheme(custom)).toEqual([{ ...custom, showIllustrations: false }]);
    expect(themeKey({ ...DEFAULT_THEME_CONFIG, showIllustrations: false })).toEqual(themeKey(DEFAULT_THEME_CONFIG));
  });

  it("does not overwrite unreadable or full storage and allows removing a favorite at the limit", () => {
    for (const value of ["invalid", '[{"paletteId":"invalid"}]']) {
      const local = storage(value);
      expect(() => toggleFavoriteTheme(JOURNAL_THEME)).toThrow();
      expect(local.setItem).not.toHaveBeenCalled();
    }
    const full = Array.from({ length: 24 }, (_, index) => ({
      ...JOURNAL_THEME, canvasColor: `#${index.toString(16).toUpperCase().padStart(6, "0")}FF`,
    }));
    const local = storage(JSON.stringify(full));
    expect(() => toggleFavoriteTheme(JOURNAL_THEME)).toThrow();
    expect(local.setItem).not.toHaveBeenCalled();
    expect(toggleFavoriteTheme(full[0])).toHaveLength(23);
  });
});
