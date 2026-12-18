import { getSkeleton, MindmapThemeConfigSchema, THEME_PRESETS, type MindmapThemeConfig } from "@loomind/core";

export function themeCards(current: MindmapThemeConfig, limit = THEME_PRESETS.length): MindmapThemeConfig[] {
  const cards = THEME_PRESETS.slice(0, limit);
  const index = cards.findIndex(preset => preset.skeletonId === current.skeletonId);
  if (cards.length) cards[index < 0 ? cards.length - 1 : index] = current;
  return cards;
}

export function themeKey(theme: MindmapThemeConfig): string {
  return JSON.stringify([
    theme.skeletonId, theme.paletteId, theme.rainbowBranches, theme.handdrawn,
    Boolean(getSkeleton(theme.skeletonId).illustrations && theme.showIllustrations !== false),
    theme.canvasColor, theme.branchColors, theme.topicStyles,
  ]);
}

const FAVORITES_KEY = "loomind:theme-favorites:v1";
const favoritesSchema = MindmapThemeConfigSchema.array().max(24);

export function readFavoriteThemes(): MindmapThemeConfig[] {
  const raw = window.localStorage.getItem(FAVORITES_KEY);
  return raw === null ? [] : favoritesSchema.parse(JSON.parse(raw));
}

export function toggleFavoriteTheme(theme: MindmapThemeConfig): MindmapThemeConfig[] {
  const favorites = readFavoriteThemes();
  const key = themeKey(theme);
  const other = favorites.filter(item => themeKey(item) !== key);
  const favorite = { ...theme, showIllustrations: theme.showIllustrations ?? true };
  const next = favoritesSchema.parse(favorites.length === other.length ? [favorite, ...other] : other);
  window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
  return next;
}
