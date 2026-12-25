import { expect, test, type Page } from "@playwright/test";
import { documentFromTopic } from "../src/outline.js";
import { useLocalFixtures } from "./fixtures.js";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await useLocalFixtures(page, true);
  await page.route("**/api/ai/config?*", route => route.fulfill({ json: {
    tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture", dailyLimit: 100, remainingToday: 100, requiresLogin: false,
  } }));
});

test("Pro AI shows its web search hint in the signed-in editor without trial copy", async ({ page }) => {
  const configRequest = page.waitForRequest("**/api/ai/config?tier=pro");
  await page.goto("/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  await expect(page.getByRole("application")).toBeVisible();
  await configRequest;
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await expect(chat.getByText(/Web search runs only when live facts/i)).toBeVisible();
  await expect(chat.getByText(/tries left|try left/i)).toHaveCount(0);
});

function waitForChatWrite(page: Page) {
  return page.waitForResponse(response => response.request().method() === "POST" &&
    /^\/api\/mindmaps\/[^/]+\/ai-chat$/.test(new URL(response.url()).pathname));
}

test("the signed-in command palette opens chat and submits the selected AI question once", async ({ page }) => {
  const prompts: string[] = [];
  await page.route("**/api/ai/stream", route => {
    prompts.push(route.request().postDataJSON().prompt);
    return route.fulfill({ contentType: "text/event-stream", body:
      'event: done\ndata: {"summary":"Fixture reply","appliedCount":0}\n\n' });
  });
  await page.goto("/app");
  await page.getByRole("button", { name: "Create blank map", exact: true }).click();
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await chat.getByRole("button", { name: "Close AI panel" }).click();
  await expect(chat).toBeHidden();
  await page.getByRole("application").getByRole("treeitem").first().focus();
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: /Global command palette/ });
  const question = "Plan a research project";
  await palette.getByRole("combobox").fill(question);
  await palette.getByRole("option", { name: `Ask AI: "${question}"` }).click();
  await expect(palette).toBeHidden();
  await expect(chat.getByText("Fixture reply", { exact: true })).toBeVisible();
  expect(prompts).toEqual([question]);
});

test("a fresh AI map skips history reads until the chat panel is reopened", async ({ page }) => {
  const methods: string[] = [];
  const history: unknown[] = [];
  await page.route("**/api/mindmaps/*/ai-chat", route => {
    const request = route.request();
    methods.push(request.method());
    if (request.method() === "POST") history.push(...request.postDataJSON().messages);
    return route.fulfill({ json: { messages: history } });
  });
  await page.route("**/api/ai/stream", route => route.fulfill({ contentType: "text/event-stream", body:
    'event: done\ndata: {"summary":"Fixture reply","appliedCount":0}\n\n' }));

  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill("Research plan");
  const initialWrite = waitForChatWrite(page);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  expect((await initialWrite).request().postDataJSON().messages[0]).toMatchObject({ role: "user", content: "Research plan" });

  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await chat.getByRole("textbox").fill("Compare the options");
  const nextWrite = waitForChatWrite(page);
  await chat.getByRole("button", { name: "Send", exact: true }).click();
  expect((await nextWrite).request().postDataJSON().messages[0]).toMatchObject({ role: "user", content: "Compare the options" });
  expect(methods).toEqual(["POST", "POST"]);

  await page.keyboard.press("Control+j");
  await expect(chat).toBeHidden();
  const refresh = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith("/ai-chat"));
  await page.keyboard.press("Control+j");
  expect((await refresh).ok()).toBe(true);
  await expect(chat.getByText("Compare the options", { exact: true })).toBeVisible();
  expect(methods).toEqual(["POST", "POST", "GET"]);
});

for (const code of ["UPSTREAM_TIMEOUT", "INVALID_OUTPUT"]) {
  test(`refreshes the refunded allowance after ${code}`, async ({ page }) => {
    let configRequests = 0;
    await page.route("**/api/ai/config?*", route => {
      configRequests++;
      return route.fulfill({ json: {
        tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture", dailyLimit: 100, remainingToday: 100, requiresLogin: false,
      } });
    });
    await page.route("**/api/ai/stream", route => route.fulfill({ contentType: "text/event-stream", body: [
      `event: meta\ndata: ${JSON.stringify({ requestId: "fixture", tier: "pro", providerLabel: "Test fixture", modelLabel: "Fixture", isMock: false, remainingToday: 99, dailyLimit: 100 })}\n\n`,
      `event: error\ndata: ${JSON.stringify({ code, message: "Fixture generation failure" })}\n\n`,
    ].join("") }));
    await page.goto("/app");
    await page.getByRole("button", { name: "Create blank map", exact: true }).click();
    await expect(page.getByRole("application")).toBeVisible();
    const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
    await expect(chat).toBeVisible();
    await expect.poll(() => configRequests).toBeGreaterThan(0);
    const initialRequests = configRequests;
    await chat.getByRole("textbox").fill("Draw a plan");
    const chatWrite = waitForChatWrite(page);
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.getByText(/Fixture generation failure/)).toBeVisible();
    await expect.poll(() => configRequests).toBeGreaterThan(initialRequests);
    const response = await chatWrite;
    expect(response.status()).toBe(503);
    expect(response.request().postDataJSON()).toMatchObject({ messages: [
      { role: "user", content: "Draw a plan" },
      { role: "assistant", status: "error", errorCode: code },
    ] });
  });
}

const pastedReport = Array.from({ length: 38 }, (_, index) => `Month ${index + 1}: ${"sales ".repeat(94)}${index === 37 ? "Final conclusion" : "review"}`).join("\n\n");

test("shows actual sample coverage before sending the exact quoted passages", async ({ page }) => {
  const compactLength = (value: string) => value.replace(/\s/g, "").length;
  await page.route("**/api/ai/stream", (route) => route.fulfill({ contentType: "text/event-stream", body: [
    'event: map_patch\ndata: {"partial":{"root":{"title":"Sales review"}}}\n\n',
    'event: done\ndata: {"summary":"Ready","appliedCount":1}\n\n',
  ].join("") }));
  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill(pastedReport);
  const hint = page.getByRole("status").filter({ hasText: "Only 24 passages sampled" });
  await expect(hint).toBeVisible();
  const displayed = await hint.innerText();
  const request = page.waitForRequest("**/api/ai/stream");
  const chatWrite = waitForChatWrite(page);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const { sourcePassages } = (await request).postDataJSON() as { sourcePassages: { quote: string }[] };
  expect(sourcePassages).toHaveLength(24);
  expect(sourcePassages[0].quote).toContain("Month 1:");
  expect(sourcePassages.at(-1)?.quote).toContain("Final conclusion");
  const used = sourcePassages.reduce((sum, passage) => sum + compactLength(passage.quote), 0);
  expect(displayed).toContain(`${used}/${compactLength(pastedReport)}`);
  await expect(page.getByRole("treeitem", { name: /^Sales review,/ })).toBeVisible();
  const response = await chatWrite;
  expect(response.status()).toBe(503);
  const { messages } = response.request().postDataJSON();
  expect(messages).toMatchObject([{ role: "user" }, { role: "assistant", status: "done" }]);
  expect(messages[1]).not.toHaveProperty("requestSourcePassages");
});

test("can move the complete pasted report into manual selection without sending it", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  let sent = 0;
  page.on("request", (request) => { if (request.url().endsWith("/api/ai/stream")) sent++; });
  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill(pastedReport);
  await page.getByRole("status").filter({ hasText: "Only 24 passages sampled" }).getByRole("button", { name: "Add named source" }).click();
  await expect(page.locator("#lm-home-prompt")).toHaveValue("");
  await expect(page.getByRole("textbox", { name: "Paste original text" })).toHaveValue(pastedReport);
  await page.getByRole("button", { name: "Preview and select quotations" }).click();
  await expect(page.getByText(/Final conclusion/).last()).toBeVisible();
  expect(sent).toBe(0);
});

test("edits the selected topic in AI Chat with or without a written instruction", async ({ page }) => {
  const question = "请用法语画出水的三态";
  const title = "États de l’eau";
  const mapSummary = "Voici les trois états de l’eau.";
  const nodeSummary = "Un exemple a été ajouté.";
  const instruction = "请用日语展开这个节点";
  const japaneseSummary = "例を追加しました。";
  let streamRequests = 0;
  await page.route("**/api/ai/stream", route => {
    streamRequests++;
    const { intent, targetTopicId, prompt } = route.request().postDataJSON();
    const item = { title: prompt === instruction ? "氷" : "Glace" };
    const events = intent === "generate_map"
      ? [["map_patch", { partial: { root: { title, children: ["Solide", "Liquide", "Gaz"].map(title => ({ title })) } } }], ["done", { summary: mapSummary, appliedCount: 3 }]]
      : [["commands", { ops: [{ kind: "addChildren", targetTopicId, items: [item] }] }], ["done", { summary: prompt === instruction ? japaneseSummary : nodeSummary, appliedCount: 1 }]];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("") });
  });

  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill(question);
  const writtenRequest = page.waitForRequest("**/api/ai/stream");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  expect((await writtenRequest).postDataJSON()).toMatchObject({ tier: "pro", intent: "generate_map", prompt: question, locale: "en" });
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const composer = chat.getByRole("textbox");
  await expect(chat.getByText(mapSummary, { exact: true }).first()).toBeVisible();
  await expect(page.locator(".lm-editor-map-title")).toHaveText(title);

  await page.keyboard.press("Control+j");
  await expect(chat).toBeHidden();
  await page.keyboard.press("Control+Shift+J");
  await expect(chat).toBeHidden();
  await expect(page.getByPlaceholder("Enter AI command for this node and press Enter…")).toHaveCount(0);

  const topic = page.getByRole("treeitem", { name: /^Solide,/ });
  const targetTopicId = await topic.getAttribute("data-topic-id");
  const askInChat = page.getByRole("menuitem", { name: "Ask about this topic in AI Chat" });
  await page.getByTitle("Zen Mode").click();
  await topic.click({ button: "right" });
  await askInChat.click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveAttribute("placeholder", 'Ask AI about "Solide"…');
  expect(streamRequests).toBe(1);

  const topicActions = chat.getByRole("button", { name: "Topic actions" });
  const expand = page.getByRole("dialog", { name: "Topic actions" }).getByRole("button", { name: "Expand", exact: true });
  await topicActions.click();
  const shortcutRequest = page.waitForRequest("**/api/ai/stream");
  await expand.click();
  expect((await shortcutRequest).postDataJSON()).toMatchObject({ tier: "pro", intent: "expand", targetTopicId, prompt: "", context: { outline: { title } } });
  await expect(chat.getByText(nodeSummary, { exact: true }).first()).toBeVisible();

  await composer.fill(instruction);
  await chat.getByRole("button", { name: "Switch to full map context" }).click();
  await expect(topicActions).toHaveCount(0);
  await topic.click({ button: "right" });
  await askInChat.click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(instruction);
  await topicActions.click();
  const instructedShortcut = page.waitForRequest("**/api/ai/stream");
  await expand.click();
  expect((await instructedShortcut).postDataJSON()).toMatchObject({ tier: "pro", intent: "expand", targetTopicId, prompt: instruction });
  await expect(chat.getByText(japaneseSummary, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("treeitem", { name: /^氷,/ })).toBeVisible();
  expect(streamRequests).toBe(3);
});

test("continues a generated map after a manual edit and answers questions without changing the canvas", async ({ page }) => {
  const first = "Draw a launch plan";
  const edit = "把第一个分支改名，再给它加一个例子，不要重新生成";
  const question = "这张图里有几个任务？只回答，不要改图。";
  let branchId: string | null = null;
  await page.route("**/api/ai/stream", route => {
    const { prompt } = route.request().postDataJSON();
    const events = prompt === first
      ? [["map_patch", { partial: { root: { title: "Launch", children: [{ title: "Research" }, { title: "Delivery" }] } } }], ["done", { summary: "Plan drawn", appliedCount: 1 }]]
      : prompt === edit
        ? [["commands", { ops: [{ kind: "setTitle", targetTopicId: branchId, title: "Discovery" }, { kind: "addChildren", targetTopicId: branchId, items: [{ title: "Interview" }] }] }], ["done", { summary: "Branch updated", appliedCount: 2 }]]
        : [["message_delta", { delta: "No tasks yet." }], ["done", { summary: "No tasks yet.", appliedCount: 0 }]];
    return route.fulfill({ contentType: "text/event-stream", body: events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("") });
  });

  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill(first);
  const initialRequest = page.waitForRequest("**/api/ai/stream");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  expect((await initialRequest).postDataJSON()).toMatchObject({ tier: "pro", intent: "generate_map", prompt: first });
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const composer = chat.getByRole("textbox");
  async function send(text: string) {
    await composer.fill(text);
    const request = page.waitForRequest("**/api/ai/stream");
    await composer.press("Enter");
    return (await request).postDataJSON();
  }
  const topic = (name: string) => page.getByRole("treeitem", { name: new RegExp(`^${name},`) });
  await expect(chat.getByText("Plan drawn", { exact: true }).first()).toBeVisible();
  branchId = await topic("Research").getAttribute("data-topic-id");
  const siblingId = await topic("Delivery").getAttribute("data-topic-id");
  await page.keyboard.press("Control+j");
  await topic("Delivery").dblclick();
  const field = page.locator(".ProseMirror[contenteditable=true]");
  await field.fill("Owner revision");
  await field.press("Enter");
  await expect(topic("Owner revision")).toBeVisible();
  await page.keyboard.press("Control+j");
  await expect(chat.getByText("Plan drawn", { exact: true }).first()).toBeVisible();
  await chat.getByRole("button", { name: "Switch to full map context" }).click();

  expect(await send(edit)).toMatchObject({ tier: "pro", intent: "chat", history: [{ role: "user", content: first }, { role: "assistant", content: "Plan drawn", topicIds: [branchId, siblingId] }],
    context: { selectedTopicIds: [], outline: { title: "Launch", children: [{ id: branchId, title: "Research" }, { id: siblingId, title: "Owner revision" }] } } });
  await expect(topic("Discovery")).toHaveAttribute("data-topic-id", branchId!);
  await expect(topic("Interview")).toHaveAttribute("aria-level", "3");
  await expect(topic("Owner revision")).toHaveAttribute("data-topic-id", siblingId!);
  expect(await send(question)).toMatchObject({ tier: "pro", intent: "chat", context: { outline: { children: [
    { id: branchId, title: "Discovery", children: [{ title: "Interview" }] }, { id: siblingId, title: "Owner revision" },
  ] } } });
  await expect(chat.getByText("No tasks yet.", { exact: true })).toBeVisible();
  // Only the latest AI mutation shows Undo; the earlier pre-manual-edit AI turn hides its stale Undo button.
  const undoChanges = chat.getByRole("button", { name: "Undo", exact: true });
  await expect(undoChanges).toHaveCount(1);
  // LoroSyncAdapter coalesces the AI command batch (setTitle + addChildren) into a single undo step.
  await undoChanges.last().click();
  await expect(topic("Interview")).toHaveCount(0);
  await expect(topic("Research")).toHaveAttribute("data-topic-id", branchId!);
  await expect(topic("Owner revision")).toHaveAttribute("data-topic-id", siblingId!);
});

test("displays clickable search reference links directly in AI Chat after search completes", async ({ page }) => {
  await page.route("**/api/ai/stream", (route) => {
    const events = [
      ["step", {
        id: "web-search",
        phase: "search",
        status: "done",
        title: "Found 2 web sources (1 official/docs)",
        count: 2,
        sources: [
          { title: "Cloudflare D1 Documentation", url: "https://developers.cloudflare.com/d1/", domain: "developers.cloudflare.com", sourceType: "official" },
          { title: "D1 Community Guide", url: "https://example.org/d1-guide", domain: "example.org", sourceType: "web" },
        ],
      }],
      ["map_patch", { partial: { root: { title: "Cloudflare D1", children: [{ title: "Limits" }] } } }],
      ["done", { summary: "Mapped Cloudflare D1 from official documentation.", appliedCount: 1 }],
    ];
    return route.fulfill({
      contentType: "text/event-stream",
      body: events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(""),
    });
  });

  await page.goto("/app");
  await page.locator("#lm-home-prompt").fill("Cloudflare D1 official docs");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await expect(chat.getByText("Mapped Cloudflare D1 from official documentation.").first()).toBeVisible();

  // Reference links remain visibly rendered in the conversation after the process trace auto-collapses.
  await expect(chat.getByText("References (2)")).toBeVisible();
  const officialLink = chat.getByRole("link", { name: /Cloudflare D1 Documentation/ });
  await expect(officialLink).toBeVisible();
  await expect(officialLink).toHaveAttribute("href", "https://developers.cloudflare.com/d1/");
  await expect(officialLink).toHaveAttribute("target", "_blank");
  await expect(officialLink.getByText("Official")).toBeVisible();
  await expect(chat.getByRole("link", { name: /D1 Community Guide/ })).toHaveAttribute("href", "https://example.org/d1-guide");
});

test("collapses AI Chat by default when entering a mind map from the left sidebar", async ({ page }) => {
  const firstId = "11111111-1111-4111-8111-111111111111";
  const secondId = "22222222-2222-4222-8222-222222222222";
  const firstDoc = documentFromTopic("History Timeline");
  const secondDoc = documentFromTopic("Org Chart");
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: {
      maps: [
        { id: firstId, title: "History Timeline", access: "owner", workspaceId: null, updatedAt: "2026-12-04T10:00:00Z" },
        { id: secondId, title: "Org Chart", access: "owner", workspaceId: null, updatedAt: "2026-12-04T09:00:00Z" },
      ],
      workspaces: [], order: [], inboxInvites: [],
    },
  }));
  await page.route(`**/api/mindmaps/${firstId}`, (route) => route.fulfill({ json: { revision: 1, document: firstDoc } }));
  await page.route(`**/api/mindmaps/${secondId}`, (route) => route.fulfill({ json: { revision: 1, document: secondDoc } }));

  await page.goto("/app");
  const sidebar = page.locator("#lm-workspace-sidebar");
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  const chatToggle = page.getByRole("button", { name: "AI Chat", exact: true });

  await sidebar.getByRole("link", { name: "History Timeline" }).click();
  await expect(page).toHaveURL(`/app/mindmaps/${firstId}`);
  await expect(page.getByRole("application")).toBeVisible();
  await expect(chat).toBeHidden();
  await expect(chatToggle).toHaveAttribute("aria-pressed", "false");

  // User can still open AI Chat manually, and switching maps via the left sidebar collapses it again.
  await chatToggle.click();
  await expect(chat).toBeVisible();
  await expect(chatToggle).toHaveAttribute("aria-pressed", "true");

  await sidebar.getByRole("link", { name: "Org Chart" }).click();
  await expect(page).toHaveURL(`/app/mindmaps/${secondId}`);
  await expect(page.getByRole("application")).toBeVisible();
  await expect(chat).toBeHidden();
  await expect(chatToggle).toHaveAttribute("aria-pressed", "false");

  // Clicking the active map in the left sidebar while AI Chat is open also collapses AI Chat.
  await chatToggle.click();
  await expect(chat).toBeVisible();
  await sidebar.getByRole("link", { name: "Org Chart" }).click();
  await expect(chat).toBeHidden();
  await expect(chatToggle).toHaveAttribute("aria-pressed", "false");
});


