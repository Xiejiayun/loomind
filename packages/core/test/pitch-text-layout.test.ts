import { describe, expect, it } from "vitest";
import {
  computeSlideLayout, fitPitchFooterText, getPresentationTheme, PitchSlideV2Schema,
  type ComputedPitchTextBox, type GroundedText, type PitchRect, type PitchSlideV2, type SlideBlock,
} from "../src/index.js";

const grounded = (text: string): GroundedText => ({ text, epistemic: "source", sourceRefs: [] });
const sourceSlide = (blocks: SlideBlock[], archetype: PitchSlideV2["archetype"] = "structured-list"): PitchSlideV2 => ({
  slideId: "shared-text", archetype, headline: "Synthetic text layout review", headlineEpistemic: "synthesis", blocks,
  speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: [], sourceHashes: {},
});
const list = (text: string): SlideBlock => ({ kind: "bullets", id: "source", items: [{ lead: "Review", detail: grounded(text) }] });

function inside(inner: PitchRect, outer: PitchRect) {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.w).toBeLessThanOrEqual(outer.x + outer.w);
  expect(inner.y + inner.h).toBeLessThanOrEqual(outer.y + outer.h);
}

function checkPlan(box: ComputedPitchTextBox) {
  expect(box.lines).toBeInstanceOf(Array);
  expect(box.lines.length).toBeLessThanOrEqual(box.maxLines);
  expect(box.lines.length * box.lineHeightPx).toBeLessThanOrEqual(box.rect.h);
  expect(box.lines.every(line => !/[\r\n]/u.test(line))).toBe(true);
  if (box.excerpted && box.text) expect(box.lines.filter(line => line.trim()).at(-1)).not.toBe("…");
}

const c00Caption = "This chart is a controlled layout fixture. Confirm actual definitions, collection period and missing values before presentation.";
function chartSlide(caption = c00Caption): PitchSlideV2 {
  const source = sourceSlide([{
    kind: "visual-media", id: "chart", mediaKind: "chart", chartType: "col",
    categories: ["Discovery / 调研", "Planning / 规划", "Pilot / 试点", "Review / 复核", "Delivery / 交付", "Follow-up / 追踪"],
    series: [{ name: "Synthetic baseline", values: [18, 24, 31, 28, 37, 43] }, { name: "Synthetic comparison", values: [21, 28, 25, 34, 39, 47] }],
    unit: "illustrative units", sampleNote: "Synthetic sample only — not product performance data",
    caption: { text: caption, epistemic: "placeholder", sourceRefs: [], groundingWarning: "The illustrated values must not be presented as real measurements." },
  }, { kind: "callout", id: "chart-note", tone: "warning", label: "Interpretation / 解释",
    content: { text: "A controlled review fixture: verify source coverage, delivery ownership and acceptance before presenting a decision. 保留原始资料及限制，确认负责人和验收结果。", epistemic: "synthesis", sourceRefs: [] } }], "split-insight-visual");
  source.variant = "chart-dominant";
  source.headline = "Illustrative chart: distinguish measurements from unverified assumptions";
  source.subheadline = "Synthetic fixture • Values are fabricated only for layout inspection";
  return source;
}

describe("Pitch text line plans and media captions", () => {
  it("reclaims a safely single-line card title's second line for its own body", () => {
    const body = "Review the same implementation boundary and source coverage before delivery. Record the unresolved dependency and acceptance condition. Alpha owns the final review; publish only after the evidence is confirmed.";
    const source = sourceSlide([{ kind: "cards", id: "cards", items: ["Alpha", "Beta"].map(owner => ({
      id: owner, title: `Owner ${owner}`, body: grounded(body.replace("Alpha", owner)),
    })) }], "bento-grid");
    const long = structuredClone(source);
    if (long.blocks[0].kind !== "cards") throw new Error("Expected cards");
    long.blocks[0].items.forEach(item => { item.title = "Implementation ownership and delivery review conditions"; });
    const original = structuredClone(source);
    const shortCards = computeSlideLayout(source).blockRects[0].contentLayout;
    const longCards = computeSlideLayout(long).blockRects[0].contentLayout;
    if (shortCards?.kind !== "cards" || longCards?.kind !== "cards") throw new Error("Expected cards");
    shortCards.items.forEach((card, index) => {
      expect(card.title.rect.h).toBe(card.title.lineHeightPx);
      expect(card.body!.rect.y).toBe(card.title.rect.y + card.title.rect.h + 6);
      expect(card.body!.rect.h - longCards.items[index].body!.rect.h).toBe(card.title.lineHeightPx);
      expect(card.body!.text).toContain(`${index === 0 ? "Alpha" : "Beta"} owns the final review`);
      checkPlan(card.title);
      checkPlan(card.body!);
    });
    expect(source).toEqual(original);
  });

  it("fits original decomposed headers once instead of discarding a suffix at a character cap", () => {
    const source = sourceSlide([list("Keep every source character unchanged.")]);
    source.headline = "Đối chiếu dữ liệu, giữ nguồn, điều chỉnh kết quả và hỗ trợ phê duyệt cuối kỳ: BETA".normalize("NFD");
    source.subheadline = "Check the delivery owner, source limits and approval criteria before accepting the next release and recording the decision: APPROVAL-BETA.";
    expect(source.headline.length).toBeGreaterThan(110);
    expect(source.subheadline.length).toBeGreaterThan(130);
    const original = structuredClone(source);
    for (const theme of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) {
      const layout = computeSlideLayout(source, getPresentationTheme(theme));
      expect(layout.headerLayout.headline.text, JSON.stringify(layout.headerLayout.headline)).toBe(source.headline);
      expect(layout.headerLayout.subheadline!.text).toBe(source.subheadline);
      expect(layout.headerLayout.headline.excerpted).toBe(false);
      expect(layout.headerLayout.subheadline!.excerpted).toBe(false);
      expect(layout.normalizedSlide.speakerNotes.overflowText).toBeUndefined();
      expect(layout.densityTier).toBe("compact"); // Existing header pressure still selects typography.
      expect(layout.bodyRect.y).toBeGreaterThanOrEqual(layout.headerRect.y + layout.headerRect.h + 24);
      inside(layout.headerLayout.headline.rect, layout.headerRect);
      inside(layout.headerLayout.subheadline!.rect, layout.headerRect);
    }
    expect(source).toEqual(original);
  });

  it("uses reclaimed card space to show distinct original owners that a two-line title cannot fit", () => {
    const source = sourceSlide([{ kind: "cards", id: "owners", items: Array.from({ length: 6 }, (_, index) => ({
      id: `owner-${index}`, title: `Owner ${index}`, body: grounded(`Review the source and acceptance date. Confirm the condition before approval. OWNER-${index} owns release.`),
    })) }], "bento-grid");
    const long = structuredClone(source);
    if (long.blocks[0].kind !== "cards") throw new Error("Expected cards");
    long.blocks[0].items.forEach(item => { item.title = "Review ownership and approval"; });
    const shortCards = computeSlideLayout(source).blockRects[0].contentLayout;
    const longCards = computeSlideLayout(long).blockRects[0].contentLayout;
    if (shortCards?.kind !== "cards" || longCards?.kind !== "cards") throw new Error("Expected cards");
    shortCards.items.forEach((card, index) => {
      expect(card.body!.text).toContain(`OWNER-${index} owns release.`);
      expect(card.body!.excerpted).toBe(false);
      expect(card.title.lines).toHaveLength(1);
      expect(longCards.items[index].title.lines).toHaveLength(2);
      expect(longCards.items[index].body!.text).not.toContain(`OWNER-${index} owns release.`);
      expect(longCards.items[index].body!.excerpted).toBe(true);
    });
  });

  it.each(["structured-list", "hero-cover", "section-divider"] as const)("keeps maximum raw %s headers bounded and preserves their source in notes", archetype => {
    const source = sourceSlide([list("Original detail")], archetype);
    source.headline = "WM".repeat(100);
    source.subheadline = "中文".repeat(140);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    for (const theme of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) {
      const layout = computeSlideLayout(source, getPresentationTheme(theme));
      for (const box of [layout.headerLayout.headline, layout.headerLayout.subheadline!]) {
        checkPlan(box);
        inside(box.rect, layout.headerRect);
        expect(box.lines.length).toBeLessThanOrEqual(2);
        expect(box.excerpted).toBe(true);
      }
      expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(source.headline);
      expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(source.subheadline);
    }
  });

  it("keeps a longer decomposed header as an honest excerpt with its original warning and source", () => {
    const source = sourceSlide([list("Keep every source character unchanged.")]);
    source.headline = "Điều chỉnh kế hoạch triển khai để hỗ trợ trách nhiệm, kiểm tra nguồn và phê duyệt: BETA".normalize("NFD");
    source.subheadline = "Review the implementation owner, unresolved source limits, delivery criteria, and approval deadline before presenting the final recommendation: APPROVAL-BETA.";
    source.groundingWarnings = [{ key: "surface:headline", message: "Review the original approval condition." }];
    const original = structuredClone(source);
    const layout = computeSlideLayout(source);
    expect(layout.headerLayout.headline.excerpted).toBe(true);
    expect(layout.headerLayout.subheadline!.excerpted).toBe(true);
    for (const [box, raw] of [[layout.headerLayout.headline, source.headline], [layout.headerLayout.subheadline!, source.subheadline]] as const) {
      checkPlan(box);
      expect(raw.startsWith(box.text.slice(0, -1))).toBe(true);
      expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(raw);
    }
    expect(layout.normalizedSlide.groundingWarnings).toContainEqual(source.groundingWarnings[0]);
    expect(source).toEqual(original);
  });

  it("separates author blank lines and semantic text from grapheme-safe display wrapping", () => {
    const text = "First authored line\n\nSecond authored line\n" + "e\u0301👨‍👩‍👧‍👦中文/https://example.test/path ".repeat(7);
    const source = sourceSlide([list(text)]);
    const original = structuredClone(source);
    const content = computeSlideLayout(source).blockRects[0].contentLayout;
    if (content?.kind !== "bullets") throw new Error("Expected bullets");
    const box = content.items[0].detail!;
    checkPlan(box);
    expect(box.lines.slice(0, 3)).toEqual(["First authored line", "", "Second authored line"]);
    expect(box.text).toBe(text.trim());
    expect(box.excerpted).toBe(false);
    expect(box.lines.join("\n")).not.toBe(box.text);
    const sourceGraphemes = new Set([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(part => part.segment));
    for (const line of box.lines) for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)) {
      expect(sourceGraphemes.has(part.segment), `Unexpected grapheme ${JSON.stringify(part.segment)}`).toBe(true);
    }
    expect(source).toEqual(original);
  });

  it("keeps source letters beside the excerpt ellipsis with room for native 2pt right insets", () => {
    const text = "WMWMWM".repeat(30);
    const source = sourceSlide([{ kind: "cards", id: "cards", items: [0, 1].map(index => ({
      id: `card-${index}`, title: "Synthetic image and text boundary", imageUrl: `https://pitch-image.test/${index}.png`,
      body: { text: `${text}\nhttps://example.test/ordinary-delivery-review/source-evidence/acceptance-criteria-and-dependencies\n保留原始资料及限制。`, epistemic: "synthesis", sourceRefs: [] },
    })) }], "bento-grid");
    const layout = computeSlideLayout(source);
    const cards = layout.blockRects[0].contentLayout;
    if (cards?.kind !== "cards") throw new Error("Expected cards");
    for (const card of cards.items) {
      const box = card.body!;
      checkPlan(box);
      expect(box.excerpted).toBe(true);
      expect(box.lines.at(-1)).toMatch(/[WM]…$/u);
      // Independent recorded Chromium advances at 25px; no product width helper as oracle.
      for (const line of box.lines) {
        const width = [...line].reduce((sum, char) => sum + ({ W: 25.439, M: 24.426, "…": 20.337 }[char] ?? 25), 0) * (box.fontPt * 120 / 72) / 25;
        expect(width).toBeLessThanOrEqual(box.rect.w - 2 * 120 / 72);
      }
    }
    const footer = fitPitchFooterText("Review the complete original evidence before approval.", layout);
    checkPlan(footer);
    expect(footer.lines).toEqual([footer.text]);
  });

  it("preserves CRLF author breaks and never splits joined emoji or combining marks in a dense excerpt", () => {
    const authorText = "First authored line\r\n\r\nSecond authored line";
    const authorContent = computeSlideLayout(sourceSlide([list(authorText)])).blockRects[0].contentLayout;
    if (authorContent?.kind !== "bullets") throw new Error("Expected bullets");
    const authorBox = authorContent.items[0].detail!;
    expect(authorBox.text).toBe(authorText);
    expect(authorBox.lines).toEqual(["First authored line", "", "Second authored line"]);
    expect(authorBox.excerpted).toBe(false);

    const text = "e\u0301👨‍👩‍👧‍👦".repeat(35);
    const source = sourceSlide([{ kind: "table", id: "grapheme-table", columns: ["Source", "Context"],
      rows: Array.from({ length: 6 }, () => ({ cells: [grounded(text), grounded(text)] })) }], "comparison-matrix");
    const layout = computeSlideLayout(source);
    const table = layout.blockRects[0].contentLayout;
    if (table?.kind !== "table") throw new Error("Expected table");
    for (const row of table.rows) for (const { text: box } of row.cells) {
      checkPlan(box);
      expect(box.excerpted).toBe(true);
      for (const line of box.lines) for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(line)) {
        expect(["e\u0301", "👨‍👩‍👧‍👦", "…"]).toContain(segment);
      }
    }
    expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(text);
  });

  it("returns an empty disclosed excerpt when a slot cannot fit a source grapheme plus ellipsis", () => {
    const layout = computeSlideLayout(sourceSlide([list("Review original detail")]));
    const rect = { ...layout.footerTextRect, w: 1, wIn: 1 / 120 };
    const box = fitPitchFooterText("👨‍👩‍👧‍👦", { ...layout, footerTextRect: rect });
    expect(box.text).toBe("");
    expect(box.lines).toEqual([]);
    expect(box.excerpted).toBe(true);
  });

  it("allocates the unchanged C00 caption complete safe lines inside the chart card", () => {
    const source = chartSlide();
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    for (const theme of ["editorial-porcelain", "midnight-tech"] as const) {
      const layout = computeSlideLayout(source, getPresentationTheme(theme));
      const block = layout.blockRects[0];
      expect(block.mediaLayout).toBeDefined();
      const media = block.mediaLayout!;
      expect(media.caption!.text).toBe(c00Caption);
      expect(media.caption!.excerpted).toBe(false);
      expect(media.caption!.lines, JSON.stringify(media.caption)).toHaveLength(3);
      expect(media.caption!.fontPt).toBe(12);
      expect(media.sampleNote).toBeUndefined(); // Chart owns its own sample note.
      expect(media.mediaRect).toMatchObject({ x: 664, y: 308, w: 840, h: 339 });
      expect(media.caption!.rect).toMatchObject({ x: 664, y: 657, w: 840, h: 87 });
      expect(media.evidenceRect).toMatchObject({ x: 664, y: 748, w: 840, h: 26 });
      checkPlan(media.caption!);
      inside(media.mediaRect, block.rect);
      inside(media.caption!.rect, block.rect);
      inside(media.evidenceRect!, block.rect);
      expect(media.mediaRect.y + media.mediaRect.h + 10).toBeLessThanOrEqual(media.caption!.rect.y);
      expect(media.caption!.rect.y + media.caption!.rect.h + 4).toBeLessThanOrEqual(media.evidenceRect!.y);
      expect(layout.normalizedSlide.blocks[0]).toEqual(source.blocks[0]);
    }
    expect(source).toEqual(original);
  });

  it("discloses a maximum caption excerpt while retaining numeric data, evidence and complete source", () => {
    const prefix = "Synthetic caption: preserve the condition and the source. 保留条件与来源。\n";
    const caption = prefix.repeat(12).slice(0, 600 - "END-MAX-CAPTION".length) + "END-MAX-CAPTION";
    const source = chartSlide(caption);
    const original = structuredClone(source);
    const layout = computeSlideLayout(source);
    const block = layout.blockRects[0];
    expect(block.mediaLayout).toBeDefined();
    const media = block.mediaLayout!;
    expect(media.caption!.excerpted).toBe(true);
    checkPlan(media.caption!);
    expect(block.excerptCueRect).toBeDefined();
    expect(media.evidenceRect!.y + media.evidenceRect!.h).toBeLessThan(block.excerptCueRect!.y);
    expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(caption);
    expect(layout.normalizedSlide.speakerNotes.overflowText).toContain("The illustrated values must not be presented as real measurements.");
    expect(layout.normalizedSlide.blocks[0]).toEqual(source.blocks[0]);
    expect(source).toEqual(original);
  });

  it("reserves independent equation caption, sample and evidence slots without duplicating chart notes", () => {
    const source = sourceSlide([{ kind: "visual-media", id: "equation", mediaKind: "equation", latex: "E = mc^2",
      caption: { ...grounded("Synthetic equation caption"), sourceRefs: [{ topicId: "source", field: "note", locator: "Equation 1" }] },
      sampleNote: "Synthetic sample only; verify the assumptions before use.",
    }]);
    const original = structuredClone(source);
    const layout = computeSlideLayout(source);
    const block = layout.blockRects[0];
    expect(block.mediaLayout).toBeDefined();
    const media = block.mediaLayout!;
    expect(media.caption!.text).toBe("Synthetic equation caption");
    expect(media.sampleNote!.text).toBe("Synthetic sample only; verify the assumptions before use.");
    for (const box of [media.caption!, media.sampleNote!]) { checkPlan(box); inside(box.rect, block.rect); }
    expect(media.caption!.rect.y + media.caption!.rect.h).toBeLessThan(media.sampleNote!.rect.y);
    expect(media.sampleNote!.rect.y + media.sampleNote!.rect.h).toBeLessThan(media.evidenceRect!.y);
    expect(source).toEqual(original);
  });

  it("preserves equation sample overflow, citation context and duplicate block ordinals at the notes limit", () => {
    const sampleNote = "Synthetic sample with an unresolved approval condition. ".repeat(3).slice(0, 144) + "END-EQ-SAMPLE";
    const caption = "Verify the original equation and its assumptions. ".repeat(12);
    const equation: SlideBlock = { kind: "visual-media", id: "duplicate", mediaKind: "equation", latex: "E = mc^2", sampleNote,
      caption: { text: caption, epistemic: "placeholder", sourceRefs: [{ topicId: "source", field: "citation", citationId: "equation-study", locator: "Equation 1" }],
        groundingWarning: "Check the original assumptions.", placeholderPrompt: "Verify the source equation." } };
    const source = sourceSlide([equation, { ...equation, caption: grounded("Second original equation") },
      { kind: "visual-media", id: "duplicate", mediaKind: "image", imageUrl: "https://pitch-image.test/available.png" }]);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const original = structuredClone(source);
    const layout = computeSlideLayout(source);
    expect(layout.blockRects.map(block => block.sourceIndex)).toEqual([0, 1, 2]);
    expect(layout.blockRects[2].mediaLayout).toBeUndefined();
    expect(layout.blockRects[0].mediaLayout!.caption!.excerpted).toBe(true);
    expect(layout.blockRects[0].mediaLayout!.sampleNote!.excerpted).toBe(true);
    expect(layout.blockRects[1].mediaLayout!.caption!.text).toBe("Second original equation");
    for (const block of layout.blockRects.slice(0, 2)) {
      const media = block.mediaLayout!;
      inside(media.mediaRect, block.rect);
      for (const box of [media.caption!, media.sampleNote!]) { checkPlan(box); inside(box.rect, block.rect); }
      expect(media.caption!.rect.y + media.caption!.rect.h).toBeLessThan(media.sampleNote!.rect.y);
    }
    for (const text of [caption, sampleNote, "equation-study", "Equation 1", "Check the original assumptions.", "E = mc^2"]) {
      expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(text);
    }
    expect(source).toEqual(original);
    source.speakerNotes.overflowText = "x".repeat(2400);
    const limited = computeSlideLayout(source);
    expect(limited.notesTruncated).toBe(true);
    expect(limited.normalizedSlide.speakerNotes.overflowText!.length).toBeLessThanOrEqual(2400);
    expect(limited.normalizedSlide.speakerNotes.overflowText).toContain("Some detail exceeds the notes limit");
    expect(source.blocks).toEqual(original.blocks);
  });
  it.each(["source", "synthesis"] as const)("keeps ordinary %s media and annotation geometry unchanged", epistemic => {
    const caption = "A short equation caption.";
    const source = sourceSlide([{ kind: "visual-media", id: "normal-equation", mediaKind: "equation", latex: "E = mc^2",
      caption: { text: caption, epistemic, sourceRefs: [] },
    }]);
    const original = structuredClone(source);
    const layout = computeSlideLayout(source), block = layout.blockRects[0], media = block.mediaLayout!;
    expect(media.mediaRect).toMatchObject({ x: 96, y: 181, w: 1408, h: epistemic === "source" ? 554 : 524 });
    expect(media.caption!.rect).toMatchObject({ x: 96, y: epistemic === "source" ? 745 : 715, w: 1408, h: 29 });
    expect(media.caption!.text).toBe(caption);
    expect(media.caption!.lines).toEqual([caption]);
    expect(media.caption!.excerpted).toBe(false);
    if (epistemic === "synthesis") expect(media.evidenceRect).toMatchObject({ x: 96, y: 748, w: 1408, h: 26 });
    else expect(media.evidenceRect).toBeUndefined();
    expect(block.excerptCueRect).toBeUndefined();
    expect(layout.normalizedSlide.speakerNotes.overflowText).toBeUndefined();
    expect(source).toEqual(original);
  });

  it.each(["source", "synthesis", "reference"] as const)("keeps a short %s hero caption before reserving preferred media height", evidence => {
    const caption = "A short equation caption.";
    const source = sourceSlide([{ kind: "visual-media", id: "short-hero-equation", mediaKind: "equation", latex: "E = mc^2",
      caption: { text: caption, epistemic: evidence === "synthesis" ? "synthesis" : "source",
        sourceRefs: evidence === "reference" ? [{ topicId: "original-source", field: "note", locator: "Equation 1" }] : [] },
    }], "hero-cover");
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    for (const skin of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) {
      const layout = computeSlideLayout(source, getPresentationTheme(skin));
      const block = layout.blockRects[0], media = block.mediaLayout!;
      expect(media.caption!.text).toBe(caption);
      expect(media.caption!.lines).toEqual([caption]);
      expect(media.caption!.excerpted).toBe(false);
      expect(media.caption!.fontPt).toBe(12);
      expect(media.mediaRect.h).toBe(evidence === "source" ? 97 : 67);
      expect(media.mediaRect.y - block.rect.y).toBe(20);
      expect(media.mediaRect.y + media.mediaRect.h + 10).toBe(media.caption!.rect.y);
      expect(block.excerptCueRect).toBeUndefined();
      expect(layout.normalizedSlide.speakerNotes.overflowText).toBeUndefined();
      checkPlan(media.caption!);
      inside(media.mediaRect, block.rect);
      inside(media.caption!.rect, block.rect);
      if (media.evidenceRect) {
        inside(media.evidenceRect, block.rect);
        expect(media.caption!.rect.y + media.caption!.rect.h + 4).toBe(media.evidenceRect.y);
      }
    }
    expect(source).toEqual(original);
  });

  it.each(["source", "synthesis", "reference"] as const)("retains a bounded %s hero caption excerpt after reserving its cue", evidence => {
    const caption = "WM".repeat(300);
    const source = sourceSlide([{ kind: "visual-media", id: "long-hero-equation", mediaKind: "equation", latex: "E = mc^2",
      caption: { text: caption, epistemic: evidence === "synthesis" ? "synthesis" : "source",
        sourceRefs: evidence === "reference" ? [{ topicId: "original-source", field: "note", locator: "Equation 1" }] : [] },
    }], "hero-cover");
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    for (const skin of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) {
      const layout = computeSlideLayout(source, getPresentationTheme(skin));
      const block = layout.blockRects[0], media = block.mediaLayout!;
      expect(media.caption!.excerpted).toBe(true);
      expect(media.caption!.lines).toHaveLength(1);
      expect(media.caption!.text).toMatch(/[WM]…$/u);
      expect(media.caption!.fontPt).toBe(12);
      expect(media.mediaRect.h).toBeGreaterThanOrEqual(48);
      expect(media.mediaRect.h).toBe(evidence === "source" ? 63 : 49);
      expect(media.mediaRect.y - block.rect.y).toBe(evidence === "source" ? 20 : 12);
      expect(media.mediaRect.y + media.mediaRect.h + 10).toBe(media.caption!.rect.y);
      expect(block.excerptCueRect).toBeDefined();
      if (evidence === "source") expect(media.evidenceRect).toBeUndefined();
      else {
        expect(media.evidenceRect!.h).toBe(26);
        expect(media.caption!.rect.y + media.caption!.rect.h + 4).toBe(media.evidenceRect!.y);
        inside(media.evidenceRect!, block.rect);
      }
      expect((media.evidenceRect ?? media.caption!.rect).y + (media.evidenceRect ?? media.caption!.rect).h).toBeLessThan(block.excerptCueRect!.y);
      expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(caption);
      if (evidence === "reference") expect(layout.normalizedSlide.speakerNotes.overflowText).toContain("Equation 1");
      expect(layout.normalizedSlide.blocks[0]).toEqual(source.blocks[0]);
      checkPlan(media.caption!);
      inside(media.mediaRect, block.rect);
      inside(media.caption!.rect, block.rect);
      inside(block.excerptCueRect!, block.rect);
    }
    expect(source).toEqual(original);
  });

  it("reclaims equation padding to retain complete caption, sample and evidence beside 48px media", () => {
    const caption = "A short equation caption.", sampleNote = "Verify the assumptions.";
    const source = sourceSlide([{ kind: "visual-media", id: "short-two-annotations", mediaKind: "equation", latex: "E = mc^2",
      caption: { ...grounded(caption), epistemic: "synthesis" }, sampleNote,
    }], "hero-cover");
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    for (const skin of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) {
      const layout = computeSlideLayout(source, getPresentationTheme(skin));
      const block = layout.blockRects[0], media = block.mediaLayout!;
      expect(media.mediaRect.h).toBe(48);
      expect(media.mediaRect.y - block.rect.y).toBe(13);
      for (const [box, text] of [[media.caption!, caption], [media.sampleNote!, sampleNote]] as const) {
        expect(box.text).toBe(text);
        expect(box.lines).toEqual([text]);
        expect(box.excerpted).toBe(false);
        expect(box.fontPt).toBe(12);
        checkPlan(box);
        inside(box.rect, block.rect);
      }
      expect(media.mediaRect.y + media.mediaRect.h + 10).toBe(media.caption!.rect.y);
      expect(media.caption!.rect.y + media.caption!.rect.h + 4).toBe(media.sampleNote!.rect.y);
      expect(media.sampleNote!.rect.y + media.sampleNote!.rect.h + 4).toBe(media.evidenceRect!.y);
      inside(media.mediaRect, block.rect);
      inside(media.evidenceRect!, block.rect);
      expect(block.excerptCueRect).toBeUndefined();
      expect(layout.normalizedSlide.speakerNotes.overflowText).toBeUndefined();
      expect(layout.normalizedSlide.blocks[0]).toEqual(source.blocks[0]);
    }
    expect(source).toEqual(original);
  });

  it("keeps short hero charts at their existing padding and media floor", () => {
    for (const caption of ["A short chart caption.", "WM".repeat(300)]) {
      const source = sourceSlide([{ kind: "visual-media", id: "short-hero-chart", mediaKind: "chart", chartType: "col",
        categories: ["Synthetic"], series: [{ name: "Illustrative", values: [1] }],
        caption: { ...grounded(caption), epistemic: "synthesis" },
      }], "hero-cover");
      const original = structuredClone(source);
      expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
      const layout = computeSlideLayout(source), block = layout.blockRects[0], media = block.mediaLayout!;
      const longCaption = caption.length === 600;
      expect(media.mediaRect.y - block.rect.y).toBe(20);
      expect(media.mediaRect.h).toBe(longCaption ? 33 : 67);
      expect(media.caption!.lines).toHaveLength(1);
      expect(media.caption!.excerpted).toBe(longCaption);
      expect(media.caption!.fontPt).toBe(12);
      expect(Boolean(block.excerptCueRect)).toBe(longCaption);
      checkPlan(media.caption!);
      inside(media.mediaRect, block.rect);
      inside(media.caption!.rect, block.rect);
      inside(media.evidenceRect!, block.rect);
      expect(layout.normalizedSlide.blocks[0]).toEqual(source.blocks[0]);
      expect(source).toEqual(original);
    }
  });

  it("keeps the media floor and discloses two annotations that cannot both fit after the cue", () => {
    const caption = "WM".repeat(300), sampleNote = "WM".repeat(80);
    const source = sourceSlide([{ kind: "visual-media", id: "small-two-annotations", mediaKind: "equation", latex: "E = mc^2",
      caption: { ...grounded(caption), epistemic: "synthesis" }, sampleNote,
    }], "hero-cover");
    const original = structuredClone(source);
    expect(PitchSlideV2Schema.safeParse(source).success).toBe(true);
    const layout = computeSlideLayout(source), block = layout.blockRects[0], media = block.mediaLayout!;
    expect(media.mediaRect.h).toBeGreaterThanOrEqual(48);
    expect(media.caption!.excerpted).toBe(true);
    expect(media.sampleNote!.excerpted).toBe(true);
    expect(block.excerptCueRect).toBeDefined();
    for (const box of [media.caption!, media.sampleNote!]) { checkPlan(box); inside(box.rect, block.rect); }
    expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(caption);
    expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(sampleNote);
    expect(source).toEqual(original);
  });
});
