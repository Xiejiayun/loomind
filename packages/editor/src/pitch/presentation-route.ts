import { collectPitchSlideGrounding, type PitchSlideV2, type SlideBlock } from "@loomind/core";

export const routeKinds = ["quick", "review", "deep", "teach", "explore"] as const;
export type RouteKind = typeof routeKinds[number];
export interface RouteAdvice { index: number; cue: string }
export interface PresentationRoute {
  kind: RouteKind;
  pages: number[];
  cues: Map<number, string>;
  seconds?: number;
  shortenedAt?: number;
  shortenedSeconds?: number;
}

function blockSteps(block: SlideBlock): number {
  if (block.kind === "cards" || block.kind === "bullets") return block.items.length;
  if (block.kind === "table") return block.rows.length;
  return 1;
}

export function revealCount(slide: PitchSlideV2, before = slide.blocks.length): number {
  return slide.blocks.slice(0, before).reduce((count, block) => count + blockSteps(block), 0);
}

export function slideSeconds(slide: PitchSlideV2): number {
  return slide.speakerNotes.estimatedSeconds ?? 45;
}

export function isProtectedSlide(slide: PitchSlideV2): boolean {
  return slide.scqaStage === "complication" || slide.archetype === "risk-action-plan" ||
    slide.blocks.some(block => block.kind === "table" && block.tableRole === "risk") ||
    Boolean(slide.speakerNotes.caveatsAndSources.length || slide.groundingWarnings?.length || collectPitchSlideGrounding(slide).count);
}

function stage(slide: PitchSlideV2) {
  if (slide.scqaStage) return slide.scqaStage;
  switch (slide.archetype) {
    case "hero-cover": return "cover";
    case "executive-thesis": return "answer";
    case "risk-action-plan": return "action";
    case "section-divider": return "situation";
    default: return "evidence";
  }
}

function fitTime(slides: PitchSlideV2[], candidates: number[], budget: number, quick: boolean) {
  const selected = new Set(candidates.filter(index => isProtectedSlide(slides[index])));
  const one = (role: ReturnType<typeof stage>) => candidates.find(index => stage(slides[index]) === role);
  for (const index of [one("answer") ?? candidates[0], one("action"), one("evidence")]) {
    if (index !== undefined) selected.add(index);
  }
  let remaining = budget - [...selected].reduce((sum, index) => sum + slideSeconds(slides[index]), 0);
  for (const index of candidates) {
    const duration = slideSeconds(slides[index]);
    if (selected.has(index) || duration > remaining || (quick && stage(slides[index]) === "cover")) continue;
    remaining -= duration;
    selected.add(index);
  }
  return candidates.filter(index => selected.has(index));
}

export function planPresentation(slides: PitchSlideV2[], kind: RouteKind, advice: RouteAdvice[] = []): PresentationRoute {
  const visible = slides.flatMap((slide, index) => slide.hidden ? [] : [index]);
  const cues = new Map(advice.filter(item => visible.includes(item.index)).map(item => [item.index, item.cue]));
  const order = kind === "quick" ? ["answer", "evidence", "complication", "action"] :
    kind === "review" ? ["cover", "situation", "evidence", "question", "complication", "answer", "action"] :
    kind === "teach" ? ["cover", "question", "situation", "complication", "evidence", "answer", "action"] : [];
  const rank = (index: number) => {
    const position = order.indexOf(stage(slides[index]));
    return position < 0 ? order.length : position;
  };
  const ordered = [...new Set([...cues.keys(), ...visible.sort((first, second) => rank(first) - rank(second))])];
  const seconds = kind === "quick" ? 180 : kind === "review" ? 600 : kind === "deep" ? 1800 : undefined;
  const pages = seconds && kind !== "deep" ? fitTime(slides, ordered, seconds, kind === "quick") : ordered;
  return { kind, pages, cues, seconds };
}

export function finishInTwoMinutes(slides: PitchSlideV2[], pages: number[], current: number, route: PresentationRoute | null): PresentationRoute {
  const prefix = pages.slice(0, current + 1);
  const remaining = pages.slice(current + 1).filter(index => slides[index] && !slides[index].hidden);
  const rest = fitTime(slides, remaining, 120, true);
  return { kind: route?.kind ?? "quick", cues: route?.cues ?? new Map(), seconds: 120, shortenedAt: current,
    pages: [...prefix, ...rest] };
}
