import { useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { collectPitchSlideSourceTopicIds, generateId, type MindmapSheet, type PitchQaItem, type PitchSlideV2 } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";
import { hasWeakEvidence, nextDiscussion, presenterPace, recordKinds, type MeetingRecord, type RecordKind } from "./copilot.js";
import type { PresentationRoute } from "./presentation-route.js";
import type { PresentationTimerStore } from "./PitchOverlay.js";

interface CopilotProps {
  target: Window;
  sheet: MindmapSheet;
  slide: PitchSlideV2;
  slides: PitchSlideV2[];
  current: number;
  route: PresentationRoute | null;
  cue?: string;
  qa: PitchQaItem[];
  timer: PresentationTimerStore;
  timerControls: ReactNode;
  back: () => void;
  forward: () => void;
  jump: (index: number) => void;
  shorten: () => void;
  blackout: boolean;
  toggleBlackout: () => void;
  canBack: boolean;
  canForward: boolean;
  close: () => void;
  finish: () => void;
  records: MeetingRecord[];
  update: (records: MeetingRecord[]) => void;
}

function duration(seconds: number) {
  const value = Math.abs(seconds);
  return Math.floor(value / 60) + ":" + String(value % 60).padStart(2, "0");
}

export function PitchCopilot(props: CopilotProps) {
  const { target, sheet, slide, slides, current, timer, route, records, update } = props;
  const { t: { pitch } } = useEditorI18n();
  const [kind, setKind] = useState<RecordKind>("objection");
  const [draft, setDraft] = useState("");
  const { seconds } = useSyncExternalStore(timer.subscribe, timer.getSnapshot, timer.getSnapshot);
  const pace = presenterPace(slides, current, Math.max(0, seconds - (route?.shortenedSeconds ?? 0)), route?.seconds, route?.shortenedAt);
  const suggested = nextDiscussion(sheet, slides, current);
  const notes = slide.speakerNotes;
  const questions = props.qa.filter(item => !item.relatedSlideIds.length || item.relatedSlideIds.includes(slide.slideId));
  const labels = { decision: pitch.meetingDecision, objection: pitch.meetingObjection, gap: pitch.meetingGap, action: pitch.meetingAction };
  const question = slide.archetype === "kpi-scorecard" || slide.blocks.some(block => block.kind === "visual-media" && block.mediaKind === "chart")
    ? pitch.askScope : pitch.askReason;
  const record = (category: RecordKind, text: string) => {
    if (!text.trim()) return;
    update([...records, { id: generateId("item"), kind: category, text: text.trim(), headline: slide.headline,
      sourceTopicId: collectPitchSlideSourceTopicIds(slide)[0] }]);
  };
  const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-white/20 px-4 text-sm hover:bg-white/10 disabled:opacity-40";
  const section = "min-w-0 space-y-3 rounded-2xl border border-white/10 bg-white/5 p-4";
  return createPortal(<main data-pitch-copilot="" data-editor-theme="dark"
    className="lm-editor-theme min-h-dvh space-y-4 bg-[#090d18] p-4 text-sm leading-relaxed wrap-anywhere text-slate-100">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div><h1 className="font-semibold text-indigo-200">{pitch.copilot}</h1><p className="text-xs text-slate-400">{pitch.copilotHint}</p></div>
      <button type="button" className={button} onClick={props.close} aria-label={pitch.closePanel}><X className="size-4" /></button>
    </header>
    <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#161c2e] p-3 shadow-lg">
      {props.timerControls}
      <span data-copilot-pace="" className={pace.over ? "text-amber-300" : "text-emerald-300"}>
        {pace.over ? pitch.paceLate : pitch.paceOk} · {duration(pace.slideRemaining)}
      </span>
      <div className="flex items-center gap-2">
        <button type="button" className={button} disabled={!props.canBack} aria-label={pitch.prevSlide} onClick={props.back}><ChevronLeft className="size-4" /></button>
        <span className="font-mono">{current + 1}/{slides.length}</span>
        <button type="button" className={button} disabled={!props.canForward} aria-label={pitch.nextSlide} onClick={props.forward}><ChevronRight className="size-4" /></button>
      </div>
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      <section className={section}>
        <h2 className="text-xl font-semibold">{slide.headline}</h2>
        {props.cue && <p className="rounded-xl bg-indigo-400/15 p-3 text-indigo-200">AI · {props.cue}</p>}
        {notes.openingHook && <p>{notes.openingHook}</p>}
        <ul className="list-disc space-y-2 pl-5">{notes.talkingPoints.map((point, index) => <li key={index}>{point}</li>)}</ul>
        {notes.transitionToNext && <p className="text-emerald-200">→ {notes.transitionToNext}</p>}
        {suggested !== undefined && <button type="button" data-copilot-jump="" className="flex min-h-12 w-full items-center justify-between gap-2 rounded-xl bg-indigo-400/15 p-3 text-left text-indigo-200 hover:bg-indigo-400/25" onClick={() => props.jump(suggested)}>
          <span>{pitch.suggestedBranch} · {slides[suggested].headline}</span><ArrowRight className="size-4 shrink-0" />
        </button>}
      </section>
      <section className={section}>
        {(hasWeakEvidence(slide) || notes.caveatsAndSources.length > 0) && <div className="space-y-2 text-amber-200">
          <h2 className="font-semibold">{pitch.weakEvidence}</h2>
          {hasWeakEvidence(slide) && <p>{pitch.needsVerification} · {slide.headline}</p>}
          {slide.groundingWarnings?.map((warning, index) => <p key={index}>{warning.message}</p>)}
          {notes.caveatsAndSources.map((caveat, index) => <p key={index}>{caveat}</p>)}
        </div>}
        <h2 className="font-semibold text-indigo-200">{pitch.qaTab}</h2>
        {questions.map((item, index) => <div key={index} className="space-y-1 border-t border-white/10 pt-2">
          <p className="font-semibold">{item.persona} · {item.question}</p>
          <p>{item.suggestedAnswer.text}</p>
          {item.prepGap && <p className="text-amber-200">{item.prepGap}</p>}
          <button type="button" className={button} onClick={() => record(item.prepGap ? "gap" : "objection", item.prepGap || item.question)}>
            <Plus className="size-4" />{item.prepGap ? labels.gap : labels.objection}
          </button>
        </div>)}
        {!questions.length && <button type="button" className="flex min-h-11 items-center gap-2 text-left hover:underline" onClick={() => record("gap", question)}>
          <Plus className="size-4 shrink-0" />{question}
        </button>}
      </section>
    </div>
    <section className={section}>
      <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); record(kind, draft); setDraft(""); }}>
        <select aria-label={pitch.recordItem} value={kind} onChange={event => setKind(event.target.value as RecordKind)} className="min-h-11 rounded-lg bg-slate-800 px-2">
          {recordKinds.map(option => <option key={option} value={option}>{labels[option]}</option>)}
        </select>
        <input type="text" value={draft} onChange={event => setDraft(event.target.value)} aria-label={labels[kind]} placeholder={labels[kind]} maxLength={240}
          className="min-h-11 min-w-0 flex-1 basis-48 rounded-lg border border-white/20 px-3" />
        <button type="submit" disabled={!draft.trim()} className={button}>{pitch.recordItem}</button>
      </form>
      <p className="text-xs text-slate-400">{pitch.sessionDraft}</p>
      <ul aria-live="polite">{records.map((item, index) => <li key={item.id} className="flex items-center gap-2 border-t border-white/10 py-1">
        <span className="text-indigo-200">{labels[item.kind]}</span><span className="min-w-0 flex-1">{item.text}</span>
        <button type="button" className="grid size-11 place-items-center" aria-label={pitch.sourceEditor.removeItem(index + 1)} onClick={() => update(records.filter(entry => entry.id !== item.id))}><X className="size-4" /></button>
      </li>)}</ul>
    </section>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} aria-pressed={props.blackout} onClick={props.toggleBlackout}>{pitch.blackoutBtn}</button>
      <button type="button" className={button} disabled={route?.shortenedAt !== undefined || current >= slides.length - 1} onClick={props.shorten}>{pitch.twoMinutes}</button>
      <button type="button" className={button} onClick={props.finish}>{pitch.backToStudio}</button>
    </div>
  </main>, target.document.body);
}
