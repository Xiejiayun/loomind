import { readFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type { MindmapDocument, PitchSlideV2, PresentationThemeId } from "@mindmap/core";
import { confirmImport, openBlankEditor, openFileDialog } from "./fixtures.js";

// Explicit synthetic layout fixture, shared with the immutable before/after review.
async function fixture(themeId: PresentationThemeId = "editorial-porcelain") {
  const doc = JSON.parse(await readFile(new URL("./fixtures/pitch-density.loomind.json", import.meta.url), "utf8")) as MindmapDocument;
  doc.sheets[0].pitchDeck!.theme.themeId = themeId;
  return doc;
}

async function backup(page: Page, testInfo: TestInfo, name: string) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  const exporting = await openFileDialog(page, "Export");
  const downloading = page.waitForEvent("download");
  await exporting.getByRole("button", { name: /Loomind full backup/ }).click();
  const path = testInfo.outputPath(`${name}.loomind.json`);
  await (await downloading).saveAs(path);
  const doc = JSON.parse(await readFile(path, "utf8")) as MindmapDocument;
  await exporting.getByRole("button", { name: "Close dialog", exact: true }).click();
  if (viewport) await page.setViewportSize(viewport);
  return doc;
}

async function importFixture(page: Page, doc: MindmapDocument, testInfo: TestInfo) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  await openBlankEditor(page);
  const importing = await openFileDialog(page, "Import");
  await importing.locator("input[type=file]").setInputFiles({
    name: "SYNTHETIC-pitch-density.loomind.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(doc)),
  });
  await confirmImport(importing);
  await expect(importing).toBeHidden();
  const before = await backup(page, testInfo, "before-pitch");
  if (viewport) await page.setViewportSize(viewport);
  await openPitch(page);
  return before;
}

async function openPitch(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 600) await page.getByRole("button", { name: "More actions", exact: true }).last().click();
  await page.getByRole("button", { name: "Pitch", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Pitch Mode", exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function goTo(page: Page, index: number, slideId: string) {
  await page.getByRole("dialog", { name: "Pitch Mode", exact: true }).focus();
  await page.keyboard.press("Home");
  for (let count = 0; count < index; count += 1) await page.keyboard.press("ArrowRight");
  await expect(page.locator(".mindmap-pitch-slide [data-pitch-slide-id]")).toHaveAttribute("data-pitch-slide-id", slideId);
}

async function readAndCheckSlots(page: Page) {
  const stage = page.locator(".mindmap-pitch-slide [data-pitch-slide-id]");
  await expect(stage.locator("[data-pitch-slot]").first()).toBeVisible();
  const measured = await stage.evaluate((root) => {
    const stageRect = root.getBoundingClientRect();
    const scale = stageRect.width / 1600;
    const box = (value: DOMRect) => ({ x: value.x, y: value.y, width: value.width, height: value.height, right: value.right, bottom: value.bottom });
    return [...root.querySelectorAll<HTMLElement>("[data-pitch-slot]")].map((slot) => {
      const rect = slot.getBoundingClientRect();
      const name = slot.dataset.pitchSlot!;
      const fragments = [];
      const walker = document.createTreeWalker(slot, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        // pre-wrap preserves hanging spaces whose ranges extend past the line
        // without painting ink. Measure every non-whitespace run instead.
        for (const match of (node.textContent ?? "").matchAll(/\S+/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
          fragments.push(...[...range.getClientRects()].filter(value => value.width && value.height).map(box));
        }
      }
      const item = slot.closest(".lm-pitch-card");
      const reserves = [...(item?.querySelectorAll("[data-pitch-evidence], [data-pitch-control], [data-pitch-image-slot]") ?? [])]
        .map(element => box(element.getBoundingClientRect()));
      return { name, text: slot.textContent ?? "", excerpted: slot.hasAttribute("data-pitch-excerpted"),
        fontPx: Number.parseFloat(getComputedStyle(slot).fontSize), rect: box(rect), stage: box(stageRect), fragments,
        canonical: { x: (rect.x - stageRect.x) / scale, y: (rect.y - stageRect.y) / scale, width: rect.width / scale, height: rect.height / scale },
        overlapsReserve: fragments.some(fragment => reserves.some(reserve =>
          Math.min(fragment.right, reserve.right) - Math.max(fragment.x, reserve.x) > .75 &&
          Math.min(fragment.bottom, reserve.bottom) - Math.max(fragment.y, reserve.y) > .75)),
      };
    });
  });
  for (const slot of measured) {
    expect(slot.fragments.length, `${slot.name} has actual text ranges`).toBeGreaterThan(0);
    const floor = /:(lead|detail|title|body|cell-\d+|metric-value)$/.test(slot.name) ? 25 : 11 * 120 / 72;
    expect(slot.fontPx, `${slot.name} canonical font floor`).toBeGreaterThanOrEqual(floor - .1);
    expect(slot.overlapsReserve, `${slot.name} does not paint under evidence, controls or image`).toBe(false);
    for (const fragment of slot.fragments) {
      expect(fragment.x, `${slot.name}: left`).toBeGreaterThanOrEqual(slot.rect.x - .75);
      expect(fragment.y, `${slot.name}: top`).toBeGreaterThanOrEqual(slot.rect.y - .75);
      expect(fragment.right, `${slot.name}: right`).toBeLessThanOrEqual(slot.rect.right + .75);
      expect(fragment.bottom, `${slot.name}: bottom`).toBeLessThanOrEqual(slot.rect.bottom + .75);
      expect(fragment.x).toBeGreaterThanOrEqual(slot.stage.x - .75);
      expect(fragment.right).toBeLessThanOrEqual(slot.stage.right + .75);
      expect(fragment.y).toBeGreaterThanOrEqual(slot.stage.y - .75);
      expect(fragment.bottom).toBeLessThanOrEqual(slot.stage.bottom + .75);
    }
  }
  return measured;
}

async function exportPptx(page: Page, testInfo: TestInfo, name: string) {
  const downloading = page.waitForEvent("download");
  await page.getByRole("dialog", { name: "Pitch Mode", exact: true }).getByRole("button", { name: "Export .pptx", exact: true }).click();
  await page.getByRole("button", { name: "Export .pptx Anyway", exact: true }).click();
  const path = testInfo.outputPath(`${name}.pptx`);
  await (await downloading).saveAs(path);
  const archive = unzipSync(await readFile(path));
  const xml = Object.entries(archive).filter(([entry]) => /^ppt\/slides\/slide\d+\.xml$/.test(entry))
    .sort(([a], [b]) => Number(a.match(/slide(\d+)/)![1]) - Number(b.match(/slide(\d+)/)![1]))
    .map(([, bytes]) => strFromU8(bytes));
  const slides = await page.evaluate(sources => sources.map(source => {
    const doc = new DOMParser().parseFromString(source, "text/xml");
    const text = (element: Element) => [...element.getElementsByTagName("a:p")].map(paragraph =>
      [...paragraph.getElementsByTagName("a:t")].map(node => node.textContent).join("")).join("\n");
    return {
      shapes: [...doc.getElementsByTagName("p:sp")].map(shape => {
        const off = shape.getElementsByTagName("a:off")[0]; const ext = shape.getElementsByTagName("a:ext")[0];
        return { name: shape.getElementsByTagName("p:cNvPr")[0]?.getAttribute("name"), text: text(shape),
          x: Number(off?.getAttribute("x")) / 7620, y: Number(off?.getAttribute("y")) / 7620,
          width: Number(ext?.getAttribute("cx")) / 7620, height: Number(ext?.getAttribute("cy")) / 7620 };
      }),
      pictures: [...doc.getElementsByTagName("p:pic")].map(shape => {
        const off = shape.getElementsByTagName("a:off")[0]; const ext = shape.getElementsByTagName("a:ext")[0];
        return { name: shape.getElementsByTagName("p:cNvPr")[0]?.getAttribute("name"),
          x: Number(off?.getAttribute("x")) / 7620, y: Number(off?.getAttribute("y")) / 7620,
          width: Number(ext?.getAttribute("cx")) / 7620, height: Number(ext?.getAttribute("cy")) / 7620 };
      }),
      tables: [...doc.getElementsByTagName("a:tbl")].map(table => [...table.getElementsByTagName("a:tr")]
        .map(row => [...row.getElementsByTagName("a:tc")].map(text))),
    };
  }), xml);
  return { slides, notes: Object.entries(archive).filter(([entry]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(entry)).map(([, bytes]) => strFromU8(bytes)).join("\n") };
}

for (const theme of ["editorial-porcelain", "midnight-tech"] as const) test(`dense ${theme} fits text and delivers the same excerpts without changing source`, async ({ page }, testInfo) => {
  const before = await importFixture(page, await fixture(theme), testInfo);
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const observed = new Map<number, Awaited<ReturnType<typeof readAndCheckSlots>>>();
  for (const mode of ["studio", "present"] as const) {
    if (mode === "present") await pitch.getByRole("button", { name: "Present", exact: true }).first().click();
    for (const [index, id] of [[0, "dense-brief"], [1, "dense-table"], [3, "dense-cards"]] as const) {
      await goTo(page, index, id);
      const slots = await readAndCheckSlots(page);
      await expect(page.locator(".mindmap-pitch-slide [data-pitch-excerpt-cue]")).toContainText(/Excerpt/);
      if (mode === "studio") observed.set(index, slots);
      else expect(slots.map(slot => [slot.name, slot.text])).toEqual(observed.get(index)!.map(slot => [slot.name, slot.text]));
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${id}-${mode}.png`) });
    }
    await goTo(page, 0, "dense-brief");
    if (mode === "studio") {
      await pitch.getByRole("button", { name: "Speaker Notes", exact: true }).click();
      await expect(pitch.getByText("Presentation details", { exact: true })).toBeVisible();
      await expect(pitch).toContainText("保留原始资料及限制");
      await expect(pitch.locator("textarea")).toHaveCount(0);
      expect(await pitch.locator('[data-pitch-script="current"] [data-pitch-script-field="talkingPoints"] [data-pitch-script-value]').allTextContents())
        .toEqual(before.sheets[0].pitchDeck!.slides[0].speakerNotes.talkingPoints);
      await pitch.getByRole("button", { name: "Speaker Notes", exact: true }).click();
      const pptx = await exportPptx(page, testInfo, `SYNTHETIC-${theme}`);
      expect(pptx.slides).toHaveLength(4);
      expect(pptx.notes).toContain("保留原始资料及限制");
      for (const [index, slots] of observed) {
        const native = pptx.slides[index];
        for (const slot of slots.filter(value => index !== 1 || !value.name.startsWith("pitch:0:"))) {
          const shape = native.shapes.find(value => value.name === slot.name);
          expect(shape, `${slot.name} exported as a named native text box`).toBeDefined();
          expect(shape!.text).toBe(slot.text);
          for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(shape![key] - slot.canonical[key]), `${slot.name} ${key}`).toBeLessThanOrEqual(1);
        }
        if (index === 1) {
          const header = slots.filter(value => /^pitch:0:header:/.test(value.name));
          const cells = slots.filter(value => /^pitch:0:\d+:cell-/.test(value.name));
          expect(native.tables).toHaveLength(1);
          expect(native.tables[0].flat()).toEqual([...header, ...cells].map(value => value.text));
        }
      }
    } else {
      await pitch.getByRole("button", { name: "Notes (N)", exact: true }).click();
      const notes = pitch.getByRole("region", { name: "Speaker Notes", exact: true });
      await expect(notes).toBeVisible(); await expect(notes).toContainText("保留原始资料及限制");
      await pitch.getByRole("button", { name: "Close notes", exact: true }).click();
      await pitch.getByRole("button", { name: "Back to Studio", exact: true }).click();
    }
  }
  await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  expect(await backup(page, testInfo, "after-view-notes-and-export")).toEqual(before);
});

test("dense excerpts edit full source, preserve composition and discard canceled drafts", async ({ page }, testInfo) => {
  const before = await importFixture(page, await fixture(), testInfo);
  const expected = structuredClone(before.sheets[0].pitchDeck!.slides);
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const cases = [
    { slide: 0, id: "dense-brief", slot: "pitch:0:0:detail", label: "Edit bullet detail" },
    { slide: 1, id: "dense-table", slot: "pitch:0:0:cell-1", label: "Edit table cell" },
    { slide: 3, id: "dense-cards", slot: "pitch:0:0:body", label: "Edit card body" },
  ];
  const rawField = (slide: PitchSlideV2) => {
    const block = slide.blocks[0];
    if (block.kind === "bullets") return block.items[0].detail!;
    if (block.kind === "table") return block.rows[0].cells[1];
    if (block.kind === "cards") return block.items[0].body;
    throw new Error("Unexpected synthetic edit target");
  };
  for (const target of cases) {
    await goTo(page, target.slide, target.id);
    const raw = rawField(expected[target.slide]);
    const slot = page.locator(`.mindmap-pitch-slide [data-pitch-slot="${target.slot}"]`);
    const field = slot.getByRole("textbox", { name: target.label, exact: true });
    await slot.getByRole("button", { name: target.label, exact: true }).click();
    await expect(field).toHaveValue(raw.text);
    expect(await field.evaluate(element => getComputedStyle(element).overflowY)).toBe("auto");
    await field.fill("This canceled draft must never reach source.");
    await field.press("Escape"); await expect(field).toHaveCount(0);
    await slot.getByRole("button", { name: target.label, exact: true }).click();
    await expect(field).toHaveValue(raw.text);
    await pitch.focus(); await expect(field).toHaveCount(0);
    await slot.getByRole("button", { name: target.label, exact: true }).click();
    await expect(field).toHaveValue(raw.text);
    const committed = `${raw.text}\n已核对原文 ${target.id} 😀`;
    await field.fill(committed);
    // Explicit synthetic composition events, not an actual operating-system IME.
    await field.dispatchEvent("compositionstart", { data: "已核对" });
    await field.dispatchEvent("keydown", { key: "Enter", code: "Enter", keyCode: 229, ctrlKey: true, isComposing: true, bubbles: true });
    await expect(field).toBeFocused(); await expect(field).toHaveValue(committed);
    await field.dispatchEvent("keydown", { key: "Escape", code: "Escape", keyCode: 229, isComposing: true, bubbles: true });
    await expect(field).toBeFocused(); await expect(pitch).toBeVisible();
    await field.dispatchEvent("compositionend", { data: "已核对" });
    await field.press("Control+Enter"); await expect(field).toHaveCount(0);
    raw.text = committed;
    expected[target.slide].userEdited = true;
    await slot.getByRole("button", { name: target.label, exact: true }).click();
    await expect(field).toHaveValue(committed); await field.press("Escape");
  }
  await goTo(page, 0, "dense-brief");
  const subtitleSlot = page.locator('.mindmap-pitch-slide [data-pitch-slot="pitch:dense-brief:header:subheadline"]');
  const subtitle = subtitleSlot.getByRole("textbox", { name: "Edit slide subtitle", exact: true });
  const originalSubtitle = expected[0].subheadline!;
  await subtitleSlot.getByRole("button", { name: "Edit slide subtitle", exact: true }).click();
  await expect(subtitle).toHaveJSProperty("tagName", "INPUT");
  await expect(subtitle).toHaveValue(originalSubtitle);
  expected[0].subheadline = "Synthetic subtitle verified with Enter / 已核对";
  await subtitle.fill(expected[0].subheadline); await subtitle.press("Enter");
  await expect(subtitle).toHaveCount(0);
  await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  const after = await backup(page, testInfo, "after-intended-edits");
  expect(after.sheets[0].pitchDeck!.slides).toEqual(expected);
  expect(after.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  expected[0].subheadline = originalSubtitle;
  if (viewport) await page.setViewportSize(viewport);
  await openPitch(page); await goTo(page, 0, "dense-brief");
  await subtitleSlot.getByRole("button", { name: "Edit slide subtitle", exact: true }).click();
  await expect(subtitle).toHaveValue(originalSubtitle); await subtitle.press("Escape");
  await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  expect((await backup(page, testInfo, "after-subtitle-undo")).sheets[0].pitchDeck!.slides).toEqual(expected);
});

test("card moves retain raw identity across reopening, undo and a hidden neighbour", async ({ page }, testInfo) => {
  const doc = await fixture();
  const cards = doc.sheets[0].pitchDeck!.slides[3].blocks[0];
  if (cards.kind !== "cards") throw new Error("Unexpected synthetic card fixture");
  cards.items.push({ ...structuredClone(cards.items[5]), id: "card-6", title: "Synthetic initially hidden seventh card" });
  const before = await importFixture(page, doc, testInfo);
  const expected = structuredClone(before.sheets[0].pitchDeck!.slides);
  const expectedCards = expected[3].blocks[0];
  if (expectedCards.kind !== "cards") throw new Error("Unexpected imported card fixture");
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  const card = (id: string) => page.locator(`.mindmap-pitch-slide [data-pitch-card-id="${id}"]`);
  const saveAndCheck = async (name: string) => {
    await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
    const saved = await backup(page, testInfo, name);
    expect(saved.sheets[0].pitchDeck!.slides).toEqual(expected);
    expect(saved.sheets[0].rootTopic).toEqual(before.sheets[0].rootTopic);
  };
  const swap = (left: number, right: number) => {
    [expectedCards.items[left], expectedCards.items[right]] = [expectedCards.items[right], expectedCards.items[left]];
    expected[3].userEdited = true;
  };
  await goTo(page, 3, "dense-cards");
  await card("card-1").getByRole("button", { name: "Move card right", exact: true }).click();
  swap(1, 2);
  await saveAndCheck("after-middle-card-right");
  await openPitch(page); await goTo(page, 3, "dense-cards");
  await card("card-1").getByRole("button", { name: "Move card left", exact: true }).click();
  swap(1, 2);
  await saveAndCheck("after-reopened-card-left");
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
  swap(1, 2);
  expect((await backup(page, testInfo, "after-undo-left")).sheets[0].pitchDeck!.slides).toEqual(expected);
  if (viewport) await page.setViewportSize(viewport);
  await openPitch(page); await goTo(page, 3, "dense-cards");
  await expect(card("card-6")).toHaveCount(0);
  await card("card-5").getByRole("button", { name: "Move card right", exact: true }).click();
  await expect(card("card-5")).toHaveCount(0);
  await expect(card("card-6")).toBeVisible();
  swap(5, 6);
  await saveAndCheck("after-moving-to-hidden-neighbour");
});

for (const theme of ["editorial-porcelain", "midnight-tech"] as const) test(`boundary text, visible warning contrast and declared image reserves in ${theme}`, async ({ page }, testInfo) => {
  const doc = await fixture(theme);
  const deck = doc.sheets[0].pitchDeck!;
  deck.theme.brandAccent = "#FACC15";
  const wide = "WMWMWM".repeat(30); // 180 wide Latin glyphs, deliberately no break opportunities.
  const url = "https://example.test/ordinary-delivery-review/source-evidence/acceptance-criteria-and-dependencies?phase=review&owner=team";
  const mixed = `${url}\n保留原始资料及限制。\n确认负责人和验收结果，保留完整上下文。`;
  const tableSlide = deck.slides[1]; const cardSlide = deck.slides[3]; const bulletSlide = deck.slides[0];
  const table = tableSlide.blocks[0]; const cards = cardSlide.blocks[0]; const bullets = bulletSlide.blocks[0];
  if (table.kind !== "table" || cards.kind !== "cards" || bullets.kind !== "bullets") throw new Error("Unexpected synthetic fixture kinds");
  const grounded = (text: string, warning = false) => ({ text, epistemic: warning ? "placeholder" as const : "synthesis" as const, sourceRefs: [],
    ...(warning ? { groundingWarning: "Synthetic unverified placeholder for visible contrast testing." } : {}) });
  table.columns = ["Synthetic boundary case", "Visible source / 可见原文"];
  table.rows = [
    { cells: [grounded("Wide Latin placeholder"), grounded(wide, true)] },
    { cells: [grounded("Highlighted placeholder"), grounded("Confirm source evidence before approval.", true)], highlight: true },
    { cells: [grounded("Ordinary URL and CJK"), grounded(mixed)] },
  ];
  cards.items = cards.items.slice(0, 2).map((card, index) => ({ ...card, title: "Synthetic image and text boundary", body: grounded(`${wide}\n${mixed}`),
    imageUrl: `https://pitch-image.test/${index === 0 ? "available" : "unavailable"}.png`, imageAlt: "Synthetic one-pixel image" }));
  bullets.items = [
    { lead: "Wide Latin boundary", detail: grounded(wide) },
    { lead: "URL and explicit CJK line breaks", detail: grounded(mixed) },
  ];
  deck.slides = [tableSlide, cardSlide, bulletSlide];
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF8sAAAAASUVORK5CYII=", "base64");
  // Import renders thumbnails immediately, so route both declared images first.
  await page.route("https://pitch-image.test/**", route => route.request().url().endsWith("available.png") && !route.request().url().endsWith("unavailable.png")
    ? route.fulfill({ contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: image })
    : route.fulfill({ status: 503, body: "Controlled synthetic image failure" }));
  const before = await importFixture(page, doc, testInfo);
  const pitch = page.getByRole("dialog", { name: "Pitch Mode", exact: true });
  await goTo(page, 0, "dense-table");
  await readAndCheckSlots(page);
  for (const index of [0, 1]) {
    const text = page.locator(`.mindmap-pitch-slide [data-pitch-slot="pitch:0:${index}:cell-1"]`);
    await expect(text).toBeVisible();
    const contrast = await text.evaluate(element => {
      const rgba = (value: string) => {
        const parts = value.match(/[\d.]+/g)?.map(Number);
        if (!parts || parts.length < 3) throw new Error(`Unsupported color ${value}`);
        return [parts[0], parts[1], parts[2], parts[3] ?? 1];
      };
      const over = (front: number[], back: number[]) => front.slice(0, 3).map((value, index) => value * front[3] + back[index] * (1 - front[3])).concat(1);
      const luminance = (color: number[]) => color.slice(0, 3).map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
      const ancestors = []; for (let node: Element | null = element; node; node = node.parentElement) ancestors.push(node);
      let background = [255, 255, 255, 1];
      for (const node of ancestors.reverse()) {
        const style = getComputedStyle(node);
        if (style.opacity !== "1" || style.backgroundImage !== "none" || style.mixBlendMode !== "normal") throw new Error("Contrast needs a compositor for this surface");
        background = over(rgba(style.backgroundColor), background);
      }
      const foreground = over(rgba(getComputedStyle(element).color), background);
      const [dark, light] = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
      return (light + .05) / (dark + .05);
    });
    expect(contrast, `Visible placeholder row ${index} contrast`).toBeGreaterThanOrEqual(4.5);
  }
  await page.screenshot({ path: testInfo.outputPath(`${theme}-visible-warning-boundary.png`) });
  await goTo(page, 1, "dense-cards");
  const first = page.locator('.mindmap-pitch-slide [data-pitch-card-id="card-0"]');
  const second = page.locator('.mindmap-pitch-slide [data-pitch-card-id="card-1"]');
  await expect(first.locator("[data-pitch-image-slot] img")).toBeVisible();
  await expect.poll(() => first.locator("[data-pitch-image-slot] img").evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
  await expect(second.getByRole("img", { name: /^Image unavailable:/ })).toBeVisible();
  const slots = await readAndCheckSlots(page);
  for (const field of ["title", "body"]) {
    const left = slots.find(slot => slot.name === `pitch:0:0:${field}`)!;
    const right = slots.find(slot => slot.name === `pitch:0:1:${field}`)!;
    expect(right.text).toBe(left.text);
    for (const key of ["y", "width", "height"] as const) expect(Math.abs(left.canonical[key] - right.canonical[key])).toBeLessThanOrEqual(1);
  }
  const leftImage = await first.locator("[data-pitch-image-slot]").boundingBox();
  const rightImage = await second.locator("[data-pitch-image-slot]").boundingBox();
  for (const key of ["y", "width", "height"] as const) expect(Math.abs(leftImage![key] - rightImage![key])).toBeLessThanOrEqual(.75);
  await page.screenshot({ path: testInfo.outputPath(`${theme}-image-success-failure-boundary.png`) });
  await goTo(page, 2, "dense-brief"); await readAndCheckSlots(page);
  await page.screenshot({ path: testInfo.outputPath(`${theme}-wide-latin-cjk-url.png`) });
  const pptx = await exportPptx(page, testInfo, `SYNTHETIC-${theme}-boundary-images`);
  expect(pptx.slides).toHaveLength(3);
  const nativeImage = pptx.slides[1].pictures.find(shape => shape.name === "pitch:0:0:image");
  const failedImage = pptx.slides[1].shapes.find(shape => shape.name === "pitch:0:1:image-placeholder");
  expect(nativeImage).toBeDefined(); expect(failedImage).toBeDefined();
  expect(failedImage!.text).toBe("Image unavailable");
  for (const key of ["y", "width", "height"] as const) expect(Math.abs(nativeImage![key] - failedImage![key])).toBeLessThanOrEqual(1);
  for (const field of ["title", "body"]) {
    expect(pptx.slides[1].shapes.find(shape => shape.name === `pitch:0:0:${field}`)?.text)
      .toBe(pptx.slides[1].shapes.find(shape => shape.name === `pitch:0:1:${field}`)?.text);
  }
  expect(pptx.notes).toContain("Image unavailable");
  await pitch.getByRole("button", { name: "Exit (Esc)", exact: true }).click();
  expect(await backup(page, testInfo, "after-boundary-and-images")).toEqual(before);
});
