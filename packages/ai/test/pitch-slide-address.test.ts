import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, type PitchDeckV2, type PitchSlideV2 } from "@loomind/core";
import { createHttpAiTransport, researchPitchGap, runPitchSlideOp, type AiStreamEvent } from "../src/index.js";

function fixture() {
  const doc = createDocument([createSheet("sheet", "Research", createTopic("root", "Research"))]);
  const makeSlide = (headline: string, slideId = "duplicate"): PitchSlideV2 => ({
    slideId, headline, headlineEpistemic: "synthesis", archetype: "section-divider", blocks: [],
    speakerNotes: { talkingPoints: [headline], caveatsAndSources: [] }, sourceTopicIds: ["root"], sourceHashes: {},
  });
  const deck: PitchDeckV2 = { version: 2, deckId: "deck", title: "Research", mode: "ai_synthesized", theme: { themeId: "editorial-porcelain" },
    slides: [makeSlide("Earlier instance"), makeSlide("Selected instance"), makeSlide("Distinct neighbor", "unique")], generatedAt: "2026-12-12T00:00:00.000Z" };
  return { doc, deck };
}
function transport(events: AiStreamEvent[], requests: unknown[]) {
  return createHttpAiTransport("/api/ai/stream", async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    const body = [...events, { event: "done", data: { summary: "Offline address fixture", appliedCount: 0 } }]
      .map(event => `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`).join("");
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  });
}

describe("AI Pitch raw slide addressing", () => {
  it("sends only the selected duplicate and keeps the other same-ID title in context", async () => {
    const { doc, deck } = fixture();
    const before = structuredClone(deck);
    const requests: unknown[] = [];
    const result = await runPitchSlideOp({ doc, sheetId: "sheet", deck, slideId: "duplicate", slideIndex: 1,
      slideOp: "expand_speaker_script", locale: "en", transport: transport([{ event: "pitch_slide_patch", data: { slideId: "duplicate", slide: deck.slides[1] } }], requests) });
    expect(requests[0]).toMatchObject({ pitchPayload: { slide: { headline: "Selected instance" }, existingSlideTitles: ["Earlier instance", "Distinct neighbor"] } });
    expect(result.slide.headline).toBe("Selected instance");
    expect(deck).toEqual(before);
  });
  it.each([undefined, -1, 0.5, 2, 3, Number.NaN])("rejects position %s for both actions before any network request", async slideIndex => {
    const { doc, deck } = fixture();
    const requests: unknown[] = [];
    const common = { doc, sheetId: "sheet", deck, slideId: "duplicate", slideIndex, locale: "en" as const, transport: transport([], requests) };
    await expect(runPitchSlideOp({ ...common, slideOp: "sharpen_takeaway" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(researchPitchGap({ ...common, gapPrompt: "Review this claim" })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    expect(requests).toEqual([]);
  });
  it("researches the second duplicate and retains unambiguous ID-only callers", async () => {
    const { doc, deck } = fixture();
    const requests: unknown[] = [];
    const gap: AiStreamEvent = { event: "pitch_gap_result", data: { slideId: "duplicate", gapPrompt: "Review this claim", candidateText: "Review source evidence.",
      epistemic: "synthesis", citations: [], usedWebSearch: false } };
    await researchPitchGap({ doc, deck, sheetId: "sheet", slideId: "duplicate", slideIndex: 1, gapPrompt: "Review this claim", transport: transport([gap], requests) });
    expect(requests[0]).toMatchObject({ pitchPayload: { slide: { headline: "Selected instance" } } });
    await runPitchSlideOp({ doc, deck, sheetId: "sheet", slideId: "unique", slideOp: "sharpen_takeaway",
      transport: transport([{ event: "pitch_slide_patch", data: { slideId: "unique", slide: deck.slides[2] } }], requests) });
    expect(requests[1]).toMatchObject({ pitchPayload: { slide: { headline: "Distinct neighbor" } } });
  });
});
