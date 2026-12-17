import { createSheet, createTopic, type PitchSlideV2 } from "@loomind/core";
import { describe, expect, it } from "vitest";
import { buildStoryMap } from "../src/pitch/presentation-map.js";

const sheet = createSheet("review", "Review", createTopic("root", "Review", {
  children: [
    createTopic("plan", "Plan", { children: [createTopic("detail", "Next milestone"), createTopic("secret", "Confidential")] }),
    createTopic("other", "Off-stage branch", { children: [createTopic("launch", "Launch")] }),
  ],
}));

function slide(...sourceTopicIds: string[]): PitchSlideV2 {
  return {
    slideId: "duplicate", archetype: "bento-grid", headline: "Update", headlineEpistemic: "synthesis",
    sourceTopicIds, sourceHashes: {}, blocks: [], speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
  };
}

describe("Living map", () => {
  it("keeps page occurrences and follows only linked nodes, even through skipped ancestors", () => {
    const slides = [slide("root", "plan"), { ...slide("secret"), hidden: true }, slide("detail"), slide("launch")];
    const original = structuredClone(slides);
    expect(buildStoryMap(sheet, slides, "Main")).toEqual([
      { id: "plan", title: "Plan", pages: [0, 2], topics: [{ id: "detail", title: "Next milestone", children: [] }] },
      { id: "launch", title: "Launch", pages: [3], topics: [] },
    ]);
    expect(slides).toEqual(original);
  });

  it("indexes shared slides once per linked branch, including links from the slide content", () => {
    const shared = slide("root", "plan", "detail");
    shared.footerTakeaway = { text: "Ship", epistemic: "source", sourceRefs: [{ topicId: "launch" }] };
    const slides = [shared, { ...slide("secret"), hidden: true }, slide("launch"), shared];
    expect(buildStoryMap(sheet, slides, "Main")).toEqual([
      { id: "plan", title: "Plan", pages: [0, 3], topics: [{ id: "detail", title: "Next milestone", children: [] }] },
      { id: "launch", title: "Launch", pages: [0, 2, 3], topics: [] },
    ]);
  });

  it("accepts block references and groups root, detached and unlinked slides on the main story", () => {
    const linked = slide();
    linked.footerTakeaway = { text: "Ship", epistemic: "source", sourceRefs: [{ topicId: "launch" }] };
    expect(buildStoryMap(sheet, [slide("root"), linked, slide("gone"), slide()], "Main")).toEqual([
      { id: "root", title: "Main", pages: [0, 2, 3], topics: [] },
      { id: "launch", title: "Launch", pages: [1], topics: [] },
    ]);
    expect(buildStoryMap(sheet, [{ ...linked, hidden: true }], "Main")).toEqual([]);
  });
});
