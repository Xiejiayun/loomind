import React, { useMemo, useState } from "react";
import {
  Check,
  Compass,
  GitBranch,
  Layers,
  ListChecks,
  Sparkles,
  Wand2,
} from "lucide-react";
import type {
  AiClarifyEventData,
  AiOutlineDraftEventData,
  MindmapIntentSpec,
  OutlineDraft,
  PivotSuggestion,
} from "@loomind/ai";
import { useEditorI18n } from "../i18n.js";
import { buildApprovedOutlineDraft, buildAssumptionPivotPrompt } from "./ai-intent-helpers.js";

export const IntentSpecCapsule: React.FC<{
  spec: MindmapIntentSpec;
  isDark: boolean;
  disabled?: boolean;
  onPivotAssumption?: (prompt: string) => void;
}> = ({ spec, isDark, disabled = false, onPivotAssumption }) => {
  const { locale, t } = useEditorI18n();
  const archetypeLabel = t.aiChat.archetypes[spec.goalArchetype] ?? spec.goalArchetype;
  const structureLabel = t.structures[spec.recommendedStructure] ?? spec.recommendedStructure;
  const granularityLabel = t.aiChat.granularities[spec.granularity] ?? spec.granularity;
  const assumptions = spec.ambiguity?.assumptions ?? [];

  return (
    <div
      data-intent-capsule="true"
      className={`rounded-xl border px-2.5 py-2 text-[11px] ${
        isDark
          ? "border-indigo-400/25 bg-indigo-500/[0.08]"
          : "border-indigo-500/25 bg-indigo-50/75"
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 font-semibold text-[var(--lm-text-primary)]">
          <Compass className="h-3 w-3 text-[var(--lm-iris)]" />
          {t.aiChat.intentBadgeHeading}
        </span>
        <span className="rounded-full border border-[var(--lm-iris-border)] bg-[var(--lm-bg-canvas)]/80 px-2 py-0.5 text-[10px] font-medium">
          {archetypeLabel}
        </span>
        <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/80 px-2 py-0.5 text-[10px] text-[var(--lm-text-secondary)]">
          <GitBranch className="h-2.5 w-2.5" /> {structureLabel}
        </span>
        <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/80 px-2 py-0.5 text-[10px] text-[var(--lm-text-secondary)]">
          <Layers className="h-2.5 w-2.5" /> {granularityLabel}
        </span>
      </div>

      {assumptions.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {assumptions.slice(0, 3).map((item) => {
            const label = item.label || item.key;
            return (
              <div key={item.key} className="flex flex-wrap items-center gap-1 text-[10.5px]">
                <span className="text-[var(--lm-text-secondary)]">{label}：</span>
                <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-0.5 font-medium text-[var(--lm-text-primary)]">
                  {item.value}
                </span>
                {onPivotAssumption &&
                  item.alternatives?.slice(0, 3).map((alt) => (
                    <button
                      key={alt}
                      type="button"
                      disabled={disabled}
                      title={t.aiChat.intentAssumptionHint}
                      onClick={() =>
                        onPivotAssumption(buildAssumptionPivotPrompt(spec, label, alt, locale))
                      }
                      className="rounded-full border border-dashed border-[var(--lm-border-strong)] px-1.5 py-0.5 text-[10px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)] hover:text-[var(--lm-text-primary)] disabled:opacity-45"
                    >
                      {alt}
                    </button>
                  ))}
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
  onSubmitAnswers: (answers: Record<string, string>) => void;
  onSkipDefault: () => void;
}> = ({ data, isDark, disabled = false, onSubmitAnswers, onSkipDefault }) => {
  const { t } = useEditorI18n();
  const [selected, setSelected] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const q of data.questions) {
      if (q.recommendedOptionId) {
        const opt = q.options.find((o) => o.id === q.recommendedOptionId);
        if (opt) init[q.id] = opt.label;
      }
    }
    return init;
  });

  const singleQuestion = data.questions.length === 1;
  const hasAnyAnswer = Object.keys(selected).length > 0;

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
                const active = selected[q.id] === opt.label;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      const next = { ...selected, [q.id]: opt.label };
                      setSelected(next);
                      if (singleQuestion) {
                        onSubmitAnswers(next);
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
            onClick={() => onSubmitAnswers(selected)}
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
}> = ({ suggestions, disabled = false, onSelectPivot }) => {
  const { t } = useEditorI18n();
  if (suggestions.length === 0) return null;

  return (
    <div
      data-pivot-suggestions="true"
      className="space-y-1.5 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/70 p-2.5"
    >
      <div className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--lm-text-secondary)]">
        <Wand2 className="h-3 w-3 text-[var(--lm-iris)]" />
        <span>{t.aiChat.pivotHeading}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {suggestions.slice(0, 4).map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            title={item.description}
            onClick={() => onSelectPivot(item)}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--lm-text-primary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)] disabled:opacity-45"
          >
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
