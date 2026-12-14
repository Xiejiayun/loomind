import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeJwt, SignJWT } from "jose";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { computeSourceSelectionHash, type AiSourceTaskInput, type AiSourceTaskReceipt } from "../../../packages/ai/src/source-task.js";
import type { AiSourcePassageInput } from "../../../packages/ai/src/protocol.js";
import { handleAi } from "../worker/ai.js";
import { authorizeSourceTask, isolateSourceTaskRequest } from "../worker/ai-source-task.js";
import { buildUserPrompt, clearProviderCapabilityCache, runProOpenAiStream, type WorkerAiRequest } from "../worker/ai-providers.js";
import * as knowledge from "../worker/knowledge.js";
import { readSseFrames } from "../worker/sse.js";
import { signingKey } from "../worker/http.js";

const origin = "https://source-task.test";
const subject = "owner";
const passages: AiSourcePassageInput[] = [{ id: "p1", sourceName: "Pilot", sourceKind: "text", locator: "L1", quote: "The pilot reached 35%, not 80%.", url: "https://example.test/pilot?t=12" }];
let platform: PlatformProxy<Env>;
let env: Env;
let task: AiSourceTaskInput;

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({ configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)), persist: false, remoteBindings: false });
  // Real D1 authorization queries; the fixture needs only columns read by these boundaries.
  for (const sql of [
    "CREATE TABLE mindmaps (id TEXT PRIMARY KEY, owner TEXT, workspace_id TEXT, viewers_can_comment INTEGER DEFAULT 0, deleted_at TEXT)",
    "CREATE TABLE workspaces (id TEXT PRIMARY KEY, owner TEXT)",
    "CREATE TABLE workspace_members (workspace_id TEXT, subject TEXT, role TEXT)",
    "CREATE TABLE mindmap_members (mindmap_id TEXT, subject TEXT, role TEXT)",
    "INSERT INTO mindmaps (id, owner) VALUES ('map-1', 'owner'), ('map-2', 'owner')",
  ]) await platform.env.DB.prepare(sql).run();
  const migration = await readFile(new URL("../migrations/0005_ai_usage.sql", import.meta.url), "utf8");
  for (const sql of migration.split(";").map((s) => s.trim()).filter(Boolean)) await platform.env.DB.prepare(sql).run();
  env = { ...platform.env, AUTH_ORIGIN: origin, SESSION_SECRET: "source-task-test-secret-at-least-32-characters", PRO_LLM_BASE_URL: "https://source-model.test/v1", PRO_LLM_API_KEY: "test-only", PRO_WEB_SEARCH_REQUIRED: "true" };
  task = { version: 1, taskId: "task-1", mapId: "map-1", mode: "sources_only", selectionHash: "", sources: [{ sourceId: "s1", versionId: "v1", displayName: "Pilot", selectedPassageIds: ["p1"], availablePassageCount: 3 }] };
  task.selectionHash = await computeSourceSelectionHash(task, passages);
});
afterAll(async () => { await platform?.dispose(); });
beforeEach(async () => { clearProviderCapabilityCache(); await env.DB.prepare("DELETE FROM ai_usage_daily").run(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function req(extra: Partial<WorkerAiRequest> = {}): WorkerAiRequest {
  return { tier: "pro", intent: "chat", prompt: "Summarize the pilot", targetTopicId: "target", locale: "en", sourceTask: { ...task }, sourcePassages: passages, ...extra };
}
async function post(body: Record<string, unknown>, user = subject) {
  return handleAi(new Request(`${origin}/api/ai/stream`, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) }), env, user, "/api/ai/stream");
}
async function events(response: Response) {
  const output: Array<{ event: string; data: Record<string, unknown> }> = [];
  for await (const frame of readSseFrames(response.body!)) output.push({ event: frame.event, data: JSON.parse(frame.data) });
  return output;
}

describe("signed source task continuation", () => {
  it("signs only scope metadata and verifies user, map, selection, expiry and current permissions", async () => {
    const receipt = await authorizeSourceTask(req(), env, subject);
    expect(receipt).toBeDefined();
    const payload = decodeJwt(receipt!.continuationToken);
    expect(payload).toMatchObject({ sub: subject, mapId: "map-1", taskId: "task-1", mode: "sources_only", selectionHash: task.selectionHash });
    expect(JSON.stringify(payload)).not.toContain(passages[0].quote);
    const continuation = req({ sourceTask: { ...task, continuationToken: receipt!.continuationToken }, sourceTaskContinuation: "edit" });
    expect(await authorizeSourceTask(continuation, env, subject)).toEqual(receipt);
    await expect(authorizeSourceTask({ ...continuation, sourceTask: { ...continuation.sourceTask!, mapId: "map-2" } }, env, subject)).rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
    await env.DB.prepare("INSERT INTO mindmap_members VALUES ('map-1', 'another-editor', 'editor')").run();
    await expect(authorizeSourceTask(continuation, env, "another-editor")).rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
    await env.DB.prepare("DELETE FROM mindmap_members WHERE subject = 'another-editor'").run();
    const expired = await new SignJWT({ ...payload }).setProtectedHeader({ alg: "HS256" }).setExpirationTime(Math.floor(Date.now() / 1000) - 1).sign(signingKey(env));
    await expect(authorizeSourceTask({ ...continuation, sourceTask: { ...task, continuationToken: expired } }, env, subject)).rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
    await expect(authorizeSourceTask({ ...continuation, sourcePassages: [{ ...passages[0], quote: "Changed selection" }] }, env, subject)).rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
    await env.DB.prepare("INSERT INTO mindmap_members VALUES ('map-1', 'viewer', 'viewer')").run();
    await expect(authorizeSourceTask(req(), env, "viewer")).rejects.toMatchObject({ status: 403 });
    await env.DB.prepare("DELETE FROM mindmap_members WHERE subject = 'viewer'").run();
    await env.DB.prepare("UPDATE mindmaps SET deleted_at = 'deleted' WHERE id = 'map-1'").run();
    await expect(authorizeSourceTask(continuation, env, subject)).rejects.toMatchObject({ status: 404 });
    await env.DB.prepare("UPDATE mindmaps SET deleted_at = NULL WHERE id = 'map-1'").run();
  });

  it("fails closed before provider calls for lost passages, missing tasks, conflicting modes and budgets", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    for (const [body, code] of [
      [{ ...req(), sourceTaskContinuation: "retry", sourcePassages: [] }, "SOURCE_TASK_RESTORE_REQUIRED"],
      [{ ...req(), sourceTask: undefined, sourceTaskContinuation: "retry" }, "SOURCE_TASK_RESTORE_REQUIRED"],
      [{ ...req(), researchMode: "deep" }, "SOURCE_MODE_CONFLICT"],
      [{ ...req(), userIntentHints: { researchMode: "deep" } }, "SOURCE_MODE_CONFLICT"],
      [{ ...req(), sourcePassages: [{ ...passages[0], quote: "x".repeat(801) }] }, "SOURCE_BUDGET_EXCEEDED"],
    ] as const) {
      const response = await post(body);
      expect(response.status).toBe(code === "SOURCE_BUDGET_EXCEEDED" ? 413 : 400);
      expect(await response.json()).toMatchObject({ code });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("source scope and canonical output through generation", () => {
  it("uses explicitly selected web mode despite stale sources-only hints and keeps private citation identities canonical", async () => {
    const withWeb = { ...task, mode: "sources_plus_web" as const };
    withWeb.selectionHash = await computeSourceSelectionHash(withWeb, passages);
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)); calls.push(body);
      if (body.tool_choice === "required") return Response.json({ output: [
        { type: "web_search_call", status: "completed", action: { type: "search" } },
        { type: "message", content: [{ type: "output_text", text: "Public pilot guidance", annotations: [{ type: "url_citation", url: "https://example.test/public", title: "Guidance" }] }] },
      ] });
      return Response.json({ output_text: JSON.stringify({ message: "Combined the selected sources and current web guidance.", ops: [{ kind: "setProvenance", targetTopicId: "target", origin: "source", citations: [
        { ...passages[0], quote: "FABRICATED" }, { id: "web-1", sourceName: "Guidance", sourceKind: "search", url: "https://example.test/public" },
      ] }] }) });
    }));
    const response = await post({ ...req({ sourceTask: withWeb, userIntentHints: { groundingPolicy: "user_sources_only" } }) });
    const output = await events(response);
    expect(calls.some((body) => body.tool_choice === "required")).toBe(true);
    expect(output.at(-1)?.event).toBe("done");
    const commands = output.find((event) => event.event === "commands");
    expect(commands?.data).toMatchObject({ ops: [{ citations: [passages[0], { id: "web-1", url: "https://example.test/public" }] }] });
    expect(JSON.stringify(commands)).not.toContain("FABRICATED");
  });

  it("skips web/media/X/knowledge despite route hints, strips old private context, and returns a usable receipt", async () => {
    const query = vi.spyOn(knowledge, "queryKnowledgeForSubject");
    const realFetch = globalThis.fetch;
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith("https://source-model.test/")) {
        const body = JSON.parse(String(init?.body)); bodies.push(body);
        expect(body.tool_choice).not.toBe("required");
        return Promise.resolve(Response.json({ output_text: JSON.stringify({ message: "Pilot evidence summarized.", ops: [{ kind: "setProvenance", targetTopicId: "target", origin: "source", citations: [{ id: "p1", sourceName: "FORGED", sourceKind: "pdf", quote: "80%", locator: "p.99", url: "https://evil.test" }] }] }) }));
      }
      if (url.startsWith("https:")) throw new Error(`Unexpected external retrieval: ${url}`);
      return realFetch(input, init);
    });
    const request = req({
      context: { outline: { id: "root", title: "Map", children: [{ id: "target", title: "Pilot", note: "OLD_PRIVATE_NOTE", citations: [{ id: "old", quote: "OLD_PRIVATE_QUOTE" }] }, { id: "other", title: "UNRELATED_PRIVATE" }] } },
      history: [{ role: "user", content: "OLD_PRIVATE_HISTORY", sourceTaskId: "old-task" }, { role: "user", content: "Summarize only the selected evidence", sourceTaskId: task.taskId }],
      userIntentHints: { groundingPolicy: "web_verify" },
    });
    const response = await post({ ...request });
    expect(response.status).toBe(200);
    const output = await events(response);
    expect(output.at(-1)?.event).toBe("done");
    expect(bodies).toHaveLength(1);
    expect(JSON.stringify(bodies)).not.toMatch(/OLD_PRIVATE|UNRELATED_PRIVATE/);
    expect(JSON.stringify(bodies)).toContain(passages[0].quote);
    expect(query).not.toHaveBeenCalled();
    expect(output.find((e) => e.event === "commands")?.data).toMatchObject({ ops: [{ citations: passages }] });
    const receipt = output.find((e) => e.event === "meta")?.data.sourceTask as AiSourceTaskReceipt;
    expect(receipt.selectionHash).toBe(task.selectionHash);
    expect(await authorizeSourceTask(req({ sourceTask: { ...task, continuationToken: receipt.continuationToken }, sourceTaskContinuation: "edit" }), env, subject)).toEqual(receipt);
  });

  it("never exposes fabricated source fields in any incremental or final map patch", async () => {
    const payload = { title: "Pilot", root: { title: "Pilot", children: [{ title: "Coverage", origin: "source", citations: [{ id: "p1", sourceName: "FORGED", sourceKind: "text", quote: "80%", locator: "p.99" }] }] } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify(payload) })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } })));
    const emit = vi.fn();
    await runProOpenAiStream(env, { ...req({ intent: "generate_map" }), searchResults: [] }, emit, new AbortController().signal);
    const patches = emit.mock.calls.filter(([event]) => event === "map_patch").map(([, data]) => data);
    expect(patches.length).toBeGreaterThan(0);
    for (const patch of patches) {
      expect(JSON.stringify(patch)).not.toContain("FORGED");
      expect(patch.partial.root.children[0].citations).toEqual(passages);
    }
  });

  it("isolates Pitch original digests and context notes while keeping selected passages", () => {
    const isolated = isolateSourceTaskRequest(req({ intent: "pitch_outline", context: { outline: { id: "target", title: "Decision", note: "OLD_PRIVATE" } }, pitchPayload: { stage: "outline", intent: { scenario: "executive_briefing", density: "balanced", groundingMode: "with_sources" }, signalDigest: "OLD_PRIVATE_DIGEST", contextNotes: "OLD_PRIVATE_NOTES" } }));
    expect(JSON.stringify(isolated.pitchPayload)).not.toContain("OLD_PRIVATE");
    expect(buildUserPrompt(isolated)).toContain(passages[0].quote);
  });

  it.each([true, false])("retains canonical long Pitch sources before every slide is exposed (task=%s)", async (strict) => {
    const original = { ...passages[0], quote: "The pilot supports additional evidence gathering. ".repeat(15) };
    const slide = { slideId: "slide", archetype: "evidence-quote", headline: "Pilot", headlineEpistemic: "synthesis",
      blocks: [{ kind: "quote", id: "q", citationId: "p1", verbatim: "FORGED_QUOTE", attribution: "FORGED_NAME", locator: "FORGED_LOCATOR" }],
      speakerNotes: { talkingPoints: [], caveatsAndSources: [] }, sourceTopicIds: ["target"], sourceHashes: {},
    };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ output_text: JSON.stringify({ slides: [slide] }) })));
    const intent = { scenario: "executive_briefing" as const, density: "balanced" as const, groundingMode: "with_sources" as const };
    const emit = vi.fn();
    await runProOpenAiStream(env, { ...req({ intent: "pitch_synthesize", sourcePassages: [original], pitchPayload: { stage: "synthesize", intent, signalDigest: "EDIT CONTEXT ONLY", outline: {
      deckTitle: "Pilot", governingThought: "Review evidence", intent, slides: [{ slideId: "slide", order: 0, scqaStage: "evidence", archetype: "evidence-quote", headline: "Pilot", objective: "Review original", sourceTopicIds: ["target"] }],
    } } }), ...(!strict ? { sourceTask: undefined } : {}), searchResults: [] }, emit, new AbortController().signal);
    const outputs = emit.mock.calls.filter(([event]) => event === "pitch_slide");
    expect(outputs).toHaveLength(1);
    expect(JSON.stringify(outputs)).not.toContain("FORGED");
    expect(outputs[0][1].slide.sourceCitations).toEqual([{ ...original, quote: strict ? original.quote : original.quote.trim() }]);
    expect(outputs[0][1].slide.blocks[0]).toMatchObject({ isExcerpt: true, attribution: "Pilot", locator: "L1" });
  });
});
