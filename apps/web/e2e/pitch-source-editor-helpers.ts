import { createHash } from "node:crypto";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { MindmapDocument, PitchSpeakerNotes } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";
import { chartBackup } from "./pitch-chart-helpers.js";

export const pitchDialog = (page: Page) => page.getByRole("dialog", { name: "Pitch Mode", exact: true });
export const sourcePanel = (page: Page) => page.locator("[data-pitch-source-editor]");
export const sourceField = (page: Page, path: string) => sourcePanel(page).locator(`[data-pitch-source-path="${path}"]`);
export const sourceInput = (page: Page, path: string) => sourceField(page, path).locator("[data-pitch-source-input]");

export async function openSourcePitch(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 600) await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(pitchDialog(page)).toBeVisible();
}

export async function importSourceDocument(page: Page, doc: MindmapDocument, testInfo: TestInfo) {
  const viewport = page.viewportSize(); await page.setViewportSize({ width: 1280, height: 900 });
  await openBlankEditor(page); const dialog = await openFileDialog(page, "Import");
  const json = JSON.stringify(doc);
  await testInfo.attach("synthetic-source-input", { body: JSON.stringify({ sha256: createHash("sha256").update(json).digest("hex"),
    bytes: Buffer.byteLength(json), document: doc }, null, 2), contentType: "application/json" });
  await dialog.locator("input[type=file]").setInputFiles({ name: "SYNTHETIC-complete-source.loomind.json", mimeType: "application/json", buffer: Buffer.from(json) });
  await confirmImport(dialog); await expect(dialog).toBeHidden();
  const before = await chartBackup(page, testInfo, "before-complete-source");
  expect(before.sheets[0].pitchDeck!.slides).toEqual(doc.sheets[0].pitchDeck!.slides);
  if (viewport) await page.setViewportSize(viewport);
  await openSourcePitch(page); return before;
}

export async function selectRawSlide(page: Page, index: number) {
  await pitchDialog(page).focus(); await page.keyboard.press("Home");
  for (let count = 0; count < index; count++) await page.keyboard.press("ArrowRight");
  await expect(page.locator(".mindmap-pitch-slide [data-pitch-source-slide-index]")).toHaveAttribute("data-pitch-source-slide-index", String(index));
}

export async function openSourceEditor(page: Page, script = false, readOnly = false) {
  await page.getByRole("button", { name: script ? readOnly ? "View script" : "Edit script" : readOnly ? "View full content" : "Edit full content", exact: true }).click();
  await expect(sourcePanel(page)).toBeVisible();
  await expect(sourcePanel(page)).toHaveAttribute("data-mode", readOnly ? "view" : "edit");
  return sourcePanel(page);
}

export async function expandSourceSections(page: Page) {
  for (const section of await sourcePanel(page).locator("[data-pitch-source-section]").all())
    if (await section.getAttribute("aria-expanded") === "false") await section.click();
}

export async function saveSource(page: Page) {
  await sourcePanel(page).getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(sourcePanel(page)).toHaveCount(0);
}

export async function exitSourcePitch(page: Page) {
  await pitchDialog(page).getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(pitchDialog(page)).toHaveCount(0);
}

export async function sourceBackup(page: Page, testInfo: TestInfo, name: string) {
  await exitSourcePitch(page); return chartBackup(page, testInfo, name);
}

export async function expectRawScript(root: Locator, notes: PitchSpeakerNotes) {
  for (const key of ["openingHook", "talkingPoints", "overflowText", "transitionToNext", "caveatsAndSources", "estimatedSeconds"] as const) {
    const field = root.locator(`[data-pitch-script-field="${key}"]`); await expect(field).toHaveCount(1);
    const value = notes[key];
    await expect(field).toHaveAttribute("data-presence", value === undefined ? "absent" : value === "" || Array.isArray(value) && !value.length ? "empty" : "value");
    if (Array.isArray(value)) {
      await expect(field.locator("[data-pitch-script-index]")).toHaveCount(value.length);
      for (const [index, entry] of value.entries()) {
        const row = field.locator(`[data-pitch-script-index="${index}"] [data-pitch-script-value]`);
        await expect(row).toHaveCount(1); expect(await row.textContent(), `${key}[${index}] exact authored newlines`).toBe(entry);
      }
    } else {
      const node = field.locator("[data-pitch-script-value]"); await expect(node).toHaveCount(1);
      expect(await node.textContent(), `${key} exact raw value`).toBe(value === undefined ? "" : String(value));
    }
  }
}
