import {
  findTopicLocation,
  getLocale,
  isChineseLocale,
  richTextToPlainText,
  sanitizeSafeHref,
  type Locale,
  type MindmapDocument,
  type MindmapSheet,
  type PitchSlideV2,
  type TopicCitation,
  type TopicProperty,
} from "@loomind/core";
import { buildAiProposals, type AiProposalItem } from "../proposals.js";
import type { AiSafeCommand } from "../protocol.js";

// ============================================================================
// Atomic Slide -> Mindmap Spatial Diff Write-Back (@loomind/ai)
// Emits explicit, reviewable AiProposalItem[] via buildAiProposals — NEVER
// mutates the MindmapDocument directly.
// ============================================================================

export type SlideWriteBackAction = "all" | "metrics" | "risks" | "citations";

export interface BuildSlideWriteBackOptions {
  action?: SlideWriteBackAction;
  /** Optional freshly researched citation (e.g. from PitchGapResearchResult) to write back */
  candidateCitation?: TopicCitation;
  /** Optional multiple researched citations to write back */
  candidateCitations?: TopicCitation[];
  /** Explicit target topic override when the user selected a specific mindmap node */
  targetTopicId?: string;
  locale?: Locale;
}

function resolveTargetTopicId(
  sheet: MindmapSheet,
  preferredIds: Array<string | undefined>,
  fallbackTarget?: string,
): string {
  for (const id of preferredIds) {
    if (id && findTopicLocation(sheet, id)) return id;
  }
  if (fallbackTarget && findTopicLocation(sheet, fallbackTarget)) return fallbackTarget;
  return sheet.rootTopic.id;
}

function normalizeCitationForOp(cit: TopicCitation, index: number): TopicCitation | null {
  const sourceName = cit.sourceName.trim().slice(0, 200);
  if (!sourceName) return null;
  const safeUrl = cit.url ? sanitizeSafeHref(cit.url) ?? undefined : undefined;
  return {
    id: (cit.id?.trim() || `pitch-cit-${index + 1}`).slice(0, 80),
    sourceName,
    sourceKind: cit.sourceKind,
    ...(cit.locator?.trim() ? { locator: cit.locator.trim().slice(0, 120) } : {}),
    ...(cit.quote?.trim() ? { quote: cit.quote.trim().slice(0, 600) } : {}),
    ...(safeUrl ? { url: safeUrl } : {}),
  };
}

/**
 * Generates atomic, human-reviewable `AiProposalItem[]` to sync newly filled
 * metrics/KPIs, risk/action items, or verified citations from a `PitchSlideV2`
 * back into the source `MindmapDocument` without mutating `doc`.
 */
export function buildSlideWriteBackProposals(
  doc: MindmapDocument,
  sheetId: string,
  slide: PitchSlideV2,
  opts?: BuildSlideWriteBackOptions,
): AiProposalItem[] {
  const sheet = doc.sheets.find((s) => s.id === sheetId);
  if (!sheet) return [];

  const action: SlideWriteBackAction = opts?.action ?? "all";
  const locale: Locale = opts?.locale ?? getLocale();
  const isEn = !isChineseLocale(locale);
  const explicitTarget = opts?.targetTopicId;
  const ops: AiSafeCommand[] = [];

  // 1. Metrics / KPI write-back: cards with metric.value -> setProperties on matched topic
  if (action === "all" || action === "metrics") {
    const propsByTopic = new Map<string, TopicProperty[]>();
    for (const block of slide.blocks) {
      if (block.kind !== "cards") continue;
      for (const card of block.items) {
        if (!card.metric?.value.trim()) continue;
        const targetId = resolveTargetTopicId(
          sheet,
          [explicitTarget, card.body.sourceRefs[0]?.topicId, slide.sourceTopicIds[0]],
        );
        const key = (card.title.trim() || card.metric.unit?.trim() || "Metric").slice(0, 32);
        const rawVal = card.metric.value.trim();
        const unit = card.metric.unit?.trim();
        const hasUnitAlready = Boolean(unit && rawVal.toLowerCase().endsWith(unit.toLowerCase()));
        const valWithUnit =
          unit && !hasUnitAlready
            ? `${rawVal}${unit.length <= 2 ? unit : ` ${unit}`}`
            : rawVal;
        const formattedVal = [valWithUnit, card.metric.delta?.trim()]
          .filter(Boolean)
          .join(" ")
          .slice(0, 64);
        const list = propsByTopic.get(targetId) ?? [];
        if (!list.some((p) => p.key.toLowerCase() === key.toLowerCase()) && list.length < 8) {
          list.push({
            key,
            value: formattedVal,
            kind: /\d/.test(card.metric.value) ? "number" : "text",
          });
          propsByTopic.set(targetId, list);
        }
      }
    }

    for (const [targetTopicId, properties] of propsByTopic) {
      if (properties.length === 0) continue;
      ops.push({
        kind: "setProperties",
        targetTopicId,
        properties,
      });
    }
  }

  // 2. Risks / Actions write-back: risk/action table rows & warning/decision callouts -> addChildren
  if (action === "all" || action === "risks") {
    const targetId = resolveTargetTopicId(sheet, [explicitTarget, slide.sourceTopicIds[0]]);
    const loc = findTopicLocation(sheet, targetId);
    const existingTitles = new Set(
      (loc?.topic.children ?? []).map((c) => richTextToPlainText(c.title).trim().toLowerCase()),
    );
    const newChildren: Array<{
      title: string;
      subtitle?: string;
      labels?: string[];
      task?: "todo" | "in_progress" | "done" | "blocked";
      origin?: "ai" | "human" | "source";
    }> = [];

    for (const block of slide.blocks) {
      if (block.kind === "table" && (block.tableRole === "risk" || block.tableRole === "action" || slide.archetype === "risk-action-plan")) {
        for (const row of block.rows) {
          if (newChildren.length >= 6) break;
          const firstCell = row.cells[0]?.text.trim();
          if (!firstCell || firstCell.startsWith("[")) continue;
          const normalizedTitle = firstCell.slice(0, 120);
          if (existingTitles.has(normalizedTitle.toLowerCase())) continue;
          existingTitles.add(normalizedTitle.toLowerCase());
          const detailText = row.cells
            .slice(1)
            .map((c) => c.text.trim())
            .filter((t) => t.length > 0 && t !== "TBD")
            .join(" · ")
            .slice(0, 120);
          newChildren.push({
            title: normalizedTitle,
            ...(detailText ? { subtitle: detailText } : {}),
            labels: [block.tableRole === "risk" ? (isEn ? "Risk" : "风险") : (isEn ? "Action" : "行动")],
            task: row.highlight ? "blocked" : "todo",
            origin: "human",
          });
        }
      } else if (block.kind === "callout" && (block.tone === "warning" || block.tone === "decision")) {
        if (newChildren.length >= 6) continue;
        const title = block.content.text.trim().slice(0, 120);
        if (!title || existingTitles.has(title.toLowerCase())) continue;
        existingTitles.add(title.toLowerCase());
        newChildren.push({
          title,
          subtitle: block.label.slice(0, 120),
          labels: [block.tone === "warning" ? (isEn ? "Risk" : "风险") : (isEn ? "Decision" : "决策")],
          task: "todo",
          origin: "human",
        });
      }
    }

    if (newChildren.length > 0) {
      ops.push({
        kind: "addChildren",
        targetTopicId: targetId,
        items: newChildren,
      });
    }
  }

  // 3. Citations write-back: candidateCitation(s) + quote blocks -> setProvenance
  if (action === "all" || action === "citations") {
    const rawCitations: TopicCitation[] = [];
    if (opts?.candidateCitation) rawCitations.push(opts.candidateCitation);
    if (opts?.candidateCitations?.length) rawCitations.push(...opts.candidateCitations);

    for (const block of slide.blocks) {
      if (block.kind !== "quote") continue;
      if (!block.verbatim.trim() || !block.attribution.trim()) continue;
      rawCitations.push({
        id: block.citationId || `quote-${block.id}`,
        sourceName: block.attribution.trim(),
        sourceKind: "text",
        ...(block.locator ? { locator: block.locator } : {}),
        quote: block.verbatim.trim().slice(0, 600),
      });
    }

    const deduped: TopicCitation[] = [];
    const seenKey = new Set<string>();
    for (let i = 0; i < rawCitations.length; i++) {
      const normalized = normalizeCitationForOp(rawCitations[i], i);
      if (!normalized) continue;
      const key = `${normalized.sourceName.toLowerCase()}|${normalized.url ?? ""}|${normalized.quote ?? ""}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      deduped.push(normalized);
    }

    if (deduped.length > 0) {
      const targetId = resolveTargetTopicId(sheet, [explicitTarget, slide.sourceTopicIds[0]]);
      const loc = findTopicLocation(sheet, targetId);
      const existingCitations = loc?.topic.provenance?.citations ?? [];
      const mergedCitations: TopicCitation[] = [...existingCitations];
      for (const cit of deduped) {
        if (mergedCitations.length >= 12) break;
        const already = mergedCitations.some(
          (e) => e.id === cit.id || (cit.url && e.url === cit.url) || (cit.quote && e.quote === cit.quote),
        );
        if (!already) mergedCitations.push(cit);
      }
      if (mergedCitations.length > existingCitations.length) {
        ops.push({
          kind: "setProvenance",
          targetTopicId: targetId,
          origin: "source",
          citations: mergedCitations.slice(0, 12),
        });
      }
    }
  }

  return buildAiProposals(doc, sheetId, ops, locale, `pitch-wb-${slide.slideId}`);
}
