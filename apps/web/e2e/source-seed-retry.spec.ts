import { expect } from "@playwright/test";
import type { MindmapDocument } from "@mindmap/core/model";
import type { AiStreamRequest } from "../../../packages/ai/src/protocol.js";
import type { MindmapIntentSpec } from "../../../packages/ai/src/intent.js";
import { LIVE_HEADER } from "../src/drafts/shared.js";
import { cloudBrowser, parseRequestJson, test } from "./cloud-worker.js";

test.use({ ...cloudBrowser, isMobile: false, hasTouch: false, viewport: { width: 1400, height: 1000 } });

test("source seed retry preserves map, task and document after a lost save acknowledgement", async ({ cloud, context }) => {
  test.setTimeout(90_000);
  const owner = "source-seed-retry";
  const page = await cloud.openPage(context, owner);
  const aiRequests: AiStreamRequest[] = [];
  const writes: Array<{ url: string; document: MindmapDocument; features: string | undefined }> = [];
  const checkpointSeedFeatures: Array<string | undefined> = [];
  let blockedRecoveryReads = 0;
  let allowRecovery = false;
  let mapId: string | undefined;
  const lostAck = "The seed was saved, but its acknowledgement was lost.";

  await page.route("**/api/ai/config?*", (route) => route.fulfill({ json: {
    tier: "pro", available: true, isMock: false, providerLabel: "Test fixture", modelLabel: "Fixture",
    dailyLimit: 100, remainingToday: 100, requiresLogin: false,
  } }));
  await page.route("**/api/ai/stream", (route) => {
    const request = route.request().postDataJSON() as AiStreamRequest;
    aiRequests.push(request);
    const spec: MindmapIntentSpec = {
      topic: "Friday launch", goalSummary: "Decide whether Friday is feasible.", inputKind: "source_doc",
      goalArchetype: "decision_compare", recommendedStructure: "logic", granularity: "standard",
      audienceAndTone: { tone: "analytical" }, groundingPolicy: "user_sources_only", constraints: {},
      ambiguity: { score: 0.6, assumptions: [] }, routeTier: "B",
    };
    const receipt = { taskId: request.sourceTask!.taskId, selectionHash: request.sourceTask!.selectionHash,
      continuationToken: "fixture-seed-retry-token", expiresAt: "2099-01-01T00:00:00.000Z" };
    return route.fulfill({ contentType: "text/event-stream", body: [
      `event: clarify\ndata: ${JSON.stringify({ spec, sourceTask: receipt, quotaCharged: false,
        questions: [{ id: "audience", question: "Who will review the launch?", options: [{ id: "team", label: "Team" }, { id: "leadership", label: "Leadership" }], recommendedOptionId: "team" }] })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ summary: "Choose the audience.", appliedCount: 0, awaitingInput: "clarify" })}\n\n`,
    ].join("") });
  });
  await page.route("**/api/mindmaps/*", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!/^\/api\/mindmaps\/[A-Za-z0-9-]+$/.test(path)) return route.fallback();
    if (request.method() === "GET" && mapId && path.endsWith(`/${mapId}`) && !allowRecovery) {
      blockedRecoveryReads += 1;
      return route.fulfill({ status: 503, json: { error: "Recovery read is temporarily unavailable." } });
    }
    if (request.method() !== "PUT") return route.fallback();
    const headers = request.headers();
    if (headers[LIVE_HEADER.toLowerCase()] === "seed") checkpointSeedFeatures.push(headers["x-loomind-document-features"]);
    const document = parseRequestJson(request) as MindmapDocument;
    if (headers["if-match"] !== '"0"' || document.format !== "mindmap-document") return route.fallback();
    writes.push({ url: request.url(), document, features: headers["x-loomind-document-features"] });
    mapId = path.split("/").at(-1);
    const response = await route.fetch();
    if (writes.length === 1) {
      // The real Worker/D1 committed this seed. Hide both the ACK and the immediate
      // recovery read so the user must retry through HomeComposer/createMap.
      expect(response.status()).toBe(200);
      return route.fulfill({ status: 503, json: { error: lostAck } });
    }
    expect(response.status()).toBe(409);
    return route.fulfill({ response });
  });

  await page.goto(`${cloud.origin}/app`);
  await page.getByRole("button", { name: "Decision sources", exact: true }).click();
  await page.getByRole("button", { name: "Add named source", exact: true }).click();
  await page.getByRole("textbox", { name: "Source name", exact: true }).fill("Launch notes");
  await page.getByRole("textbox", { name: "Paste original text", exact: true }).fill("Security approval is required before Friday.");
  await page.getByRole("button", { name: "Preview and select quotations" }).click();
  await page.locator("#lm-home-prompt").fill("Can we launch on Friday?");
  const submit = page.getByRole("button", { name: "Create decision draft", exact: true });
  await submit.click();
  await expect(page.getByText(lostAck, { exact: true })).toBeVisible();
  await expect(submit).toBeEnabled();
  expect(new URL(page.url()).pathname).toBe("/app");
  expect(blockedRecoveryReads).toBeGreaterThan(0);
  expect(aiRequests).toHaveLength(0);
  expect(writes).toHaveLength(1);
  const original = writes[0].document;
  const marker = original.sheets.find((sheet) => sheet.id === original.activeSheetId)!.sourceTask;
  expect(marker).toEqual({ version: 1, taskId: expect.any(String), selectionHash: expect.stringMatching(/^[a-f0-9]{64}$/), mode: "sources_only" });
  expect(writes[0].features).toBe("source-evidence-v1");
  expect(JSON.stringify(original)).not.toContain("Security approval is required before Friday.");
  const savedBeforeRetry = await (await page.request.get(`${cloud.origin}/api/mindmaps/${mapId}`, { headers: { "X-Loomind-Owner": owner } })).json();
  expect(savedBeforeRetry).toEqual({ revision: 1, document: original });

  allowRecovery = true;
  await submit.click();
  await expect(page.getByRole("complementary", { name: "AI Chat Assistant" }).getByText("Who will review the launch?", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(new URL(page.url()).pathname).toBe(`/app/mindmaps/${mapId}`);
  expect(aiRequests).toHaveLength(1);
  expect(aiRequests[0].sourceTask).toMatchObject({ ...marker, mapId });
  expect(aiRequests[0].sourcePassages?.map((passage) => passage.quote)).toEqual(["Security approval is required before Friday."]);
  await expect.poll(() => checkpointSeedFeatures.length).toBeGreaterThan(0);
  expect(checkpointSeedFeatures.every((feature) => feature === "source-evidence-v1")).toBe(true);
  const maps = await (await page.request.get(`${cloud.origin}/api/mindmaps`, { headers: { "X-Loomind-Owner": owner } })).json() as Array<{ id: string }>;
  expect(maps.map((map) => map.id)).toEqual([mapId]);
});
