import { expect, test, type Locator, type Page } from "@playwright/test";
import { assertNoPitchPageErrors, watchPitchPageErrors } from "./pitch-page-errors.js";
import { readBinaryDraft, verifyBinaryPersistence } from "./pitch-persistence-helpers.js";
import { importSourceDocument, sourceBackup, sourceField, sourcePanel } from "./pitch-source-editor-helpers.js";
import { clippedGeometry, expectTouchTarget, mobileLabels, mobilePitch, mobileReadingFixture, openLocalizedReadingPitch, openReadingViewerSnapshots,
  rawRenderer, reachByTab, readCompletePresentSource, type ReadingLocale, type ReadingViewerSnapshots } from "./pitch-mobile-reading-helpers.js";

test.setTimeout(120_000);
test.beforeEach(({ context }, testInfo) => watchPitchPageErrors(context, testInfo));
test.afterEach(async ({}, testInfo) => assertNoPitchPageErrors(testInfo));

async function elapsedSeconds(timer: Locator) {
  const text = (await timer.innerText()).trim(); expect(text).toMatch(/^\d{2}:\d{2}$/);
  const [minutes, seconds] = text.split(":").map(Number); return minutes * 60 + seconds;
}

async function sourceReaderKeepsNavigation(page: Page, opener: Locator, rawIndex: number) {
  const panel = sourcePanel(page);
  await expect(panel).toHaveAttribute("aria-modal", "true");
  for (const key of ["Tab", "Shift+Tab", "ArrowRight", "ArrowLeft", "PageDown", "End", "Home", "n", "g", "b"]) {
    await page.keyboard.press(key);
    expect(await panel.evaluate(element => element.contains(document.activeElement)), `${key} remains within the source reader`).toBe(true);
    await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", String(rawIndex));
    await expect(mobilePitch(page)).toHaveAttribute("data-pitch-mode", "present");
  }
  await page.keyboard.press("Escape"); await expect(panel).toHaveCount(0);
  await expect(mobilePitch(page)).toHaveAttribute("data-pitch-mode", "present");
  await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", String(rawIndex));
  await expect(opener).toBeFocused();
}

for (const locale of ["en", "de", "zh"] as const) test(`mobile Studio actions remain reachable and operate on the original raw slide in ${locale}`, async ({ page }, testInfo) => {
  const viewport = page.viewportSize()!; expect([320, 390]).toContain(viewport.width);
  const labels = mobileLabels[locale]; const doc = mobileReadingFixture(locale === "de");
  await page.emulateMedia({ colorScheme: locale === "de" ? "dark" : "light" });
  const writes = await openLocalizedReadingPitch(page, locale, doc);
  const pitch = mobilePitch(page);
  const next = pitch.getByRole("button", { name: labels.next, exact: true });
  const previous = pitch.getByRole("button", { name: labels.previous, exact: true });
  await expectTouchTarget(next); await next.tap();
  await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");
  const notes = pitch.getByRole("button", { name: labels.notes, exact: true });
  const qa = pitch.getByRole("button", { name: new RegExp(`^${labels.qa} \\(1\\)$`) });
  const present = pitch.getByRole("button", { name: labels.present, exact: true }).last();
  const more = pitch.locator('[data-pitch-action="more"]');
  const footerGeometry = await clippedGeometry(pitch.locator("[data-pitch-footer] > div").first());
  expect(footerGeometry.height, "Mobile footer keeps two 44px rows rather than a separate More row").toBeLessThanOrEqual(110);
  expect(footerGeometry.visibleHeight).toBeGreaterThanOrEqual(footerGeometry.height - 1);
  await testInfo.attach(`${locale}-${viewport.width}-footer-geometry`, {
    body: JSON.stringify({ viewport, locale, footer: footerGeometry }, null, 2), contentType: "application/json",
  });
  for (const control of [notes, qa, previous, next, present, more]) {
    await expectTouchTarget(control); await reachByTab(page, pitch, control);
  }
  await notes.tap(); await expect(pitch.locator('[data-pitch-script="current"]')).toBeVisible();
  const notesGeometry = await clippedGeometry(pitch.locator('[data-pitch-script="current"]').locator(".."));
  expect(notesGeometry.visibleHeight, "The Notes drawer has a real reading viewport").toBeGreaterThanOrEqual(100);
  await expectTouchTarget(notes); await expectTouchTarget(more);
  await page.screenshot({ path: testInfo.outputPath(`${locale}-${viewport.width}-studio-notes.png`) });
  await pitch.locator('[data-pitch-action="full-content"]').tap();
  await expect(sourcePanel(page)).toHaveAttribute("data-mode", "edit");
  const headline = sourceField(page, "headline").locator("[data-pitch-source-input]");
  expect(await headline.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(14);
  await sourcePanel(page).locator('[data-pitch-source-action="cancel"]').tap();
  await expect(sourcePanel(page)).toHaveCount(0);
  await qa.tap(); await expect(pitch.getByText("RAW-ONE complete review question?", { exact: true })).toBeVisible();
  await notes.tap(); await notes.tap();
  await expect(pitch.locator('[data-pitch-script="current"]')).toHaveCount(0);
  await previous.tap(); await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "0");
  await next.tap(); await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");

  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/ai/stream", async route => {
    const body = route.request().postDataJSON(); requests.push(body);
    await route.fulfill({ contentType: "text/event-stream", body: `event: pitch_gap_result\ndata: ${JSON.stringify({ ...body.pitchPayload.gapQuery,
      candidateText: "SYNTHETIC raw-one research candidate", epistemic: "synthesis", citations: [], usedWebSearch: false })}\n\nevent: done\ndata: {"summary":"Controlled mobile research fixture","appliedCount":0}\n\n` });
  });
  await more.tap();
  const research = page.locator('[data-pitch-action="research-gap"]:visible');
  const jump = page.locator('[data-pitch-action="jump-topic"]:visible');
  await expectTouchTarget(research); await expectTouchTarget(jump);
  const secondary = page.locator("[data-pitch-footer-actions]");
  await reachByTab(page, secondary, research); await reachByTab(page, secondary, jump);
  await page.screenshot({ path: testInfo.outputPath(`${locale}-${viewport.width}-secondary-actions.png`) });
  if (locale === "en") {
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(more).toBeHidden(); await page.keyboard.press("Escape");
    await expect(secondary).toHaveCount(0); await expect(notes).toBeFocused(); await expectTouchTarget(notes);
    await testInfo.attach("resized-fixed-notes-geometry", { body: JSON.stringify(await clippedGeometry(notes), null, 2), contentType: "application/json" });
    await expect(pitch).toHaveAttribute("data-pitch-mode", "studio");
    await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");
    await page.setViewportSize(viewport); await expectTouchTarget(more); await more.tap();
  }
  await research.tap();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ intent: "pitch_research_gap", pitchPayload: { slide: doc.sheets[0].pitchDeck!.slides[1],
    gapQuery: { targetTopicId: "reading-source-one", gapPrompt: doc.sheets[0].pitchDeck!.slides[1].speakerNotes.caveatsAndSources[0] } } });
  await expect(page.getByText("SYNTHETIC raw-one research candidate", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("SYNTHETIC raw-one research candidate", { exact: true })).toHaveCount(0);
  await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");
  await page.screenshot({ path: testInfo.outputPath(`${locale}-${viewport.width}-studio-actions.png`) });
  await present.tap(); await expect(pitch).toHaveAttribute("data-pitch-mode", "present");
  const reader = pitch.locator('[data-pitch-action="present-full-content"]');
  await expect(reader).toHaveAccessibleName(labels.reader); await expectTouchTarget(reader);
  await reader.tap(); await expect(sourcePanel(page)).toHaveAttribute("data-mode", "view");
  await sourcePanel(page).locator('[data-pitch-source-action="cancel"]').tap(); await expect(reader).toBeFocused();
  await pitch.getByRole("button", { name: labels.back, exact: true }).tap();
  await expect(pitch).toHaveAttribute("data-pitch-mode", "studio");
  await more.tap(); await expectTouchTarget(jump);
  await reachByTab(page, secondary, jump);
  await jump.tap(); await expect(pitch).toHaveCount(0);
  await expect(page.locator('[role="treeitem"][data-topic-id="reading-source-one"]')).toHaveAttribute("aria-selected", "true");
  expect(writes, "Reading, navigation and dismissed research do not write the document").toEqual([]);
});

test("Present complete reading preserves hidden raw identity, timer state, source and binary history", async ({ page }, testInfo) => {
  const viewport = page.viewportSize()!; expect([320, 390]).toContain(viewport.width);
  await page.clock.install();
  const before = await importSourceDocument(page, mobileReadingFixture(), testInfo);
  const deckId = before.sheets[0].pitchDeck!.deckId;
  await verifyBinaryPersistence(page, testInfo, "mobile-reading-before", before);
  const binaryBefore = await readBinaryDraft(page, deckId);
  const pitch = mobilePitch(page); await pitch.getByRole("button", { name: "Present", exact: true }).first().tap();
  // Present skips hidden raw page zero while all slide and block IDs remain duplicates.
  await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");
  await pitch.getByRole("button", { name: "Notes (N)", exact: true }).tap();
  const notes = pitch.getByRole("region", { name: "Speaker Notes", exact: true }); await expect(notes).toBeVisible();
  const timer = notes.getByRole("timer", { name: "Elapsed time", exact: true });
  await page.clock.runFor(2100);
  await expect.poll(() => elapsedSeconds(timer), { message: "React commits the elapsed timer after the controlled clock advances" }).toBeGreaterThanOrEqual(2);
  const started = await elapsedSeconds(timer);
  const opener = pitch.locator('[data-pitch-action="present-full-content"]');
  await expectTouchTarget(opener); await opener.tap();
  await expect(sourcePanel(page).getByRole("heading", { level: 2 })).toHaveText("Full content of slide 2");
  await readCompletePresentSource(page, before.sheets[0].pitchDeck!.slides[1], testInfo, `en-${viewport.width}`);
  await page.clock.runFor(2100);
  await sourceReaderKeepsNavigation(page, opener, 1);
  await expect(notes).toBeVisible(); expect(await elapsedSeconds(timer)).toBeGreaterThan(started);
  await notes.getByRole("button", { name: "Pause timer", exact: true }).tap(); const paused = await elapsedSeconds(timer);
  await opener.tap(); await page.clock.runFor(2100);
  await sourcePanel(page).locator('[data-pitch-source-action="cancel"]').tap(); await expect(opener).toBeFocused();
  expect(await elapsedSeconds(timer), "Opening and closing the reader does not resume a paused timer").toBe(paused);
  await expect(notes.getByRole("button", { name: "Resume timer", exact: true })).toBeVisible();
  await pitch.getByRole("button", { name: "Next slide", exact: true }).tap();
  await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "2");
  await opener.tap();
  await expect(sourceField(page, "headline").locator("[data-pitch-script-value]")).toHaveText("VISIBLE RAW PAGE TWO");
  await expect(sourcePanel(page).getByRole("heading", { level: 2 })).toHaveText("Full content of slide 3");
  await page.keyboard.press("Escape"); await expect(opener).toBeFocused();
  await pitch.getByRole("button", { name: "Back to Studio", exact: true }).tap();
  await expect(pitch).toHaveAttribute("data-pitch-mode", "studio");
  await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "2");
  expect(await readBinaryDraft(page, deckId)).toEqual(binaryBefore);
  expect(await sourceBackup(page, testInfo, "mobile-reading-after")).toEqual(before);
});

test("localized initial viewers can open the same unscaled Present reader without gaining write actions", async ({ page, browserName, baseURL }, testInfo) => {
  const locale: ReadingLocale = browserName === "webkit" ? "zh" : "de";
  const labels = mobileLabels[locale]; const doc = mobileReadingFixture(locale === "de");
  const snapshots: ReadingViewerSnapshots = { revision: 1, document: doc, reads: [] };
  if (!baseURL) throw new Error("Viewer snapshot fixture requires the configured app origin");
  const transport = await openReadingViewerSnapshots(new URL(baseURL).origin, snapshots);
  const browserResponses: { readNumber: number; revision: number; status: number; etag: string }[] = [];
  // The next conditional 304 proves the preceding 200 was consumed, including
  // its source replacement and revision update, before checking a negative UI.
  const waitForConsumedRevision = async (revision: number) => {
    const previousReads = snapshots.reads.length;
    const response = await page.waitForResponse(response => response.request().method() === "GET"
      && /\/api\/mindmaps\/[^/]+$/.test(new URL(response.url()).pathname)
      && response.request().headers()["if-none-match"] === `"${revision}"`
      && Number(response.headers()["x-loomind-test-read"]) > previousReads);
    const readNumber = Number(response.headers()["x-loomind-test-read"]); const etag = response.headers().etag;
    // WebKit exposes a real HTTP revalidation as 200. Assert the exact new
    // server response's wire status separately; a 304 has no body to await.
    expect([200, 304]).toContain(response.status()); expect(etag).toBe(`"${revision}"`);
    expect(snapshots.reads.slice(previousReads)).toContainEqual({ revision, ifNoneMatch: `"${revision}"`, status: 304 });
    expect(snapshots.reads[readNumber - 1]).toEqual({ revision, ifNoneMatch: `"${revision}"`, status: 304 });
    browserResponses.push({ readNumber, revision, status: response.status(), etag });
  };
  try {
    await page.emulateMedia({ colorScheme: locale === "de" ? "dark" : "light" });
    const writes = await openLocalizedReadingPitch(page, locale, doc, true, transport.url);
    await page.locator('[data-pitch-action="meeting"]').tap();
    const meeting = page.locator("[data-meeting-review]");
    await expect(meeting).toBeVisible();
    await expect(meeting.locator('[data-meeting-add], [data-pitch-action="apply-meeting"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(meeting).toHaveCount(0);
    const pitch = mobilePitch(page);
    await pitch.getByRole("button", { name: labels.next, exact: true }).tap();
    await pitch.locator('[data-pitch-action="full-content"]').tap();
    await expect(sourcePanel(page)).toHaveAttribute("data-mode", "view");
    await expect(sourcePanel(page).locator('input, textarea, [data-pitch-source-action="save"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await pitch.locator('[data-pitch-action="more"]').tap();
    await expect(page.locator('[data-pitch-action="research-gap"]:visible')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await pitch.getByRole("button", { name: labels.present, exact: true }).last().tap();
    await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");
    await pitch.getByRole("button", { name: labels.presentNotes, exact: true }).tap();
    const opener = pitch.locator('[data-pitch-action="present-full-content"]');
    await expect(opener).toHaveAccessibleName(labels.reader); await expectTouchTarget(opener);
    await reachByTab(page, pitch, opener); await page.keyboard.press("Enter");
    await readCompletePresentSource(page, doc.sheets[0].pitchDeck!.slides[1], testInfo, `${locale}-${page.viewportSize()!.width}`);
    const panel = sourcePanel(page); const notice = panel.getByRole("status");
    await waitForConsumedRevision(1); await expect(notice).toHaveCount(0);
    snapshots.document = structuredClone(doc); snapshots.revision = 2;
    await waitForConsumedRevision(2); await expect(notice).toHaveCount(0);
    const unrelated = structuredClone(doc);
    unrelated.sheets[0].pitchDeck!.slides[2].headline = "REMOTE CHANGE TO A DIFFERENT RAW PAGE";
    snapshots.document = unrelated; snapshots.revision = 3;
    await waitForConsumedRevision(3); await expect(notice).toHaveCount(0);
    const changed = structuredClone(unrelated); const changedSlide = changed.sheets[0].pitchDeck!.slides[1];
    changedSlide.headline = "REMOTE CHANGE TO CURRENT RAW PAGE ONE";
    const cards = changedSlide.blocks[0]; if (cards.kind !== "cards") throw new Error("Expected source cards");
    cards.items[7].body.text = "REMOTE complete eighth card remains available after reopening.";
    snapshots.document = changed; snapshots.revision = 4;
    await waitForConsumedRevision(4);
    await expect(notice).toHaveText(locale === "zh"
      ? "打开面板后内容已发生变化。当前显示的是打开时的版本，请关闭后重新打开以查看最新内容。"
      : "Der Inhalt wurde nach dem Öffnen geändert. Sie sehen die frühere Version. Schließen und öffnen Sie das Fenster erneut, um den aktuellen Inhalt zu sehen.");
    await readCompletePresentSource(page, doc.sheets[0].pitchDeck!.slides[1], testInfo, `${locale}-changed-but-preserved`);
    await panel.locator('[data-pitch-source-action="cancel"]').tap(); await expect(opener).toBeFocused();
    await opener.tap(); await expect(sourcePanel(page).getByRole("status")).toHaveCount(0);
    await readCompletePresentSource(page, changedSlide, testInfo, `${locale}-reopened-latest`);
    for (const revision of [2, 3, 4]) expect(snapshots.reads).toContainEqual({ revision, ifNoneMatch: `"${revision - 1}"`, status: 200 });
    await sourceReaderKeepsNavigation(page, opener, 1);
    await pitch.getByRole("button", { name: labels.back, exact: true }).tap();
    await expect(pitch).toHaveAttribute("data-pitch-mode", "studio");
    await pitch.getByRole("button", { name: labels.exit, exact: true }).click();
    expect(writes, "An initial viewer never writes the document or receives a save control").toEqual([]);
  } finally {
    await testInfo.attach("viewer-poll-protocol", { body: JSON.stringify({ reads: snapshots.reads, browserResponses }, null, 2), contentType: "application/json" });
    await transport.close();
  }
});

test.describe("desktop complete reading", () => {
  test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  test("desktop preserves direct secondary actions and the same complete Present source", async ({ page }, testInfo) => {
    const doc = mobileReadingFixture();
    doc.sheets[0].pitchDeck!.slides[1].sourceHashes["reading-source-one"] = "intentionally-stale-source-hash";
    const writes = await openLocalizedReadingPitch(page, "en", doc);
    const pitch = mobilePitch(page);
    await expect(pitch.locator('[data-pitch-action="more"]')).toBeHidden();
    for (const action of ["jump-topic", "research-gap"]) await expectTouchTarget(pitch.locator(`[data-pitch-action="${action}"]:visible`));
    await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
    await expect(rawRenderer(page)).toHaveAttribute("data-pitch-source-slide-index", "1");
    const opener = pitch.locator('[data-pitch-action="present-full-content"]'); await expectTouchTarget(opener);
    await reachByTab(page, pitch, opener); await page.keyboard.press("Enter");
    await expect(sourcePanel(page).getByRole("status")).toHaveText("Source mindmap node changed. Refresh this slide or keep your current draft.");
    await readCompletePresentSource(page, doc.sheets[0].pitchDeck!.slides[1], testInfo, "en-desktop-1280");
    await sourceReaderKeepsNavigation(page, opener, 1); expect(writes).toEqual([]);
  });
});
