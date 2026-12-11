import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import type { MindmapDocument, PitchSlideV2 } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";
import { chartBackup, inspectChartExport } from "./pitch-chart-helpers.js";
import { duplicateBlocksFixture, duplicateCardsFixture, duplicateSlidesFixture, identityRootTitle } from "./pitch-source-identity-fixtures.js";

// These are desktop identity/persistence flows on both engines, regardless of
// the mobile-sized project names in the shared Playwright configuration.
test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
test.setTimeout(120_000);

const pitch = (page: Page) => page.getByRole("dialog", { name: "Pitch Mode", exact: true });
const stage = (page: Page) => page.locator(".mindmap-pitch-slide [data-pitch-source-slide-index]");
const block = (page: Page, index: number) => stage(page).locator(`[data-pitch-source-block-index="${index}"]`);
const item = (page: Page, blockIndex: number, itemIndex: number) => block(page, blockIndex).locator(`[data-pitch-source-index="${itemIndex}"]`);
const slides = (doc: MindmapDocument) => doc.sheets[0].pitchDeck!.slides;

function observeDiagnostics(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (/Encountered two children|same key|unique ["']?key["']? prop/i.test(message.text())) errors.push(message.text());
  });
  return errors;
}

async function openPitch(page: Page) {
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(pitch(page)).toBeVisible();
  await expect(stage(page)).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
}

async function showSlide(page: Page, sourceIndex: number, headline: string) {
  await pitch(page).focus(); await page.keyboard.press("Home");
  for (let index = 0; index < sourceIndex; index++) await page.keyboard.press("ArrowRight");
  await expect(stage(page)).toHaveAttribute("data-pitch-source-slide-index", String(sourceIndex));
  await expect(stage(page)).toContainText(headline);
}

async function importFixture(page: Page, doc: MindmapDocument, testInfo: TestInfo) {
  await openBlankEditor(page);
  const dialog = await openFileDialog(page, "Import");
  await dialog.locator("input[type=file]").setInputFiles({
    name: "SYNTHETIC-source-identity.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(dialog); await expect(dialog).toBeHidden();
  const before = await chartBackup(page, testInfo, "before-identity");
  expect(slides(before)).toEqual(slides(doc));
  expect(before.sheets[0].rootTopic).toEqual(doc.sheets[0].rootTopic);
  await openPitch(page);
  return before;
}

async function checkpoint(page: Page, testInfo: TestInfo, name: string, before: MindmapDocument, expected: PitchSlideV2[]) {
  await pitch(page).getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  const saved = await chartBackup(page, testInfo, name);
  expect(slides(saved), "Every original ordered slide and item is preserved except the intended edit").toEqual(expected);
  expect(saved.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
  return saved;
}

async function editFullText(target: Locator, label: string, original: string, replacement: string, cancelFirst = false) {
  await expect(target).toHaveCount(1);
  const editor = target.getByRole("textbox", { name: label, exact: true });
  await target.getByRole("button", { name: label, exact: true }).click();
  await expect(editor).toHaveValue(original);
  if (cancelFirst) {
    await editor.fill("Canceled identity draft"); await editor.press("Escape");
    await expect(editor).toHaveCount(0);
    await target.getByRole("button", { name: label, exact: true }).click();
    await expect(editor).toHaveValue(original);
  }
  await editor.fill(replacement); await editor.press("Control+Enter");
  await expect(editor).toHaveCount(0);
}

type BinaryDraft = { document: MindmapDocument; snapshot: number[]; localGen: number; updatedAt: number };

async function readBinaryDraft(page: Page, deckId: string): Promise<BinaryDraft | null> {
  return page.evaluate(id => new Promise<BinaryDraft | null>((resolve, reject) => {
    const request = indexedDB.open("loomind-db");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("docs", "readonly").objectStore("docs").getAll();
      read.onerror = () => { db.close(); reject(read.error); };
      read.onsuccess = () => {
        db.close();
        const draft = read.result.filter(record => record.kind === "draft" && record.document?.sheets?.[0]?.pitchDeck?.deckId === id)
          .sort((left, right) => right.updatedAt - left.updatedAt || right.localGen - left.localGen)[0];
        resolve(draft ? { document: draft.document, localGen: draft.localGen, updatedAt: draft.updatedAt,
          snapshot: draft.history?.snapshot instanceof Uint8Array ? Array.from(draft.history.snapshot) : [],
        } : null);
      };
    };
  }), deckId);
}

async function verifyBinaryPersistence(page: Page, testInfo: TestInfo, name: string, expected: MindmapDocument) {
  const deckId = expected.sheets[0].pitchDeck!.deckId;
  // Cached JSON alone can look correct while ID-keyed CRDT entities overwrite
  // one another. Require the actual persisted nonempty binary boundary too.
  await expect.poll(async () => {
    const draft = await readBinaryDraft(page, deckId);
    return { slides: draft ? slides(draft.document) : null, hasSnapshot: (draft?.snapshot.length ?? 0) > 0 };
  }).toEqual({ slides: slides(expected), hasSnapshot: true });
  const draft = await readBinaryDraft(page, deckId);
  if (!draft?.snapshot.length) throw new Error("Missing actual persisted Loro snapshot");
  const bytes = new Uint8Array(draft.snapshot);
  const reconstructed = LoroSyncAdapter.fromSnapshot(bytes).getDocument();
  expect(reconstructed, "Independently decoded binary preserves the entire saved document").toEqual(draft.document);
  expect(slides(reconstructed), "Duplicate slide IDs survive the binary representation in original order").toEqual(slides(expected));
  await writeFile(testInfo.outputPath(`${name}.loro.bin`), bytes);
  await writeFile(testInfo.outputPath(`${name}.json`), JSON.stringify({
    localGen: draft.localGen, updatedAt: draft.updatedAt, snapshotSha256: createHash("sha256").update(bytes).digest("hex"),
    document: reconstructed,
  }, null, 2));
}

function eventStream(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\nevent: done\ndata: {"summary":"Controlled identity fixture","appliedCount":0}\n\n`;
}

async function returnPatch(route: Route, headline: string) {
  const original = route.request().postDataJSON().pitchPayload.slide as PitchSlideV2;
  await route.fulfill({ contentType: "text/event-stream", body: eventStream("pitch_slide_patch", {
    slideId: original.slideId, slide: { ...original, headline, headlineEpistemic: "synthesis" },
  }) });
}

async function startRefine(page: Page) {
  await page.getByRole("button", { name: "AI Refine", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sharpen Takeaway", exact: true }).click();
}

test("duplicate block IDs keep displayed source, full edits, deletes, undo and native overflow independent", async ({ page }, testInfo) => {
  const errors = observeDiagnostics(page);
  const before = await importFixture(page, duplicateBlocksFixture(), testInfo);
  const expected = structuredClone(slides(before));
  const second = expected[0].blocks[1];
  if (second.kind !== "bullets") throw new Error("Expected repeated bullets");
  for (const [index, marker] of ["A", "B"].entries()) {
    await expect(block(page, index)).toHaveCount(1);
    await expect(item(page, index, 0)).toContainText(`BLOCK-${marker} item 0`);
    await expect(item(page, index, 0)).toContainText(`BLOCK-${marker}-ITEM-0`);
  }
  const left = await item(page, 0, 0).boundingBox(); const right = await item(page, 1, 0).boundingBox();
  expect(left).not.toBeNull(); expect(right).not.toBeNull();
  expect(Math.abs(left!.x - right!.x) + Math.abs(left!.y - right!.y)).toBeGreaterThan(1);
  await page.screenshot({ path: testInfo.outputPath("duplicate-blocks-studio.png") });
  const exported = await inspectChartExport(page, testInfo, "duplicate-block-overflow");
  expect(exported.slides).toHaveLength(1);
  for (const marker of ["BLOCK-A-ITEM-0", "BLOCK-A-ITEM-1", "BLOCK-B-ITEM-0", "BLOCK-B-ITEM-1"]) {
    expect(exported.slides[0].notes.split(`END-${marker}`)).toHaveLength(2);
  }
  await checkpoint(page, testInfo, "after-read-only-export", before, expected); await openPitch(page);
  const original = second.items[0].detail!.text;
  const replacement = `${original}\nReviewed only BLOCK-B item 0.`;
  await editFullText(item(page, 1, 0), "Edit bullet detail", original, replacement, true);
  second.items[0].detail!.text = replacement; expected[0].userEdited = true;
  await checkpoint(page, testInfo, "after-second-block-edit", before, expected); await openPitch(page);
  await item(page, 1, 0).getByRole("button", { name: "Delete bullet", exact: true }).click();
  const removed = second.items.shift()!;
  await checkpoint(page, testInfo, "after-second-block-delete", before, expected);
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  second.items.unshift(removed);
  expect(slides(await chartBackup(page, testInfo, "after-second-block-undo"))).toEqual(expected);
  expect(errors).toEqual([]);
});

test("duplicate cards and quadrant items edit, move, replace images, research and delete only their source ordinal", async ({ page }, testInfo) => {
  const errors = observeDiagnostics(page);
  const before = await importFixture(page, duplicateCardsFixture(), testInfo);
  const expected = structuredClone(slides(before)); const cards = expected[0].blocks[0]; const quadrants = expected[1].blocks[0];
  if (cards.kind !== "cards" || quadrants.kind !== "quadrant") throw new Error("Expected repeated card and quadrant items");
  await expect(item(page, 0, 0).getByRole("img", { name: "CARD-A original image", exact: true })).toBeVisible();
  await expect(item(page, 0, 1).getByRole("img", { name: "CARD-B original image", exact: true })).toBeVisible();
  const original = cards.items[1].body.text;
  await editFullText(item(page, 0, 1), "Edit card body", original, `${original}\nReviewed CARD-B only.`, true);
  cards.items[1].body.text = `${original}\nReviewed CARD-B only.`; expected[0].userEdited = true;
  await checkpoint(page, testInfo, "after-card-b-edit", before, expected); await openPitch(page);
  await item(page, 0, 1).getByRole("button", { name: "Move card right", exact: true }).click();
  [cards.items[1], cards.items[2]] = [cards.items[2], cards.items[1]];
  await checkpoint(page, testInfo, "after-card-b-right", before, expected); await openPitch(page);
  await expect(item(page, 0, 2)).toContainText("CARD-B original title");
  await item(page, 0, 2).getByRole("button", { name: "Move card left", exact: true }).click();
  [cards.items[1], cards.items[2]] = [cards.items[2], cards.items[1]];
  await checkpoint(page, testInfo, "after-card-b-left", before, expected); await openPitch(page);

  // The image chooser is a nonmodal popover: a real headline edit can make its
  // captured same-slide snapshot stale without navigating or injecting state.
  await item(page, 0, 1).getByRole("button", { name: "Image", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose or Replace Slide Visual", exact: true });
  await expect(picker).toBeVisible();
  await stage(page).getByRole("button", { name: "Edit slide headline", exact: true }).click();
  const updatedHeadline = "Card review changed while image chooser was open";
  const headline = stage(page).getByRole("textbox", { name: "Edit slide headline", exact: true });
  await expect(headline).toHaveValue(expected[0].headline);
  await headline.fill(updatedHeadline); await headline.press("Enter"); await expect(headline).toHaveCount(0);
  expected[0].headline = updatedHeadline;
  await expect(picker).toBeVisible();
  const otherAsset = picker.getByRole("button", { name: cards.items[0].imageResourceId!, exact: true });
  await expect(otherAsset).toHaveCount(1); await otherAsset.click();
  await expect(picker.getByRole("alert")).toHaveText("The slide changed while this edit was open. Your change was not saved. Review the latest content and try again.");
  await expect(picker).toBeVisible(); await expect(stage(page)).toContainText(updatedHeadline);
  await expect(item(page, 0, 1).getByRole("img", { name: "CARD-B original image", exact: true }))
    .toHaveAttribute("src", `data:image/svg+xml;base64,${before.assets![cards.items[1].imageResourceId!].dataBase64}`);
  await page.screenshot({ path: testInfo.outputPath("same-slide-stale-image-rejected.png") });
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  const rejected = await checkpoint(page, testInfo, "after-same-slide-stale-image", before, expected);
  expect(rejected.assets).toEqual(before.assets); await openPitch(page);

  const imageBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#16a34a"/></svg>');
  await item(page, 0, 1).getByRole("button", { name: "Image", exact: true }).click();
  await picker.locator("input[type=file]").setInputFiles({ name: "CARD-B-replacement.svg", mimeType: "image/svg+xml", buffer: imageBytes });
  await expect(picker).toBeHidden();
  await expect(item(page, 0, 0).getByRole("img")).toHaveAttribute("src", `data:image/svg+xml;base64,${before.assets![cards.items[0].imageResourceId!].dataBase64}`);
  await expect(item(page, 0, 1).getByRole("img")).toHaveAttribute("src", `data:image/svg+xml;base64,${imageBytes.toString("base64")}`);
  await page.screenshot({ path: testInfo.outputPath("duplicate-cards-replaced-image.png") });
  await pitch(page).getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  const uploaded = await chartBackup(page, testInfo, "after-card-b-image"); const uploadedBlock = slides(uploaded)[0].blocks[0];
  if (uploadedBlock.kind !== "cards") throw new Error("Expected saved cards");
  const uploadedCard = uploadedBlock.items[1];
  expect(uploadedCard.imageResourceId).toBeTruthy(); expect(uploadedCard.imageResourceId).not.toBe(cards.items[0].imageResourceId);
  const asset = uploaded.assets![uploadedCard.imageResourceId!];
  expect(Buffer.from(asset.dataBase64!, "base64")).toEqual(imageBytes);
  expect(asset.sha256).toBe(createHash("sha256").update(imageBytes).digest("hex"));
  cards.items[1] = { ...cards.items[1], imageResourceId: uploadedCard.imageResourceId, imageAlt: "CARD-B-replacement.svg" };
  expect(slides(uploaded)).toEqual(expected); expect(uploaded.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
  const unchangedAssetId = cards.items[0].imageResourceId!;
  expect(uploaded.assets![unchangedAssetId]).toEqual(before.assets![unchangedAssetId]);
  await openPitch(page);

  const routes: Route[] = []; await page.route("**/api/ai/stream", route => { routes.push(route); });
  await item(page, 0, 1).getByRole("button", { name: "Research Gap", exact: true }).click();
  await expect.poll(() => routes.length).toBe(1);
  const query = routes[0].request().postDataJSON().pitchPayload.gapQuery;
  expect(query.gapPrompt).toBe("Verify the independent CARD-B claim");
  await routes[0].fulfill({ contentType: "text/event-stream", body: eventStream("pitch_gap_result", {
    ...query, candidateText: "CARD-B reviewed candidate only", epistemic: "synthesis", citations: [], usedWebSearch: false,
    caveat: "Synthetic CARD-B evidence remains unverified.",
  }) });
  await page.getByRole("button", { name: "Apply as Synthesis", exact: true }).click();
  cards.items[1].body = { ...cards.items[1].body, text: "CARD-B reviewed candidate only", epistemic: "synthesis",
    placeholderPrompt: undefined, groundingWarning: "Synthetic CARD-B evidence remains unverified." };
  expected[0].speakerNotes.caveatsAndSources.push("Synthetic CARD-B evidence remains unverified.");
  await checkpoint(page, testInfo, "after-card-b-research", before, expected); await openPitch(page);
  await item(page, 0, 1).getByRole("button", { name: "Delete card", exact: true }).click();
  cards.items.splice(1, 1);
  await checkpoint(page, testInfo, "after-card-b-delete", before, expected); await openPitch(page);

  await showSlide(page, 1, expected[1].headline);
  const rationale = quadrants.items[1].rationale.text;
  await editFullText(item(page, 0, 1), "Edit quadrant rationale", rationale, `${rationale}\nReviewed QUADRANT-B only.`);
  quadrants.items[1].rationale.text = `${rationale}\nReviewed QUADRANT-B only.`; expected[1].userEdited = true;
  await item(page, 0, 1).getByRole("combobox", { name: "Switch quadrant", exact: true }).selectOption("q4");
  quadrants.items[1].quadrant = "q4";
  await expect(block(page, 0).locator('[data-quadrant-cell="q4"] [data-pitch-source-index="1"]')).toContainText("QUADRANT-B original label");
  await page.screenshot({ path: testInfo.outputPath("duplicate-quadrants-moved-item.png") });
  await checkpoint(page, testInfo, "after-quadrant-b-edit-and-move", before, expected); await openPitch(page); await showSlide(page, 1, expected[1].headline);
  await item(page, 0, 1).hover();
  await item(page, 0, 1).getByRole("button", { name: "Delete quadrant item", exact: true }).click(); quadrants.items.splice(1, 1);
  await checkpoint(page, testInfo, "after-quadrant-b-delete", before, expected);
  expect(errors).toEqual([]);
});

test("duplicate slide IDs persist through actual Loro snapshots and reload with hidden-slide Present return identity", async ({ page }, testInfo) => {
  const errors = observeDiagnostics(page);
  const before = await importFixture(page, duplicateSlidesFixture(), testInfo); const expected = structuredClone(slides(before));
  await verifyBinaryPersistence(page, testInfo, "before-reload", before);
  await page.reload();
  await expect(page.getByRole("application")).toBeVisible();
  await expect(page.getByRole("treeitem", { name: new RegExp(`^${identityRootTitle},`) })).toBeVisible();
  const reloaded = await chartBackup(page, testInfo, "after-first-reload"); expect(slides(reloaded)).toEqual(expected);
  await openPitch(page); await showSlide(page, 2, "PAGE-B original headline");
  await pitch(page).getByRole("button", { name: "Present", exact: true }).first().click();
  await expect(stage(page)).toHaveAttribute("data-pitch-source-slide-index", "2");
  await expect(stage(page)).toContainText("PAGE-B original headline");
  await expect(stage(page).locator('[data-pitch-slot$=":footer:counter"]')).toHaveText("02 / 02");
  await page.screenshot({ path: testInfo.outputPath("duplicate-slides-present-b.png") });
  await pitch(page).getByRole("button", { name: "Back to Studio", exact: true }).click();
  await expect(stage(page)).toHaveAttribute("data-pitch-source-slide-index", "2");
  await stage(page).getByRole("button", { name: "Edit slide headline", exact: true }).click();
  const headline = stage(page).getByRole("textbox", { name: "Edit slide headline", exact: true });
  await expect(headline).toHaveValue("PAGE-B original headline"); await headline.fill("PAGE-B independently edited headline"); await headline.press("Enter");
  expected[2].headline = "PAGE-B independently edited headline"; expected[2].userEdited = true;
  const after = await checkpoint(page, testInfo, "after-page-b-edit", before, expected);
  await verifyBinaryPersistence(page, testInfo, "after-page-b-edit", after);
  await page.reload(); await expect(page.getByRole("application")).toBeVisible();
  expect(slides(await chartBackup(page, testInfo, "after-second-reload"))).toEqual(expected);
  expect(errors).toEqual([]);
});

test("same-ID A to B navigation cancels obsolete refinement and accepts only B's controlled response", async ({ page }, testInfo) => {
  const errors = observeDiagnostics(page);
  const before = await importFixture(page, duplicateSlidesFixture(), testInfo);
  const routes: Route[] = []; await page.route("**/api/ai/stream", route => { routes.push(route); });
  await showSlide(page, 1, "PAGE-A original headline"); await startRefine(page);
  await expect.poll(() => routes.length).toBe(1);
  expect(routes[0].request().postDataJSON().pitchPayload.slide.headline).toBe("PAGE-A original headline");
  const cancelled = page.waitForEvent("requestfailed", { predicate: request => request === routes[0].request() });
  await page.getByRole("button", { name: "Next slide", exact: true }).click(); await cancelled;
  await expect(stage(page)).toHaveAttribute("data-pitch-source-slide-index", "2");
  await expect(stage(page)).toContainText("PAGE-B original headline"); await startRefine(page);
  await expect.poll(() => routes.length).toBe(2);
  expect(routes[1].request().postDataJSON().pitchPayload.slide.headline).toBe("PAGE-B original headline");
  expect(routes[1].request().postDataJSON().pitchPayload.slide.slideId).toBe(routes[0].request().postDataJSON().pitchPayload.slide.slideId);
  await returnPatch(routes[1], "PAGE-B refined headline"); await expect(stage(page)).toContainText("PAGE-B refined headline");
  await returnPatch(routes[0], "PAGE-A obsolete response");
  await expect(pitch(page)).not.toContainText("PAGE-A obsolete response");
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(stage(page)).toHaveAttribute("data-pitch-source-slide-index", "2");
  await expect(stage(page)).toContainText("PAGE-B refined headline");
  await pitch(page).getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  const after = await chartBackup(page, testInfo, "after-out-of-order-response"); const result = slides(after);
  expect(result).toHaveLength(3); expect(result.slice(0, 2)).toEqual(slides(before).slice(0, 2));
  expect(result[2].headline).toBe("PAGE-B refined headline"); expect(result[2].slideId).toBe(slides(before)[2].slideId);
  expect(result[2].blocks).toEqual(slides(before)[2].blocks); expect(result[2].speakerNotes).toEqual(slides(before)[2].speakerNotes);
  expect(after.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
  expect(errors).toEqual([]);
});
