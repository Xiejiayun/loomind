import { serializeToSvg } from "../io/svg-serializer.js";
import { LayoutEngine } from "../layout/engine.js";
import { HeadlessTextMeasurer, type TextMeasurer } from "../layout/measurer.js";
import {
  createDocument,
  createSheet,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapStructure,
  type MindmapThemeConfig,
  type MindmapTopic,
} from "../model/document.js";
import { findTopicLocation } from "../store/reducer.js";
import { mixHexWithAlpha } from "../theme/tokens.js";
import type { PresentationThemeId } from "./schema.js";
import { getPresentationTheme, type PresentationThemeSpec } from "./themes.js";

// ============================================================================
// Focused Subtree Vector Diagram Renderer (Reuses LayoutEngine + serializeToSvg)
// ============================================================================

export interface RenderSubtreeToSvgOptions {
  sheetId?: string;
  maxDepth?: 1 | 2 | 3;
  structureOverride?: MindmapStructure;
  highlightTopicIds?: string[];
  themeId?: PresentationThemeId;
  theme?: PresentationThemeSpec;
  brandAccent?: string;
  appearance?: "light" | "dark";
  transparentBg?: boolean;
  padding?: number;
  embedImages?: boolean;
  externalImages?: "embed" | "omit";
  measurer?: TextMeasurer;
}

function collectAllowedIds(topic: MindmapTopic, maxDepth: number, depth = 0, out = new Set<string>()): Set<string> {
  out.add(topic.id);
  if (depth < maxDepth) {
    for (const child of topic.children) {
      collectAllowedIds(child, maxDepth, depth + 1, out);
    }
  }
  return out;
}

function pruneAndStyleSubtree(
  topic: MindmapTopic,
  maxDepth: number,
  depth: number,
  theme: PresentationThemeSpec,
  highlightSet: ReadonlySet<string> | null,
): MindmapTopic {
  const isHighlighted = !highlightSet || depth === 0 || highlightSet.has(topic.id);

  // Apply restrained editorial presentation styling instead of raw mindmap neon/rainbow styles
  const styledOverride =
    depth === 0
      ? {
          fillColor: theme.accentPrimary,
          strokeColor: theme.accentPrimary,
          textColor: theme.textOnAccent,
          strokeWidth: 1.5,
          cornerRadius: 10,
        }
      : isHighlighted
        ? {
            fillColor: theme.bgSurface,
            strokeColor: highlightSet ? theme.accentPrimary : theme.borderStrong,
            textColor: theme.textPrimary,
            strokeWidth: highlightSet ? 1.8 : 1.2,
            cornerRadius: 8,
          }
        : {
            fillColor: mixHexWithAlpha(theme.bgSurfaceAlt, 0.55),
            strokeColor: mixHexWithAlpha(theme.borderHairline, 0.5),
            textColor: mixHexWithAlpha(theme.textMuted, 0.55),
            strokeWidth: 1,
            cornerRadius: 8,
          };

  const prunedChildren =
    depth >= maxDepth
      ? []
      : topic.children.map((child) =>
          pruneAndStyleSubtree(child, maxDepth, depth + 1, theme, highlightSet),
        );

  return {
    ...topic,
    collapsed: false,
    shape: "rounded",
    manualOffset: undefined,
    floatingPos: undefined,
    style: {
      ...topic.style,
      fillPattern: "solid",
      ...styledOverride,
    },
    children: prunedChildren,
  };
}

function inferBestSubtreeStructure(
  rootTopic: MindmapTopic,
  sheetStructure: MindmapStructure,
  override?: MindmapStructure,
): MindmapStructure {
  if (override) return override;
  if (rootTopic.structure) return rootTopic.structure;
  if (sheetStructure === "fishbone" || sheetStructure === "org" || sheetStructure === "timeline") {
    return sheetStructure;
  }
  // Logic chart reads cleanly left-to-right inside a 16:9 split panel for focused subtrees
  return rootTopic.children.length <= 6 ? "logic" : "mindmap";
}

/**
 * Renders a focused, depth-pruned mindmap subtree into a pure vector SVG string
 * styled with the active Pitch presentation theme. Suitable for both web preview
 * and 3x PNG rasterization during PPTX export.
 */
export function renderSubtreeToSvg(
  doc: MindmapDocument,
  rootTopicId: string,
  opts?: RenderSubtreeToSvgOptions,
): string {
  const sheet: MindmapSheet =
    doc.sheets.find((s) => s.id === (opts?.sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const loc = findTopicLocation(sheet, rootTopicId);
  const targetTopic = loc?.topic ?? sheet.rootTopic;

  const maxDepth: 1 | 2 | 3 = opts?.maxDepth ?? 2;
  const pitchTheme =
    opts?.theme ?? getPresentationTheme(opts?.themeId, opts?.appearance, opts?.brandAccent);
  const highlightSet =
    opts?.highlightTopicIds && opts.highlightTopicIds.length > 0
      ? new Set(opts.highlightTopicIds)
      : null;

  const allowedIds = collectAllowedIds(targetTopic, maxDepth);
  const styledRoot = pruneAndStyleSubtree(targetTopic, maxDepth, 0, pitchTheme, highlightSet);
  const structure = inferBestSubtreeStructure(targetTopic, sheet.structure, opts?.structureOverride);

  // Preserve relationships strictly within the pruned subtree
  const scopedRelationships = sheet.relationships.filter(
    (rel) => allowedIds.has(rel.fromId) && allowedIds.has(rel.toId),
  );

  // Build virtual sub-document using a clean skeleton + Pitch presentation theme colors
  const virtualTheme: MindmapThemeConfig = {
    skeletonId: "classic-cards",
    paletteId: pitchTheme.isDark ? "obsidian-gold" : "minimal-ink",
    handdrawn: false,
    rainbowBranches: false,
    canvasColor: pitchTheme.bgCanvas,
    branchColors: [...pitchTheme.seriesColors],
    topicStyles: {
      centralTopic: {
        fillColor: pitchTheme.accentPrimary,
        strokeColor: pitchTheme.accentPrimary,
        textColor: pitchTheme.textOnAccent,
        cornerRadius: 10,
      },
      mainTopic: {
        fillColor: pitchTheme.bgSurface,
        strokeColor: pitchTheme.borderStrong,
        textColor: pitchTheme.textPrimary,
        cornerRadius: 8,
      },
      subTopic: {
        fillColor: pitchTheme.bgSurfaceAlt,
        strokeColor: pitchTheme.borderHairline,
        textColor: pitchTheme.textSecondary,
        cornerRadius: 8,
      },
    },
  };

  const virtualSheet = createSheet(`${sheet.id}-sub`, sheet.title, styledRoot, {
    structure,
    direction: structure === "org" ? "topDown" : structure === "mindmap" ? "bilateral" : "leftRight",
    spacing: "compact",
    theme: virtualTheme,
    relationships: scopedRelationships,
  });

  const virtualDoc = createDocument([virtualSheet], virtualTheme);
  // Copy referenced assets so image badges/thumbnails remain intact if enabled
  virtualDoc.assets = doc.assets;

  const measurer = opts?.measurer ?? new HeadlessTextMeasurer();
  const layout = new LayoutEngine(measurer).compute(virtualDoc, virtualSheet.id, {
    appearance: pitchTheme.isDark ? "dark" : "light",
  });

  return serializeToSvg(virtualDoc, {
    sheetId: virtualSheet.id,
    layout,
    transparentBg: opts?.transparentBg ?? true,
    padding: opts?.padding ?? 24,
    embedImages: opts?.embedImages ?? true,
    ...(opts?.externalImages ? { externalImages: opts.externalImages } : {}),
    appearance: pitchTheme.isDark ? "dark" : "light",
    measurer,
  });
}
