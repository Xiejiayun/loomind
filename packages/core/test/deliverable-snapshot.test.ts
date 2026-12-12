import { describe, expect, it } from "vitest";
import {
  compileDeliverableSnapshotToBrief, compileMindmapToBrief, compileSmartPitchDeck,
  computeDeckSlideStaleness, computePitchTopicHashes,
  createDeliverableSnapshot, createDocument, createRichText, createSheet, createTopic, createTopicEvidenceBinding,
  getBriefEvidenceReport, getDeliverableFingerprint, guardStalePitchSlidesForDelivery,
  inspectPitchExportReadiness, isDeliverableSnapshotCurrent, type MindmapTopic, type PitchDeckV2,
} from "../src/index.js";

const citation = (id = "p1", quote = "The cost is 42 CNY, not 420 CNY.") => ({
  id, sourceName: "Interview.txt", sourceKind: "text" as const, locator: "L1", quote, firstLine: 1, lastLine: 2,
});

function fixture() {
  const first = createTopic("first", "Option A: preserve reliable saving", { provenance: { origin: "ai", citations: [citation()] } });
  const second = createTopic("second", "Option B: add templates", { provenance: { origin: "ai", citations: [citation("p1", "Templates did not change the result.")] } });
  const sheet = createSheet("sheet", "Decision", createTopic("root", "Next iteration", { children: [first, second] }));
  first.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, first.id, { kind: "reviewed", reviewedAt: "2026-12-12T00:00:00Z", sources: [{ sourceId: "source-a", versionId: "v1", passageId: "p1", citationId: "p1" }] })!;
  second.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, second.id, { kind: "generated", sources: [{ sourceId: "source-b", versionId: "v1", passageId: "p1", citationId: "p1" }] })!;
  return { doc: createDocument([sheet]), sheet, first, second };
}

function deckFor(topic: MindmapTopic, hashes: Record<string, string>): PitchDeckV2 {
  return {
    version: 2, deckId: "deck", title: "Decision", mode: "offline_smart", theme: { themeId: "executive-slate" }, generatedAt: "2026-12-12T00:00:00Z",
    slides: [{
      slideId: "claim-slide", archetype: "structured-list", headline: "Decision", headlineEpistemic: "source",
      sourceTopicIds: [topic.id], sourceHashes: { [topic.id]: hashes[topic.id] },
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      blocks: [{ kind: "callout", id: "claim", tone: "thesis", label: "Claim", content: { text: "A source claim", epistemic: "source", sourceRefs: [{ topicId: topic.id }] } }],
    }],
  };
}

describe("decision brief evidence and complete references", () => {
  it("keeps full multiline quotations, precise positions and two same-name source identities", () => {
    const { doc, first } = fixture();
    const longLine = "Detailed original statement with negation and unit 42 CNY. ".repeat(12);
    first.provenance!.citations![0].quote = `${longLine}\nFinal exception: not 420 CNY; period 2026-12-01.`;
    const text = compileMindmapToBrief(doc, "decision-memo", "en");
    expect(text).toContain(longLine);
    expect(text).toContain("    > Final exception: not 420 CNY; period 2026-12-01.");
    expect(text).toContain("source-a / v1 / p1");
    expect(text).toContain("source-b / v1 / p1");
    expect(text).toContain("firstLine=1; lastLine=2");
    expect(text.match(/^\[\^evidence-[a-f0-9]{64}\]:/gm)).toHaveLength(2);
    expect(text).toContain("Changed since evidence checkpoint");
    for (const section of ["Decision", "Options", "Disagreements", "Open Questions", "Evidence & Review Gaps", "Next Steps"]) expect(text).toContain(`## ${section}`);
  });

  it("uses deterministic citation markers independent of source/branch order", () => {
    const { doc, sheet } = fixture();
    const ids = (text: string) => [...text.matchAll(/^\[\^(evidence-[a-f0-9]{64})\]:/gm)].map((match) => match[1]).sort();
    const before = ids(compileMindmapToBrief(doc, "prd", "en"));
    sheet.rootTopic.children.reverse();
    expect(ids(compileMindmapToBrief(doc, "prd", "en"))).toEqual(before);
  });

  it("reports requirements as a denominator and keeps missing, legacy and stale gaps visible", () => {
    const { doc, sheet } = fixture();
    const stale = createTopic("stale", "Changed assertion", { provenance: { origin: "human", citations: [citation("p2")] } });
    sheet.rootTopic.children.push(stale,
      createTopic("legacy", "Legacy assertion", { provenance: { origin: "human", citations: [citation("p3")] } }),
      createTopic("missing", "Missing evidence", { provenance: { origin: "human", evidenceRequired: true } }),
      createTopic("heading", "A section heading"),
      createTopic("excluded", "Excluded from required count", { provenance: { origin: "ai", citations: [citation("p4")], evidenceRequired: false } }),
    );
    stale.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, stale.id, { kind: "generated" })!;
    stale.note = { format: "markdown", text: "Changed scope" };
    expect(getBriefEvidenceReport(sheet).coverage).toEqual({ required: 5, cited: 4, current: 2, reviewed: 1, stale: 1, unbound: 1, missing: 1 });
    const text = compileMindmapToBrief(doc, "decision-memo", "en");
    expect(text).toContain("cited: 4/5");
    expect(text).toContain("Older citations: review needed");
    expect(text).toContain("**Missing evidence**: No citations");
    expect(text).not.toContain("100%");
  });

  it("retains summary descendant actions/properties and represents zero requirements without a ratio", () => {
    const sheet = createSheet("sheet", "Decision", createTopic("root", "Root", { children: [createTopic("branch", "Branch")] }));
    sheet.summaries.push({ id: "summary", parentId: "root", startIndex: 0, endIndex: 0, brace: "curly", topic: createTopic("summary-topic", "Summary", {
      children: [createTopic("action", "Validate 42 CNY", { task: { status: "todo", startDate: "2026-12-13", dueDate: "2026-12-20", owner: "Reviewer" }, properties: [{ key: "Budget", value: "42 CNY" }] })],
    }) });
    const text = compileMindmapToBrief(createDocument([sheet]), "decision-memo", "en");
    expect(text).toContain("Coverage is not calculated");
    expect(text).not.toContain("0/0");
    expect(text).toContain("- [ ] Validate 42 CNY (@Reviewer · start 2026-12-13 · due 2026-12-20)");
    expect(text).toContain("| Validate 42 CNY | 42 CNY |");
  });
});

describe("frozen delivery identity", () => {
  it("keeps Memo and actual offline Pitch compilation on one immutable source after live editing", () => {
    const { doc, first } = fixture();
    const snapshot = createDeliverableSnapshot(doc, { mapId: "map-1", cloudRevision: 7, generatedAt: "2026-12-01T10:20:30Z" });
    const before = compileDeliverableSnapshotToBrief(snapshot, "decision-memo", "en");
    expect(Object.isFrozen(snapshot.document.sheets[0].rootTopic.children[0].provenance)).toBe(true);
    expect(Object.isFrozen(snapshot.evidence.claims)).toBe(true);
    expect(Object.isFrozen(first)).toBe(false);
    expect(isDeliverableSnapshotCurrent(snapshot, doc)).toBe(true);
    first.title = createRichText("NEW LIVE CONCLUSION");
    first.provenance!.citations![0].quote = "NEW LIVE QUOTE";
    expect(isDeliverableSnapshotCurrent(snapshot, doc)).toBe(false);
    expect(compileDeliverableSnapshotToBrief(snapshot, "decision-memo", "en")).toBe(before);
    expect(before).toContain("2026-12-01T10:20:30.000Z");
    expect(before).toContain(snapshot.fingerprint);
    expect(before).toContain("**Saved revision**: 7");
    const deck = compileSmartPitchDeck(snapshot.document, { sheetId: snapshot.sheetId, locale: "en" });
    expect(JSON.stringify(deck)).not.toContain("NEW LIVE");
    expect(computeDeckSlideStaleness(deck, snapshot.document.sheets[0])).not.toContain("updated");
    expect(snapshot.evidence.coverage).toMatchObject({ required: 2, current: 2, reviewed: 1 });
  });

  it("ignores active-tab switches and key insertion order, but detects source sheet removal", () => {
    const { doc } = fixture();
    doc.sheets.push(createSheet("other", "Other", createTopic("other-root", "Other")));
    const snapshot = createDeliverableSnapshot(doc);
    doc.activeSheetId = "other";
    expect(isDeliverableSnapshotCurrent(snapshot, doc)).toBe(true);
    const reordered = { ...doc, theme: Object.fromEntries(Object.entries(doc.theme).reverse()) } as typeof doc;
    expect(getDeliverableFingerprint(reordered, snapshot.sheetId)).toBe(snapshot.fingerprint);
    doc.sheets.shift();
    expect(isDeliverableSnapshotCurrent(snapshot, doc)).toBe(false);
    expect(getDeliverableFingerprint(doc, snapshot.sheetId)).toBeNull();
  });

  it("rejects nonexistent scope and invented invalid metadata instead of falling back", () => {
    const { doc } = fixture();
    expect(() => createDeliverableSnapshot(doc, { sheetId: "missing" })).toThrow(/missing sheet/);
    expect(() => createDeliverableSnapshot(doc, { generatedAt: "invalid" })).toThrow(/generation time/);
    expect(() => createDeliverableSnapshot(doc, { cloudRevision: 0 })).toThrow(/revision/);
  });
});

describe("Pitch delivery evidence freshness", () => {
  it("does not turn a stale evidence binding into source confirmation by recompiling the page", () => {
    const { first, sheet } = fixture();
    first.title = createRichText("An edited claim after review");
    const deck = deckFor(first, computePitchTopicHashes(sheet));
    expect(computeDeckSlideStaleness(deck, sheet)).toEqual(["fresh"]);
    const delivered = guardStalePitchSlidesForDelivery(deck, sheet);
    expect(delivered.slides[0].headlineEpistemic).toBe("synthesis");
    expect(delivered.slides[0].groundingWarnings).toContainEqual(expect.objectContaining({ key: "evidence:review-required" }));
    expect(inspectPitchExportReadiness(deck, sheet)).toMatchObject({ hasWarnings: true, evidenceReviewSlideIds: ["claim-slide"] });
    expect(deck.slides[0].headlineEpistemic).toBe("source");
    first.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, first.id, { kind: "reviewed" })!;
    expect(guardStalePitchSlidesForDelivery(deckFor(first, computePitchTopicHashes(sheet)), sheet).slides[0].headlineEpistemic).toBe("source");
  });

  it("keeps legacy diagrams exportable, while uncited requirements and legacy citations need review", () => {
    const topic = createTopic("legacy", "Ordinary heading");
    const sheet = createSheet("sheet", "Map", topic);
    const legacy = deckFor(topic, computePitchTopicHashes(sheet));
    expect(guardStalePitchSlidesForDelivery(legacy, sheet)).toBe(legacy);
    topic.provenance = { origin: "human", evidenceRequired: true };
    expect(guardStalePitchSlidesForDelivery(deckFor(topic, computePitchTopicHashes(sheet)), sheet).slides[0].headlineEpistemic).toBe("synthesis");
    topic.provenance = { origin: "human", citations: [citation()] };
    expect(guardStalePitchSlidesForDelivery(deckFor(topic, computePitchTopicHashes(sheet)), sheet).slides[0].headlineEpistemic).toBe("synthesis");
  });
});
