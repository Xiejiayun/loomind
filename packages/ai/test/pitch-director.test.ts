import { expect, it } from "vitest";
import type { PitchSlideV2 } from "@loomind/core";
import { directPitchPresentation, type AiStreamRequest, type AiTransport } from "../src/index.js";

const pages: PitchSlideV2[] = ["Decision", "Offstage", "Tradeoffs"].map((headline, index) => ({
  headline, slideId: "shared", archetype: "bento-grid", headlineEpistemic: "synthesis", hidden: index === 1,
  sourceTopicIds: ["internal-id"], sourceHashes: {}, blocks: [], speakerNotes: { talkingPoints: ["Private script"], caveatsAndSources: [] },
}));

it("limits the outline request to the audience and visible headings and accepts only mapped, unique page references", async () => {
  const requests: AiStreamRequest[] = [];
  const transport: AiTransport = { async *stream(request) {
    requests.push(request);
    yield { event: "pitch_outline", data: {
      deckTitle: "Review", governingThought: "Decide", intent: { groundingMode: "map_only", density: "balanced", scenario: "decision_review" },
      slides: ["page-2", "not-a-page", "page-1", "page-2"].map((id, order) => ({
        slideId: String(order), order, scqaStage: "evidence", archetype: "bento-grid", headline: id, objective: "Cue " + order,
        sourceTopicIds: [id],
      })),
    } };
  } };
  expect(await directPitchPresentation({ transport, slides: pages, audience: "Board", kind: "review", locale: "en" })).toEqual([
    { index: 2, cue: "Cue 0" }, { index: 0, cue: "Cue 2" },
  ]);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ intent: "pitch_outline", pitchPayload: { intent: { audience: "Board", groundingMode: "map_only" } } });
  const request = JSON.stringify(requests[0]);
  expect(request).toContain("Tradeoffs");
  expect(request).not.toMatch(/Offstage|Private script|internal-id/);
});
