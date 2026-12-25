import { expect, test, type Locator } from "@playwright/test";
import { documentFromTopic } from "../src/outline.js";
import { useEditableMapFixture } from "./editable-map-fixture.js";
import { openAccountSettings, openBlankEditor, useLocalFixtures, useWorkspaceFixtures } from "./fixtures.js";

async function expectTouchTarget(button: Locator) {
  await expect(button).toBeInViewport({ ratio: 1 });
  await button.tap({ trial: true });
  const bounds = await button.boundingBox();
  expect(bounds!.width).toBeGreaterThanOrEqual(44);
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
}

test("landing header and signed-in mobile editor keep touch targets and topic editing intact", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/");
  const header = page.locator(".lm-site-header");
  await expect(header).toBeVisible();
  for (const control of await header.locator("a, button").all()) await expectTouchTarget(control);
  await header.getByRole("button", { name: /Switch language/ }).tap();
  await page.getByRole("menuitemradio", { name: /简体中文/ }).tap();
  for (const control of await header.locator("a, button").all()) await expectTouchTarget(control);
  await header.getByRole("button", { name: /Switch language/ }).tap();
  await page.getByRole("menuitemradio", { name: /English/ }).tap();
  const enterLink = header.getByRole("link", { name: "Enter workspace" });
  await expect(enterLink).toHaveAttribute("href", "/app");
  await enterLink.tap();
  await expect(page).toHaveURL("/login?next=%2Fapp");
  await expect(page.getByRole("heading", { name: "Sign in to keep thinking." })).toBeVisible();

  await openBlankEditor(page);
  await expect(page.getByRole("complementary", { name: "AI Chat Assistant" })).toBeHidden();
  const dock = page.getByRole("toolbar", { name: "Canvas quick actions" });
  await expect(dock.getByRole("button")).toHaveCount(3);
  await expect(dock.getByRole("button", { name: "AI Expand" })).toHaveCount(0);
  for (const button of await dock.getByRole("button").all()) await expectTouchTarget(button);
  await dock.getByTitle("Insert Subtopic (Tab)").tap();
  const editor = page.locator(".ProseMirror[contenteditable=true]");
  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS("user-select", "text");
  await editor.fill("Touch topic");
  await editor.press("Enter");
  await expect(page.getByRole("application").getByText("Touch topic", { exact: true }).first()).toBeVisible();
});

test("sandbox navigation keeps all actions tappable on narrow phones", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/sandbox");
  await expect(page.getByRole("application")).toBeVisible();
  const navigation = page.locator(".lm-sandbox-host .lm-editor-navigation");
  const controls = navigation.locator("a, button");
  await expect(controls).toHaveCount(7);
  for (const width of [412, 390, 375, 320]) {
    await page.setViewportSize({ width, height: 640 });
    for (const control of await controls.all()) await expectTouchTarget(control);
    expect(await navigation.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBeLessThanOrEqual(1);
  }
  await navigation.getByRole("button", { name: "Switch language" }).tap();
  await page.getByRole("menuitemradio", { name: /简体中文/ }).tap();
  await navigation.getByRole("link", { name: "Loomind 首页" }).tap();
  await expect(page).toHaveURL("/");
});

test("phone panels stay below their toolbar and preserve a covered chat draft", async ({ page }) => {
  await openBlankEditor(page);
  const chatToggle = page.getByTitle("Toggle AI Chat Panel (⌘J)");
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await chatToggle.tap();
  await chat.getByRole("textbox").fill("Keep this draft");
  const header = await page.locator(".lm-editor-host header").boundingBox();
  expect((await chat.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  const format = page.getByRole("button", { name: "Format", exact: true });
  await format.tap();
  await expect(page.getByRole("tab", { name: "Canvas", exact: true })).toBeVisible();
  await expect(chat).toBeHidden();
  await page.getByRole("button", { name: "Theme studio", exact: true }).tap();
  const studio = page.getByRole("dialog", { name: "Theme studio" });
  await studio.getByRole("button", { name: /Soft Illustration/ }).tap();
  await studio.getByRole("button", { name: "Cancel", exact: true }).tap();
  await expect(studio).toBeHidden();
  await chatToggle.tap();
  await expect(chat.getByRole("textbox")).toHaveValue("Keep this draft");
  await expect(format).toHaveAttribute("aria-pressed", "false");
  await page.setViewportSize({ width: 740, height: 360 });
  await expect(chat.getByRole("textbox")).toBeInViewport({ ratio: 1 });
  await chatToggle.tap();
  await expect(chat).toBeHidden();
});

test("workspace names toggle inside the phone drawer and selecting a map closes it", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.goto("/app");
  const composer = page.locator(".lm-composer");
  await expect(composer.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
  await expect(composer.locator('button[type="submit"]')).toHaveCount(1);
  await expect(composer.getByRole("button")).toHaveText(["Decision sources", "Import file", "Templates", "Create blank map"]);
  for (const action of await composer.getByRole("button").all()) await expectTouchTarget(action);
  const title = "Mobile map with a deliberately long title";
  const draft = `${title}\n  - First branch`;
  await page.locator("#lm-home-prompt").fill(draft);
  await composer.getByRole("button", { name: "Templates", exact: true }).tap();
  const picker = page.getByRole("dialog");
  await picker.getByRole("searchbox").fill("Illustrated Journal");
  await expect(picker.getByText(/^Soft Illustration · /)).toHaveCount(3);
  await picker.getByRole("searchbox").fill("Soft Illustration");
  await expect(picker.getByRole("button", { name: /A Night of Stargazing/ })).toBeVisible();
  await picker.getByRole("button", { name: "Close", exact: true }).tap();
  await expect(page.locator("#lm-home-prompt")).toHaveValue(draft);
  await page.getByRole("button", { name: "Create from Outline" }).tap();
  await expect(page.getByRole("application")).toBeVisible();
  const opener = page.getByRole("button", { name: "Toggle sidebar" });
  await expectTouchTarget(opener);
  await expectTouchTarget(page.getByRole("button", { name: "Import", exact: true }));
  await expectTouchTarget(page.getByRole("button", { name: "Export", exact: true }));
  await opener.tap();
  const drawer = page.locator("#lm-workspace-sidebar");
  await expect(drawer.getByRole("button", { name: "Close sidebar" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.tap();
  const editorUrl = page.url();
  const personal = drawer.getByRole("button", { name: "Toggle mind maps in Personal" });
  const map = drawer.getByRole("link", { name: title });
  await expectTouchTarget(personal);
  await drawer.getByText("Personal", { exact: true }).tap();
  await expect(personal).toHaveAttribute("aria-expanded", "false");
  await expect(map).toBeHidden();
  await expect(page).toHaveURL(editorUrl);
  await personal.tap();
  await expect(map).toBeInViewport({ ratio: 1 });
  expect((await map.boundingBox())!.width).toBeGreaterThan(80);
  await map.tap();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("application")).toBeVisible();
  await opener.tap();
  await drawer.getByRole("button", { name: /Search/ }).tap();
  const commands = page.getByRole("dialog", { name: "Global command palette" });
  await expect(commands.getByRole("combobox")).toBeFocused();
  await expect(commands.getByRole("option", { name: "Create from built-in template" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opener).toBeVisible();
});

test("version history keeps preview actions and the first revision's focus ring inside their panels", async ({ page }) => {
  const phone = page.viewportSize()!;
  const desktop = { width: 1440, height: 900 };
  await page.setViewportSize(desktop);
  const map = await useEditableMapFixture(page, "Version history layout", 2);
  const latest = { title: map.title, revision: map.revision, savedBy: "mobile-test", createdAt: map.updatedAt };
  const api = `**/api/mindmaps/${map.id}`;
  await page.route(`${api}/revisions`, (route) => route.fulfill({ json: [latest, { ...latest, revision: 1 }] }));
  await page.route(`${api}/revisions/2`, (route) => route.fulfill({ json: { ...latest, document: map.document } }));
  await map.open();
  await page.getByRole("button", { name: "History", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Version History" });
  const preview = history.locator(".lm-history-preview");
  const actions = preview.getByRole("button");
  await expect(actions).toHaveCount(4);
  for (const viewport of [desktop, phone]) {
    await page.setViewportSize(viewport);
    const card = (await preview.boundingBox())!;
    const dialog = (await history.boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(dialog.x);
    expect(card.x + card.width).toBeLessThanOrEqual(dialog.x + dialog.width);
    for (const action of await actions.all()) {
      const bounds = (await action.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(card.x);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(card.x + card.width);
    }

    await history.getByRole("button", { name: "Close" }).press("Tab");
    const first = history.getByRole("option").first();
    await expect(first).toBeFocused();
    const clearance = await first.evaluate((option) => {
      const list = option.closest('[role="listbox"]')!;
      const clip = list.getBoundingClientRect();
      const box = option.getBoundingClientRect();
      const style = getComputedStyle(option);
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      return Math.min(box.top - clip.top, box.left - clip.left, clip.left + list.clientWidth - box.right) - ring;
    });
    expect(clearance).toBeGreaterThanOrEqual(0);
  }
});

test("shared viewers can navigate without editing controls covering the map", async ({ page }) => {
  const id = "b20d682c-988a-48e2-8278-01796ed4faab";
  const title = "Shared map on a phone";
  await useWorkspaceFixtures(page, {
    maps: [{ id, title, access: "viewer", workspaceId: null, updatedAt: "2026-01-01T00:00:00Z" }],
  });
  await page.route(`**/api/mindmaps/${id}`, (route) => route.fulfill({ json: { revision: 1, document: documentFromTopic(title) } }));
  await page.goto(`/app/mindmaps/${id}`);
  await expect(page.getByRole("application")).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Canvas quick actions" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Format", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  await expectTouchTarget(page.getByRole("button", { name: "Export", exact: true }));
  await page.getByRole("button", { name: "Toggle sidebar" }).tap();
  const drawer = page.locator("#lm-workspace-sidebar");
  await expect(drawer.getByRole("link", { name: title })).toHaveAttribute("aria-current", "page");
  await drawer.getByRole("button", { name: /Search/ }).tap();
  await page.getByRole("option", { name: "Open: Shared maps", exact: true }).tap();
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: title })).toBeVisible();
  await expect(main.getByText("Read-only", { exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: `Delete ${title}` })).toHaveCount(0);
});

test("old Library links open Personal; Shared maps holds direct shares while joined workspaces sit at top level", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const team = crypto.randomUUID();
  const work = crypto.randomUUID();
  const elsewhere = crypto.randomUUID();
  const personal = { id: crypto.randomUUID(), title: "My plan", workspaceId: null, access: "owner" as const, updatedAt: "" };
  const incoming = Array.from({ length: 11 }, (_, index) => ({ ...personal, id: crypto.randomUUID(), title: `Incoming ${index + 1}`, workspaceId: elsewhere, access: "viewer" as const }));
  await useWorkspaceFixtures(page, {
    workspaces: [
      { id: team, name: "Invited team", role: "viewer", memberCount: 2, createdAt: "" },
      { id: work, name: "Work", role: "owner", memberCount: 0, createdAt: "" },
    ],
    maps: [personal, ...incoming, { ...personal, id: crypto.randomUUID(), title: "Team plan", workspaceId: team, access: "viewer" }],
  });
  for (const [workspaceId, title] of [[team, "Team outline"], [work, "Work brief"]] as const) {
    const template = { id: crypto.randomUUID(), title, createdAt: new Date().toISOString() };
    await page.route(`**/api/workspaces/${workspaceId}/templates`, (route) =>
      route.request().method() === "GET" ? route.fulfill({ json: [template] }) : route.fallback());
  }
  await page.goto("/app/library");
  await expect(page).toHaveURL(/\/app\/personal$/);
  const sidebar = page.locator("#lm-workspace-sidebar");
  const librarySection = sidebar.getByRole("region", { name: "Mind map library" });
  const workspacesSection = sidebar.getByRole("region", { name: "Select workspace" });
  const main = page.getByRole("main");
  const expectInvitedTemplates = async () => {
    const catalog = main.getByRole("region", { name: "Team templates in Invited team" });
    await expect(catalog.getByText("Team outline", { exact: true })).toBeVisible();
    await expect(catalog.getByRole("alert")).toHaveCount(0);
    await expect(catalog.getByRole("button", { name: /^(Create copy from template|Remove template):/ })).toHaveCount(0);
    await expect(main.getByText("Work brief", { exact: true })).toHaveCount(0);
  };
  await expect(sidebar.getByRole("link", { name: "Library" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "My plan" })).toBeVisible();
  await expect(main.getByRole("button", { name: "Delete My plan" })).toBeAttached();
  await expect(main.getByText("Incoming 1", { exact: true })).toHaveCount(0);

  // Joined workspaces live directly under Workspaces, never nested inside Shared maps.
  await expect(workspacesSection.locator(".lm-space-name")).toHaveText(["Invited team", "Work"]);
  await workspacesSection.getByRole("button", { name: "Toggle mind maps in Invited team" }).click();
  await expect(workspacesSection.getByRole("link", { name: "Team plan" })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/personal$/);

  await librarySection.getByRole("button", { name: "Toggle mind maps in Shared maps" }).click();
  await expect(librarySection.getByRole("button", { name: "Toggle mind maps in Invited team" })).toHaveCount(0);
  await expect(librarySection.getByRole("link", { name: /^Incoming / })).toHaveCount(10);
  await librarySection.getByRole("link", { name: "View all 11" }).click();
  await expect(page).toHaveURL(/\/app\/shared$/);
  await expect(main.getByRole("heading", { name: /Shared maps/ })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Incoming / })).toHaveCount(11);
  await expect(main.getByRole("link", { name: "My plan" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Invited team" })).toHaveCount(0);

  await workspacesSection.getByRole("link", { name: "Open space list" }).first().click();
  await expect(page).toHaveURL(`/app/workspaces/${team}`);
  await expect(main.getByText("Joined · Read-only", { exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "Team plan" })).toBeVisible();
  await expect(main.getByRole("link", { name: "New Mind Map" })).toHaveCount(0);
  await expectInvitedTemplates();
  await page.goBack();
  await expect(main.getByRole("heading", { name: /Shared maps/ })).toBeVisible();

  await sidebar.getByRole("button", { name: /Search/ }).click();
  await page.getByRole("option", { name: "Switch to workspace: Work", exact: true }).click();
  await expect(main.getByText("Private", { exact: true })).toBeVisible();
  await expect(main.getByRole("button", { name: "Share", exact: true })).toBeVisible();
  const catalog = main.getByRole("region", { name: "Team templates in Work" });
  await expect(catalog.getByRole("button", { name: "Create copy from template: Work brief" })).toBeVisible();
  await expect(catalog.getByRole("button", { name: "Remove template: Work brief" })).toBeVisible();
  await expect(catalog.getByRole("alert")).toHaveCount(0);
  await expect(main.getByText("Team outline", { exact: true })).toHaveCount(0);
  await main.getByRole("link", { name: "New Mind Map" }).click();
  await expect(main.getByRole("combobox", { name: "Save to space" })).toHaveValue(work);
  await page.goto(`/app?workspace=${team}`);
  await expect(page).toHaveURL(`/app/workspaces/${team}`);
  await expect(main.getByRole("link", { name: "Team plan" })).toBeVisible();
  await expectInvitedTemplates();
});

async function centerOf(row: Locator) {
  await row.hover({ trial: true });
  const bounds = await row.boundingBox();
  if (!bounds) throw new Error("Workspace row is not visible");
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

async function touchDragRow(source: Locator, target: Locator) {
  const start = await centerOf(source);
  const end = await centerOf(target);
  const touches = [{ identifier: 1, clientX: start.x, clientY: start.y }];
  const moved = [{ identifier: 1, clientX: end.x, clientY: end.y }];
  await source.dispatchEvent("touchstart", { touches, changedTouches: touches });
  await expect(source).toHaveCSS("cursor", "grabbing");
  await source.dispatchEvent("touchmove", { touches: moved, changedTouches: moved });
  await source.dispatchEvent("touchend", { touches: [], changedTouches: moved });
}

test("dragging a workspace row moves its expanded contents without navigating", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const design = crypto.randomUUID();
  const ops = crypto.randomUUID();
  const work = crypto.randomUUID();
  const map = { id: crypto.randomUUID(), title: "Project notes", access: "owner" as const, workspaceId: work, updatedAt: "" };
  const writes: string[][] = [];
  await useWorkspaceFixtures(page, {
    maps: [map],
    workspaces: [
      { id: design, name: "Design", role: "editor", memberCount: 2, createdAt: "" },
      { id: ops, name: "Ops", role: "owner", memberCount: 0, createdAt: "" },
      { id: work, name: "Work", role: "owner", memberCount: 1, createdAt: "" },
    ],
  });
  await page.route("**/api/workspaces/order", (route) => {
    if (route.request().method() === "PUT") writes.push(route.request().postDataJSON());
    return route.fulfill({ json: writes.at(-1) ?? [] });
  });
  await page.goto(`/app/workspaces/${work}`);
  const sidebar = page.locator("#lm-workspace-sidebar");
  const workspacesSection = sidebar.getByRole("region", { name: "Select workspace" });
  const roots = workspacesSection.locator(".lm-space-list > .lm-space-group");
  const names = roots.locator(".lm-space-name");
  const row = (name: string) => workspacesSection.getByRole("button", { name: `Toggle mind maps in ${name}` });
  const moveWorkOver = async (target: string) => {
    await expect(row("Work")).toHaveAttribute("data-sortable", "true");
    await expect(workspacesSection.locator(".is-dragging")).toHaveCount(0);
    await expect.poll(() => roots.evaluateAll(groups => groups.flatMap(group => group.getAnimations()).length)).toBe(0);
    const end = await centerOf(row(target));
    await row("Work").hover();
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await expect(workspacesSection.locator(".is-dragging").getByRole("link", { name: map.title })).toBeVisible();
    await expect(workspacesSection.locator(".is-drop-target > .lm-space-row .lm-space-name")).toHaveText(target);
  };

  await expect(sidebar.getByRole("button", { name: "Reorder workspaces" })).toHaveCount(0);
  await expect(row("Work")).toHaveAttribute("aria-expanded", "true");
  await moveWorkOver("Design");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(names).toHaveText(["Design", "Ops", "Work"]);
  expect(writes).toEqual([]);

  await moveWorkOver("Design");
  await page.mouse.up();
  await expect(names).toHaveText(["Work", "Design", "Ops"]);
  await expect(roots.first().getByRole("link", { name: map.title })).toHaveAttribute("href", `/app/mindmaps/${map.id}`);
  await expect.poll(() => writes).toEqual([[work, design, ops]]);
  await moveWorkOver("Ops");
  await page.mouse.up();
  await expect(names).toHaveText(["Design", "Ops", "Work"]);
  await expect(roots.last().getByRole("link", { name: map.title })).toBeVisible();
  await expect(page).toHaveURL(`/app/workspaces/${work}`);
  await expect.poll(() => writes.length).toBe(2);
});

test("cancelling a workspace drag suppresses its late click but keeps later activation working", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const work = crypto.randomUUID();
  const ops = crypto.randomUUID();
  const map = { id: crypto.randomUUID(), title: "Project notes", access: "owner" as const, workspaceId: work, updatedAt: "" };
  await useWorkspaceFixtures(page, {
    maps: [map],
    workspaces: [
      { id: work, name: "Work", role: "owner", createdAt: "" },
      { id: ops, name: "Ops", role: "owner", createdAt: "" },
    ],
  });
  await page.goto(`/app/workspaces/${work}`);
  const sidebar = page.locator("#lm-workspace-sidebar");
  const row = sidebar.getByRole("button", { name: "Toggle mind maps in Work" });
  const link = sidebar.getByRole("link", { name: map.title });
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await page.clock.install();
  const dragInsideRow = async () => {
    const start = await centerOf(row);
    await row.hover();
    await page.mouse.down();
    // Activate a real drag while keeping the eventual release inside the same button.
    await page.mouse.move(start.x + 10, start.y, { steps: 2 });
    await expect(sidebar.locator(".is-dragging").getByRole("link", { name: map.title })).toBeVisible();
  };
  await dragInsideRow();
  await page.keyboard.press("Escape");
  await expect(sidebar.locator(".is-dragging")).toHaveCount(0);
  // A user can hold the button beyond the drag library's short click guard.
  await page.clock.fastForward(1_000);
  await page.mouse.up();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(link).toBeVisible();

  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.tap();
  await expect(row).toHaveAttribute("aria-expanded", "true");

  await dragInsideRow();
  // Keep time paused so this release is consumed by dnd-kit's own click guard.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await page.keyboard.press("Escape");
  await expect(sidebar.locator(".is-dragging")).toHaveCount(0);
  await page.mouse.up();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await page.clock.fastForward(1_000);
  await page.clock.resume();
  await row.press("Enter");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.press("Space");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.tap();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(link).toBeVisible();
  await expect(page).toHaveURL(`/app/workspaces/${work}`);
});

test("sidebar row order can be retried and saved from a phone without changing other accounts", async ({ page }) => {
  await useLocalFixtures(page, true);
  const work = crypto.randomUUID();
  let account = "first";
  const joined = ["Design", "Research"].map((name) => ({ id: crypto.randomUUID(), name, role: "viewer", memberCount: 2, createdAt: "" }));
  const notes = { id: crypto.randomUUID(), title: "Research notes", workspaceId: joined[1].id, access: "viewer", updatedAt: "" };
  const orders = new Map<string, string[]>();
  let failNextSave = true;
  await page.route("**/api/auth/session", (route) => route.fulfill({ json: { user: { id: account, email: `${account}@example.test` }, expiresAt: null } }));
  await page.route("**/api/workspace/bootstrap", (route) => {
    expect(route.request().headers()["x-loomind-owner"]).toBe(account);
    return route.fulfill({ json: {
      maps: [notes],
      workspaces: [{ id: work, name: "Work", role: "owner", memberCount: 0, createdAt: "" }, ...joined],
      order: orders.get(account) ?? [],
      inboxInvites: [],
    } });
  });
  await page.route("**/api/workspaces/order", (route) => {
    expect(route.request().headers()["x-loomind-owner"]).toBe(account);
    if (route.request().method() === "PUT") {
      if (failNextSave) { failNextSave = false; return route.fulfill({ status: 503, json: { error: "Could not save order" } }); }
      orders.set(account, route.request().postDataJSON());
    }
    return route.fulfill({ json: orders.get(account) ?? [] });
  });
  const sidebar = page.locator("#lm-workspace-sidebar");
  const workspacesSection = sidebar.getByRole("region", { name: "Select workspace" });
  const names = workspacesSection.locator(".lm-space-list > .lm-space-group > .lm-space-row .lm-space-name");
  const open = () => page.getByRole("button", { name: "Open sidebar" }).tap();
  const row = (name: string) => workspacesSection.getByRole("button", { name: `Toggle mind maps in ${name}` });
  const research = row("Research");
  await page.goto("/app");
  await open();
  await expect(names).toHaveText(["Work", "Design", "Research"]);
  await research.scrollIntoViewIfNeeded();
  await expectTouchTarget(research);
  await research.tap();
  await research.press("Alt+ArrowUp");
  await expect(workspacesSection.getByRole("alert")).toHaveText("Could not save order");
  await expect(names).toHaveText(["Work", "Design", "Research"]);

  await row("Work").scrollIntoViewIfNeeded();
  await touchDragRow(research, row("Work"));
  await expect(workspacesSection.getByRole("alert")).toHaveCount(0);
  await expect(names).toHaveText(["Research", "Work", "Design"]);
  await expect(workspacesSection.locator(".lm-space-list > .lm-space-group").first().getByRole("link", { name: notes.title })).toBeVisible();
  await expect.poll(() => orders.get(account)).toEqual([joined[1].id, work, joined[0].id]);

  await row("Design").scrollIntoViewIfNeeded();
  await row("Design").press("Alt+ArrowUp");
  await expect(row("Design")).toBeFocused();
  await expect.poll(() => orders.get(account)).toEqual([joined[1].id, joined[0].id, work]);
  await page.reload();
  await open();
  await expect(names).toHaveText(["Research", "Design", "Work"]);
  await row("Design").scrollIntoViewIfNeeded();
  await touchDragRow(row("Design"), row("Research"));
  await expect.poll(() => orders.get(account)).toEqual([joined[0].id, joined[1].id, work]);
  account = "second";
  await page.reload();
  await open();
  await expect(names).toHaveText(["Work", "Design", "Research"]);
});

test("indented outline siblings retain their levels from preview through a local reopen", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.goto("/app");
  await expect(page.getByRole("button", { name: "Create blank map", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add attachments", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Paste text", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Import webpage", exact: true })).toHaveCount(0);
  await page.locator("#lm-home-prompt").fill("Launch\n  - Pricing\n    - Costs\n  - Timeline");
  await expect(page.getByText("Outline detected: 4 nodes · 2 top-level branches", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Preview tree", exact: true }).tap();
  await expect(page.locator(".lm-outline-tree > ul > li > span")).toHaveText(["Pricing", "Timeline"]);
  await expect(page.locator(".lm-outline-tree li li > span")).toHaveText(["Costs"]);
  await page.getByRole("button", { name: "Create from Outline" }).tap();
  const checkLevels = async () => {
    const canvas = page.getByRole("application");
    await expect(canvas.getByRole("treeitem", { name: /^Pricing,/ })).toHaveAttribute("aria-level", "2");
    await expect(canvas.getByRole("treeitem", { name: /^Timeline,/ })).toHaveAttribute("aria-level", "2");
    await expect(canvas.getByRole("treeitem", { name: /^Costs,/ })).toHaveAttribute("aria-level", "3");
  };
  await checkLevels();
  await page.reload();
  await checkLevels();
});

test("wide layouts still show chat beside the canvas", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openBlankEditor(page);
  const chat = page.getByRole("complementary", { name: "AI Chat Assistant" });
  await expect(chat).toBeVisible();
  await page.getByRole("button", { name: "Format", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Canvas", exact: true })).toBeVisible();
  const panel = await chat.boundingBox();
  const canvas = await page.getByRole("application").boundingBox();
  expect(canvas!.x).toBeGreaterThanOrEqual(panel!.x + panel!.width);
});

test("desktop creation and map navigation share a persistent workspace sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await useLocalFixtures(page, true);
  await page.goto("/app");
  const sidebar = page.locator("#lm-workspace-sidebar");
  const personal = sidebar.getByRole("button", { name: "Toggle mind maps in Personal" });
  const draft = "Workspace navigation\n  - First branch";
  const outline = page.locator("#lm-home-prompt");
  await outline.fill(draft);
  await sidebar.getByText("Personal", { exact: true }).click();
  await expect(personal).toHaveAttribute("aria-expanded", "false");
  await expect(page).toHaveURL("/app");
  await expect(outline).toHaveValue(draft);
  await personal.press("Space");
  await expect(personal).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Create from Outline" }).click();
  const canvas = page.getByRole("application");
  const map = sidebar.getByRole("link", { name: "Workspace navigation", exact: true });
  await expect(canvas).toBeVisible();
  await expect(map).toBeInViewport();
  const editorUrl = page.url();
  await sidebar.getByRole("link", { name: /^New\b/ }).click();
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await map.click();
  await expect(page).toHaveURL(editorUrl);
  const branch = canvas.getByRole("treeitem", { name: /^First branch,/ });
  await expect(branch).toBeVisible();
  await expect(map).toHaveAttribute("aria-current", "page");
  const panel = await sidebar.boundingBox();
  expect((await canvas.boundingBox())!.x).toBeGreaterThanOrEqual(panel!.x + panel!.width);

  await branch.click();
  await personal.press("Enter");
  await expect(personal).toHaveAttribute("aria-expanded", "false");
  await personal.press("Space");
  await expect(map).toBeVisible();
  await expect(canvas.getByRole("treeitem")).toHaveCount(2);

  await sidebar.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.goBack();
  await expect(page.locator("#lm-home-prompt")).toBeVisible();
  await expect(sidebar).toBeHidden();
  await page.goForward();
  await expect(canvas).toBeVisible();
  await expect(sidebar).toBeHidden();
});

test("workspace shell never triggers an outer page scrollbar when sidebar and main content overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 810 });
  await useLocalFixtures(page, true);
  const workspaceId = crypto.randomUUID();
  const maps = Array.from({ length: 20 }, (_, index) => ({
    id: crypto.randomUUID(),
    title: `Overflow check map ${index + 1}`,
    workspaceId: index >= 15 ? workspaceId : null,
    access: "owner",
    updatedAt: "2026-01-01T00:00:00Z",
  }));
  await page.route("**/api/workspace/bootstrap", (route) => route.fulfill({
    json: {
      maps,
      workspaces: [{ id: workspaceId, name: "Team Space", role: "owner", memberCount: 0, createdAt: "2026-01-01T00:00:00Z" }],
      order: [workspaceId],
      inboxInvites: [],
    },
  }));
  await page.route("**/api/mindmaps", (route) => route.fulfill({ json: maps }));

  await page.goto("/app");
  await expect(page.locator("#lm-home-prompt")).toBeVisible();

  // Expand Team Space too so the sidebar tree overflows well past the viewport height.
  await page.getByRole("button", { name: "Toggle mind maps in Team Space" }).click();

  const metrics = await page.evaluate(() => {
    const doc = document.documentElement;
    const sidebarScroll = document.querySelector<HTMLElement>(".lm-sidebar-scroll")!;
    const mainArea = document.querySelector<HTMLElement>(".lm-main-area")!;
    return {
      docScrollHeight: doc.scrollHeight,
      docClientHeight: doc.clientHeight,
      docScrollWidth: doc.scrollWidth,
      docClientWidth: doc.clientWidth,
      sidebarOverflows: sidebarScroll.scrollHeight > sidebarScroll.clientHeight,
      mainOverflows: mainArea.scrollHeight > mainArea.clientHeight,
    };
  });

  expect(metrics.sidebarOverflows).toBe(true);
  expect(metrics.mainOverflows).toBe(true);
  expect(metrics.docScrollHeight).toBeLessThanOrEqual(metrics.docClientHeight);
  expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.docClientWidth);
});

test("desktop editor shows only one sidebar toggle icon whether expanded or collapsed", async ({ page }) => {
  const phoneViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  const map = await useEditableMapFixture(page, "Desktop sidebar toggle check");
  await map.open();

  const sidebarToggle = page.locator(".lm-sidebar-collapse-btn");
  const editorToggle = page.locator(".lm-editor-sidebar-toggle");

  await expect(sidebarToggle).toBeVisible();
  await expect(editorToggle).toBeHidden();
  await expect(page.getByRole("button", { name: "Toggle sidebar" })).toHaveCount(1);

  const settings = await openAccountSettings(page);
  await expect(settings).toBeVisible();
  await sidebarToggle.click();
  await expect(settings).toBeHidden();
  await expect(editorToggle).toBeVisible();
  await expect(sidebarToggle).toBeHidden();
  await expect(page.getByRole("button", { name: "Toggle sidebar" })).toHaveCount(1);

  await editorToggle.click();
  await expect(sidebarToggle).toBeVisible();
  await expect(settings).toBeHidden();
  await expect(editorToggle).toBeHidden();
  await expect(page.getByRole("button", { name: "Toggle sidebar" })).toHaveCount(1);

  await openAccountSettings(page);
  await page.setViewportSize(phoneViewport);
  await editorToggle.tap();
  const account = page.locator("#lm-workspace-sidebar").getByRole("button", { name: /Account settings$/ });
  await expectTouchTarget(account);
  await expect(account).toHaveAttribute("aria-expanded", "false");
  await account.tap();
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(account).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editorToggle).toBeFocused();
});

test("compact toolbar keeps touch targets inside viewport and exposes overflow view actions", async ({ page }) => {
  await openBlankEditor(page);
  await expect(page.getByRole("application")).toBeVisible();

  const more = page.getByRole("button", { name: "More actions", exact: true });
  await expectTouchTarget(more);
  await more.tap();

  await expect(page.getByRole("button", { name: "Outline", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pitch", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Zen Mode", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Exit Zen Mode (Esc)" })).toBeVisible();
  await page.getByRole("button", { name: "Exit Zen Mode (Esc)" }).tap();

  await more.tap();
  await page.getByRole("button", { name: "Outline", exact: true }).tap();
  await expect(page.getByRole("complementary", { name: "Outline" })).toBeVisible();
});

test("desktop and narrow editor top bar never shows a horizontal scrollbar or clips controls or menus", async ({ page }) => {
  const map = await useEditableMapFixture(page, "西安10日游规划");
  await page.setViewportSize({ width: 1280, height: 800 });
  await map.open();

  const assertCleanTopbar = async (label: string) => {
    const report = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>("[data-loomind-editor-root] header");
      if (!header) return { missing: true as const };
      const headerRect = header.getBoundingClientRect();
      const scrollContainers: Array<{ tag: string; cls: string; overflowX: string; scrollW: number; clientW: number }> = [];
      for (const el of [header, ...header.querySelectorAll<HTMLElement>("*")]) {
        const style = getComputedStyle(el);
        if (style.display === "none") continue;
        if (style.overflowX === "auto" || style.overflowX === "scroll") {
          scrollContainers.push({
            tag: el.tagName,
            cls: el.className,
            overflowX: style.overflowX,
            scrollW: el.scrollWidth,
            clientW: el.clientWidth,
          });
        }
      }
      const visibleButtons = [...header.querySelectorAll<HTMLButtonElement>("button")]
        .map((btn) => ({
          name: btn.getAttribute("aria-label") || btn.title || btn.textContent?.trim() || "",
          rect: btn.getBoundingClientRect(),
        }))
        .filter((item) => item.rect.width > 0 && item.rect.height > 0);
      const clippedButtons = visibleButtons.filter(
        (item) => item.rect.left < headerRect.left - 1 || item.rect.right > headerRect.right + 1,
      );
      const overlaps: Array<[string, string]> = [];
      for (let i = 0; i < visibleButtons.length; i++) {
        for (let j = i + 1; j < visibleButtons.length; j++) {
          const a = visibleButtons[i].rect;
          const b = visibleButtons[j].rect;
          const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (xOverlap > 1 && yOverlap > 1) {
            overlaps.push([visibleButtons[i].name, visibleButtons[j].name]);
          }
        }
      }
      return {
        missing: false as const,
        headerScrollW: header.scrollWidth,
        headerClientW: header.clientWidth,
        docScrollW: document.documentElement.scrollWidth,
        docClientW: document.documentElement.clientWidth,
        scrollContainers,
        clippedButtons: clippedButtons.map((b) => b.name),
        overlaps,
      };
    });
    expect(report.missing, label).toBe(false);
    if (report.missing) return;
    expect(report.headerScrollW, `${label}: header overflow`).toBeLessThanOrEqual(report.headerClientW + 1);
    expect(report.docScrollW, `${label}: document overflow`).toBeLessThanOrEqual(report.docClientW + 1);
    expect(report.scrollContainers, `${label}: unexpected topbar scroll containers`).toEqual([]);
    expect(report.clippedButtons, `${label}: clipped buttons`).toEqual([]);
    expect(report.overlaps, `${label}: overlapping buttons`).toEqual([]);
  };

  for (const width of [768, 960, 1024, 1280, 1366, 1440, 1536, 1680, 1920]) {
    await page.setViewportSize({ width, height: 860 });
    await assertCleanTopbar(`sidebar-open@${width}`);
  }

  // Verify desktop 1280px (sidebar open) exposes key controls directly and does not clip header dropdowns
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("button", { name: "Outline", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Pitch", exact: true })).toBeVisible();
  await expect(page.getByTitle("Zen Mode")).toBeVisible();
  await expect(page.getByRole("button", { name: "Format", exact: true })).toBeVisible();

  const nav = page.locator(".lm-editor-navigation");
  await nav.getByRole("button", { name: "More actions" }).click();
  const menu = nav.locator(".lm-editor-more-menu");
  await expect(menu).toBeVisible();
  const menuGeometry = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>("[data-loomind-editor-root] header")!.getBoundingClientRect();
    const popup = document.querySelector<HTMLElement>(".lm-editor-more-menu")!.getBoundingClientRect();
    return { headerBottom: header.bottom, popupTop: popup.top, popupBottom: popup.bottom, popupHeight: popup.height };
  });
  expect(menuGeometry.popupHeight).toBeGreaterThan(30);
  expect(menuGeometry.popupBottom).toBeGreaterThan(menuGeometry.headerBottom + 20);
  await page.keyboard.press("Escape");

  // Collapsing the sidebar expands the toolbar container and stays clean across desktop widths
  await page.locator(".lm-sidebar-collapse-btn").click();
  for (const width of [1024, 1280, 1440, 1536]) {
    await page.setViewportSize({ width, height: 860 });
    await assertCleanTopbar(`sidebar-collapsed@${width}`);
  }

  // Local sandbox (/sandbox) top bar stays free of scrollbars and overlaps across desktop widths
  await page.goto("/sandbox");
  await expect(page.getByRole("application")).toBeVisible();
  for (const width of [768, 960, 1024, 1280, 1440, 1536]) {
    await page.setViewportSize({ width, height: 860 });
    await assertCleanTopbar(`sandbox@${width}`);
  }
});
