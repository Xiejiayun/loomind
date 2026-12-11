import React from "react";
import type { PitchSpeakerNotes } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";

export interface SourceDisplayValue {
  present: boolean;
  text: string;
}

/** Keep the exact authored value in its own node, including an explicit blank. */
export function SourceValue({ value }: { value: SourceDisplayValue }) {
  const { t } = useEditorI18n();
  const presence = !value.present ? "absent" : value.text === "" ? "empty" : "value";
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]" data-presence={presence}>
      <span data-pitch-script-value="" data-presence={presence} className="whitespace-pre-wrap">{value.present ? value.text : ""}</span>
      {presence !== "value" && (
        <span className="italic opacity-65">{presence === "absent" ? t.pitch.scriptPreview.notProvided : t.pitch.scriptPreview.emptyItem}</span>
      )}
    </div>
  );
}

export interface SpeakerScriptViewProps {
  notes: PitchSpeakerNotes;
  isDark: boolean;
  source?: "current" | "before" | "after";
}

export const SpeakerScriptView: React.FC<SpeakerScriptViewProps> = React.memo(({ notes, isDark, source = "current" }) => {
  const { t } = useEditorI18n();
  const fields: Array<{ key: keyof PitchSpeakerNotes; label: string; value: string | number | string[] | undefined }> = [
    { key: "openingHook", label: t.pitch.openingHookLabel, value: notes.openingHook },
    { key: "talkingPoints", label: t.pitch.talkingPointsLabel, value: notes.talkingPoints },
    { key: "overflowText", label: t.pitch.scriptPreview.rawOverflow, value: notes.overflowText },
    { key: "transitionToNext", label: t.pitch.scriptPreview.transition, value: notes.transitionToNext },
    { key: "caveatsAndSources", label: t.pitch.caveatsLabel, value: notes.caveatsAndSources },
    { key: "estimatedSeconds", label: t.pitch.scriptPreview.duration, value: notes.estimatedSeconds },
  ];
  return (
    <div data-pitch-script={source} className="min-w-0 space-y-4 text-sm">
      {fields.map(({ key, label, value }) => {
        const presence = value === undefined ? "absent" : value === "" || (Array.isArray(value) && value.length === 0) ? "empty" : "value";
        return (
          <section key={key} data-pitch-script-field={key} data-presence={presence} className="min-w-0">
            <h4 className="mb-1.5 text-xs font-semibold opacity-70">{label}</h4>
            <div className={`min-w-0 rounded-lg border p-3 ${isDark ? "border-white/10 bg-white/[0.03]" : "border-slate-200 bg-slate-50"}`}>
              {Array.isArray(value) ? value.length ? (
                <ol className="list-decimal space-y-2 pl-5">
                  {value.map((text, index) => (
                    <li key={index} data-pitch-script-index={index} data-presence={text === "" ? "empty" : "value"}>
                      <SourceValue value={{ present: true, text }} />
                    </li>
                  ))}
                </ol>
              ) : (
                <div data-presence="empty">
                  <span data-pitch-script-value="" data-presence="empty" />
                  <span className="italic opacity-65">{t.pitch.scriptPreview.emptyList}</span>
                </div>
              ) : (
                <>
                  <SourceValue value={{ present: value !== undefined, text: value === undefined ? "" : String(value) }} />
                  {typeof value === "number" && <span className="mt-1 block text-xs opacity-65">{t.pitch.scriptPreview.seconds(value)}</span>}
                </>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
});
SpeakerScriptView.displayName = "SpeakerScriptView";

export interface SpeakerScriptPreviewProps {
  before: PitchSpeakerNotes;
  after: PitchSpeakerNotes;
  isDark: boolean;
}

export const SpeakerScriptPreview: React.FC<SpeakerScriptPreviewProps> = React.memo(({ before, after, isDark }) => {
  const { t } = useEditorI18n();
  return (
    <section aria-label={t.pitch.scriptPreview.title} data-pitch-script-comparison="" className="min-w-0">
      <h3 className="mb-4 text-sm font-bold">{t.pitch.scriptPreview.title}</h3>
      <div className="grid min-w-0 gap-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 20rem), 1fr))" }}>
        <div className="min-w-0">
          <h4 className="mb-3 text-sm font-bold">{t.pitch.diffViewBefore}</h4>
          <SpeakerScriptView notes={before} source="before" isDark={isDark} />
        </div>
        <div className="min-w-0">
          <h4 className="mb-3 text-sm font-bold text-indigo-500 dark:text-indigo-300">{t.pitch.diffViewAfter}</h4>
          <SpeakerScriptView notes={after} source="after" isDark={isDark} />
        </div>
      </div>
    </section>
  );
});
SpeakerScriptPreview.displayName = "SpeakerScriptPreview";
