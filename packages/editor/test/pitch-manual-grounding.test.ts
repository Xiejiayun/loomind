import { describe, expect, it } from "vitest";
import { PitchSlideV2Schema, reconcilePitchGroundingWarnings, type GroundedText, type PitchGroundingWarning, type PitchSlideV2, type SlideBlock } from "@loomind/core";
import {
  isManualSourceReview, MANUAL_SOURCE_REVIEW_KEY, MANUAL_SOURCE_REVIEW_MESSAGE,
  prepareManualPitchPatch, readPitchSourceValue, retainManualSourceReview,
} from "../src/pitch/manual-grounding.js";
import { describePitchManualChanges, describePitchSourceFields } from "../src/pitch/source-edit-model.js";

const marker = (key = MANUAL_SOURCE_REVIEW_KEY): PitchGroundingWarning => ({ key, message: MANUAL_SOURCE_REVIEW_MESSAGE });
const specific = (key = "old"): PitchGroundingWarning => ({ key, message: `Preserve ${key}`, claimKey: "claim:1234567890abcdef" });
const source = (text = "Source detail", overrides: Partial<GroundedText> = {}): GroundedText => ({
  text, epistemic: "source", sourceRefs: [{ topicId: "root", field: "note", locator: "Section 4" }], ...overrides,
});
const slide = (blocks: SlideBlock[] = []): PitchSlideV2 => ({
  slideId: "slide", archetype: "structured-list", headline: "Source headline", headlineEpistemic: "source", blocks,
  speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: ["root"], sourceHashes: { root: "abc" },
});
const cardSlide = (body = source()): PitchSlideV2 => slide([{ kind: "cards", id: "duplicate", items: [{
  id: "duplicate", title: "Title", body, metric: { value: "10", unit: "%" }, imageAlt: "Image",
}] }]);
function manual(previous: PitchSlideV2, patch: Partial<PitchSlideV2>) {
  return prepareManualPitchPatch(previous, patch, describePitchManualChanges(previous, patch));
}
function applied(previous: PitchSlideV2, patch: Partial<PitchSlideV2>): PitchSlideV2 {
  const result = manual(previous, patch);
  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") throw new Error(result.message);
  const after = { ...previous, ...result.patch };
  expect(PitchSlideV2Schema.safeParse(after).success).toBe(true);
  return after;
}

describe("manual Pitch grounding", () => {
  it("downgrades only changed source text, preserves every evidence field and does not mutate inputs", () => {
    const before = cardSlide(source("Original", { placeholderPrompt: "Keep prompt" }));
    before.groundingWarnings = [specific()];
    const snapshot = structuredClone(before);
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].body.text = "Edited";
    const after = applied(before, { blocks });
    expect(readPitchSourceValue(after, ["blocks", 0, "items", 0, "body"])).toEqual({
      ...source("Edited", { placeholderPrompt: "Keep prompt" }), epistemic: "synthesis", groundingWarning: MANUAL_SOURCE_REVIEW_MESSAGE,
    });
    expect(after.headlineEpistemic).toBe("synthesis");
    expect(after.groundingWarnings).toEqual([specific()]);
    expect(after.sourceTopicIds).toEqual(snapshot.sourceTopicIds);
    expect(after.sourceHashes).toEqual(snapshot.sourceHashes);
    expect(before).toEqual(snapshot);
    expect(blocks[0].items[0].body.epistemic).toBe("source");
  });

  it("retains specific empty-caption warnings and reuses the whole-page marker", () => {
    const before = slide([{ kind: "subtree-diagram", id: "diagram", rootTopicId: "root", maxDepth: 2,
      caption: source("", { groundingWarning: "Protected empty caption warning" }) }]);
    before.groundingWarnings = [specific(), marker()];
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "subtree-diagram") throw new Error("fixture");
    blocks[0].caption!.text = "Edited fourth subtree caption";
    const after = applied(before, { blocks });
    expect(readPitchSourceValue(after, ["blocks", 0, "caption"])).toEqual({
      ...source("Edited fourth subtree caption", { groundingWarning: "Protected empty caption warning" }), epistemic: "synthesis",
    });
    expect(after.groundingWarnings).toEqual(before.groundingWarnings);
  });

  it.each(["synthesis", "placeholder"] as const)("never upgrades %s or adds certainty for changed text", epistemic => {
    const before = cardSlide(source("Original", { epistemic, groundingWarning: "Keep existing reason" }));
    before.headlineEpistemic = "synthesis";
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].body = { text: "Edited", epistemic: "source", sourceRefs: [] };
    const after = applied(before, { blocks });
    expect(readPitchSourceValue(after, ["blocks", 0, "items", 0, "body"])).toEqual(source("Edited", { epistemic, groundingWarning: "Keep existing reason" }));
    expect(after.groundingWarnings).toBeUndefined();
  });

  it("keeps an existing synthesis with refs unverified without adding a warning solely for text editing", () => {
    const before = cardSlide(source("Original", { epistemic: "synthesis" }));
    before.headlineEpistemic = "synthesis";
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].body.text = "Edited synthesis";
    const result = manual(before, { blocks });
    expect(result).toEqual({ kind: "ready", patch: { blocks } });
    expect(readPitchSourceValue(applied(before, { blocks }), ["blocks", 0, "items", 0, "body"])).toEqual(source("Edited synthesis", { epistemic: "synthesis" }));
  });

  it("preserves source certainty and metadata during prose whitespace reflow", () => {
    const before = cardSlide(source("Two words", { groundingWarning: "Keep warning" }));
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].body = { text: "  Two\nwords  " } as GroundedText;
    const after = applied(before, { blocks, headline: "  Source\nheadline  ", sourceHashes: {}, sourceTopicIds: [], groundingWarnings: [] });
    expect(readPitchSourceValue(after, ["blocks", 0, "items", 0, "body"])).toEqual(source("  Two\nwords  ", { groundingWarning: "Keep warning" }));
    expect(after.headlineEpistemic).toBe("source");
    expect(after.sourceHashes).toEqual(before.sourceHashes);
    expect(after.sourceTopicIds).toEqual(before.sourceTopicIds);
    expect(after.groundingWarnings).toBeUndefined();
  });

  it("adds a literal review marker for quote whitespace even on a synthesis slide", () => {
    const before = slide([{ kind: "quote", id: "quote", verbatim: "Two words", attribution: "Author", citationId: "citation" }]);
    before.headlineEpistemic = "synthesis";
    const after = applied(before, { blocks: [{ ...before.blocks[0], verbatim: "Two  words" } as SlideBlock] });
    expect(after.groundingWarnings).toEqual([marker()]);
    expect(readPitchSourceValue(after, ["blocks", 0, "citationId"])).toBe("citation");
  });

  it("classifies source-associated scalar, status and quadrant changes without exposing structural fields in the form", () => {
    const before = slide([
      { kind: "bullets", id: "b", items: [{ lead: "Task", detail: source(), status: "todo" }] },
      { kind: "quadrant", id: "q", xAxis: ["Low", "High"], yAxis: ["Low", "High"], items: [
        { id: "same", label: "First", quadrant: "q1", rationale: source() },
        { id: "same", label: "Second", quadrant: "q2", rationale: source() },
      ] },
    ]);
    before.headlineEpistemic = "synthesis";
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "bullets" || blocks[1].kind !== "quadrant") throw new Error("fixture");
    blocks[0].items[0].status = "done";
    blocks[1].items[1].quadrant = "q4";
    expect(describePitchManualChanges(before, { blocks }).map(value => value.path)).toEqual([
      ["blocks", 0, "items", 0, "status"], ["blocks", 1, "items", 1, "quadrant"],
    ]);
    expect(describePitchSourceFields(before).some(field => ["status", "quadrant"].includes(String(field.path.at(-1))))).toBe(false);
    expect(applied(before, { blocks }).groundingWarnings).toEqual([marker()]);
  });

  it("does not mark notes, duration, alt text or presentation-only changes", () => {
    const before = cardSlide();
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].imageAlt = "Changed alt";
    blocks[0].items[0].span = 2;
    const patch = { blocks, variant: "wide", speakerNotes: { openingHook: "Script", talkingPoints: ["\n"], caveatsAndSources: [""], estimatedSeconds: 100 } };
    const result = manual(before, patch);
    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") return;
    expect(result.verificationNotice).toBeUndefined();
    expect(result.patch).toEqual(patch);
    expect(manual(before, { blocks: structuredClone(before.blocks) })).toEqual({ kind: "ready", patch: {} });
  });

  it("associates table headers only with their own existing source-bearing cells", () => {
    const before = slide([{ kind: "table", id: "table", columns: ["Source column", "Synthesis column"], rows: [{ cells: [
      source(), { text: "Synthesis", epistemic: "synthesis", sourceRefs: [] },
    ] }, { cells: [{ text: "Ragged", epistemic: "synthesis", sourceRefs: [] }] }] }]);
    before.headlineEpistemic = "synthesis";
    for (const column of [0, 1]) {
      const blocks = structuredClone(before.blocks);
      if (blocks[0].kind !== "table") throw new Error("fixture");
      blocks[0].columns[column] = "Changed header";
      expect(applied(before, { blocks }).groundingWarnings).toEqual(column === 0 ? [marker()] : undefined);
    }
  });

  it.each([true, false])("treats equation whitespace literally only with source context (%s)", hasSource => {
    const before = slide([{ kind: "visual-media", id: "equation", mediaKind: "equation", latex: "x = 1", ...(hasSource ? { caption: source() } : {}) }]);
    before.headlineEpistemic = "synthesis";
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "visual-media") throw new Error("fixture");
    blocks[0].latex = "x  =  1";
    const after = applied(before, { blocks });
    expect(after.groundingWarnings).toEqual(hasSource ? [marker()] : undefined);
    expect(readPitchSourceValue(after, ["blocks", 0, "caption"])).toEqual(hasSource ? source() : undefined);
  });

  it("keeps one unchanged marker through repeated metric edits and caller locale changes", () => {
    let current = cardSlide();
    current.groundingWarnings = [specific()];
    for (let index = 0; index < 20; index++) {
      const blocks = structuredClone(current.blocks);
      if (blocks[0].kind !== "cards") throw new Error("fixture");
      blocks[0].items[0].metric!.value = String(index);
      const result = prepareManualPitchPatch(current, { blocks }, describePitchManualChanges(current, { blocks }), {
        verificationNotice: index % 2 ? "Review" : "待核验", warningCapacity: "Capacity",
      });
      expect(result.kind).toBe("ready");
      if (result.kind === "ready") current = { ...current, ...result.patch };
      expect(current.groundingWarnings).toEqual([specific(), marker()]);
    }
  });

  it("allocates a collision suffix without hiding any specific reason", () => {
    const before = cardSlide();
    before.groundingWarnings = [specific(MANUAL_SOURCE_REVIEW_KEY), specific(`${MANUAL_SOURCE_REVIEW_KEY}:1`)];
    const after = applied(before, { headline: "Changed headline" });
    expect(after.groundingWarnings).toEqual([...before.groundingWarnings, marker(`${MANUAL_SOURCE_REVIEW_KEY}:2`)]);
    expect(isManualSourceReview(specific(MANUAL_SOURCE_REVIEW_KEY))).toBe(false);
    expect(isManualSourceReview({ ...marker(), claimKey: "claim:1234567890abcdef" })).toBe(false);
    expect(isManualSourceReview(marker(`${MANUAL_SOURCE_REVIEW_KEY}:0`))).toBe(false);
  });

  it("reuses a marker at capacity and rejects an edit when no safe warning carrier remains", () => {
    const before = cardSlide(source("Original", { groundingWarning: "Specific reason" }));
    before.groundingWarnings = Array.from({ length: 10 }, (_, index) => specific(`reason-${index}`));
    const snapshot = structuredClone(before);
    expect(manual(before, { headline: "Changed" })).toMatchObject({ kind: "invalid", code: "warning-capacity" });
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].body.text = "Changed source text";
    expect(manual(before, { blocks })).toMatchObject({ kind: "invalid", code: "warning-capacity" });
    expect(before).toEqual(snapshot);
    before.groundingWarnings[9] = marker();
    expect(applied(before, { headline: "Changed" }).groundingWarnings).toEqual(before.groundingWarnings);
  });

  it("can store a first source text warning in its free field at full page capacity", () => {
    const before = cardSlide();
    before.groundingWarnings = Array.from({ length: 10 }, (_, index) => specific(`reason-${index}`));
    const blocks = structuredClone(before.blocks);
    if (blocks[0].kind !== "cards") throw new Error("fixture");
    blocks[0].items[0].body.text = "Changed";
    expect(applied(before, { blocks }).groundingWarnings).toEqual(before.groundingWarnings);
  });

  it("keeps the whole-page marker after individual source reconciliation", () => {
    const before = cardSlide();
    before.groundingWarnings = [marker()];
    const after = structuredClone(before);
    if (after.blocks[0].kind !== "cards") throw new Error("fixture");
    after.blocks[0].items[0].body.text = "Verified replacement";
    expect(reconcilePitchGroundingWarnings(before, after)).toEqual([marker()]);
  });

  it("retains the same generic key into the reviewed AI After without merging old specific warnings", () => {
    const before = cardSlide();
    before.groundingWarnings = [specific("old"), marker(`${MANUAL_SOURCE_REVIEW_KEY}:2`)];
    const after = { ...cardSlide(), groundingWarnings: [specific("new")] };
    const snapshot = structuredClone(after);
    const result = retainManualSourceReview(before, after);
    expect(result.kind).toBe("ready");
    expect(result.slide.groundingWarnings).toEqual([specific("new"), marker(`${MANUAL_SOURCE_REVIEW_KEY}:2`)]);
    expect(after).toEqual(snapshot);
    expect(retainManualSourceReview(before, result.slide).slide).toBe(result.slide);
  });

  it("retains the reviewable AI result but refuses hidden warning eviction at capacity", () => {
    const before = { ...cardSlide(), groundingWarnings: [marker()] };
    const after = { ...cardSlide(), groundingWarnings: Array.from({ length: 10 }, (_, index) => specific(String(index))) };
    const result = retainManualSourceReview(before, after);
    expect(result).toMatchObject({ kind: "invalid", code: "warning-capacity" });
    expect(result.slide).toBe(after);
    expect(retainManualSourceReview(cardSlide(), after).slide).toBe(after);
  });

  it("retains the generic AI marker with a collision suffix when After reserves its old key", () => {
    const before = { ...cardSlide(), groundingWarnings: [marker()] };
    const after = { ...cardSlide(), groundingWarnings: [specific(MANUAL_SOURCE_REVIEW_KEY)] };
    expect(retainManualSourceReview(before, after).slide.groundingWarnings).toEqual([specific(MANUAL_SOURCE_REVIEW_KEY), marker(`${MANUAL_SOURCE_REVIEW_KEY}:1`)]);
  });
});
