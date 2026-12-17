import type { PitchSlideV2, ScqaStage } from "@loomind/core";
import { expect, it } from "vitest";
import { finishInTwoMinutes, planPresentation } from "../src/pitch/presentation-route.js";

function page(stage: ScqaStage, seconds = 60): PitchSlideV2 {
  return { slideId: "repeated-id", scqaStage: stage, archetype: "bento-grid", headline: stage, headlineEpistemic: "synthesis",
    blocks: [], sourceTopicIds: [], sourceHashes: {}, speakerNotes: { estimatedSeconds: seconds, talkingPoints: [], caveatsAndSources: [] } };
}

const pages = [page("cover"), page("situation"), page("answer"), page("evidence"), page("question"), page("action"), { ...page("answer"), hidden: true }];

it("uses a single deck for five routes, retaining repeated occurrences and omitting hidden pages", () => {
  const before = structuredClone(pages);
  expect(planPresentation(pages, "quick").pages).toEqual([2, 3, 5]);
  expect(planPresentation(pages, "review").pages).toEqual([0, 1, 3, 4, 2, 5]);
  expect(planPresentation(pages, "deep").pages).toEqual([0, 1, 2, 3, 4, 5]);
  expect(planPresentation(pages, "explore").pages).toEqual([0, 1, 2, 3, 4, 5]);
  expect(planPresentation(pages, "teach").pages).toEqual([0, 4, 1, 3, 2, 5]);
  expect(pages).toEqual(before);
});

it("keeps history and the current page in place, even when protecting caveats exceeds two minutes", () => {
  const caveat = page("evidence");
  caveat.speakerNotes.caveatsAndSources.push("Pilot cohort only");
  const slides = [...pages, page("complication"), caveat];
  const route = planPresentation(slides, "deep");
  const shorter = finishInTwoMinutes(slides, route.pages, 1, route);
  expect(shorter.pages).toEqual([0, 1, 2, 3, 5, 7, 8]);
  expect(shorter.seconds).toBe(120);
  expect(shorter.shortenedAt).toBe(1);
  expect(route.pages).toEqual([0, 1, 2, 3, 4, 5, 7, 8]);
});

it("accepts only visible AI cues and presents unranked risks before the closing action", () => {
  const route = planPresentation([...pages, page("complication")], "quick", [
    { index: 6, cue: "Hidden" }, { index: 3, cue: "Lead with data" }, { index: 55, cue: "Unknown" },
  ]);
  expect(route.pages).toEqual([3, 2, 7, 5]);
  expect([...route.cues.entries()]).toEqual([[3, "Lead with data"]]);
});
