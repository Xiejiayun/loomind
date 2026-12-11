import { describe, expect, it } from "vitest";
import {
  collectPitchSlideGrounding, computeSlideLayout, createDocument, createSheet, createTopic, getPresentationTheme,
  guardStalePitchSlidesForDelivery, limitPitchGroundingWarnings,
  getPitchGroundingClaimKey, reconcilePitchGroundingWarnings,
  PitchSlideV2Schema, type GroundedText, type PitchDeckV2, type PitchSlideV2,
} from "../src/index.js";

const pending: GroundedText = { text: "Pending evidence", epistemic: "placeholder", sourceRefs: [], groundingWarning: "Independent validation is still required." };
const slide = (overrides: Partial<PitchSlideV2> = {}): PitchSlideV2 => ({
  slideId: "grounding", archetype: "structured-list", headline: "Research context", headlineEpistemic: "synthesis",
  blocks: [], speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {}, ...overrides,
});

describe("shared Pitch delivery grounding", () => {
  it.each(["source", "synthesis", "question"] as const)("does not label ordinary %s headlines as failures", (headlineEpistemic) => {
    expect(collectPitchSlideGrounding(slide({ headlineEpistemic })).hasWarnings).toBe(false);
  });

  it("collects every grounded block surface and counts each unresolved field once", () => {
    const cases: PitchSlideV2["blocks"] = [
      { kind: "cards", id: "cards", items: [{ id: "card", title: "Result", body: pending }] },
      { kind: "table", id: "table", columns: ["Item", "Result"], rows: [{ cells: [pending] }] },
      { kind: "timeline", id: "timeline", items: [{ step: "First", title: "Result", detail: pending }] },
      { kind: "callout", id: "callout", tone: "gap", label: "Result", content: pending },
      { kind: "bullets", id: "bullets", items: [{ lead: "Result", detail: pending }] },
      { kind: "subtree-diagram", id: "diagram", rootTopicId: "root", maxDepth: 1, caption: pending },
      { kind: "quote", id: "quote", verbatim: "Original text", attribution: "Author", implication: pending },
      { kind: "visual-media", id: "visual", mediaKind: "equation", latex: "a+b", caption: pending },
      { kind: "quadrant", id: "quadrant", xAxis: ["Low", "High"], yAxis: ["Low", "High"], items: [
        { id: "one", label: "One", quadrant: "q1", rationale: pending },
        { id: "two", label: "Two", quadrant: "q2", rationale: { text: "Known", epistemic: "source", sourceRefs: [] } },
      ] },
    ];
    for (const block of cases) expect(collectPitchSlideGrounding(slide({ blocks: [block] })).count).toBe(1);
    expect(collectPitchSlideGrounding(slide({ footerTakeaway: pending })).count).toBe(1);
    expect(collectPitchSlideGrounding(slide({ footerTakeaway: { ...pending, epistemic: "source", groundingWarning: undefined, text: "[TBD]" } })).count).toBe(1);
  });

  it("archives only warnings whose content leaves the visible layout, even with full notes", () => {
    const source = slide({
      blocks: [{ kind: "bullets", id: "points", items: Array.from({ length: 6 }, (_, index) => ({
        lead: `Point ${index}`, detail: index === 5 ? pending : { text: "Known context", epistemic: "source" as const, sourceRefs: [] },
      })) }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: Array.from({ length: 10 }, () => "Existing caveat"), overflowText: "X".repeat(2400) },
    });
    const original = structuredClone(source);
    const computed = computeSlideLayout(source);
    expect(computed.grounding.count).toBe(1);
    expect(computed.normalizedSlide.groundingWarnings).toEqual([{ key: "overflow:block:0:bullets:bullet:5", message: pending.groundingWarning, claimKey: getPitchGroundingClaimKey(pending, "Point 5") }]);
    expect(collectPitchSlideGrounding(computed.normalizedSlide).hasWarnings).toBe(true);
    expect(PitchSlideV2Schema.safeParse(computed.normalizedSlide).success).toBe(true);
    expect(source).toEqual(original);
  });

  it("does not persist live warnings after their block is resolved", () => {
    const source = slide({ blocks: [{ kind: "callout", id: "result", tone: "gap", label: "Result", content: pending }] });
    const normalized = computeSlideLayout(source).normalizedSlide;
    expect(normalized.groundingWarnings).toBeUndefined();
    normalized.blocks = [{ kind: "callout", id: "result", tone: "thesis", label: "Result", content: { text: "Verified context", epistemic: "source", sourceRefs: [] } }];
    expect(collectPitchSlideGrounding(normalized).hasWarnings).toBe(false);
  });

  it("keeps archived warnings when unrelated content reuses a removed bullet position", () => {
    const source = slide({ blocks: [{ kind: "bullets", id: "points", items: Array.from({ length: 6 }, (_, index) => ({
      lead: `Point ${index}`, detail: index === 5 ? pending : { text: "Known context", epistemic: "source" as const, sourceRefs: [] },
    })) }] });
    const normalized = computeSlideLayout(source).normalizedSlide;
    const block = normalized.blocks[0];
    if (block.kind !== "bullets") throw new Error("Expected bullets");
    block.items.push({ lead: "Unrelated verified result", detail: { text: "A different claim", epistemic: "source", sourceRefs: [{ topicId: "root" }] } });
    expect(collectPitchSlideGrounding(normalized).count).toBe(1);
    expect(computeSlideLayout(normalized).grounding.count).toBe(1);
  });

  it("supersedes an archive only after restoring the original claim with verified evidence", () => {
    const originalClaim: GroundedText = { ...pending, sourceRefs: [{ topicId: "root" }] };
    const archived = { key: "overflow:block:points:bullet:5", claimKey: getPitchGroundingClaimKey(originalClaim, "Original claim"), message: pending.groundingWarning! };
    const restored = slide({ groundingWarnings: [archived], blocks: [{ kind: "callout", id: "restored", tone: "gap", label: "Original claim", content: originalClaim }] });
    expect(collectPitchSlideGrounding(restored).count).toBe(1);
    const confirmed = structuredClone(restored);
    const block = confirmed.blocks[0];
    if (block.kind !== "callout") throw new Error("Expected callout");
    block.content = { ...originalClaim, epistemic: "source", groundingWarning: undefined };
    expect(collectPitchSlideGrounding(confirmed).hasWarnings).toBe(false);
    block.content = { text: "Revised and verified original claim", epistemic: "source", sourceRefs: [{ topicId: "root", citationId: "report" }] };
    confirmed.groundingWarnings = reconcilePitchGroundingWarnings(restored, confirmed);
    expect(confirmed.groundingWarnings).toBeUndefined();
    expect(collectPitchSlideGrounding(confirmed).hasWarnings).toBe(false);
    const unrelated = { ...archived, key: "overflow:block:other", claimKey: getPitchGroundingClaimKey(originalClaim, "Unrelated claim") };
    const withBoth = { ...restored, groundingWarnings: [archived, unrelated] };
    expect(reconcilePitchGroundingWarnings(withBoth, { ...confirmed, groundingWarnings: withBoth.groundingWarnings })).toEqual([unrelated]);
  });

  it("uses bounded warning metadata and discloses excess reasons", () => {
    const warnings = limitPitchGroundingWarnings(Array.from({ length: 12 }, (_, index) => ({ key: `surface:test-${index}`, message: "Reason ".repeat(50) })));
    expect(warnings).toHaveLength(10);
    expect(warnings.at(-1)?.key).toBe("surface:additional");
    expect(PitchSlideV2Schema.safeParse(slide({ groundingWarnings: warnings })).success).toBe(true);
    expect(PitchSlideV2Schema.safeParse(slide({ groundingWarnings: Array.from({ length: 11 }, (_, i) => ({ key: `${i}`, message: "Reason" })) })).success).toBe(false);
  });

  it("keeps stale-source warnings visible with full notes on a delivery clone only", () => {
    const doc = createDocument([createSheet("sheet", "Research", createTopic("root", "Current source"))]);
    const source = slide({ sourceTopicIds: ["root"], sourceHashes: { root: "older-version" }, speakerNotes: { talkingPoints: [], caveatsAndSources: Array.from({ length: 10 }, () => "Existing caveat") } });
    const deck: PitchDeckV2 = { version: 2, deckId: "stale", title: "Research", mode: "offline_smart", theme: { themeId: "executive-slate" }, slides: [source], generatedAt: "2026-12-11T00:00:00.000Z" };
    const original = structuredClone(deck);
    const delivery = guardStalePitchSlidesForDelivery(deck, doc.sheets[0]);
    expect(delivery.slides[0].speakerNotes.caveatsAndSources).toHaveLength(10);
    expect(delivery.slides[0].groundingWarnings?.some((warning) => warning.key === "source:stale")).toBe(true);
    expect(computeSlideLayout(delivery.slides[0]).footerWarningRect).toBeDefined();
    expect(deck).toEqual(original);
    expect(source.groundingWarnings).toBeUndefined();
  });

  it.each(["structured-list", "hero-cover", "section-divider"] as const)("reserves non-overlapping footer regions for %s", (archetype) => {
    const computed = computeSlideLayout(slide({ archetype, groundingWarnings: [{ key: "surface:headline", message: "Check the headline figure." }] }), getPresentationTheme("executive-slate"));
    const warning = computed.footerWarningRect!;
    expect(computed.bodyRect.y + computed.bodyRect.h).toBeLessThan(warning.y);
    expect(computed.footerTextRect.x + computed.footerTextRect.w).toBeLessThan(warning.x);
    expect(warning.x + warning.w).toBeLessThan(computed.footerCounterRect.x);
    expect(warning.y + warning.h).toBeLessThanOrEqual(computed.footerRect.y + computed.footerRect.h);
  });
});
