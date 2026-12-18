import { useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Play, Sparkles } from "lucide-react";
import { directPitchPresentation } from "@loomind/ai";
import type { PitchSlideV2 } from "@loomind/core";
import type { EditorAiRuntime } from "../ai-runtime.js";
import { useEditorI18n } from "../i18n.js";
import { isProtectedSlide, planPresentation, routeKinds, slideSeconds, type PresentationRoute, type RouteAdvice, type RouteKind } from "./presentation-route.js";

export function DirectorPanel({ slides, initialAudience, ai, onStart }: {
  slides: PitchSlideV2[]; initialAudience?: string; ai?: EditorAiRuntime; onStart: (route: PresentationRoute) => void;
}) {
  const { t: { pitch }, locale } = useEditorI18n();
  const [kind, setKind] = useState<RouteKind>("review");
  const [audience, setAudience] = useState(initialAudience ?? "");
  const [advice, setAdvice] = useState<RouteAdvice[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const route = useMemo(() => planPresentation(slides, kind, advice), [slides, kind, advice]);
  const duration = route.pages.reduce((total, index) => total + slideSeconds(slides[index]), 0);
  const labels = { quick: pitch.routeQuick, review: pitch.routeReview, deep: pitch.routeDeep, teach: pitch.routeTeach, explore: pitch.routeExplore };
  useEffect(() => {
    setAdvice([]);
    setPending(false);
    setError("");
    return () => request.current?.abort();
  }, [slides, kind, audience, ai?.transport]);

  const prepare = async () => {
    if (!ai || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    try {
      const suggestions = await directPitchPresentation({ transport: ai.transport, slides, locale, audience, kind, signal: controller.signal });
      if (controller.signal.aborted) return;
      setAdvice(suggestions);
      ai.onRefreshConfig?.();
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : pitch.aiErrorFallback);
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  };

  return <div data-pitch-director="" className="mx-auto grid w-full max-w-5xl gap-6 py-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:py-12">
    <div className="min-w-0 space-y-4">
      <h2 className="flex items-center gap-3 text-xl font-semibold"><Clapperboard className="size-6 text-indigo-300" />{pitch.director}</h2>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-1">
        {routeKinds.map(option => <button type="button" key={option} data-pitch-route={option} aria-pressed={kind === option}
          className="min-h-11 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-left text-sm hover:bg-white/10 aria-pressed:border-indigo-300 aria-pressed:bg-indigo-500/20"
          onClick={() => setKind(option)}>{labels[option]}</button>)}
      </div>
      {ai && <div className="space-y-2 rounded-2xl border border-white/10 p-4 text-sm">
        <label className="block">{pitch.audienceLabel}
          <input type="text" maxLength={160} value={audience} onChange={event => setAudience(event.target.value)} placeholder={pitch.audiencePlaceholder}
            className="mt-2 min-h-11 w-full rounded-lg border border-white/20 bg-black/20 px-3" />
        </label>
        <p className="text-xs text-slate-400">{pitch.directorPrivacy}</p>
        <button type="button" disabled={pending} data-pitch-action="direct-ai" onClick={() => void prepare()}
          className="inline-flex min-h-11 items-center gap-2 text-indigo-200 hover:text-white disabled:opacity-60">
          <Sparkles className="size-4" />{pending ? pitch.aiRefining : pitch.directorAi}
        </button>
        {error && <p role="alert" className="text-amber-200">{error}</p>}
      </div>}
    </div>
    <div className="min-w-0 space-y-3 rounded-3xl border border-white/10 bg-white/5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-lg font-semibold tabular-nums">{labels[kind]} · {Math.floor(duration / 60)}:{String(duration % 60).padStart(2, "0")}</span>
        <button type="button" data-pitch-action="start-route" disabled={!route.pages.length || pending} onClick={() => onStart(route)}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-indigo-500 px-5 font-semibold hover:bg-indigo-400 disabled:opacity-50"><Play className="size-4" />{pitch.modePresent}</button>
      </div>
      {route.seconds && duration > route.seconds && <p className="text-sm text-amber-200">{pitch.routeOverBudget}</p>}
      <ol className="space-y-2 md:max-h-[58dvh] md:overflow-auto">
        {route.pages.map((index, position) => <li key={index} data-pitch-route-page={index} className="flex gap-3 rounded-xl bg-black/20 p-3 text-sm">
          <span className="font-mono text-indigo-300">{String(position + 1).padStart(2, "0")}</span>
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p>{slides[index].headline}</p>
            {route.cues.get(index) && <p className="mt-1 text-indigo-200">AI · {route.cues.get(index)}</p>}
            {isProtectedSlide(slides[index]) && <span className="text-xs text-amber-200">{pitch.caveatsLabel}</span>}
          </div>
          <span className="text-xs text-slate-400">{pitch.scriptPreview.seconds(slideSeconds(slides[index]))}</span>
        </li>)}
      </ol>
    </div>
  </div>;
}
