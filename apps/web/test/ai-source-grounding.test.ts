import { afterEach, describe, expect, it, vi } from "vitest";
import { runProOpenAiStream, type GroundedAiRequest, type WorkerSourcePassage } from "../worker/ai-providers.js";

const passage: WorkerSourcePassage = { id: "p1", sourceName: "Ledger", sourceKind: "text", quote: "number 42", locator: "L3" };
const invented = { ...passage, sourceName: "Wrong", locator: "L98", quote: "invented number 99" };
const publicUrl = "https://example.test/guide";

async function runModel(output: unknown, overrides: Partial<GroundedAiRequest> = {}) {
  const env = { PRO_LLM_BASE_URL: "https://fixture.test/v1", PRO_LLM_API_KEY: "fixture-only", PRO_LLM_API_MODE: "responses" } as unknown as Env;
  const events: { name: string; data: unknown; serialized?: string }[] = [];
  let prompt = "";
  vi.stubGlobal("fetch", vi.fn((_input: unknown, init: RequestInit) => {
    prompt = JSON.parse(String(init.body)).input;
    const delta = { type: "response.output_text.delta", delta: JSON.stringify(output) };
    return Promise.resolve(new Response(`data: ${JSON.stringify(delta)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
  }));
  await runProOpenAiStream(env, {
    tier: "pro", intent: "generate_map", targetTopicId: "root", prompt: "Summarize", locale: "en", searchResults: [], sourcePassages: [passage], ...overrides,
  }, (name, data, serialized) => events.push({ name, data, serialized }), new AbortController().signal);
  const patches = events.filter((event) => event.name === "map_patch");
  return { events, patches, prompt };
}

afterEach(() => vi.unstubAllGlobals());

describe("source identity on the actual model stream", () => {
  it.each([false, true])("restores every preview and final patch, including when no other repair occurs (task=%s)", async (task) => {
    const { patches, events } = await runModel({ root: { title: "Totals", origin: "source", citations: [invented, invented, { ...invented, id: "unknown" }] } }, task ? {
      sourceTask: { version: 1, taskId: "task", mapId: "map", mode: "sources_only", selectionHash: "a".repeat(64),
        sources: [{ sourceId: "ledger", versionId: "v1", displayName: "Ledger", selectedPassageIds: ["p1"], availablePassageCount: 1 }] },
    } : {});
    expect(patches.length).toBeGreaterThan(0);
    for (const patch of patches) {
      expect(patch.data).toMatchObject({ partial: { root: { citations: [passage] } } });
      expect(JSON.stringify(patch)).not.toContain("invented number 99");
    }
    expect(events.at(-1)).toMatchObject({ name: "done", data: { qualitySummary: { strippedCitationCount: 2 } } });
  });

  it("keeps links, not model quotes, and never grounds unknown IDs on private URLs", async () => {
    const privateUrl = "https://example.test/notes";
    const links = [privateUrl, publicUrl].map((url, index) => ({ ...invented, id: `search-${index}`, sourceKind: "web", url }));
    const { patches } = await runModel({ root: { title: "Guide", citations: links } }, {
      sourcePassages: [{ ...passage, url: privateUrl }], searchResults: [{ title: "Guide", domain: "example.test", url: publicUrl, sourceType: "web" }],
    });
    expect(patches.length).toBeGreaterThan(0);
    for (const patch of patches) {
      expect(patch.data).toMatchObject({ partial: { root: { citations: [{ url: publicUrl }] } } });
      expect(JSON.stringify(patch)).not.toMatch(/invented number 99|L98|example\.test\/notes/);
    }
  });

  it("uses exactly the serialized selection for every command, including nested additions", async () => {
    const pool = Array.from({ length: 24 }, (_, index) => ({ ...passage, id: `p${index}`, quote: `${index} ${"中".repeat(790)}`,
      url: `https://example.test/${index}/${"u".repeat(900)}` }));
    const output = { message: "Updated", ops: [{ kind: "addChildren", targetTopicId: "root", items: [{ title: "Total", children: [
      { title: "First", citations: [{ ...invented, id: pool[0].id }] },
      { title: "Last", citations: [{ ...invented, id: pool.at(-1)!.id }] },
    ] }] }, ...pool.map((item) => ({ kind: "setProvenance", targetTopicId: item.id, origin: "source", citations: [{ ...invented, id: item.id }] }))] };
    const { events, prompt } = await runModel(output, { intent: "chat", sourcePassages: pool });
    const json = prompt.split("\n").find((line) => line.startsWith("Grounded source passages ("))!.split("): ")[1];
    expect(json.length).toBeLessThanOrEqual(24_000);
    const sent = JSON.parse(json) as WorkerSourcePassage[];
    expect(sent.length).toBeLessThan(pool.length);
    expect(sent.at(-1)).toEqual(pool.at(-1));
    const commands = events.find((event) => event.name === "commands")!.data as { ops: { citations?: WorkerSourcePassage[] }[] };
    expect(commands.ops[0]).toMatchObject({ items: [{ children: [{ citations: [pool[0]] }, { citations: [pool.at(-1)] }] }] });
    expect(commands.ops.slice(1).flatMap((op) => op.citations ?? [])).toEqual(sent.filter((item) => item.id !== "p23"));
    expect(JSON.stringify(commands)).not.toContain("invented number 99");
  });
});
