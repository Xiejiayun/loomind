import { chromium, expect, webkit } from "@playwright/test";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";
import { confirmImport, openFileDialog } from "./fixtures.js";
import { chartBackup } from "./pitch-chart-helpers.js";
import { readBinarySynced, verifySyncedBinaryPersistence } from "./pitch-persistence-helpers.js";
import { assertNoPitchPageErrors, watchPitchPageErrors } from "./pitch-page-errors.js";
import { sourceEditorFixture } from "./pitch-source-editor-fixtures.js";
import { openSourceEditor, openSourcePitch, saveSource, selectRawSlide, sourceBackup, sourceInput, sourcePanel } from "./pitch-source-editor-helpers.js";

const desktop = { ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 900 } };
test.use(desktop);
test.setTimeout(120_000);
test.beforeEach(({ context }, testInfo) => watchPitchPageErrors(context, testInfo));
test.afterEach(async ({}, testInfo) => assertNoPitchPageErrors(testInfo));

// Run once in the release matrix: this journey already pairs Chromium and WebKit.
// The app currently replaces EditableEditor with ViewerEditor on a role change;
// that host-unmount lifecycle is not claimed as live draft-retention coverage.
test("real paired clients retain a stale complete-content draft after remote edits and deletion of a repeated-ID target", async ({ browserName, context, cloud }, testInfo) => {
  const author = await cloud.openPage(context, "pitch-owner");
  await author.goto(`${cloud.origin}/app`);
  const created = author.waitForResponse(response => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url()));
  await author.getByRole("button", { name: "Create blank map", exact: true }).click(); expect((await created).status()).toBe(200);
  const importing = await openFileDialog(author, "Import"); const doc = sourceEditorFixture();
  const imported = author.waitForResponse(response => response.request().method() === "PUT" && /\/api\/mindmaps\/[^/]+$/.test(response.url())
    && JSON.stringify(parseRequestJson(response.request())).includes(doc.sheets[0].pitchDeck!.deckId));
  await importing.locator("input[type=file]").setInputFiles({ name: "SYNTHETIC-shared-pitch.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await confirmImport(importing); await expect(importing).toBeHidden(); expect((await imported).status()).toBe(200);
  const before = await chartBackup(author, testInfo, "live-shared-before");
  await author.getByRole("button", { name: "Share", exact: true }).click(); const sharing = author.getByRole("dialog", { name: "Share Mind Map", exact: true });
  await sharing.getByRole("button", { name: /^Can edit/i }).click(); await sharing.getByRole("button", { name: "Create Invite Link", exact: true }).click();
  const invite = await sharing.locator("#lm-share-url").inputValue(); await sharing.getByRole("button", { name: "Close", exact: true }).click();
  const otherBrowser = await (browserName === "chromium" ? webkit : chromium).launch();
  try {
    const reviewerContext = await otherBrowser.newContext(desktop); watchPitchPageErrors(reviewerContext, testInfo);
    const reviewer = await cloud.openPage(reviewerContext, "pitch-reviewer");
    await reviewer.goto(invite); await reviewer.getByRole("button", { name: "Accept invite", exact: true }).click();
    await expect(reviewer.getByRole("application")).toBeVisible();
    await openSourcePitch(author); await openSourcePitch(reviewer);
    await selectRawSlide(author, 1); await selectRawSlide(reviewer, 1);
    await openSourceEditor(reviewer); const draftHeadline = "Reviewer's unsaved raw page one draft";
    await sourceInput(reviewer, "headline").fill(draftHeadline);
    await openSourceEditor(author); await sourceInput(author, "headline").fill("Owner changed only raw page one"); await saveSource(author);
    const expected = structuredClone(before.sheets[0].pitchDeck!.slides); expected[1].headline = "Owner changed only raw page one"; expected[1].userEdited = true;
    await expect.poll(async () => (await readBinarySynced(reviewer, doc.sheets[0].pitchDeck!.deckId))?.document.sheets[0].pitchDeck!.slides,
      { message: "Real collaboration transport persists the other client's change", timeout: 15_000 }).toEqual(expected);
    await sourcePanel(reviewer).getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(sourcePanel(reviewer).getByRole("alert")).toContainText("The slide changed while this edit was open");
    await expect(sourceInput(reviewer, "headline")).toHaveValue(draftHeadline);
    await reviewer.screenshot({ path: testInfo.outputPath("live-stale-same-ordinal.png") });
    await sourcePanel(reviewer).getByRole("button", { name: "Cancel", exact: true }).click();
    await sourcePanel(reviewer).getByRole("button", { name: "Discard edits", exact: true }).click();
    expect((await sourceBackup(reviewer, testInfo, "live-stale-rejected")).sheets[0].pitchDeck!.slides).toEqual(expected);
    await openSourcePitch(reviewer); await selectRawSlide(reviewer, 1); await openSourceEditor(reviewer);
    await sourceInput(reviewer, "headline").fill("Draft must not replace the next same-ID page");
    const deletes = author.getByRole("button", { name: "Delete slide", exact: true }); await expect(deletes).toHaveCount(3);
    await deletes.nth(1).hover(); await deletes.nth(1).click(); expected.splice(1, 1);
    await expect.poll(async () => (await readBinarySynced(reviewer, doc.sheets[0].pitchDeck!.deckId))?.document.sheets[0].pitchDeck!.slides,
      { message: "The deleted repeated-ID raw target is replaced by its next sibling", timeout: 15_000 }).toEqual(expected);
    await sourcePanel(reviewer).getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(sourcePanel(reviewer).getByRole("alert")).toContainText("The slide changed while this edit was open");
    await expect(sourceInput(reviewer, "headline")).toHaveValue("Draft must not replace the next same-ID page");
    await sourcePanel(reviewer).getByRole("button", { name: "Cancel", exact: true }).click();
    await sourcePanel(reviewer).getByRole("button", { name: "Discard edits", exact: true }).click();
    const saved = await sourceBackup(reviewer, testInfo, "live-delete-rejected"); expect(saved.sheets[0].pitchDeck!.slides).toEqual(expected);
    await verifySyncedBinaryPersistence(reviewer, testInfo, "live-final-binary", saved);
    expect(saved.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic); expect(saved.assets).toEqual(before.assets);
  } finally { await otherBrowser.close(); }
});
