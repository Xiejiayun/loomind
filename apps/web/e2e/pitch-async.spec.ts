import { expect, test, type Page, type Route } from "@playwright/test";
import { compileSmartPitchDeck, createDocument, createSheet, createTopic, type PitchSlideV2 } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

async function openAsyncPitch(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const root = createTopic("async-root", "Review proposal", {
    children: [createTopic("evidence", "Reviewed evidence")],
  });
  const doc = createDocument([createSheet("async-sheet", "Review proposal", root)]);
  const deck = compileSmartPitchDeck(doc, { sheetId: "async-sheet", locale: "en" });
  deck.slides = ["Original decision", "Delivery plan"].map((headline, index): PitchSlideV2 => ({
    ...deck.slides[0],
    slideId: `async-slide-${index}`,
    archetype: "bento-grid",
    variant: "bento-2x2",
    headline,
    headlineEpistemic: "synthesis",
    blocks: [{
      kind: "cards", id: `async-block-${index}`, items: [{
        id: `async-card-${index}`, title: "Reviewed evidence",
        body: { text: "Discuss the next step", epistemic: "synthesis", sourceRefs: [] },
      }],
    }],
    speakerNotes: { openingHook: `Opening ${index}`, talkingPoints: [], caveatsAndSources: [] },
  }));
  doc.sheets[0].pitchDeck = deck;
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "pitch-async.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Original decision");
  await expect(page.getByRole("button", { name: "AI Refine", exact: true })).toBeVisible();
}

function eventStream(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\nevent: done\ndata: {"summary":"Controlled Pitch fixture","appliedCount":0}\n\n`;
}

async function returnSlidePatch(route: Route, headline: string) {
  const slide = route.request().postDataJSON().pitchPayload.slide as PitchSlideV2;
  await route.fulfill({ contentType: "text/event-stream", body: eventStream("pitch_slide_patch", {
    slideId: slide.slideId, slide: { ...slide, headline, headlineEpistemic: "synthesis" },
  }) });
}

async function startRefine(page: Page) {
  await page.getByRole("button", { name: "AI Refine", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sharpen Takeaway", exact: true }).click();
}

test("dismissed gap research is cancelled and cannot replace a later result", async ({ page }) => {
  await openAsyncPitch(page);
  const routes: Route[] = [];
  await page.route("**/api/ai/stream", (route) => { routes.push(route); });
  const research = page.getByRole("button", { name: "Research Gap (Web)", exact: true });
  await research.click();
  await expect.poll(() => routes.length).toBe(1);
  expect(routes[0].request().postDataJSON().intent).toBe("pitch_research_gap");
  await expect(page.getByText("Researching grounded sources…", { exact: true })).toBeVisible();
  const cancelled = page.waitForEvent("requestfailed", { predicate: (request) => request === routes[0].request() });
  await page.getByText("Web Gap Research Candidate", { exact: true }).locator("..").getByRole("button", { name: "Close", exact: true }).click();
  await cancelled;
  await expect(page.getByText("Web Gap Research Candidate", { exact: true })).toBeHidden();

  await research.click();
  await expect.poll(() => routes.length).toBe(2);
  const result = (route: Route, candidateText: string) => ({
    ...route.request().postDataJSON().pitchPayload.gapQuery,
    candidateText, epistemic: "synthesis", citations: [], usedWebSearch: false,
  });
  // Deliver the newer response first, then the obsolete network response.
  await routes[1].fulfill({ contentType: "text/event-stream", body: eventStream("pitch_gap_result", result(routes[1], "Current research candidate")) });
  await expect(page.getByText("Current research candidate", { exact: true })).toBeVisible();
  await routes[0].fulfill({ contentType: "text/event-stream", body: eventStream("pitch_gap_result", result(routes[0], "Obsolete research candidate")) });
  await expect(page.getByText("Obsolete research candidate", { exact: true })).toBeHidden();
  await expect(page.getByText("Current research candidate", { exact: true })).toBeVisible();
});

test("navigating away cancels a slide rewrite and the next slide can be refined independently", async ({ page }) => {
  await openAsyncPitch(page);
  const routes: Route[] = [];
  await page.route("**/api/ai/stream", (route) => { routes.push(route); });
  await startRefine(page);
  await expect.poll(() => routes.length).toBe(1);
  expect(routes[0].request().postDataJSON().pitchPayload.slide.slideId).toBe("async-slide-0");
  const cancelled = page.waitForEvent("requestfailed", { predicate: (request) => request === routes[0].request() });
  await page.getByRole("button", { name: "Next slide", exact: true }).click();
  await cancelled;
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Delivery plan");
  await startRefine(page);
  await expect.poll(() => routes.length).toBe(2);
  expect(routes[1].request().postDataJSON().pitchPayload.slide.slideId).toBe("async-slide-1");
  await returnSlidePatch(routes[1], "Refined delivery plan");
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Refined delivery plan");
  await returnSlidePatch(routes[0], "Obsolete decision rewrite");
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Refined delivery plan");
  await page.getByRole("button", { name: "Previous slide", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Original decision");
  await expect(page.locator(".mindmap-pitch-slide")).not.toContainText("Obsolete decision rewrite");
});

test("a manual edit supersedes an in-flight rewrite of the same slide", async ({ page }) => {
  await openAsyncPitch(page);
  const routes: Route[] = [];
  await page.route("**/api/ai/stream", (route) => { routes.push(route); });
  await startRefine(page);
  await expect.poll(() => routes.length).toBe(1);
  const cancelled = page.waitForEvent("requestfailed", { predicate: (request) => request === routes[0].request() });
  const stage = page.locator(".mindmap-pitch-slide");
  await stage.getByRole("button", { name: "Edit slide headline", exact: true }).click();
  await stage.getByRole("textbox", { name: "Edit slide headline", exact: true }).fill("Manually approved decision");
  await stage.getByRole("textbox", { name: "Edit slide headline", exact: true }).press("Enter");
  await cancelled;
  await returnSlidePatch(routes[0], "Obsolete manual overwrite");
  await expect(stage).toContainText("Manually approved decision");
  await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "AI Refine", exact: true })).toBeEnabled();
});

test("hiding a slide supersedes a rewrite instead of allowing it to unhide the slide", async ({ page }) => {
  await openAsyncPitch(page);
  const routes: Route[] = [];
  await page.route("**/api/ai/stream", (route) => { routes.push(route); });
  await startRefine(page);
  await expect.poll(() => routes.length).toBe(1);
  const cancelled = page.waitForEvent("requestfailed", { predicate: (request) => request === routes[0].request() });
  await page.getByRole("button", { name: "Skip slide in presentation", exact: true }).first().click();
  await cancelled;
  await returnSlidePatch(routes[0], "Obsolete visible slide");
  await expect(page.getByRole("button", { name: "Include slide in presentation", exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeHidden();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Original decision");
});

test("invalid slide images show an error and a valid retry can be applied", async ({ page }) => {
  await openAsyncPitch(page);
  const stage = page.locator(".mindmap-pitch-slide");
  await stage.getByRole("button", { name: "Image", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose or Replace Slide Visual", exact: true });
  const upload = picker.locator("input[type=file]");
  await upload.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("Not a PNG image") });
  await expect(picker.getByRole("alert")).toHaveText("This image could not be read. Choose a valid image and try again.");
  await expect(upload).toBeEnabled();
  // A real SVG exercises the supported upload contract as well as retry cleanup.
  await upload.setInputFiles({
    name: "checked.svg", mimeType: "image/svg+xml",
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#2563eb"/></svg>'),
  });
  await expect(picker).toBeHidden();
  await expect(stage.locator('img[src^="data:image/"]')).toBeVisible();
});
