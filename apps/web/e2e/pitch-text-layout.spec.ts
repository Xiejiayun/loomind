import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { computeSlideLayout, getPresentationTheme, guardStalePitchSlidesForDelivery } from "@mindmap/core";
import { chartBackup, importChartFixture } from "./pitch-chart-helpers.js";
import { assertNoPitchPageErrors, watchPitchPageErrors } from "./pitch-page-errors.js";
import { expandSourceSections, sourceField, sourcePanel } from "./pitch-source-editor-helpers.js";
import { expectPitchDisplayLines, expectPitchEquation, expectPitchTextSlots, exportPitchTextEvidence, loadPitchTextFixtures,
  preparePitchTextImages, readPitchEquation, readPitchTextSlots, waitPitchTextLayout } from "./pitch-text-helpers.js";

test.setTimeout(120_000);
test.beforeEach(({ context }, testInfo) => watchPitchPageErrors(context, testInfo));
test.afterEach(async ({}, testInfo) => assertNoPitchPageErrors(testInfo));

const fixtures = await loadPitchTextFixtures();
for (const fixture of fixtures.filter(fixture => fixture.scope === "8b")) {
  test(`shared text layout: ${fixture.id}`, async ({ page, browserName }, testInfo) => {
    const theme = browserName === "webkit" ? "midnight-tech" : "editorial-porcelain";
    const document = structuredClone(fixture.document); document.sheets[0].pitchDeck!.theme.themeId = theme;
    await preparePitchTextImages(page);
    const before = await importChartFixture(page, document, testInfo);
    const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
    const slides = before.sheets[0].pitchDeck!.slides;
    const observations: { rawSlideIndex: number; slideId: string; mode: string; slots: Awaited<ReturnType<typeof readPitchTextSlots>>; equation?: Awaited<ReturnType<typeof readPitchEquation>> }[] = [];
    const studio = new Map<number, [string, string][]>();
    for (const mode of ["studio", "present"] as const) {
      if (mode === "present") await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
      for (const [rawSlideIndex, slide] of slides.entries()) {
        // Each fixture visits every raw page in order; replaying prior pages adds unrelated transitions.
        await pitch.focus(); await page.keyboard.press(rawSlideIndex === 0 ? "Home" : "ArrowRight");
        const stage = page.locator(".mindmap-pitch-slide [data-pitch-slide-id]");
        await expect(stage).toHaveAttribute("data-pitch-slide-id", slide.slideId);
        await expect(stage).toHaveAttribute("data-pitch-source-slide-index", String(rawSlideIndex));
        await waitPitchTextLayout(page);
        const equation = fixture.id === "short-hero-equation" ? await readPitchEquation(page) : undefined;
        const slots = await readPitchTextSlots(page);
        const observation = { rawSlideIndex, slideId: slide.slideId, mode, slots, ...(equation ? { equation } : {}) };
        observations.push(observation);
        // Preserve each measured page before assertions without rewriting all prior pages.
        await writeFile(testInfo.outputPath(`${rawSlideIndex}-${mode}-text-observation.json`), JSON.stringify({ fixtureId: fixture.id, theme, observation }, null, 2));
        await page.screenshot({ path: testInfo.outputPath(`${rawSlideIndex}-${mode}.png`) });
        expectPitchTextSlots(slots); expectPitchDisplayLines(slots);
        if (equation) expectPitchEquation(equation);
        const displayed = slots.map(slot => [slot.name, slot.text] as [string, string]);
        if (mode === "studio") studio.set(rawSlideIndex, displayed);
        else {
          const deliverySlide = guardStalePitchSlidesForDelivery({ ...before.sheets[0].pitchDeck!, slides: [slide] }, before.sheets[0]).slides[0];
          const staleWarning = deliverySlide.groundingWarnings?.find(warning => warning.key === "source:stale");
          if (staleWarning) {
            // Delivery reserves the existing stale-source warning without rewriting the raw Studio source.
            const deliveryLayout = computeSlideLayout(deliverySlide, getPresentationTheme(theme));
            const footerName = `pitch:${slide.slideId}:footer:takeaway`;
            const footer = slots.find(slot => slot.name === footerName);
            expect(footer, "The guarded delivery footer has a measured slot").toBeDefined();
            expect(footer!.text, "Present uses the exact guarded footer line plan").toBe(deliveryLayout.footerTakeaway!.lines.join("\n"));
            await expect(stage.locator("[data-pitch-verification-warning]")).toBeVisible();
            await expect(stage.locator("[data-pitch-verification-warning]")).toHaveAttribute("title", deliveryLayout.grounding.warnings.map(warning => warning.message).join("\n"));
            expect(displayed.filter(([name]) => name !== footerName), "All other Studio and Present slots keep identical display lines")
              .toEqual(studio.get(rawSlideIndex)!.filter(([name]) => name !== footerName));
          } else expect(displayed, "Studio and Present use the same display lines").toEqual(studio.get(rawSlideIndex));
        }
        for (const [rawBlockIndex, block] of slide.blocks.entries()) {
          if (block.kind === "quote") {
            const quote = computeSlideLayout(slide, getPresentationTheme(theme)).blockRects.find(entry => entry.sourceIndex === rawBlockIndex)?.quoteLayout;
            if (!quote) throw new Error("Expected a computed quote layout");
            for (const [part, slot] of [["card", quote.verbatim], ["attribution", quote.attribution]] as const) {
              const name = `pitch:${rawBlockIndex}:quote:${part}`;
              expect(slots.find(item => item.name === name)?.fontPx, name).toBeCloseTo(slot.fontPt * 120 / 72, 1);
            }
          }
          if (block.kind !== "visual-media" || block.mediaKind === "image" || !block.caption) continue;
          const caption = slots.find(slot => slot.name === `pitch:${rawBlockIndex}:media:caption`);
          expect(caption, "Every chart/equation caption has a measured shared text slot").toBeDefined();
          if (fixture.id === "c00-original-caption") expect(caption!.text.replaceAll("\n", " ")).toBe(block.caption.text);
          if (block.mediaKind === "equation" && block.sampleNote) expect(slots.some(slot => slot.name === `pitch:${rawBlockIndex}:media:sample-note`)).toBe(true);
        }
        if (fixture.id === "short-hero-equation") {
          const block = slide.blocks[0];
          if (block.kind !== "visual-media" || block.mediaKind !== "equation" || !block.caption) throw new Error("Expected the authored hero equation caption");
          const caption = slots.find(slot => slot.name === "pitch:0:media:caption")!;
          expect(caption.lines.filter(line => line.text.trim()), "The short media frame retains one visible caption line").toHaveLength(1);
          if (slide.slideId === "hero-reference-long") {
            expect(caption.excerpted, "The long original caption is honestly excerpted").toBe(true);
            expect(caption.text.trim()).not.toBe("…");
            await expect(stage.locator("[data-pitch-excerpt-cue]")).toBeVisible();
            await expect(stage.locator("[data-pitch-excerpt-cue]")).toContainText(/Excerpt/);
          } else {
            expect(caption.text).toBe(block.caption.text);
            expect(caption.excerpted, "The short caption remains fully visible").toBe(false);
          }
        }
        if (fixture.id === "raw-header-fitting") {
          for (const [field, raw] of [["headline", slide.headline], ["subheadline", slide.subheadline]] as const) {
            const header = slots.find(slot => slot.name === `pitch:${slide.slideId}:header:${field}`);
            expect(header, `${field} has a shared display slot`).toBeDefined();
            // These raw fields have no authored newline; inserted display breaks are layout-only.
            expect(header!.text.replaceAll("\n", " ")).toBe(raw);
            expect(header!.excerpted, `${field} fits including its distinct final approval marker`).toBe(false);
          }
        }
        if (fixture.id === "card-title-space" && slide.slideId === "short-title") {
          const titles = slots.filter(slot => /:title$/.test(slot.name));
          expect(titles).toHaveLength(2);
          for (const title of titles) {
            expect(title.lines.filter(line => line.text.trim()), "The short title occupies one painted line").toHaveLength(1);
            expect(Math.abs(title.canonical.height - title.lineHeightPx), "The short title reserves one line and returns the second line to its body").toBeLessThanOrEqual(.1);
          }
        }
        if (fixture.id === "six-owner-suffixes") {
          const block = slide.blocks[0];
          if (block.kind !== "cards") throw new Error("Expected six original owner cards");
          expect(block.items).toHaveLength(6);
          expect(slots.filter(slot => /:body$/.test(slot.name))).toHaveLength(6);
          for (const [index, item] of block.items.entries()) {
            const body = slots.find(slot => slot.name === `pitch:0:${index}:body`);
            expect(body, `Owner ${index} has a shared display body`).toBeDefined();
            // Every raw body has no authored newline, so only display line breaks are collapsed.
            expect(body!.text.replaceAll("\n", " ")).toBe(item.body.text);
            expect(body!.text.replaceAll("\n", " ")).toContain(`OWNER-${index} owns release.`);
            expect(body!.excerpted, `Owner ${index} remains fully visible`).toBe(false);
          }
        }
        if (fixture.id === "distinct-suffix") {
          const bodies = slots.filter(slot => /:body$/.test(slot.name));
          // This separately authored fixture contains no authored newline; all displayed breaks are layout-only.
          expect(bodies[0].text.replaceAll("\n", " ")).toContain("Alpha requires a signed security review.");
          expect(bodies[1].text.replaceAll("\n", " ")).toContain("Beta requires measured recovery evidence.");
        }
      }
    }
    await writeFile(testInfo.outputPath("text-observations.json"), JSON.stringify({ fixtureId: fixture.id, theme, observations }, null, 2));
    // The complete reader continues to expose raw text, independent of display line insertion.
    const finalSlide = slides.at(-1)!;
    await pitch.locator('[data-pitch-action="present-full-content"]').click();
    await expect(sourceField(page, "headline").locator("[data-pitch-script-value]")).toHaveText(finalSlide.headline, { useInnerText: false });
    expect(await sourceField(page, "headline").locator("[data-pitch-script-value]").textContent()).toBe(finalSlide.headline);
    if (fixture.id === "short-hero-equation") {
      await expandSourceSections(page);
      const finalBlock = finalSlide.blocks[0];
      if (finalBlock.kind !== "visual-media" || !finalBlock.caption) throw new Error("Expected the complete original caption");
      expect(await sourceField(page, "blocks.0.caption.text").locator("[data-pitch-script-value]").textContent()).toBe(finalBlock.caption.text);
    }
    await sourcePanel(page).locator('[data-pitch-source-action="cancel"]').click();
    await pitch.getByRole("button", { name: "Back to Studio", exact: true }).click();
    if (browserName === "chromium" && (page.viewportSize()?.width ?? 0) >= 600) {
      await exportPitchTextEvidence(page, testInfo, fixture, before, theme);
    }
    await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
    expect(await chartBackup(page, testInfo, "after-text-layout-and-export")).toEqual(before);
  });
}
