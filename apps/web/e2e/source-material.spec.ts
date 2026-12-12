import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { createDocument, createSheet, createTopic } from "@mindmap/core/model";
import { strFromU8, unzipSync } from "fflate";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";

const desktop = { ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } };
test.use(desktop);
const topic = (page: Page, title: string) => page.getByRole("application").getByRole("treeitem").filter({ has: page.getByText(title, { exact: true }) });

test("existing source notes survive editing, sharing and an actual PowerPoint export", async ({ browser, context, cloud }, testInfo) => {
  test.setTimeout(75_000);
  const author = await cloud.openPage(context, "minutes-author");
  const original = "https://source.example.test/meetings/42#decision";
  const sourceRequests: string[] = [];
  const aiRequests: string[] = [];
  await context.route("https://source.example.test/**", (route) => { sourceRequests.push(route.request().url()); return route.abort(); });
  author.on("request", (request) => { if (new URL(request.url()).pathname === "/api/ai/stream") aiRequests.push(request.url()); });
  const first = "The team kept the Friday date after the vendor call.";
  const second = "Sam will confirm sign-off before Thursday.";
  const mapId = randomUUID();
  const api = `${cloud.origin}/api/mindmaps/${mapId}`;
  const document = createDocument([createSheet("minutes", "Pilot minutes", createTopic("root", "Pilot minutes", {
    href: { kind: "url", target: original },
    children: [
      createTopic("launch", "Launch window", {
        href: { kind: "url", target: original },
        note: { format: "markdown", text: `Pilot minutes · Lines 1–2 · ${original}\n\n- Launch window\n${first}` },
      }),
      createTopic("checklist", "Release checklist", {
        href: { kind: "url", target: original },
        note: { format: "markdown", text: `Pilot minutes · Lines 4–5 · ${original}\n\n- Release checklist\n${second}` },
      }),
    ],
  }))]);
  const created = await context.request.put(api, {
    data: document, headers: { "X-Loomind-Owner": "minutes-author", Origin: cloud.origin, "If-Match": '"0"' },
  });
  expect(created.status()).toBe(200);
  await author.goto(`${cloud.origin}/app/mindmaps/${mapId}`);
  const old = topic(author, "Launch window");
  await old.dblclick();
  const field = author.locator(".ProseMirror[contenteditable=true]");
  await expect(field).toBeFocused();
  await field.press("ControlOrMeta+a");
  await field.press("Backspace");
  await expect(field).toHaveText("");
  await author.keyboard.insertText("Pilot window");
  await expect(field).toHaveText("Pilot window");
  const changed = author.waitForResponse((response) => response.url() === api && response.request().method() === "PUT" && JSON.stringify((parseRequestJson(response.request()) as { sheets?: unknown[] } | null)?.sheets ?? []).includes('"text":"Pilot window"'));
  await field.press("Enter");
  expect((await changed).status()).toBe(200);

  await author.getByRole("button", { name: "Share", exact: true }).click();
  const sharing = author.getByRole("dialog", { name: "Share Mind Map" });
  await sharing.getByRole("button", { name: /^Can view/i }).click();
  await sharing.getByRole("button", { name: "Create Invite Link" }).click();
  const link = await sharing.locator("#lm-share-url").inputValue();
  await sharing.getByRole("button", { name: "Close" }).click();
  const memberContext = await browser.newContext(desktop);
  try {
    const member = await cloud.openPage(memberContext, "pilot-reviewer");
    await member.goto(link);
    await member.getByRole("button", { name: /Accept Invite|Accept invitation/i }).click();
    const citation = `Pilot minutes · Lines 1–2 · ${original}\n\n- Launch window\n${first}`;
    await expect(topic(member, "Pilot window").getByTitle(citation, { exact: true })).toHaveCount(1);
    await expect(topic(member, "Release checklist")).toBeVisible();
    await author.getByRole("button", { name: "Export", exact: true }).click();
    const download = author.waitForEvent("download");
    await author.getByRole("dialog", { name: "Export map" }).getByRole("button", { name: /Pitch Slides/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.pptx$/);
    const path = testInfo.outputPath(file.suggestedFilename());
    await file.saveAs(path);
    const archive = unzipSync(await readFile(path));
    const notes = Object.entries(archive).filter(([entry]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(entry)).map(([, bytes]) => strFromU8(bytes));
    expect(notes.some((note) => note.includes(first) && note.includes("Lines 1–2") && note.includes(original))).toBe(true);
    expect(notes.some((note) => note.includes(second) && note.includes("Lines 4–5") && note.includes(original))).toBe(true);
    const slideText = Object.entries(archive).filter(([entry]) => /^ppt\/slides\/slide\d+\.xml$/.test(entry)).map(([, bytes]) => strFromU8(bytes));
    expect(slideText.some((slide) => slide.includes("Pilot window"))).toBe(true);
    expect([sourceRequests, aiRequests]).toEqual([[], []]);
  } finally { await memberContext.close(); }
});
