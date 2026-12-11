import { readFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import {
  collectPitchSlideGrounding, createDocument, createSheet, createTopic, inspectPitchExportReadiness,
  type PitchDeckV2, type PitchSlideV2,
} from "@mindmap/core";
import { chartBackup, expectCompleteChartDescription, sourceChart } from "./pitch-chart-helpers.js";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

const authoredNote = "Discuss the original measurement method before approving changes.";

function fixture(archetype: "split-insight-visual" | "structured-list") {
  const doc = createDocument([createSheet("sensor-sheet", "Sensor measurements", createTopic("root", "Sensor measurements", {
    children: [createTopic("comparison", "Sensor comparison", { children: [120, 240].map((value, index) =>
      createTopic(`sensor-${index}`, `Sensor ${"AB"[index]}`, {
        properties: [{ key: "Latency", value: `${value}ms`, kind: "number" }],
      })),
    })],
  }))]);
  // An old manually authored chart is not an implicit request to run AI verification.
  const original: PitchSlideV2 = {
    slideId: "saved-chart", archetype, headline: "Original authored chart", headlineEpistemic: "synthesis",
    blocks: [{ kind: "visual-media", id: "chart", mediaKind: "chart", chartType: "col", unit: "ms",
      categories: ["Authored group A", "Authored group B"], series: [{ name: "Latency", values: [777, 888] }] }],
    speakerNotes: { talkingPoints: [authoredNote], caveatsAndSources: ["Original author caveat."] },
    sourceTopicIds: [], sourceHashes: {},
  };
  const sibling: PitchSlideV2 = {
    slideId: "untouched", archetype: "structured-list", headline: "Untouched delivery decision", headlineEpistemic: "synthesis",
    blocks: [{ kind: "bullets", id: "decision", items: [{ lead: "Review the measurement method." }] }],
    speakerNotes: { talkingPoints: ["Keep the original delivery decision."], caveatsAndSources: [] },
    sourceTopicIds: [], sourceHashes: {},
  };
  const deck: PitchDeckV2 = {
    version: 2, deckId: "saved-measurements", title: "Synthetic sensor review", mode: "hybrid_edited",
    theme: { themeId: "editorial-porcelain" }, generatedAt: "2026-12-12T00:00:00.000Z", slides: [original, sibling],
  };
  doc.sheets[0].pitchDeck = deck;
  return doc;
}

async function openPitch(page: Page) {
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeVisible();
}

async function leavePitch(page: Page) {
  await page.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeHidden();
}

async function proposeSwappedChart(page: Page) {
  await page.getByRole("button", { name: "AI Refine", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sharpen Takeaway", exact: true }).click();
  await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeVisible();
  const stage = page.locator(".mindmap-pitch-slide");
  await expect(stage.locator("svg[data-chart-state]")).toHaveCount(0);
  await expect(stage).toContainText("Chart Source Verification Needed");
  await expect(stage.locator('[data-pitch-verification-warning="true"]')).toBeVisible();
}

async function exportQuarantinedPptx(page: Page, testInfo: TestInfo) {
  await page.getByRole("button", { name: "Export .pptx", exact: true }).click();
  const readiness = page.getByRole("alertdialog", { name: "Pre-Export Verification Check", exact: true });
  await expect(readiness).toBeVisible();
  const pending = page.waitForEvent("download");
  await readiness.getByRole("button", { name: "Export .pptx Anyway", exact: true }).click();
  const path = testInfo.outputPath("SYNTHETIC-quarantined-chart.pptx");
  await (await pending).saveAs(path);
  const files = unzipSync(await readFile(path));
  expect(Object.keys(files).filter(name => /^ppt\/charts\/chart\d+\.xml$/.test(name))).toEqual([]);
  expect(strFromU8(files["ppt/slides/slide1.xml"])).toContain("Needs verification");
  expect(strFromU8(files["ppt/notesSlides/notesSlide1.xml"])).toContain("Chart source association is unverified.");
  expect(strFromU8(files["ppt/notesSlides/notesSlide1.xml"])).toContain(authoredNote);
}

for (const archetype of ["split-insight-visual", "structured-list"] as const) {
  test(`captionless ${archetype} chart proposal preserves Before/Discard and accepts only its target`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    const doc = fixture(archetype);
    await openBlankEditor(page);
    const importing = await openFileDialog(page, "Import");
    await importing.locator("input[type=file]").setInputFiles({
      name: "SYNTHETIC-chart-grounding.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
    });
    await confirmImport(importing);
    await expect(importing).toBeHidden();
    const before = await chartBackup(page, testInfo, "before-proposal");
    expect(before.sheets[0].pitchDeck!.slides).toEqual(doc.sheets[0].pitchDeck!.slides);

    let requests = 0;
    await page.route("**/api/ai/stream", async route => {
      const request = route.request().postDataJSON();
      expect(request.intent).toBe("pitch_slide_op");
      const original = request.pitchPayload.slide as PitchSlideV2;
      expect(original).toEqual(before.sheets[0].pitchDeck!.slides[0]);
      requests++;
      const proposal: PitchSlideV2 = {
        ...original, headline: "Proposed measured latency", sourceTopicIds: ["root"],
        blocks: [{ kind: "visual-media", id: "proposed-chart", mediaKind: "chart", chartType: "col", unit: "ms",
          categories: ["Sensor A", "Sensor B"], series: [{ name: "Latency", values: [240, 120] }] }],
      };
      await route.fulfill({ contentType: "text/event-stream", body:
        `event: pitch_slide_patch\ndata: ${JSON.stringify({ slideId: original.slideId, slide: proposal })}\n\n` +
        'event: done\ndata: {"summary":"Controlled chart association fixture","appliedCount":0}\n\n',
      });
    });

    await openPitch(page);
    const stage = page.locator(".mindmap-pitch-slide");
    await expect(stage.locator("svg[data-chart-state]")).toHaveAttribute("data-chart-state", "ready");
    expectCompleteChartDescription(await stage.locator("svg[data-chart-state] desc").textContent() ?? "", sourceChart(before.sheets[0].pitchDeck!.slides[0]));
    await proposeSwappedChart(page);
    await page.getByRole("button", { name: "Before", exact: true }).click();
    await expect(stage).toContainText("Original authored chart");
    expectCompleteChartDescription(await stage.locator("svg[data-chart-state] desc").textContent() ?? "", sourceChart(before.sheets[0].pitchDeck!.slides[0]));
    await expect(stage.locator('[data-pitch-verification-warning="true"]')).toHaveCount(0);
    await page.getByRole("button", { name: "After", exact: true }).click();
    await expect(stage.locator("svg[data-chart-state]")).toHaveCount(0);
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(stage.locator("svg[data-chart-state]")).toBeVisible();
    await leavePitch(page);
    expect(await chartBackup(page, testInfo, "after-discard")).toEqual(before);

    await openPitch(page);
    await proposeSwappedChart(page);
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(page.getByRole("button", { name: "Accept", exact: true })).toBeHidden();
    await expect(stage).toContainText("Proposed measured latency");
    await expect(stage.locator('[data-pitch-verification-warning="true"]')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("accepted-chart-warning.png") });
    await leavePitch(page);
    const accepted = await chartBackup(page, testInfo, "after-accept");
    const saved = accepted.sheets[0].pitchDeck!;
    expect(saved.slides[1]).toEqual(before.sheets[0].pitchDeck!.slides[1]);
    expect(saved.slides[0].speakerNotes).toEqual(before.sheets[0].pitchDeck!.slides[0].speakerNotes);
    expect(saved.slides[0].blocks.some(block => block.kind === "visual-media" && block.mediaKind === "chart")).toBe(false);
    expect(collectPitchSlideGrounding(saved.slides[0]).count).toBe(1);
    expect(inspectPitchExportReadiness(saved)).toMatchObject({ placeholderCount: 1, placeholderSlideIds: ["saved-chart"] });
    expect(accepted.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
    expect(accepted.sheets[0].pitchDeck!.slides[0].slideId).toBe("saved-chart");

    await openPitch(page);
    await expect(stage).toContainText("Chart Source Verification Needed");
    await exportQuarantinedPptx(page, testInfo);
    await leavePitch(page);
    expect(await chartBackup(page, testInfo, "after-pptx")).toEqual(accepted);
    expect(requests).toBe(2);
    expect(pageErrors).toEqual([]);
  });
}
