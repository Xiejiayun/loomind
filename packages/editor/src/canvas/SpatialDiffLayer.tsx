import React from "react";
import { Check, CheckCheck, Crosshair, GitCompare, Sparkles, X } from "lucide-react";
import type { MindmapLayoutResult } from "@loomind/core";
import type { AiProposalItem } from "@loomind/ai";
import { useEditorI18n } from "../i18n.js";

export interface SpatialDiffLayerProps {
  layout: MindmapLayoutResult;
  proposals: AiProposalItem[];
  isDark: boolean;
  onAccept: (proposalId: string) => void;
  onReject: (proposalId: string) => void;
}

/**
 * World-space Spatial Diff overlay rendered directly inside the canvas world layer.
 * Shows translucent emerald ghost branches for proposed additions and amber diff cards
 * for proposed modifications with inline per-branch Accept / Reject controls.
 */
export const SpatialDiffLayer: React.FC<SpatialDiffLayerProps> = ({
  layout,
  proposals,
  isDark,
  onAccept,
  onReject,
}) => {
  const { t } = useEditorI18n();
  const pending = proposals.filter((item) => item.status === "pending");
  if (pending.length === 0) return null;

  return (
    <div
      data-layer="spatial-diff"
      aria-label={t.spatialDiff.layerAria}
      className="pointer-events-none absolute inset-0 z-40"
    >
      {pending.map((proposal, idx) => {
        const anchor = layout.nodes.get(proposal.targetTopicId);
        if (!anchor) return null;
        const box = anchor.contentBox;
        const placeLeft = anchor.side === "left";

        if (proposal.kind === "add" && proposal.previewItems && proposal.previewItems.length > 0) {
          const items = proposal.previewItems;
          const cardWidth = 224;
          const cardHeight = 40;
          const gapY = 10;
          const totalH = items.length * cardHeight + Math.max(0, items.length - 1) * gapY;
          const startY = box.y + box.height / 2 - totalH / 2 + idx * 14;
          const offsetX = 54;
          const anchorX = placeLeft ? box.x : box.x + box.width;
          const anchorY = box.y + box.height / 2;
          const cardX = placeLeft ? box.x - offsetX - cardWidth : box.x + box.width + offsetX;
          const targetEdgeX = placeLeft ? cardX + cardWidth : cardX;

          const minX = Math.min(anchorX, cardX) - 16;
          const minY = Math.min(anchorY, startY) - 36;
          const maxX = Math.max(anchorX, cardX + cardWidth) + 16;
          const maxY = Math.max(anchorY, startY + totalH) + 36;

          return (
            <div key={proposal.id} data-proposal-id={proposal.id} data-proposal-kind="add">
              <svg
                className="pointer-events-none absolute overflow-visible"
                style={{ left: minX, top: minY }}
                width={maxX - minX}
                height={maxY - minY}
              >
                {items.map((_, itemIdx) => {
                  const endY = startY + itemIdx * (cardHeight + gapY) + cardHeight / 2;
                  const sx = anchorX - minX;
                  const sy = anchorY - minY;
                  const ex = targetEdgeX - minX;
                  const ey = endY - minY;
                  const cx = (sx + ex) / 2;
                  return (
                    <path
                      key={itemIdx}
                      d={`M ${sx} ${sy} C ${cx} ${sy}, ${cx} ${ey}, ${ex} ${ey}`}
                      fill="none"
                      stroke={isDark ? "#34D399" : "#059669"}
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      strokeOpacity={0.85}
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
                style={{ left: cardX, top: startY - 30 }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                <Sparkles className="h-3 w-3 text-emerald-500" />
                <span>+{items.length}</span>
                <button
                  type="button"
                  onClick={() => onAccept(proposal.id)}
                  aria-label={t.spatialDiff.acceptOne}
                  title={t.spatialDiff.acceptOne}
                  className="inline-flex items-center gap-0.5 rounded-full bg-emerald-600 px-1.5 py-0.5 text-[10px] font-semibold text-white transition hover:bg-emerald-500"
                >
                  <Check className="h-2.5 w-2.5" /> {t.spatialDiff.accept}
                </button>
                <button
                  type="button"
                  onClick={() => onReject(proposal.id)}
                  aria-label={t.spatialDiff.rejectOne}
                  title={t.spatialDiff.rejectOne}
                  className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition ${
                    isDark ? "bg-white/10 text-emerald-100 hover:bg-red-500/30" : "bg-black/5 text-slate-700 hover:bg-red-100 hover:text-red-700"
                  }`}
                >
                  <X className="h-2.5 w-2.5" /> {t.spatialDiff.reject}
                </button>
              </div>

              {/* Translucent Ghost Preview Cards */}
              {items.map((item, itemIdx) => {
                const top = startY + itemIdx * (cardHeight + gapY);
                return (
                  <div
                    key={itemIdx}
                    className={`pointer-events-auto absolute flex flex-col justify-center rounded-xl border border-dashed px-3 py-1.5 shadow-sm backdrop-blur-xs ${
                      isDark
                        ? "border-emerald-400/60 bg-emerald-950/75 text-emerald-50"
                        : "border-emerald-500/65 bg-emerald-50/90 text-emerald-950"
                    }`}
                    style={{ left: cardX, top, width: cardWidth, minHeight: cardHeight }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                      <span className="truncate">{item.title}</span>
                    </div>
                    {item.subtitle && (
                      <div className="truncate pl-3 text-[10px] opacity-75">{item.subtitle}</div>
                    )}
                    {item.labels && item.labels.length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-1 pl-3">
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

        // Modify / Restyle / Arrange diff badge card anchored above target node
        return (
          <div
            key={proposal.id}
            data-proposal-id={proposal.id}
            data-proposal-kind={proposal.kind}
            className={`pointer-events-auto absolute w-64 rounded-xl border border-dashed p-2.5 text-xs shadow-lg backdrop-blur ${
              isDark
                ? "border-amber-400/60 bg-amber-950/90 text-amber-50"
                : "border-amber-500/70 bg-amber-50/95 text-amber-950"
            }`}
            style={{
              left: box.x,
              top: box.y - 88 - idx * 12,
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
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onAccept(proposal.id)}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10.5px] font-semibold text-white transition hover:bg-emerald-500"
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

export const SpatialDiffBar: React.FC<SpatialDiffBarProps> = ({
  proposals,
  isDark,
  onFocusTopic,
  onAcceptAll,
  onRejectAll,
}) => {
  const { t } = useEditorI18n();
  const pending = proposals.filter((p) => p.status === "pending");
  if (pending.length === 0) return null;

  return (
    <div
      role="region"
      aria-label={t.spatialDiff.barAria}
      className={`absolute bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs shadow-xl backdrop-blur-md ${
        isDark
          ? "border-emerald-400/35 bg-[#12161c]/95 text-slate-100"
          : "border-emerald-500/35 bg-white/95 text-slate-900"
      }`}
    >
      <span className="inline-flex items-center gap-1.5 font-semibold">
        <GitCompare className="h-3.5 w-3.5 text-emerald-500" />
        <span>{t.spatialDiff.pendingCount(pending.length)}</span>
      </span>
      <button
        type="button"
        onClick={() => onFocusTopic(pending[0].targetTopicId)}
        className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2 py-0.5 text-[11px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
      >
        <Crosshair className="h-3 w-3" /> {t.spatialDiff.locateFirst}
      </button>
      <button
        type="button"
        onClick={onAcceptAll}
        className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-500"
      >
        <CheckCheck className="h-3.5 w-3.5" /> {t.spatialDiff.acceptAll}
      </button>
      <button
        type="button"
        onClick={onRejectAll}
        className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--lm-text-secondary)] transition hover:bg-red-500/15 hover:text-red-500"
      >
        <X className="h-3.5 w-3.5" /> {t.spatialDiff.rejectAll}
      </button>
    </div>
  );
};
