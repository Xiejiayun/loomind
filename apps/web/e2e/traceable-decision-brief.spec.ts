import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { collectAllTopics, getTopicEvidenceState, richTextToPlainText, type MindmapDocument } from "@mindmap/core/model";
import { strFromU8, unzipSync } from "fflate";
import type { AiSourcePassageInput, AiStreamRequest } from "../../../packages/ai/src/protocol.js";
import type { MindmapIntentSpec } from "../../../packages/ai/src/intent.js";
import { LIVE_HEADER } from "../src/drafts/shared.js";
import { cloudBrowser, test } from "./cloud-worker.js";
import { openAccountSettings } from "./fixtures.js";

const desktop = { ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1600, height: 1100 } };
test.use(desktop);

const question = "Should we launch the pilot this Friday?";
const firstQuote = "The pilot supports 40 invited customers and costs 200 dollars.";
const omittedQuote = "OMITTED PRIVATE APPENDIX: internal contact details are outside this decision.";
const secondQuote = "Security approval is required before the Friday pilot can launch.";
const thirdQuote = "Sam owns the final security checklist.";
const fakeQuote = "FABRICATED MODEL QUOTE: all customers are approved and the launch is free.";
const rootTitle = "Friday pilot decision";
const initialClaim = "Limit the pilot to 40 invited customers";
const proposedClaim = "Approve the pilot for 40 invited customers";
const editedClaim = "Approve the pilot for 400 customers";
const laterTitle = "Changed after the brief was frozen";
const receiptToken = "local-fixture-continuation-token";
const topic = (page: Page, title: string) => page.getByRole("application").getByRole("treeitem")
  .filter({ has: page.getByText(title, { exact: true }) });
const chat = (page: Page) => page.getByRole("complementary", { name: "AI Chat Assistant" });

const spec: MindmapIntentSpec = {
  topic: rootTitle, goalSummary: "Decide whether the pilot can launch using selected notes.", inputKind: "source_doc",
  goalArchetype: "decision_compare", recommendedStructure: "logic", granularity: "standard",
  audienceAndTone: { tone: "analytical" }, groundingPolicy: "user_sources_only", constraints: {},
  ambiguity: { score: 0.6, assumptions: [] }, routeTier: "B",
};

function forgedCitation(passage: AiSourcePassageInput) {
  return { ...passage, sourceName: "Invented source", quote: fakeQuote, locator: "Invented page 99" };
}

async function mockAiAvailability(page: Page) {
  await page.route("**/api/ai/config?*", (route) => route.fulfill({ json: {
    tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture",
    dailyLimit: 100, remainingToday: 100, requiresLogin: false,
  } }));
}

/** Only AI transport is simulated. Auth, source storage, map/chat writes, collaboration and exports are real. */
async function mockSourceAi(page: Page, clarify = true) {
  const requests: AiStreamRequest[] = [];
  const failures: string[] = [];
  page.on("requestfailed", (request) => {
    if (new URL(request.url()).pathname === "/api/ai/stream") failures.push(request.failure()?.errorText ?? "request failed");
  });
  await mockAiAvailability(page);
  await page.route("**/api/ai/stream", (route) => {
    const request = route.request().postDataJSON() as AiStreamRequest;
    requests.push(request);
    const task = request.sourceTask!;
    const passages = request.sourcePassages!;
    const receipt = { taskId: task.taskId, selectionHash: task.selectionHash,
      continuationToken: receiptToken, expiresAt: "2099-01-01T00:00:00.000Z" };
    let events: Array<[string, unknown]>;
    if (clarify && requests.length === 1) {
      events = [["clarify", { spec, sourceTask: receipt, quotaCharged: false, questions: [{
        id: "audience", question: "Who will review the pilot decision?", options: [
          { id: "leadership", label: "Leadership review" }, { id: "team", label: "Team planning" },
        ], recommendedOptionId: "leadership",
      }] }], ["done", { summary: "Choose the decision audience.", appliedCount: 0, awaitingInput: "clarify" }]];
    } else if (request.intent === "generate_map") {
      events = [["meta", { sourceTask: receipt, requestId: "fixture-generation", tier: "pro",
        providerLabel: "Test fixture", modelLabel: "Fixture", isMock: false, remainingToday: 99, dailyLimit: 100 }],
      ["map_patch", { partial: { root: { title: rootTitle, children: [
        { title: initialClaim, origin: "source", citations: [forgedCitation(passages[0])] },
        { title: "Complete security approval before launch", origin: "source", citations: [forgedCitation(passages[1])] },
      ] } } }], ["done", { summary: "Decision draft is ready for review.", appliedCount: 1 }]];
    } else {
      const target = request.context?.outline?.children?.find((child) => child.title === initialClaim);
      expect(target?.id).toBeTruthy();
      events = [["commands", { ops: [
        { kind: "setTitle", targetTopicId: target!.id, title: proposedClaim },
        { kind: "setProvenance", targetTopicId: target!.id, origin: "ai", citations: [
          forgedCitation(passages[0]), forgedCitation(passages[2]),
        ] },
      ] }], ["done", { summary: "Review the revised claim and its sources.", appliedCount: 2 }]];
    }
    return route.fulfill({ contentType: "text/event-stream",
      body: events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("") });
  });
  return { requests, failures };
}

async function prepareSources(page: Page, origin: string, optIntoPilot = false) {
  await page.goto(`${origin}/app`);
  if (optIntoPilot) {
    const settings = await openAccountSettings(page);
    await settings.getByRole("button", { name: "Local task journal", exact: true }).click();
    const journalDialog = page.getByRole("dialog", { name: "Local task journal", exact: true });
    const consent = journalDialog.getByRole("checkbox", { name: "Record pilot events on this device", exact: true });
    await consent.click();
    // The checked state is committed only after the opt-in write succeeds.
    await expect(consent).toBeChecked();
    await expect(consent).toBeEnabled();
    await journalDialog.getByRole("button", { name: "Close", exact: true }).click();
  }
  await page.getByRole("button", { name: "Decision sources", exact: true }).click();
  await page.getByRole("button", { name: "Add named source", exact: true }).click();
  await page.getByRole("textbox", { name: "Source name", exact: true }).fill("Pilot notes");
  await page.getByRole("textbox", { name: "Paste original text", exact: true }).fill(`${firstQuote}\n\n${omittedQuote}`);
  const first = page.locator(".lm-source-card").first();
  await first.getByRole("button", { name: "Preview and select quotations" }).click();
  await first.getByRole("checkbox", { name: new RegExp(omittedQuote) }).uncheck();
  await expect(first.getByRole("status")).toHaveText("1 / 2 passages selected");
  await page.getByRole("button", { name: "Add named source", exact: true }).click();
  const second = page.locator(".lm-source-card").nth(1);
  await second.getByRole("textbox", { name: "Source name", exact: true }).fill("Pilot notes");
  await second.getByRole("textbox", { name: "Paste original text", exact: true }).fill(`${secondQuote}\n\n${thirdQuote}`);
  await second.getByRole("button", { name: "Preview and select quotations" }).click();
  await expect(second.getByRole("checkbox")).toHaveCount(2);
  await expect(second.getByRole("status")).toHaveText("2 / 2 passages selected");
  await expect(page.getByText("3 / 24 passages total", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Decision sources" })).toHaveValue("sources_only");
  await page.locator("#lm-home-prompt").fill(question);
  const [initialStream] = await Promise.all([
    page.waitForResponse((response) => response.url() === `${origin}/api/ai/stream` && response.request().method() === "POST"),
    page.getByRole("button", { name: "Create decision draft", exact: true }).click(),
  ]);
  expect(initialStream.status()).toBe(200);
  await initialStream.finished();
}

async function openSavedDecision(page: Page, origin: string, id: string, expectedTitle: string) {
  const [snapshot] = await Promise.all([
    page.waitForResponse((response) => response.url() === `${origin}/api/mindmaps/${id}`
      && response.request().method() === "GET" && response.request().headers()[LIVE_HEADER.toLowerCase()] === "1"),
    page.goto(`${origin}/app/mindmaps/${id}`),
  ]);
  expect(snapshot.status()).toBe(200);
  expect(await snapshot.finished()).toBeNull();
  await expect(topic(page, expectedTitle)).toBeVisible();
}

async function openChat(page: Page) {
  if (!await chat(page).isVisible()) await page.getByRole("button", { name: "AI Chat", exact: true }).click();
  await expect(chat(page)).toBeVisible();
  return chat(page);
}

async function editTitle(page: Page, previous: string, next: string) {
  await topic(page, previous).dblclick();
  const field = page.locator(".ProseMirror[contenteditable=true]");
  await expect(field).toBeFocused();
  await field.press("ControlOrMeta+a");
  await field.press("Backspace");
  await expect(field).toHaveText("");
  await page.keyboard.insertText(next);
  await field.press("Enter");
  await expect(topic(page, next)).toBeVisible();
}

async function download(page: Page, button: Locator, testInfo: TestInfo) {
  const pending = page.waitForEvent("download");
  await button.click();
  const result = await pending;
  const path = testInfo.outputPath(result.suggestedFilename());
  await result.saveAs(path);
  return readFile(path);
}

test("selected originals survive clarification, proposal review, stale edits and frozen brief delivery", async ({ cloud, context, browser }, testInfo) => {
  test.setTimeout(150_000);
  const owner = "decision-author";
  const page = await cloud.openPage(context, owner);
  const { requests, failures } = await mockSourceAi(page);
  await prepareSources(page, cloud.origin, true);
  await expect(chat(page).getByText("Who will review the pilot decision?", { exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(failures).toEqual([]);
  const initial = requests[0];
  expect(initial.sourceTask).toMatchObject({ version: 1, mode: "sources_only", sources: [
    { displayName: "Pilot notes", availablePassageCount: 2, selectedPassageIds: [expect.any(String)] },
    { displayName: "Pilot notes", availablePassageCount: 2, selectedPassageIds: [expect.any(String), expect.any(String)] },
  ] });
  expect(initial.sourceTask!.sources[0].sourceId).not.toBe(initial.sourceTask!.sources[1].sourceId);
  expect(initial.sourceTask!.sources[0].versionId).not.toBe(initial.sourceTask!.sources[1].versionId);
  expect(initial.sourcePassages!.map((passage) => passage.quote)).toEqual([firstQuote, secondQuote, thirdQuote]);
  expect(JSON.stringify(initial)).not.toContain(omittedQuote);

  await chat(page).getByRole("button", { name: "Leadership review", exact: true }).click();
  await expect(topic(page, initialClaim)).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ sourceTaskContinuation: "clarify", clarificationAnswers: { audience: "leadership" },
    sourceTask: { ...initial.sourceTask, continuationToken: receiptToken }, sourcePassages: initial.sourcePassages });
  await expect(page.getByRole("application").getByRole("treeitem")).toHaveCount(3);

  const id = initial.sourceTask!.mapId;
  const api = `${cloud.origin}/api/mindmaps/${id}`;
  const headers = { "X-Loomind-Owner": owner };
  const readDocument = async () => (await (await page.request.get(api, { headers })).json()).document as MindmapDocument;
  let saved!: MindmapDocument;
  await expect.poll(async () => {
    saved = await readDocument();
    return saved.sheets[0].rootTopic.children.length;
  }).toBe(2);
  const claim = [...collectAllTopics(saved.sheets[0]).values()].find((node) => richTextToPlainText(node.title) === initialClaim)!;
  expect(claim.provenance!.citations).toEqual([initial.sourcePassages![0]]);
  expect(getTopicEvidenceState(saved.sheets[0], claim.id).status).toBe("bound");
  expect(JSON.stringify(saved)).not.toContain(fakeQuote);
  expect(JSON.stringify(saved)).not.toContain(omittedQuote);

  await topic(page, initialClaim).getByRole("button", { name: "Inspect source provenance & citations" }).click();
  const evidence = page.getByRole("dialog", { name: "Topic evidence and provenance drawer" });
  await expect(evidence.getByText("Cited, not human reviewed", { exact: true })).toBeVisible();
  await expect(evidence.getByText(firstQuote, { exact: true })).toBeVisible();
  await expect(evidence.getByText("§1", { exact: true })).toBeVisible();
  await evidence.getByRole("button", { name: "Close dialog" }).click();

  await chat(page).getByRole("textbox").fill("Revise the pilot approval and attach the checklist owner as a second citation.");
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  const review = page.getByRole("region", { name: "AI proposal review bar" });
  await expect(chat(page).getByText("Review the revised claim and its sources.", { exact: true }).first()).toBeVisible();
  await expect(topic(page, initialClaim)).toBeVisible();
  await expect(topic(page, proposedClaim)).toHaveCount(0);
  expect(requests[2]).toMatchObject({ intent: "chat", sourceTaskContinuation: "edit",
    sourceTask: { ...initial.sourceTask, continuationToken: receiptToken } });
  await chat(page).getByLabel("Review citation changes", { exact: true }).click();
  await expect(chat(page).getByText(thirdQuote, { exact: true })).toBeVisible();
  await expect(chat(page).getByText(fakeQuote, { exact: true })).toHaveCount(0);

  const readCloudChat = async () => (await (await page.request.get(`${api}/ai-chat`, { headers })).json()) as {
    messages: Array<{ content: string; proposals?: unknown }>;
  };
  await expect.poll(async () => (await readCloudChat()).messages.some((message) => message.content === "Review the revised claim and its sources.")).toBe(true);
  expect((await readCloudChat()).messages.every((message) => message.proposals === undefined)).toBe(true);
  // The cloud record deliberately excludes actionable proposals; same-device reopening restores local review metadata.
  await page.reload();
  await openChat(page);
  await expect(review.getByText("2 pending changes", { exact: true })).toBeVisible();
  await expect(review.getByRole("button", { name: "Accept all", exact: true })).toBeEnabled();
  await expect(topic(page, initialClaim)).toBeVisible();
  await expect(topic(page, proposedClaim)).toHaveCount(0);
  await chat(page).getByLabel("Review citation changes", { exact: true }).click();
  await expect(chat(page).getByText(thirdQuote, { exact: true })).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(failures).toEqual([]);
  await page.evaluate(() => {
    const original = indexedDB.open;
    (window as Window & { restoreRecoveryStore?: () => void }).restoreRecoveryStore = () => { indexedDB.open = original; };
    indexedDB.open = function (name, version) {
      if (name === "loomind-proposal-recovery-v1") throw new DOMException("Fixture: recovery storage unavailable", "SecurityError");
      return original.call(indexedDB, name, version);
    };
  });
  await review.getByRole("button", { name: "Accept all", exact: true }).click();
  const recoveries = page.getByRole("dialog", { name: "Proposal recovery copies", exact: true });
  await expect(recoveries.getByRole("alert")).toContainText("No proposal was accepted");
  await expect(topic(page, proposedClaim)).toHaveCount(0);
  await page.evaluate(() => {
    const state = window as Window & { restoreRecoveryStore?: () => void };
    state.restoreRecoveryStore!();
    delete state.restoreRecoveryStore;
  });
  await recoveries.getByRole("button", { name: "Reload copies", exact: true }).click();
  await expect(recoveries.getByRole("alert")).toHaveCount(0);
  await recoveries.getByRole("button", { name: "Close dialog", exact: true }).click();
  await review.getByRole("button", { name: "Accept all", exact: true }).click();
  await expect(topic(page, proposedClaim)).toBeVisible();
  await expect.poll(async () => {
    const sheet = (await readDocument()).sheets[0];
    return { title: richTextToPlainText(collectAllTopics(sheet).get(claim.id)!.title), status: getTopicEvidenceState(sheet, claim.id).status };
  }).toEqual({ title: proposedClaim, status: "bound" });
  await page.reload();
  await expect(topic(page, proposedClaim)).toBeVisible();
  await page.getByRole("button", { name: "Proposal recovery copies (1)", exact: true }).click();
  const recovery = JSON.parse((await download(page, recoveries.getByRole("button", { name: "Download copy", exact: true }), testInfo)).toString("utf8")) as {
    snapshots: Array<{ before: MindmapDocument; proposed: MindmapDocument }>;
  };
  expect(JSON.stringify(recovery.snapshots[0].before)).toContain(initialClaim);
  expect(JSON.stringify(recovery.snapshots[0].proposed)).toContain(proposedClaim);
  await recoveries.getByRole("button", { name: "Close dialog", exact: true }).click();

  await editTitle(page, proposedClaim, editedClaim);
  await topic(page, editedClaim).getByRole("button", { name: "Inspect source provenance & citations" }).click();
  await expect(evidence.getByText("Content or evidence changed: review needed", { exact: true })).toBeVisible();
  await expect(evidence.getByText(firstQuote, { exact: true })).toBeVisible();
  await evidence.getByRole("button", { name: "Close dialog" }).click();
  await expect.poll(async () => getTopicEvidenceState((await readDocument()).sheets[0], claim.id).status).toBe("stale");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Deliver decision brief", exact: true }).click();
  const narrowBrief = page.getByRole("dialog", { name: "Deliver decision brief", exact: true });
  await expect(narrowBrief).toBeVisible();
  await narrowBrief.screenshot({ path: testInfo.outputPath("decision-brief-390.png") });
  await narrowBrief.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.setViewportSize(desktop.viewport);

  const otherContext = await browser.newContext(desktop);
  try {
    const other = await cloud.openPage(otherContext, owner);
    await openSavedDecision(other, cloud.origin, id, editedClaim);
    await page.getByRole("button", { name: "Deliver decision brief", exact: true }).click();
    const brief = page.getByRole("dialog", { name: "Deliver decision brief", exact: true });
    const frozen = brief.locator("[data-decision-snapshot]");
    const fingerprint = await frozen.getAttribute("data-decision-snapshot");
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const preview = await brief.locator("pre").innerText();
    expect(preview).toContain(firstQuote);
    expect(preview).toContain(editedClaim);
    expect(preview).not.toContain(fakeQuote);
    await editTitle(other, rootTitle, laterTitle);
    // A private map with no discovered peers polls D1 every 30 seconds; contexts do not share BroadcastChannel.
    await expect(brief.getByText("The map has changed. You can export this frozen version or regenerate from the latest content.", { exact: true })).toBeVisible({ timeout: 35_000 });
    await expect(frozen).toHaveAttribute("data-decision-snapshot", fingerprint!);
    await expect(brief.locator("pre")).toHaveText(preview);
    await brief.screenshot({ path: testInfo.outputPath("frozen-decision-brief.png") });

    const memo = (await download(page, brief.getByRole("button", { name: "Memo (.md)", exact: true }), testInfo)).toString("utf8");
    expect(memo).toBe(preview);
    expect(memo).toContain(fingerprint!);
    expect(memo).not.toContain(laterTitle);
    await expect(brief.getByRole("button", { name: "Pitch (.pptx)", exact: true })).toBeDisabled();
    await brief.getByRole("checkbox").check();
    const pptx = unzipSync(await download(page, brief.getByRole("button", { name: "Pitch (.pptx)", exact: true }), testInfo));
    const notes = Object.entries(pptx).filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
      .map(([, bytes]) => strFromU8(bytes)).join("\n");
    expect(notes).toContain(fingerprint!);
    expect(notes).toContain(firstQuote);
    expect(notes).toContain(editedClaim);
    expect(notes).not.toContain(laterTitle);
    expect(notes).not.toContain(fakeQuote);
    const backupBytes = await download(page, brief.getByRole("button", { name: /Loomind.*Backup|Backup.*Loomind/i }), testInfo);
    const backup = JSON.parse(backupBytes.toString("utf8")) as MindmapDocument;
    expect(richTextToPlainText(backup.sheets[0].rootTopic.title)).toBe(rootTitle);
    expect(backupBytes.toString("utf8")).not.toContain(receiptToken);
    expect(backupBytes.toString("utf8")).not.toContain(omittedQuote);
    expect(requests).toHaveLength(3);
    expect(failures).toEqual([]);
  } finally { await otherContext.close(); }
  await page.getByRole("dialog", { name: "Deliver decision brief", exact: true }).getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("link", { name: "Loomind Home", exact: true }).click();
  const settings = await openAccountSettings(page);
  await settings.getByRole("button", { name: "Local task journal", exact: true }).click();
  const journalDialog = page.getByRole("dialog", { name: "Local task journal", exact: true });
  const log = JSON.parse((await download(page, journalDialog.getByRole("button", { name: "Export pilot log", exact: true }), testInfo)).toString("utf8")) as {
    events: Array<{ type: string; format?: string }>; usageCost: null;
  };
  expect(log.usageCost).toBeNull();
  expect(log.events.map((event) => event.type)).toEqual(expect.arrayContaining([
    "sources_preflighted", "task_started", "generation_completed", "evidence_opened", "proposal_accepted", "deliverable_completed",
  ]));
  expect(log.events.filter((event) => event.type === "deliverable_completed").map((event) => event.format)).toEqual(["memo", "pitch", "backup"]);
  for (const secret of [owner, question, firstQuote, rootTitle, "Pilot notes", receiptToken, omittedQuote]) expect(JSON.stringify(log)).not.toContain(secret);
  await journalDialog.getByRole("button", { name: "Disable and delete pilot log", exact: true }).click();
  await expect(journalDialog.getByRole("checkbox", { name: "Record pilot events on this device", exact: true })).not.toBeChecked();
  await journalDialog.getByRole("button", { name: "Close", exact: true }).click();
});

test("an invited private reviewer reads original evidence and exports a frozen brief using keyboard navigation", async ({ cloud, context, browser }, testInfo) => {
  test.setTimeout(120_000);
  const writer = await cloud.openPage(context, "private-brief-author");
  const { requests } = await mockSourceAi(writer, false);
  await prepareSources(writer, cloud.origin);
  await expect(topic(writer, initialClaim)).toBeVisible();
  await expect.poll(async () => {
    const response = await writer.request.get(`${cloud.origin}/api/mindmaps/${requests[0].sourceTask!.mapId}`, { headers: { "X-Loomind-Owner": "private-brief-author" } });
    return JSON.stringify((await response.json()).document);
  }).toContain(initialClaim);
  await writer.getByRole("button", { name: "Share", exact: true }).click();
  const sharing = writer.getByRole("dialog", { name: "Share Mind Map", exact: true });
  await sharing.getByRole("button", { name: /^Can view/i }).click();
  await sharing.getByRole("button", { name: "Create Invite Link", exact: true }).click();
  const invitation = await sharing.locator("#lm-share-url").inputValue();
  const viewerContext = await browser.newContext({ ...desktop, viewport: { width: 390, height: 844 } });
  try {
    const viewer = await cloud.openPage(viewerContext, "private-brief-reviewer");
    const writes: string[] = [];
    viewer.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/ai/stream") writes.push(request.url());
    });
    await viewer.goto(invitation);
    const viewerSnapshot = viewer.waitForResponse((response) => response.request().method() === "GET"
      && response.url() === `${cloud.origin}/api/mindmaps/${requests[0].sourceTask!.mapId}` && response.status() === 200);
    await viewer.getByRole("button", { name: "Accept invite", exact: true }).click();
    const viewerRevision = ((await (await viewerSnapshot).json()) as { revision: number }).revision;
    const brief = viewer.getByRole("dialog", { name: "Deliver decision brief", exact: true });
    await expect(brief).toBeVisible();
    await expect(brief.locator("pre")).toContainText(firstQuote);
    await expect(brief.locator("pre")).toContainText(`**Saved revision**: ${viewerRevision}`);
    const preview = await brief.locator("pre").innerText();
    const memo = (await download(viewer, brief.getByRole("button", { name: "Memo (.md)", exact: true }), testInfo)).toString("utf8");
    expect(memo).toBe(preview);
    await brief.getByRole("checkbox").check();
    const pptx = unzipSync(await download(viewer, brief.getByRole("button", { name: "Pitch (.pptx)", exact: true }), testInfo));
    const notes = Object.entries(pptx).filter(([name]) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(name))
      .map(([, bytes]) => strFromU8(bytes)).join("\n");
    expect(notes).toContain(firstQuote);
    expect(notes).not.toContain(fakeQuote);
    await brief.screenshot({ path: testInfo.outputPath("private-viewer-390.png") });
    await viewer.keyboard.press("Escape");
    await expect(brief).toBeHidden();
    const evidenceButton = topic(viewer, initialClaim).getByRole("button", { name: "Inspect source provenance & citations" });
    await evidenceButton.focus();
    await viewer.keyboard.press("Enter");
    const drawer = viewer.getByRole("dialog", { name: "Topic evidence and provenance drawer", exact: true });
    await expect(drawer.getByText(firstQuote, { exact: true })).toBeVisible();
    await expect(drawer.getByRole("checkbox")).toHaveCount(0);
    await viewer.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(evidenceButton).toBeFocused();
    const deliver = viewer.getByRole("button", { name: "Deliver decision brief", exact: true });
    await deliver.focus();
    await viewer.keyboard.press("Enter");
    await expect(brief).toBeVisible();
    await viewer.keyboard.press("Escape");
    await expect(deliver).toBeFocused();
    await expect(viewer.locator(".ProseMirror[contenteditable=true]")).toHaveCount(0);
    await expect(viewer.getByRole("button", { name: "Format", exact: true })).toHaveCount(0);
    expect(writes).toEqual([]);
  } finally { await viewerContext.close(); }
});

test("a concurrent manual edit prevents accepting an older source proposal", async ({ cloud, context, browser }) => {
  test.setTimeout(100_000);
  const owner = "decision-concurrent";
  const page = await cloud.openPage(context, owner);
  const { requests } = await mockSourceAi(page, false);
  await prepareSources(page, cloud.origin);
  await expect(topic(page, initialClaim)).toBeVisible();
  const id = requests[0].sourceTask!.mapId;
  await expect.poll(async () => {
    const response = await page.request.get(`${cloud.origin}/api/mindmaps/${id}`, { headers: { "X-Loomind-Owner": owner } });
    return JSON.stringify((await response.json()).document);
  }).toContain(initialClaim);
  await chat(page).getByRole("textbox").fill("Revise the approval and attach the checklist owner.");
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  const review = page.getByRole("region", { name: "AI proposal review bar", exact: true });
  await expect(review.getByText("2 pending changes", { exact: true })).toBeVisible();
  const otherContext = await browser.newContext(desktop);
  const manualTitle = "Keep the pilot paused pending security review";
  try {
    const other = await cloud.openPage(otherContext, owner);
    await openSavedDecision(other, cloud.origin, id, initialClaim);
    await editTitle(other, initialClaim, manualTitle);
    await expect(topic(page, manualTitle)).toBeVisible({ timeout: 35_000 });
    await expect(review.getByRole("status")).toHaveText("Content changed: 2");
    await expect(review.getByRole("button", { name: "Accept all", exact: true })).toBeDisabled();
    await expect(topic(page, proposedClaim)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Proposal recovery copies (0)", exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Reject all", exact: true }).click();
    await expect(review).toBeHidden();
    const response = await page.request.get(`${cloud.origin}/api/mindmaps/${id}`, { headers: { "X-Loomind-Owner": owner } });
    const saved = (await response.json()).document as MindmapDocument;
    const claim = [...collectAllTopics(saved.sheets[0]).values()].find((node) => richTextToPlainText(node.title) === manualTitle)!;
    expect(claim.provenance!.citations![0].quote).toBe(firstQuote);
    expect(getTopicEvidenceState(saved.sheets[0], claim.id).status).toBe("stale");
  } finally { await otherContext.close(); }
});

test("a missing local source snapshot blocks continuation instead of substituting web research", async ({ cloud, context, browser }) => {
  test.setTimeout(90_000);
  const owner = "decision-restore";
  const page = await cloud.openPage(context, owner);
  const { requests, failures } = await mockSourceAi(page, false);
  await prepareSources(page, cloud.origin);
  await expect(topic(page, initialClaim)).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(failures).toEqual([]);
  const id = requests[0].sourceTask!.mapId;
  const api = `${cloud.origin}/api/mindmaps/${id}`;
  await expect.poll(async () => {
    const response = await page.request.get(`${api}/ai-chat`, { headers: { "X-Loomind-Owner": owner } });
    return JSON.stringify(await response.json());
  }).toContain(requests[0].sourceTask!.taskId);
  const remoteChat = JSON.stringify(await (await page.request.get(`${api}/ai-chat`, { headers: { "X-Loomind-Owner": owner } })).json());
  expect(remoteChat).not.toContain("requestSourcePassages");
  expect(remoteChat).not.toContain(receiptToken);
  // Chat persistence can finish before the generated map checkpoint. This case
  // reopens saved content without its local sources, so establish that baseline.
  await expect.poll(async () => {
    const response = await page.request.get(api, { headers: { "X-Loomind-Owner": owner } });
    return JSON.stringify((await response.json()).document);
  }).toContain(initialClaim);

  const freshContext = await browser.newContext(desktop);
  try {
    const fresh = await cloud.openPage(freshContext, owner);
    await mockAiAvailability(fresh);
    const attemptedRequests: string[] = [];
    await fresh.route("**/api/ai/stream", (route) => { attemptedRequests.push(route.request().url()); return route.abort(); });
    await openSavedDecision(fresh, cloud.origin, id, initialClaim);
    const restoredChat = await openChat(fresh);
    await expect(restoredChat.getByRole("alert").filter({ hasText: "The selected originals could not be restored." })).toBeVisible();
    await restoredChat.getByRole("textbox").fill("Continue this decision using the original sources.");
    await expect(restoredChat.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await restoredChat.getByRole("button", { name: "Regenerate entire map…", exact: true }).click();
    await fresh.getByRole("dialog", { name: "Regenerate entire map", exact: true }).getByRole("button", { name: "Regenerate", exact: true }).click();
    await expect(restoredChat.getByRole("alert").filter({ hasText: "Web research will not be substituted." })).toBeVisible();
    await expect(topic(fresh, initialClaim)).toBeVisible();
    expect(attemptedRequests).toEqual([]);
    await expect(restoredChat.getByRole("button", { name: "Start or replace a source task", exact: true })).toBeEnabled();
  } finally { await freshContext.close(); }
});

async function sourceTaskCount(page: Page, owner: string) {
  return page.evaluate((sourceOwner) => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("loomind-source-tasks-v1", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("tasks", "readonly");
      const count = tx.objectStore("tasks").index("owner").count(sourceOwner);
      tx.oncomplete = () => { db.close(); resolve(count.result); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), owner);
}

for (const entry of ["editor", "home with unavailable storage"] as const) test(`signing out from ${entry} clears selected source tasks without retaining the login`, async ({ cloud, context }) => {
  test.setTimeout(60_000);
  const owner = entry === "editor" ? "source-logout-editor" : "source-logout-home";
  const page = await cloud.openPage(context, owner);
  await mockSourceAi(page, false);
  await prepareSources(page, cloud.origin);
  await expect(topic(page, initialClaim)).toBeVisible();
  await expect.poll(() => sourceTaskCount(page, owner)).toBe(1);

  if (entry === "editor") {
    await page.getByRole("button", { name: "Synced", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Account & Sync", exact: true })).toBeVisible();
  } else {
    await page.getByRole("link", { name: "Loomind Home", exact: true }).click();
    await expect(page.locator("#lm-home-prompt")).toBeVisible();
    await page.evaluate(() => {
      const factory = indexedDB;
      const original = factory.open;
      (window as Window & { restoreSourceStore?: () => void }).restoreSourceStore = () => { factory.open = original; };
      factory.open = function (name: string, version?: number) {
        if (name === "loomind-source-tasks-v1") throw new DOMException("Fixture: source storage unavailable", "SecurityError");
        return original.call(factory, name, version);
      };
    });
  }

  const logout = page.waitForResponse((response) => response.url() === `${cloud.origin}/api/auth/logout` && response.request().method() === "POST");
  const signOut = entry === "editor"
    ? page.getByRole("dialog", { name: "Account & Sync", exact: true }).getByRole("button", { name: "Sign out", exact: true })
    : (await openAccountSettings(page)).getByRole("button", { name: "Sign out", exact: true });
  await signOut.click();
  const signedOut = await logout;
  expect(signedOut.ok()).toBe(true);
  expect(await signedOut.json()).toMatchObject({ user: null });
  expect(await (await page.request.get(`${cloud.origin}/api/auth/session`)).json()).toMatchObject({ user: null });

  if (entry !== "editor") {
    const notice = page.getByRole("alert").filter({ hasText: "Local source material could not be removed." });
    await expect(notice).toBeVisible();
    await expect(page).toHaveURL(`${cloud.origin}/`);
    await page.evaluate(() => {
      const state = window as Window & { restoreSourceStore?: () => void };
      state.restoreSourceStore!();
      delete state.restoreSourceStore;
    });
    expect(await sourceTaskCount(page, owner)).toBe(1);
    await notice.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(notice).toBeHidden();
  }
  await expect.poll(() => sourceTaskCount(page, owner)).toBe(0);
  expect(await (await page.request.get(`${cloud.origin}/api/auth/session`)).json()).toMatchObject({ user: null });
});
