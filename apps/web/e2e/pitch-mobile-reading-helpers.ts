import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { computePitchTopicHashes, createTopic, PitchDeckV2Schema, type MindmapDocument, type PitchSlideV2 } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { useLocalFixtures } from "./fixtures.js";
import { sourceEditorFixture, valueAt } from "./pitch-source-editor-fixtures.js";
import { expandSourceSections, expectRawScript, sourceField, sourcePanel } from "./pitch-source-editor-helpers.js";

export const mobileLabels = {
  en: { pitch: "Pitch", more: "More actions", notes: "Speaker Notes", qa: "Anticipated Q&A", present: "Present", previous: "Previous slide", next: "Next slide", back: "Back to Studio", exit: "Exit (Esc)", reader: "View full content", presentNotes: "Notes (N)" },
  de: { pitch: "Pitch", more: "Mehr Aktionen", notes: "Vortragsnotizen", qa: "Erwartete Q&A", present: "Präsentieren", previous: "Vorherige Folie", next: "Nächste Folie", back: "Zurück zum Studio", exit: "Beenden (Esc)", reader: "Gesamten Inhalt ansehen", presentNotes: "Notizen (N)" },
  zh: { pitch: "演说", more: "更多操作", notes: "演讲稿与备注", qa: "预期 Q&A", present: "全屏演示", previous: "上一页", next: "下一页", back: "返回工坊", exit: "退出 (Esc)", reader: "查看完整内容", presentNotes: "备注 (N)" },
} as const;
export type ReadingLocale = keyof typeof mobileLabels;
export type ReadingViewerSnapshots = {
  revision: number;
  document: MindmapDocument;
  reads: { revision: number; ifNoneMatch: string | undefined; status: number }[];
};
export const mobilePitch = (page: Page) => page.locator("[data-pitch-mode]");
export const rawRenderer = (page: Page) => page.locator(".mindmap-pitch-slide [data-pitch-source-slide-index]");
const readingMapId = "b20d682c-988a-48e2-8278-01796ed4faac";

/** WebKit cannot route.fulfill a 304; use the same real HTTP fixture pattern as partial SSE tests. */
export async function openReadingViewerSnapshots(origin: string, snapshots: ReadingViewerSnapshots) {
  const pathname = `/api/mindmaps/${readingMapId}`;
  const server = createServer((request, response) => {
    const cors = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "If-None-Match, X-Loomind-Locale, X-Loomind-Owner, X-Loomind-DB-Bookmark, Cache-Control, Pragma" };
    if (request.method === "OPTIONS") { response.writeHead(204, cors); response.end(); return; }
    if (request.url !== pathname) { response.writeHead(404, cors); response.end(); return; }
    if (!["GET", "HEAD"].includes(request.method ?? "")) { response.writeHead(405, cors); response.end(); return; }
    const { revision, document } = snapshots;
    const conditional = request.headers["if-none-match"];
    const ifNoneMatch = Array.isArray(conditional) ? conditional.join(",") : conditional;
    const etag = `"${revision}"`; const status = ifNoneMatch === etag ? 304 : 200;
    response.writeHead(status, { ...cors, ETag: etag, "Cache-Control": "no-store", "Content-Type": "application/json",
      "X-Loomind-Test-Read": String(snapshots.reads.length + 1) });
    snapshots.reads.push({ revision, ifNoneMatch, status: response.statusCode });
    response.end(status === 304 || request.method === "HEAD" ? undefined : JSON.stringify({ revision, document }));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local synthetic snapshot endpoint");
  return { url: `http://127.0.0.1:${address.port}${pathname}`,
    close: () => new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }) };
}

/** A hidden first page and repeated IDs make displayed ordinal/ID lookup incorrect. */
export function mobileReadingFixture(dark = false) {
  const doc = sourceEditorFixture(); const sheet = doc.sheets[0]; const deck = sheet.pitchDeck!;
  sheet.rootTopic.children = [createTopic("reading-source-one", "Readable source one"), createTopic("reading-source-two", "Readable source two")];
  const first = structuredClone(deck.slides[0]); first.hidden = true; first.headline = "HIDDEN RAW PAGE ZERO";
  const second = structuredClone(deck.slides[0]); second.headline = "VISIBLE RAW PAGE ONE";
  const cards = second.blocks[0]; if (cards.kind !== "cards") throw new Error("Expected source cards");
  cards.items[1].body.text = "W".repeat(565) + "END-UNBROKEN-VISIBLE-RAW-ONE";
  second.sourceTopicIds = ["reading-source-one"];
  second.speakerNotes.caveatsAndSources[0] = "RAW-ONE research question preserves the correct original source.";
  const third = structuredClone(deck.slides[2]); third.headline = "VISIBLE RAW PAGE TWO"; third.sourceTopicIds = ["reading-source-two"];
  const hashes = computePitchTopicHashes(sheet);
  for (const slide of [first, second, third]) slide.sourceHashes = Object.fromEntries(slide.sourceTopicIds.map(id => [id, hashes[id]]));
  deck.deckId = "SYNTHETIC-mobile-complete-reading";
  deck.slides = [first, second, third]; deck.theme.themeId = dark ? "midnight-tech" : "editorial-porcelain";
  deck.qaBrief = [{ id: "mobile-reading-qa", persona: "Synthetic reviewer", question: "RAW-ONE complete review question?",
    suggestedAnswer: { text: "RAW-ONE complete review answer.", epistemic: "synthesis", sourceRefs: [] }, relatedSlideIds: [second.slideId] }];
  PitchDeckV2Schema.parse(deck); return doc;
}

export async function openLocalizedReadingPitch(page: Page, locale: ReadingLocale, doc: MindmapDocument, viewer = false, viewerSnapshotUrl?: string) {
  const id = readingMapId; const writes: string[] = [];
  // Editable cloud sessions require a genuine binary checkpoint, unlike snapshot-only viewers.
  const snapshot = new LoroSyncAdapter(doc).exportSnapshot();
  expect(LoroSyncAdapter.fromSnapshot(snapshot).getDocument()).toEqual(doc);
  const checkpoint = { room: "a52d682c-988a-48e2-8278-01796ed4faac", cursor: 0, snapshot: Buffer.from(snapshot).toString("base64") };
  await useLocalFixtures(page, true);
  const maps = [{ id, title: "Synthetic mobile reading", access: viewer ? "viewer" : "owner", workspaceId: null, updatedAt: "2026-12-12T00:00:00Z" }];
  await page.route("**/api/workspace/bootstrap", route => route.fulfill({ json: { maps, workspaces: [], order: [], inboxInvites: [] } }));
  await page.route("**/api/mindmaps", route => route.fulfill({ json: maps }));
  await page.route(`**/api/mindmaps/${id}**`, async route => {
    const request = route.request(); const pathname = new URL(request.url()).pathname;
    const mutatingMethod = !["GET", "HEAD"].includes(request.method());
    if (pathname === `/api/mindmaps/${id}/collab`) {
      // Only the exact documented presence shape is exempt. Binary deltas,
      // unexpected payload keys and other methods remain visible write attempts.
      if (mutatingMethod) {
        const body = request.method() === "POST" ? request.postDataJSON() as Record<string, unknown> : null;
        const presenceOnly = body && ["peerId", "name", "color"].every(key => typeof body[key] === "string")
          && Object.keys(body).every(key => ["peerId", "name", "color", "selectedTopicIds"].includes(key))
          && (body.selectedTopicIds === undefined || Array.isArray(body.selectedTopicIds) && body.selectedTopicIds.every(id => typeof id === "string"));
        if (!presenceOnly) writes.push(`${request.method()} ${request.url()} non-presence payload`);
      }
      return route.fulfill({ json: { revision: 1, latestSeq: 0, updates: [], peers: [], seq: 1 } });
    }
    if (mutatingMethod) writes.push(`${request.method()} ${request.url()}`);
    if (pathname !== `/api/mindmaps/${id}`) return route.fallback();
    if (viewer) {
      if (!viewerSnapshotUrl) throw new Error("Viewer reading requires the real conditional HTTP snapshot fixture");
      return route.continue({ url: viewerSnapshotUrl });
    }
    return route.fulfill({ json: { revision: 1, document: doc, checkpoint }, headers: { ETag: '"1"', "Cache-Control": "no-store" } });
  });
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
  const sidebar = page.locator("#lm-workspace-sidebar");
  if (page.viewportSize()!.width < 600) await page.getByRole("button", { name: "Open sidebar", exact: true }).click();
  await expect(sidebar).toBeVisible();
  const theme = doc.sheets[0].pitchDeck!.theme.themeId === "midnight-tech" ? "dark" : "light";
  const themeSwitch = sidebar.getByRole("button", { name: theme === "dark" ? "Switch to dark mode" : "Switch to light mode", exact: true });
  if (await themeSwitch.isVisible()) await themeSwitch.click();
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", theme);
  if (locale !== "en") {
    await sidebar.getByRole("button", { name: "Switch language", exact: true }).click();
    await page.getByRole("menuitemradio", { name: locale === "de" ? /Deutsch/ : /简体中文/ }).click();
  }
  await page.goto(`/app/mindmaps/${id}`); await expect(page.getByRole("application")).toBeVisible();
  // An editable host first mounts its starter map while the real cloud snapshot loads.
  await expect(page.getByRole("application").locator(`[role="treeitem"][data-topic-id="${doc.sheets[0].rootTopic.id}"]`)).toBeVisible();
  const labels = mobileLabels[locale];
  const pitch = page.getByRole("button", { name: labels.pitch, exact: true });
  if (!await pitch.isVisible()) await page.getByRole("button", { name: labels.more, exact: true }).last().click();
  await pitch.click(); await expect(mobilePitch(page)).toHaveAttribute("data-pitch-mode", "studio");
  await expect(rawRenderer(page)).toContainText(doc.sheets[0].pitchDeck!.slides[0].headline);
  return writes;
}

/** Intersect every clipping ancestor, including the viewport; a large rect alone is insufficient. */
export async function clippedGeometry(locator: Locator) {
  return locator.evaluate(element => {
    const fixedStyles = (node: Element) => {
      const css = getComputedStyle(node);
      return { transform: css.transform, perspective: css.perspective, filter: css.filter, backdropFilter: css.backdropFilter,
        contain: css.contain, willChange: css.willChange, contentVisibility: css.contentVisibility, containerType: css.containerType };
    };
    const fixedContainingBlock = (node: Element) => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const css = fixedStyles(parent);
        if ([css.transform, css.perspective, css.filter, css.backdropFilter].some(value => value && value !== "none")
          || /\b(layout|paint|strict|content)\b/.test(css.contain)
          || /\b(transform|perspective|filter|backdrop-filter)\b/.test(css.willChange)
          || css.contentVisibility === "auto" || css.containerType && css.containerType !== "normal") return parent;
      }
      return null;
    };
    const box = element.getBoundingClientRect();
    let left = Math.max(0, box.left), top = Math.max(0, box.top), right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom);
    let escapedToViewport = getComputedStyle(element).position === "fixed" && !fixedContainingBlock(element);
    const ancestors = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const rect = parent.getBoundingClientRect(); const css = getComputedStyle(parent);
      if (!escapedToViewport && ["hidden", "clip", "auto", "scroll"].includes(css.overflowX)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
      if (!escapedToViewport && ["hidden", "clip", "auto", "scroll"].includes(css.overflowY)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
      const containingBlock = css.position === "fixed" ? fixedContainingBlock(parent) : undefined;
      ancestors.push({ tag: parent.tagName, position: css.position, overflowX: css.overflowX, overflowY: css.overflowY,
        x: rect.x, y: rect.y, width: rect.width, height: rect.height, ...fixedStyles(parent), clippingApplied: !escapedToViewport,
        fixedContainingBlock: containingBlock === undefined ? undefined : containingBlock === null ? "viewport" : containingBlock.tagName });
      // A viewport-fixed overlay escapes overflow on unrelated DOM ancestors.
      // Keep every inner clip and keep outer clips when a real fixed containing block exists.
      if (css.position === "fixed" && containingBlock === null) escapedToViewport = true;
    }
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { x: box.x, y: box.y, width: box.width, height: box.height, visibleWidth: Math.max(0, right - left), visibleHeight: Math.max(0, bottom - top),
      centerHit: { insideTarget: element.contains(hit), tag: hit?.tagName, action: hit?.closest("[data-pitch-action]")?.getAttribute("data-pitch-action") }, ancestors };
  });
}

export async function expectTouchTarget(locator: Locator) {
  await expect(locator).toBeVisible();
  let geometry: Awaited<ReturnType<typeof clippedGeometry>> | undefined;
  await expect.poll(async () => {
    const box = geometry = await clippedGeometry(locator);
    return box.width >= 44 && box.height >= 44 && box.visibleWidth >= box.width - 1 && box.visibleHeight >= box.height - 1;
  }, { message: "The entire 44px action fits its clipping ancestors and viewport" }).toBe(true).catch(async error => {
    await test.info().attach("failed-target-geometry", { body: JSON.stringify({ locator: String(locator), geometry }, null, 2), contentType: "application/json" });
    throw error;
  });
  expect(await locator.evaluate(element => {
    const box = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }), "The action center receives a real pointer event").toBe(true);
}

export async function reachByTab(page: Page, scope: Locator, target: Locator) {
  await scope.focus();
  const limit = await scope.locator('button:visible, input:visible, textarea:visible, select:visible, [href]:visible, [tabindex]:visible').count() + 3;
  for (let step = 0; step < limit; step++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate(element => element === document.activeElement)) return;
  }
  await expect(target, "Action is reachable by real Tab traversal").toBeFocused();
}

export async function readCompletePresentSource(page: Page, rawSlide: PitchSlideV2, testInfo: TestInfo, label: string) {
  const panel = sourcePanel(page); await expect(panel).toHaveAttribute("data-mode", "view");
  await expect(panel.locator('input, textarea, [contenteditable="true"], [data-pitch-source-action="save"], [data-pitch-source-action="add-field"], [data-pitch-source-action="add-note"], [data-pitch-source-action="remove-note"]')).toHaveCount(0);
  const close = panel.locator('[data-pitch-source-action="cancel"]'); await expectTouchTarget(close);
  await expandSourceSections(page);
  for (const path of ["headline", "blocks.0.items.1.body.text", "blocks.0.items.7.body.text", "blocks.3.content.text"]) {
    const value = sourceField(page, path).locator("[data-pitch-script-value]");
    expect(await value.textContent(), `Exact raw value ${path}`).toBe(String(valueAt(rawSlide, path)));
    await value.scrollIntoViewIfNeeded();
    const geometry = await clippedGeometry(value); expect(geometry.visibleWidth).toBeGreaterThan(0); expect(geometry.visibleHeight).toBeGreaterThan(0);
    if (path === "blocks.0.items.1.body.text") await page.screenshot({ path: testInfo.outputPath(`${label}-long-token.png`) });
  }
  await expectRawScript(panel.locator('[data-pitch-script="current"]'), rawSlide.speakerNotes);
  const values = await panel.locator('[data-pitch-script-value][data-presence="value"]').evaluateAll(elements => elements.map(element => {
    const css = getComputedStyle(element); return { text: element.textContent?.slice(0, 40), font: parseFloat(css.fontSize), userSelect: css.userSelect };
  }));
  expect(values.length).toBeGreaterThan(20);
  for (const value of values) { expect(value.font, value.text).toBeGreaterThanOrEqual(14); expect(value.userSelect, value.text).not.toBe("none"); }
  const scroll = panel.locator("form > div").first();
  const geometry = await clippedGeometry(scroll); expect(geometry.visibleHeight, "The complete source has a usable clipped reading area").toBeGreaterThanOrEqual(100);
  const overflow = panel.locator('[data-pitch-script-field="overflowText"] [data-pitch-script-value]');
  expect(await overflow.textContent()).toBe(rawSlide.speakerNotes.overflowText);
  await overflow.scrollIntoViewIfNeeded();
  await overflow.evaluate(element => {
    const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
  });
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(rawSlide.speakerNotes.overflowText);
  await page.evaluate(() => getSelection()?.removeAllRanges());
  const horizontalOverflow = await panel.evaluate(element => Array.from(element.querySelectorAll<HTMLElement>("div, section, form")).filter(node => node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1)
    .map(node => ({ tag: node.tagName, width: node.clientWidth, scroll: node.scrollWidth })));
  expect(horizontalOverflow, "Long tokens wrap without any horizontal scroll requirement").toEqual([]);
  await expectTouchTarget(close);
  await testInfo.attach(`${label}-reading-geometry`, { body: JSON.stringify({ viewport: page.viewportSize(), reading: geometry, values }, null, 2), contentType: "application/json" });
  await page.screenshot({ path: testInfo.outputPath(`${label}-reader.png`) });
}
