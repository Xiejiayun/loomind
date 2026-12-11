import {
  collectAllTopics,
  collectPitchSlideGrounding,
  compileSmartPitchDeck,
  getLocale,
  getPitchGroundingClaimKey,
  isChineseLocale,
  limitPitchGroundingWarnings,
  richTextToPlainText,
  type GroundedText,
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
 * without grounded metrics, or `quadrant-2x2` without explicit quadrant positions).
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
    const hasQuadrant = slide.blocks.some((b) => b.kind === "quadrant");

    if (!hasVisualMedia && archetype !== "split-insight-visual") {
      set.delete("split-insight-visual");
    }
    if (!hasMetrics && archetype !== "kpi-scorecard") {
      set.delete("kpi-scorecard");
    }
    if (!hasQuote && archetype !== "evidence-quote") {
      set.delete("evidence-quote");
    }
    if (!hasQuadrant && archetype !== "quadrant-2x2") {
      set.delete("quadrant-2x2");
    }
  } else {
    // Without slide inspection, keep non-gated phase-2 targets conservative
    if (archetype !== "split-insight-visual") set.delete("split-insight-visual");
    if (archetype !== "evidence-quote") set.delete("evidence-quote");
    if (archetype !== "kpi-scorecard") set.delete("kpi-scorecard");
    if (archetype !== "quadrant-2x2") set.delete("quadrant-2x2");
  }

  return Array.from(set);
}

interface ExtractedItem extends Pick<GroundedText, "epistemic" | "sourceRefs" | "placeholderPrompt" | "groundingWarning"> {
  title: string;
  bodyText: string;
  annotations?: string[];
  claimKeys?: string[];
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
}

function mergeGrounding(texts: readonly GroundedText[], context?: string): Pick<ExtractedItem, "epistemic" | "sourceRefs" | "placeholderPrompt" | "groundingWarning" | "annotations" | "claimKeys"> {
  const prompts = [...new Set(texts.flatMap((text) => text.placeholderPrompt ? [text.placeholderPrompt] : []))];
  const warnings = [...new Set(texts.flatMap((text) => text.groundingWarning ? [text.groundingWarning] : []))];
  const refs = new Map<string, GroundedText["sourceRefs"][number]>();
  for (const text of texts) for (const ref of text.sourceRefs) {
    refs.set(JSON.stringify([ref.topicId, ref.field, ref.citationId, ref.locator]), ref);
  }
  return {
    // Combining a verified label with an unresolved claim cannot verify the claim.
    epistemic: texts.some((text) => text.epistemic === "placeholder") ? "placeholder"
      : texts.length === 0 || texts.some((text) => text.epistemic === "synthesis") ? "synthesis" : "source",
    sourceRefs: [...refs.values()],
    ...(prompts.length ? { placeholderPrompt: prompts.join(" · ").slice(0, 240) } : {}),
    ...(warnings.length ? { groundingWarning: warnings.join(" · ").slice(0, 240) } : {}),
    annotations: [...warnings, ...prompts],
    claimKeys: texts.map((text) => getPitchGroundingClaimKey(text, context)),
  };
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
  limitNotice: string,
): string | undefined {
  const cleaned = [...new Set(extraLines.map((line) => line.trim()).filter(Boolean))];
  if (cleaned.length === 0) return existing;
  const existingLines = new Set((existing ?? "").split("\n").map((l) => l.trim()).filter(Boolean));
  const novel = cleaned.filter((line) => !existingLines.has(line));
  if (novel.length === 0) return existing;
  const combined = existing?.trim() ? `${existing.trim()}\n${novel.join("\n")}` : novel.join("\n");
  return combined.length <= 2400 ? combined : `${combined.slice(0, 2400 - limitNotice.length - 1)}\n${limitNotice}`;
}

function extractItemsFromBlocks(blocks: SlideBlock[]): ExtractedItem[] {
  const out: ExtractedItem[] = [];
  for (const blk of blocks) {
    if (blk.kind === "cards") {
      for (const card of blk.items) {
        out.push({
          title: card.title,
          bodyText: card.body.text,
          ...mergeGrounding([card.body], card.title),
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
          ...mergeGrounding(item.detail ? [item.detail] : [], item.lead),
          badge: item.badge,
          status: item.status,
        });
      }
    } else if (blk.kind === "timeline") {
      for (const item of blk.items) {
        out.push({
          title: item.title,
          bodyText: item.detail.text,
          ...mergeGrounding([item.detail], item.title),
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
            ...mergeGrounding(row.cells, first.text),
          });
        }
      }
    } else if (blk.kind === "callout") {
      out.push({
        title: blk.label,
        bodyText: blk.content.text,
        ...mergeGrounding([blk.content], blk.label),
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
      const grounding = mergeGrounding(blk.implication ? [blk.implication] : [], blk.attribution);
      out.push({
        title: blk.attribution,
        bodyText: detail,
        ...grounding,
        annotations: [
          ...(grounding.annotations ?? []),
          [blk.attribution, blk.citationId, blk.locator].filter(Boolean).join(" · "),
        ],
        badge: "Quote",
      });
    } else if (blk.kind === "quadrant") {
      const posIndex: Record<"q1" | "q2" | "q3" | "q4", number> = { q1: 0, q2: 1, q3: 2, q4: 3 };
      for (const item of blk.items) {
        const quadLabel = blk.quadrantLabels?.[posIndex[item.quadrant]] ?? item.quadrant.toUpperCase();
        out.push({
          title: item.label,
          bodyText: item.rationale.text,
          ...mergeGrounding([item.rationale], item.label),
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
          ...mergeGrounding(blk.caption ? [blk.caption] : [], blk.mediaKind.toUpperCase()),
          badge: blk.mediaKind,
        });
      }
    }
  }
  return out;
}

/**
 * Converts a slide between compatible archetypes (e.g. bento-grid <->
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
  const preservedQuadrant = slide.blocks.find((b) => b.kind === "quadrant");
  // Layout changes cannot supply missing analytical judgments or verbatim evidence.
  // Keep the original slide intact for direct callers as well as the filtered UI.
  if ((target === "quadrant-2x2" && !preservedQuadrant) || (target === "evidence-quote" && !preservedQuote)) return slide;
  const sourceBlocksForItems =
    target === "executive-thesis" && preservedCallout
      ? slide.blocks.filter((b) => b !== preservedCallout)
      : slide.blocks;
  const items = extractItemsFromBlocks(sourceBlocksForItems);
  const allSourceItems = sourceBlocksForItems === slide.blocks ? items : extractItemsFromBlocks(slide.blocks);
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
  const idFor = (suffix: string) => `${slide.slideId.slice(0, 63 - suffix.length)}-${suffix}`;
  const bounded = (text: string, limit: number) => {
    if (text.length > limit) overflowNoteLines.push(text);
    return text.slice(0, limit);
  };
  const titleFor = (text: string, limit: number) => bounded(text || (isZh ? "条目" : "Item"), limit);
  const badgeFor = (text: string | undefined) => text === undefined ? undefined : bounded(text, 48);
  const retainedClaimKeys = new Set<string>();
  const grounded = (item: ExtractedItem, text = item.bodyText, epistemic = item.epistemic): GroundedText => {
    item.claimKeys?.forEach((key) => retainedClaimKeys.add(key));
    return {
      text: bounded(text, 600),
      epistemic,
      sourceRefs: item.sourceRefs.slice(0, 16),
      ...(item.placeholderPrompt ? { placeholderPrompt: item.placeholderPrompt } : {}),
      ...(item.groundingWarning ? { groundingWarning: item.groundingWarning } : {}),
    };
  };

  if (target === "bento-grid") {
    const cap = 6;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const cards: SlideCardItem[] = kept.map((item, idx) => ({
      id: idFor(`card-${idx + 1}`),
      title: titleFor(item.title, 160),
      badge: badgeFor(item.badge) ?? `0${idx + 1}`,
      ...(item.metric ? { metric: item.metric } : {}),
      ...(item.icon ? { icon: item.icon } : {}),
      ...(item.span ? { span: item.span } : {}),
      ...(item.imageResourceId ? { imageResourceId: item.imageResourceId } : {}),
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      ...(item.imageSourceUrl ? { imageSourceUrl: item.imageSourceUrl } : {}),
      ...(item.imageAlt ? { imageAlt: item.imageAlt } : {}),
      body: grounded(item),
    }));
    nextBlocks = [{ kind: "cards", id: idFor("cards"), items: cards }];
    nextVariant = cards.length === 3 ? "bento-1+2" : cards.length === 4 ? "bento-2x2" : "bento-3col";
  } else if (target === "structured-list") {
    const cap = 5;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    nextBlocks = [
      {
        kind: "bullets",
        id: idFor("bullets"),
        items: kept.map((item) => {
          const metricPrefix = item.metric
            ? `[${item.metric.value}${item.metric.unit ?? ""}${item.metric.delta ? ` ${item.metric.delta}` : ""}] `
            : "";
          const detailText = `${metricPrefix}${item.bodyText && item.bodyText !== item.title ? item.bodyText : ""}`.trim();
          return {
            lead: titleFor(item.title, 180),
            detail: detailText || item.sourceRefs.length || item.placeholderPrompt || item.groundingWarning || item.epistemic !== "source"
              ? grounded(item, detailText)
              : undefined,
            status: item.status,
            badge: badgeFor(item.badge),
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
        timeframe: badgeFor(item.timeframe ?? item.badge),
        title: titleFor(item.title, 140),
        detail: grounded(item, `${item.bodyText}${metricSuffix}`.trim()),
        owner: item.owner,
        status: item.status,
      };
    });
    nextBlocks = [{ kind: "timeline", id: idFor("timeline"), items: timelineItems }];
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
              grounded(item, item.title),
              grounded(item, item.status ?? (isZh ? "待确认" : "TBD"), item.status ? item.epistemic : "placeholder"),
              grounded(item, [item.owner, item.timeframe].filter(Boolean).join(" · ") || "TBD", item.owner || item.timeframe ? item.epistemic : "placeholder"),
              grounded(item, metricTag ? `${item.bodyText} (${metricTag})` : item.bodyText),
            ]
          : [
              grounded(item, item.title),
              grounded(item),
              grounded(item, metricTag ?? item.badge ?? item.status ?? "—", metricTag || item.badge || item.status ? item.epistemic : "synthesis"),
            ],
      };
    });
    nextBlocks = [
      {
        kind: "table",
        id: idFor("table"),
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
      id: idFor("thesis"),
      tone: "thesis",
      label: isZh ? "核心结论" : "Executive Thesis",
      content: {
        text: slide.subheadline || slide.headline,
        epistemic: "synthesis",
        sourceRefs: fallbackRef,
      },
    };
    const cards: SlideCardItem[] = kept.map((item, idx) => ({
      id: idFor(`pillar-${idx + 1}`),
      title: titleFor(item.title, 160),
      badge: badgeFor(item.badge) ?? `0${idx + 1}`,
      ...(item.metric ? { metric: item.metric } : {}),
      ...(item.icon ? { icon: item.icon } : {}),
      body: grounded(item),
    }));
    nextBlocks = [callout, { kind: "cards", id: idFor("pillars"), items: cards }];
    nextVariant = "thesis-plus-pillars";
  } else if (target === "quadrant-2x2" && preservedQuadrant) {
    nextBlocks = [preservedQuadrant];
    overflowItems = extractItemsFromBlocks(slide.blocks.filter((block) => block !== preservedQuadrant));
    nextVariant = "labeled-quadrants";
  } else if (target === "kpi-scorecard") {
    const cap = 4;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const cards: SlideCardItem[] = kept.map((item, idx) => ({
      id: idFor(`kpi-${idx + 1}`),
      title: titleFor(item.title, 160),
      badge: badgeFor(item.badge) ?? (isZh ? "关键指标" : "KPI"),
      metric: item.metric ?? {
        value: isZh ? "待确认" : "TBD",
      },
      body: grounded(item, item.bodyText, item.metric ? item.epistemic : "placeholder"),
    }));
    nextBlocks = [{ kind: "cards", id: idFor("kpi-cards"), items: cards }];
    if (preservedCallout) nextBlocks.push(preservedCallout);
    nextVariant = cards.length === 4 ? "4-up-strip" : "3-up-hero";
  } else if (target === "evidence-quote" && preservedQuote) {
    const supportingItem = extractItemsFromBlocks(slide.blocks.filter((block) => block !== preservedQuote))[0];
    const implication: SlideBlock = preservedCallout ?? {
      kind: "callout",
      id: idFor("implication"),
      tone: "thesis",
      label: isZh ? "核心启示" : "So What / Implication",
      content: !slide.subheadline && supportingItem ? grounded(supportingItem) : {
        text: bounded(slide.subheadline || slide.headline, 600),
        epistemic: "synthesis",
        sourceRefs: fallbackRef,
      },
    };
    nextBlocks = [preservedQuote, implication];
    overflowItems = extractItemsFromBlocks(slide.blocks.filter((block) => block !== preservedQuote && block !== preservedCallout));
    nextVariant = "evidence-plus-implication";
  } else if (target === "split-insight-visual" && preservedMedia) {
    const cap = 4;
    const kept = safeItems.slice(0, cap);
    overflowItems = safeItems.slice(cap);
    const bullets: SlideBlock = {
      kind: "bullets",
      id: idFor("insights"),
      items: kept.map((item) => ({
        lead: titleFor(item.title, 180),
        detail:
          item.bodyText !== item.title || item.sourceRefs.length || item.epistemic !== "source" || item.placeholderPrompt || item.groundingWarning
            ? grounded(item, item.bodyText === item.title ? "" : item.bodyText)
            : undefined,
        status: item.status,
        badge: badgeFor(item.badge),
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
      id: idFor("diagram"),
      rootTopicId: slide.sourceTopicIds[0] ?? "root",
      maxDepth: 2,
    };
    const bullets: SlideBlock = {
      kind: "bullets",
      id: idFor("bullets"),
      items: kept.map((item) => ({
        lead: titleFor(item.title, 180),
        detail:
          item.bodyText !== item.title || item.sourceRefs.length || item.epistemic !== "source" || item.placeholderPrompt || item.groundingWarning
            ? grounded(item, item.bodyText === item.title ? "" : item.bodyText)
            : undefined,
        status: item.status,
        badge: badgeFor(item.badge),
      })),
    };
    nextBlocks = [bullets, diagram];
    nextVariant = "diagram-right-60";
  }

  // Captions alone cannot preserve a chart's categories, values, units or image
  // identity. Canonical delivery renders at most three blocks even though the
  // storage schema permits four, so record every extra visual in bounded notes.
  for (const media of slide.blocks.filter((block) => block.kind === "visual-media")) {
    if (nextBlocks.includes(media)) continue;
    if (nextBlocks.length < 3) {
      nextBlocks = [...nextBlocks, media];
    } else {
      overflowNoteLines.push(`${isZh ? "补充视觉数据（版式容量限制）" : "Additional visual data (layout capacity reached)"}: ${JSON.stringify(media)}`);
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

  // Grounding metadata is visible in Studio, while exported PPTX keeps it in
  // speaker notes. Repeated layout changes must not drop or duplicate caveats.
  const caveatsAndSources = [...slide.speakerNotes.caveatsAndSources];
  const diagramCaptions = slide.blocks.flatMap((block) => block.kind === "subtree-diagram" && block.caption ? [block.caption] : []);
  const annotations = new Set([
    ...allSourceItems.flatMap((item) => item.annotations ?? []),
    ...(mergeGrounding(diagramCaptions).annotations ?? []),
  ]);
  for (const item of allSourceItems) {
    if (!item.metric) continue;
    const metric = item.metric;
    annotations.add([
      `${isZh ? "指标" : "Metric"}: ${item.title} — ${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`,
      metric.delta ? `${isZh ? "变化" : "Change"}: ${metric.delta}` : undefined,
      metric.sample ? `${isZh ? "样本" : "Sample"}: ${metric.sample}` : undefined,
    ].filter(Boolean).join("; "));
  }
  const overflowRefs = [
    ...safeItems.flatMap((item) => item.sourceRefs.slice(16)),
    ...overflowItems.flatMap((item) => item.sourceRefs),
  ];
  for (const ref of overflowRefs) {
    annotations.add(`${isZh ? "补充来源" : "Additional source"}: ${ref.topicId}${ref.citationId ? ` / ${ref.citationId}` : ""}${ref.locator ? ` (${ref.locator})` : ""}`);
  }
  for (const annotation of annotations) {
    if (caveatsAndSources.includes(annotation)) continue;
    if (caveatsAndSources.length < 10 && annotation.length <= 280) caveatsAndSources.push(annotation);
    else overflowNoteLines.push(annotation);
  }
  const nextOverflowText = appendSpeakerOverflow(
    slide.speakerNotes.overflowText,
    overflowNoteLines,
    isZh ? "[部分内容超过备注容量，请核对原始资料后再交付。]" : "[Some detail exceeds the notes limit. Review the original material before delivery.]",
  );

  const converted: PitchSlideV2 = {
    ...slide,
    archetype: target,
    variant: nextVariant ?? slide.variant,
    blocks: nextBlocks,
    speakerNotes: { ...slide.speakerNotes, overflowText: nextOverflowText, caveatsAndSources },
    userEdited: true,
  };
  const retainedWarnings = collectPitchSlideGrounding(converted).warnings;
  for (const warning of retainedWarnings) if (warning.claimKey) retainedClaimKeys.add(warning.claimKey);
  const retainedKeys = new Set(retainedWarnings.map((warning) => warning.key));
  const removedWarnings = collectPitchSlideGrounding(slide).warnings.filter((warning) =>
    warning.claimKey ? !retainedClaimKeys.has(warning.claimKey) : !retainedKeys.has(warning.key),
  );
  if (removedWarnings.length) {
    converted.groundingWarnings = limitPitchGroundingWarnings([
      ...(converted.groundingWarnings ?? []),
      ...removedWarnings.map((warning) => ({ ...warning, key: `overflow:${warning.key}` })),
    ]);
  }
  return converted;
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
