import { expect, test, type Page } from "@playwright/test";
import { openBlankEditor, useLocalFixtures } from "./fixtures.js";

type FixtureEvent = [string, Record<string, unknown>];

async function installControlledStream(page: Page) {
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    let active: ReadableStreamDefaultController<Uint8Array> | undefined;
    const encoder = new TextEncoder();
    window.addEventListener("fixture-ai-events", (event) => {
      const { events, close } = (event as CustomEvent<{
        events: Array<[string, Record<string, unknown>]>;
        close: boolean;
      }>).detail;
      if (!active) throw new Error("No active fixture AI stream");
      active.enqueue(encoder.encode(events.map(([name, data]) =>
        `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`,
      ).join("")));
      if (close) {
        active.close();
        active = undefined;
      }
    });
    window.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith("/api/ai/stream")) return fetch(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          active = controller;
          document.documentElement.dataset.fixtureAiStream = "open";
          init?.signal?.addEventListener("abort", () => {
            if (active !== controller) return;
            active = undefined;
            controller.error(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        },
        cancel() { active = undefined; },
      });
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    };
  });
}

async function emit(page: Page, events: FixtureEvent[], close = false) {
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent("fixture-ai-events", { detail })), { events, close });
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installControlledStream(page);
});

test("switching the AI preview height preserves manual zoom while a map streams", async ({ page }, testInfo) => {
  await page.setViewportSize(testInfo.project.use.viewport!);
  await useLocalFixtures(page, true);
  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill("Map a weekend trip to Oxford");
  await page.getByRole("button", { name: "Start", exact: true }).tap();
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ai-stream", "open");
  const panel = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const root = { title: "Oxford", children: [{ title: "Saturday" }] };
  await emit(page, [["map_patch", { partial: { root } }]]);
  const canvas = page.getByRole("application");
  await expect(canvas.getByText("Saturday", { exact: true })).toBeVisible();
  const scale = page.getByRole("button", { name: /^Reset 100%/ });
  const fitted = await scale.innerText();
  await page.getByRole("button", { name: /^Zoom out/ }).tap();
  await expect(scale).not.toHaveText(fitted);
  const chosen = await scale.innerText();
  await panel.getByRole("button", { name: "Full height" }).tap();
  await panel.getByRole("button", { name: "Half height (view canvas)" }).tap();
  await emit(page, [
    ["map_patch", { partial: { root: { ...root, children: [...root.children, { title: "Sunday" }] } } }],
    ["done", { summary: "Weekend complete", appliedCount: 3 }],
  ], true);
  await expect(canvas.getByText("Sunday", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
  await expect(scale).toHaveText(chosen);
});

test("keeps a manual illustration chosen while generation is still streaming", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill("Draw an illustrated journal mind map for my weekly training");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ai-stream", "open");
  const patch = { recommendedSkeleton: "illustrated-journal", root: {
    title: "Winter fitness", children: [{ title: "Day one", illustrationHint: "🏃" }],
  } };
  await emit(page, [["map_patch", { partial: patch }]]);
  const branch = page.getByRole("button", { name: /Change illustration · Day one/ });
  await expect(branch.locator("img")).toHaveAttribute("data-theme-illustration", "fluent-person-running");
  await branch.click();
  const dialog = page.getByRole("dialog", { name: "Theme studio" });
  await dialog.getByRole("button", { name: "Running shoe", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply theme" }).click();
  await expect(branch.locator("img")).toHaveAttribute("data-theme-illustration", "fluent-running-shoe");
  await expect(chat.getByRole("button", { name: "Stop generating" })).toBeVisible();
  await emit(page, [
    ["map_patch", { partial: { ...patch, root: { ...patch.root, children: [
      { title: "Day one", illustrationHint: "🚴" }, { title: "Day two", illustrationHint: "🏊" },
    ] } } }],
    ["done", { summary: "Training complete", appliedCount: 3 }],
  ], true);
  await expect(chat.getByRole("button", { name: "Stop generating" })).toHaveCount(0);
  await expect(page.locator('[data-theme-illustration="fluent-person-swimming"]')).toBeVisible();
  await expect(branch.locator("img")).toHaveAttribute("data-theme-illustration", "fluent-running-shoe");
});

test("keeps every streamed delta and the final turn in persisted chat when completion arrives in the same burst", async ({ page }) => {
  await openBlankEditor(page);
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const prompt = "Explain this map without changing it";
  await chat.getByRole("textbox").fill(prompt);
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-fixture-ai-stream", "open");

  await emit(page, [["message_delta", { delta: "First preview. " }]]);
  await expect(chat.getByText("First preview.", { exact: true })).toBeVisible();
  const deltas = Array.from({ length: 1000 }, (_, index) => `${index}中文🌱 `);
  const fullText = `First preview. ${deltas.join("")}`.trim();
  await emit(page, [
    ["step", { id: "search", phase: "search", title: "Reference found", status: "done", sources: [
      { title: "Source preserved", url: "https://example.org/source", domain: "example.org", sourceType: "web" },
    ] }],
    ...deltas.map((delta): FixtureEvent => ["message_delta", { delta }]),
    ["done", { summary: "Complete", appliedCount: 0 }],
  ], true);
  await expect(chat.getByText(fullText, { exact: true })).toHaveText(fullText);
  await expect(chat.getByRole("link", { name: /Source preserved/ })).toBeVisible();
  await expect(chat.getByRole("button", { name: "Stop generating" })).toHaveCount(0);

  // Read the real IndexedDB persistence boundary, including the user turn and metadata.
  await expect.poll(() => page.evaluate(() => new Promise<unknown[]>((resolve, reject) => {
    const request = indexedDB.open("loomind-ai-chat-v1");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("threads", "readonly").objectStore("threads").getAll();
      read.onsuccess = () => { db.close(); resolve(read.result.flatMap((record) => record.messages)); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }))).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: "user", content: prompt }),
    expect.objectContaining({ role: "assistant", content: fullText, status: "done", steps: expect.arrayContaining([
      expect.objectContaining({ id: "search", sources: expect.arrayContaining([expect.objectContaining({ title: "Source preserved" })]) }),
    ]) }),
  ]));
});

for (const outcome of ["error", "abort"] as const) {
  test(`queued preview cannot overwrite ${outcome} or the next turn`, async ({ page }) => {
    await openBlankEditor(page);
    const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
    await chat.getByRole("textbox").fill("Explain the current map");
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-fixture-ai-stream", "open");
    const events: FixtureEvent[] = [["message_delta", { delta: "Unfinished preview" }]];
    if (outcome === "error") events.push(["error", { code: "UPSTREAM_ERROR", message: "Fixture failure" }]);
    await emit(page, events, outcome === "error");
    if (outcome === "abort") await chat.getByRole("button", { name: "Stop generating" }).click();
    const terminal = outcome === "error" ? /Fixture failure/ : "Generation stopped. Completed nodes remain on the canvas.";
    await expect(chat.getByText(terminal)).toBeVisible();

    await page.evaluate(() => { delete document.documentElement.dataset.fixtureAiStream; });
    await chat.getByRole("textbox").fill("A new turn");
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-fixture-ai-stream", "open");
    await emit(page, [["message_delta", { delta: "Next turn intact" }], ["done", { summary: "Complete", appliedCount: 0 }]], true);
    await expect(chat.getByText("Next turn intact", { exact: true })).toBeVisible();
    await expect(chat.getByText(terminal)).toBeVisible();
    await expect(chat.getByText("Unfinished preview", { exact: true })).toHaveCount(0);
  });
}
