import { expect, test, type Page } from "@playwright/test";
import { compileSmartPitchDeck, computePitchTopicHashes, createDocument, createSheet, createTopic, type PitchSlideV2 } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

const stage = (page: Page) => page.locator(".mindmap-pitch-slide");
const action = (page: Page, name: string) => page.locator(`[data-pitch-action="${name}"]`);

async function openLivePitch(page: Page) {
  const root = createTopic("review", "Launch review", { children: [
    createTopic("private", "Private appendix"),
    createTopic("plan", "Pilot plan", { children: [createTopic("pilot", "First cohort")] }),
    createTopic("outcome", "Decision"),
  ] });
  const doc = createDocument([createSheet("live", "Launch review", root)]);
  const sheet = doc.sheets[0];
  const hashes = computePitchTopicHashes(sheet);
  const deck = compileSmartPitchDeck(doc, { sheetId: sheet.id, locale: "en" });
  deck.slides = ["private", "plan", "pilot", "outcome"].map((id, index): PitchSlideV2 => ({
    slideId: id, headline: ["Not for playback", "Pilot scope", "Pilot results", "Approve rollout"][index],
    archetype: "bento-grid", variant: "bento-2x2", headlineEpistemic: "synthesis", hidden: index === 0,
    blocks: [{ kind: "cards", id: "points", items: [{ id: "point", title: "Context",
      body: { text: "Review the proposal", epistemic: "synthesis", sourceRefs: [] } }] }],
    sourceTopicIds: [id], sourceHashes: { [id]: hashes[id] },
    speakerNotes: { talkingPoints: ["Presenter only"], caveatsAndSources: [], estimatedSeconds: 90 },
  }));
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
