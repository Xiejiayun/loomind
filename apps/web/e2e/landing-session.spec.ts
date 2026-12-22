import { expect, test, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic, MindmapDocumentSchema, richTextToPlainText } from "@mindmap/core/model";
import { useEditableMapFixture } from "./editable-map-fixture.js";
import { useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

const landingTitle = "Weave scattered thoughts into quiet clarity.";

async function countLocalDraftMaps(page: Page) {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("loomind-db");
    open.onerror = () => reject(open.error);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains("docs")) open.result.createObjectStore("docs");
    };
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("docs")) { db.close(); resolve(0); return; }
      const tx = db.transaction("docs", "readonly");
      const ids = new Set<string>();
      const req = tx.objectStore("docs").openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const val = cursor.value as { kind?: string; mapId?: string } | undefined;
        if (val?.kind === "draft" && val.mapId) ids.add(val.mapId);
        cursor.continue();
      };
      tx.oncomplete = () => { db.close(); resolve(ids.size); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
}

async function holdSession(page: Page) {
  const workspaceRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/api\/(mindmaps|workspaces?)(?:\/|$)/.test(pathname)) workspaceRequests.push(pathname);
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let observed!: () => void;
  const requested = new Promise<void>((resolve) => { observed = resolve; });
  await page.route("**/api/auth/session", async (route) => {
    observed();
    await gate;
    await route.fallback();
  });
  return { requested, release, workspaceRequests };
}

test("the public homepage stays interactive while the session request is pending", async ({ page }) => {
  await useLocalFixtures(page);
  const session = await holdSession(page);
  await page.goto("/");
  await session.requested;

  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  await expect(page.getByText("Loading Loomind…", { exact: true })).toHaveCount(0);
  const header = page.locator(".lm-site-header");
  await expect(header.getByRole("link", { name: "Enter workspace" })).toHaveAttribute("href", "/app");
  await expect(page.locator(".lm-hero-actions").getByRole("link", { name: "Enter workspace" })).toHaveAttribute("href", "/app");
  await expect(page.locator(".lm-hero-actions").getByRole("link", { name: "Explore principles" })).toHaveAttribute("href", "#features");
  await expect(page.locator(".lm-closing").getByRole("link", { name: "Enter workspace" })).toHaveAttribute("href", "/app");
  await expect(page.locator('a[href="/try"], a[href="/try/"]')).toHaveCount(0);
  await expect(page.locator(".lm-showcase")).toBeVisible();
  await header.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(page.locator(".lm-theme")).toHaveAttribute("data-theme", "light");

  const resolved = page.waitForResponse("**/api/auth/session");
  session.release();
  await resolved;
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
});

test("a failed session check keeps the homepage visible and can be retried", async ({ page }) => {
  await useLocalFixtures(page);
  let failed = false;
  let release!: () => void;
  const retryGate = new Promise<void>((resolve) => { release = resolve; });
  let observed!: () => void;
  const retried = new Promise<void>((resolve) => { observed = resolve; });
  await page.route("**/api/auth/session", async (route) => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 503, json: { error: "Session fixture unavailable" } });
      return;
    }
    observed();
    await retryGate;
    await route.fallback();
  });
  await page.goto("/");

  const notice = page.getByRole("alert");
  await expect(notice).toContainText("Unable to verify sign-in status right now.");
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  await notice.getByRole("button", { name: "Retry" }).click();
  await retried;
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  await expect(page.getByText("Loading Loomind…", { exact: true })).toHaveCount(0);

  release();
  await expect(notice).toHaveCount(0);
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
});

for (const path of ["/", "/login"]) {
  test(`a resolved signed-in session redirects ${path} to the workspace`, async ({ page }) => {
    const map = await useEditableMapFixture(page, "Saved before sign-in");
    const session = await holdSession(page);
    await page.goto(path);
    await session.requested;
    if (path === "/") await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
    else await expect(page.getByText("Loading Loomind…", { exact: true })).toBeVisible();
    await expect(page.locator("#lm-home-prompt")).toHaveCount(0);
    expect(session.workspaceRequests).toEqual([]);

    session.release();
    await expect(page).toHaveURL("/app");
    await expect(page.locator("#lm-home-prompt")).toBeVisible();
    const card = page.getByRole("region", { name: "Recent mind maps" }).getByRole("listitem").filter({ hasText: map.title });
    const link = card.getByRole("link", { name: map.title, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/app/mindmaps/${map.id}`);
    const thumbnail = card.locator("img.lm-thumb-image");
    await expect(thumbnail).toBeVisible();
    await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: landingTitle })).toHaveCount(0);
  });
}

for (const path of ["/app", "/app/mindmaps/b20d682c-988a-48e2-8278-01796ed4faab?view=outline"]) {
  test(`the protected route ${path} waits for the session and preserves its sign-in destination`, async ({ page }) => {
    await useLocalFixtures(page);
    const session = await holdSession(page);
    await page.goto(path);
    await session.requested;
    await expect(page.getByText("Loading Loomind…", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: landingTitle })).toHaveCount(0);
    await expect(page.locator("#lm-home-prompt")).toHaveCount(0);
    await expect(page.getByRole("application")).toHaveCount(0);
    await expect(page).toHaveURL(path);

    session.release();
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
    await expect(page.getByRole("heading", { name: "Sign in to keep thinking." })).toBeVisible();
    expect(session.workspaceRequests).toEqual([]);
  });
}

for (const legacyPath of ["/try", "/try/"]) {
  const routeLabel = legacyPath.endsWith("/") ? `${legacyPath} (trailing slash)` : legacyPath;
  test(`legacy ${routeLabel} replaces history and redirects signed-out visitors to login without 404 or AI calls`, async ({ page }) => {
    await useLocalFixtures(page);
    const forbiddenRequests: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/(ai|mindmaps)(?:[/?]|$)/.test(request.url())) forbiddenRequests.push(request.url());
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
    await page.goto(legacyPath);

    await expect(page).toHaveURL("/login?next=%2Fapp");
    await expect(page.getByRole("heading", { name: "Sign in to keep thinking." })).toBeVisible();
    await expect(page.getByText("404", { exact: true })).toHaveCount(0);
    expect(forbiddenRequests).toEqual([]);

    await page.goBack();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { name: landingTitle })).toBeVisible();
  });

  test(`legacy ${routeLabel} replaces history to /app for signed-in visitors without creating maps or calling AI`, async ({ page }) => {
    await useWorkspaceFixtures(page);
    const personalHeading = page.getByRole("heading", { name: "Personal", level: 1 });
    const aiRequests: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/ai(?:[/?]|$)/.test(request.url())) aiRequests.push(request.url());
    });
    await page.goto("/app/personal");
    await expect(personalHeading).toBeVisible();
    await page.goto(legacyPath);

    await expect(page).toHaveURL("/app");
    await expect(page.locator("#lm-home-prompt")).toBeVisible();
    await expect(page.getByText("404", { exact: true })).toHaveCount(0);
    expect(aiRequests).toEqual([]);
    expect(await countLocalDraftMaps(page)).toBe(0);

    await page.goBack();
    await expect(page).toHaveURL("/app/personal");
    await expect(personalHeading).toBeVisible();
  });
}

test("transitional /app?importTry=1 imports a staged draft and chat once, clears storage after success, and does not duplicate on reload or revisit", async ({ page }) => {
  await useLocalFixtures(page, true);
  const stagedDoc = createDocument([
    createSheet("sheet-try", "Staged from try", createTopic("root", "Staged from try", {
      children: [createTopic("branch-1", "Saved branch")],
    })),
  ]);
  const stagedChat = [{ id: "try-msg-1", role: "user", content: "Keep this try question" }];
  const otherDraft = createDocument([createSheet("other", "Another tab", createTopic("other-root", "Newer draft"))]);

  await page.goto("/app");
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await page.evaluate(({ doc, chat, otherDraft }) => {
    sessionStorage.setItem("loomind:try-import:v1", JSON.stringify(doc));
    sessionStorage.setItem("loomind:try-chat-import:v1", JSON.stringify(chat));
    localStorage.setItem("loomind:sandbox-draft:v1", JSON.stringify(otherDraft));
  }, { doc: stagedDoc, chat: stagedChat, otherDraft });

  await page.goto("/app?importTry=1");
  await expect(page).toHaveURL(/\/app\/mindmaps\/[0-9a-f-]+$/);
  const mapUrl = page.url();
  const canvas = page.getByRole("application");
  await expect(canvas.getByText("Staged from try", { exact: true }).first()).toBeVisible();
  await expect(canvas.getByText("Saved branch", { exact: true }).first()).toBeVisible();

  // Staged sessionStorage entries are cleared once import succeeds
  expect(await page.evaluate(() => ({
    doc: sessionStorage.getItem("loomind:try-import:v1"),
    chat: sessionStorage.getItem("loomind:try-chat-import:v1"),
  }))).toEqual({ doc: null, chat: null });
  expect(await page.evaluate(() => localStorage.getItem("loomind:sandbox-draft:v1"))).toBe(JSON.stringify(otherDraft));

  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  if (!await chat.isVisible()) await page.getByTitle("Toggle AI Chat Panel (⌘J)").click();
  await expect(chat.getByText("Keep this try question", { exact: true })).toBeVisible();
  expect(await countLocalDraftMaps(page)).toBe(1);

  // Reload keeps the same map and creates no duplicate
  await page.reload();
  await expect(page).toHaveURL(mapUrl);
  await expect(canvas.getByText("Staged from try", { exact: true }).first()).toBeVisible();
  expect(await countLocalDraftMaps(page)).toBe(1);

  // Revisiting /app?importTry=1 after clearing creates no duplicate
  await page.goto("/app?importTry=1");
  await expect(page).toHaveURL("/app");
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  expect(await countLocalDraftMaps(page)).toBe(1);
});

test("/sandbox edits locally with only a session check and hands the edited draft to sign-in", async ({ page }) => {
  await useLocalFixtures(page);
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/api/")) return;
    if (pathname === "/api/auth/session" && request.method() === "GET") return;
    if (pathname === "/api/auth/challenge" && request.method() === "POST" && new URL(page.url()).pathname === "/login") return;
    apiRequests.push(`${request.method()} ${pathname}`);
  });

  await page.goto("/sandbox");
  const canvas = page.getByRole("application");
  await expect(canvas).toBeVisible();
  await page.getByRole("toolbar", { name: "Canvas quick actions" }).getByTitle("Insert Subtopic (Tab)").tap();
  const editor = canvas.locator(".ProseMirror[contenteditable=true]");
  await expect(editor).toBeFocused();
  const title = "Saved sandbox branch";
  await editor.fill(title);
  await editor.press("Enter");
  await expect(canvas.getByText(title, { exact: true }).first()).toBeVisible();

  await page.getByRole("button", { name: "Sign in to save & unlock AI" }).click();
  await expect(page).toHaveURL("/login?next=%2Fapp%3FimportTry%3D1");
  await expect(page.getByRole("heading", { name: "Sign in to keep thinking." })).toBeVisible();
  expect(apiRequests).toEqual([]);
  const { staged, draft } = await page.evaluate(() => ({
    staged: JSON.parse(sessionStorage.getItem("loomind:try-import:v1") ?? "null"),
    draft: JSON.parse(localStorage.getItem("loomind:sandbox-draft:v1") ?? "null"),
  }));
  const document = MindmapDocumentSchema.parse(staged?.document);
  expect(document).toEqual(MindmapDocumentSchema.parse(draft));
  expect(document.sheets[0].rootTopic.children.map(child => richTextToPlainText(child.title))).toContain(title);
});

test("sandbox preserves edits when reloaded before the autosave delay", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  const format = page.getByRole("button", { name: "Format", exact: true });
  await format.click();
  const presets = page.getByRole("group", { name: "Theme presets" });
  const preset = presets.getByRole("button", { pressed: false }).first();
  const name = await preset.innerText();
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await preset.click();
  await expect(presets.getByRole("button", { name, pressed: true })).toBeVisible();
  await page.reload();
  await page.clock.resume();
  await format.click();
  await expect(presets.getByRole("button", { name, pressed: true })).toBeVisible();
});

test("sandbox stays editable after a failed handoff and retries the latest draft", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.goto("/sandbox");
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    let blocked = true;
    Storage.prototype.setItem = function (key, value) {
      if (blocked && key === "loomind:try-import:v1") {
        blocked = false;
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      save.call(this, key, value);
    };
  });
  await page.getByRole("button", { name: "Save to my workspace" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Local save failed" });
  await expect(alert).toBeVisible();
  await expect(page).toHaveURL("/sandbox");
  await page.getByRole("button", { name: "Format", exact: true }).click();
  const presets = page.getByRole("group", { name: "Theme presets" });
  const preset = presets.getByRole("button", { pressed: false }).first();
  const name = await preset.innerText();
  await preset.click();
  await page.getByRole("button", { name: "Close format panel" }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("loomind:sandbox-draft:v1"))).not.toBeNull();
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page).toHaveURL(/\/app\/mindmaps\/[0-9a-f-]+$/);
  await page.getByRole("button", { name: "Format", exact: true }).click();
  await expect(presets.getByRole("button", { name, pressed: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("loomind:sandbox-draft:v1"))).toBeNull();
});

test("sandbox warns when autosave is unavailable but can still hand off to login", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "loomind:sandbox-draft:v1") throw new DOMException("Quota exceeded", "QuotaExceededError");
      save.call(this, key, value);
    };
  });
  await page.getByRole("button", { name: "Format", exact: true }).click();
  await page.getByRole("group", { name: "Theme presets" }).getByRole("button", { pressed: false }).first().click();
  await page.getByRole("button", { name: "Close format panel" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Local save failed" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in to save & unlock AI" }).click();
  await expect(page).toHaveURL("/login?next=%2Fapp%3FimportTry%3D1");
  expect(await page.evaluate(() => sessionStorage.getItem("loomind:try-import:v1"))).not.toBeNull();
});

test("public /terms and /privacy legal pages render without requiring sign-in", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "Terms of Service" })).toBeVisible();
  await page.getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL("/privacy");
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
});
