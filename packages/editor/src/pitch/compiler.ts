import {
  collectAllTopics,
  compileSmartPitchDeck,
  getLocale,
  isChineseLocale,
  richTextToPlainText,
  type InlineAsset,
  type Locale,
  type MindmapDocument,
  type MindmapSheet,
  type MindmapTaskStatus,
  type MindmapTopic,
  type PitchDeckV2,
  type PitchSlideV2,
  type PitchStorySlideConfig,
  type PresentationThemeId,
  type SlideArchetype,
  type SlideBlock,
  type SlideCardItem,
  type SlideTimelineItem,
} from "@loomind/core";
import { resolveInlineAssetImageSrc } from "../canvas/image-utils.js";
import { getEditorMessages } from "../i18n.js";

export interface ResolveActivePitchDeckOptions {
  sheetId?: string;
  locale?: Locale;
  appearance?: "light" | "dark";
  themeId?: PresentationThemeId;
}

/**
 * Resolves the active PitchDeckV2 for a sheet: returns persisted `sheet.pitchDeck`
 * if present and non-empty, otherwise runs `@loomind/core`'s deterministic 0ms
 * offline `compileSmartPitchDeck(doc, opts)`.
 */
export function resolveActivePitchDeck(
  doc: MindmapDocument,
  opts?: ResolveActivePitchDeckOptions,
): PitchDeckV2 {
  const sheet: MindmapSheet =
    doc.sheets.find((s) => s.id === (opts?.sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];

  if (sheet.pitchDeck && sheet.pitchDeck.slides.length > 0) {
    if (opts?.themeId && sheet.pitchDeck.theme.themeId !== opts.themeId) {
      return {
        ...sheet.pitchDeck,
        theme: { ...sheet.pitchDeck.theme, themeId: opts.themeId },
      };
    }
    return sheet.pitchDeck;
  }

  return compileSmartPitchDeck(doc, {
    sheetId: sheet.id,
    locale: opts?.locale ?? getLocale(),
    appearance: opts?.appearance,
    themeId: opts?.themeId,
  });
}

const ARCHETYPE_SWITCH_GROUPS: ReadonlyArray<readonly SlideArchetype[]> = [
  ["bento-grid", "structured-list", "timeline-roadmap"],
  ["comparison-matrix", "risk-action-plan", "structured-list"],
  ["executive-thesis", "bento-grid", "structured-list"],
  ["subtree-spotlight", "structured-list", "bento-grid"],
  ["kpi-scorecard", "bento-grid", "structured-list"],
  ["quadrant-2x2", "bento-grid", "structured-list", "comparison-matrix"],
  ["split-insight-visual", "structured-list", "bento-grid"],
  ["evidence-quote", "executive-thesis", "structured-list"],
];

/**
 * Returns the compatible target archetypes for lossless 1-click switching on a slide,
 * enforcing strict eligibility gates when `slide` is provided (e.g. never offering
 * `split-insight-visual` without an existing `visual-media` block, or `kpi-scorecard`
 * without grounded metrics, or `quadrant-2x2` unless quadrant/matrix items exist).
 */
export function getCompatibleArchetypes(
  archetype: SlideArchetype,
  slide?: PitchSlideV2,
): SlideArchetype[] {
  if (archetype === "hero-cover" || archetype === "section-divider") {
    return [archetype];
  }
  const set = new Set<SlideArchetype>([archetype]);
  for (const group of ARCHETYPE_SWITCH_GROUPS) {
    if (group.includes(archetype)) {
      for (const a of group) set.add(a);
    }
  }

  if (slide) {
    const hasVisualMedia = slide.blocks.some((b) => b.kind === "visual-media");
    const hasMetrics = slide.blocks.some(
      (b) => b.kind === "cards" && b.items.some((it) => Boolean(it.metric)),
    );
    const hasQuote = slide.blocks.some((b) => b.kind === "quote");
    const hasQuadrantOrMatrix =
      slide.archetype === "quadrant-2x2" ||
      slide.archetype === "comparison-matrix" ||
      slide.blocks.some((b) => b.kind === "quadrant" || b.kind === "table");

    if (!hasVisualMedia && archetype !== "split-insight-visual") {
      set.delete("split-insight-visual");
    }
    if (!hasMetrics && archetype !== "kpi-scorecard") {
      set.delete("kpi-scorecard");
    }
    if (!hasQuote && archetype !== "evidence-quote") {
      set.delete("evidence-quote");
    }
    if (!hasQuadrantOrMatrix && archetype !== "quadrant-2x2") {
      set.delete("quadrant-2x2");
    }
  } else {
    // Without slide inspection, keep non-gated phase-2 targets conservative
    if (archetype !== "split-insight-visual") set.delete("split-insight-visual");
    if (archetype !== "evidence-quote") set.delete("evidence-quote");
    if (archetype !== "kpi-scorecard") set.delete("kpi-scorecard");
  }

  return Array.from(set);
}

interface ExtractedItem {
  title: string;
  bodyText: string;
  epistemic: "source" | "synthesis" | "placeholder";
  sourceRefs: Array<{ topicId: string; field?: "title" | "subtitle" | "note" | "property" | "task" | "callout" | "summary" | "relationship" | "citation"; citationId?: string; locator?: string }>;
  badge?: string;
  status?: MindmapTaskStatus;
  owner?: string;
  timeframe?: string;
  metric?: SlideCardItem["metric"];
  icon?: string;
  span?: 1 | 2;
  imageResourceId?: string;
  imageUrl?: string;
  imageSourceUrl?: string;
  imageAlt?: string;
  extraCells?: Array<{ text: string; epistemic: "source" | "synthesis" | "placeholder"; sourceRefs: Array<{ topicId: string; field?: "title" | "subtitle" | "note" | "property" | "task" | "callout" | "summary" | "relationship" | "citation"; citationId?: string; locator?: string }> }>;
}

function formatOverflowItemLine(item: ExtractedItem): string {
  const parts: string[] = [];
  if (item.badge) parts.push(`[${item.badge}]`);
  parts.push(item.title);
  if (item.metric) {
    parts.push(`(${item.metric.value}${item.metric.unit ?? ""}${item.metric.delta ? ` ${item.metric.delta}` : ""})`);
  }
  if (item.bodyText && item.bodyText !== item.title) {
    parts.push(`: ${item.bodyText}`);
  }
  return parts.join(" ");
}

function appendSpeakerOverflow(
  existing: string | undefined,
  extraLines: string[],
): string | undefined {
  const cleaned = extraLines.map((line) => line.trim()).filter(Boolean);
  if (cleaned.length === 0) return existing;
  const existingLines = new Set((existing ?? "").split("\n").map((l) => l.trim()).filter(Boolean));
  const novel = cleaned.filter((line) => !existingLines.has(line));
  if (novel.length === 0) return existing;
  const combined = existing?.trim() ? `${existing.trim()}\n${novel.join("\n")}` : novel.join("\n");
  return combined.slice(0, 2400);
}

function extractItemsFromBlocks(blocks: SlideBlock[]): ExtractedItem[] {
  const out: ExtractedItem[] = [];
  for (const blk of blocks) {
    if (blk.kind === "cards") {
      for (const card of blk.items) {
        out.push({
          title: card.title,
          bodyText: card.body.text,
          epistemic: card.body.epistemic,
          sourceRefs: card.body.sourceRefs,
          badge: card.badge,
          metric: card.metric,
          icon: card.icon,
          span: card.span,
          imageResourceId: card.imageResourceId,
          imageUrl: card.imageUrl,
          imageSourceUrl: card.imageSourceUrl,
          imageAlt: card.imageAlt,
        });
      }
    } else if (blk.kind === "bullets") {
      for (const item of blk.items) {
        out.push({
          title: item.lead,
          bodyText: item.detail?.text ?? item.lead,
          epistemic: item.detail?.epistemic ?? "source",
          sourceRefs: item.detail?.sourceRefs ?? [],
          badge: item.badge,
          status: item.status,
        });
      }
    } else if (blk.kind === "timeline") {
      for (const item of blk.items) {
        out.push({
          title: item.title,
          bodyText: item.detail.text,
          epistemic: item.detail.epistemic,
          sourceRefs: item.detail.sourceRefs,
          badge: item.timeframe ?? item.step,
          status: item.status,
          owner: item.owner,
          timeframe: item.timeframe,
        });
      }
    } else if (blk.kind === "table") {
      for (const row of blk.rows) {
        const first = row.cells[0];
        const rest = row.cells
          .slice(1)
          .map((c) => c.text)
          .filter(Boolean)
          .join(" · ");
        if (first) {
          out.push({
            title: first.text,
            bodyText: rest || first.text,
            epistemic: first.epistemic,
            sourceRefs: row.cells.flatMap((c) => c.sourceRefs).slice(0, 8),
            extraCells: row.cells.slice(1),
          });
        }
      }
    } else if (blk.kind === "callout") {
      out.push({
        title: blk.label,
        bodyText: blk.content.text,
        epistemic: blk.content.epistemic,
        sourceRefs: blk.content.sourceRefs,
        badge: blk.tone,
      });
    } else if (blk.kind === "quote") {
      const detail = [
        `"${blk.verbatim}"`,
        `— ${blk.attribution}${blk.locator ? ` (${blk.locator})` : ""}`,
        blk.implication?.text,
      ]
        .filter(Boolean)
        .join(" ");
      out.push({
        title: blk.attribution,
        bodyText: detail,
        epistemic: blk.implication?.epistemic ?? "source",
        sourceRefs: blk.implication?.sourceRefs ?? [],
        badge: "Quote",
      });
    } else if (blk.kind === "quadrant") {
      const posIndex: Record<"q1" | "q2" | "q3" | "q4", number> = { q1: 0, q2: 1, q3: 2, q4: 3 };
      for (const item of blk.items) {
        const quadLabel = blk.quadrantLabels?.[posIndex[item.quadrant]] ?? item.quadrant.toUpperCase();
        out.push({
          title: item.label,
          bodyText: item.rationale.text,
          epistemic: item.rationale.epistemic,
          sourceRefs: item.rationale.sourceRefs,
          badge: item.badge ?? quadLabel,
        });
      }
    } else if (blk.kind === "visual-media") {
      const mediaDetail =
        blk.caption?.text ??
        (blk.mediaKind === "equation" && blk.latex
          ? blk.latex
          : blk.mediaKind === "chart" && blk.categories
            ? blk.categories.join(" / ")
            : "");
      if (mediaDetail) {
        out.push({
          title: blk.mediaKind.toUpperCase(),
          bodyText: mediaDetail,
          epistemic: blk.caption?.epistemic ?? "source",
          sourceRefs: blk.caption?.sourceRefs ?? [],
          badge: blk.mediaKind,
        });
      }
    }
  }
  return out;
}

/**
 * Losslessly converts a slide between compatible archetypes (e.g. bento-grid <->
 * structured-list <-> timeline-roadmap <-> comparison-matrix <-> risk-action-plan)
 * while preserving source references, metrics, auxiliary blocks, overflow items,
 * speaker notes, and epistemic tags.
 */
export function convertSlideArchetype(
  slide: PitchSlideV2,
  target: SlideArchetype,
  locale: Locale = getLocale(),
): PitchSlideV2 {
  if (slide.archetype === target) return slide;
  const isZh = isChineseLocale(locale);
  const preservedDiagram = slide.blocks.find((b) => b.kind === "subtree-diagram");
  const preservedCallout = slide.blocks.find((b) => b.kind === "callout");
  const preservedMedia = slide.blocks.find((b) => b.kind === "visual-media");
  const preservedQuote = slide.blocks.find((b) => b.kind === "quote");
  const sourceBlocksForItems =
    target === "executive-thesis" && preservedCallout
      ? slide.blocks.filter((b) => b !== preservedCallout)
      : slide.blocks;
  const items = extractItemsFromBlocks(sourceBlocksForItems);
  const fallbackRef = slide.sourceTopicIds[0] ? [{ topicId: slide.sourceTopicIds[0], field: "title" as const }] : [];

  const safeItems: ExtractedItem[] =
    items.length > 0
      ? items
      : [
          {
            title: slide.headline,
            bodyText: slide.subheadline || slide.headline,
            epistemic: "synthesis",
            sourceRefs: fallbackRef,
          },
        ];

  let nextBlocks: SlideBlock[] = slide.blocks;
  let nextVariant: string | undefined;
  let overflowItems: ExtractedItem[] = [];
  const overflowNoteLines: string[] = [];

  if (target === "bento-grid") {
    const cap = 6;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const cards: SlideCardItem[] = kept.map((item, idx) => ({
      id: `${slide.slideId}-card-${idx + 1}`,
      title: item.title,
      badge: item.badge ?? `0${idx + 1}`,
      ...(item.metric ? { metric: item.metric } : {}),
      ...(item.icon ? { icon: item.icon } : {}),
      ...(item.span ? { span: item.span } : {}),
      ...(item.imageResourceId ? { imageResourceId: item.imageResourceId } : {}),
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      ...(item.imageSourceUrl ? { imageSourceUrl: item.imageSourceUrl } : {}),
      ...(item.imageAlt ? { imageAlt: item.imageAlt } : {}),
      body: {
        text: item.bodyText,
        epistemic: item.epistemic,
        sourceRefs: item.sourceRefs.slice(0, 8),
      },
    }));
    nextBlocks = [{ kind: "cards", id: `${slide.slideId}-cards`, items: cards }];
    nextVariant = cards.length === 3 ? "bento-1+2" : cards.length === 4 ? "bento-2x2" : "bento-3col";
  } else if (target === "structured-list") {
    const cap = 5;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    nextBlocks = [
      {
        kind: "bullets",
        id: `${slide.slideId}-bullets`,
        items: kept.map((item) => {
          const metricPrefix = item.metric
            ? `[${item.metric.value}${item.metric.unit ?? ""}${item.metric.delta ? ` ${item.metric.delta}` : ""}] `
            : "";
          const detailText = `${metricPrefix}${item.bodyText && item.bodyText !== item.title ? item.bodyText : ""}`.trim();
          return {
            lead: item.title,
            detail: detailText
              ? {
                  text: detailText,
                  epistemic: item.epistemic,
                  sourceRefs: item.sourceRefs.slice(0, 8),
                }
              : undefined,
            status: item.status,
            badge: item.badge,
          };
        }),
      },
    ];
    nextVariant = "clean-list";
  } else if (target === "timeline-roadmap") {
    const cap = 5;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const timelineItems: SlideTimelineItem[] = kept.map((item, idx) => {
      const metricSuffix = item.metric ? ` (${item.metric.value}${item.metric.unit ?? ""})` : "";
      return {
        step: `0${idx + 1}`,
        timeframe: item.timeframe ?? item.badge,
        title: item.title,
        detail: {
          text: `${item.bodyText}${metricSuffix}`.trim(),
          epistemic: item.epistemic,
          sourceRefs: item.sourceRefs.slice(0, 8),
        },
        owner: item.owner,
        status: item.status,
      };
    });
    nextBlocks = [{ kind: "timeline", id: `${slide.slideId}-timeline`, items: timelineItems }];
    nextVariant = "horizontal-stepper";
  } else if (target === "comparison-matrix" || target === "risk-action-plan") {
    const cap = 6;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const isRisk = target === "risk-action-plan";
    const columns = isRisk
      ? isZh
        ? ["事项 / 风险", "状态", "负责人 / 节点", "说明"]
        : ["Item / Risk", "Status", "Owner / Timing", "Detail"]
      : isZh
        ? ["维度 / 选项", "核心要点", "状态 / 标签"]
        : ["Option / Item", "Key Takeaway", "Tag / Status"];
    const rows = kept.map((item) => {
      const metricTag = item.metric ? `${item.metric.value}${item.metric.unit ?? ""}` : undefined;
      return {
        highlight: item.status === "blocked",
        cells: isRisk
          ? [
              { text: item.title, epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) },
              { text: item.status ?? (isZh ? "待确认" : "Open"), epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) },
              {
                text: [item.owner, item.timeframe].filter(Boolean).join(" · ") || "TBD",
                epistemic: (item.owner || item.timeframe ? item.epistemic : "placeholder") as "source" | "synthesis" | "placeholder",
                sourceRefs: item.sourceRefs.slice(0, 6),
              },
              {
                text: metricTag ? `${item.bodyText} (${metricTag})` : item.bodyText,
                epistemic: item.epistemic,
                sourceRefs: item.sourceRefs.slice(0, 6),
              },
            ]
          : [
              { text: item.title, epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) },
              { text: item.bodyText, epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) },
              { text: metricTag ?? item.badge ?? item.status ?? "—", epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) },
            ],
      };
    });
    nextBlocks = [
      {
        kind: "table",
        id: `${slide.slideId}-table`,
        tableRole: isRisk ? "action" : "comparison",
        columns,
        rows,
      },
    ];
    nextVariant = isRisk ? "owner-table" : "structured-table";
  } else if (target === "executive-thesis") {
    const cap = 4;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const callout: SlideBlock = preservedCallout ?? {
      kind: "callout",
      id: `${slide.slideId}-thesis`,
      tone: "thesis",
      label: isZh ? "核心结论" : "Executive Thesis",
      content: {
        text: slide.subheadline || slide.headline,
        epistemic: "synthesis",
        sourceRefs: fallbackRef,
      },
    };
    const cards: SlideCardItem[] = kept.map((item, idx) => ({
      id: `${slide.slideId}-pillar-${idx + 1}`,
      title: item.title,
      badge: item.badge ?? `0${idx + 1}`,
      ...(item.metric ? { metric: item.metric } : {}),
      ...(item.icon ? { icon: item.icon } : {}),
      body: {
        text: item.bodyText,
        epistemic: item.epistemic,
        sourceRefs: item.sourceRefs.slice(0, 8),
      },
    }));
    nextBlocks = [callout, { kind: "cards", id: `${slide.slideId}-pillars`, items: cards }];
    nextVariant = "thesis-plus-pillars";
  } else if (target === "quadrant-2x2") {
    const cap = 8;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const ensured: ExtractedItem[] =
      kept.length >= 2
        ? kept
        : [
            ...kept,
            {
              title: isZh ? "补充评估项" : "Secondary Candidate",
              bodyText: slide.subheadline || slide.headline,
              epistemic: "placeholder" as const,
              sourceRefs: fallbackRef,
            },
          ];
    const positions = ["q1", "q2", "q3", "q4"] as const;
    nextBlocks = [
      {
        kind: "quadrant",
        id: `${slide.slideId}-quadrant`,
        xAxis: isZh ? ["低投入", "高投入"] : ["Lower Effort", "Higher Effort"],
        yAxis: isZh ? ["低影响", "高影响"] : ["Lower Impact", "Higher Impact"],
        quadrantLabels: isZh
          ? ["优先速赢", "战略押注", "观察跟进", "常规优化"]
          : ["Quick Wins", "Strategic Bets", "Monitor", "Fill-Ins"],
        items: ensured.map((item, idx) => ({
          id: `${slide.slideId}-q-${idx + 1}`,
          label: item.title.slice(0, 120),
          quadrant: positions[idx % 4],
          rationale: {
            text: item.bodyText.slice(0, 600),
            epistemic: item.epistemic,
            sourceRefs: item.sourceRefs.slice(0, 8),
          },
          ...(item.badge ? { badge: item.badge.slice(0, 48) } : {}),
        })),
      },
    ];
    nextVariant = "impact-effort";
  } else if (target === "kpi-scorecard") {
    const cap = 4;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const cards: SlideCardItem[] = kept.map((item, idx) => ({
      id: `${slide.slideId}-kpi-${idx + 1}`,
      title: item.title,
      badge: item.badge ?? (isZh ? "关键指标" : "KPI"),
      metric: item.metric ?? {
        value: item.badge ?? "TBD",
      },
      body: {
        text: item.bodyText,
        epistemic: item.metric ? item.epistemic : "placeholder",
        sourceRefs: item.sourceRefs.slice(0, 8),
      },
    }));
    nextBlocks = [{ kind: "cards", id: `${slide.slideId}-kpi-cards`, items: cards }];
    if (preservedCallout) nextBlocks.push(preservedCallout);
    nextVariant = cards.length === 4 ? "4-up-strip" : "3-up-hero";
  } else if (target === "evidence-quote") {
    const quote: SlideBlock = preservedQuote ?? {
      kind: "quote",
      id: `${slide.slideId}-quote`,
      verbatim: safeItems[0]?.bodyText || slide.headline,
      attribution: safeItems[0]?.title || (isZh ? "来源引证" : "Primary Source"),
      implication: {
        text: slide.subheadline || slide.headline,
        epistemic: safeItems[0]?.epistemic ?? "synthesis",
        sourceRefs: safeItems[0]?.sourceRefs.slice(0, 8) ?? fallbackRef,
      },
    };
    const implication: SlideBlock = preservedCallout ?? {
      kind: "callout",
      id: `${slide.slideId}-implication`,
      tone: "thesis",
      label: isZh ? "核心启示" : "So What / Implication",
      content: {
        text: slide.subheadline || safeItems[1]?.bodyText || slide.headline,
        epistemic: "synthesis",
        sourceRefs: fallbackRef,
      },
    };
    nextBlocks = [quote, implication];
    nextVariant = "evidence-plus-implication";
  } else if (target === "split-insight-visual" && preservedMedia) {
    const cap = 4;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const bullets: SlideBlock = {
      kind: "bullets",
      id: `${slide.slideId}-insights`,
      items: kept.map((item) => ({
        lead: item.title,
        detail:
          item.bodyText && item.bodyText !== item.title
            ? { text: item.bodyText, epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) }
            : undefined,
        status: item.status,
        badge: item.badge,
      })),
    };
    nextBlocks = [bullets, preservedMedia];
    nextVariant = "media-right";
  } else if (target === "subtree-spotlight") {
    const cap = 4;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const diagram: SlideBlock = preservedDiagram ?? {
      kind: "subtree-diagram",
      id: `${slide.slideId}-diagram`,
      rootTopicId: slide.sourceTopicIds[0] ?? "root",
      maxDepth: 2,
    };
    const bullets: SlideBlock = {
      kind: "bullets",
      id: `${slide.slideId}-bullets`,
      items: kept.map((item) => ({
        lead: item.title,
        detail:
          item.bodyText && item.bodyText !== item.title
            ? { text: item.bodyText, epistemic: item.epistemic, sourceRefs: item.sourceRefs.slice(0, 6) }
            : undefined,
        status: item.status,
        badge: item.badge,
      })),
    };
    nextBlocks = [bullets, diagram];
    nextVariant = "diagram-right-60";
  }

  // Preserve visual-media or quote blocks when the target archetype has room (<= 2 blocks) or record in overflow notes
  if (preservedMedia && !nextBlocks.some((b) => b.kind === "visual-media")) {
    if (nextBlocks.length < 2) {
      nextBlocks = [...nextBlocks, preservedMedia];
    } else if (preservedMedia.caption?.text) {
      overflowNoteLines.push(`[${preservedMedia.mediaKind}] ${preservedMedia.caption.text}`);
    }
  }
  if (preservedQuote && !nextBlocks.some((b) => b.kind === "quote")) {
    overflowNoteLines.push(
      `"${preservedQuote.verbatim}" — ${preservedQuote.attribution}${preservedQuote.implication ? ` (${preservedQuote.implication.text})` : ""}`,
    );
  }
  for (const extra of overflowItems) {
    overflowNoteLines.push(formatOverflowItemLine(extra));
  }

  const nextOverflowText = appendSpeakerOverflow(slide.speakerNotes.overflowText, overflowNoteLines);

  return {
    ...slide,
    archetype: target,
    variant: nextVariant ?? slide.variant,
    blocks: nextBlocks,
    speakerNotes:
      nextOverflowText !== slide.speakerNotes.overflowText
        ? { ...slide.speakerNotes, overflowText: nextOverflowText }
        : slide.speakerNotes,
    userEdited: true,
  };
}

export type PitchSlideLayout = "cover" | "toc-grid" | "bullet-list" | "split-media";

export interface PitchBullet {
  id: string;
  text: string;
  subItems: string[];
  taskStatus?: MindmapTaskStatus;
}

export interface PitchSlide {
  id: string;
  layout: PitchSlideLayout;
  title: string;
  subtitle?: string;
  bullets: PitchBullet[];
  note?: string;
  imageDataUrl?: string;
  imageAspect?: number;
  sourceTopicId?: string;
  accentIndex: number;
  /** Zero-based branch offset so paginated TOCs keep their numbering and colors. */
  tocStartIndex?: number;
}

const MAX_BULLETS_PER_SLIDE = 6;

function flattenDeepSubItems(topic: MindmapTopic, depth = 0, out: string[] = []): string[] {
  if (depth >= 4 || out.length >= 16) return out;
  for (const child of topic.children) {
    const prefix = depth > 0 ? `${"· ".repeat(depth)}` : "";
    out.push(`${prefix}${richTextToPlainText(child.title)}`);
    if (child.children.length > 0) flattenDeepSubItems(child, depth + 1, out);
  }
  return out;
}

export function buildDefaultPitchPlan(doc: MindmapDocument, sheetId?: string): PitchStorySlideConfig[] {
  const sheet: MindmapSheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  return sheet.rootTopic.children.map((branch, idx) => ({
    id: `plan-${branch.id}-${idx}`,
    topicId: branch.id,
  }));
}

export function compilePitchDeck(doc: MindmapDocument, sheetId?: string, locale: Locale = getLocale()): PitchSlide[] {
  const t = getEditorMessages(locale);
  const sheet: MindmapSheet =
    doc.sheets.find((s) => s.id === (sheetId ?? doc.activeSheetId)) ?? doc.sheets[0];
  const root = sheet.rootTopic;
  const topicMap = collectAllTopics(sheet);
  const slides: PitchSlide[] = [];

  const assetInfo = (topic: MindmapTopic): { url: string; aspect: number } | undefined => {
    if (!topic.image) return undefined;
    const asset: InlineAsset | undefined = doc.assets[topic.image.resourceId];
    if (!asset) return undefined;
    const url = resolveInlineAssetImageSrc(asset);
    if (!url) return undefined;
    const aspect = asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 4 / 3;
    return { url, aspect };
  };

  // Resolve active branch entries from persisted Director's Cut pitchPlan or default root.children
  const resolvedConfigs: Array<{ topic: MindmapTopic; cfg?: PitchStorySlideConfig }> =
    sheet.pitchPlan && sheet.pitchPlan.slides.length > 0
      ? sheet.pitchPlan.slides
          .filter((cfg) => !cfg.hidden)
          .flatMap((cfg) => {
            const topic = topicMap.get(cfg.topicId);
            return topic ? [{ topic, cfg }] : [];
          })
      : root.children.map((topic) => ({ topic }));

  // 1. Cover slide
  const rootTitle = richTextToPlainText(root.title);
  slides.push({
    id: `slide-cover-${sheet.id}`,
    layout: "cover",
    title: rootTitle,
    subtitle:
      root.subtitle ??
      (sheet.title !== rootTitle
        ? t.pitch.coverWithSheet(sheet.title, resolvedConfigs.length)
        : t.pitch.coverSections(resolvedConfigs.length)),
    bullets: resolvedConfigs.slice(0, 6).map(({ topic, cfg }) => ({
      id: topic.id,
      text: cfg?.customTitle || richTextToPlainText(topic.title),
      subItems: [],
    })),
    note: root.note?.text,
    sourceTopicId: root.id,
    accentIndex: 0,
  });

  // 2. TOC grids fit two rows of three cards in the exported slide.
  const tocPages = Math.ceil(resolvedConfigs.length / MAX_BULLETS_PER_SLIDE);
  for (let p = 0; p < tocPages; p++) {
    const startIndex = p * MAX_BULLETS_PER_SLIDE;
    slides.push({
      id: `slide-toc-${sheet.id}-${p}`,
      layout: "toc-grid",
      title: tocPages > 1 ? `${t.pitch.tocTitle} (${p + 1}/${tocPages})` : t.pitch.tocTitle,
      subtitle: richTextToPlainText(root.title),
      bullets: resolvedConfigs.slice(startIndex, startIndex + MAX_BULLETS_PER_SLIDE).map(({ topic, cfg }) => ({
        id: topic.id,
        text: cfg?.customTitle || richTextToPlainText(topic.title),
        subItems: topic.children.slice(0, 3).map((g) => richTextToPlainText(g.title)),
      })),
      accentIndex: 0,
      tocStartIndex: startIndex,
    });
  }

  // 3. Branch content slides (auto-paginate & split-media if image or long note)
  resolvedConfigs.forEach(({ topic: branch, cfg }, idx) => {
    const branchTitle = cfg?.customTitle?.trim() || richTextToPlainText(branch.title);
    const deep = Boolean(cfg?.includeDeepChildren);
    const allBullets: PitchBullet[] = branch.children.map((c) => ({
      id: c.id,
      text: richTextToPlainText(c.title),
      subItems: deep ? flattenDeepSubItems(c) : c.children.map((g) => richTextToPlainText(g.title)),
      taskStatus: c.task?.status,
    }));

    const media = assetInfo(branch);
    const noteText = cfg?.customNote ?? branch.note?.text;
    const hasSplit = Boolean(media || noteText);

    if (allBullets.length === 0) {
      slides.push({
        id: `slide-${branch.id}`,
        layout: hasSplit ? "split-media" : "bullet-list",
        title: branchTitle,
        subtitle: branch.subtitle,
        bullets: [],
        note: noteText,
        imageDataUrl: media?.url,
        imageAspect: media?.aspect,
        sourceTopicId: branch.id,
        accentIndex: idx,
      });
      return;
    }

    const totalPages = Math.ceil(allBullets.length / MAX_BULLETS_PER_SLIDE);
    for (let p = 0; p < totalPages; p++) {
      const chunk = allBullets.slice(p * MAX_BULLETS_PER_SLIDE, (p + 1) * MAX_BULLETS_PER_SLIDE);
      slides.push({
        id: `slide-${branch.id}-${p}`,
        layout: p === 0 && hasSplit ? "split-media" : "bullet-list",
        title: totalPages > 1 ? `${branchTitle} (${p + 1}/${totalPages})` : branchTitle,
        subtitle: branch.subtitle,
        bullets: chunk,
        note: noteText,
        imageDataUrl: p === 0 ? media?.url : undefined,
        imageAspect: p === 0 ? media?.aspect : undefined,
        sourceTopicId: branch.id,
        accentIndex: idx,
      });
    }
  });

  return slides;
}
