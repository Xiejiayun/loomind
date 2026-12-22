import { expect, test, type Page } from "@playwright/test";
import { compileSmartPitchDeck, createDocument, createSheet, createTopic } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

async function openPitch(page: Page) {
  const root = createTopic("pitch-root", "Product review", {
    children: [createTopic("plan", "Plan", { children: [createTopic("detail", "Ship the reviewed plan")] })],
  });
  const doc = createDocument([createSheet("pitch", "Product review", root)]);
  const deck = compileSmartPitchDeck(doc, { sheetId: "pitch", locale: "en" });
  deck.slides = Array.from({ length: 3 }, (_, index) => ({
    ...deck.slides[0],
    slideId: `slide-${index}`,
    headline: ["Alpha overview", "Beta decision", "Gamma delivery"][index],
    hidden: index === 0,
    speakerNotes: { ...deck.slides[0].speakerNotes, openingHook: `Opening ${index + 1}` },
  }));
  doc.sheets[0].pitchDeck = deck;
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "pitch.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Alpha overview");
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeFocused();
}

test("keeps slide identity through both presentation controls and returns to the same studio slide", async ({ page }) => {
  await openPitch(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Beta decision");
  // The bottom shortcut used to index the filtered deck using the studio position.
  await page.getByRole("button", { name: "Present", exact: true }).last().click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Beta decision");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Gamma delivery");
  await page.keyboard.press("Escape");
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Gamma delivery");
  await page.getByRole("button", { name: "Present", exact: true }).first().click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Gamma delivery");
  await page.getByRole("button", { name: "Back to Studio", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Gamma delivery");
});

test("traps initial reverse focus and switches from Q&A back to complete speaker notes", async ({ page }) => {
  await openPitch(page);
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  // Root focus is set on open; reverse traversal must stay inside the dialog.
  await page.keyboard.press("Shift+Tab");
  expect(await page.locator("[aria-modal='true']").evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.getByRole("button", { name: /Anticipated Q&A/ }).click();
  await expect(page.getByText("No Q&A prep items yet.", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Speaker Notes", exact: true }).click();
  await expect(page.locator('[data-pitch-script="current"] [data-pitch-script-field="openingHook"] [data-pitch-script-value]'))
    .toHaveText("Opening 1");
  await expect(page.getByRole("button", { name: "Edit script", exact: true })).toBeVisible();
  await expect(page.getByText("No Q&A prep items yet.", { exact: false })).toBeHidden();
  // Exit restores focus to the toolbar trigger, keeping keyboard users in context.
  await page.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(pitch).toBeHidden();
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BUTTON");
});

test("supports keyboard slide ordering and prevents all-hidden presentation or export", async ({ page }) => {
  await openPitch(page);
  await page.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  const handles = page.getByRole("button", { name: "Drag slide to reorder", exact: true });
  await handles.nth(1).focus();
  await page.keyboard.press("Space");
  await expect(handles.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("complementary", { name: "Slide thumbnails", exact: true }).getByRole("status"))
    .toHaveText("Draggable item slide:1 was moved over droppable area slide:2.");
  await page.keyboard.press("Space");
  // The moved slide is selected after drop, preserving its identity.
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Beta decision");
  await page.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  await page.getByRole("button", { name: "Previous slide", exact: true }).click();
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Gamma delivery");
  await page.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  const hide = page.getByRole("button", { name: "Skip slide in presentation", exact: true });
  await hide.first().click();
  await hide.first().click();
  for (const control of await page.getByRole("button", { name: "Present", exact: true }).all()) {
    await expect(control).toBeDisabled();
  }
  await expect(page.getByRole("button", { name: "Export .pptx", exact: true })).toBeDisabled();
});

async function grabSlideBeforeTimersRun(page: Page) {
  await openPitch(page);
  await page.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  const rail = page.getByRole("complementary", { name: "Slide thumbnails", exact: true });
  const handle = rail.getByRole("button", { name: "Drag slide to reorder", exact: true }).nth(1);
  await handle.focus();
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await page.keyboard.press("Space");
  await expect(handle).toHaveAttribute("aria-pressed", "true");
  return { rail, handle };
}

test("the slide rail accepts an immediate move and drop before the next timer", async ({ page }) => {
  const { rail } = await grabSlideBeforeTimersRun(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.clock.resume();
  await expect(rail.getByRole("status")).toHaveText("Draggable item slide:1 was dropped over droppable area slide:2");
  const slides = rail.getByRole("button", { name: /^Go to slide \d+:/ });
  await expect(slides.nth(1)).toHaveAccessibleName("Go to slide 2: Gamma delivery");
  await expect(slides.nth(2)).toHaveAccessibleName("Go to slide 3: Beta decision");
  await expect(page.locator(".mindmap-pitch-slide")).toContainText("Beta decision");
});

test("an immediate Escape cancels the slide drag without closing Pitch", async ({ page }) => {
  const { rail, handle } = await grabSlideBeforeTimersRun(page);
  await page.keyboard.press("Escape");
  await page.clock.resume();
  await expect(rail).toBeVisible();
  await expect(handle).toBeFocused();
  await expect(handle).not.toHaveAttribute("aria-pressed", "true");
  await expect(rail.getByRole("button", { name: "Go to slide 2: Beta decision" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeHidden();
});

test("a cancelled keyboard move does not override the next pointer drop", async ({ page }) => {
  await openPitch(page);
  await page.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  const rail = page.getByRole("complementary", { name: "Slide thumbnails", exact: true });
  const handles = rail.getByRole("button", { name: "Drag slide to reorder", exact: true });
  await handles.nth(1).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await expect(rail.getByRole("status")).toHaveText("Draggable item slide:1 was moved over droppable area slide:2.");
  await page.keyboard.press("Escape");
  await expect(handles.nth(1)).not.toHaveAttribute("aria-pressed", "true");
  await expect(handles.first()).toBeInViewport();
  await handles.nth(1).hover();
  const destination = await handles.first().boundingBox();
  if (!destination) throw new Error("First slide drag handle is not visible");
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 10 });
  await expect(rail.getByRole("status")).toHaveText("Draggable item slide:1 was moved over droppable area slide:0.");
  await page.mouse.up();
  await expect(rail.getByRole("button", { name: "Go to slide 1: Beta decision" })).toBeVisible();
});
