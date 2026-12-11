import { expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";

type PageFailure = { url: string; name: string; message: string; stack?: string };
type Diagnostics = { pages: Set<Page>; errors: PageFailure[] };
const diagnostics = new WeakMap<TestInfo, Diagnostics>();

/** Observe every real page, including separately authenticated collaboration clients. */
export function watchPitchPageErrors(context: BrowserContext, testInfo: TestInfo) {
  let state = diagnostics.get(testInfo);
  if (!state) { state = { pages: new Set(), errors: [] }; diagnostics.set(testInfo, state); }
  const record = state;
  const watch = (page: Page) => {
    if (record.pages.has(page)) return;
    record.pages.add(page);
    page.on("pageerror", error => record.errors.push({ url: page.url(), name: error.name, message: error.message, stack: error.stack }));
  };
  context.pages().forEach(watch); context.on("page", watch);
}

export async function assertNoPitchPageErrors(testInfo: TestInfo) {
  const state = diagnostics.get(testInfo);
  await testInfo.attach("pitch-page-errors", { body: JSON.stringify({ observedPages: state?.pages.size ?? 0, errors: state?.errors ?? [] }, null, 2), contentType: "application/json" });
  expect(state?.pages.size ?? 0, "At least one real browser page was observed").toBeGreaterThan(0);
  expect(state?.errors ?? [], "No uncaught errors on any observed Pitch client").toEqual([]);
}
