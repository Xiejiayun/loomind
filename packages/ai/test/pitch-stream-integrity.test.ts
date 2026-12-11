import { describe, expect, it, vi } from "vitest";
import {
  collectPitchSlideGrounding, computeDeckStaleness, createDocument, createSheet, createTopic, getPitchDeckJsonByteLength,
  PITCH_DECK_MAX_JSON_BYTES, PitchDeckV2Schema, type PitchOutline, type PitchSlideV2,
} from "@loomind/core";
import {
  createHttpAiTransport, defaultPitchIntentForSheet, synthesizePitchDeck,
  type AiStreamEvent, type AiTransport,
} from "../src/index.js";

function fixture(total = 3) {
  const doc = createDocument([createSheet("review", "Delivery review", createTopic("root", "Delivery review", {
    note: { format: "markdown", text: "Reviewed qualitative evidence supports the discussion." },
  }))]);
  const intent = defaultPitchIntentForSheet(doc, undefined, "en");
  const outline: PitchOutline = {
    deckTitle: "Delivery review", governingThought: "Review the source evidence.", intent,
    slides: Array.from({ length: total }, (_, index) => ({
      slideId: `slide-${index}`, order: index, scqaStage: "evidence", archetype: "structured-list",
      headline: `Section ${index + 1}`, objective: "Review the evidence", sourceTopicIds: ["root"],
    })),
  };
  return { doc, intent, outline, locale: "en" as const };
}

function slide(index: number): PitchSlideV2 {
  return {
    slideId: `slide-${index}`, archetype: "structured-list", headline: `Section ${index + 1}`,
    headlineEpistemic: "source", blocks: [{ kind: "bullets", id: `body-${index}`, items: [{
      lead: "Source evidence", detail: { text: "Reviewed qualitative evidence", epistemic: "source", sourceRefs: [{ topicId: "root", field: "note" }] },
    }] }],
    speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: ["root"], sourceHashes: {},
  };
}

const event = (index: number, total = 3, value = slide(index)) => ({ index, total, slide: value });
function transport(payloads: unknown[]): AiTransport {
  return { async *stream() {
    for (const data of payloads) yield { event: "pitch_slide", data } as AiStreamEvent;
  } };
}

describe("Pitch approved-outline stream integrity", () => {
  it.each([[], [0], [0, 1], [0, 2]].map((indices) => ({ indices })))("rejects an incomplete stream with indices $indices", async ({ indices }) => {
    const input = fixture();
    const before = structuredClone(input.doc);
    const onVerification = vi.fn();
    await expect(synthesizePitchDeck({ ...input, transport: transport(indices.map((index) => event(index))), onVerification }))
      .rejects.toMatchObject({ code: "INVALID_OUTPUT", message: expect.stringContaining("incomplete presentation") });
    expect(onVerification).not.toHaveBeenCalled();
    expect(input.doc).toEqual(before);
  });

  it("reports the exact missing pages without renumbering surviving pages", async () => {
    await expect(synthesizePitchDeck({ ...fixture(), transport: transport([event(0)]) }))
      .rejects.toMatchObject({ message: "AI stream ended with an incomplete presentation: received 1 of 3 slides. Missing slides: 2, 3." });
  });

  it.each([
    ["negative index", { ...event(0), index: -1 }],
    ["fractional index", { ...event(0), index: 0.5 }],
    ["missing index", { total: 3, slide: slide(0) }],
    ["out-of-range index", event(3)],
    ["mismatched total", event(0, 4)],
    ["missing total", { index: 0, slide: slide(0) }],
    ["malformed slide", { index: 0, total: 3, slide: { headline: "Missing structure" } }],
    ["null payload", null],
  ])("rejects %s instead of repairing it into a different page", async (_label, payload) => {
    await expect(synthesizePitchDeck({ ...fixture(), transport: transport([payload, event(0), event(1), event(2)]) }))
      .rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it.each([
    ["index", [event(0), event(0, 3, { ...slide(1), slideId: "different-id" }), event(1), event(2)]],
    ["slide identifier", [event(0), event(1, 3, slide(0)), event(2)]],
  ])("rejects duplicate %s", async (_label, payloads) => {
    await expect(synthesizePitchDeck({ ...fixture(), transport: transport(payloads as unknown[]) }))
      .rejects.toMatchObject({ code: "INVALID_OUTPUT", message: expect.stringContaining("duplicate") });
  });

  it("accepts complete out-of-order slides and preserves approved page count", async () => {
    const seen: number[] = [];
    const result = await synthesizePitchDeck({
      ...fixture(8), transport: transport([7, 0, 6, 1, 5, 2, 4, 3].map((index) => event(index, 8))),
      onSlide: (_slide, index, total) => { expect(total).toBe(8); seen.push(index); },
    });
    expect(seen).toEqual([7, 0, 6, 1, 5, 2, 4, 3]);
    expect(result.slides.map((item) => item.slideId)).toEqual(Array.from({ length: 8 }, (_, index) => `slide-${index}`));
    expect(PitchDeckV2Schema.safeParse(result).success).toBe(true);
  });

  it("resumes a valid prefix without stamping a new source version on old content", async () => {
    const input = fixture();
    const prefix = [slide(0), slide(1)];
    prefix.forEach((item) => { item.sourceHashes = { root: "older-source-version" }; });
    const original = structuredClone(prefix);
    const seen: number[] = [];
    const result = await synthesizePitchDeck({
      ...input, existingSlides: prefix, transport: transport([event(2)]), onSlide: (_item, index) => seen.push(index),
    });
    expect(seen).toEqual([2]);
    expect(result.slides[0].sourceHashes).toEqual(original[0].sourceHashes);
    expect(result.slides[1].sourceHashes).toEqual(original[1].sourceHashes);
    expect(result.slides[2].sourceHashes.root).not.toBe("older-source-version");
    expect(computeDeckStaleness(result, input.doc.sheets[0])).toMatchObject({ "slide-0": "updated", "slide-1": "updated", "slide-2": "fresh" });
    expect(prefix).toEqual(original);
  });

  it.each([-1, 0.5, 3, Number.NaN])("rejects an invalid resume position %s", async (startSlideIndex) => {
    await expect(synthesizePitchDeck({
      ...fixture(), existingSlides: [slide(0)], startSlideIndex, transport: transport([event(1), event(2)]),
    })).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });

  it("retains deleted prefix dependencies even when a legacy slide has no fingerprints", async () => {
    const input = fixture();
    const old = { ...slide(0), sourceTopicIds: ["removed-topic"], sourceHashes: {} };
    const result = await synthesizePitchDeck({
      ...input, existingSlides: [old], transport: transport([event(1), event(2)]),
    });
    expect(result.slides[0].sourceTopicIds).toEqual(["removed-topic"]);
    expect(computeDeckStaleness(result, input.doc.sheets[0])["slide-0"]).toBe("deleted");
  });

  it("rejects duplicate prefix identifiers and streamed replacement of the prefix", async () => {
    await expect(synthesizePitchDeck({ ...fixture(), existingSlides: [slide(0), slide(0)], transport: transport([event(2)]) }))
      .rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(synthesizePitchDeck({ ...fixture(), existingSlides: [slide(0)], transport: transport([event(0), event(1), event(2)]) }))
      .rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("preserves body-only deleted references in an unregenerated resume prefix", async () => {
    const input = fixture();
    const old: PitchSlideV2 = {
      ...slide(0), sourceTopicIds: [], sourceHashes: {},
      blocks: [{ kind: "callout", id: "legacy-source", tone: "thesis", label: "Conclusion", content: {
        text: "A saved conclusion", epistemic: "source", sourceRefs: [{ topicId: "removed-body-source", field: "note" }],
      } }],
    };
    const result = await synthesizePitchDeck({
      ...input, existingSlides: [old], transport: transport([event(1), event(2)]),
    });
    expect(result.slides[0].sourceTopicIds).toContain("removed-body-source");
    expect(computeDeckStaleness(result, input.doc.sheets[0])["slide-0"]).toBe("deleted");
  });

  it("retains the original prefix dependency and its unknown source freshness", async () => {
    const input = fixture();
    const old: PitchSlideV2 = {
      ...slide(0), sourceTopicIds: [], sourceHashes: {},
      blocks: [{ kind: "bullets", id: "legacy-details", items: Array.from({ length: 6 }, (_, index) => ({
        lead: `Point ${index + 1}`,
        ...(index === 5 ? { detail: { text: "A saved conclusion", epistemic: "source" as const, sourceRefs: [{ topicId: "root", field: "note" as const }] } } : {}),
      })) }],
    };
    const result = await synthesizePitchDeck({
      ...input, existingSlides: [old], transport: transport([event(1), event(2)]),
    });
    expect(result.slides[0].blocks[0]).toEqual(old.blocks[0]);
    expect(result.slides[0].speakerNotes.overflowText).toBeUndefined();
    expect(computeDeckStaleness(result, input.doc.sheets[0])["slide-0"]).toBe("updated");
  });

  it("preserves explicit cancellation after a preview instead of reporting incomplete output", async () => {
    const controller = new AbortController();
    const onVerification = vi.fn();
    await expect(synthesizePitchDeck({
      ...fixture(), signal: controller.signal, transport: transport([event(0)]),
      onSlide: () => controller.abort(), onVerification,
    })).rejects.toMatchObject({ code: "ABORTED" });
    expect(onVerification).not.toHaveBeenCalled();
  });

  it.each(["not-json", "null", "[]", '{"index":0,"total":3,"slide":null}', ""])("does not silently drop malformed HTTP slide frame %s", async (payload) => {
    const body = `event: pitch_slide\ndata: ${payload}\n\n${[0, 1, 2].map((index) => `event: pitch_slide\ndata: ${JSON.stringify(event(index))}\n\n`).join("")}`;
    const http = createHttpAiTransport("/test", async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    await expect(synthesizePitchDeck({ ...fixture(), transport: http })).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("keeps all approved slides and discloses byte-budget compaction", async () => {
    const total = 24;
    const input = fixture(total);
    const pages = Array.from({ length: total }, (_, index): PitchSlideV2 => ({
      ...slide(index),
      blocks: Array.from({ length: 4 }, (_, blockIndex) => ({
        kind: "cards", id: `cards-${blockIndex}`, items: Array.from({ length: 8 }, (_, itemIndex) => ({
          id: `card-${blockIndex}-${itemIndex}`, title: "Qualitative observation",
          body: { text: "Reviewed qualitative evidence supports the discussion. ".repeat(10), epistemic: "source", sourceRefs: [{ topicId: "root", field: "note" }] },
        })),
      })),
    }));
    const lastBlock = pages.at(-1)!.blocks.at(-1)!;
    if (lastBlock.kind !== "cards") throw new Error("Expected card fixture");
    lastBlock.items.at(-1)!.body.text = "The result increased 999999%, without supporting source data.";
    const before = structuredClone(pages);
    const result = await synthesizePitchDeck({ ...input, transport: transport(pages.map((page, index) => event(index, total, page))) });
    expect(result.slides).toHaveLength(total);
    expect(result.slides[0].footerTakeaway?.text).toContain("128 KiB limit reached");
    expect(getPitchDeckJsonByteLength(result)).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
    expect(PitchDeckV2Schema.safeParse(result).success).toBe(true);
    expect(collectPitchSlideGrounding(result.slides.at(-1)!).warnings.some(warning => warning.message.includes("999999%"))).toBe(true);
    expect(pages).toEqual(before);
  });
});
