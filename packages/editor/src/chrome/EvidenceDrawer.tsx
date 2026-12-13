import React, { useEffect, useRef, useState } from "react";
import { BookOpen, CheckCircle2, ExternalLink, FileText, Globe, Play, Search, Sparkles, UserCheck, X } from "lucide-react";
import { isTopicEvidenceRequired, parseYouTubeUrl, richTextToPlainText, type MindmapTopic, type TopicOrigin, type TopicEvidenceState } from "@loomind/core";
import { sanitizeSafeHref } from "../canvas/contrast.js";
import { useEditorI18n } from "../i18n.js";

export interface EvidenceDrawerProps {
  topic: MindmapTopic | null;
  isDark: boolean;
  readOnly: boolean;
  /** @deprecated Origin is authorship, not evidence review. */
  onMarkOrigin?: (topicId: string, origin: TopicOrigin) => void;
  evidenceState?: TopicEvidenceState;
  onReviewEvidence?: (topicId: string) => void;
  onSetEvidenceRequired?: (topicId: string, required: boolean) => void;
  onPlayVideo?: (video: { videoId: string; startSeconds: number; title?: string; topicId?: string }, opener?: HTMLElement | null) => void;
  onClose: () => void;
}

export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({
  topic,
  isDark,
  readOnly,
  evidenceState,
  onReviewEvidence,
  onSetEvidenceRequired,
  onPlayVideo,
  onClose,
}) => {
  const { t } = useEditorI18n();
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [confirmingReview, setConfirmingReview] = useState(false);
  const open = Boolean(topic);

  useEffect(() => { setConfirmingReview(false); }, [topic, evidenceState]);

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus({ preventScroll: true });
    return () => {
      if (returnFocusRef.current?.isConnected) {
        returnFocusRef.current.focus({ preventScroll: true });
      }
    };
  }, [open, topic?.id]);

  if (!topic) return null;

  const { origin = "human", citations = [] } = topic.provenance ?? {};
  // SDK hosts that have not wired sheet-aware comparison must never advertise
  // a persisted binding as current merely because it exists.
  const state = evidenceState?.status ?? (citations.length ? "unbound" : "none");
  const stateLabels = {
    none: t.evidence.stateNone,
    unbound: t.evidence.stateUnbound,
    bound: t.evidence.stateBound,
    reviewed: t.evidence.stateReviewed,
    stale: t.evidence.stateStale,
    missing: t.evidence.stateMissing,
  };
  const title = richTextToPlainText(topic.title) || t.a11y.untitledTopic;

  const originBadgeStyle =
    origin === "source"
      ? isDark
        ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
        : "border-emerald-500/35 bg-emerald-50 text-emerald-800"
      : origin === "ai"
        ? isDark
          ? "border-violet-400/35 bg-violet-500/15 text-violet-200"
          : "border-violet-500/35 bg-violet-50 text-violet-800"
        : isDark
          ? "border-sky-400/35 bg-sky-500/15 text-sky-200"
          : "border-sky-500/35 bg-sky-50 text-sky-800";

  const kindIcon = (kind: "pdf" | "web" | "text" | "search") => {
    if (kind === "web") return <Globe className="h-3.5 w-3.5 shrink-0" />;
    if (kind === "search") return <Search className="h-3.5 w-3.5 shrink-0" />;
    if (kind === "pdf") return <BookOpen className="h-3.5 w-3.5 shrink-0" />;
    return <FileText className="h-3.5 w-3.5 shrink-0" />;
  };

  return (
    <aside
      role="dialog"
      aria-label={t.evidence.drawerAria}
      className={`absolute right-3 top-14 bottom-12 z-50 flex w-[340px] max-w-[90vw] flex-col overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-xl ${
        isDark
          ? "border-white/[0.12] bg-[#14171f]/95 text-slate-100"
          : "border-slate-900/[0.1] bg-white/95 text-slate-900"
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--lm-border-subtle)] px-4 py-3">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--lm-text-secondary)]">
            {t.evidence.eyebrow}
          </div>
          <h3 className="truncate text-sm font-semibold">{title}</h3>
        </div>
        <button
          ref={closeBtnRef}
          type="button"
          onClick={onClose}
          aria-label={t.closeDialog}
          className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        <div className="space-y-2 rounded-xl border border-[var(--lm-border-subtle)] p-3">
          <p role="status" className={`font-semibold ${state === "stale" || state === "unbound" ? "text-amber-600 dark:text-amber-300" : ""}`}>
            {stateLabels[state]}
          </p>
          <p className="text-[11px] leading-relaxed text-[var(--lm-text-secondary)]">{t.evidence.stateHelp}</p>
          {!readOnly && onSetEvidenceRequired && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={isTopicEvidenceRequired(topic)}
                onChange={(event) => onSetEvidenceRequired(topic.id, event.target.checked)}
              />
              <span>{t.evidence.requiredLabel}</span>
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {topic.provenance && <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${originBadgeStyle}`}>
            {origin === "source" ? (
              <BookOpen className="h-3 w-3" />
            ) : origin === "ai" ? (
              <Sparkles className="h-3 w-3" />
            ) : (
              <UserCheck className="h-3 w-3" />
            )}
            {t.evidence.origins[origin]}
          </span>}
          {!readOnly && citations.length > 0 && onReviewEvidence && (
            <button
              type="button"
              onClick={() => setConfirmingReview((value) => !value)}
              aria-expanded={confirmingReview}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-accent-border)] hover:text-[var(--lm-text-primary)]"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-500" />
              {t.evidence.reviewAction}
            </button>
          )}
        </div>

        {confirmingReview && !readOnly && onReviewEvidence && (
          <div className="space-y-2 rounded-xl border border-[var(--lm-border-subtle)] p-3">
            <p className="text-[11.5px] leading-relaxed">{t.evidence.reviewConfirm}</p>
            <button
              type="button"
              onClick={() => { onReviewEvidence(topic.id); setConfirmingReview(false); }}
              className="rounded-lg border border-[var(--lm-accent-border)] px-3 py-1.5 font-medium text-[var(--lm-accent-text)]"
            >
              {t.evidence.reviewAction}
            </button>
          </div>
        )}

        {citations.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--lm-border-subtle)] p-3 text-[var(--lm-text-secondary)]">
            {t.evidence.noCitations}
          </p>
        ) : (
          <div className="space-y-2.5">
            {citations.map((citation) => {
              const safeUrl = sanitizeSafeHref(citation.url);
              const source = topic.provenance?.evidenceBinding?.sources?.find((ref) => ref.citationId === citation.id);
              const locator =
                citation.locator ||
                (citation.page
                  ? `p.${citation.page}`
                  : citation.paragraph
                    ? `§${citation.paragraph}`
                    : citation.firstLine
                      ? citation.lastLine && citation.lastLine !== citation.firstLine
                        ? `L${citation.firstLine}-${citation.lastLine}`
                        : `L${citation.firstLine}`
                      : undefined);
              return (
                <div
                  key={citation.id}
                  className="rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5 font-semibold">
                      {kindIcon(citation.sourceKind)}
                      <span className="truncate">{citation.sourceName}</span>
                    </div>
                    {locator && (
                      <span
                        title={locator}
                        className="max-w-[55%] shrink-0 truncate rounded bg-[var(--lm-bg-hover)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--lm-text-secondary)]"
                      >
                        {locator}
                      </span>
                    )}
                  </div>
                  {citation.quote && (
                    <blockquote className="mt-2 border-l-2 border-emerald-500/50 pl-2.5 text-[11.5px] leading-relaxed text-[var(--lm-text-secondary)] whitespace-pre-wrap">
                      {citation.quote}
                    </blockquote>
                  )}
                  {source && <details className="mt-2 text-[10px] text-[var(--lm-text-secondary)]">
                    <summary className="cursor-pointer">{t.evidence.sourceIdentity}</summary>
                    <dl className="mt-1 break-all font-mono"><dt>sourceId</dt><dd>{source.sourceId}</dd><dt>versionId</dt><dd>{source.versionId}</dd></dl>
                  </details>}
                  {safeUrl && (() => {
                    const yt = parseYouTubeUrl(safeUrl);
                    return (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {yt && onPlayVideo && (
                          <button
                            type="button"
                            onClick={(e) =>
                              onPlayVideo(
                                {
                                  videoId: yt.videoId,
                                  startSeconds: yt.startSeconds,
                                  title: citation.sourceName,
                                  topicId: topic.id,
                                },
                                e.currentTarget,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--lm-accent-border)] bg-[var(--lm-bg-hover)] px-2 py-0.5 text-[11px] font-medium text-[var(--lm-accent-text)] transition hover:brightness-110"
                          >
                            <Play className="h-3 w-3 shrink-0" />
                            <span>{t.videoPreview.playBtn}</span>
                          </button>
                        )}
                        <a
                          href={yt ? yt.watchUrl : safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex max-w-full items-center gap-1 truncate text-[11px] font-medium text-[var(--lm-accent-text)] hover:underline"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span className="truncate">{yt ? yt.watchUrl : safeUrl}</span>
                        </a>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
