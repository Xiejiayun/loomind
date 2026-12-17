import { useMemo, useState } from "react";
import { Check, Play, Plus, X } from "lucide-react";
import { collectPitchSlideSourceTopicIds, generateId, richTextToPlainText, type MindmapSheet, type PitchSlideV2 } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";
import { recordKinds, type MeetingRecord, type RecordKind } from "./copilot.js";
import { meetingLabels, meetingPlayback } from "./meeting-memory.js";

interface MeetingReviewProps {
  sheet: MindmapSheet;
  slides: PitchSlideV2[];
  current?: PitchSlideV2;
  records: MeetingRecord[];
  update: (items: MeetingRecord[]) => void;
  readOnly: boolean;
  onApply: (items: MeetingRecord[]) => string | undefined;
  onStart: (pages: number[]) => void;
}

export function MeetingReview({ sheet, slides, current, records, update, readOnly, onApply, onStart }: MeetingReviewProps) {
  const { t: { pitch } } = useEditorI18n();
  const [included, setIncluded] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string>();
  const previous = useMemo(() => meetingPlayback(sheet, slides), [sheet, slides]);
  const labels = meetingLabels(pitch);
  const chosen = records.filter(item => included.has(item.id));
  const include = (id: string, checked: boolean) => {
    const next = new Set(included);
    if (checked) next.add(id);
    else next.delete(id);
    setIncluded(next);
  };
  const add = (kind: RecordKind) => {
    const slide = current?.hidden ? undefined : current;
    const id = generateId("item");
    update([...records, { id, kind, text: "", headline: slide?.headline ?? "",
      sourceTopicId: slide && collectPitchSlideSourceTopicIds(slide)[0] }]);
    include(id, true);
  };
  const edit = (id: string, fields: Partial<MeetingRecord>) => update(records.map(item => item.id === id ? { ...item, ...fields } : item));
  const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/20 px-4 text-sm hover:bg-white/10 disabled:opacity-40";
  const input = "min-h-11 w-full min-w-0 rounded-xl border border-white/15 bg-slate-950 px-3 py-2 text-base text-white focus:border-indigo-400 [color-scheme:dark]";
  return <div data-meeting-review="" className="mx-auto max-w-3xl space-y-6 pt-6 pb-12 text-sm leading-relaxed wrap-anywhere">
    {previous && <section className="space-y-3 rounded-2xl border border-indigo-300/25 bg-indigo-400/10 p-4 sm:p-6">
      <h2 className="text-lg font-semibold text-indigo-200">{pitch.meetingChanges}</h2>
      <details className="text-slate-300">
        <summary className="cursor-pointer py-1">{richTextToPlainText(previous.latest.title)}</summary>
        {previous.latest.children.map(group => <div key={group.id} className="my-3">
          <h3 className="font-semibold text-white">{richTextToPlainText(group.title)}</h3>
          <ul className="list-disc pl-5">{group.children.map(item => <li key={item.id}>
            {item.task?.status === "done" && <Check className="mr-1 inline size-4 text-emerald-300" />}
            {[richTextToPlainText(item.title), item.task?.owner, item.task?.dueDate].filter(Boolean).join(" · ")}
          </li>)}</ul>
        </div>)}
      </details>
      {previous.changed.length ? <>
        <ol className="space-y-1">{previous.changed.map(index => <li key={index} data-meeting-change={index}>
          <span className="mr-2 font-mono text-indigo-300">{index + 1}</span>{slides[index].headline}
        </li>)}</ol>
        <button type="button" data-pitch-action="start-changes" className={button} onClick={() => onStart(previous.pages)}>
          <Play className="size-4" />{pitch.meetingPlay} · {previous.changed.length}
        </button>
      </> : <p>{pitch.meetingNoChanges}</p>}
    </section>}
    <p className="text-slate-300">{readOnly ? pitch.sourceEditor.readOnly : pitch.meetingHint}</p>
    {!readOnly && <div className="flex flex-wrap gap-2">{recordKinds.map(kind => <button key={kind} type="button"
      data-meeting-add={kind} onClick={() => add(kind)} className={button}><Plus className="size-4" />{labels[kind]}</button>)}</div>}
    {records.map((item, index) => <section key={item.id} data-meeting-kind={item.kind} className="space-y-3 rounded-2xl border border-white/15 bg-white/5 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-indigo-200">
          <input type="checkbox" className="size-5 accent-indigo-400" checked={included.has(item.id)} disabled={readOnly}
            onChange={event => include(item.id, event.target.checked)} />{pitch.meetingInclude} {index + 1}
        </label>
        <select value={item.kind} aria-label={pitch.recordItem} disabled={readOnly} className="min-h-11 min-w-0 rounded-xl bg-slate-800 px-2"
          onChange={event => edit(item.id, { kind: event.target.value as RecordKind })}>
          {recordKinds.map(kind => <option value={kind} key={kind}>{labels[kind]}</option>)}
        </select>
        <button type="button" className="ml-auto grid size-11 place-items-center rounded-full hover:bg-white/10" aria-label={pitch.sourceEditor.removeItem(index + 1)}
          onClick={() => { include(item.id, false); update(records.filter(entry => entry.id !== item.id)); }}><X className="size-4" /></button>
      </div>
      {item.headline && <p className="text-xs text-slate-400">{item.headline}</p>}
      <textarea aria-label={labels[item.kind]} value={item.text} rows={2} readOnly={readOnly} maxLength={800}
        className={input} onChange={event => edit(item.id, { text: event.target.value })} />
      {item.kind === "action" && <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 space-y-1">{pitch.meetingOwner}<input className={input} value={item.owner ?? ""} maxLength={80} readOnly={readOnly}
          onChange={event => edit(item.id, { owner: event.target.value })} /></label>
        <label className="min-w-0 space-y-1">{pitch.meetingDue}<input className={input} type="date" value={item.dueDate ?? ""} readOnly={readOnly}
          onChange={event => edit(item.id, { dueDate: event.target.value })} /></label>
      </div>}
    </section>)}
    {records.length > 0 && <footer className="sticky bottom-0 space-y-2 border-t border-white/10 bg-[#090d18] py-3">
      <p className="text-xs text-slate-400">{pitch.sessionDraft}</p>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      {!readOnly && <button type="button" data-pitch-action="apply-meeting" disabled={!chosen.length || chosen.some(item => !item.text.trim())}
        onClick={() => setError(onApply(chosen))} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-indigo-500 px-5 font-semibold text-white disabled:opacity-40">
        <Check className="size-4" />{pitch.syncMindmapApply} · {chosen.length}
      </button>}
    </footer>}
  </div>;
}
