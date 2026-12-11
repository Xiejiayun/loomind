import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { PITCH_DECK_MAX_JSON_BYTES, PitchDeckV2Schema, PitchSlideV2Schema,
  type MindmapDocument, type PitchIntentConfig, type PitchOutline, type PitchSlideV2 } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const event = (name: string, value: unknown) => `event: ${name}\ndata: ${JSON.stringify(value)}\n\n`;
const savedHeadline = "Original saved capacity decision";
const proposalHeadline = "Oversized proposed decision";

async function baseDocument() {
  return JSON.parse(await readFile(new URL("./fixtures/pitch-density.loomind.json", import.meta.url), "utf8")) as MindmapDocument;
}

function simpleSlide(base: PitchSlideV2, id: string, headline: string, count = 1): PitchSlideV2 {
  return { ...base, slideId: id, archetype: "structured-list", headline, subheadline: undefined,
    blocks: [{ kind: "bullets", id: `${id}-points`, items: Array.from({ length: count }, (_, index) => ({
      lead: `Synthetic capacity field ${index + 1}`, detail: { text: "Synthetic filler.", epistemic: "synthesis", sourceRefs: [] },
    })) }], speakerNotes: { talkingPoints: [], caveatsAndSources: [] } };
}

function largeSlide(base: PitchSlideV2, id: string, headline: string): PitchSlideV2 {
  return PitchSlideV2Schema.parse({ ...base, slideId: id, archetype: "comparison-matrix", headline,
    blocks: [{ kind: "table", id: `${id}-matrix`, columns: Array.from({ length: 6 }, (_, index) => `Synthetic column ${index + 1}`),
      rows: Array.from({ length: 12 }, (_, row) => ({ cells: Array.from({ length: 6 }, (_, column) => ({
        text: `${row + 1}-${column + 1} ${"合成容量边界文字".repeat(43)}`, epistemic: "synthesis", sourceRefs: [],
      })) })) }], speakerNotes: { talkingPoints: [], caveatsAndSources: [] } });
}

async function backup(page: Page, testInfo: TestInfo, name: string) {
  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Loomind full backup/ }).click();
  const path = testInfo.outputPath(`${name}.loomind.json`); await (await downloading).saveAs(path);
  const doc = JSON.parse(await readFile(path, "utf8")) as MindmapDocument;
  await exporting.getByRole("button", { name: "Close dialog", exact: true }).click();
  return doc;
}

async function openSaved(page: Page, doc: MindmapDocument, testInfo: TestInfo) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({ name: "SYNTHETIC-capacity.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)) });
  await confirmImport(importing); await expect(importing).toBeHidden();
  const before = await backup(page, testInfo, "before-capacity");
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText(savedHeadline);
  return before;
}

async function leavePitch(page: Page) {
  await page.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeHidden();
}

function outline(intent: PitchIntentConfig): PitchOutline {
  return { deckTitle: "Synthetic capacity draft", governingThought: "Retain the explicitly stopped draft.", intent,
    slides: [0, 1, 2].map(index => ({ slideId: `planned-${index}`, order: index,
      scqaStage: (["situation", "evidence", "action"] as const)[index], archetype: "comparison-matrix",
      headline: `Generated capacity table ${index + 1}`, objective: "Synthetic byte-limit exercise.", sourceTopicIds: ["visual-root"] })) };
}

async function openPartialStream(origin: string, slides: PitchSlideV2[]) {
  let disconnected = false; let requests = 0;
  const server = createServer((request, response) => {
    const headers = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, X-Loomind-Locale" };
    if (request.method === "OPTIONS") { response.writeHead(204, headers); response.end(); return; }
    requests += 1; request.resume();
    response.writeHead(200, { ...headers, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    response.on("close", () => { disconnected = true; });
    for (const [index, slide] of slides.entries()) response.write(event("pitch_slide", { index, total: 3, slide }));
    // Keep a real local HTTP reader open until the user action aborts it.
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local synthetic stream endpoint");
  return { url: `http://127.0.0.1:${address.port}/api/ai/stream`, disconnected: () => disconnected, requests: () => requests,
    close: () => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }) };
}

async function expectVisibleCapacityNotice(page: Page) {
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const status = pitch.getByRole("status").filter({ hasText: /128 KiB/ });
  if (await status.count()) { await expect(status).toBeVisible(); return; }
  const notice = page.locator(".mindmap-pitch-slide").getByText(/128 KiB limit reached/).last();
  await expect(notice).toBeVisible();
  const visible = await notice.evaluate(element => {
    const needle = "128 KiB limit reached";
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(needle) ?? -1;
      if (start < 0) continue;
      const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + needle.length);
      const fragments = [...range.getClientRects()];
      let left = 0; let top = 0; let right = window.innerWidth; let bottom = window.innerHeight;
      for (let parent: Element | null = element; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent); const rect = parent.getBoundingClientRect();
        if (["hidden", "clip", "auto", "scroll"].includes(style.overflowX)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
        if (["hidden", "clip", "auto", "scroll"].includes(style.overflowY)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
        if (style.position === "fixed") break;
      }
      return fragments.length > 0 && fragments.every(rect => rect.left >= left - .75 && rect.right <= right + .75 && rect.top >= top - .75 && rect.bottom <= bottom + .75);
    }
    return false;
  });
  expect(visible, "The capacity notice is painted inside the visible footer, not beyond an ellipsis").toBe(true);
}

test("Stop preserves an over-128-KiB raw AI preview as a disclosed bounded draft across reopen", async ({ page }, testInfo) => {
  const doc = await baseDocument(); const base = doc.sheets[0].pitchDeck!.slides[0];
  doc.sheets[0].pitchDeck!.slides = [simpleSlide(base, "capacity-original", savedHeadline)];
  const partial = [0, 1].map(index => largeSlide(base, `planned-${index}`, `Generated capacity table ${index + 1}`));
  const rawDeckBytes = bytes({ ...doc.sheets[0].pitchDeck, slides: partial });
  expect(rawDeckBytes).toBeGreaterThan(PITCH_DECK_MAX_JSON_BYTES);
  const before = await openSaved(page, doc, testInfo);
  const stream = await openPartialStream(new URL(page.url()).origin, partial);
  try {
    await page.route("**/api/ai/stream", async route => {
      const request = route.request().postDataJSON();
      if (request.intent === "pitch_outline") await route.fulfill({ contentType: "text/event-stream", body:
        event("pitch_outline", outline(request.pitchPayload.intent)) + event("done", { summary: "Synthetic capacity outline", appliedCount: 0 }) });
      else if (request.intent === "pitch_synthesize") await route.continue({ url: stream.url });
      else await route.fallback();
    });
    await page.getByRole("button", { name: "Storyboard", exact: true }).click();
    await page.getByRole("button", { name: "AI Synthesize Storyboard", exact: true }).click();
    await expect(page.getByRole("button", { name: "Remove outline slide", exact: true })).toHaveCount(3);
    await page.getByRole("button", { name: "Generate Deck", exact: true }).click();
    const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
    await expect(pitch.getByText("Streaming slides (2/3)…", { exact: true })).toBeVisible();
    await pitch.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(stream.disconnected).toBe(true); expect(stream.requests()).toBe(1);
    await expect(pitch.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(pitch.getByRole("alert")).toHaveCount(0);
    await expectVisibleCapacityNotice(page);
    await leavePitch(page);
    const after = await backup(page, testInfo, "after-over-budget-stop"); const deck = after.sheets[0].pitchDeck!;
    expect(bytes(deck)).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
    expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
    expect(deck.slides.map(slide => slide.headline)).toEqual(partial.map(slide => slide.headline));
    expect(deck.slides[0].footerTakeaway?.text).toContain("128 KiB limit reached");
    expect(after.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
    await testInfo.attach("byte-boundary", { body: JSON.stringify({ rawDeckBytes, savedDeckBytes: bytes(deck) }), contentType: "application/json" });
    await page.getByRole("button", { name: "Pitch", exact: true }).click();
    await expect(page.locator(".mindmap-pitch-slide")).toContainText(partial[0].headline);
    await expectVisibleCapacityNotice(page);
    await page.getByRole("button", { name: "Next slide", exact: true }).click();
    await expect(page.locator(".mindmap-pitch-slide")).toContainText(partial[1].headline);
  } finally { await stream.close(); }
});

test("an over-budget proposal stays reviewable after Accept and leaves the near-cap saved deck unchanged", async ({ page }, testInfo) => {
  const doc = await baseDocument(); const deck = doc.sheets[0].pitchDeck!; const base = deck.slides[0];
  deck.slides = [simpleSlide(base, "capacity-original", savedHeadline),
    ...Array.from({ length: 19 }, (_, index) => simpleSlide(base, `capacity-filler-${index}`, `Synthetic capacity page ${index + 1}`, 10))];
  const targetBytes = PITCH_DECK_MAX_JSON_BYTES - 256;
  for (const slide of deck.slides.slice(1)) for (const block of slide.blocks) {
    if (block.kind !== "bullets") continue;
    for (const item of block.items) {
      const amount = Math.min(600 - item.detail!.text.length, targetBytes - bytes(deck));
      if (amount > 0) item.detail!.text += "x".repeat(amount);
    }
  }
  expect(bytes(deck)).toBe(targetBytes); expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
  const before = await openSaved(page, doc, testInfo);
  const savedBytes = bytes(before.sheets[0].pitchDeck);
  expect(savedBytes).toBeGreaterThan(PITCH_DECK_MAX_JSON_BYTES - 512);
  let proposedBytes = 0;
  await page.route("**/api/ai/stream", async route => {
    const request = route.request().postDataJSON();
    const requestedSlide = request.pitchPayload?.slide as PitchSlideV2 | undefined;
    if (!requestedSlide) { await route.fallback(); return; }
    const proposed = largeSlide(base, requestedSlide.slideId, proposalHeadline);
    proposedBytes = bytes({ ...before.sheets[0].pitchDeck, slides: [proposed, ...before.sheets[0].pitchDeck!.slides.slice(1)] });
    await route.fulfill({ contentType: "text/event-stream", body: event("pitch_slide_patch", { slideId: proposed.slideId, slide: proposed }) + event("done", { summary: "Synthetic oversized proposal", appliedCount: 0 }) });
  });
  await page.getByRole("button", { name: "AI Refine", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sharpen Takeaway", exact: true }).click();
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  await expect(page.locator(".mindmap-pitch-slide")).toContainText(proposalHeadline);
  expect(proposedBytes).toBeGreaterThan(PITCH_DECK_MAX_JSON_BYTES);
  await pitch.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(pitch.getByRole("alert")).toHaveText("Presentation deck exceeded schema or size limits; edit was not saved.");
  await expect(pitch.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
  await expect(pitch.getByRole("button", { name: "Discard", exact: true })).toBeVisible();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText(proposalHeadline);
  await leavePitch(page);
  expect(await backup(page, testInfo, "after-rejected-capacity-proposal")).toEqual(before);
  await testInfo.attach("byte-boundary", { body: JSON.stringify({ savedBytes, proposedBytes, maxBytes: PITCH_DECK_MAX_JSON_BYTES }), contentType: "application/json" });
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText(savedHeadline);
  await expect(pitch.getByRole("button", { name: "Accept", exact: true })).toHaveCount(0);
});

test("an over-budget inline draft remains editable for retry or Escape without mutating saved source", async ({ page }, testInfo) => {
  const doc = await baseDocument(); const deck = doc.sheets[0].pitchDeck!; const base = deck.slides[0];
  deck.slides = [simpleSlide(base, "capacity-original", savedHeadline),
    ...Array.from({ length: 19 }, (_, index) => simpleSlide(base, `inline-filler-${index}`, `Synthetic inline capacity page ${index + 1}`, 10))];
  const targetBytes = PITCH_DECK_MAX_JSON_BYTES - 256;
  for (const slide of deck.slides.slice(1)) for (const block of slide.blocks) {
    if (block.kind !== "bullets") continue;
    for (const item of block.items) {
      const amount = Math.min(600 - item.detail!.text.length, targetBytes - bytes(deck));
      if (amount > 0) item.detail!.text += "x".repeat(amount);
    }
  }
  expect(bytes(deck)).toBe(targetBytes); expect(PitchDeckV2Schema.safeParse(deck).success).toBe(true);
  const before = await openSaved(page, doc, testInfo);
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const slot = page.locator('.mindmap-pitch-slide [data-pitch-slot="pitch:capacity-original-points:0:detail"]');
  const field = slot.getByRole("textbox", { name: "Edit bullet detail", exact: true });
  const rejected = "保留超限草稿以便修改".repeat(40);
  const openAndReject = async (byBlur = false) => {
    await slot.getByRole("button", { name: "Edit bullet detail", exact: true }).click();
    await expect(field).toHaveValue("Synthetic filler.");
    await field.fill(rejected);
    if (byBlur) await pitch.focus();
    else await field.press("Control+Enter");
    await expect(pitch.getByRole("alert")).toHaveText("Presentation deck exceeded schema or size limits; edit was not saved.");
    await expect(field).toBeFocused(); await expect(field).toHaveValue(rejected);
  };
  await openAndReject(true);
  await field.press("Escape"); await expect(field).toHaveCount(0); await expect(pitch).toBeVisible();
  await leavePitch(page);
  expect(await backup(page, testInfo, "after-inline-rejection-and-escape")).toEqual(before);
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await openAndReject();
  const accepted = "Reviewed source.";
  await field.fill(accepted); await field.press("Control+Enter");
  await expect(field).toHaveCount(0); await expect(pitch.getByRole("alert")).toHaveCount(0);
  await slot.getByRole("button", { name: "Edit bullet detail", exact: true }).click();
  await expect(field).toHaveValue(accepted); await field.press("Escape");
  await leavePitch(page);
  const after = await backup(page, testInfo, "after-inline-shortened-retry");
  const expected = structuredClone(before.sheets[0].pitchDeck!.slides);
  const firstBlock = expected[0].blocks[0];
  if (firstBlock.kind !== "bullets") throw new Error("Unexpected synthetic inline block");
  firstBlock.items[0].detail!.text = accepted; expected[0].userEdited = true;
  expect(after.sheets[0].pitchDeck!.slides).toEqual(expected);
  expect(after.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
  expect(bytes(after.sheets[0].pitchDeck)).toBeLessThanOrEqual(PITCH_DECK_MAX_JSON_BYTES);
});
