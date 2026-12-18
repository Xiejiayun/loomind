import { createSheet, type PitchSlideV2 } from "@loomind/core";
import { expect, it } from "vitest";
import { hasWeakEvidence, nextDiscussion, presenterPace } from "../src/pitch/copilot.js";

const slides: PitchSlideV2[] = ["proposal", "other", "private", "dissent"].map((id, index) => ({
  slideId: "repeated", headline: id, archetype: "structured-list", headlineEpistemic: "source", hidden: index === 2,
  blocks: [], sourceTopicIds: [id], sourceHashes: {},
  speakerNotes: { talkingPoints: [], caveatsAndSources: [], estimatedSeconds: 60 },
}));

it("suggests an upcoming counterpoint without exposing a hidden branch", () => {
  const sheet = createSheet("main", "Review");
  sheet.relationships = [
    { id: "hidden", semanticKind: "supports", fromId: "private", toId: "proposal" },
    { id: "discussion", semanticKind: "contradicts", fromId: "proposal", toId: "dissent" },
  ];
  expect(nextDiscussion(sheet, slides, 0)).toBe(3);
  expect(nextDiscussion(sheet, slides, 1)).toBe(3);
  expect(nextDiscussion(sheet, slides, 3)).toBeUndefined();
});

it("compares elapsed time to the planned page boundary, including a shortened remaining route", () => {
  const visible = slides.filter(slide => !slide.hidden);
  expect(presenterPace(visible, 0, 30)).toEqual({ remaining: 150, over: false, slideRemaining: 30 });
  expect(presenterPace(visible, 1, 130)).toEqual({ remaining: 50, over: true, slideRemaining: -10 });
  expect(presenterPace(visible, 1, 61, 120, 1)).toEqual({ remaining: 59, over: true, slideRemaining: -1 });
  expect(hasWeakEvidence({ ...slides[0], groundingWarnings: [{ key: "source:stale", message: "Review" }] })).toBe(true);
  expect(hasWeakEvidence({ ...slides[1], sourceTopicIds: [] })).toBe(true);
});
