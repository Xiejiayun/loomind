import { expect, test, type Page } from "@playwright/test";
import { PITCH_DECK_MAX_JSON_BYTES, PitchSlideV2Schema, type PitchQaItem, type PitchSlideV2 } from "@mindmap/core";
import { chartBackup } from "./pitch-chart-helpers.js";
import { readBinaryDraft, verifyBinaryPersistence } from "./pitch-persistence-helpers.js";
import { assertNoPitchPageErrors, watchPitchPageErrors } from "./pitch-page-errors.js";
import { completeScriptProposal, jsonBytes, manualWarning, nearCapacityFixture, sourceEditorFixture } from "./pitch-source-editor-fixtures.js";
import { expectRawScript, importSourceDocument, openSourcePitch, pitchDialog, sourceBackup } from "./pitch-source-editor-helpers.js";

test.setTimeout(120_000);
test.beforeEach(({ context }, testInfo) => watchPitchPageErrors(context, testInfo));
test.afterEach(async ({}, testInfo) => assertNoPitchPageErrors(testInfo));

async function proposeScript(page: Page) {
  await page.getByRole("button", { name: "AI Refine", exact: true }).click();
  await page.getByRole("menuitem", { name: "Expand Script", exact: true }).click();
  await expect(page.locator("[data-pitch-script-comparison]")).toBeVisible();
}

function controlledScript(page: Page, before: PitchSlideV2, after: PitchSlideV2, qaAdditions?: PitchQaItem[]) {
  return page.route("**/api/ai/stream", async route => {
    const request = route.request().postDataJSON();
    expect(request.intent).toBe("pitch_slide_op"); expect(request.pitchPayload.slideOp).toBe("expand_speaker_script");
    expect(request.pitchPayload.slide, "Raw selected source, not a normalized stage excerpt").toEqual(before);
    await route.fulfill({ contentType: "text/event-stream", body:
      `event: pitch_slide_patch\ndata: ${JSON.stringify({ slideId: before.slideId, slide: after, ...(qaAdditions ? { qaAdditions } : {}) })}\n\n` +
      'event: done\ndata: {"summary":"Controlled complete script proposal","appliedCount":0}\n\n' });
  });
}

async function openOtherChanges(page: Page) {
  const changes = page.locator("[data-pitch-proposal-changes]");
  if (await changes.getAttribute("open") === null) await changes.locator("summary").click();
  return changes;
}

test("full AI scripts expose the complete After, preserve Discard and accept the reviewed whole slide even from Before", async ({ page }, testInfo) => {
  const viewport = page.viewportSize()!; expect([320, 390]).toContain(viewport.width);
  const before = await importSourceDocument(page, sourceEditorFixture(), testInfo); const slide = before.sheets[0].pitchDeck!.slides[0];
  const wire = completeScriptProposal(slide); const expected = { ...structuredClone(wire), groundingWarnings: [...wire.groundingWarnings!, { ...manualWarning }] };
  const qaAdditions: PitchQaItem[] = [{ id: "complete-script-qa", persona: "Synthetic reviewer", question: "AFTER complete review question?",
    suggestedAnswer: { text: "AFTER complete review answer\nwith exact detail", epistemic: "synthesis", sourceRefs: [] },
    relatedSlideIds: [slide.slideId], prepGap: "AFTER review preparation" }];
  await controlledScript(page, slide, wire, qaAdditions);
  await verifyBinaryPersistence(page, testInfo, "script-before", before); const binaryBefore = await readBinaryDraft(page, before.sheets[0].pitchDeck!.deckId);
  await proposeScript(page);
  await expectRawScript(page.locator('[data-pitch-script-comparison] [data-pitch-script="before"]'), slide.speakerNotes);
  await expectRawScript(page.locator('[data-pitch-script-comparison] [data-pitch-script="after"]'), expected.speakerNotes);
  const beforeBox = await page.locator('[data-pitch-script-comparison] [data-pitch-script="before"]').boundingBox(); const afterBox = await page.locator('[data-pitch-script-comparison] [data-pitch-script="after"]').boundingBox();
  expect(afterBox!.y).toBeGreaterThan(beforeBox!.y + beforeBox!.height - 1);
  const tail = page.locator('[data-pitch-script="after"] [data-pitch-script-field="overflowText"] [data-pitch-script-value]');
  await tail.scrollIntoViewIfNeeded(); expect(await tail.textContent()).toBe(expected.speakerNotes.overflowText);
  await expect(page.getByText(/Accept.*complete slide/i)).toBeVisible();
  const verification = page.locator("[data-pitch-proposal-verification]"); await verification.locator("summary").click();
  const reviewedWarnings = verification.locator('[data-pitch-proposal-side="after"] [data-pitch-proposal-path="groundingWarnings"] [data-pitch-script-value]');
  await expect(reviewedWarnings).toBeVisible(); expect(JSON.parse((await reviewedWarnings.textContent())!)).toEqual(expected.groundingWarnings);
  const other = await openOtherChanges(page);
  await expect(other).toContainText("AFTER omitted card body"); await expect(other).toContainText("AFTER structural replacement");
  await expect(other).toContainText("protected-source-hash-0"); await expect(other).toContainText(manualWarning.message);
  await expect(other).toContainText("source-image");
  const qa = page.locator("[data-pitch-proposal-qa]"); await qa.locator("summary").click();
  await expect(qa.getByText(qaAdditions[0].question, { exact: true })).toBeVisible();
  const qaValues = await qa.locator('[data-pitch-proposal-side="after"] [data-pitch-script-value]').allTextContents();
  expect(qaValues).toContain(qaAdditions[0].suggestedAnswer.text); expect(qaValues).toContain(qaAdditions[0].prepGap);
  await expect(pitchDialog(page).locator("textarea")).toHaveCount(0);
  await expect(page.locator('[data-pitch-action="full-content"]')).toBeDisabled();
  await page.getByRole("button", { name: "Slide", exact: true }).click();
  await page.getByRole("button", { name: "Before", exact: true }).click();
  await page.getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await expectRawScript(page.locator('[data-pitch-script="before"]'), slide.speakerNotes);
  await expect(page.locator('[data-pitch-action="script"]')).toBeDisabled();
  await page.getByRole("button", { name: "After", exact: true }).click();
  await expectRawScript(page.locator('[data-pitch-script="after"]'), expected.speakerNotes);
  await page.getByRole("button", { name: "Full script", exact: true }).click();
  await expectRawScript(page.locator('[data-pitch-script-comparison] [data-pitch-script="after"]'), expected.speakerNotes);
  await expect(page.locator('[data-pitch-action="script"]')).toHaveCount(0);
  const comparisonRegion = page.locator('[role="region"][tabindex="0"]').filter({ has: page.locator("[data-pitch-script-comparison]") });
  const visibleHeight = await comparisonRegion.evaluate(element => {
    const bounds = element.getBoundingClientRect(); let top = Math.max(0, bounds.top); let bottom = Math.min(innerHeight, bounds.bottom);
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowY === "visible") continue;
      const clip = parent.getBoundingClientRect(); top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    }
    return Math.max(0, bottom - top);
  });
  await testInfo.attach("script-comparison-after-notes-geometry", { body: JSON.stringify({ viewport, visibleHeight }), contentType: "application/json" });
  expect(visibleHeight, "The comparison keeps readable space after opening Notes then returning to Full script").toBeGreaterThanOrEqual(100);
  const afterDuration = comparisonRegion.locator('[data-pitch-script="after"] [data-pitch-script-field="estimatedSeconds"] [data-pitch-script-value]');
  await afterDuration.scrollIntoViewIfNeeded(); await expect(afterDuration).toBeInViewport({ ratio: 1 });
  await expect(afterDuration).toHaveText("900");
  await page.screenshot({ path: testInfo.outputPath(`script-after-notes-readable-${viewport.width}.png`) });
  for (const opener of ["keyboard", "notes", "qa"] as const) {
    if (opener === "keyboard") { await comparisonRegion.focus(); await page.keyboard.press("n"); }
    else await page.getByRole("button", { name: opener === "notes" ? "Speaker Notes" : "Anticipated Q&A (0)", exact: true }).click();
    await expect(page.getByRole("button", { name: "Slide", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-pitch-script-comparison]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeEnabled();
    if (opener === "qa") await expect(pitchDialog(page).getByText("No Q&A prep items yet. Synthesize with AI to generate executive Q&A cards.", { exact: true })).toBeVisible();
    else {
      await expect(page.locator('[data-pitch-action="script"]')).toBeVisible();
      await expectRawScript(page.locator('[data-pitch-script="after"]'), expected.speakerNotes);
    }
    await page.getByRole("button", { name: "Full script", exact: true }).click();
    await expect(page.locator('[data-pitch-action="script"]')).toHaveCount(0);
    await expectRawScript(page.locator('[data-pitch-script-comparison] [data-pitch-script="after"]'), expected.speakerNotes);
    expect(await readBinaryDraft(page, before.sheets[0].pitchDeck!.deckId)).toEqual(binaryBefore);
  }
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  expect(await readBinaryDraft(page, before.sheets[0].pitchDeck!.deckId)).toEqual(binaryBefore);
  expect(await sourceBackup(page, testInfo, "script-discard")).toEqual(before);
  await openSourcePitch(page); await proposeScript(page); await openOtherChanges(page);
  await expect(page.locator("[data-pitch-proposal-changes]")).toContainText(manualWarning.message);
  await page.screenshot({ path: testInfo.outputPath(`script-complete-after-${viewport.width}.png`) });
  await page.getByRole("button", { name: "Slide", exact: true }).click();
  await page.getByRole("button", { name: "Before", exact: true }).click();
  await page.getByRole("button", { name: "Accept", exact: true }).click(); await expect(page.getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
  const accepted = await sourceBackup(page, testInfo, "script-accepted-complete");
  expect(accepted.sheets[0].pitchDeck!.slides).toEqual([expected, ...before.sheets[0].pitchDeck!.slides.slice(1)]);
  expect(accepted.sheets[0].pitchDeck!.qaBrief).toEqual(qaAdditions);
  expect(accepted.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic); expect(accepted.assets).toEqual(before.assets);
  await verifyBinaryPersistence(page, testInfo, "script-accepted-complete", accepted);
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  const undone = await chartBackup(page, testInfo, "script-one-undo");
  expect(undone.sheets[0].pitchDeck!.slides).toEqual(before.sheets[0].pitchDeck!.slides); expect(undone.sheets[0].pitchDeck!.qaBrief).toEqual(before.sheets[0].pitchDeck!.qaBrief);
  await page.getByRole("button", { name: "Redo (Ctrl+Shift+Z)", exact: true }).click();
  await verifyBinaryPersistence(page, testInfo, "script-after-redo", accepted);
  await page.reload(); await expect(page.getByRole("application")).toBeVisible();
  expect((await chartBackup(page, testInfo, "script-reloaded")).sheets[0].pitchDeck!.slides).toEqual(accepted.sheets[0].pitchDeck!.slides);
});

test("warning, byte and Q&A capacity proposals stay fully reviewable without mutating the saved deck", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const kind of ["warnings", "bytes", "qa"] as const) {
    const base = sourceEditorFixture();
    const doc = kind === "bytes" ? nearCapacityFixture(base.sheets[0].pitchDeck!.slides[0]) : base;
    const qaAddition: PitchQaItem = { id: "qa-over-capacity", persona: "Synthetic reviewer", question: "AFTER overflow review question?",
      suggestedAnswer: { text: "AFTER overflow answer\ncomplete authored detail", epistemic: "synthesis", sourceRefs: [] },
      relatedSlideIds: [doc.sheets[0].pitchDeck!.slides[0].slideId], prepGap: "AFTER overflow preparation" };
    if (kind === "qa") doc.sheets[0].pitchDeck!.qaBrief = Array.from({ length: 12 }, (_, index): PitchQaItem => ({
      id: `existing-qa-${index}`, persona: "Existing reviewer", question: `BEFORE ${String.fromCharCode(65 + index)} review question?`,
      suggestedAnswer: { text: `BEFORE ${String.fromCharCode(65 + index)} complete answer`, epistemic: "synthesis", sourceRefs: [] },
      relatedSlideIds: [doc.sheets[0].pitchDeck!.slides[0].slideId],
    }));
    const before = await importSourceDocument(page, doc, testInfo); const slide = before.sheets[0].pitchDeck!.slides[0];
    const wire = completeScriptProposal(slide);
    if (kind === "warnings") wire.groundingWarnings = Array.from({ length: 10 }, (_, index) => ({ key: `protected-proposal-${index}`, message: `Protected proposal reason ${String.fromCharCode(65 + index)}` }));
    else if (kind === "bytes") wire.blocks[3] = { kind: "table", id: "same-block", columns: ["Synthetic A", "Synthetic B"], rows: Array.from({ length: 12 }, () => ({ cells: [
      { text: "字".repeat(500), epistemic: "synthesis", sourceRefs: [] }, { text: "字".repeat(500), epistemic: "synthesis", sourceRefs: [] },
    ] })) };
    PitchSlideV2Schema.parse(wire);
    if (kind === "bytes") expect(jsonBytes({ ...before.sheets[0].pitchDeck, slides: [wire, ...before.sheets[0].pitchDeck!.slides.slice(1)] })).toBeGreaterThan(PITCH_DECK_MAX_JSON_BYTES);
    await page.unroute("**/api/ai/stream"); await controlledScript(page, slide, wire, kind === "qa" ? [qaAddition] : undefined);
    await verifyBinaryPersistence(page, testInfo, `unsavable-${kind}-before`, before);
    const snapshot = await readBinaryDraft(page, before.sheets[0].pitchDeck!.deckId);
    await proposeScript(page); await expectRawScript(page.locator('[data-pitch-script-comparison] [data-pitch-script="before"]'), slide.speakerNotes);
    await expectRawScript(page.locator('[data-pitch-script-comparison] [data-pitch-script="after"]'), wire.speakerNotes); const changes = await openOtherChanges(page);
    if (kind === "warnings") {
      for (let index = 0; index < 10; index++) await expect(changes).toContainText(`Protected proposal reason ${String.fromCharCode(65 + index)}`);
      await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeDisabled();
      await expect(pitchDialog(page)).toContainText(/verification warning|verification notice|warning.*capacity/i);
    } else if (kind === "bytes") {
      await page.getByRole("button", { name: "Accept", exact: true }).click();
      await expect(pitchDialog(page)).toContainText("Presentation deck exceeded schema or size limits"); await expect(page.locator("[data-pitch-script-comparison]")).toBeVisible();
    } else {
      await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeDisabled();
      await expect(pitchDialog(page)).toContainText("This proposal exceeds the limit of 12 Q&A items");
      const qa = page.locator("[data-pitch-proposal-qa]"); await qa.locator("summary").click();
      const after = qa.locator('[data-pitch-proposal-side="after"]');
      await expect(after.locator("[data-pitch-proposal-qa-index]")).toHaveCount(13);
      for (const [index, item] of [...before.sheets[0].pitchDeck!.qaBrief!, qaAddition].entries()) {
        const row = after.locator(`[data-pitch-proposal-qa-index="${index}"]`);
        await row.scrollIntoViewIfNeeded(); await expect(row.getByText(item.question, { exact: true })).toBeVisible();
        const values = await row.locator("[data-pitch-script-value]").allTextContents();
        expect(values).toContain(item.suggestedAnswer.text); expect(values).toContain(item.id);
      }
    }
    expect(await readBinaryDraft(page, before.sheets[0].pitchDeck!.deckId)).toEqual(snapshot);
    await page.screenshot({ path: testInfo.outputPath(`complete-proposal-unsavable-${kind}.png`) });
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    expect(await sourceBackup(page, testInfo, `unsavable-${kind}-discard`)).toEqual(before);
  }
});
