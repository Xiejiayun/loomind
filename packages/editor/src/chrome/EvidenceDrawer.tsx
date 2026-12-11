import React, { useEffect, useRef } from "react";
import { BookOpen, CheckCircle2, ExternalLink, FileText, Globe, Search, Sparkles, UserCheck, X } from "lucide-react";
import { richTextToPlainText, type MindmapTopic, type TopicOrigin } from "@loomind/core";
import { sanitizeSafeHref } from "../canvas/contrast.js";
import { useEditorI18n } from "../i18n.js";

export interface EvidenceDrawerProps {
  topic: MindmapTopic | null;
  isDark: boolean;
  readOnly: boolean;
  onMarkOrigin?: (topicId: string, origin: TopicOrigin) => void;
  onClose: () => void;
}

export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({
  topic,
  isDark,
  readOnly,
  onMarkOrigin,
  onClose,
}) => {
  const { t } = useEditorI18n();
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const open = Boolean(topic && topic.provenance);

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

  if (!topic || !topic.provenance) return null;

  const { origin, citations = [] } = topic.provenance;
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${originBadgeStyle}`}>
            {origin === "source" ? (
              <BookOpen className="h-3 w-3" />
            ) : origin === "ai" ? (
              <Sparkles className="h-3 w-3" />
            ) : (
              <UserCheck className="h-3 w-3" />
            )}
            {t.evidence.origins[origin]}
          </span>
          {!readOnly && origin !== "human" && onMarkOrigin && (
            <button
              type="button"
              onClick={() => onMarkOrigin(topic.id, "human")}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-0.5 text-[11px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-accent-border)] hover:text-[var(--lm-text-primary)]"
            >
              <CheckCircle2 className="h-3 w-3 text-emerald-500" />
              {t.evidence.markVerified}
            </button>
          )}
        </div>

        {citations.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--lm-border-subtle)] p-3 text-[var(--lm-text-secondary)]">
            {t.evidence.noCitations}
          </p>
        ) : (
          <div className="space-y-2.5">
            {citations.map((citation) => {
              const safeUrl = sanitizeSafeHref(citation.url);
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
                  {safeUrl && (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex max-w-full items-center gap-1 truncate text-[11px] font-medium text-[var(--lm-accent-text)] hover:underline"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      <span className="truncate">{safeUrl}</span>
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
