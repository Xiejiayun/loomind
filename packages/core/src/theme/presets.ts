import { DEFAULT_THEME_CONFIG, type MindmapThemeConfig } from "../model/document.js";

export const JOURNAL_THEME: MindmapThemeConfig = {
  ...DEFAULT_THEME_CONFIG,
  skeletonId: "illustrated-journal",
  paletteId: "apricot-paper",
  showIllustrations: true,
};

export const BLOCK_PRINT_THEME: MindmapThemeConfig = {
  ...DEFAULT_THEME_CONFIG, skeletonId: "block-print", paletteId: "cobalt-pop",
};

export const THEME_PRESETS: readonly MindmapThemeConfig[] = [
  JOURNAL_THEME,
  DEFAULT_THEME_CONFIG,
  { ...DEFAULT_THEME_CONFIG, skeletonId: "classic-cards", paletteId: "forest-calm" },
  { ...DEFAULT_THEME_CONFIG, skeletonId: "minimal-pill", paletteId: "aurora" },
  { ...DEFAULT_THEME_CONFIG, skeletonId: "editorial-underline", paletteId: "minimal-ink" },
  { ...DEFAULT_THEME_CONFIG, skeletonId: "technical-elbow", paletteId: "blueprint" },
  BLOCK_PRINT_THEME,
];
