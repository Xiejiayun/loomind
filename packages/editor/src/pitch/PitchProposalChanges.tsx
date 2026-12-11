import React, { useMemo } from "react";
import { canonicalJson, type PitchQaItem, type PitchSlideV2 } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";
import { describePitchProposalChanges, describePitchSourceMetadata } from "./source-edit-model.js";
import { SourceValue } from "./SpeakerScriptPreview.js";

export interface PitchProposalChangesProps {
  before: PitchSlideV2;
  after: PitchSlideV2;
  beforeQa?: PitchQaItem[];
  afterQa?: PitchQaItem[];
  isDark: boolean;
}

function QaItems({ items, isDark }: { items: readonly PitchQaItem[]; isDark: boolean }) {
  const { t } = useEditorI18n();
  const copy = t.pitch.scriptPreview;
  const fields = t.pitch.sourceEditor.fields;
  if (!items.length) return <p className="text-sm italic opacity-65">{copy.emptyList}</p>;
  return <div className="min-w-0 space-y-4">{items.map((item, index) => {
    const values = [
      [copy.qaPersona, item.persona], [copy.qaQuestion, item.question], [copy.qaAnswer, item.suggestedAnswer.text],
      [copy.qaPrepGap, item.prepGap], [fields.placeholderPrompt, item.suggestedAnswer.placeholderPrompt],
      [fields.groundingWarnings, item.suggestedAnswer.groundingWarning], [fields.id, item.id],
    ];
    return <article key={index} data-pitch-proposal-qa-index={index} className={`min-w-0 space-y-3 rounded-lg border p-3 ${isDark ? "border-white/10 bg-white/[0.03]" : "border-slate-200 bg-slate-50"}`}>
      <h5 className="text-sm font-bold">{t.pitch.sourceEditor.item(index + 1)}</h5>
      <dl className="min-w-0 space-y-3">{values.map(([label, value], fieldIndex) => <div key={fieldIndex}>
        <dt className="mb-1 text-xs font-semibold opacity-70">{label}</dt>
        <dd className="min-w-0 text-sm"><SourceValue value={{ present: value !== undefined, text: value ?? "" }} /></dd>
      </div>)}</dl>
      <div>
        <h6 className="mb-1 text-xs font-semibold opacity-70">{fields.epistemic}</h6>
        <p className="text-sm">{item.suggestedAnswer.epistemic === "source" ? t.pitch.badgeSource : item.suggestedAnswer.epistemic === "synthesis" ? t.pitch.badgeSynthesis : t.pitch.badgeVerify}</p>
      </div>
      <div>
        <h6 className="mb-1 text-xs font-semibold opacity-70">{copy.qaRelatedSlides}</h6>
        {item.relatedSlideIds.length ? <ul className="space-y-1 text-sm">{item.relatedSlideIds.map((id, i) => <li key={i}><SourceValue value={{ present: true, text: id }} /></li>)}</ul> : <p className="text-sm italic opacity-65">{copy.emptyList}</p>}
      </div>
      <div>
        <h6 className="mb-1 text-xs font-semibold opacity-70">{fields.sourceRefs}</h6>
        {item.suggestedAnswer.sourceRefs.length ? <ol className="space-y-3">{item.suggestedAnswer.sourceRefs.map((ref, i) => <li key={i} className="min-w-0 rounded border border-current/10 p-2">
          <dl className="min-w-0 space-y-2">{(["topicId", "field", "citationId", "locator"] as const).map((key) => <div key={key}>
            <dt className="text-xs opacity-70">{fields[key]}</dt><dd className="text-sm"><SourceValue value={{ present: ref[key] !== undefined, text: ref[key] ?? "" }} /></dd>
          </div>)}</dl>
        </li>)}</ol> : <p className="text-sm italic opacity-65">{copy.emptyList}</p>}
      </div>
    </article>;
  })}</div>;
}

export const PitchProposalChanges: React.FC<PitchProposalChangesProps> = React.memo(({ before, after, beforeQa, afterQa, isDark }) => {
  const { t } = useEditorI18n();
  const changes = useMemo(() => describePitchProposalChanges(before, after), [before, after]);
  const verification = useMemo(() => ({
    before: describePitchSourceMetadata(before).filter((entry) => ["groundingWarnings", "groundingWarning"].includes(String(entry.path.at(-1)))),
    after: describePitchSourceMetadata(after).filter((entry) => ["groundingWarnings", "groundingWarning"].includes(String(entry.path.at(-1)))),
  }), [before, after]);
  const qaChanged = canonicalJson(beforeQa ?? []) !== canonicalJson(afterQa ?? []);
  const source = t.pitch.sourceEditor;
  const pathPositions = (path: readonly (string | number)[]) => path.flatMap((part, index) => {
    if (typeof part !== "number" || path[index - 1] === "blocks") return [];
    const parent = path[index - 1];
    const label = parent === "rows" ? source.row : parent === "columns" || parent === "cells" ? source.column
      : parent === "series" ? source.series : parent === "values" || parent === "categories" ? source.value : source.item;
    return [label(part + 1)];
  });
  return (
    <div className="min-w-0 space-y-4">
      {(verification.before.length > 0 || verification.after.length > 0) && <details data-pitch-proposal-verification="" className={`min-w-0 rounded-xl border ${isDark ? "border-white/15" : "border-slate-200"}`}>
        <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500">{source.fields.groundingWarnings}</summary>
        <div className="grid min-w-0 gap-3 border-t border-current/10 p-3 sm:p-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))" }}>
          {(["before", "after"] as const).map((side) => <div key={side} data-pitch-proposal-side={side} className={`min-w-0 space-y-3 rounded-lg p-3 text-sm ${isDark ? "bg-white/[0.04]" : "bg-slate-50"}`}>
            <h4 className="text-xs font-semibold opacity-70">{side === "before" ? t.pitch.diffViewBefore : t.pitch.diffViewAfter}</h4>
            {verification[side].length ? verification[side].map((entry) => <div key={entry.key} data-pitch-proposal-path={entry.path.join(".")}>
              {entry.blockIndex !== undefined && <h5 className="mb-1 text-xs font-semibold [overflow-wrap:anywhere]">{[
                source.blockSection(entry.blockIndex + 1, source.blocks[entry.blockKind ?? ""] ?? ""), ...pathPositions(entry.path),
              ].join(" · ")}</h5>}
              <SourceValue value={entry.value} />
            </div>) : <SourceValue value={{ present: false, text: "" }} />}
          </div>)}
        </div>
      </details>}
      {qaChanged && <details data-pitch-proposal-qa="" className={`min-w-0 rounded-xl border ${isDark ? "border-white/15" : "border-slate-200"}`}>
        <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500">{t.pitch.qaTab}</summary>
        <div className="grid min-w-0 gap-4 border-t border-current/10 p-3 sm:p-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))" }}>
          {(["before", "after"] as const).map((side) => <div key={side} data-pitch-proposal-side={side} className="min-w-0 space-y-3">
            <h4 className="text-xs font-semibold">{side === "before" ? t.pitch.diffViewBefore : t.pitch.diffViewAfter}</h4>
            <QaItems items={(side === "before" ? beforeQa : afterQa) ?? []} isDark={isDark} />
          </div>)}
        </div>
      </details>}
      {changes.length ? <details data-pitch-proposal-changes="" className={`min-w-0 rounded-xl border ${isDark ? "border-white/15" : "border-slate-200"}`}>
      <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500">
        {t.pitch.scriptPreview.otherChanges(changes.length)}
      </summary>
      <div className="min-w-0 space-y-4 border-t border-current/10 p-3 sm:p-4">
        {changes.map((change) => {
          const positions: string[] = [];
          if (change.blockIndex !== undefined) positions.push(source.blockSection(change.blockIndex + 1, source.blocks[change.blockKind ?? ""] ?? ""));
          positions.push(...pathPositions(change.path));
          positions.push(source.fields[change.labelKey] ?? source.sourceSection);
          return (
            <section key={change.key} data-pitch-proposal-path={change.path.join(".")} className="min-w-0 space-y-2">
              <h4 className="min-w-0 text-xs font-semibold [overflow-wrap:anywhere]">
                <span className="mr-2 opacity-65">{t.pitch.scriptPreview.changeCategories[change.category]}</span>
                {positions.join(" · ")}
              </h4>
              <div className="grid min-w-0 gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 18rem), 1fr))" }}>
                {(["before", "after"] as const).map((side) => (
                  <div key={side} data-pitch-proposal-side={side} className={`min-w-0 rounded-lg p-3 text-sm ${isDark ? "bg-white/[0.04]" : "bg-slate-50"}`}>
                    <h5 className="mb-1.5 text-xs font-semibold opacity-70">{side === "before" ? t.pitch.diffViewBefore : t.pitch.diffViewAfter}</h5>
                    <SourceValue value={change[side]} />
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      </details> : <p className="text-xs opacity-70">{t.pitch.scriptPreview.noOtherChanges}</p>}
    </div>
  );
});
PitchProposalChanges.displayName = "PitchProposalChanges";
