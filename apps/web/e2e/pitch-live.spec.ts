import { expect, test, type Page } from "@playwright/test";
import { compileSmartPitchDeck, computePitchTopicHashes, createDocument, createSheet, createTopic, type PitchSlideV2, type TopicCitation } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

const stage = (page: Page) => page.locator(".mindmap-pitch-slide");
const action = (page: Page, name: string) => page.locator(`[data-pitch-action="${name}"]`);

async function openLivePitch(page: Page) {
  const citation: TopicCitation = { id: "pilot-report", sourceName: "Pilot interviews", sourceKind: "pdf", locator: "p. 7", quote: "Three participants completed the task." };
  const root = createTopic("review", "Launch review", { children: [
    createTopic("private", "Private appendix"),
    createTopic("plan", "Pilot plan", { children: [createTopic("pilot", "First cohort", { provenance: { origin: "source", citations: [citation] } })] }),
    createTopic("outcome", "Decision"),
  ] });
  const doc = createDocument([createSheet("live", "Launch review", root)]);
  const sheet = doc.sheets[0];
  sheet.relationships.push({ id: "challenge", fromId: "outcome", toId: "pilot", semanticKind: "contradicts" });
  const hashes = computePitchTopicHashes(sheet);
  const deck = compileSmartPitchDeck(doc, { sheetId: sheet.id, locale: "en" });
  deck.slides = ["private", "plan", "pilot", "outcome"].map((id, index): PitchSlideV2 => ({
    slideId: id, headline: ["Not for playback", "Pilot scope", "Pilot results", "Approve rollout"][index],
    scqaStage: id === "plan" ? "situation" : id === "outcome" ? "answer" : "evidence",
    archetype: "bento-grid", variant: "bento-2x2", headlineEpistemic: "synthesis", hidden: index === 0,
    blocks: [{ kind: "cards", id: "points", items: [{ id: "point", title: "Context",
      body: { text: "Review the proposal", epistemic: "synthesis", sourceRefs: [] } }] }],
    sourceTopicIds: [id], sourceHashes: { [id]: hashes[id] },
    speakerNotes: { talkingPoints: ["Presenter only"], caveatsAndSources: [], estimatedSeconds: 90 },
  }));
  deck.slides[2] = {
    ...deck.slides[2], archetype: "kpi-scorecard", variant: "kpi-row", sourceCitations: [citation],
    blocks: [{ kind: "cards", id: "pilot-data", items: [{ id: "cohort", title: "Completed",
      metric: { value: "3", sample: "12 interviews" }, body: { text: "Completed the task", epistemic: "source",
        sourceRefs: [{ topicId: "pilot", field: "citation", citationId: citation.id, locator: citation.locator }] } }] }],
  };
  deck.qaBrief = [{ id: "qa-review", persona: "Sponsor", question: "What limits this pilot?", relatedSlideIds: ["plan"],
    suggestedAnswer: { text: "Review eligibility", epistemic: "synthesis", sourceRefs: [] }, prepGap: "Confirm eligibility criteria" }];
  sheet.pitchDeck = deck;
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "launch.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  const pitch = page.getByRole("button", { name: "Pitch", exact: true });
  if (!await pitch.isVisible()) await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  await pitch.click();
  await expect(stage(page)).toContainText("Not for playback");
}

test("explores a living map and returns to the correct non-hidden studio page", async ({ page }) => {
  await openLivePitch(page);
  await action(page, "start-map").click();
  const panel = page.locator("[data-pitch-map]");
  await expect(panel).toContainText("First cohort");
  await expect(panel).not.toContainText(/Private appendix|Not for playback|Presenter only/);
  await panel.locator('[data-pitch-branch="outcome"]').click();
  await panel.locator('[data-pitch-map-page="2"]').click();
  await expect(stage(page)).toContainText("Approve rollout");
  await expect(page.locator("[data-pitch-path]")).toContainText("Decision");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("[data-pitch-path]")).toContainText("Pilot plan");
  await page.keyboard.press("m");
  await expect(panel.locator('[aria-current="step"]')).toContainText("Pilot results");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.locator('[data-pitch-mode="present"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(action(page, "start-map")).toBeVisible();
  await expect(stage(page)).toContainText("Pilot results");
});

test("inspects an actual metric and an uncited page without revealing presenter notes", async ({ page }) => {
  await openLivePitch(page);
  await page.getByRole("button", { name: "Present", exact: true }).first().click();
  await action(page, "deep-dive").click();
  const dive = page.locator("[data-pitch-dive]");
  await expect(dive).toContainText("A direct citation is missing");
  await expect(dive).toContainText("First cohort");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  const value = stage(page).getByRole("button", { name: "3", exact: true });
  await value.click();
  await expect(dive).toContainText("12 interviews");
  await expect(dive).toContainText("Decision");
  await expect(dive).not.toContainText(/Private appendix|Presenter only/);
  await dive.getByText(/Pilot interviews/).click();
  await expect(dive.getByText("Three participants completed the task.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(value).toBeFocused();
  await expect(stage(page)).toContainText("Pilot results");
});

test("directs the original deck, keeps the current page when shortening, and reveals a lesson in steps", async ({ page }) => {
  await openLivePitch(page);
  await action(page, "director").click();
  await expect(page.locator("[data-pitch-route]")).toHaveCount(5);
  await page.locator('[data-pitch-route="quick"]').click();
  const route = page.locator("[data-pitch-route-page]");
  await expect(route.first()).toContainText("Approve rollout");
  await expect(route).toHaveCount(2);
  await action(page, "start-route").click();
  await expect(stage(page)).toContainText("Approve rollout");
  await action(page, "two-minutes").click();
  await expect(page.locator("[data-pitch-shortened]")).toBeVisible();
  await expect(stage(page)).toContainText("Approve rollout");
  await page.keyboard.press("ArrowRight");
  await expect(stage(page)).toContainText("Pilot results");
  await page.keyboard.press("Escape");
  await expect(stage(page)).toContainText("Pilot results");
  await action(page, "director").click();
  await page.locator('[data-pitch-route="teach"]').click();
  await action(page, "start-route").click();
  await expect(stage(page)).toContainText("Pilot scope");
  await expect(stage(page)).not.toContainText("Review the proposal");
  await action(page, "reveal").click();
  await expect(stage(page)).toContainText("Review the proposal");
  await page.keyboard.press("ArrowRight");
  await expect(stage(page)).toContainText("Pilot results");
  await page.keyboard.press("Escape");
  await action(page, "director").click();
  await page.locator('[data-pitch-route="explore"]').click();
  await action(page, "start-route").click();
  await expect(page.locator("[data-pitch-map]")).toBeVisible();
});

async function openCopilot(page: Page) {
  const opened = page.waitForEvent("popup");
  await action(page, "copilot").click();
  const presenter = await opened;
  await expect(presenter.locator("[data-pitch-copilot]")).toBeVisible();
  return presenter;
}

test("isolates speaker notes, pacing, Q&A and live objections from the audience while driving the deck", async ({ page }) => {
  await openLivePitch(page);
  await page.getByRole("button", { name: "Present", exact: true }).first().click();
  const presenter = await openCopilot(page);
  await expect(presenter.getByText("Presenter only")).toBeVisible();
  await expect(presenter.getByText(/What limits this pilot/)).toBeVisible();
  await expect(presenter.locator("[data-copilot-pace]")).toBeVisible();
  await presenter.getByRole("button", { name: "Evidence gap", exact: true }).click();
  await presenter.getByRole("textbox", { name: "Objection" }).fill("Discuss pricing privately");
  await presenter.getByRole("button", { name: "Record", exact: true }).click();
  await expect(presenter.getByText("Discuss pricing privately")).toBeVisible();
  await page.keyboard.press("n");
  await expect(page.locator("body")).not.toContainText(/Presenter only|Discuss pricing privately|What limits this pilot|Confirm eligibility criteria/);
  await presenter.locator("[data-copilot-jump]").click();
  await expect(stage(page)).toContainText("Pilot results");
  await expect(presenter.locator("[data-copilot-jump]")).toContainText("Approve rollout");
  await presenter.close();
  await expect(action(page, "copilot")).toBeVisible();
  const reopened = await openCopilot(page);
  await expect(reopened.getByText("Discuss pricing privately")).toBeVisible();
  await reopened.getByRole("button", { name: "Back to Studio" }).click();
  await expect.poll(() => reopened.isClosed()).toBe(true);
  await expect(action(page, "director")).toBeVisible();
  await expect(stage(page)).toContainText("Pilot results");
});
