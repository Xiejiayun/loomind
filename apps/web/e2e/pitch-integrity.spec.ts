import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect, test, type Page, type Route, type TestInfo } from "@playwright/test";
import {
  compileSmartPitchDeck, createDocument, createSheet, createTopic,
  type MindmapDocument, type PitchIntentConfig, type PitchOutline, type PitchSlideV2,
} from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

const partialHeadline = "Generated opening draft";

function slide(id: string, headline: string): PitchSlideV2 {
  return {
    slideId: id, archetype: "structured-list", headline, headlineEpistemic: "synthesis",
    blocks: [{
      kind: "bullets", id: `${id}-bullets`, items: [{
        lead: "Reviewed evidence", detail: { text: "Discuss the next step", epistemic: "synthesis", sourceRefs: [] },
      }],
    }],
    speakerNotes: { talkingPoints: ["Preserve the review context."], caveatsAndSources: [] },
    sourceTopicIds: ["integrity-root"], sourceHashes: {},
  };
}

function outline(intent: PitchIntentConfig): PitchOutline {
  return {
    deckTitle: "New generated presentation", governingThought: "Evidence guides the delivery decision.", intent,
    slides: [partialHeadline, "Generated supporting evidence", "Generated decision"].map((headline, index) => ({
      slideId: `planned-${index}`, order: index, scqaStage: (["situation", "evidence", "action"] as const)[index],
      archetype: "structured-list", headline, objective: "Review the next step.", sourceTopicIds: ["integrity-root"],
    })),
  };
}

function eventStream(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function downloadBackup(page: Page, testInfo: TestInfo, name: string): Promise<MindmapDocument> {
  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Loomind full backup/ }).click();
  const output = testInfo.outputPath(`${name}.loomind.json`);
  await (await downloading).saveAs(output);
  const document = JSON.parse(await readFile(output, "utf8")) as MindmapDocument;
  await exporting.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(exporting).toBeHidden();
  return document;
}

async function openPitch(page: Page, headline: string) {
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeFocused();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText(headline);
}

async function openSavedPitch(page: Page, testInfo: TestInfo) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const root = createTopic("integrity-root", "Review proposal", {
    children: [createTopic("evidence", "Reviewed evidence")],
  });
  const doc = createDocument([createSheet("integrity", "Review proposal", root)]);
  const deck = compileSmartPitchDeck(doc, { sheetId: "integrity", locale: "en" });
  deck.slides = [slide("saved-decision", "Original decision"), slide("saved-delivery", "Delivery plan")];
  doc.sheets[0].pitchDeck = deck;
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "saved-pitch.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  // Compare actual exports so import normalization cannot hide an AI overwrite.
  const before = await downloadBackup(page, testInfo, "before-ai");
  await openPitch(page, "Original decision");
  return before;
}

async function approveThreeSlides(page: Page, synthesize: (route: Route) => Promise<void>) {
  await page.route("**/api/ai/stream", async (route) => {
    const request = route.request().postDataJSON();
    if (request.intent === "pitch_outline") {
      await route.fulfill({ contentType: "text/event-stream", body:
        eventStream("pitch_outline", outline(request.pitchPayload.intent)) +
        eventStream("done", { summary: "Controlled storyboard fixture", appliedCount: 0 }),
      });
    } else if (request.intent === "pitch_synthesize") {
      expect(request.pitchPayload.outline.slides.map((item: { slideId: string }) => item.slideId))
        .toEqual(["planned-0", "planned-1", "planned-2"]);
      await synthesize(route);
    } else {
      await route.fallback();
    }
  });
  await page.getByRole("button", { name: "Storyboard", exact: true }).click();
  await page.getByRole("button", { name: "AI Synthesize Storyboard", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove outline slide", exact: true })).toHaveCount(3);
  await page.getByRole("button", { name: "Generate Deck", exact: true }).click();
}

async function leavePitch(page: Page) {
  await page.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeHidden();
}

async function openPartialStream(origin: string) {
  let disconnected = false;
  let requests = 0;
  const server = createServer((request, response) => {
    const headers = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Loomind-Locale",
    };
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers);
      response.end();
      return;
    }
    requests += 1;
    request.resume();
    response.writeHead(200, { ...headers, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    response.on("close", () => { disconnected = true; });
    // Keep the actual HTTP body open after the first page so Stop aborts a live
    // reader. route.fulfill would close the body before the user could stop it.
    response.write(eventStream("pitch_slide", { index: 0, total: 3, slide: slide("planned-0", partialHeadline) }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local TCP stream fixture");
  return {
    url: `http://127.0.0.1:${address.port}/api/ai/stream`,
    wasDisconnected: () => disconnected,
    requestCount: () => requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

test("an incomplete generated deck reports missing slides and preserves the saved presentation", async ({ page }, testInfo) => {
  const before = await openSavedPitch(page, testInfo);
  await approveThreeSlides(page, async (route) => {
    await route.fulfill({ contentType: "text/event-stream", body:
      eventStream("pitch_slide", { index: 0, total: 3, slide: slide("planned-0", partialHeadline) }) +
      eventStream("done", { summary: "Controlled stream ended early", appliedCount: 0 }),
    });
  });
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  await expect(pitch.getByRole("alert")).toContainText("received 1 of 3 slides. Missing slides: 2, 3.");
  const stage = page.locator(".mindmap-pitch-slide");
  await expect(stage).toContainText("Original decision");
  await expect(stage).not.toContainText(partialHeadline);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Next slide", exact: true }).click();
  await expect(stage).toContainText("Delivery plan");
  await leavePitch(page);
  expect(await downloadBackup(page, testInfo, "after-incomplete-ai")).toEqual(before);
  await openPitch(page, "Original decision");
});

test("explicit Stop aborts the live transport and keeps the generated partial draft", async ({ page }, testInfo) => {
  const before = await openSavedPitch(page, testInfo);
  const stream = await openPartialStream(new URL(page.url()).origin);
  try {
    await approveThreeSlides(page, (route) => route.continue({ url: stream.url }));
    const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
    const stage = page.locator(".mindmap-pitch-slide");
    await expect(stage).toContainText(partialHeadline);
    await expect(pitch.getByText("Streaming slides (1/3)…", { exact: true })).toBeVisible();
    await pitch.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(stream.wasDisconnected).toBe(true);
    expect(stream.requestCount()).toBe(1);
    await expect(pitch.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(pitch.getByText("Streaming slides (1/3)…", { exact: true })).toBeHidden();
    await expect(pitch.getByRole("alert")).toHaveCount(0);
    await expect(stage).toContainText(partialHeadline);
    await leavePitch(page);
    const after = await downloadBackup(page, testInfo, "after-stopped-ai");
    expect(after.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
    expect(after.sheets[0].pitchDeck?.slides.map((item) => item.headline)).toEqual([partialHeadline]);
    await openPitch(page, partialHeadline);
    await expect(page.getByRole("button", { name: "Next slide", exact: true })).toBeDisabled();
  } finally {
    await stream.close();
  }
});
