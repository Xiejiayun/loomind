import { useMemo, useState } from "react";
import type { PitchSlideV2, MindmapSheet, TopicEvidenceStatus } from "@loomind/core";
import { useEditorI18n } from "../i18n.js";
import { ChartDataNotes } from "./ChartDataNotes.js";
import { getSlideChartData } from "./chart-presentation.js";
import { inspectPitchEvidence } from "./pitch-evidence.js";

export function DeepDive({ sheet, slide, slides, initialClaim }: {
  sheet: MindmapSheet; slide: PitchSlideV2; slides: PitchSlideV2[]; initialClaim?: string;
}) {
  const { t, locale } = useEditorI18n();
  const { pitch, evidence } = t;
  const [selected, setSelected] = useState(initialClaim);
  const data = useMemo(() => inspectPitchEvidence(sheet, slides, slide, selected), [sheet, slides, slide, selected]);
  const states: Record<TopicEvidenceStatus, string> = {
    none: evidence.stateNone, missing: evidence.stateMissing, unbound: evidence.stateUnbound,
    bound: evidence.stateBound, reviewed: evidence.stateReviewed, stale: evidence.stateStale,
  };
  return <div data-pitch-dive="" className="mx-auto grid max-w-5xl gap-5 py-6 text-sm leading-relaxed wrap-anywhere sm:py-10 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
    <div className="min-w-0 space-y-5">
      <button type="button" onClick={() => setSelected(undefined)} className="text-left text-lg font-semibold text-indigo-200 hover:underline">{slide.headline}</button>
      {data.claim && <h2 className="text-xl font-semibold sm:text-3xl">{data.claim.text}</h2>}
      {data.metrics.map((item, index) => <div key={index} className="rounded-xl bg-indigo-400/10 p-4">
        <span>{item.title}</span>
        <p className="text-3xl font-medium tabular-nums">{item.metric?.value}{item.metric?.unit} {item.metric?.delta}</p>
        <p className="text-slate-300">{pitch.chart.sample}: {item.metric?.sample || pitch.chart.notProvided}</p>
      </div>)}
      {data.needsReview && <div role="note" className="rounded-xl border border-amber-300/30 bg-amber-200/5 p-4 text-amber-200">
        <strong>{pitch.needsVerification}</strong>
        {(!data.citations.length || data.unresolved) && <p>{pitch.noDirectCitation}</p>}
        {data.claim?.groundingWarning && <p>{data.claim.groundingWarning}</p>}
        {data.claim?.placeholderPrompt && <p>{data.claim.placeholderPrompt}</p>}
        {slide.groundingWarnings?.map((item, index) => <p key={index}>{item.message}</p>)}
      </div>}
      {data.citations.map((citation, index) => <details key={index} className="rounded-xl border border-white/15 p-4">
        <summary className="cursor-pointer font-medium text-indigo-200">{citation.sourceName} · {citation.locator || citation.page || citation.id}</summary>
        <blockquote className="mt-3 border-l-2 border-indigo-300 pl-4 whitespace-pre-wrap">{citation.quote || pitch.noExcerpt}</blockquote>
      </details>)}
      <ChartDataNotes sections={getSlideChartData(slide, locale)} locale={locale} />
      <p className="text-xs text-slate-400">{evidence.stateHelp}</p>
    </div>
    <div className="min-w-0 space-y-4">
      <section className="space-y-3 rounded-2xl bg-white/5 p-4">
        <h3 className="font-semibold text-indigo-200">{pitch.diveContext}</h3>
        {data.context.map(topic => <div key={topic.id}>
          <p>{topic.title}</p><p className="text-xs text-slate-400">{states[topic.state]}</p>
          {topic.children.map((child, index) => <p key={index} className="ml-2 border-l border-white/15 pl-3 text-slate-300">{child}</p>)}
        </div>)}
        {data.related.map(item => <p key={item.id} className={item.kind === "supports" ? "text-teal-200" : "text-amber-200"}>
          {t.canvas.semanticKinds[item.kind]} · {item.title}
        </p>)}
        {!data.context.length && <p>{pitch.chart.notProvided}</p>}
      </section>
      {data.claims.length > 0 && <section className="space-y-1 rounded-2xl bg-white/5 p-4">
        <h3 className="mb-2 font-semibold text-indigo-200">{pitch.diveClaims}</h3>
        {data.claims.map(({ key, grounded }) => <button type="button" key={key} aria-pressed={selected === key} onClick={() => setSelected(key)}
          className="block min-h-11 w-full rounded-lg p-2 text-left hover:bg-white/10 aria-pressed:bg-indigo-400/20">
          {grounded.text || grounded.placeholderPrompt || pitch.needsVerification}
          {grounded.epistemic !== "source" && <span className="ml-2 text-xs text-amber-200">{pitch.needsVerification}</span>}
        </button>)}
      </section>}
    </div>
  </div>;
}
