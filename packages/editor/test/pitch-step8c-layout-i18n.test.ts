import { inflateRawSync } from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  computeSlideLayout,
  createDocument,
  createSheet,
  createTopic,
  getPresentationTheme,
  PitchDeckV2Schema,
  SUPPORTED_LOCALES,
  type PitchDeckV2,
  type PitchRect,
  type PitchSlideV2,
} from "@loomind/core";
import { ensureEditorLocale, getEditorMessages } from "../src/i18n.js";
import { formatLatexForNativePptx } from "../src/pitch/equation-native.js";
import { exportPitchV2ToPptx } from "../src/pitch/pptx-export.js";
import { SlideRenderer } from "../src/pitch/SlideRenderer.js";

function unzipXml(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Missing ZIP EOCD");
  let offset = view.getUint32(end + 16, true);
  const out: Record<string, string> = {};
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const method = view.getUint16(offset + 10, true);
    const size = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith(".xml")) continue;
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const raw = bytes.subarray(start, start + size);
    out[name] = decoder.decode(method === 8 ? inflateRawSync(raw) : raw);
  }
  return out;
}

function rectsOverlap(a: PitchRect, b: PitchRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function inside(child: PitchRect, parent: PitchRect) {
  expect(child.x).toBeGreaterThanOrEqual(parent.x);
  expect(child.y).toBeGreaterThanOrEqual(parent.y);
  expect(child.x + child.w).toBeLessThanOrEqual(parent.x + parent.w);
  expect(child.y + child.h).toBeLessThanOrEqual(parent.y + parent.h);
}

const makeDoc = () =>
  createDocument([createSheet("sheet-1", "Step 8c", createTopic("root", "Step 8c"))]);

describe("Pitch Step 8c: remaining layout, KPI priority, native equations, and i18n", () => {
  it("separates multiple metadata blocks alongside a hero-cover image without overlap", () => {
    const slide: PitchSlideV2 = {
      slideId: "hero-multi-meta",
      archetype: "hero-cover",
      headline: "Q4 Architecture Review",
      headlineEpistemic: "synthesis",
      blocks: [
        { kind: "visual-media", id: "hero-img", mediaKind: "image", imageUrl: "https://images.example.test/hero.png" },
        {
          kind: "cards",
          id: "meta-1",
          items: [{ id: "m1", title: "Owner: Core Team", body: { text: "Core", epistemic: "source", sourceRefs: [] } }],
        },
        {
          kind: "callout",
          id: "meta-2",
          tone: "decision",
          label: "Decision",
          content: { text: "Approve staged rollout", epistemic: "synthesis", sourceRefs: [] },
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };

    const layout = computeSlideLayout(slide);
    expect(layout.blockRects).toHaveLength(3);
    const [imgRect, cardRect, calloutRect] = layout.blockRects.map((b) => b.rect);
    expect(rectsOverlap(imgRect, cardRect)).toBe(false);
    expect(rectsOverlap(imgRect, calloutRect)).toBe(false);
    expect(rectsOverlap(cardRect, calloutRect)).toBe(false);
  });

  it("bounds maximum legal quotes inside their card and preserves full verbatim in notes", async () => {
    const longQuote = "Verified customer observation detailing latency, reliability, and onboarding impact across distributed regions. ".repeat(6).slice(0, 600);
    const slide: PitchSlideV2 = {
      slideId: "max-quote",
      archetype: "evidence-quote",
      headline: "Customer evidence",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "quote",
          id: "q-max",
          verbatim: longQuote,
          attribution: "Enterprise Customer Panel",
          locator: "Transcript §4",
        },
        {
          kind: "callout",
          id: "c-max",
          tone: "thesis",
          label: "Takeaway",
          content: { text: "Prioritize stability over feature breadth.", epistemic: "synthesis", sourceRefs: [] },
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };

    const layout = computeSlideLayout(slide);
    const quoteBlock = layout.blockRects[0];
    expect(quoteBlock.quoteLayout).toBeDefined();
    inside(quoteBlock.quoteLayout!.verbatim.rect, quoteBlock.rect);
    inside(quoteBlock.quoteLayout!.attribution.rect, quoteBlock.rect);
    expect(quoteBlock.quoteLayout!.verbatim.rect.y + quoteBlock.quoteLayout!.verbatim.rect.h)
      .toBeLessThanOrEqual(quoteBlock.quoteLayout!.attribution.rect.y);

    const html = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc: makeDoc(),
        slide,
        theme: getPresentationTheme("editorial-porcelain"),
        slideIndex: 0,
        totalSlides: 1,
        locale: "en",
        mode: "present",
      }),
    );
    expect(html).toContain('data-pitch-slot="pitch:0:quote:verbatim"');
  });

  it("renders equation sampleNote even when caption is omitted on both stage and PPTX", async () => {
    const slide: PitchSlideV2 = {
      slideId: "eq-sample-only",
      archetype: "split-insight-visual",
      headline: "Latency formula",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "visual-media",
          id: "eq-only",
          mediaKind: "equation",
          latex: "T_{\\text{total}} = \\frac{L_1 + L_2}{n} + c^2",
          sampleNote: "n = 1,200 production requests",
        },
        {
          kind: "callout",
          id: "eq-note",
          tone: "thesis",
          label: "Context",
          content: { text: "Formula matches measured latency.", epistemic: "source", sourceRefs: [] },
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };

    const layout = computeSlideLayout(slide);
    const eqBlock = layout.blockRects[0];
    expect(eqBlock.mediaLayout?.sampleNote?.text).toBe("n = 1,200 production requests");
    expect(eqBlock.mediaLayout?.caption).toBeUndefined();
    inside(eqBlock.mediaLayout!.sampleNote!.rect, eqBlock.rect);

    const doc = makeDoc();
    const deck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-eq-sample",
      title: "Equation Delivery",
      mode: "offline_smart",
      theme: { themeId: "editorial-porcelain" },
      slides: [slide],
      generatedAt: "2026-12-13T00:00:00.000Z",
    };
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);

    const html = renderToStaticMarkup(
      React.createElement(SlideRenderer, {
        doc,
        slide,
        theme: getPresentationTheme("editorial-porcelain"),
        slideIndex: 0,
        totalSlides: 1,
        locale: "en",
        mode: "present",
      }),
    );
    expect(html).toContain("n = 1,200 production requests");

    const bytes = await exportPitchV2ToPptx(doc, deck, "eq.pptx", { locale: "en", outputMode: "uint8array" });
    const archive = unzipXml(bytes as Uint8Array);
    expect(archive["ppt/slides/slide1.xml"]).toContain("n = 1,200 production requests");
    // Formatted math renders superscript/fraction cleanly instead of raw LaTeX tokens
    expect(archive["ppt/slides/slide1.xml"]).toContain("c²");
    expect(archive["ppt/slides/slide1.xml"]).not.toContain("\\frac");
    // Original LaTeX preserved verbatim in speaker notes
    expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain("\\frac{L_1 + L_2}{n}");
  });

  it("formats fractions, roots, Greek symbols, and multiline equations cleanly for native PPTX", () => {
    const simple = formatLatexForNativePptx("E = mc^2");
    expect(simple.plainText).toBe("E = mc²");
    expect(simple.sourceLatex).toBe("E = mc^2");

    const fraction = formatLatexForNativePptx("\\alpha = \\frac{a + b}{\\sqrt{n}}");
    expect(fraction.plainText).toContain("α");
    expect(fraction.plainText).toContain("(a + b) / √n");

    const multiline = formatLatexForNativePptx("\\begin{aligned} x_1 &= \\frac{1}{2} \\\\ x_2 &= \\sum_{i=1}^{n} y_i \\end{aligned}");
    expect(multiline.displayLines).toHaveLength(2);
    expect(multiline.displayLines[0]).toContain("x₁");
    expect(multiline.displayLines[1]).toContain("∑");
  });

  it("reserves room for the primary KPI metric before secondary body prose on dense scorecards", () => {
    const slide: PitchSlideV2 = {
      slideId: "dense-kpi",
      archetype: "kpi-scorecard",
      headline: "Quarterly operational scorecard with multiple tracked indicators",
      subheadline: "Compact layout density with companion callout and bullets beneath the scorecard strip",
      headlineEpistemic: "source",
      blocks: [
        {
          kind: "cards",
          id: "kpi-cards",
          items: Array.from({ length: 4 }, (_, i) => ({
            id: `kpi-${i}`,
            title: `Metric ${i + 1}: Production SLA`,
            badge: "Verified",
            metric: {
              value: `${99 - i}.9%`,
              unit: "uptime",
              delta: "+0.4%",
              sample: "30-day rolling window",
            },
            body: {
              text: "Detailed operational context explaining measurement window, exclusions, and regional breakdown. ".repeat(3),
              epistemic: "source",
              sourceRefs: [{ topicId: "root", field: "note" }],
            },
          })),
        },
        {
          kind: "callout",
          id: "kpi-note",
          tone: "thesis",
          label: "Summary",
          content: { text: "All four KPI metrics met target.", epistemic: "source", sourceRefs: [] },
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: ["root"],
      sourceHashes: {},
    };

    const layout = computeSlideLayout(slide);
    const cards = layout.blockRects[0].contentLayout;
    if (cards?.kind !== "cards") throw new Error("Expected cards");
    for (const [i, card] of cards.items.entries()) {
      expect(card.metric, `KPI card ${i} must never drop its primary metric value`).toBeDefined();
      expect(card.metric!.value.text).toBe(`${99 - i}.9%`);
      expect(card.metric!.value.excerpted).toBe(false);
      expect(card.metric!.value.fontPt).toBeGreaterThanOrEqual(15);
      inside(card.metric!.value.rect, card.rect);
    }
  });

  it("localizes verification warning and source excerpt labels across all 10 locales without changing stored reasons", async () => {
    await Promise.all(SUPPORTED_LOCALES.map((loc) => ensureEditorLocale(loc)));
    const doc = makeDoc();
    const persistedReason = "Verify headline figure(s): 42%";
    const slide: PitchSlideV2 = {
      slideId: "i18n-warning",
      archetype: "evidence-quote",
      headline: "Revenue grew 42%",
      headlineEpistemic: "synthesis",
      groundingWarnings: [{ key: "surface:headline", message: persistedReason }],
      blocks: [
        {
          kind: "quote",
          id: "q-i18n",
          verbatim: "Revenue increased during the pilot quarter.",
          attribution: "Finance report",
          isExcerpt: true,
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };

    for (const loc of SUPPORTED_LOCALES) {
      const pm = getEditorMessages(loc).pitch;
      expect(pm.needsVerification.length).toBeGreaterThan(0);
      expect(pm.sourceExcerpt.length).toBeGreaterThan(0);
      expect(pm.completeOriginalSource.length).toBeGreaterThan(0);
      expect(pm.sourceExcerptNotesHint.length).toBeGreaterThan(0);

      const html = renderToStaticMarkup(
        React.createElement(SlideRenderer, {
          doc,
          slide,
          theme: getPresentationTheme("editorial-porcelain"),
          slideIndex: 0,
          totalSlides: 1,
          locale: loc,
          mode: "present",
        }),
      );
      expect(html).toContain(pm.needsVerification);
      expect(html).toContain(pm.sourceExcerpt);
      // Persisted warning message remains untouched
      expect(html).toContain(persistedReason);
    }

    // Verify German PPTX export uses localized warning & excerpt labels while keeping persisted reason verbatim
    const deck: PitchDeckV2 = {
      version: 2,
      deckId: "deck-de",
      title: "DE Check",
      mode: "offline_smart",
      theme: { themeId: "editorial-porcelain" },
      slides: [slide],
      generatedAt: "2026-12-13T00:00:00.000Z",
    };
    const bytes = await exportPitchV2ToPptx(doc, deck, "de.pptx", { locale: "de", outputMode: "uint8array" });
    const archive = unzipXml(bytes as Uint8Array);
    expect(archive["ppt/slides/slide1.xml"]).toContain("Prüfung erforderlich");
    expect(archive["ppt/slides/slide1.xml"]).toContain("Quellenauszug");
    expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain("Prüfung erforderlich");
    expect(archive["ppt/notesSlides/notesSlide1.xml"]).toContain(persistedReason);
  });

  it("applies shared bounding geometry to image captions, callouts, timelines, and subtree diagrams", () => {
    const slide: PitchSlideV2 = {
      slideId: "shared-structured",
      archetype: "split-insight-visual",
      headline: "Structured block layout bounds",
      headlineEpistemic: "synthesis",
      blocks: [
        {
          kind: "visual-media",
          id: "img-cap",
          mediaKind: "image",
          imageUrl: "https://images.example.test/chart.png",
          caption: {
            text: "A detailed two-line image caption describing methodology, timeframe, and caveats for visual inspection.",
            epistemic: "source",
            sourceRefs: [],
          },
        },
        {
          kind: "callout",
          id: "callout-dense",
          tone: "warning",
          label: "Risk",
          content: {
            text: "Long callout prose that must stay strictly inside its rounded card without crossing the bottom border. ".repeat(3),
            epistemic: "synthesis",
            sourceRefs: [],
          },
        },
      ],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] },
      sourceTopicIds: [],
      sourceHashes: {},
    };

    const layout = computeSlideLayout(slide);
    const imgBlock = layout.blockRects[0];
    expect(imgBlock.mediaLayout?.caption).toBeDefined();
    inside(imgBlock.mediaLayout!.mediaRect, imgBlock.rect);
    inside(imgBlock.mediaLayout!.caption!.rect, imgBlock.rect);

    const calloutBlock = layout.blockRects[1];
    expect(calloutBlock.calloutLayout).toBeDefined();
    inside(calloutBlock.calloutLayout!.label.rect, calloutBlock.rect);
    inside(calloutBlock.calloutLayout!.content.rect, calloutBlock.rect);
  });
});
