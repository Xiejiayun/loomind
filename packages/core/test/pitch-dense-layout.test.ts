import { describe, expect, it } from "vitest";
import {
  computeSlideLayout, fitPitchFooterText, getPresentationTheme, HeadlessTextMeasurer, PitchSlideV2Schema,
  type ComputedDenseContent, type ComputedPitchTextBox, type GroundedText,
  type PitchRect, type PitchSlideV2, type SlideBlock,
} from "../src/index.js";

const grounded = (text: string): GroundedText => ({ text, epistemic: "source", sourceRefs: [{ topicId: "source", field: "note" }] });
const slide = (block: SlideBlock, archetype: PitchSlideV2["archetype"] = "structured-list"): PitchSlideV2 => ({
  slideId: "dense", archetype, headline: "Evidence supports a focused delivery review", headlineEpistemic: "synthesis",
  blocks: [block], speakerNotes: { talkingPoints: ["Preserve the authored talking point."], caveatsAndSources: [] },
  sourceTopicIds: ["source"], sourceHashes: {},
});

function inside(child: PitchRect, parent: PitchRect) {
  expect(child.x).toBeGreaterThanOrEqual(parent.x - 1);
  expect(child.y).toBeGreaterThanOrEqual(parent.y - 1);
  expect(child.w).toBeGreaterThan(0);
  expect(child.h).toBeGreaterThan(0);
  expect(child.x + child.w).toBeLessThanOrEqual(parent.x + parent.w + 1);
  expect(child.y + child.h).toBeLessThanOrEqual(parent.y + parent.h + 1);
}

function textBoxes(content: ComputedDenseContent): ComputedPitchTextBox[] {
  switch (content.kind) {
    case "bullets": return content.items.flatMap(item => [item.lead, item.detail, item.badge].filter((box): box is ComputedPitchTextBox => Boolean(box)));
    case "table": return [...content.columns.map(column => column.header), ...content.rows.flatMap(row => row.cells.map(cell => cell.text))];
    case "cards": return content.items.flatMap(item => [item.title, item.body, item.badge,
      item.metric?.value, item.metric?.unit, item.metric?.delta, item.metric?.sample].filter((box): box is ComputedPitchTextBox => Boolean(box)));
  }
}

function checkGeometry(source: PitchSlideV2) {
  const original = structuredClone(source);
  const result = computeSlideLayout(source);
  expect(source).toEqual(original);
  expect(computeSlideLayout(source)).toEqual(result);
  expect(PitchSlideV2Schema.safeParse(result.normalizedSlide).success).toBe(true);
  const layout = result.blockRects[0];
  const content = layout.contentLayout!;
  expect(content).toBeDefined();
  const rects = content.kind === "table" ? content.rows.map(row => row.rect) : content.items.map(item => item.rect);
  expect(rects.length).toBeGreaterThan(0);
  for (const rect of rects) {
    inside(rect, layout.rect);
    if (layout.excerptCueRect) expect(rect.y + rect.h).toBeLessThanOrEqual(layout.excerptCueRect.y - 4);
  }
  const measurer = new HeadlessTextMeasurer();
  for (const box of textBoxes(content)) {
    inside(box.rect, layout.rect);
    expect(box.lines).toBeInstanceOf(Array);
    expect(box.lines.length).toBeLessThanOrEqual(box.maxLines);
    expect(box.lines.length * box.lineHeightPx).toBeLessThanOrEqual(box.rect.h);
    expect(box.fontPt).toBeGreaterThanOrEqual(11);
    if (box.text) {
      expect(box.maxLines).toBeGreaterThan(0);
      expect(box.lineHeightPx * box.maxLines).toBeLessThanOrEqual(box.rect.h);
      expect(measurer.measurePlainText(box.text, { fontSize: box.fontPt * 120 / 72,
        fontWeight: box.fontWeight, maxWidth: box.rect.w * 0.9 }).lines.length).toBeLessThanOrEqual(box.maxLines);
    }
  }
  return { result, layout, content };
}

// Recorded Chromium canvas advances at 25px using the stage's Inter/PingFang/
// Microsoft YaHei fallback stack. These are independent of the layout estimate.
function renderedReferenceLines(box: ComputedPitchTextBox): number {
  const normal: Record<string, number> = { W: 25.439, M: 24.426, w: 19.739, m: 23.425, "@": 25.781, "%": 22.241, "…": 20.337 };
  const bold: Record<string, number> = { ...normal, W: 26.904, M: 25.708, "@": 25.745, "…": 24.072 };
  const advances = box.fontWeight >= 600 ? bold : normal;
  let lines = 1;
  let width = 0;
  for (const char of box.text) {
    if (char === "\n") { lines++; width = 0; continue; }
    const advance = (advances[char] ?? 25) * (box.fontPt * 120 / 72) / 25;
    if (width > 0 && width + advance > box.rect.w) { lines++; width = 0; }
    width += advance;
  }
  return lines;
}

describe("shared dense Pitch content layout", () => {
  it("fits footer text in one shared line while reserving evidence, warning and counter regions", () => {
    for (const archetype of ["structured-list", "hero-cover", "section-divider"] as const) {
      const source = slide({ kind: "bullets", id: "body", items: [{ lead: "Review the source" }] }, archetype);
      const fullFooter = "WMWM中文".repeat(30) + "\nKeep the complete original footer in notes.";
      source.footerTakeaway = { ...grounded(fullFooter), epistemic: "placeholder", placeholderPrompt: "Verify the original observation" };
      const original = structuredClone(source);
      const layout = computeSlideLayout(source, getPresentationTheme("editorial-porcelain"));
      const text = layout.footerTakeaway!;
      expect(text.maxLines).toBe(1);
      expect(text.excerpted).toBe(true);
      expect(renderedReferenceLines(text)).toBe(1);
      inside(text.rect, layout.footerTextRect);
      inside(layout.footerCounterTextRect, layout.footerCounterRect);
      expect(text.rect.x + text.rect.w).toBeLessThan(layout.footerEvidenceRect!.x);
      expect(layout.footerEvidenceRect!.x + layout.footerEvidenceRect!.w).toBeLessThan(layout.footerWarningRect!.x);
      expect(layout.footerWarningRect!.x + layout.footerWarningRect!.w).toBeLessThan(layout.footerCounterTextRect.x);
      expect(layout.normalizedSlide.speakerNotes.overflowText).toContain(fullFooter);
      expect(source).toEqual(original);
      const fallbackLayout = computeSlideLayout({ ...source, footerTakeaway: undefined });
      const fallback = fitPitchFooterText("WM中文".repeat(80), fallbackLayout);
      expect(fallback.maxLines).toBe(1);
      expect(renderedReferenceLines(fallback)).toBe(1);
      expect(fallbackLayout.footerTakeaway).toBeUndefined();
    }
  });

  it("fits wide Latin and CJK/newline table excerpts above evidence using actual fallback-font advances", () => {
    const samples = ["WM".repeat(90), "WMwm@%".repeat(30), "中文".repeat(24) + "\n\n" + "中文".repeat(50)];
    for (const theme of ["editorial-porcelain", "midnight-tech"] as const) for (const text of samples) {
      const source = slide({ kind: "table", id: "wide-glyphs", columns: ["Source", "Evidence"],
        rows: Array.from({ length: 3 }, () => ({ cells: [grounded(text), grounded(text)] })) }, "comparison-matrix");
      const original = structuredClone(source);
      const result = computeSlideLayout(source, getPresentationTheme(theme));
      const table = result.blockRects[0].contentLayout;
      if (table?.kind !== "table") throw new Error("Expected table");
      for (const row of table.rows) for (const cell of row.cells) {
        expect(cell.text.excerpted).toBe(true);
        expect(cell.text.text.endsWith("…")).toBe(true);
        expect(renderedReferenceLines(cell.text)).toBeLessThanOrEqual(cell.text.maxLines);
        expect(cell.text.rect.y + renderedReferenceLines(cell.text) * cell.text.lineHeightPx).toBeLessThan(cell.evidenceRect!.y);
      }
      expect(result.normalizedSlide.speakerNotes.overflowText).toContain(text);
      expect(source).toEqual(original);
    }
  });

  it("uses the same conservative wide-glyph fitting for header and complete metric groups", () => {
    const source = slide({ kind: "cards", id: "wide-metric", items: [{ id: "wide-card", title: "Confirmed observation",
      body: grounded("The complete original context remains available."), metric: { value: "WM".repeat(12), unit: "中文中文" } }] }, "kpi-scorecard");
    source.headline = "WM".repeat(48);
    source.subheadline = "中文".repeat(24) + "\n" + "WM".repeat(30);
    const result = computeSlideLayout(source, getPresentationTheme("midnight-tech"));
    for (const box of [result.headerLayout.headline, result.headerLayout.subheadline!]) {
      expect(renderedReferenceLines(box)).toBeLessThanOrEqual(box.maxLines);
    }
    const cards = result.blockRects[0].contentLayout;
    if (cards?.kind !== "cards") throw new Error("Expected cards");
    const metric = cards.items[0].metric;
    expect(metric?.value.text).toBe("WM".repeat(12));
    for (const box of [metric!.value, metric!.unit!]) {
      expect(box.excerpted).toBe(false);
      expect(box.lines.length * box.lineHeightPx).toBeLessThanOrEqual(box.rect.h);
      expect(renderedReferenceLines(box)).toBeLessThanOrEqual(box.maxLines);
    }
  });

  it("keeps two-line headlines and subtitles in separate shared boxes for every header skin", () => {
    for (const archetype of ["structured-list", "hero-cover", "section-divider"] as const) {
      for (const theme of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) {
        const source = slide({ kind: "bullets", id: "body", items: [{ lead: "Delivery action", detail: grounded("Review the supporting observation.") }] }, archetype);
        source.eyebrow = "Quarterly delivery review";
        source.headline = "Retain the complete observation and explain the evidence needed before the delivery decision can be accepted";
        source.subheadline = "Show the owners and next steps while keeping the original source material available for detailed review.";
        const original = structuredClone(source);
        const result = computeSlideLayout(source, getPresentationTheme(theme));
        expect(source).toEqual(original);
        const { eyebrow, headline, subheadline } = result.headerLayout;
        expect(headline.maxLines).toBeGreaterThan(0);
        expect(subheadline!.text).not.toBe("");
        for (const box of [eyebrow!, headline, subheadline!]) {
          inside(box.rect, result.headerRect);
          expect(box.lineHeightPx * box.maxLines).toBeLessThanOrEqual(box.rect.h);
        }
        expect(eyebrow!.rect.y + eyebrow!.rect.h).toBeLessThan(headline.rect.y);
        expect(headline.rect.y + headline.rect.h).toBeLessThan(subheadline!.rect.y);
        if (archetype === "structured-list") {
          expect(headline.maxLines).toBe(2);
          expect(result.bodyRect.y).toBeGreaterThanOrEqual(result.headerRect.y + result.headerRect.h + 24);
          expect(result.bodyRect.y + result.bodyRect.h).toBeLessThan(result.footerRect.y);
        }
      }
    }
  });

  it("keeps list items in source order inside complete rows and preserves full excerpt detail in notes", () => {
    const source = slide({ kind: "bullets", id: "list", items: Array.from({ length: 6 }, (_, index) => ({
      lead: `Point ${index + 1}: Review the evidence before making the delivery decision.`,
      detail: grounded(`Full detail for point ${index + 1}: ` + "Trace the observations to their original source and record the remaining uncertainty. ".repeat(2)),
    })) });
    const { result, layout, content } = checkGeometry(source);
    if (content.kind !== "bullets" || source.blocks[0].kind !== "bullets") throw new Error("Expected bullets");
    expect(content.items.map(item => item.sourceIndex)).toEqual(content.items.map((_, index) => index));
    expect(content.omittedSourceIndices).toContain(5);
    expect(layout.excerptCueRect).toBeDefined();
    for (const item of content.items) {
      expect(item.detail!.fontPt).toBeGreaterThanOrEqual(15);
      inside(item.lead.rect, item.rect);
      inside(item.detail!.rect, item.rect);
      expect(item.detail!.rect.y + item.detail!.rect.h).toBeLessThanOrEqual(item.evidenceRect!.y);
    }
    const notes = result.normalizedSlide.speakerNotes.overflowText!;
    expect(notes).toContain(source.blocks[0].items[0].detail!.text);
    expect(notes.indexOf("Point 1:")).toBeLessThan(notes.indexOf("Point 2:"));
    expect(notes.match(/Full detail for point 1:/g)).toHaveLength(1);
    expect(source.speakerNotes.talkingPoints).toEqual(["Preserve the authored talking point."]);
  });

  it("shares table headers, row heights, source cells and a separate delete-control region", () => {
    const source = slide({ kind: "table", id: "table", columns: ["Option", "Evidence", "Owner"], rows: Array.from({ length: 8 }, (_, index) => ({
      highlight: index === 1,
      cells: [grounded(`Option ${index + 1}`), grounded("Confirm all observations and record the complete rationale before accepting this option."), grounded("Accountable review owner")],
    })) }, "comparison-matrix");
    const { layout, content } = checkGeometry(source);
    if (content.kind !== "table") throw new Error("Expected table");
    expect(content.omittedSourceRowIndices).toContain(7);
    expect(content.columns.map(column => column.sourceIndex)).toEqual([0, 1, 2]);
    expect(content.rows[0].rect.y).toBe(content.headerRect.y + content.headerRect.h);
    for (const row of content.rows) {
      expect(row.cells.map(cell => cell.sourceColumnIndex)).toEqual([0, 1, 2]);
      for (const cell of row.cells) {
        inside(cell.text.rect, cell.cellRect);
        expect(cell.text.fontPt).toBeGreaterThanOrEqual(15);
      }
      const last = row.cells.at(-1)!;
      expect(last.text.rect.x + last.text.rect.w).toBeLessThan(row.controlsRect!.x);
    }
    inside(content.headerRect, layout.rect);
  });

  it("partitions table rows without pixel or native-inch cumulative drift", () => {
    for (const skin of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) for (const rowCount of [3, 5, 7]) {
      const source = slide({ kind: "table", id: "row-grid", columns: ["Source", "Evidence"],
        rows: Array.from({ length: rowCount }, (_, index) => ({ cells: [grounded(`Owner ${index}`), grounded("WM".repeat(90))] })) }, "comparison-matrix");
      const original = structuredClone(source);
      const result = computeSlideLayout(source, getPresentationTheme(skin));
      const block = result.blockRects[0];
      const content = block.contentLayout;
      if (content?.kind !== "table") throw new Error("Expected table");
      let nextY = content.headerRect.y + content.headerRect.h;
      let nextYIn = content.headerRect.yIn + content.headerRect.hIn;
      for (const row of content.rows) {
        // A native table positions each row by summing prior heights; HTML uses its absolute top.
        expect(row.rect.y, `${skin}/${rowCount}/row ${row.sourceIndex}`).toBe(nextY);
        expect(row.rect.yIn).toBeCloseTo(nextYIn, 9);
        nextY += row.rect.h;
        nextYIn += row.rect.hIn;
        for (const cell of row.cells) {
          expect(cell.cellRect.y).toBe(row.rect.y);
          expect(cell.cellRect.h).toBe(row.rect.h);
          expect(cell.cellRect.yIn).toBe(row.rect.yIn);
          expect(cell.cellRect.hIn).toBe(row.rect.hIn);
        }
      }
      expect(nextY).toBe(block.excerptCueRect ? block.excerptCueRect.y - 6 : block.rect.y + block.rect.h);
      expect(source).toEqual(original);
    }
  });

  it("partitions table columns into the complete shared width in pixels and native inches", () => {
    for (const skin of ["editorial-porcelain", "executive-slate", "midnight-tech"] as const) for (const columnCount of [2, 3, 4]) {
      const source = slide({ kind: "table", id: "column-grid", columns: Array.from({ length: columnCount }, (_, index) => `Column ${index}`),
        rows: [{ cells: Array.from({ length: columnCount }, (_, index) => grounded(`Original cell ${index}`)) }] }, "comparison-matrix");
      const original = structuredClone(source);
      const content = computeSlideLayout(source, getPresentationTheme(skin)).blockRects[0].contentLayout;
      if (content?.kind !== "table") throw new Error("Expected table");
      let nextX = content.headerRect.x;
      let nextXIn = content.headerRect.xIn;
      for (const column of content.columns) {
        expect(column.rect.x, `${skin}/${columnCount}/column ${column.sourceIndex}`).toBe(nextX);
        expect(column.rect.xIn).toBeCloseTo(nextXIn, 9);
        nextX += column.rect.w;
        nextXIn += column.rect.wIn;
        const cell = content.rows[0].cells[column.sourceIndex].cellRect;
        expect(cell.x).toBe(column.rect.x);
        expect(cell.w).toBe(column.rect.w);
        expect(cell.xIn).toBe(column.rect.xIn);
        expect(cell.wIn).toBe(column.rect.wIn);
      }
      expect(nextX).toBe(content.headerRect.x + content.headerRect.w);
      expect(nextXIn).toBeCloseTo(content.headerRect.xIn + content.headerRect.wIn, 9);
      expect(source).toEqual(original);
    }
  });

  it("fits card headings, badges and prose without changing raw values or card identities", () => {
    const source = slide({ kind: "cards", id: "cards", items: Array.from({ length: 6 }, (_, index) => ({
      id: `card-${index}`, title: `Capability ${index + 1}: A complete explanation of the implementation boundary`,
      badge: "Independently reviewed evidence", body: grounded("The original editable text remains intact. ".repeat(8)),
    })) }, "bento-grid");
    const { result, content } = checkGeometry(source);
    if (content.kind !== "cards") throw new Error("Expected cards");
    expect(content.items.map(item => item.cardId)).toEqual(content.items.map(item => `card-${item.sourceIndex}`));
    for (const item of content.items) {
      expect(item.badge!.text).not.toBe("");
      expect(item.body!.fontPt).toBeGreaterThanOrEqual(15);
      inside(item.body!.rect, item.rect);
      expect(item.title.rect.y + item.title.rect.h).toBeLessThanOrEqual(item.body!.rect.y);
      expect(item.body!.rect.y + item.body!.rect.h).toBeLessThanOrEqual(item.evidenceRect!.y);
    }
    expect(result.notesTruncated).toBe(true);
    expect(result.normalizedSlide.speakerNotes.overflowText!.length).toBeLessThanOrEqual(2400);
    expect(result.normalizedSlide.speakerNotes.overflowText).toContain("Some detail exceeds the notes limit");
  });

  it("reserves card images from declared fields and leaves fitting independent of external image state", () => {
    const source = slide({ kind: "cards", id: "pictures", items: Array.from({ length: 6 }, (_, index) => ({
      id: `picture-${index}`, title: `Photograph ${index + 1}`, body: grounded("A complete description of this image and its significance to the original source."),
      imageUrl: `https://example.com/image-${index}.png`, imageAlt: "Source photograph",
    })) }, "bento-grid");
    const { content, layout } = checkGeometry(source);
    if (content.kind !== "cards") throw new Error("Expected cards");
    expect(content.items.length).toBeGreaterThan(0);
    for (const item of content.items) {
      expect(item.imageRect).toBeDefined();
      inside(item.imageRect!, item.rect);
      expect(item.imageRect!.y + item.imageRect!.h).toBeLessThan(item.title.rect.y);
    }
    expect(layout.excerptCueRect).toBeDefined();
    const kpi = computeSlideLayout({ ...source, archetype: "kpi-scorecard" }).blockRects[0].contentLayout;
    if (kpi?.kind !== "cards") throw new Error("Expected KPI cards");
    expect(kpi.items.every(item => !item.imageRect)).toBe(true);
  });

  it("retains complete metric values and units, never numeric prefixes, with bounded secondary detail", () => {
    const source = slide({ kind: "cards", id: "metrics", items: Array.from({ length: 4 }, (_, index) => ({
      id: `metric-${index}`, title: "Confirmed observations", body: grounded("Review the supporting context."),
      metric: { value: "1,234", unit: "ms", delta: "-12%", sample: "An explicit illustrative sample only" },
    })) }, "kpi-scorecard");
    const { content } = checkGeometry(source);
    if (content.kind !== "cards") throw new Error("Expected KPI cards");
    for (const item of content.items) {
      expect(item.metric?.value.text).toBe("1,234");
      expect(item.metric?.unit?.text).toBe("ms");
      expect(item.metric?.value.excerpted).toBe(false);
    }
  });

  it("uses raw source text when a large slot can retain more than the legacy character cap", () => {
    const prose = "This original paragraph contains detailed evidence, accountable owners, and explicit next steps. ".repeat(3);
    const source = slide({ kind: "cards", id: "spacious", items: [{ id: "large", title: "Evidence", body: grounded(prose) }] }, "bento-grid");
    const { result, content, layout } = checkGeometry(source);
    if (content.kind !== "cards" || result.normalizedSlide.blocks[0].kind !== "cards") throw new Error("Expected cards");
    expect(content.items[0].body!.text).toBe(prose.trim());
    expect(layout.excerptCueRect).toBeUndefined();
    expect(result.normalizedSlide.blocks[0].items[0].body.text.length).toBeLessThan(prose.length);
  });

  it("reflows narrow multi-block cards and tables before their text gutters become unusable", () => {
    const cards: SlideBlock = { kind: "cards", id: "narrow-cards", items: Array.from({ length: 6 }, (_, index) => ({
      id: `narrow-${index}`, title: "Accountable delivery review", body: grounded("A complete source explanation remains available to the editor."),
      metric: { value: "1,234", unit: "milliseconds per request", sample: "Illustrative sample only" },
      imageUrl: `https://example.com/${index}.png`, badge: "Review status",
    })) };
    const table: SlideBlock = { kind: "table", id: "narrow-table", columns: ["Option", "Owner", "Evidence", "Status", "Timing"],
      rows: Array.from({ length: 8 }, (_, index) => ({ cells: Array.from({ length: 5 }, (_, column) => grounded(`R${index}C${column} original explanation`)) })) };
    const bullets: SlideBlock = { kind: "bullets", id: "narrow-list", items: Array.from({ length: 6 }, (_, index) => ({
      lead: `Review point ${index}`, status: "in_progress", badge: "Trace source context", detail: grounded("A complete explanation for the review."),
    })) };
    const source = { ...slide(cards, "bento-grid"), blocks: [cards, table, bullets] };
    const original = structuredClone(source);
    const result = computeSlideLayout(source);
    expect(source).toEqual(original);
    for (const layout of result.blockRects) {
      const content = layout.contentLayout!;
      const items = content.kind === "table" ? content.rows : content.items;
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) inside(item.rect, layout.rect);
      for (const box of textBoxes(content)) {
        inside(box.rect, layout.rect);
        expect(box.rect.w).toBeGreaterThanOrEqual(40);
        if (box.text) expect(box.lineHeightPx * box.maxLines).toBeLessThanOrEqual(box.rect.h);
      }
    }
    const computedTable = result.blockRects[1].contentLayout;
    if (computedTable?.kind !== "table") throw new Error("Expected narrow table");
    expect(computedTable.columns).toHaveLength(3);
    expect(computedTable.omittedSourceColumnIndices).toEqual([3, 4]);
  });

  it("keeps warnings when notes are full and handles CJK grapheme excerpts across themes", () => {
    const detail: GroundedText = { ...grounded("待核验。".repeat(100) + "👨‍👩‍👧‍👦"), epistemic: "placeholder", groundingWarning: "Verify the original observation.", placeholderPrompt: "Review citation page 4" };
    const source = slide({ kind: "cards", id: "cjk", items: Array.from({ length: 6 }, (_, index) => ({ id: `cjk-${index}`, title: "原始证据仍需要独立复核并保留上下文", body: detail })) }, "bento-grid");
    source.headline = "完整保留原始资料与风险提示";
    source.speakerNotes.overflowText = "原始备注".repeat(600);
    for (const theme of ["editorial-porcelain", "midnight-tech"] as const) {
      const result = computeSlideLayout(source, getPresentationTheme(theme));
      expect(result.grounding.count).toBe(6);
      expect(result.footerWarningRect).toBeDefined();
      expect(result.notesTruncated).toBe(true);
      expect(result.normalizedSlide.speakerNotes.overflowText).toContain("部分内容超过备注容量");
      expect(result.normalizedSlide.speakerNotes.overflowText!.length).toBeLessThanOrEqual(2400);
      expect(source.speakerNotes.overflowText).toHaveLength(2400);
      for (const box of textBoxes(result.blockRects[0].contentLayout!)) expect(box.text).not.toMatch(/[\uD800-\uDBFF]$/u);
    }
  });
});
