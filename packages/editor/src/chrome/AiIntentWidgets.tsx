import React, { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  ListChecks,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import type {
  AiClarifyEventData,
  AiOutlineDraftEventData,
  AiSteerInput,
  MindmapIntentSpec,
  OutlineDraft,
  PivotSuggestion,
} from "@loomind/ai";
import { useEditorI18n } from "../i18n.js";
import {
  buildApprovedOutlineDraft,
  buildAssumptionPivotPrompt,
  buildAssumptionPivotSteer,
} from "./ai-intent-helpers.js";

export const IntentSpecCapsule: React.FC<{
  spec: MindmapIntentSpec;
  isDark: boolean;
  disabled?: boolean;
  sourceLanguageHint?: string;
  onPivotAssumption?: (prompt: string, steer?: AiSteerInput, displayText?: string) => void;
}> = ({ spec, isDark, disabled = false, sourceLanguageHint, onPivotAssumption }) => {
  const { locale, t } = useEditorI18n();
  const [expanded, setExpanded] = useState(false);
  const archetypeLabel = t.aiChat.archetypes[spec.goalArchetype] ?? spec.goalArchetype;
  const structureLabel = t.structures[spec.recommendedStructure] ?? spec.recommendedStructure;
  const granularityLabel = t.aiChat.granularities[spec.granularity] ?? spec.granularity;
  const assumptions = spec.ambiguity?.assumptions ?? [];
  const hasAssumptions = assumptions.length > 0;

  const headerContent = (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-1">
        <Compass className="h-3 w-3 shrink-0 text-[var(--lm-iris)]/80" />
        <span className="truncate text-[11px] font-medium text-[var(--lm-text-secondary)]">
          {archetypeLabel}
        </span>
        <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-px text-[10px] text-[var(--lm-text-secondary)]">
          {structureLabel}
        </span>
        <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-px text-[10px] text-[var(--lm-text-muted)]">
          {granularityLabel}
        </span>
      </span>
      {hasAssumptions && (
        <span className="inline-flex shrink-0 items-center text-[var(--lm-text-muted)]">
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
      )}
    </>
  );

  return (
    <div
      data-intent-capsule="true"
      className={`rounded-lg border text-[11px] transition ${
        expanded
          ? "border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/80"
          : isDark
            ? "border-white/[0.06] bg-white/[0.02]"
            : "border-slate-900/[0.06] bg-slate-900/[0.02]"
      }`}
    >
      {hasAssumptions ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1 text-left transition hover:bg-[var(--lm-bg-hover)]/60"
        >
          {headerContent}
        </button>
      ) : (
        <div className="flex items-center justify-between gap-1.5 px-2 py-1">
          {headerContent}
        </div>
      )}

      {expanded && hasAssumptions && (
        <div className="space-y-1.5 border-t border-[var(--lm-border-subtle)] px-2 py-1.5">
          {assumptions.slice(0, 3).map((item) => {
            const label = item.label || item.key;
            const formatAssumptionValue = (raw: string) => {
              if (item.key === "structure") {
                return t.structures[raw as keyof typeof t.structures] ?? raw;
              }
              if (item.key === "goalArchetype") {
                return t.aiChat.archetypes[raw] ?? raw;
              }
              if (item.key === "granularity") {
                return t.aiChat.granularities[raw] ?? raw;
              }
              return raw;
            };
            return (
              <div key={item.key} className="flex flex-wrap items-center gap-1 text-[10.5px]">
                <span className="text-[var(--lm-text-secondary)]">{label}:</span>
                <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-0.5 font-medium text-[var(--lm-text-primary)]">
                  {formatAssumptionValue(item.value)}
                </span>
                {onPivotAssumption &&
                  item.alternatives?.slice(0, 3).map((alt) => {
                    const displayAlt = formatAssumptionValue(alt);
                    return (
                      <button
                        key={alt}
                        type="button"
                        disabled={disabled}
                        title={t.aiChat.intentAssumptionHint}
                        onClick={() =>
                          onPivotAssumption(
                            buildAssumptionPivotPrompt(spec, label, displayAlt, locale, sourceLanguageHint),
                            buildAssumptionPivotSteer(item.key, alt),
                            `${label}: ${displayAlt}`,
                          )
                        }
                        className="rounded-full border border-dashed border-[var(--lm-border-strong)] px-1.5 py-0.5 text-[10px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)] hover:text-[var(--lm-text-primary)] disabled:opacity-45"
                      >
                        {displayAlt}
                      </button>
                    );
                  })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const ClarifyIntentCard: React.FC<{
  data: AiClarifyEventData;
  isDark: boolean;
  disabled?: boolean;
  onSubmitAnswers: (answers: Record<string, string>, displaySummary?: string) => void;
  onSkipDefault: () => void;
}> = ({ data, isDark, disabled = false, onSubmitAnswers, onSkipDefault }) => {
  const { t } = useEditorI18n();
  const [selected, setSelected] = useState<Record<string, { id: string; label: string }>>(() => {
    const init: Record<string, { id: string; label: string }> = {};
    for (const q of data.questions) {
      if (q.recommendedOptionId) {
        const opt = q.options.find((o) => o.id === q.recommendedOptionId);
        if (opt) init[q.id] = { id: opt.id, label: opt.label };
      }
    }
    return init;
  });

  const singleQuestion = data.questions.length === 1;
  const hasAnyAnswer = Object.keys(selected).length > 0;
  const buildSubmission = (map: Record<string, { id: string; label: string }>) => {
    const ids: Record<string, string> = {};
    const labels: string[] = [];
    for (const [k, v] of Object.entries(map)) {
      ids[k] = v.id;
      labels.push(v.label);
    }
    return { ids, summary: labels.join(" · ") };
  };

  return (
    <div
      data-clarify-card="true"
      className={`rounded-xl border p-3 text-[11.5px] ${
        isDark
          ? "border-amber-400/30 bg-amber-500/[0.08]"
          : "border-amber-500/30 bg-amber-50/80"
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--lm-text-primary)]">
          <Sparkles className="h-3.5 w-3.5 text-amber-500" />
          {t.aiChat.clarifyHeading}
        </span>
        {data.quotaCharged === false && (
          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
            {t.aiChat.clarifyQuotaFree}
          </span>
        )}
      </div>

      <div className="space-y-2.5">
        {data.questions.slice(0, 2).map((q) => (
          <div key={q.id} className="space-y-1.5">
            <div className="font-medium text-[var(--lm-text-primary)]">{q.question}</div>
            <div className="flex flex-wrap gap-1.5">
              {q.options.map((opt) => {
                const active = selected[q.id]?.id === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      const next = { ...selected, [q.id]: { id: opt.id, label: opt.label } };
                      setSelected(next);
                      if (singleQuestion) {
                        const { ids, summary } = buildSubmission(next);
                        onSubmitAnswers(ids, summary);
                      }
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-left text-[11px] transition disabled:opacity-50 ${
                      active
                        ? "border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] font-semibold text-[var(--lm-text-primary)]"
                        : "border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/90 text-[var(--lm-text-secondary)] hover:border-[var(--lm-iris-border)] hover:text-[var(--lm-text-primary)]"
                    }`}
                    title={opt.description}
                  >
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!singleQuestion && (
          <button
            type="button"
            disabled={disabled || !hasAnyAnswer}
            onClick={() => {
              const { ids, summary } = buildSubmission(selected);
              onSubmitAnswers(ids, summary);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--lm-button)] px-3 py-1 text-[11px] font-semibold text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)] disabled:opacity-45"
          >
            <Check className="h-3 w-3" /> {t.aiChat.clarifySubmit}
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={onSkipDefault}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/85 px-2.5 py-1 text-[11px] font-medium text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-border-strong)] hover:text-[var(--lm-text-primary)] disabled:opacity-45"
        >
          {t.aiChat.clarifySkip}
        </button>
      </div>
    </div>
  );
};

export const OutlineDraftCard: React.FC<{
  data: AiOutlineDraftEventData;
  isDark: boolean;
  disabled?: boolean;
  onConfirmOutline: (approved: OutlineDraft) => void;
}> = ({ data, isDark, disabled = false, onConfirmOutline }) => {
  const { t } = useEditorI18n();
  const [enabledIds, setEnabledIds] = useState<Set<string>>(
    () => new Set(data.outline.branches.map((b) => b.id)),
  );
  const [titles, setTitles] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const b of data.outline.branches) map[b.id] = b.title;
    return map;
  });

  const approvedDraft = useMemo(
    () => buildApprovedOutlineDraft(data.outline, enabledIds, titles),
    [data.outline, enabledIds, titles],
  );
  const selectedCount = enabledIds.size;

  const toggleBranch = (id: string) => {
    setEnabledIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        if (next.size <= 2) return prev;
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  return (
    <div
      data-outline-draft-card="true"
      className={`rounded-xl border p-3 text-[11.5px] ${
        isDark
          ? "border-sky-400/30 bg-sky-500/[0.08]"
          : "border-sky-500/30 bg-sky-50/75"
      }`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--lm-text-primary)]">
          <ListChecks className="h-3.5 w-3.5 text-sky-500" />
          {t.aiChat.outlineHeading}
        </span>
        <span className="rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/85 px-2 py-0.5 text-[10px] font-medium text-[var(--lm-text-secondary)]">
          {t.structures[data.outline.structure] ?? data.outline.structure}
        </span>
      </div>

      {data.outline.summary && (
        <p className="mb-2 text-[11px] leading-relaxed text-[var(--lm-text-secondary)]">
          {data.outline.summary}
        </p>
      )}

      <div className="space-y-1.5">
        {data.outline.branches.map((branch) => {
          const checked = enabledIds.has(branch.id);
          return (
            <div
              key={branch.id}
              className={`rounded-lg border px-2 py-1.5 transition ${
                checked
                  ? "border-[var(--lm-border-strong)] bg-[var(--lm-bg-canvas)]/90"
                  : "border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/40 opacity-55"
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled || (checked && selectedCount <= 2)}
                  onChange={() => toggleBranch(branch.id)}
                  className="h-3.5 w-3.5 accent-[var(--lm-iris)]"
                />
                <input
                  type="text"
                  value={titles[branch.id] ?? branch.title}
                  disabled={disabled || !checked}
                  placeholder={t.aiChat.outlineAddBranchPlaceholder}
                  onChange={(e) =>
                    setTitles((prev) => ({ ...prev, [branch.id]: e.target.value }))
                  }
                  className="min-w-0 flex-1 bg-transparent text-[11.5px] font-medium text-[var(--lm-text-primary)] outline-none placeholder:text-[var(--lm-text-muted)]"
                />
              </div>
              {branch.children && branch.children.length > 0 && (
                <div className="mt-1 pl-5 text-[10.5px] text-[var(--lm-text-secondary)]">
                  {branch.children.slice(0, 4).join(" · ")}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10.5px] text-[var(--lm-text-secondary)]">
          {t.aiChat.outlineBranchCount(selectedCount)}
        </span>
        <button
          type="button"
          disabled={disabled || !approvedDraft}
          onClick={() => approvedDraft && onConfirmOutline(approvedDraft)}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-[11px] font-semibold text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)] disabled:opacity-45"
        >
          <Sparkles className="h-3 w-3" /> {t.aiChat.outlineConfirm}
        </button>
      </div>
    </div>
  );
};

export const PivotSuggestionsBar: React.FC<{
  suggestions: PivotSuggestion[];
  disabled?: boolean;
  onSelectPivot: (suggestion: PivotSuggestion) => void;
  onDismiss?: () => void;
}> = ({ suggestions, disabled = false, onSelectPivot, onDismiss }) => {
  const { t } = useEditorI18n();
  if (suggestions.length === 0) return null;

  return (
    <div
      data-pivot-suggestions="true"
      className="space-y-1 pt-0.5"
    >
      <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--lm-text-muted)]">
        <span className="inline-flex items-center gap-1">
          <Wand2 className="h-2.5 w-2.5" />
          <span>{t.aiChat.pivotHeading}</span>
        </span>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t.closeDialog}
            className="inline-grid h-4 w-4 place-items-center rounded text-[var(--lm-text-muted)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {suggestions.slice(0, 3).map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            title={item.description}
            onClick={() => onSelectPivot(item)}
            className="inline-flex items-center rounded-md border border-[var(--lm-border-subtle)] bg-transparent px-2 py-0.5 text-[10.5px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)] hover:text-[var(--lm-text-primary)] disabled:opacity-45"
          >
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
