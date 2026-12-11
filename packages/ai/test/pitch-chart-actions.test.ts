import { describe, expect, it } from "vitest";
import {
  collectPitchSlideGrounding, computeDeckStaleness, createDocument, createSheet, createTopic,
  extractPitchSignals, inspectPitchExportReadiness, PitchDeckV2Schema,
  type MindmapDocument, type PitchDeckV2, type PitchOutline, type PitchSlideV2,
} from "@loomind/core";
import {
  createHttpAiTransport, defaultPitchIntentForSheet, runPitchSlideOp, synthesizePitchDeck, verifyPitchSlide,
  type AiStreamEvent,
} from "../src/index.js";

function fixture() {
  return createDocument([createSheet("sensors", "Sensor measurements", createTopic("root", "Sensor measurements", {
    children: [createTopic("comparison", "Sensor comparison", {
      children: [120, 240, 360].map((value, index) => createTopic(`sensor-${index}`, `Sensor ${"ABC"[index]}`, {
        properties: [{ key: "Latency", value: `${value}ms`, kind: "number" }],
      })),
    })],
  }))]);
}

function chartSlide(slideId: string, values = [120, 240], categories = ["Sensor A", "Sensor B"], unit = "ms"): PitchSlideV2 {
  return {
    slideId, archetype: "split-insight-visual", headline: `Measured latency: ${slideId}`, headlineEpistemic: "synthesis",
    blocks: [{ kind: "visual-media", id: `${slideId}-chart`, mediaKind: "chart", chartType: "col", categories,
      series: [{ name: "Latency", values }], unit }],
    // Missing caption is deliberate: quarantine must still expose a reviewable warning.
    speakerNotes: { talkingPoints: ["Discuss the measurement method."], caveatsAndSources: ["An authored source caveat."] },
    sourceTopicIds: ["root"], sourceHashes: {},
  };
}

function outlineFor(doc: MindmapDocument, slides: PitchSlideV2[]): PitchOutline {
  return {
    deckTitle: "Sensor comparison", governingThought: "Review the measured latency.",
    intent: defaultPitchIntentForSheet(doc, "sensors", "en"),
    slides: slides.map((slide, order) => ({
      slideId: slide.slideId, order, scqaStage: "evidence", archetype: slide.archetype,
      headline: slide.headline, objective: "Review source measurements.", sourceTopicIds: ["root"],
    })),
  };
}

function httpStream(events: AiStreamEvent[], requests: unknown[] = []) {
  return createHttpAiTransport("/api/ai/stream", async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    const body = [...events, { event: "done", data: { summary: "Offline chart fixture", appliedCount: 0 } }]
      .map(event => `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`).join("");
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  });
}

function slideEvents(slides: PitchSlideV2[]): AiStreamEvent[] {
  return slides.map((slide, index) => ({ event: "pitch_slide", data: { slide, index, total: slides.length } }));
}

function expectQuarantined(slide: PitchSlideV2) {
  expect(slide.blocks.some(block => block.kind === "visual-media" && block.mediaKind === "chart")).toBe(false);
  const grounding = collectPitchSlideGrounding(slide);
  expect(grounding.count).toBe(1);
  expect(grounding.warnings.map(warning => warning.message).join("\n")).toContain("Chart source association is unverified.");
  expect(slide.speakerNotes.talkingPoints).toContain("Discuss the measurement method.");
  expect(slide.speakerNotes.caveatsAndSources).toContain("An authored source caveat.");
}

describe("chart source associations across AI actions", () => {
  it("streams and saves the same verified tuples and captionless quarantine through the HTTP transport", async () => {
    const doc = fixture();
    const slides = [
      chartSlide("reordered", [360, 120], ["Sensor C", "Sensor A"]),
      chartSlide("swapped", [240, 120]),
      { ...chartSlide("wrong-unit", [120, 240], undefined, "%"), archetype: "structured-list" as const },
    ];
    const before = structuredClone({ doc, slides });
    const outline = outlineFor(doc, slides);
    const previews: PitchSlideV2[] = [];
    const requests: unknown[] = [];
    const result = await synthesizePitchDeck({
      doc, sheetId: "sensors", outline, intent: outline.intent, locale: "en",
      transport: httpStream(slideEvents(slides), requests), onSlide: slide => previews.push(slide),
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ intent: "pitch_synthesize", pitchPayload: { stage: "synthesize" } });
    expect(previews).toHaveLength(3);
    expect(result.slides.map(slide => slide.blocks)).toEqual(previews.map(slide => slide.blocks));
    expect(result.slides.map(slide => slide.speakerNotes)).toEqual(previews.map(slide => slide.speakerNotes));
    expect(result.slides[0].blocks).toEqual(slides[0].blocks);
    const digest = extractPitchSignals(doc, "sensors");
    for (const id of ["comparison", "sensor-0", "sensor-2"]) {
      expect(result.slides[0].sourceHashes[id]).toBe(digest.topicHashes[id]);
    }
    expectQuarantined(result.slides[1]);
    expectQuarantined(result.slides[2]);
    expect(inspectPitchExportReadiness(result)).toMatchObject({
      placeholderCount: 2, placeholderSlideIds: ["swapped", "wrong-unit"], hasWarnings: true,
    });
    expect(PitchDeckV2Schema.safeParse(result).success).toBe(true);
    expect({ doc, slides }).toEqual(before);
  });

  it("reverifies a resumed prefix without erasing its earlier source version or stale status", async () => {
    const doc = fixture();
    const prefix = verifyPitchSlide(chartSlide("previous-run"), extractPitchSignals(doc, "sensors")).slide;
    const prefixBefore = structuredClone(prefix);
    doc.sheets[0].rootTopic.children[0].children[0].properties![0].value = "130ms";
    const slides = [prefix, chartSlide("remaining", [360, 240], ["Sensor C", "Sensor B"]), chartSlide("bad-suffix", [240, 130])];
    const outline = outlineFor(doc, slides);
    const requests: unknown[] = [];
    const previews: number[] = [];
    const result = await synthesizePitchDeck({
      doc, sheetId: "sensors", outline, intent: outline.intent, locale: "en", existingSlides: [prefix],
      transport: httpStream(slideEvents(slides).slice(1), requests), onSlide: (_slide, index) => previews.push(index),
    });
    expect(requests[0]).toMatchObject({ pitchPayload: { startSlideIndex: 1 } });
    expect(previews).toEqual([1, 2]);
    expectQuarantined(result.slides[0]);
    expect(result.slides[0].sourceHashes).toEqual(prefixBefore.sourceHashes);
    expect(result.slides[0].sourceTopicIds).toEqual(prefixBefore.sourceTopicIds);
    expect(computeDeckStaleness(result, doc.sheets[0])[prefix.slideId]).toBe("updated");
    expect(result.slides[1].blocks).toEqual(slides[1].blocks);
    expectQuarantined(result.slides[2]);
    expect(prefix).toEqual(prefixBefore);
  });

  it("returns a quarantined slide proposal without changing the saved deck or sibling slide", async () => {
    const doc = fixture();
    const slides = [chartSlide("target"), chartSlide("sibling", [240, 360], ["Sensor B", "Sensor C"])];
    const deck: PitchDeckV2 = {
      version: 2, deckId: "saved", title: "Saved measurements", mode: "ai_synthesized", slides,
      theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z",
    };
    const before = structuredClone({ doc, deck });
    const proposed = { ...chartSlide("provider-id", [120, 240], undefined, "%"), archetype: "structured-list" as const };
    const result = await runPitchSlideOp({
      doc, sheetId: "sensors", deck, slideId: "target", slideOp: "sharpen_takeaway", locale: "en",
      transport: httpStream([{ event: "pitch_slide_patch", data: { slideId: "target", slide: proposed } }]),
    });
    expect(result.slide.slideId).toBe("target");
    expectQuarantined(result.slide);
    expect({ doc, deck }).toEqual(before);
  });

  it("verifies an unchanged old chart during a speaker-script-only operation and retains the expanded notes", async () => {
    const doc = fixture();
    const original = chartSlide("old-chart", [240, 120]);
    const deck: PitchDeckV2 = {
      version: 2, deckId: "saved", title: "Saved measurements", mode: "hybrid_edited", slides: [original],
      theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z",
    };
    const before = structuredClone({ doc, deck });
    const proposed = structuredClone(original);
    proposed.speakerNotes.talkingPoints.push("Explain the measurement setup before comparing the sensors.");
    const requests: unknown[] = [];
    const result = await runPitchSlideOp({
      doc, sheetId: "sensors", deck, slideId: original.slideId, slideOp: "expand_speaker_script", locale: "en",
      transport: httpStream([{ event: "pitch_slide_patch", data: { slideId: original.slideId, slide: proposed } }], requests),
    });
    expect(requests[0]).toMatchObject({ pitchPayload: { slideOp: "expand_speaker_script", slide: original } });
    expect(proposed.blocks).toEqual(original.blocks);
    expectQuarantined(result.slide);
    expect(result.slide.speakerNotes).toEqual(proposed.speakerNotes);
    expect({ doc, deck }).toEqual(before);
  });
});
