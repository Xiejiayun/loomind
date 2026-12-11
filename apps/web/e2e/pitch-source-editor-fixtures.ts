import { createHash } from "node:crypto";
import {
  createDocument, createSheet, createTopic, PITCH_DECK_MAX_JSON_BYTES, PitchDeckV2Schema, PitchSlideV2Schema,
  type GroundedText, type MindmapDocument, type PitchGroundingWarning, type PitchSlideV2,
} from "@mindmap/core";

export const sourceRootTitle = "Synthetic complete Pitch content";
export const manualWarning: PitchGroundingWarning = {
  key: "manual:source-review", message: "Manually edited source content requires verification.",
};
export const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const text = (value: string): GroundedText => ({ text: value, epistemic: "synthesis", sourceRefs: [] });
const boundary = (size: number, tail: string) => "合成字".repeat(Math.ceil(size / 3)).slice(0, size - tail.length) + tail;

function slide(index: number, blocks: PitchSlideV2["blocks"]): PitchSlideV2 {
  return {
    slideId: "same-raw-slide", archetype: "structured-list", headline: `SOURCE-PAGE-${index} original headline`,
    headlineEpistemic: "synthesis", eyebrow: "Synthetic raw source", blocks,
    speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: ["source-root"],
    sourceHashes: { "source-root": `protected-source-hash-${index}` }, groundingWarnings: [{ ...manualWarning }],
  };
}

/** Deliberately duplicated IDs, ragged arrays and hidden tails are legal raw input. */
export function sourceEditorFixture(): MindmapDocument {
  const doc = createDocument([createSheet("source-sheet", sourceRootTitle, createTopic("source-root", sourceRootTitle))]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#2563eb"/></svg>');
  doc.assets = { "source-image": { resourceId: "source-image", mimeType: "image/svg+xml", dataBase64: svg.toString("base64"),
    sha256: createHash("sha256").update(svg).digest("hex"), width: 40, height: 30 } };
  const slides: PitchSlideV2[] = [
    slide(0, [
      { kind: "cards", id: "same-block", items: Array.from({ length: 8 }, (_, index) => ({
        id: index < 2 ? "same-card" : `card-${index}`, title: `S0-CARD-${index} title`, body: text(`S0-CARD-${index} body END-S0-B0-I${index}-BODY`),
        ...(index === 0 ? { imageResourceId: "source-image", imageAlt: "S0-CARD-0 original image", imageSourceUrl: "https://example.test/source-image" } : {}),
        ...(index === 7 ? { metric: { value: "42", unit: "units", delta: "+2", sample: "S0-CARD-7 original sample" } } : {}),
      })) },
      { kind: "bullets", id: "same-block", items: Array.from({ length: 10 }, (_, index) => ({
        lead: `S0-BULLET-${index} lead`, ...(index === 1 ? {} : { detail: text(`S0-BULLET-${index} detail END-S0-B1-I${index}-DETAIL`) }),
      })) },
      { kind: "table", id: "source-table", columns: ["Original header A", "Original header B", "Original header C"],
        rows: Array.from({ length: 12 }, (_, row) => ({ cells: Array.from({ length: row === 11 ? 4 : row === 2 ? 1 : 3 }, (_, column) =>
          text(`S0-TABLE-R${row}-C${column} END-S0-B2-R${row}-C${column}`)) })) },
      { kind: "callout", id: "same-block", tone: "decision", label: "S0 fourth block label", content: text("S0 fourth block END-S0-B3-CONTENT") },
    ]),
    slide(1, [
      { kind: "timeline", id: "same-block", items: Array.from({ length: 8 }, (_, index) => ({ step: `${index + 1}`,
        title: `S1-TIMELINE-${index} title`, timeframe: `Week ${index + 1}`, detail: text(`S1-TIMELINE-${index} detail`), owner: `S1-OWNER-${index}` })) },
      { kind: "quote", id: "source-quote", verbatim: "Synthetic quotation retained exactly.", attribution: "Synthetic fixture author",
        citationId: "protected-citation", locator: "S1 original locator", implication: text("S1 original implication") },
      { kind: "quadrant", id: "same-block", xAxis: ["Low effort", "High effort"], yAxis: ["Low impact", "High impact"],
        items: Array.from({ length: 12 }, (_, index) => ({ id: index < 2 ? "same-quadrant-item" : `quadrant-${index}`,
          label: `S1-QUADRANT-${index} label`, quadrant: (["q1", "q2", "q3", "q4"] as const)[index % 4], rationale: text(`S1-QUADRANT-${index} rationale`) })) },
      { kind: "subtree-diagram", id: "same-block", rootTopicId: "source-root", maxDepth: 2,
        highlightTopicIds: ["source-root"], caption: { text: "", epistemic: "source", sourceRefs: [{ topicId: "source-root", field: "title" }], groundingWarning: "Protected empty caption warning" } },
    ]),
    slide(2, [
      { kind: "visual-media", id: "same-block", mediaKind: "chart", chartType: "bar", categories: Array.from({ length: 14 }, (_, index) => `CATEGORY-${index}`),
        series: [{ name: "SERIES-A", values: Array.from({ length: 16 }, (_, index) => index + .5) }, { name: "SERIES-B", values: [2, 4, 6] }],
        unit: "observations", sampleNote: "Synthetic uneven chart", caption: text("S2 original chart caption") },
      { kind: "visual-media", id: "same-block", mediaKind: "equation", latex: "E = mc^2", categories: [], series: [] },
      { kind: "visual-media", id: "source-image-block", mediaKind: "image", resourceId: "source-image", imageFit: "contain",
        imageSourceUrl: "https://example.test/source-image", caption: text("S2 original image caption") },
    ]),
  ];
  slides[0].speakerNotes = { openingHook: "Original opening\nsecond opening line", talkingPoints: ["Original first\nembedded newline", "", boundary(380, "END-LONG-TALKING-POINT")],
    overflowText: boundary(2400, "END-AUTHORED-OVERFLOW"), transitionToNext: boundary(280, "END-TRANSITION"),
    caveatsAndSources: ["Original caveat\nembedded caveat line", boundary(280, "END-CAVEAT")], estimatedSeconds: 10 };
  slides[1].speakerNotes = { openingHook: "", talkingPoints: [], caveatsAndSources: [], estimatedSeconds: 900 };
  slides[2].speakerNotes = { talkingPoints: ["S2 notes"], overflowText: "", transitionToNext: "", caveatsAndSources: [""] };
  doc.sheets[0].pitchDeck = { version: 2, deckId: "SYNTHETIC-complete-source", title: sourceRootTitle, mode: "hybrid_edited",
    theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z", slides };
  PitchDeckV2Schema.parse(doc.sheets[0].pitchDeck);
  return doc;
}

/** Independent hand-authored paths: never use product field descriptors as the test oracle. */
export const sourceEdits: ReadonlyArray<ReadonlyArray<readonly [string, string | number]>> = [
  [["blocks.0.items.1.title", "Edited second repeated card"], ["blocks.0.items.7.body.text", "Edited omitted card body"],
    ["blocks.0.items.7.metric.sample", "Edited omitted metric sample"], ["blocks.1.items.9.detail.text", "Edited tenth bullet detail"],
    ["blocks.2.columns.2", "Edited header C"], ["blocks.2.rows.11.cells.3.text", "Edited extra fourth cell"],
    ["blocks.3.label", "Edited fourth callout label"], ["blocks.3.content.text", "Edited fourth callout content"]],
  [["blocks.0.items.7.owner", "Edited eighth owner"], ["blocks.0.items.7.detail.text", "Edited eighth detail"],
    ["blocks.1.locator", "Edited quote locator"], ["blocks.1.implication.text", "Edited quote implication"],
    ["blocks.2.items.1.label", "Edited second repeated quadrant"], ["blocks.2.items.11.rationale.text", "Edited twelfth rationale"],
    ["blocks.3.caption.text", "Edited fourth subtree caption"]],
  [["blocks.0.categories.13", "Edited category fourteen"], ["blocks.0.series.0.name", "Edited first series"],
    ["blocks.0.series.0.values.15", 160.5], ["blocks.1.latex", "E = mc^{2} + x"], ["blocks.2.caption.text", "Edited image caption"]],
];

/** Fixed raw inventory, authored independently of the editor's descriptors. */
export const sourceReadPaths: readonly string[][] = [
  ["eyebrow", "headline", "subheadline", "footerTakeaway.text",
    ...Array.from({ length: 8 }, (_, item) => ["title", "body.text"].map(leaf => `blocks.0.items.${item}.${leaf}`)).flat(),
    "blocks.0.items.0.imageAlt", ...["value", "unit", "delta", "sample"].map(leaf => `blocks.0.items.7.metric.${leaf}`),
    ...Array.from({ length: 10 }, (_, item) => ["lead", "detail.text"].map(leaf => `blocks.1.items.${item}.${leaf}`)).flat(),
    ...[0, 1, 2].map(column => `blocks.2.columns.${column}`),
    ...Array.from({ length: 12 }, (_, row) => Array.from({ length: row === 11 ? 4 : row === 2 ? 1 : 3 }, (_, column) => `blocks.2.rows.${row}.cells.${column}.text`)).flat(),
    "blocks.3.label", "blocks.3.content.text"],
  ["eyebrow", "headline", "subheadline", "footerTakeaway.text",
    ...Array.from({ length: 8 }, (_, item) => ["step", "timeframe", "title", "detail.text", "owner"].map(leaf => `blocks.0.items.${item}.${leaf}`)).flat(),
    ...["verbatim", "attribution", "locator", "implication.text"].map(leaf => `blocks.1.${leaf}`),
    ...["xAxis.0", "xAxis.1", "yAxis.0", "yAxis.1"].map(leaf => `blocks.2.${leaf}`),
    ...Array.from({ length: 12 }, (_, item) => ["label", "rationale.text"].map(leaf => `blocks.2.items.${item}.${leaf}`)).flat(), "blocks.3.caption.text"],
  ["eyebrow", "headline", "subheadline", "footerTakeaway.text",
    ...Array.from({ length: 14 }, (_, index) => `blocks.0.categories.${index}`),
    "blocks.0.series.0.name", "blocks.0.series.1.name",
    ...Array.from({ length: 16 }, (_, index) => `blocks.0.series.0.values.${index}`),
    ...Array.from({ length: 3 }, (_, index) => `blocks.0.series.1.values.${index}`),
    "blocks.0.unit", "blocks.0.sampleNote", "blocks.0.caption.text", "blocks.1.latex", "blocks.2.caption.text"],
];

export function valueAt(object: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], object);
}

export function setValue(object: unknown, path: string, value: unknown) {
  const parts = path.split("."); const key = parts.pop()!;
  const parent = parts.reduce<unknown>((entry, part) => (entry as Record<string, unknown>)[part], object) as Record<string, unknown>;
  parent[key] = value;
}

export function warningFixture(mode: "collision" | "full" | "reuse"): MindmapDocument {
  const doc = sourceEditorFixture(); const page = doc.sheets[0].pitchDeck!.slides[0];
  doc.sheets[0].pitchDeck!.deckId = `SYNTHETIC-warning-${mode}`;
  page.headlineEpistemic = "source";
  page.blocks = [{ kind: "cards", id: "warning-card", items: [{ id: "warning-item", title: "Synthetic literal metric",
    body: { text: "Protected source body", epistemic: "source", sourceRefs: [{ topicId: "source-root", field: "title" }],
      groundingWarning: "Protected existing field warning" }, metric: { value: "42", unit: "units" } }] }];
  page.groundingWarnings = Array.from({ length: mode === "collision" ? 9 : 10 }, (_, index) => ({
    key: index === 0 ? "manual:source-review" : `protected-warning-${index}`, message: `Protected specific reason ${index}`,
  }));
  if (mode === "reuse") page.groundingWarnings[0] = { ...manualWarning };
  doc.sheets[0].pitchDeck!.slides = [page];
  PitchDeckV2Schema.parse(doc.sheets[0].pitchDeck); return doc;
}

export function nearCapacityFixture(first?: PitchSlideV2): MindmapDocument {
  const doc = sourceEditorFixture(); const deck = doc.sheets[0].pitchDeck!; const base = deck.slides[2];
  deck.deckId = "SYNTHETIC-source-byte-cap";
  deck.slides = [structuredClone(first ?? base), ...Array.from({ length: 19 }, (_, index): PitchSlideV2 => ({ ...structuredClone(base),
    slideId: `filler-${index}`, headline: `Synthetic filler page ${index}`, sourceTopicIds: [], sourceHashes: {},
    blocks: [{ kind: "bullets", id: `filler-block-${index}`, items: Array.from({ length: 10 }, (_, item) => ({ lead: `Filler ${item}`, detail: text("") })) }],
    speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
  }))];
  const targetBytes = PITCH_DECK_MAX_JSON_BYTES - 256;
  for (const page of deck.slides.slice(1)) for (const block of page.blocks) if (block.kind === "bullets") for (const item of block.items) {
    const remaining = targetBytes - jsonBytes(deck);
    if (remaining > 0) item.detail!.text += "x".repeat(Math.min(600, remaining));
  }
  if (jsonBytes(deck) !== targetBytes) throw new Error("Synthetic capacity padding did not hit its declared byte target");
  PitchDeckV2Schema.parse(deck); return doc;
}

export function completeScriptProposal(before: PitchSlideV2): PitchSlideV2 {
  const after = structuredClone(before);
  after.headline = "AFTER complete reviewed headline";
  after.speakerNotes = { openingHook: "AFTER opening\nsecond line", talkingPoints: ["AFTER point\nembedded line", "", boundary(390, "END-AFTER-LONG-POINT")],
    overflowText: boundary(2400, "END-AFTER-AUTHORED-OVERFLOW"), caveatsAndSources: ["", "AFTER caveat\nsource line"], estimatedSeconds: 900 };
  const cards = after.blocks[0];
  if (cards.kind !== "cards") throw new Error("Expected source cards");
  // AI deliberately removes this asset binding; the complete review must expose
  // the removal, and the verifier does not need to invent image provenance.
  delete cards.items[0].imageResourceId;
  cards.items[7].body.text = "AFTER omitted card body";
  delete cards.items[7].metric;
  after.blocks[3] = { kind: "bullets", id: "same-block", items: [{ lead: "AFTER structural replacement", detail: text("AFTER replacement detail") }] };
  after.sourceTopicIds = []; after.sourceHashes = {};
  after.groundingWarnings = [{ key: "proposal:review", message: "AFTER specific source review reason" }];
  PitchSlideV2Schema.parse(after); return after;
}
