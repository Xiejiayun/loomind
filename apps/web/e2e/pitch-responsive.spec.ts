import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  compileSmartPitchDeck, computePitchTopicHashes, createDocument, createSheet, createTopic,
  type PitchSlideV2,
} from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

const names = {
  notesRegion: "Speaker Notes", notesClose: "Close notes", timer: "Elapsed time",
  overviewTrigger: "Overview (G)", overviewClose: "Close overview",
};
const slideHeadline = (index: number) => `Responsive slide ${index + 1}`;
const slideId = (index: number) => `responsive-slide-${index}`;
const slideLabel = (position: number, index = position) => `Go to slide ${position + 1}: ${slideHeadline(index)}`;
const pitchDialog = (page: Page) => page.getByRole("dialog", { name: "Pitch Mode", exact: true });
const stage = (page: Page) => page.locator(".mindmap-pitch-slide");
const renderer = (page: Page) => stage(page).locator("[data-pitch-slide-id]");

async function openResponsivePitch(page: Page) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  const root = createTopic("responsive-root", "Responsive presentation", {
    children: Array.from({ length: 30 }, (_, index) => createTopic(`source-${index}`, slideHeadline(index))),
  });
  const doc = createDocument([createSheet("responsive-sheet", "Responsive presentation", root)]);
  const sheet = doc.sheets[0];
  const hashes = computePitchTopicHashes(sheet);
  const deck = compileSmartPitchDeck(doc, { sheetId: sheet.id, locale: "en" });
  deck.slides = Array.from({ length: 30 }, (_, index): PitchSlideV2 => ({
    slideId: slideId(index), archetype: "bento-grid", variant: "bento-2x2",
    headline: slideHeadline(index), headlineEpistemic: "synthesis",
    blocks: [{
      kind: "cards", id: `cards-${index}`, items: Array.from({ length: 4 }, (_, card) => ({
        id: `card-${index}-${card}`, title: `Review point ${card + 1}`,
        body: { text: `Evidence and next action for point ${card + 1}.`, epistemic: "synthesis", sourceRefs: [] },
      })),
    }],
    speakerNotes: {
      openingHook: `Opening notes for ${slideHeadline(index)}.`,
      talkingPoints: Array.from({ length: 8 }, (_, point) => `Discussion ${point + 1}: review the evidence, confirm ownership, and agree the next delivery milestone.`),
      caveatsAndSources: [],
    },
    sourceTopicIds: [`source-${index}`], sourceHashes: { [`source-${index}`]: hashes[`source-${index}`] },
  }));
  sheet.pitchDeck = deck;
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "pitch-responsive.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  if (viewport) await page.setViewportSize(viewport);
  const trigger = page.getByRole("button", { name: "Pitch", exact: true });
  if (!await trigger.isVisible()) {
    await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  }
  await trigger.click();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(0));
  return pitchDialog(page);
}

async function afterLayout(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function hasFocusWithin(locator: Locator) {
  return locator.evaluate((element) => element.contains(document.activeElement));
}

async function expectNotesAboveControls(notes: Locator, controls: Locator[]) {
  await expect(notes).toBeInViewport({ ratio: 1 });
  for (const control of controls) await expect(control).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => {
    const panel = await notes.boundingBox();
    if (!panel) return false;
    for (const control of controls) {
      const box = await control.boundingBox();
      if (!box) return false;
      const width = Math.min(panel.x + panel.width, box.x + box.width) - Math.max(panel.x, box.x);
      const height = Math.min(panel.y + panel.height, box.y + box.height) - Math.max(panel.y, box.y);
      if (width > 1 && height > 1) return false;
    }
    return true;
  }).toBe(true);
}

async function elapsedSeconds(timer: Locator) {
  const text = (await timer.innerText()).trim();
  expect(text).toMatch(/^\d{2}:\d{2}$/);
  const [minutes, seconds] = text.split(":").map(Number);
  return minutes * 60 + seconds;
}

async function expectSlideFitsClippingAncestors(page: Page) {
  await expect.poll(() => renderer(page).evaluate((element) => {
    const slide = element.getBoundingClientRect();
    const clipping = [];
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const box = ancestor.getBoundingClientRect();
      const css = getComputedStyle(ancestor);
      const cutsX = ["clip", "hidden", "auto", "scroll"].includes(css.overflowX);
      const cutsY = ["clip", "hidden", "auto", "scroll"].includes(css.overflowY);
      const clippedX = cutsX ? Math.max(0, box.left - slide.left) + Math.max(0, slide.right - box.right) : 0;
      const clippedY = cutsY ? Math.max(0, box.top - slide.top) + Math.max(0, slide.bottom - box.bottom) : 0;
      if (clippedX > 1 || clippedY > 1) clipping.push({ class: ancestor.className, clippedX, clippedY });
      if (ancestor.getAttribute("role") === "dialog") break;
    }
    return clipping;
  })).toEqual([]);
}

async function expectPresentationContainersFitViewport(page: Page, notes: Locator) {
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  const canvas = await stage(page).evaluate((element) => {
    const box = element.parentElement!.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  });
  const panel = await notes.boundingBox();
  expect(panel).not.toBeNull();
  // Check container layout directly, before waiting for the inner stage's
  // ResizeObserver. A min-content flex width must not overflow and repeatedly
  // shrink with each stage-scale update before eventually fitting.
  for (const [label, box] of [["canvas", canvas], ["notes", panel!]] as const) {
    expect(box.x, `${label} left`).toBeGreaterThanOrEqual(-1);
    expect(box.y, `${label} top`).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(viewport!.width + 1);
    expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(viewport!.height + 1);
  }
}

test("compact presenter notes stay above controls and expose a working timer and close action", async ({ page }) => {
  await page.clock.install();
  const pitch = await openResponsivePitch(page);
  // Keep the real host error from the offline fixture present throughout the
  // modal flow: it previously covered the top Present button at mobile widths.
  const hostError = page.locator(".lm-editor-alerts").getByRole("alert", { includeHidden: true });
  await expect(hostError).toContainText("Offline fixture: cloud services are unavailable");
  await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
  const notesTrigger = pitch.getByRole("button", { name: "Notes (N)", exact: true });
  await notesTrigger.click();
  const notes = pitch.getByRole("region", { name: names.notesRegion, exact: true });
  await expect(notes).toBeVisible();
  await expect(notes).toContainText("Opening notes for Responsive slide 1.");
  await expect(notes.getByRole("button", { name: names.notesClose, exact: true })).toBeVisible();
  await expectNotesAboveControls(notes, [
    notesTrigger,
    pitch.getByRole("button", { name: "Previous slide", exact: true }),
    pitch.getByRole("button", { name: "Next slide", exact: true }),
    pitch.getByRole("button", { name: names.overviewTrigger, exact: true }),
    pitch.getByRole("button", { name: "Back to Studio", exact: true }),
    pitch.getByRole("button", { name: "Exit (Esc)", exact: true }),
  ]);
  const timer = notes.getByRole("timer", { name: names.timer, exact: true });
  await expect(timer).toHaveAttribute("aria-live", "off");
  const started = await elapsedSeconds(timer);
  await page.clock.runFor(2100);
  expect(await elapsedSeconds(timer)).toBeGreaterThan(started);
  await notes.getByRole("button", { name: "Pause timer", exact: true }).click();
  const paused = await elapsedSeconds(timer);
  await expect(notes.getByRole("button", { name: "Resume timer", exact: true })).toBeVisible();
  await page.clock.runFor(2100);
  expect(await elapsedSeconds(timer)).toBe(paused);
  await notes.getByRole("button", { name: "Resume timer", exact: true }).click();
  await page.clock.runFor(2100);
  expect(await elapsedSeconds(timer)).toBeGreaterThan(paused);
  await notes.getByRole("button", { name: "Pause timer", exact: true }).click();
  await notes.getByRole("button", { name: "Reset timer", exact: true }).click();
  await expect(timer).toHaveText("00:00");
  const portraitOrDesktop = page.viewportSize();
  for (const landscape of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
    await page.setViewportSize(landscape);
    await expectPresentationContainersFitViewport(page, notes);
    // Notes and controls share the short landscape height. The stage must fit
    // the actual remaining space instead of retaining a minimum 108px frame.
    await expectSlideFitsClippingAncestors(page);
    await expectNotesAboveControls(notes, [
      notesTrigger, pitch.getByRole("button", { name: "Back to Studio", exact: true }),
      pitch.getByRole("button", { name: "Exit (Esc)", exact: true }),
    ]);
    await notes.getByRole("button", { name: names.notesClose, exact: true }).click();
    await expect(notes).toBeHidden();
    await expect(notesTrigger).toBeFocused();
    await expectSlideFitsClippingAncestors(page);
    await notesTrigger.click();
    await expect(notes).toBeVisible();
  }
  if (portraitOrDesktop) await page.setViewportSize(portraitOrDesktop);
  await notes.getByRole("button", { name: names.notesClose, exact: true }).click();
  await expect(notes).toBeHidden();
  await expect(notesTrigger).toBeFocused();
  await notesTrigger.click();
  await expect(notes).toBeVisible();
  await notes.getByRole("button", { name: names.notesClose, exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(notes).toBeHidden();
  await expect(notesTrigger).toBeFocused();
  await expect(pitch.getByRole("button", { name: "Back to Studio", exact: true })).toBeVisible();
  // Escape first dismisses notes; only the second Escape leaves presentation.
  await page.keyboard.press("Escape");
  await expect(pitch.getByRole("button", { name: "Present", exact: true }).first()).toBeVisible();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(0));
  await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  await expect(pitch).toBeHidden();
  await expect(hostError).toBeVisible();
  await expect(hostError).toContainText("Offline fixture: cloud services are unavailable");
});

test("overview is a modal focus scope and cannot navigate the presentation behind it", async ({ page }) => {
  const pitch = await openResponsivePitch(page);
  await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
  const trigger = pitch.getByRole("button", { name: names.overviewTrigger, exact: true });
  await expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
  await trigger.click();
  const overview = page.getByRole("dialog", { name: "Slide Overview", exact: true });
  await expect(overview).toBeVisible();
  await expect(overview).toHaveAttribute("aria-modal", "true");
  await expect.poll(() => hasFocusWithin(overview)).toBe(true);
  const current = overview.getByRole("button", { name: slideLabel(0), exact: true });
  await expect(current).toHaveAttribute("aria-current", "true");
  await expect(current).toBeFocused();
  const count = await overview.getByRole("button").count();
  expect(count).toBeGreaterThanOrEqual(31);
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let index = 0; index < count + 2; index += 1) {
      await page.keyboard.press(key);
      expect(await hasFocusWithin(overview), `${key} traversal ${index + 1} stays in overview`).toBe(true);
    }
  }
  for (const key of ["ArrowRight", "ArrowDown", "PageDown", "End", "Home", "ArrowLeft", "ArrowUp"]) {
    await page.keyboard.press(key);
    await afterLayout(page);
    await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(0));
    await expect(overview).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(overview).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await overview.getByRole("button", { name: names.overviewClose, exact: true }).click();
  await expect(overview).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  const last = overview.getByRole("button", { name: slideLabel(29), exact: true });
  await last.scrollIntoViewIfNeeded();
  await last.click();
  await expect(overview).toBeHidden();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(29));
  await expect(trigger).toBeFocused();
});

test("studio overview is a named inline region that restores its toggle after closing or selecting", async ({ page }) => {
  const pitch = await openResponsivePitch(page);
  const trigger = pitch.getByRole("button", { name: names.overviewTrigger, exact: true });
  await expect(trigger).not.toHaveAttribute("aria-haspopup", "dialog");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  const overview = pitch.getByRole("region", { name: "Slide Overview", exact: true });
  await expect(overview).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const overviewId = await overview.getAttribute("id");
  expect(overviewId).toBeTruthy();
  await expect(trigger).toHaveAttribute("aria-controls", overviewId!);
  await expect(page.getByRole("dialog", { name: "Slide Overview", exact: true })).toHaveCount(0);
  await overview.getByRole("button", { name: names.overviewClose, exact: true }).click();
  await expect(overview).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await overview.getByRole("button", { name: slideLabel(1), exact: true }).click();
  await expect(overview).toBeHidden();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(1));
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.keyboard.press("Escape");
  await expect(overview).toBeHidden();
  await expect(pitch).toBeVisible();
  await expect(trigger).toBeFocused();
});

test("all 30 thumbnails remain labeled and reorderable while offscreen renderers stay deferred", async ({ page }) => {
  const pitch = await openResponsivePitch(page);
  const rail = page.getByRole("complementary", { name: "Slide thumbnails", exact: true });
  if (!await rail.isVisible()) await pitch.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  const navigation = rail.getByRole("button", { name: /^Go to slide \d+:/ });
  const handles = rail.getByRole("button", { name: "Drag slide to reorder", exact: true });
  await expect(navigation).toHaveCount(30);
  await expect(handles).toHaveCount(30);
  for (let index = 0; index < 30; index += 1) {
    await expect(rail.getByRole("button", { name: slideLabel(index), exact: true })).toHaveCount(1);
  }
  const mountedThumbnails = rail.locator("[data-pitch-slide-id]");
  await expect.poll(() => mountedThumbnails.count()).toBeGreaterThan(0);
  await expect.poll(() => mountedThumbnails.count()).toBeLessThan(15);
  const last = rail.getByRole("button", { name: slideLabel(29), exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator(`[data-pitch-slide-id="${slideId(29)}"]`)).toBeVisible();
  await last.click();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(29));
  if (!await rail.isVisible()) await pitch.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  await handles.last().scrollIntoViewIfNeeded();
  await handles.last().focus();
  await page.keyboard.press("Space");
  await expect(handles.last()).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowUp");
  // Drag identity follows raw source ordinals, including decks with repeated saved IDs.
  await expect(rail.getByRole("status"))
    .toHaveText("Draggable item slide:29 was moved over droppable area slide:28.");
  await page.keyboard.press("Space");
  await expect(navigation.nth(28)).toHaveAccessibleName(slideLabel(28, 29));
  await expect(navigation.nth(29)).toHaveAccessibleName(slideLabel(29, 28));
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(29));
  await pitch.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  await pitch.getByRole("button", { name: "Next slide", exact: true }).click();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(28));
});

test("keyboard reordering follows the target through scrolling and cancels cleanly on blur", async ({ page }) => {
  const pitch = await openResponsivePitch(page);
  const rail = page.getByRole("complementary", { name: "Slide thumbnails", exact: true });
  if (!await rail.isVisible()) await pitch.getByRole("button", { name: "Toggle slide rail", exact: true }).click();
  const handles = rail.getByRole("button", { name: "Drag slide to reorder", exact: true });
  const navigation = rail.getByRole("button", { name: /^Go to slide \d+:/ });
  await handles.first().focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowUp");
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowDown");
  await expect(rail.getByRole("status")).toHaveText("Draggable item slide:0 was moved over droppable area slide:8.");
  await expect(handles.first()).toBeInViewport();
  await handles.nth(6).focus();
  await expect(handles.first()).not.toHaveAttribute("aria-pressed", "true");
  await expect(navigation.first()).toHaveAccessibleName(slideLabel(0));
  await expect(handles.nth(6)).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await expect(navigation.nth(5)).toHaveAccessibleName(slideLabel(5, 6));
  await expect(navigation.nth(6)).toHaveAccessibleName(slideLabel(6, 5));
  await expect(handles.nth(5)).toBeFocused();
  await expect(handles.nth(5)).toBeInViewport();
  await expect(renderer(page)).toHaveAttribute("data-pitch-slide-id", slideId(6));
});

async function stagePosition(page: Page) {
  return stage(page).evaluate((element) => {
    const box = element.getBoundingClientRect();
    const scrollOffsets = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      scrollOffsets.push({ left: node.scrollLeft, top: node.scrollTop });
      if (node.getAttribute("role") === "dialog") break;
    }
    return { x: box.x, y: box.y, width: box.width, height: box.height, scrollOffsets };
  });
}

async function expectStableStage(page: Page, before: Awaited<ReturnType<typeof stagePosition>>) {
  await afterLayout(page);
  const after = await stagePosition(page);
  for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(after[key] - before[key]), key).toBeLessThan(1);
  for (const offset of after.scrollOffsets) expect(offset).toEqual({ left: 0, top: 0 });
}

async function expectControlAncestorsUnscrolled(control: Locator) {
  const ancestors = await control.evaluate((element) => {
    const offsets = [];
    // Text fields can scroll their own text while editing; the containing
    // card, canonical renderer and scaled stage must stay in position.
    for (let node: Element | null = element.parentElement; node; node = node.parentElement) {
      offsets.push({ name: `${node.tagName}.${node.className}`, left: node.scrollLeft, top: node.scrollTop });
      if (node.getAttribute("role") === "dialog") break;
    }
    return offsets;
  });
  for (const ancestor of ancestors) {
    expect(ancestor.left, `${ancestor.name} scrollLeft`).toBe(0);
    expect(ancestor.top, `${ancestor.name} scrollTop`).toBe(0);
  }
}

test("focusing lower-right inline image and text controls cannot scroll the scaled stage", async ({ page }, testInfo) => {
  const pitch = await openResponsivePitch(page);
  // The 240ms entrance transform is legitimate motion. Capture the focus
  // baseline after that actual animation finishes, without disabling motion.
  const entryAnimations = await stage(page).evaluate(async element => {
    const animations = element.getAnimations();
    const rect = element.getBoundingClientRect();
    const initial = animations.map(animation => ({ name: animation instanceof CSSAnimation ? animation.animationName : null,
      playState: animation.playState, currentTime: String(animation.currentTime),
      endTime: animation.effect?.getComputedTiming().endTime }));
    await Promise.all(animations.map(animation => animation.finished));
    return { initial, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  });
  await afterLayout(page);
  const before = await stagePosition(page);
  await testInfo.attach("stage-focus-baseline", { body: JSON.stringify({ entryAnimations, before }, null, 2), contentType: "application/json" });
  for (const offset of before.scrollOffsets) expect(offset).toEqual({ left: 0, top: 0 });
  // Native keyboard focus on a control near the canonical stage's lower-right
  // corner used to scroll overflow-hidden ancestors to its unscaled position.
  const image = stage(page).getByRole("button", { name: "Image", exact: true }).last();
  await image.focus();
  await expect(image).toBeFocused();
  await expectStableStage(page, before);
  await expectControlAncestorsUnscrolled(image);
  await page.keyboard.press("Enter");
  const picker = pitch.getByRole("dialog", { name: "Choose or Replace Slide Visual", exact: true });
  await expect(picker).toBeVisible();
  await expectStableStage(page, before);
  await expectControlAncestorsUnscrolled(image);
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  await expect(picker).toBeHidden();
  const body = stage(page).getByRole("button", { name: "Edit card body", exact: true }).last();
  await body.focus();
  await page.keyboard.press("Enter");
  const input = stage(page).getByRole("textbox", { name: "Edit card body", exact: true });
  await expect(input).toBeFocused();
  await expectStableStage(page, before);
  await expectControlAncestorsUnscrolled(input);
  await page.keyboard.press("Escape");
  await expect(input).toHaveCount(0);
  await expectStableStage(page, before);
});

test("closing the image picker does not interrupt a new inline edit on the next frame", async ({ page }) => {
  const pitch = await openResponsivePitch(page);
  const image = stage(page).getByRole("button", { name: "Image", exact: true }).last();
  const picker = pitch.getByRole("dialog", { name: "Choose or Replace Slide Visual", exact: true });
  const close = picker.getByRole("button", { name: "Close", exact: true });
  await image.press("Enter");
  await close.press("Escape");
  await expect(picker).toBeHidden();
  await afterLayout(page);
  await expect(image).toBeFocused();

  await image.press("Enter");
  await expect(picker).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await close.click();
  await expect(picker).toBeHidden();
  await stage(page).getByRole("button", { name: "Edit card body", exact: true }).last().press("Enter");
  const input = stage(page).getByRole("textbox", { name: "Edit card body", exact: true });
  await expect(input).toBeFocused();
  await page.clock.runFor(32);
  await page.clock.resume();
  await expect(input).toBeFocused();
  await page.keyboard.type("Next action");
  await expect(input).toHaveValue("Next action");
});
