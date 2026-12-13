import { expect, test } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { confirmImport, openBlankEditor, openFileDialog, useLocalFixtures } from "./fixtures.js";

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });

function makeMultiSheetXlsxBuffer(): Buffer {
  const bytes = zipSync({
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>
          <sheet name="Summary" sheetId="1" r:id="rId1"/>
          <sheet name="Metrics" sheetId="2" r:id="rId2"/>
        </sheets>
      </workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
      </Relationships>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>
        <row r="2"><c r="A2" t="inlineStr"><is><t>Executive Summary</t></is></c></row>
      </sheetData></worksheet>`,
    ),
    "xl/worksheets/sheet2.xml": strToU8(
      `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>Banner Row</t></is></c></row>
        <row r="2"><c r="A2" t="inlineStr"><is><t>Metric</t></is></c><c r="B2" t="inlineStr"><is><t>Target</t></is></c></row>
        <row r="3"><c r="A3" t="inlineStr"><is><t>Latency</t></is></c><c r="B3" t="inlineStr"><is><t>45ms</t></is></c></row>
      </sheetData></worksheet>`,
    ),
  });
  return Buffer.from(bytes);
}

test("home composer detects YouTube URL + Office file accept filter, and editor imports XLSX with sheet/header controls", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.goto("/app");

  const homeImportAccept = await page.locator('input[type="file"][hidden]').first().getAttribute("accept");
  expect(homeImportAccept).toContain(".docx");
  expect(homeImportAccept).toContain(".pptx");
  expect(homeImportAccept).toContain(".xlsx");

  await page.locator("#lm-home-prompt").fill("https://youtu.be/dQw4w9WgXcQ?t=90");
  await expect(page.getByRole("link", { name: "Watch on YouTube" })).toHaveAttribute(
    "href",
    "https://youtu.be/dQw4w9WgXcQ?t=90",
  );
  await page.getByRole("button", { name: "Add as source & attach transcript" }).click();
  await expect(page.getByLabel("Paired YouTube URL (optional, links timestamps)")).toHaveValue(
    "https://youtu.be/dQw4w9WgXcQ?t=90",
  );

  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "kpi.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: makeMultiSheetXlsxBuffer(),
  });

  await expect(importing.getByLabel("Target structure")).toBeVisible();
  await importing.getByLabel("Target structure").selectOption("matrix");
  await importing.getByLabel("Header row").fill("2");
  await importing.getByLabel("Summary").uncheck();
  await confirmImport(importing);
  await expect(importing).toBeHidden();

  await expect(page.getByRole("application").getByRole("treeitem").filter({ hasText: "Metrics" })).toBeVisible();
  await expect(page.getByRole("application").getByRole("treeitem").filter({ hasText: "Latency" })).toBeVisible();
});

test("YouTube video preview mounts lazily, shifts clear of EvidenceDrawer, stops on collapse, and restores focus on Escape", async ({ page }) => {
  const root = createTopic("yt-root", "Interview Synthesis", {
    provenance: {
      origin: "source",
      citations: [
        {
          id: "cit-yt-1",
          sourceName: "Customer Interview.srt",
          sourceKind: "web",
          locator: "12:34",
          quote: "The blank screen caused drop-off.",
          url: "https://youtu.be/dQw4w9WgXcQ?t=754",
        },
      ],
    },
  });
  const doc = createDocument([createSheet("s1", "Interview Synthesis", root)]);

  await page.route("https://www.youtube-nocookie.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Mock YouTube Embed</body></html>" }),
  );
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "video-evidence.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();

  // Zero iframes on initial mount
  await expect(page.locator("iframe")).toHaveCount(0);

  // Open EvidenceDrawer for root topic and click Preview clip
  await page.locator('[data-topic-id="yt-root"]').getByRole("button", { name: /citation|evidence|source/i }).first().click();
  const drawer = page.getByRole("dialog", { name: "Topic evidence and provenance drawer" });
  await expect(drawer).toBeVisible();

  const playBtn = drawer.getByRole("button", { name: "Preview clip" });
  await playBtn.click();

  const player = page.locator('[data-video-preview-player="true"]');
  await expect(player).toBeVisible();
  const iframe = player.locator("iframe");
  await expect(iframe).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=754");
  await expect(iframe).toHaveAttribute("referrerpolicy", "strict-origin-when-cross-origin");

  // Verify floating player sits to the left of EvidenceDrawer without overlapping it on desktop
  const drawerBox = await drawer.boundingBox();
  const playerBox = await player.boundingBox();
  expect(drawerBox).not.toBeNull();
  expect(playerBox).not.toBeNull();
  expect(playerBox!.x + playerBox!.width).toBeLessThanOrEqual(drawerBox!.x + 4);

  // Collapse unmounts iframe immediately
  await player.getByRole("button", { name: "Collapse & stop playback" }).click();
  await expect(player.locator("iframe")).toHaveCount(0);

  // Escape on controls toolbar closes player and returns focus to opener button
  const toolbar = player.getByRole("toolbar", { name: "Video preview controls" });
  await toolbar.focus();
  await page.keyboard.press("Escape");
  await expect(player).toHaveCount(0);
  await expect(playBtn).toBeFocused();
});
