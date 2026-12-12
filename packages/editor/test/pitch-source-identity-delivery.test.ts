import { inflateRawSync } from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  computeSlideLayout, createDocument, createSheet, createTopic, getPresentationTheme, PitchDeckV2Schema,
  type GroundedText, type PitchSlideV2, type SlideBlock,
} from "@loomind/core";
import { resolveActivePitchDeck } from "../src/pitch/compiler.js";
import { exportPitchV2ToPptx } from "../src/pitch/pptx-export.js";
import { SlideRenderer } from "../src/pitch/SlideRenderer.js";
import { SlideStage } from "../src/pitch/SlideStage.js";

const theme = getPresentationTheme("editorial-porcelain");
const grounded = (text: string): GroundedText => ({ text, epistemic: "synthesis", sourceRefs: [] });
const slide = (blocks: SlideBlock[], overrides: Partial<PitchSlideV2> = {}): PitchSlideV2 => ({
  slideId: "same-slide", archetype: "structured-list", headline: "Source identity", headlineEpistemic: "synthesis", blocks,
  speakerNotes: { talkingPoints: ["Authored note."], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {}, ...overrides,
});
const cards = (prefix: string, image = false): SlideBlock => ({ kind: "cards", id: "same-block", items: ["one", "two"].map(name => ({
  id: "same-card", title: `${prefix}-${name}`, body: grounded(`${prefix}-${name} original detail.`),
  ...(image ? { imageUrl: `https://images.example.test/${prefix}-${name}.png`, imageAlt: `${prefix}-${name} image` } : {}),
})) });
const document = () => createDocument([createSheet("sheet", "Identity fixture", createTopic("root", "Identity fixture"))]);

function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Missing ZIP directory");
  let offset = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  for (let count = 0; count < view.getUint16(end + 10, true); count++) {
    const method = view.getUint16(offset + 10, true), size = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true), extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + size);
    if (name.endsWith(".xml")) files.set(name, decoder.decode(method === 8 ? inflateRawSync(raw) : raw));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

describe("raw source identity through renderer and native export", () => {
  it("labels source excerpts and exports all complete originals beyond the authored notes limit", async () => {
    const doc = document();
    const source = slide([{ kind: "quote", id: "q", citationId: "p1", attribution: "Pilot", verbatim: "Original source passage.", isExcerpt: true }], {
      archetype: "evidence-quote",
      sourceCitations: Array.from({ length: 4 }, (_, i) => ({ id: `p${i + 1}`, sourceName: `Pilot ${i + 1}`, sourceKind: "text" as const, locator: `L${i + 1}`, quote: `${"Original source passage. ".repeat(30)}UNIQUE_FULL_END_${i}` })),
    });
    const deck = resolveActivePitchDeck(doc, { locale: "en" }); deck.slides = [source];
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: source, theme,
      slideIndex: 0, totalSlides: 1, locale: "en", mode: "studio" }));
    expect(html).toContain("Source excerpt");
    const archive = unzip(await exportPitchV2ToPptx(doc, deck, "sources.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" }) as Uint8Array);
    const notes = archive.get("ppt/notesSlides/notesSlide1.xml")!;
    expect(archive.get("ppt/slides/slide1.xml")).toContain("Source excerpt");
    for (const citation of source.sourceCitations!) {
      expect(notes).toContain(citation.quote);
      expect(notes).toContain(citation.sourceName);
      expect(notes).toContain(citation.locator);
    }
    expect(source.speakerNotes.overflowText).toBeUndefined();
  });
  it("keeps repeated block/card IDs paired with their own text, images and native geometry", async () => {
    const doc = document(), source = slide([cards("A", true), cards("B")]);
    const deck = resolveActivePitchDeck(doc, { locale: "en" }); deck.slides = [source];
    const before = structuredClone({ doc, deck });
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: source, theme,
      slideIndex: 0, totalSlides: 1, locale: "en", mode: "studio", onPatchSlide: () => true }));
    for (const prefix of ["A", "B"]) for (const name of ["one", "two"]) expect(html).toContain(`${prefix}-${name}`);
    expect(html).toContain('src="https://images.example.test/A-one.png"');
    expect(html).toContain('src="https://images.example.test/A-two.png"');
    expect(html).toContain('data-pitch-source-block-index="0"');
    expect(html).toContain('data-pitch-source-block-index="1"');
    const htmlSlots = [...html.matchAll(/data-pitch-slot="([^"]+)"/g)].map(match => match[1]);
    expect(new Set(htmlSlots).size).toBe(htmlSlots.length);

    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
    const fetchImage = vi.fn(async (_input: RequestInfo | URL) => new Response(Uint8Array.from(atob(png), char => char.charCodeAt(0)), { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", fetchImage);
    try {
      const archive = unzip(await exportPitchV2ToPptx(doc, deck, "identity.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" }) as Uint8Array);
      const xml = archive.get("ppt/slides/slide1.xml")!;
      const shapes = xml.match(/<p:sp>.*?<\/p:sp>/gs)!;
      const layout = computeSlideLayout(source, theme);
      for (const block of layout.blockRects) {
        if (block.contentLayout?.kind !== "cards") throw new Error("Expected card layout");
        for (const item of block.contentLayout.items) {
          const title = shapes.find(shape => shape.includes(`name="pitch:${block.sourceIndex}:${item.sourceIndex}:title"`));
          expect(title).toBeDefined();
          expect(title).toContain(item.title.text);
          expect(title).toContain(`<a:off x="${Math.round(item.title.rect.xIn * 914400)}" y="${Math.round(item.title.rect.yIn * 914400)}"`);
        }
      }
      const names = [...xml.matchAll(/name="(pitch:[^"]+)"/g)].map(match => match[1]);
      expect(new Set(names).size).toBe(names.length);
      expect(new Set(fetchImage.mock.calls.map(call => String(call[0])))).toEqual(new Set([
        "https://images.example.test/A-one.png", "https://images.example.test/A-two.png",
      ]));
    } finally { vi.unstubAllGlobals(); }
    expect({ doc, deck }).toEqual(before);
  });

  it("renders distinct same-ID kinds and preserves the omitted same-ID block in native Notes", async () => {
    const doc = document();
    const source = slide([
      cards("Visible"),
      { kind: "callout", id: "same-block", tone: "thesis", label: "Distinct callout", content: grounded("Second block context.") },
      { kind: "quote", id: "same-block", verbatim: "Third block quotation.", attribution: "Reviewer" },
      { kind: "callout", id: "same-block", tone: "gap", label: "Omitted final evidence", content: {
        text: "Complete fourth-block source detail remains available.", epistemic: "placeholder", sourceRefs: [], groundingWarning: "Fourth block requires review.",
      } },
    ]);
    const before = structuredClone(source);
    const html = renderToStaticMarkup(React.createElement(SlideRenderer, { doc, slide: source, theme,
      slideIndex: 0, totalSlides: 1, locale: "en", mode: "present" }));
    const visibleCards = computeSlideLayout(source, theme).blockRects[0].contentLayout;
    if (visibleCards?.kind !== "cards") throw new Error("Expected card layout");
    for (const [index, name] of ["one", "two"].entries()) {
      const title = visibleCards.items[index].title;
      expect(title.text).toBe(`Visible-${name}`);
      const rendered = html.match(new RegExp(`data-pitch-slot="pitch:0:${index}:title"[^>]*><span[^>]*>([\\s\\S]*?)</span>`));
      expect(rendered?.[1]).toBe(title.lines.join("\n"));
    }
    for (const text of ["Distinct callout", "Third block quotation."]) expect(html).toContain(text);
    const deck = resolveActivePitchDeck(doc, { locale: "en" }); deck.slides = [source];
    const archive = unzip(await exportPitchV2ToPptx(doc, deck, "overflow.pptx", { locale: "en", themeId: theme.id, outputMode: "uint8array" }) as Uint8Array);
    const notes = archive.get("ppt/notesSlides/notesSlide1.xml")!;
    expect(notes).toContain("Complete fourth-block source detail remains available.");
    expect(notes).toContain("Fourth block requires review.");
    expect(notes).toContain("Authored note.");
    expect(source).toEqual(before);
  });

  it("keeps the raw slide ordinal separate from the visible presentation counter", () => {
    const doc = document(), source = slide([cards("Ordinal")]);
    const html = renderToStaticMarkup(React.createElement(SlideStage, { doc, slide: source, theme,
      slideIndex: 1, sourceSlideIndex: 4, totalSlides: 3, locale: "en", mode: "present" }));
    expect(html).toContain('data-pitch-source-slide-index="4"');
    expect(html).toContain("02 / 03");
  });
});
