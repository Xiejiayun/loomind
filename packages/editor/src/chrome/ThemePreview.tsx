import React from "react";
import {
  createDocument, createSheet, createTopic, getThemePalette, hex8ToCss, serializeToSvg,
  type MindmapThemeConfig, type ThemeIllustrationId,
} from "@loomind/core";

const examples: ThemeIllustrationId[] = ["tent", "coffee", "saturn", "bulb"];
const previewSheet = createSheet("preview", "", createTopic("center", "Aa", {
  illustrationId: "sketchbook",
  children: ["━━━", "━━━━", "━━━━", "━━━"].map((title, index) =>
    createTopic(`branch-${index}`, title, { illustrationId: examples[index] })),
}));

export const ThemePreview = React.memo(function ThemePreview({ preset, appearance }: {
  preset: MindmapThemeConfig;
  appearance?: "dark" | "light";
}) {
  const palette = getThemePalette(preset, appearance);
  const svg = serializeToSvg(createDocument([previewSheet], preset), {
    padding: 16, appearance, thumbnailSize: { width: 136, height: 62 },
  });
  return (
    <img
      alt=""
      draggable={false}
      className="block h-[62px] w-full rounded-lg object-contain"
      style={{ backgroundColor: hex8ToCss(palette.canvasBg) }}
      src={`data:image/svg+xml,${encodeURIComponent(svg)}`}
    />
  );
});
