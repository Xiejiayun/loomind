import { getThemePaper, hex8ToCss, type MindmapThemeConfig, type PaletteSpec } from "@loomind/core";

export function canvasBackground(theme: MindmapThemeConfig, palette: PaletteSpec) {
  const backgroundColor = hex8ToCss(palette.canvasBg);
  const paper = getThemePaper(theme);
  if (paper) return { backgroundColor, backgroundImage: `url("${paper.src}")` };
  if (theme.canvasColor || palette.showGrid === false) return { backgroundColor, backgroundImage: "none" };
  return {
    backgroundColor,
    backgroundImage: palette.isDark
      ? "radial-gradient(ellipse 65% 55% at 50% 45%, rgba(122,162,247,0.06), transparent 72%), radial-gradient(rgba(148,163,184,0.13) 1px, transparent 1px)"
      : "radial-gradient(rgba(15,23,42,0.08) 1px, transparent 1px)",
    backgroundSize: palette.isDark ? "100% 100%, 24px 24px" : "24px 24px",
  };
}
