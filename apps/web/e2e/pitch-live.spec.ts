import { expect, test, type Page } from "@playwright/test";
import { compileSmartPitchDeck, computePitchTopicHashes, createDocument, createSheet, createTopic, richTextToPlainText, type MindmapDocument, type PitchSlideV2, type TopicCitation } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";
import { readBinaryDraft, verifyBinaryPersistence } from "./pitch-persistence-helpers.js";
import { expandSourceSections, openSourceEditor, openSourcePitch, saveSource, selectRawSlide, sourceBackup, sourceInput } from "./pitch-source-editor-helpers.js";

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
  await importPitchMap(page, doc);
  await expect(stage(page)).toContainText("Not for playback");
  return deck.deckId;
}

async function importPitchMap(page: Page, doc: MindmapDocument) {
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
}

function plainMap() {
  const children = ["Problem", "Audience", "Solution", "Pricing"].map(title => createTopic(title.toLowerCase(), title));
  return createDocument([createSheet("flat", "Launch plan", createTopic("root", "Launch plan", { children }))]);
}

test("keeps every branch of an auto-generated shared slide and remembers the selected path", async ({ page }) => {
  await importPitchMap(page, plainMap());
  await action(page, "start-map").click();
  const panel = page.locator("[data-pitch-map]");
  await expect(panel.locator("[data-pitch-branch]")).toHaveCount(4);
  for (const title of ["Pricing", "Audience"]) {
    const branch = panel.locator(`[data-pitch-branch="${title.toLowerCase()}"]`);
    await branch.click();
    const shared = panel.locator("[data-pitch-map-page]").filter({ hasText: "4 key themes" });
    await shared.click();
    await expect(stage(page)).toContainText(title);
    await expect(page.locator("[data-pitch-path]")).toContainText(title);
    await page.keyboard.press("m");
    await expect(branch).toHaveAttribute("aria-pressed", "true");
    await expect(shared).toHaveAttribute("aria-current", "step");
  }
});

test("does not flag an approved decision as a subsequent change when reopening an auto-generated deck", async ({ page }) => {
  await importPitchMap(page, plainMap());
  await action(page, "meeting").click();
  const review = page.locator("[data-meeting-review]");
  await review.locator('[data-meeting-add="decision"]').click();
  await review.getByLabel("Decision", { exact: true }).fill("Approve the trial");
  await action(page, "apply-meeting").click();
  await expect(review).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(action(page, "meeting")).toBeHidden();
  await openSourcePitch(page);
  await action(page, "meeting").click();
  await review.locator("summary").click();
  await expect(review).toContainText("Approve the trial");
  await expect(review).toContainText("No new or changed visible slides or sources");
  await expect(review.locator("[data-meeting-change]")).toHaveCount(0);
});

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

async function returnToStudio(page: Page, presenter: Page) {
  const back = presenter.getByRole("button", { name: "Back to Studio", exact: true });
  await expect(back).toBeVisible();
  await expect(action(page, "meeting")).toBeHidden();
  const closed = presenter.waitForEvent("close", { timeout: 5_000 });
  await Promise.race([closed, back.click()]);
  await closed;
  await expect(action(page, "meeting")).toBeVisible();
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
  await returnToStudio(page, reopened);
  await expect(action(page, "director")).toBeVisible();
  await expect(stage(page)).toContainText("Pilot results");
});

test("reviews only selected records, persists actionable decisions, and starts the next talk with changed slides", async ({ page }, testInfo) => {
  const deckId = await openLivePitch(page);
  await page.getByRole("button", { name: "Present", exact: true }).first().click();
  const presenter = await openCopilot(page);
  await presenter.getByRole("button", { name: "Evidence gap", exact: true }).click();
  await presenter.getByRole("textbox", { name: "Objection" }).fill("Private budget concern");
  await presenter.getByRole("button", { name: "Record", exact: true }).click();
  await presenter.getByRole("combobox").selectOption("decision");
  await presenter.getByRole("textbox", { name: "Decision" }).fill("Run the pilot");
  await presenter.getByRole("button", { name: "Record", exact: true }).click();
  await returnToStudio(page, presenter);
  await expect(page.locator("body")).not.toContainText(/Private budget concern|Run the pilot/);
  await action(page, "meeting").click();
  const review = page.locator("[data-meeting-review]");
  const row = (kind: string) => review.locator('[data-meeting-kind="' + kind + '"]');
  await expect(action(page, "apply-meeting")).toBeDisabled();
  await row("decision").getByRole("checkbox").check();
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  await expect.poll(async () => (await readBinaryDraft(page, deckId))?.document.sheets[0].rootTopic.children.length).toBe(3);
  await action(page, "meeting").click();
  await row("decision").getByRole("checkbox").check();
  await row("gap").getByRole("checkbox").check();
  await review.locator('[data-meeting-add="action"]').click();
  await row("action").getByLabel("Action", { exact: true }).fill("Schedule interviews");
  await row("action").getByLabel("Owner").fill("Morgan");
  await row("action").getByLabel("Due date").fill("2027-01-12");
  await action(page, "apply-meeting").click();
  await expect(review).toHaveCount(0);
  const saved = await sourceBackup(page, testInfo, "meeting-approved");
  const meeting = saved.sheets[0].rootTopic.children[3];
  expect(meeting.pitchMeeting?.pageHashes).toHaveLength(3);
  expect(meeting.children.map(group => richTextToPlainText(group.title))).toEqual(["Decision", "Evidence gap", "Action"]);
  expect(meeting.children[0].children[0].href).toEqual({ kind: "topic", target: "plan" });
  expect(meeting.children[2].children[0].task).toEqual({ status: "todo", owner: "Morgan", dueDate: "2027-01-12" });
  expect(JSON.stringify(meeting)).not.toMatch(/Private budget concern|Presenter only/);
  await verifyBinaryPersistence(page, testInfo, "meeting-stored", saved);
  await page.reload();
  await expect(page.getByRole("application")).toBeVisible();
  await openSourcePitch(page);
  await action(page, "meeting").click();
  await expect(review).toContainText("No new or changed visible slides or sources");
  await review.locator("summary").click();
  await expect(review).toContainText("Schedule interviews · Morgan · 2027-01-12");
  await page.keyboard.press("Escape");
  await selectRawSlide(page, 3);
  await openSourceEditor(page);
  await expandSourceSections(page);
  await sourceInput(page, "headline").fill("Rollout approved");
  await saveSource(page);
  await action(page, "meeting").click();
  const changed = review.locator("[data-meeting-change]");
  await expect(changed).toHaveCount(1);
  await expect(changed).toHaveAttribute("data-meeting-change", "3");
  await expect(changed).toContainText("Rollout approved");
  await action(page, "start-changes").click();
  await expect(stage(page)).toContainText("Rollout approved");
  await page.keyboard.press("ArrowRight");
  await expect(stage(page)).toContainText("Pilot scope");
  await page.keyboard.press("Escape");
  await expect(stage(page)).toContainText("Pilot scope");
});

test("opens a styled offline presenter window without refetching stylesheets", async ({ page, context }) => {
  await openLivePitch(page);
  await page.getByRole("button", { name: "Present", exact: true }).first().click();
  const requested: string[] = [];
  context.on("request", request => { if (request.resourceType() === "stylesheet") requested.push(request.url()); });
  await context.setOffline(true);
  try {
    const presenter = await openCopilot(page);
    await expect(presenter.locator("[data-pitch-copilot] > header")).toHaveCSS("display", "flex");
    await expect(presenter.getByRole("button", { name: "Record", exact: true })).toHaveCSS("min-height", "44px");
    await presenter.locator("[data-copilot-jump]").click();
    await expect(stage(page)).toContainText("Pilot results");
    await expect(presenter.getByText(/^Source evidence is missing/)).toHaveCount(1);
    await expect(page.locator("body")).not.toContainText("Presenter only");
    await returnToStudio(page, presenter);
    expect(requested).toEqual([]);
  } finally {
    await context.setOffline(false);
  }
});
