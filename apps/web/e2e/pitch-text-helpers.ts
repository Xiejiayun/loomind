import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { computeSlideLayout, getPresentationTheme, guardStalePitchSlidesForDelivery, PITCH_DECK_MAX_JSON_BYTES, PitchDeckV2Schema, type MindmapDocument, type PresentationThemeId } from "@mindmap/core";
import { inspectChartExport } from "./pitch-chart-helpers.js";

export interface PitchTextFixture {
  id: string; scope: "8b" | "8c"; purpose: string; document: MindmapDocument; documentSha256: string; canonicalSha256?: string;
}

export async function loadPitchTextFixtures() {
  const data = JSON.parse(await readFile(new URL("./fixtures/pitch-text-layout.json", import.meta.url), "utf8")) as { cases: PitchTextFixture[] };
  for (const fixture of data.cases) {
    const hash = createHash("sha256").update(JSON.stringify(fixture.document, null, 2) + "\n").digest("hex");
    expect(hash, fixture.id + " fixed source").toBe(fixture.documentSha256);
    if (fixture.canonicalSha256) expect(hash).toBe(fixture.canonicalSha256);
    PitchDeckV2Schema.parse(fixture.document.sheets[0].pitchDeck);
    expect(Buffer.byteLength(JSON.stringify(fixture.document.sheets[0].pitchDeck))).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
  }
  return data.cases;
}

export async function preparePitchTextImages(page: Page) {
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF8sAAAAASUVORK5CYII=", "base64");
  await page.route("https://pitch-image.test/**", route => route.request().url().endsWith("/available.png")
    ? route.fulfill({ contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: image })
    : route.fulfill({ status: 503, body: "Controlled synthetic image failure" }));
}

export async function waitPitchTextLayout(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".mindmap-pitch-slide").evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

export async function readPitchTextSlots(page: Page) {
  const stage = page.locator(".mindmap-pitch-slide [data-pitch-slide-id]");
  await expect(stage.locator("[data-pitch-slot]").first()).toBeVisible();
  const measured = await stage.evaluate((root) => {
    const stageRect = root.getBoundingClientRect();
    const scale = stageRect.width / 1600;
    const box = (value: DOMRect) => ({ x: value.x, y: value.y, width: value.width, height: value.height, right: value.right, bottom: value.bottom });
    return [...root.querySelectorAll<HTMLElement>("[data-pitch-slot]")]
      .filter(slot => !/:media:(card|caption-evidence)$/.test(slot.dataset.pitchSlot!)).map((slot) => {
      const rect = slot.getBoundingClientRect();
      const name = slot.dataset.pitchSlot!;
      const fragments = [];
      const glyphs: { text: string; x: number; y: number; right: number; bottom: number }[] = [];
      const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      const walker = document.createTreeWalker(slot, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        // pre-wrap preserves hanging spaces whose ranges extend past the line
        // without painting ink. Measure every non-whitespace run instead.
        for (const match of (node.textContent ?? "").matchAll(/\S+/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
          fragments.push(...[...range.getClientRects()].filter(value => value.width && value.height).map(box));
        }
        for (const part of segmenter.segment(node.textContent ?? "")) {
          const range = document.createRange(); range.setStart(node, part.index); range.setEnd(node, part.index + part.segment.length);
          for (const value of range.getClientRects()) if (value.width && value.height) glyphs.push({ text: part.segment, x: value.x, y: value.y, right: value.right, bottom: value.bottom });
        }
      }
      const lines: { y: number; bottom: number; text: string }[] = [];
      for (const glyph of glyphs) {
        let line = lines.find(line => Math.abs(line.y - glyph.y) < .75);
        if (!line) { line = { y: glyph.y, bottom: glyph.bottom, text: "" }; lines.push(line); }
        line.text += glyph.text; line.bottom = Math.max(line.bottom, glyph.bottom);
      }
      lines.sort((a, b) => a.y - b.y);
      const item = slot.closest(".lm-pitch-card, [data-pitch-media-card]");
      const reserves = [...(item?.querySelectorAll("[data-pitch-evidence], [data-pitch-control], [data-pitch-image-slot], [data-pitch-media-slot]") ?? [])]
        .map(element => box(element.getBoundingClientRect()));
      return { name, lines, glyphs, card: item ? box(item.getBoundingClientRect()) : null, text: slot.textContent ?? "", excerpted: slot.hasAttribute("data-pitch-excerpted"),
        fontPx: Number.parseFloat(getComputedStyle(slot).fontSize), lineHeightPx: Number.parseFloat(getComputedStyle(slot).lineHeight), rect: box(rect), stage: box(stageRect), fragments,
        canonical: { x: (rect.x - stageRect.x) / scale, y: (rect.y - stageRect.y) / scale, width: rect.width / scale, height: rect.height / scale },
        overlapsReserve: fragments.some(fragment => reserves.some(reserve =>
          Math.min(fragment.right, reserve.right) - Math.max(fragment.x, reserve.x) > .75 &&
          Math.min(fragment.bottom, reserve.bottom) - Math.max(fragment.y, reserve.y) > .75)),
      };
    });
  });
  return measured;
}

export async function readPitchEquation(page: Page, blockIndex = 0) {
  const equation = page.locator(`.mindmap-pitch-slide [data-pitch-media-slot="${blockIndex}"] .katex-html`);
  await expect(equation).toBeVisible(); await waitPitchTextLayout(page);
  return equation.evaluate(element => {
    const box = (value: DOMRect) => ({ x: value.x, y: value.y, right: value.right, bottom: value.bottom, width: value.width, height: value.height });
    const card = element.closest("[data-pitch-media-card]")!;
    const media = element.closest("[data-pitch-media-slot]")!;
    const caption = card.querySelector('[data-pitch-slot$=":media:caption"]')!;
    const glyphs = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) for (const match of (node.textContent ?? "").matchAll(/\S+/gu)) {
      const range = document.createRange(); range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
      glyphs.push(...[...range.getClientRects()].filter(value => value.width && value.height).map(value => ({ text: match[0], ...box(value) })));
    }
    const rgba = (value: string) => {
      const parts = value.match(/[\d.]+/g)?.map(Number);
      if (!parts || parts.length < 3) throw new Error(`Unsupported color ${value}`);
      return [parts[0], parts[1], parts[2], parts[3] ?? 1];
    };
    const over = (front: number[], back: number[]) => front.slice(0, 3).map((value, index) => value * front[3] + back[index] * (1 - front[3])).concat(1);
    const luminance = (color: number[]) => color.slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
      .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    const ancestors = []; for (let node: Element | null = element; node; node = node.parentElement) ancestors.push(node);
    let background = [255, 255, 255, 1];
    for (const node of ancestors.reverse()) {
      const style = getComputedStyle(node);
      if (style.opacity !== "1" || style.backgroundImage !== "none" || style.mixBlendMode !== "normal") throw new Error("Contrast needs a compositor for this surface");
      background = over(rgba(style.backgroundColor), background);
    }
    const color = getComputedStyle(element).color; const foreground = over(rgba(color), background);
    const [dark, light] = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
    return { media: box(media.getBoundingClientRect()), formula: box(element.getBoundingClientRect()), caption: box(caption.getBoundingClientRect()),
      glyphs, text: element.textContent, color, background, contrast: (light + .05) / (dark + .05) };
  });
}

export function expectPitchEquation(measured: Awaited<ReturnType<typeof readPitchEquation>>) {
  assert(measured.glyphs.length > 0, "The equation has actual rendered KaTeX glyphs");
  assert(measured.contrast >= 4.5, "Equation text contrast against its card is at least 4.5:1");
  for (const glyph of measured.glyphs) {
    assert(glyph.x >= measured.media.x - .75, `Equation ${glyph.text}: left media boundary`);
    assert(glyph.right <= measured.media.right + .75, `Equation ${glyph.text}: right media boundary`);
    assert(glyph.y >= measured.media.y - .75, `Equation ${glyph.text}: top media boundary`);
    assert(glyph.bottom <= measured.media.bottom + .75, `Equation ${glyph.text}: bottom media boundary`);
    const overlapsCaption = Math.min(glyph.right, measured.caption.right) - Math.max(glyph.x, measured.caption.x) > .75
      && Math.min(glyph.bottom, measured.caption.bottom) - Math.max(glyph.y, measured.caption.y) > .75;
    assert.equal(overlapsCaption, false, `Equation ${glyph.text} does not paint under its caption`);
  }
}

export function expectPitchTextSlots(measured: Awaited<ReturnType<typeof readPitchTextSlots>>) {
  // Measured values are synchronous; avoid recording thousands of trace steps for scalar checks.
  for (const slot of measured) {
    assert(slot.fragments.length > 0, `${slot.name} has actual text ranges`);
    const floor = /:(lead|detail|title|body|cell-\d+|metric-value)$/.test(slot.name) ? 25 : 11 * 120 / 72;
    assert(slot.fontPx >= floor - .1, `${slot.name} canonical font floor`);
    assert.equal(slot.overlapsReserve, false, `${slot.name} does not paint under evidence, controls or image`);
    for (const fragment of slot.fragments) {
      assert(fragment.x >= slot.rect.x - .75, `${slot.name}: left`);
      assert(fragment.y >= slot.rect.y - .75, `${slot.name}: top`);
      assert(fragment.right <= slot.rect.right + .75, `${slot.name}: right`);
      assert(fragment.bottom <= slot.rect.bottom + .75, `${slot.name}: bottom`);
      assert(fragment.x >= slot.stage.x - .75);
      assert(fragment.right <= slot.stage.right + .75);
      assert(fragment.y >= slot.stage.y - .75);
      assert(fragment.bottom <= slot.stage.bottom + .75);
    }
  }
}

export async function readAndCheckSlots(page: Page) {
  await waitPitchTextLayout(page);
  const slots = await readPitchTextSlots(page); expectPitchTextSlots(slots); return slots;
}

export function expectPitchDisplayLines(slots: Awaited<ReturnType<typeof readPitchTextSlots>>) {
  for (const slot of slots) {
    const lines = slot.lines.filter(line => line.text.trim());
    if (slot.excerpted && lines.length) assert.notEqual(lines.at(-1)!.text.trim(), "…", slot.name + " keeps source text beside its final ellipsis");
    for (const line of lines) {
      assert.doesNotMatch(line.text, /^\p{Mark}/u, slot.name + " does not start with a detached combining mark");
      assert.doesNotMatch(line.text, /^\u200d|\u200d$/u, slot.name + " does not split a joined emoji");
    }
    if (/:media:(caption|sample-note)$/.test(slot.name)) {
      assert.notEqual(slot.card, null, slot.name + " has a measured media card");
      for (const fragment of slot.fragments) {
        assert(fragment.x >= slot.card!.x - .75); assert(fragment.right <= slot.card!.right + .75);
        assert(fragment.y >= slot.card!.y - .75); assert(fragment.bottom <= slot.card!.bottom + .75);
      }
    }
  }
}

export async function exportPitchTextEvidence(page: Page, testInfo: TestInfo, fixture: PitchTextFixture, document: MindmapDocument, theme: PresentationThemeId) {
  const exported = await inspectChartExport(page, testInfo, "SYNTHETIC-text-" + fixture.id);
  const sourcePath = testInfo.outputPath("source-document.json");
  const layoutsPath = testInfo.outputPath("computed-layouts.json");
  const mapPath = testInfo.outputPath("export-map.json");
  await writeFile(sourcePath, JSON.stringify(document, null, 2));
  const sheet = document.sheets[0]; const rawDeck = sheet.pitchDeck!;
  const slides = rawDeck.slides;
  const deliveryDeck = guardStalePitchSlidesForDelivery(rawDeck, sheet);
  const layoutContext = "guarded-delivery";
  const deliveryGuard = { name: "guardStalePitchSlidesForDelivery", appliedRawSlideIndices: deliveryDeck.slides.flatMap((slide, index) => slide === slides[index] ? [] : [index]) };
  const layouts = deliveryDeck.slides.map((slide, rawSlideIndex) => ({ rawSlideIndex, slideId: slide.slideId, theme, layout: computeSlideLayout(slide, getPresentationTheme(theme)) }));
  await writeFile(layoutsPath, JSON.stringify({ schemaVersion: 1, fixtureId: fixture.id, sourceDocument: sourcePath, layoutContext, deliveryGuard, layouts }, null, 2));
  const map = { schemaVersion: 1, fixtureId: fixture.id, theme, layoutContext, deliveryGuard, pptxFile: exported.path, pptxSha256: exported.sha256, sourceDocument: sourcePath, computedLayouts: layoutsPath,
    slides: slides.flatMap((slide, rawSlideIndex) => slide.hidden ? [] : [{ slideIndex: slides.slice(0, rawSlideIndex + 1).filter(value => !value.hidden).length, rawSlideIndex, slideId: slide.slideId }]) };
  expect(exported.slides).toHaveLength(map.slides.length);
  await writeFile(mapPath, JSON.stringify(map, null, 2));
  return { exported, mapPath };
}
