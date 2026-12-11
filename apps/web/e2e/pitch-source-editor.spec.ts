import { expect, test } from "@playwright/test";
import { PITCH_DECK_MAX_JSON_BYTES } from "@mindmap/core";
import { chartBackup } from "./pitch-chart-helpers.js";
import { readBinaryDraft, verifyBinaryPersistence } from "./pitch-persistence-helpers.js";
import { assertNoPitchPageErrors, watchPitchPageErrors } from "./pitch-page-errors.js";
import { jsonBytes, manualWarning, nearCapacityFixture, setValue, sourceEdits, sourceEditorFixture, sourceReadPaths, valueAt, warningFixture } from "./pitch-source-editor-fixtures.js";
import { expandSourceSections, importSourceDocument, openSourceEditor, openSourcePitch, pitchDialog, saveSource, selectRawSlide,
  sourceBackup, sourceField, sourceInput, sourcePanel } from "./pitch-source-editor-helpers.js";

// Raw-source editing is exercised at desktop size on both engines. Narrow screen
// script, focus and read-only coverage lives in pitch-source-script.spec.ts.
test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
test.setTimeout(120_000);
test.beforeEach(({ context }, testInfo) => watchPitchPageErrors(context, testInfo));
test.afterEach(async ({}, testInfo) => assertNoPitchPageErrors(testInfo));

test("complete editor addresses all nine raw kinds, repeated IDs and omitted tails through real binary persistence", async ({ page }, testInfo) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  const before = await importSourceDocument(page, sourceEditorFixture(), testInfo);
  const expected = structuredClone(before.sheets[0].pitchDeck!.slides);
  expect(new Set(expected.map(slide => slide.slideId)).size).toBe(1);
  await expect(sourcePanel(page)).toHaveCount(0);
  for (const [slideIndex, edits] of sourceEdits.entries()) {
    await selectRawSlide(page, slideIndex); await openSourceEditor(page); await expandSourceSections(page);
    for (const path of sourceReadPaths[slideIndex]) {
      const originalValue = valueAt(expected[slideIndex], path); await expect(sourceField(page, path)).toHaveCount(1);
      if (originalValue === undefined) {
        await expect(sourceField(page, path)).toHaveAttribute("data-presence", "absent"); await expect(sourceInput(page, path)).toHaveCount(0);
      } else await expect(sourceInput(page, path)).toHaveValue(String(originalValue));
    }
    for (const [path, replacement] of edits) {
      await expect(sourceInput(page, path), `Exactly one control for raw ${slideIndex}/${path}`).toHaveCount(1);
      await expect(sourceInput(page, path)).toHaveValue(String(valueAt(expected[slideIndex], path)));
      await sourceInput(page, path).fill(String(replacement)); setValue(expected[slideIndex], path, replacement);
    }
    // Closing a block unmounts only its controls; the draft stays attached to the
    // captured raw ordinal, even when IDs repeat elsewhere on the same page.
    const section = sourcePanel(page).locator('[data-pitch-source-section="block:0"]');
    await section.click(); await expect(sourceInput(page, edits[0][0])).toHaveCount(0);
    await section.click(); await expect(sourceInput(page, edits[0][0])).toHaveValue(String(edits[0][1]));
    if (slideIndex === 1) {
      const subtree = expected[1].blocks[3]; if (subtree.kind !== "subtree-diagram") throw new Error("Expected fourth subtree");
      subtree.caption!.epistemic = "synthesis";
    }
    expected[slideIndex].userEdited = true;
    await saveSource(page);
    const saved = await sourceBackup(page, testInfo, `after-raw-page-${slideIndex}`);
    expect(saved.sheets[0].pitchDeck!.slides).toEqual(expected);
    expect(saved.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic); expect(saved.assets).toEqual(before.assets);
    await openSourcePitch(page);
  }
  await selectRawSlide(page, 2); await openSourceEditor(page); await expandSourceSections(page);
  for (const [path, value] of sourceEdits[2]) await expect(sourceInput(page, path)).toHaveValue(String(value));
  await sourcePanel(page).getByRole("button", { name: "Cancel", exact: true }).click();
  const saved = await sourceBackup(page, testInfo, "all-raw-kinds-saved");
  await verifyBinaryPersistence(page, testInfo, "all-raw-kinds", saved);
  const url = page.url(); await page.reload(); await expect(page.getByRole("application")).toBeVisible(); expect(page.url()).toBe(url);
  const reloaded = await chartBackup(page, testInfo, "all-raw-kinds-reloaded");
  expect(reloaded.sheets[0].pitchDeck!.slides).toEqual(expected); expect(reloaded.assets).toEqual(before.assets);
  expect(errors).toEqual([]);
});

test("manual source review preserves specific evidence, handles marker collisions and rejects a full warning list atomically", async ({ page }, testInfo) => {
  const before = await importSourceDocument(page, warningFixture("collision"), testInfo);
  const original = before.sheets[0].pitchDeck!.slides[0]; const expected = structuredClone(original);
  const stage = page.locator(".mindmap-pitch-slide");
  await stage.getByRole("button", { name: "Edit card body", exact: true }).click();
  const inline = stage.getByRole("textbox", { name: "Edit card body", exact: true });
  await inline.fill("  Edited source body\nwith exact spaces  "); await inline.press("Control+Enter"); await expect(inline).toHaveCount(0);
  const card = expected.blocks[0]; if (card.kind !== "cards") throw new Error("Expected card");
  card.items[0].body.text = "  Edited source body\nwith exact spaces  "; card.items[0].body.epistemic = "synthesis";
  expected.headlineEpistemic = "synthesis"; expected.userEdited = true;
  expected.groundingWarnings!.push({ ...manualWarning, key: "manual:source-review:1" });
  let saved = await sourceBackup(page, testInfo, "manual-inline-source"); expect(saved.sheets[0].pitchDeck!.slides).toEqual([expected]);
  await openSourcePitch(page); await openSourceEditor(page); await expandSourceSections(page);
  await sourceInput(page, "blocks.0.items.0.metric.value").fill("43"); await saveSource(page);
  card.items[0].metric!.value = "43";
  saved = await sourceBackup(page, testInfo, "manual-full-reuses-marker"); expect(saved.sheets[0].pitchDeck!.slides).toEqual([expected]);
  await verifyBinaryPersistence(page, testInfo, "manual-source-review", saved);

  const full = await importSourceDocument(page, warningFixture("full"), testInfo); const deckId = full.sheets[0].pitchDeck!.deckId;
  await verifyBinaryPersistence(page, testInfo, "full-warning-before", full);
  const originalDraft = await readBinaryDraft(page, deckId);
  await openSourceEditor(page); await expandSourceSections(page); await sourceInput(page, "blocks.0.items.0.metric.value").fill("99");
  await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(sourcePanel(page)).toBeVisible(); await expect(sourceInput(page, "blocks.0.items.0.metric.value")).toHaveValue("99");
  await expect(sourcePanel(page)).toContainText(/verification warning|verification notice|warning.*capacity/i);
  expect(await readBinaryDraft(page, deckId)).toEqual(originalDraft);
  await sourceInput(page, "blocks.0.items.0.metric.value").fill("42");
  await sourceInput(page, "speakerNotes.openingHook").fill("Notes only can still save."); await saveSource(page);
  const recovered = await sourceBackup(page, testInfo, "warning-rejection-notes-retry");
  const retryExpected = structuredClone(full.sheets[0].pitchDeck!.slides);
  retryExpected[0].speakerNotes.openingHook = "Notes only can still save."; retryExpected[0].userEdited = true;
  expect(recovered.sheets[0].pitchDeck!.slides).toEqual(retryExpected);
});

test("schema, underflow and complete-deck byte failures retain exact drafts and allow one-command retry", async ({ page }, testInfo) => {
  const before = await importSourceDocument(page, sourceEditorFixture(), testInfo);
  await selectRawSlide(page, 2); await openSourceEditor(page); await expandSourceSections(page);
  await sourceInput(page, "headline").fill("");
  await sourceInput(page, "blocks.0.series.0.values.15").fill("1e-400");
  await sourceField(page, "speakerNotes.estimatedSeconds").locator('[data-pitch-source-action="add-field"]').click();
  await sourceInput(page, "speakerNotes.estimatedSeconds").fill("10.5");
  await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(sourceInput(page, "headline")).toHaveValue(""); await expect(sourceInput(page, "headline")).toBeFocused();
  await expect(sourceInput(page, "blocks.0.series.0.values.15")).toHaveValue("1e-400");
  await expect(sourceInput(page, "speakerNotes.estimatedSeconds")).toHaveValue("10.5");
  await expect(sourcePanel(page).getByRole("alert")).toHaveCount(1);
  await sourceInput(page, "headline").fill(before.sheets[0].pitchDeck!.slides[2].headline);
  await sourceInput(page, "blocks.0.series.0.values.15").fill("1.6e2"); await sourceInput(page, "speakerNotes.estimatedSeconds").fill("900");
  await saveSource(page);
  const valid = await sourceBackup(page, testInfo, "valid-number-retry");
  const expected = structuredClone(before.sheets[0].pitchDeck!.slides); setValue(expected[2], "blocks.0.series.0.values.15", 160);
  expected[2].speakerNotes.estimatedSeconds = 900; expected[2].userEdited = true;
  expect(valid.sheets[0].pitchDeck!.slides).toEqual(expected);
  await openSourcePitch(page); await selectRawSlide(page, 2); await openSourceEditor(page); await expandSourceSections(page);
  await sourceInput(page, "blocks.0.series.0.values.15").fill("160.0"); await saveSource(page);
  expect(await sourceBackup(page, testInfo, "numeric-equivalent-no-op")).toEqual(valid);
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  expect((await chartBackup(page, testInfo, "numeric-single-undo")).sheets[0].pitchDeck!.slides).toEqual(before.sheets[0].pitchDeck!.slides);

  const near = await importSourceDocument(page, nearCapacityFixture(), testInfo); const deckId = near.sheets[0].pitchDeck!.deckId;
  await verifyBinaryPersistence(page, testInfo, "capacity-before", near); const draftBefore = await readBinaryDraft(page, deckId);
  const attempted = "字😀".repeat(120); expect(attempted.length).toBeLessThan(400);
  const overflow = structuredClone(near.sheets[0].pitchDeck!); overflow.slides[0].speakerNotes.openingHook = attempted;
  expect(jsonBytes(overflow)).toBeGreaterThan(PITCH_DECK_MAX_JSON_BYTES);
  await testInfo.attach("complete-deck-byte-boundary", { body: JSON.stringify({ beforeBytes: jsonBytes(near.sheets[0].pitchDeck), attemptedBytes: jsonBytes(overflow), limit: PITCH_DECK_MAX_JSON_BYTES }), contentType: "application/json" });
  await openSourceEditor(page); await expandSourceSections(page);
  await sourceField(page, "speakerNotes.openingHook").locator('[data-pitch-source-action="add-field"]').click();
  await sourceInput(page, "speakerNotes.openingHook").fill(attempted);
  await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(sourcePanel(page).getByRole("alert")).toContainText("Presentation deck exceeded schema or size limits"); await expect(sourceInput(page, "speakerNotes.openingHook")).toHaveValue(attempted);
  expect(await readBinaryDraft(page, deckId)).toEqual(draftBefore);
  await sourceInput(page, "speakerNotes.openingHook").fill("Short exact retry."); await saveSource(page);
  const retried = await sourceBackup(page, testInfo, "capacity-valid-retry"); const wanted = structuredClone(near.sheets[0].pitchDeck!.slides);
  wanted[0].speakerNotes.openingHook = "Short exact retry."; wanted[0].userEdited = true;
  expect(retried.sheets[0].pitchDeck!.slides).toEqual(wanted); await verifyBinaryPersistence(page, testInfo, "capacity-retried", retried);
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  expect((await chartBackup(page, testInfo, "capacity-single-undo")).sheets[0].pitchDeck!.slides).toEqual(near.sheets[0].pitchDeck!.slides);
});

test("inline text keeps an over-limit attempt and accepts intentional empty grounded text without trimming", async ({ page }, testInfo) => {
  const before = await importSourceDocument(page, sourceEditorFixture(), testInfo);
  let aiRequests = 0;
  await page.route("**/api/ai/stream", route => { aiRequests++; return route.abort(); });
  const target = page.locator('.mindmap-pitch-slide [data-pitch-source-block-index="0"] [data-pitch-source-index="0"]');
  await target.getByRole("button", { name: "Edit card body", exact: true }).click();
  const input = target.getByRole("textbox", { name: "Edit card body", exact: true }); const attempted = "x".repeat(601);
  await input.fill(attempted); await input.press("Control+Enter"); await expect(input).toHaveValue(attempted);
  await expect(pitchDialog(page).getByRole("alert")).toContainText(/schema or size limits/i);
  await page.getByRole("button", { name: "AI Refine", exact: true }).click();
  await page.getByRole("menuitem", { name: "Expand Script", exact: true }).click();
  await expect(input).toHaveValue(attempted); await expect(input).toBeFocused();
  await expect(page.getByRole("menu", { name: "AI Refine", exact: true })).toHaveCount(0);
  await expect(page.locator("[data-pitch-script-comparison]")).toHaveCount(0); expect(aiRequests).toBe(0);
  await input.fill(""); await input.press("Control+Enter"); await expect(input).toHaveCount(0);
  const saved = await sourceBackup(page, testInfo, "inline-empty-grounded"); const expected = structuredClone(before.sheets[0].pitchDeck!.slides);
  setValue(expected[0], "blocks.0.items.0.body.text", ""); expected[0].userEdited = true;
  expect(saved.sheets[0].pitchDeck!.slides).toEqual(expected);
});
