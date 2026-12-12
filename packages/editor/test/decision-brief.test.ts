import { inflateRawSync } from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  computePitchTopicHashes, createDeliverableSnapshot, createDocument, createMindmapStore, createRichText,
  createSheet, createTopic, createTopicEvidenceBinding, getPitchDeckByteUsage, PitchDeckV2Schema,
  type MindmapDocument, type PitchSlideV2,
} from "@loomind/core";
import { createDecisionBriefDelivery } from "../src/chrome/decision-brief.js";
import { captureDecisionBriefSnapshot } from "../src/chrome/decision-brief-snapshot.js";
import { DecisionBriefModal } from "../src/chrome/DecisionBriefModal.js";
import { MindmapStoreContext } from "../src/context.js";
import { getEditorMessages } from "../src/i18n.js";
import { exportPitchV2ToPptx } from "../src/pitch/pptx-export.js";

// Render the dialog body in SSR; browser tests cover the Radix portal and focus.
vi.mock("../src/chrome/FileDialog.js", () => ({
  FileDialog: ({ children }: { children: React.ReactNode }) => React.createElement("section", null, children),
}));

function fixture() {
  const topic = createTopic("claim", "Option A: preserve reliable saving", {
    provenance: { origin: "ai", citations: [{ id: "source-p1", sourceName: "Interview.txt", sourceKind: "text", locator: "L1–L2",
      quote: `${"The cost is 42 CNY, not 420 CNY. ".repeat(45)}\nTAIL_QUOTE_WITH_NEGATION_AND_42_CNY` }] },
  });
  const sheet = createSheet("sheet", "Decision", createTopic("root", "Next iteration", { children: [topic] }));
  topic.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, topic.id, { kind: "reviewed", reviewedAt: "2026-12-12T00:00:00Z" })!;
  return { doc: createDocument([sheet]), sheet, topic };
}

function readPptxXml(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Missing ZIP directory");
  let offset = view.getUint32(end + 16, true);
  const files: Record<string, string> = {};
  for (let count = 0; count < view.getUint16(end + 10, true); count++) {
    const method = view.getUint16(offset + 10, true), size = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true), extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    if (name.endsWith(".xml")) files[name] = decoder.decode(method === 8 ? inflateRawSync(raw) : raw);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

describe("decision brief same-snapshot delivery", () => {
  it("asks the host about the exact captured document and keeps the optional revision frozen", () => {
    const { doc } = fixture();
    const resolver = vi.fn((candidate: MindmapDocument) => candidate === doc ? 7 : undefined);
    const snapshot = captureDecisionBriefSnapshot(doc, { mapId: "map" }, resolver);
    expect(resolver).toHaveBeenCalledExactlyOnceWith(doc);
    expect(snapshot.cloudRevision).toBe(7);
    expect(createDecisionBriefDelivery(snapshot, "en", "light").memo).toContain("**Saved revision**: 7");
    expect(captureDecisionBriefSnapshot(doc, {}).cloudRevision).toBeUndefined();
  });

  it("keeps Memo, Pitch and export-only notes on the frozen content after live edits", () => {
    const { doc, topic } = fixture();
    const snapshot = createDeliverableSnapshot(doc, { generatedAt: "2026-12-12T00:00:00Z" });
    topic.title = createRichText("NEW LIVE CLAIM");
    topic.provenance!.citations![0].quote = "NEW LIVE QUOTATION";
    const delivery = createDecisionBriefDelivery(snapshot, "en", "light");
    expect(delivery.memo).toContain("TAIL_QUOTE_WITH_NEGATION_AND_42_CNY");
    expect(JSON.stringify(delivery)).not.toContain("NEW LIVE");
    expect(delivery.sourceSnapshot).toEqual({ fingerprint: snapshot.fingerprint, generatedAt: snapshot.generatedAt, memo: delivery.memo });
    expect(PitchDeckV2Schema.safeParse(delivery.deck).success).toBe(true);
    expect(getPitchDeckByteUsage(delivery.deck).exceeds).toBe(false);
    expect(delivery.deck.slides.every((slide) => (slide.speakerNotes.overflowText?.length ?? 0) <= 2400)).toBe(true);
  });

  it("exports every quotation beyond the note persistence limit on the first visible slide", async () => {
    const { doc, sheet } = fixture();
    const hashes = computePitchTopicHashes(sheet);
    const slide = (id: string, hidden = false): PitchSlideV2 => ({
      slideId: id, hidden, archetype: "structured-list", headline: "Decision", headlineEpistemic: "source",
      blocks: [{ kind: "bullets", id: `body-${id}`, items: [{ lead: "Preserve saving" }] }],
      speakerNotes: { talkingPoints: ["Original authored note."], caveatsAndSources: [] }, sourceTopicIds: ["claim"], sourceHashes: { claim: hashes.claim },
    });
    sheet.pitchDeck = { version: 2, deckId: "deck", title: "Decision", mode: "offline_smart", theme: { themeId: "executive-slate" }, generatedAt: "2026-12-12T00:00:00Z", slides: [slide("hidden", true), slide("first"), slide("second")] };
    const snapshot = captureDecisionBriefSnapshot(doc, {}, () => 7);
    const delivery = createDecisionBriefDelivery(snapshot, "en", "light");
    expect(delivery.memo.length).toBeGreaterThan(2400);
    expect(PitchDeckV2Schema.safeParse(delivery.deck).success).toBe(true);
    const bytes = await exportPitchV2ToPptx(snapshot.document, delivery.deck, "decision.pptx", {
      locale: "en", sheetId: snapshot.sheetId, outputMode: "uint8array", sourceSnapshot: delivery.sourceSnapshot,
    });
    const xml = readPptxXml(bytes as Uint8Array);
    const first = xml["ppt/notesSlides/notesSlide1.xml"];
    const second = xml["ppt/notesSlides/notesSlide2.xml"];
    expect(first).toContain("TAIL_QUOTE_WITH_NEGATION_AND_42_CNY");
    expect(first).toContain("The cost is 42 CNY, not 420 CNY.");
    expect(first).toContain("Original authored note.");
    expect(first).toContain(snapshot.fingerprint);
    expect(first).toContain("**Saved revision**: 7");
    expect(second).toContain(snapshot.fingerprint);
    expect(second).not.toContain("TAIL_QUOTE_WITH_NEGATION_AND_42_CNY");
    expect(xml["ppt/notesSlides/notesSlide3.xml"]).toBeUndefined();
    expect(snapshot.document.sheets[0].pitchDeck!.slides[1].speakerNotes.overflowText).toBeUndefined();
  });

  it("downgrades a freshly compiled Pitch if its source evidence was edited after review", () => {
    const { doc, topic } = fixture();
    topic.title = createRichText("A changed conclusion");
    const delivery = createDecisionBriefDelivery(createDeliverableSnapshot(doc), "en", "light");
    const warned = delivery.deck.slides.filter((slide) => slide.groundingWarnings?.some((warning) => warning.key === "evidence:review-required"));
    expect(warned.length).toBeGreaterThan(0);
    expect(warned.every((slide) => slide.headlineEpistemic !== "source")).toBe(true);
    expect(delivery.memo).toContain("Changed since evidence checkpoint");
  });

  it("shows source-update notice while keeping the Memo preview and download tied to the snapshot", () => {
    const { doc, topic } = fixture();
    const snapshot = createDeliverableSnapshot(doc);
    topic.title = createRichText("New live title after opening");
    const html = renderToStaticMarkup(React.createElement(MindmapStoreContext.Provider, {
      value: createMindmapStore(doc), children: React.createElement(DecisionBriefModal, { initialSnapshot: snapshot, isDark: false, onClose: () => {} }),
    }));
    expect(html).toContain(getEditorMessages().decisionBrief.changed);
    expect(html).toContain(`data-decision-snapshot="${snapshot.fingerprint}"`);
    expect(html).toContain("TAIL_QUOTE_WITH_NEGATION_AND_42_CNY");
    expect(html).not.toContain("New live title after opening");
  });

  it("keeps the original frozen scope available if the live source sheet was removed", () => {
    const { doc } = fixture();
    const snapshot = createDeliverableSnapshot(doc);
    const other: MindmapDocument = createDocument([createSheet("other", "Unrelated", createTopic("other-root", "Unrelated live content"))]);
    const html = renderToStaticMarkup(React.createElement(MindmapStoreContext.Provider, {
      value: createMindmapStore(other), children: React.createElement(DecisionBriefModal, { initialSnapshot: snapshot, isDark: false, onClose: () => {} }),
    }));
    expect(html).not.toContain("Unrelated live content");
    const refresh = getEditorMessages().decisionBrief.refresh;
    expect(html).toContain(`disabled="">${refresh}</button>`);
    expect(html).toContain("Memo (.md)");
  });
});
