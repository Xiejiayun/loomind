import { collectPitchSlideGrounding, collectPitchSlideSourceTopicIds, type MindmapSheet, type PitchSlideV2 } from "@loomind/core";
import { slideSeconds } from "./presentation-route.js";

export const recordKinds = ["decision", "objection", "gap", "action"] as const;
export type RecordKind = typeof recordKinds[number];
export interface MeetingRecord {
  id: string;
  kind: RecordKind;
  text: string;
  sourceTopicId?: string;
  headline: string;
  owner?: string;
  dueDate?: string;
}

export function nextDiscussion(sheet: MindmapSheet, slides: PitchSlideV2[], current: number) {
  const page = slides[current];
  if (!page) return undefined;
  const sources = new Set(collectPitchSlideSourceTopicIds(page));
  const related = new Set<string>();
  for (const link of sheet.relationships) {
    if (link.semanticKind !== "contradicts" && link.semanticKind !== "supports") continue;
    if (sources.has(link.toId)) related.add(link.fromId);
    if (link.semanticKind === "contradicts" && sources.has(link.fromId)) related.add(link.toId);
  }
  const next = slides.findIndex((slide, index) => index > current && !slide.hidden &&
    collectPitchSlideSourceTopicIds(slide).some(id => related.has(id)));
  if (next !== -1) return next;
  const following = slides.findIndex((slide, index) => index > current && !slide.hidden);
  return following < 0 ? undefined : following;
}

export function hasWeakEvidence(slide: PitchSlideV2) {
  return Boolean(slide.groundingWarnings?.length || collectPitchSlideGrounding(slide).count ||
    slide.headlineEpistemic !== "source" || !collectPitchSlideSourceTopicIds(slide).length);
}

export function presenterPace(slides: PitchSlideV2[], current: number, elapsed: number, budget?: number, start = 0) {
  const durations = slides.slice(start).map(slideSeconds);
  const total = durations.reduce((sum, seconds) => sum + seconds, 0);
  const target = budget ?? total;
  const end = Math.round(durations.slice(0, Math.max(0, current - start + 1)).reduce((sum, seconds) => sum + seconds, 0) * target / Math.max(1, total));
  return { remaining: target - elapsed, over: elapsed > end, slideRemaining: end - elapsed };
}
