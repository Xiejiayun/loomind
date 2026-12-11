import { readFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { createDocument, createSheet, createTopic, type MindmapDocument } from "@mindmap/core/model";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

async function importAndOpenPitch(page: Page, doc: MindmapDocument) {
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "pitch-content.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeFocused();
  await expect(page.locator(".mindmap-pitch-slide")).toBeVisible();
}

async function nextSlide(page: Page) {
  const slide = page.locator(".mindmap-pitch-slide [data-pitch-slide-id]");
  const previousId = await slide.getAttribute("data-pitch-slide-id");
  await page.getByRole("button", { name: "Next slide", exact: true }).click();
  await expect(slide).not.toHaveAttribute("data-pitch-slide-id", previousId!);
}

async function expectSourceUnchanged(page: Page, doc: MindmapDocument, testInfo: TestInfo) {
  await page.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeHidden();
  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Loomind full backup/ }).click();
  const output = testInfo.outputPath("after-pitch.loomind.json");
  await (await downloading).saveAs(output);
  const exported = JSON.parse(await readFile(output, "utf8")) as MindmapDocument;
  expect(exported.sheets[0].rootTopic).toEqual(doc.sheets[0].rootTopic);
  expect(exported.sheets[0].pitchPlan).toEqual(doc.sheets[0].pitchPlan);
  expect(exported.sheets[0].pitchDeck).toBeUndefined();
}

test("shows all seven timeline milestones in order and keeps the source map intact", async ({ page }, testInfo) => {
  const milestones = [
    "Milestone 1: Discovery", "Milestone 2: Design", "Milestone 3: Prototype", "Milestone 4: Review",
    "Milestone 5: Build", "Milestone 6: Validation", "Milestone 7: Launch",
  ];
  const root = createTopic("root", "Delivery review", {
    children: [createTopic("roadmap", "Delivery milestones", {
      structure: "timeline",
      children: milestones.map((title, index) => createTopic(`milestone-${index + 1}`, title, {
        task: { status: "todo", dueDate: `2027-01-0${index + 1}` },
        note: { format: "markdown", text: `Acceptance evidence for milestone ${index + 1}` },
      })),
    })],
  });
  const doc = createDocument([createSheet("delivery", "Delivery review", root)]);
  await importAndOpenPitch(page, doc);
  const stage = page.locator(".mindmap-pitch-slide");
  const timelinePages: string[][] = [];
  for (let visited = 0; visited < 30; visited += 1) {
    if (await stage.locator("[data-pitch-archetype='timeline-roadmap']").count()) {
      timelinePages.push(await stage.getByText(/^Milestone [1-7]:/).allTextContents());
    }
    if (await page.getByRole("button", { name: "Next slide", exact: true }).isDisabled()) break;
    await nextSlide(page);
  }
  await expect(page.getByRole("button", { name: "Next slide", exact: true })).toBeDisabled();
  expect(timelinePages).toEqual([milestones.slice(0, 5), milestones.slice(5)]);
  await expectSourceUnchanged(page, doc, testInfo);
});

test("honors legacy slide order, hidden branches and custom titles without rewriting the map", async ({ page }, testInfo) => {
  const sheet = createSheet("legacy", "Release review", createTopic("root", "Release review", {
    children: [
      createTopic("context", "Original context title", {
        children: [createTopic("context-detail", "Customer feedback informed the release")],
      }),
      createTopic("hidden", "Confidential draft", {
        children: [createTopic("hidden-detail", "Do not include this unfinished proposal")],
      }),
      createTopic("decision", "Original decision title", {
        children: [createTopic("decision-detail", "Approve the reviewed delivery scope")],
      }),
    ],
  }));
  sheet.pitchPlan = {
    slides: [
      { id: "decision-first", topicId: "decision", customTitle: "Decision comes first", customNote: "Ask the team to confirm the reviewed scope." },
      { id: "context-second", topicId: "context", customTitle: "Supporting context comes next" },
      { id: "omit-draft", topicId: "hidden", hidden: true },
    ],
  };
  const doc = createDocument([sheet]);
  await importAndOpenPitch(page, doc);
  const stage = page.locator(".mindmap-pitch-slide");
  const expectHiddenDraftExcluded = async () => {
    await expect(stage).not.toContainText("Confidential draft");
    await expect(stage).not.toContainText("Do not include this unfinished proposal");
  };
  await expectHiddenDraftExcluded();
  await nextSlide(page);
  await expect(stage.getByText("Decision comes first", { exact: true })).toBeVisible();
  await expect(stage).toContainText("Approve the reviewed delivery scope");
  await expectHiddenDraftExcluded();
  await page.getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await expect(page.locator('[data-pitch-script="current"] [data-pitch-script-field="talkingPoints"] [data-pitch-script-index="0"]'))
    .toContainText("Ask the team to confirm the reviewed scope.");
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true }).locator("textarea")).toHaveCount(0);
  await page.getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await nextSlide(page);
  await expect(stage.getByText("Supporting context comes next", { exact: true })).toBeVisible();
  await expect(stage).toContainText("Customer feedback informed the release");
  await expectHiddenDraftExcluded();
  await expect(page.getByRole("button", { name: "Next slide", exact: true })).toBeDisabled();
  await expectSourceUnchanged(page, doc, testInfo);
});
