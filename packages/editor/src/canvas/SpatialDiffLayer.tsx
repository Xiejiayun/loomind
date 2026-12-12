import React, { useMemo, useState } from "react";
import { Check, CheckCheck, Crosshair, GitCompare, Sparkles, X } from "lucide-react";
import type { LayoutBox, MindmapLayoutResult } from "@loomind/core";
import type { AiProposalItem } from "@loomind/ai";
import { useEditorI18n } from "../i18n.js";
import { computeSpatialDiffPlacement } from "./craft-helpers.js";
import { ProposalReviewDetails } from "../chrome/ProposalReviewDetails.js";

export interface SpatialDiffLayerProps {
  layout: MindmapLayoutResult;
  proposals: AiProposalItem[];
  isDark: boolean;
  onAccept: (proposalId: string, selectedIndices?: number[]) => void;
  onReject: (proposalId: string) => void;
}

/**
 * World-space Spatial Diff overlay rendered directly inside the canvas world layer.
 * Uses collision-avoiding placement across horizontal & vertical layouts and supports
 * per-child selection checkboxes inside `addChildren` proposals.
 */
export const SpatialDiffLayer: React.FC<SpatialDiffLayerProps> = ({
  layout,
  proposals,
  isDark,
  onAccept,
  onReject,
}) => {
  const { t } = useEditorI18n();
  const [deselectedMap, setDeselectedMap] = useState<Record<string, number[]>>({});
  const pending = useMemo(
    () => proposals.filter((item) => item.status === "pending" || item.status === "stale" || item.status === "conflict"),
    [proposals],
  );

  const placements = useMemo(() => {
    const occupied: LayoutBox[] = [];
    return pending.map((proposal) => {
      const fallbackId = layout.nodes.keys().next().value as string | undefined;
      const visualProposal = proposal.status === "pending" ? proposal : { ...proposal, kind: "modify" as const };
      const placement = computeSpatialDiffPlacement(layout, visualProposal, occupied) ??
        (fallbackId ? computeSpatialDiffPlacement(layout, { ...proposal, targetTopicId: fallbackId, kind: "modify" }, occupied) : null);
      if (placement) {
        occupied.push({
          x: placement.cardX,
          y: placement.cardY - 34,
          width: placement.cardWidth,
          height: placement.totalHeight + 38,
        });
      }
      return { proposal, placement };
    });
  }, [layout, pending]);

  if (pending.length === 0) return null;

  const toggleItem = (proposalId: string, itemIdx: number) => {
    setDeselectedMap((prev) => {
      const current = new Set(prev[proposalId] ?? []);
      if (current.has(itemIdx)) current.delete(itemIdx);
      else current.add(itemIdx);
      return { ...prev, [proposalId]: Array.from(current) };
    });
  };

  return (
    <div
      data-layer="spatial-diff"
      aria-label={t.spatialDiff.layerAria}
      className="pointer-events-none absolute inset-0 z-40"
    >
      {placements.map(({ proposal, placement }) => {
        if (!placement) return null;

        if (proposal.status === "pending" && proposal.kind === "add" && proposal.previewItems && proposal.previewItems.length > 0) {
          const items = proposal.previewItems;
          const deselected = new Set(deselectedMap[proposal.id] ?? []);
          const selectedIndices = items
            .map((_, i) => i)
            .filter((i) => !deselected.has(i));
          const selectedCount = selectedIndices.length;

          const { direction, anchorX, anchorY, cardX, cardY, cardWidth, cardHeight, gapY, totalHeight } =
            placement;
          const targetEdgeX =
            direction === "left"
              ? cardX + cardWidth
              : direction === "right"
                ? cardX
                : cardX + cardWidth / 2;

          const minX = Math.min(anchorX, cardX) - 16;
          const minY = Math.min(anchorY, cardY) - 36;
          const maxX = Math.max(anchorX, cardX + cardWidth) + 16;
          const maxY = Math.max(anchorY, cardY + totalHeight) + 36;

          return (
            <div key={proposal.id} data-proposal-id={proposal.id} data-proposal-kind="add">
              <svg
                className="pointer-events-none absolute overflow-visible"
                style={{ left: minX, top: minY }}
                width={maxX - minX}
                height={maxY - minY}
              >
                {items.map((_, itemIdx) => {
                  const isChecked = !deselected.has(itemIdx);
                  const endY = cardY + itemIdx * (cardHeight + gapY) + cardHeight / 2;
                  const sx = anchorX - minX;
                  const sy = anchorY - minY;
                  const ex = targetEdgeX - minX;
                  const ey =
                    direction === "bottom"
                      ? cardY - minY
                      : direction === "top"
                        ? cardY + totalHeight - minY
                        : endY - minY;
                  const cx = (sx + ex) / 2;
                  const cy = (sy + ey) / 2;
                  const d =
                    direction === "bottom" || direction === "top"
                      ? `M ${sx} ${sy} C ${sx} ${cy}, ${ex} ${cy}, ${ex} ${ey}`
                      : `M ${sx} ${sy} C ${cx} ${sy}, ${cx} ${ey}, ${ex} ${ey}`;
                  return (
                    <path
                      key={itemIdx}
                      d={d}
                      fill="none"
                      stroke={isDark ? "#34D399" : "#059669"}
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      strokeOpacity={isChecked ? 0.85 : 0.25}
                    />
                  );
                })}
              </svg>

              {/* Inline Accept/Reject header chip above ghost branch */}
              <div
                className={`pointer-events-auto absolute flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium shadow-md backdrop-blur ${
                  isDark
                    ? "border-emerald-400/40 bg-emerald-950/90 text-emerald-100"
                    : "border-emerald-500/40 bg-emerald-50/95 text-emerald-900"
                }`}
                style={{ left: cardX, top: cardY - 30 }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <Sparkles className="h-3 w-3 text-emerald-500" />
                <span>
                  +{selectedCount}/{items.length}
                </span>
                <button
                  type="button"
                  disabled={selectedCount === 0}
                  onClick={() => onAccept(proposal.id, selectedIndices)}
                  aria-label={t.spatialDiff.acceptOne}
                  title={t.spatialDiff.acceptOne}
                  className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
                >
                  <Check className="h-2.5 w-2.5" /> {t.spatialDiff.accept}
                </button>
                <button
                  type="button"
                  onClick={() => onReject(proposal.id)}
                  aria-label={t.spatialDiff.rejectOne}
                  title={t.spatialDiff.rejectOne}
                  className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition ${
                    isDark
                      ? "bg-white/10 text-emerald-100 hover:bg-red-500/30"
                      : "bg-black/5 text-slate-700 hover:bg-red-100 hover:text-red-700"
                  }`}
                >
                  <X className="h-2.5 w-2.5" /> {t.spatialDiff.reject}
                </button>
              </div>

              {/* Translucent Ghost Preview Cards with per-child checkboxes */}
              {items.map((item, itemIdx) => {
                const top = cardY + itemIdx * (cardHeight + gapY);
                const checked = !deselected.has(itemIdx);
                return (
                  <div
                    key={itemIdx}
                    className={`pointer-events-auto absolute flex cursor-pointer flex-col justify-center rounded-xl border border-dashed px-2.5 py-1.5 shadow-sm backdrop-blur-xs transition ${
                      checked ? "opacity-100" : "opacity-45"
                    } ${
                      isDark
                        ? "border-emerald-400/60 bg-emerald-950/80 text-emerald-50"
                        : "border-emerald-500/65 bg-emerald-50/92 text-emerald-950"
                    }`}
                    style={{ left: cardX, top, width: cardWidth, minHeight: cardHeight }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleItem(proposal.id, itemIdx);
                    }}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <input
                        type="checkbox"
                        aria-label={item.title}
                        checked={checked}
                        onChange={() => toggleItem(proposal.id, itemIdx)}
                        onClick={(e) => e.stopPropagation()}
                        className="h-3.5 w-3.5 shrink-0 accent-emerald-600"
                      />
                      <span className={`truncate ${checked ? "" : "line-through"}`}>{item.title}</span>
                    </div>
                    {item.subtitle && (
                      <div className="truncate pl-5 text-[10px] opacity-75">{item.subtitle}</div>
                    )}
                    {item.citations?.length ? <div className="pl-5">
                      <ProposalReviewDetails proposal={{ ...proposal, citationChanges: { added: item.citations, removed: [] } }} floating />
                    </div> : null}
                    {item.labels && item.labels.length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-1 pl-5">
                        {item.labels.slice(0, 3).map((label) => (
                          <span
                            key={label}
                            className="rounded bg-emerald-500/20 px-1 py-px text-[9px] font-medium"
                          >
                            {label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        }

        // Modify / Restyle / Arrange diff badge card placed via collision avoidance
        return (
          <div
            key={proposal.id}
            data-proposal-id={proposal.id}
            data-proposal-kind={proposal.kind}
            className={`pointer-events-auto absolute w-[264px] rounded-xl border border-dashed p-2.5 text-xs shadow-lg backdrop-blur ${
              isDark
                ? "border-amber-400/60 bg-amber-950/90 text-amber-50"
                : "border-amber-500/70 bg-amber-50/95 text-amber-950"
            }`}
            style={{
              left: placement.cardX,
              top: placement.cardY,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1 font-semibold">
                <GitCompare className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span className="truncate">{proposal.title}</span>
              </span>
            </div>
            {proposal.beforeText && (
              <div className="mt-1 truncate text-[11px] line-through opacity-65">
                {proposal.beforeText}
              </div>
            )}
            {(proposal.afterText || proposal.detail) && (
              <div className="mt-0.5 line-clamp-2 text-[11px] font-medium">
                {proposal.afterText || proposal.detail}
              </div>
            )}
            <ProposalReviewDetails proposal={proposal} floating />
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                disabled={proposal.status !== "pending"}
                onClick={() => onAccept(proposal.id)}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10.5px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
              >
                <Check className="h-3 w-3" /> {t.spatialDiff.accept}
              </button>
              <button
                type="button"
                onClick={() => onReject(proposal.id)}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                  isDark ? "bg-white/10 hover:bg-red-500/30" : "bg-black/5 hover:bg-red-100 hover:text-red-700"
                }`}
              >
                <X className="h-3 w-3" /> {t.spatialDiff.reject}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export interface SpatialDiffBarProps {
  proposals: AiProposalItem[];
  isDark: boolean;
  onFocusTopic: (topicId: string) => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
}

export function advanceSpatialDiffLocateIndex(
  lastLocatedIndex: number | null,
  total: number,
): number {
  if (total <= 0) return -1;
  if (lastLocatedIndex === null || lastLocatedIndex < 0) return 0;
  return (lastLocatedIndex + 1) % total;
}

export const SpatialDiffBar: React.FC<SpatialDiffBarProps> = ({
  proposals,
  isDark,
  onFocusTopic,
  onAcceptAll,
  onRejectAll,
}) => {
  const { t } = useEditorI18n();
  const [lastLocatedIndex, setLastLocatedIndex] = useState<number | null>(null);
  const pending = proposals.filter((p) => p.status === "pending" || p.status === "stale" || p.status === "conflict");
  const availableCount = pending.filter((p) => p.status === "pending").length;
  const blockedCount = pending.length - availableCount;
  if (pending.length === 0) return null;

  const displayIndex =
    lastLocatedIndex === null
      ? 0
      : ((lastLocatedIndex % pending.length) + pending.length) % pending.length;

  const handleLocateNext = () => {
    const nextIdx = advanceSpatialDiffLocateIndex(lastLocatedIndex, pending.length);
    if (nextIdx < 0) return;
    setLastLocatedIndex(nextIdx);
    onFocusTopic(pending[nextIdx].targetTopicId);
  };

  return (
    <div
      role="region"
      aria-label={t.spatialDiff.barAria}
      className={`absolute bottom-20 left-1/2 z-40 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-2xl border px-3 py-1.5 text-xs shadow-xl backdrop-blur-md sm:flex-nowrap sm:rounded-full sm:gap-2 sm:px-3.5 ${
        isDark
          ? "border-emerald-400/35 bg-[#12161c]/95 text-slate-100"
          : "border-emerald-500/35 bg-white/95 text-slate-900"
      }`}
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold">
        <GitCompare className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <span>{t.spatialDiff.pendingCount(availableCount)}</span>
        {blockedCount > 0 && <span role="status" className="text-amber-600">{t.spatialDiff.staleBadge}: {blockedCount}</span>}
      </span>
      <button
        type="button"
        onClick={handleLocateNext}
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[var(--lm-border-subtle)] px-2 py-0.5 text-[11px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
      >
        <Crosshair className="h-3 w-3" /> {t.spatialDiff.locateFirst}
        {pending.length > 1 && (
          <span className="font-mono text-[10px] opacity-80">
            {displayIndex + 1}/{pending.length}
          </span>
        )}
      </button>
      <button
        type="button"
        disabled={availableCount === 0}
        onClick={onAcceptAll}
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
      >
        <CheckCheck className="h-3.5 w-3.5" /> {t.spatialDiff.acceptAll}
      </button>
      <button
        type="button"
        onClick={onRejectAll}
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--lm-text-secondary)] transition hover:bg-red-500/15 hover:text-red-500"
      >
        <X className="h-3.5 w-3.5" /> {t.spatialDiff.rejectAll}
      </button>
    </div>
  );
};
