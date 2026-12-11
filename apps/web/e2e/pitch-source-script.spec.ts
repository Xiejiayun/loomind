import { expect, test } from "@playwright/test";
import { useLocalFixtures } from "./fixtures.js";
import { chartBackup } from "./pitch-chart-helpers.js";
import { readBinaryDraft, verifyBinaryPersistence } from "./pitch-persistence-helpers.js";
import { assertNoPitchPageErrors, watchPitchPageErrors } from "./pitch-page-errors.js";
import { setValue, sourceEdits, sourceEditorFixture } from "./pitch-source-editor-fixtures.js";
import { expectRawScript, expandSourceSections, importSourceDocument, openSourceEditor, openSourcePitch, pitchDialog, saveSource,
  sourceBackup, sourceField, sourceInput, sourcePanel } from "./pitch-source-editor-helpers.js";

test.setTimeout(120_000);
test.beforeEach(({ context }, testInfo) => watchPitchPageErrors(context, testInfo));
test.afterEach(async ({}, testInfo) => assertNoPitchPageErrors(testInfo));

test("complete raw notes preserve presence, blank rows and synthetic IME drafts at the actual narrow viewport", async ({ page }, testInfo) => {
  const viewport = page.viewportSize()!; expect([320, 390]).toContain(viewport.width);
  const before = await importSourceDocument(page, sourceEditorFixture(), testInfo); const deckId = before.sheets[0].pitchDeck!.deckId;
  const original = before.sheets[0].pitchDeck!.slides[0];
  await pitchDialog(page).getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await expectRawScript(page.locator('[data-pitch-script="current"]'), original.speakerNotes);
  await expect(pitchDialog(page).locator("textarea")).toHaveCount(0);
  await verifyBinaryPersistence(page, testInfo, "notes-before-no-op", before); const binaryBefore = await readBinaryDraft(page, deckId);
  await openSourceEditor(page, true);
  await expect(sourcePanel(page).locator('[data-pitch-source-section="notes"]')).toBeFocused();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toMatch(/^(INPUT|TEXTAREA)$/);
  await saveSource(page); expect(await readBinaryDraft(page, deckId)).toEqual(binaryBefore);
  expect(await sourceBackup(page, testInfo, "notes-no-op-save")).toEqual(before);
  await openSourcePitch(page); await pitchDialog(page).getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await openSourceEditor(page, true); await sourcePanel(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit script", exact: true })).toBeFocused();
  expect(await readBinaryDraft(page, deckId)).toEqual(binaryBefore);
  await openSourceEditor(page, true);
  const input = sourceInput(page, "speakerNotes.talkingPoints.0"); const tooLong = "字".repeat(401);
  await input.fill(tooLong); await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(input).toHaveValue(tooLong); await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(sourcePanel(page).getByRole("alert")).toHaveText("Review 1 field. Your draft has been kept.");
  const point = "  Revised multiline point\n" + "字".repeat(325) + " END-EDITED-POINT  ";
  await input.fill(point);
  await expect(input).not.toHaveAttribute("aria-invalid", "true"); await expect(sourcePanel(page).getByRole("alert")).toHaveCount(0);
  await input.dispatchEvent("compositionstart", { data: "字" });
  for (const event of [{ key: "Enter" }, { key: "Escape" }, { key: "Enter", ctrlKey: true }])
    await input.dispatchEvent("keydown", { ...event, isComposing: true });
  await input.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, which: 229, isComposing: false, ctrlKey: true });
  await expect(sourcePanel(page)).toBeVisible(); await expect(input).toHaveValue(point);
  await input.dispatchEvent("compositionend", { data: "字" });
  await input.press("End"); await input.press("Enter"); await input.type("Native newline");
  const editedPoint = await input.inputValue(); expect(editedPoint).toContain("\nNative newline");
  await sourceInput(page, "speakerNotes.talkingPoints.2").fill("Following row keeps its own draft\nEND-FOLLOWING-ROW");
  await sourceInput(page, "speakerNotes.talkingPoints.1").fill(tooLong);
  await sourceInput(page, "speakerNotes.estimatedSeconds").fill("10.5");
  await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(sourceInput(page, "speakerNotes.talkingPoints.1")).toHaveAttribute("aria-invalid", "true");
  await expect(sourceInput(page, "speakerNotes.estimatedSeconds")).toHaveAttribute("aria-invalid", "true");
  await expect(sourcePanel(page).getByRole("alert")).toHaveText("Review 2 fields. Your draft has been kept.");
  await sourceField(page, "speakerNotes.talkingPoints.1").locator('[data-pitch-source-action="remove-note"]').click();
  await expect(sourceInput(page, "speakerNotes.talkingPoints.1")).toHaveValue("Following row keeps its own draft\nEND-FOLLOWING-ROW");
  await expect(sourceInput(page, "speakerNotes.talkingPoints.1")).not.toHaveAttribute("aria-invalid", "true");
  await expect(sourcePanel(page).getByRole("alert")).toHaveCount(0);
  await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(sourceInput(page, "speakerNotes.estimatedSeconds")).toHaveAttribute("aria-invalid", "true");
  await expect(sourcePanel(page).getByRole("alert")).toHaveText("Review 1 field. Your draft has been kept.");
  await sourceInput(page, "speakerNotes.estimatedSeconds").fill("900");
  await expect(sourceInput(page, "speakerNotes.estimatedSeconds")).not.toHaveAttribute("aria-invalid", "true");
  await expect(sourcePanel(page).getByRole("alert")).toHaveCount(0);
  await sourcePanel(page).locator('[data-pitch-notes-list="talkingPoints"] [data-pitch-source-action="add-note"]').click();
  await expect(sourceInput(page, "speakerNotes.talkingPoints.2")).toBeFocused(); await expect(sourceInput(page, "speakerNotes.talkingPoints.2")).toHaveValue("");
  await sourceField(page, "speakerNotes.openingHook").locator('[data-pitch-source-action="remove-field"]').click();
  await sourceField(page, "speakerNotes.openingHook").locator('[data-pitch-source-action="add-field"]').click();
  await sourceInput(page, "speakerNotes.openingHook").fill("");
  const overflowTail = "END-NEW-OVERFLOW!";
  const overflow = original.speakerNotes.overflowText!.slice(0, -overflowTail.length) + overflowTail;
  await sourceInput(page, "speakerNotes.overflowText").fill(overflow);
  await sourceField(page, "speakerNotes.transitionToNext").locator('[data-pitch-source-action="remove-field"]').click();
  await sourceInput(page, "speakerNotes.caveatsAndSources.0").fill("Revised caveat\nexact source line");
  await sourceInput(page, "speakerNotes.estimatedSeconds").fill("900");
  await sourceInput(page, "speakerNotes.estimatedSeconds").press("Enter"); await expect(sourcePanel(page)).toBeVisible();
  await sourcePanel(page).locator('[data-pitch-source-section="block:1"]').click();
  await sourceField(page, "blocks.1.items.1.detail.text").locator('[data-pitch-source-action="add-field"]').click();
  await sourceInput(page, "blocks.1.items.1.detail.text").fill("");
  for (let index = 0; index < 6; index++) {
    await page.keyboard.press(index % 2 ? "Shift+Tab" : "Tab");
    expect(await sourcePanel(page).evaluate(element => element.contains(document.activeElement))).toBe(true);
  }
  await sourceInput(page, "speakerNotes.estimatedSeconds").press("Escape");
  await expect(sourcePanel(page).getByRole("button", { name: "Keep editing", exact: true })).toBeFocused();
  await sourcePanel(page).getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(sourceInput(page, "speakerNotes.talkingPoints.0")).toHaveValue(editedPoint);
  const save = sourcePanel(page).getByRole("button", { name: "Save changes", exact: true });
  const box = await save.boundingBox(); expect(box!.height).toBeGreaterThanOrEqual(44); expect(box!.width).toBeGreaterThanOrEqual(44);
  await expect(save).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`source-script-${viewport.width}-dirty.png`) });
  await sourceInput(page, "speakerNotes.estimatedSeconds").press("Control+Enter"); await expect(sourcePanel(page)).toHaveCount(0);
  const expected = structuredClone(before.sheets[0].pitchDeck!.slides);
  expected[0].speakerNotes = { openingHook: "", talkingPoints: [editedPoint, "Following row keeps its own draft\nEND-FOLLOWING-ROW", ""],
    overflowText: overflow, caveatsAndSources: ["Revised caveat\nexact source line", original.speakerNotes.caveatsAndSources[1]], estimatedSeconds: 900 };
  setValue(expected[0], "blocks.1.items.1.detail", { text: "", epistemic: "synthesis", sourceRefs: [] }); expected[0].userEdited = true;
  await expectRawScript(page.locator('[data-pitch-script="current"]'), expected[0].speakerNotes);
  await openSourceEditor(page, true); await saveSource(page);
  const saved = await sourceBackup(page, testInfo, "notes-all-fields-saved"); expect(saved.sheets[0].pitchDeck!.slides).toEqual(expected);
  await verifyBinaryPersistence(page, testInfo, "notes-all-fields", saved);
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  expect((await chartBackup(page, testInfo, "notes-one-undo")).sheets[0].pitchDeck!.slides).toEqual(before.sheets[0].pitchDeck!.slides);
  await page.getByRole("button", { name: "Redo (Ctrl+Shift+Z)", exact: true }).click();
  await verifyBinaryPersistence(page, testInfo, "notes-after-redo", saved);
  await page.reload(); await expect(page.getByRole("application")).toBeVisible();
  expect((await chartBackup(page, testInfo, "notes-after-reload")).sheets[0].pitchDeck!.slides).toEqual(expected);
  await openSourcePitch(page); await pitchDialog(page).getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await openSourceEditor(page, true); await sourceInput(page, "speakerNotes.openingHook").fill("Canceled dirty script");
  await sourcePanel(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await sourcePanel(page).getByRole("button", { name: "Discard edits", exact: true }).click();
  expect((await sourceBackup(page, testInfo, "notes-discard")).sheets[0].pitchDeck!.slides).toEqual(expected);
});

test("initial viewers can read every raw tail and script field without editing at 320 or 390 pixels", async ({ page, browserName }, testInfo) => {
  const viewport = page.viewportSize()!; expect([320, 390]).toContain(viewport.width);
  const doc = sourceEditorFixture(); const id = "b20d682c-988a-48e2-8278-01796ed4faab"; const writes: string[] = [];
  await useLocalFixtures(page, true);
  const maps = [{ id, title: "Synthetic complete viewer", access: "viewer", workspaceId: null, updatedAt: "2026-12-12T00:00:00Z" }];
  await page.route("**/api/workspace/bootstrap", route => route.fulfill({ json: { maps, workspaces: [], order: [], inboxInvites: [] } }));
  await page.route("**/api/mindmaps", route => route.fulfill({ json: maps }));
  await page.route(`**/api/mindmaps/${id}**`, route => {
    if (!["GET", "HEAD"].includes(route.request().method())) writes.push(`${route.request().method()} ${route.request().url()}`);
    return route.fulfill({ json: { revision: 1, document: doc } });
  });
  await page.goto("/app"); await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
  await page.locator("#lm-workspace-sidebar").getByRole("button", { name: "Switch language", exact: true }).click();
  await page.getByRole("menuitemradio", { name: browserName === "webkit" ? /简体中文/ : /Deutsch/ }).click();
  await page.goto(`/app/mindmaps/${id}`); await expect(page.getByRole("application")).toBeVisible();
  await page.getByRole("button", { name: /^(更多操作|Mehr Aktionen)$/ }).last().click();
  await page.getByRole("button", { name: /^(演说|Pitch)$/ }).click();
  for (let slideIndex = 0; slideIndex < 3; slideIndex++) {
    const overlay = page.locator('[role="dialog"]').filter({ has: page.locator(".mindmap-pitch-slide") });
    await overlay.focus(); await page.keyboard.press("Home"); for (let step = 0; step < slideIndex; step++) await page.keyboard.press("ArrowRight");
    await page.locator('[data-pitch-action="full-content"]').click(); await expect(sourcePanel(page)).toHaveAttribute("data-mode", "view");
    await expandSourceSections(page);
    await expect(sourcePanel(page).locator('input, textarea, [contenteditable="true"], [data-pitch-source-action="save"], [data-pitch-source-action="add-note"], [data-pitch-source-action="remove-note"]')).toHaveCount(0);
    for (const [path] of sourceEdits[slideIndex]) {
      const field = sourceField(page, path); await expect(field).toHaveCount(1);
      const exact = field.locator("[data-pitch-script-value]"); await expect(exact).toHaveCount(1);
      expect(await exact.textContent()).toBe(String(path.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown>)[part], doc.sheets[0].pitchDeck!.slides[slideIndex])));
      await exact.scrollIntoViewIfNeeded(); await expect(exact).toBeInViewport();
    }
    await expectRawScript(sourcePanel(page).locator('[data-pitch-script="current"]'), doc.sheets[0].pitchDeck!.slides[slideIndex].speakerNotes);
    const sample = sourceField(page, sourceEdits[slideIndex][0][0]).locator("[data-pitch-script-value]");
    expect(await sample.evaluate(element => getComputedStyle(element).userSelect)).not.toBe("none");
    await page.keyboard.press("Tab"); expect(await sourcePanel(page).evaluate(element => element.contains(document.activeElement))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (slideIndex === 2) await page.screenshot({ path: testInfo.outputPath(`viewer-${browserName}-${viewport.width}.png`) });
    await page.keyboard.press("Escape"); await expect(sourcePanel(page)).toHaveCount(0);
    if (slideIndex === 2) {
      await page.getByRole("button", { name: browserName === "webkit" ? "演讲稿与备注" : "Vortragsnotizen", exact: true }).click();
      await page.locator('[data-pitch-action="script"]').click(); await expect(sourcePanel(page)).toHaveAttribute("data-mode", "view");
      await expectRawScript(sourcePanel(page).locator('[data-pitch-script="current"]'), doc.sheets[0].pitchDeck!.slides[slideIndex].speakerNotes);
      await expect(sourcePanel(page).locator('textarea, input, [data-pitch-source-action="save"]')).toHaveCount(0);
      await page.keyboard.press("Escape"); await expect(sourcePanel(page)).toHaveCount(0);
    }
  }
  expect(writes).toEqual([]);
});
