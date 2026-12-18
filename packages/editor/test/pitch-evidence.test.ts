import { createSheet, createTopic, type PitchSlideV2, type TopicCitation } from "@loomind/core";
import { expect, it } from "vitest";
import { findClaimKey, inspectPitchEvidence } from "../src/pitch/pitch-evidence.js";

const citation: TopicCitation = { id: "ref", sourceKind: "pdf", sourceName: "Study", locator: "p.2", quote: "Original" };
const sheet = createSheet("main", "Review", createTopic("root", "Review", { children: [
  createTopic("one", "Study A", { provenance: { origin: "source", citations: [citation] }, note: { format: "markdown", text: "private" } }),
  createTopic("two", "Study B", { provenance: { origin: "source", citations: [{ ...citation, quote: "Different" }] } }),
  createTopic("three", "Hidden"),
] }));
sheet.relationships = [
  { id: "pro", semanticKind: "supports", fromId: "two", toId: "one" },
  { id: "con", semanticKind: "contradicts", fromId: "one", toId: "two" },
  { id: "offstage", semanticKind: "contradicts", fromId: "three", toId: "one" },
];
const slide: PitchSlideV2 = {
  slideId: "same", headline: "Evidence", archetype: "bento-grid", headlineEpistemic: "synthesis",
  sourceTopicIds: ["one", "two"], sourceHashes: {}, speakerNotes: { talkingPoints: ["private"], caveatsAndSources: [] },
  blocks: [{ kind: "cards", id: "cards", items: ["one", "two"].map(topicId => ({ id: "same", title: "Same label",
    body: { text: "Claim", epistemic: "source", sourceRefs: [{ topicId, citationId: "ref", locator: "p.2" }] },
  })) }],
};

it("scopes duplicate IDs by claim position, topic and locator, excluding off-stage context", () => {
  const block = slide.blocks[0];
  if (block.kind !== "cards") throw new Error("Expected a cards block");
  const first = findClaimKey(slide, block.items[0].body);
  const details = inspectPitchEvidence(sheet, [slide, { ...slide, hidden: true, sourceTopicIds: ["three"] }], slide, first);
  expect(details.citations).toEqual([citation]);
  expect(details.related.map(item => item.id)).toEqual(["pro", "con"]);
  expect(details.needsReview).toBe(true);
  expect(JSON.stringify(details)).not.toMatch(/Hidden|private|Different/);
  const second = findClaimKey(slide, block.items[1].body);
  expect(inspectPitchEvidence(sheet, [slide], slide, second).citations[0].quote).toBe("Different");
});

it("does not recover removed passages, misattribute a citation or treat a missing link as proof", () => {
  const changed = structuredClone(slide);
  changed.sourceCitations = [citation];
  changed.blocks = [];
  for (const ref of [{ topicId: "gone" }, { topicId: "one", locator: "p.3" }, { topicId: "two" }]) {
    changed.footerTakeaway = { text: "Check", epistemic: "source", sourceRefs: [{ ...ref, citationId: "ref" }] };
    expect(inspectPitchEvidence(sheet, [changed], changed, "footer")).toMatchObject({ citations: [], needsReview: true, unresolved: true });
  }
  const redacted = structuredClone(sheet);
  delete redacted.rootTopic.children[0].provenance!.citations![0].quote;
  expect(inspectPitchEvidence(redacted, [slide], slide, "block:0:cards:card:0").citations[0].quote).toBeUndefined();
});
