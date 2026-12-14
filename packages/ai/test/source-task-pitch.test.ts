import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, extractPitchSignals, type PitchIntentConfig, type PitchOutline, type PitchSlideV2 } from "@loomind/core";
import { buildPitchOutlinePrompts, buildPitchSynthesizePrompts, buildPitchSlideOpPrompts } from "../src/pitch/prompts.js";
import { buildPitchGroundingContext, verifyNumericGrounding } from "../src/pitch/verifier.js";
import { synthesizePitchDeck, runPitchSlideOp } from "../src/pitch/actions.js";
import { validateSourceTaskInput, type AiSourceTaskInput } from "../src/source-task.js";
import type { AiSourcePassageInput, AiStreamEvent, AiStreamRequest, AiTransport } from "../src/protocol.js";

const intent: PitchIntentConfig = { scenario: "executive_briefing", density: "balanced", groundingMode: "with_sources" };
const longQuote = "Independent findings support further research. ".repeat(17).slice(0, 780);
const passages: AiSourcePassageInput[] = [{ id: "p1", sourceName: "Pilot", sourceKind: "text", locator: "L1–L3", quote: longQuote }];
const task: AiSourceTaskInput = { version: 1, taskId: "task-1", mapId: "map-1", mode: "sources_only", selectionHash: "a".repeat(64), continuationToken: "fixture-token",
  sources: [{ sourceId: "s1", versionId: "v1", displayName: "Pilot", selectedPassageIds: ["p1"], availablePassageCount: 1 }] };
const doc = createDocument([createSheet("sheet", "Decision", createTopic("root", "Decision", { note: { format: "markdown", text: "OLD_PRIVATE_NOTE with 91% coverage." } }))]);
const outline: PitchOutline = { deckTitle: "Decision", governingThought: "Review evidence", intent, slides: [
  { slideId: "slide", order: 0, scqaStage: "evidence", archetype: "evidence-quote", headline: "Pilot evidence", objective: "Review the original", sourceTopicIds: ["root"] },
] };
const forgedSlide: PitchSlideV2 = { slideId: "slide", archetype: "evidence-quote", headline: "Pilot evidence", headlineEpistemic: "synthesis",
  blocks: [{ kind: "quote", id: "q", citationId: "p1", verbatim: "FABRICATED", attribution: "FORGED_NAME", locator: "FORGED_LOCATOR" }],
  speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: ["root"], sourceHashes: {},
};

describe("strict source tasks in Pitch", () => {
  it("requires a transport even when a completed prefix would otherwise skip the server call", async () => {
    await expect(synthesizePitchDeck({ transport: undefined as unknown as AiTransport,
      doc, sheetId: "sheet", outline, intent, sourceTask: task, sourcePassages: passages,
      existingSlides: [forgedSlide], startSlideIndex: 1,
    })).rejects.toMatchObject({ code: "SOURCE_TASK_INVALID" });
  });

  it("sends every validated selected passage in all three prompts without the legacy 16×600 truncation", () => {
    const selected = Array.from({ length: 24 }, (_, i) => ({ ...passages[0], id: `p${i}`, quote: `${i}: ${"original ".repeat(99)}`.slice(0, 800) }));
    const selection = { ...task, sources: [{ ...task.sources[0], selectedPassageIds: selected.map((p) => p.id), availablePassageCount: 24 }] };
    expect(() => validateSourceTaskInput(selection, selected)).not.toThrow();
    const options = { digest: "Edit context only", intent, sourcePassages: selected, strictSourceTask: true };
    const prompts = [buildPitchOutlinePrompts(options), buildPitchSynthesizePrompts({ ...options, outline }),
      buildPitchSlideOpPrompts({ ...options, slide: forgedSlide, slideOp: "sharpen_takeaway" })];
    for (const prompt of prompts) for (const passage of selected) expect(prompt.user).toContain(passage.quote);
  });

  it("uses the same actual pool for ordinary prompts, transport, preview and accepted slides", async () => {
    const inputs = Array.from({ length: 24 }, (_, index) => ({ ...passages[0], id: `pilot-${index}`,
      quote: `${longQuote}${index}`, url: `https://example.test/${index}/${"a".repeat(900)}` }));
    const options = { digest: "Decision", intent, sourcePassages: inputs };
    const prompts = [buildPitchOutlinePrompts(options), buildPitchSynthesizePrompts({ ...options, outline }),
      buildPitchSlideOpPrompts({ ...options, slide: forgedSlide, slideOp: "sharpen_takeaway" })];
    const sent = JSON.parse(prompts[0].user.split("<source_passages>\n")[1].split("\n</source_passages>")[0]) as AiSourcePassageInput[];
    expect(JSON.stringify(sent).length).toBeLessThanOrEqual(24_000);
    expect(sent.at(-1)).toEqual(inputs.at(-1));
    for (const prompt of prompts) expect(prompt.user).toContain(JSON.stringify(sent));
    const events: AiStreamEvent[] = [];
    const deck = await synthesizePitchDeck({ doc, sheetId: "sheet", outline, intent, sourcePassages: inputs,
      onEvent: (event) => events.push(event), transport: { async *stream(request) {
        expect(request.sourcePassages).toEqual(sent);
        const slide = { ...forgedSlide, blocks: [{ ...forgedSlide.blocks[0], citationId: "pilot-23" }],
          sourceCitations: [{ ...inputs[0], quote: "FORGED" }] };
        yield { event: "pitch_slide", data: { slide, index: 0, total: 1 } } as AiStreamEvent;
      } },
    });
    expect(JSON.stringify(events)).not.toMatch(/FORGED|FABRICATED/);
    expect(deck.slides[0].sourceCitations).toEqual([inputs.at(-1)]);
    expect(deck.slides[0].blocks[0]).toMatchObject({ kind: "quote", attribution: "Pilot", isExcerpt: true });
  });

  it("uses selected originals as numeric evidence and rejects figures present only in old map notes", () => {
    const digest = extractPitchSignals(doc);
    const ctx = buildPitchGroundingContext(digest, { sourcePassages: passages, contextNotes: "91% coverage", restrictToSelectedSources: true });
    expect(ctx.allowedCorpus).not.toContain("OLD_PRIVATE");
    expect(verifyNumericGrounding("91% coverage", ctx.allowedCorpus, ctx.rollupNumbers).grounded).toBe(false);
  });

  it("canonicalizes custom transport previews and final slides, labels >600-char excerpts and retains the complete original", async () => {
    const requests: AiStreamRequest[] = [], events: AiStreamEvent[] = [], previews: PitchSlideV2[] = [];
    const deck = await synthesizePitchDeck({ doc, sheetId: "sheet", outline, intent, sourceTask: task, sourceTaskContinuation: "pitch", sourcePassages: passages,
      contextNotes: "OLD_PRIVATE_CONTEXT", onEvent: (event) => events.push(event), onSlide: (slide) => previews.push(slide),
      transport: { async *stream(request) {
        requests.push(request);
        yield { event: "pitch_slide", data: { slide: forgedSlide, index: 0, total: 1 } } as AiStreamEvent;
      } },
    });
    expect(JSON.stringify(requests)).not.toContain("OLD_PRIVATE");
    expect(requests[0].sourceTaskContinuation).toBe("pitch");
    expect(JSON.stringify(events)).not.toMatch(/FABRICATED|FORGED/);
    for (const slide of [previews[0], deck.slides[0]]) {
      const quote = slide.blocks.find((block) => block.kind === "quote");
      expect(quote).toMatchObject({ attribution: "Pilot", locator: "L1–L3", isExcerpt: true });
      expect(quote?.verbatim.length).toBeLessThanOrEqual(600);
      expect(longQuote.startsWith(quote!.verbatim)).toBe(true);
      expect(slide.sourceCitations).toEqual(passages);
    }
    const patched = await runPitchSlideOp({ doc, sheetId: "sheet", deck, slideId: "slide", slideOp: "sharpen_takeaway", sourceTask: task, sourceTaskContinuation: "pitch", sourcePassages: passages,
      transport: { async *stream(request) {
        expect(JSON.stringify(request)).not.toContain("OLD_PRIVATE");
        yield { event: "pitch_slide_patch", data: { slideId: "slide", slide: forgedSlide } } as AiStreamEvent;
      } },
    });
    expect(patched.slide.sourceCitations).toEqual(passages);
    expect(JSON.stringify(patched)).not.toMatch(/FABRICATED|FORGED/);
  });
});
