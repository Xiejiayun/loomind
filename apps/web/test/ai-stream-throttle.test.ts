import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearProviderCapabilityCache, runProOpenAiStream, type GroundedAiRequest } from "../worker/ai-providers.js";

const env = { PRO_LLM_BASE_URL: "https://fixture.test/v1", PRO_LLM_API_KEY: "fixture-only", PRO_LLM_API_MODE: "responses" } as Env;
const request: GroundedAiRequest = { tier: "pro", intent: "generate_map", prompt: "Explain a system", targetTopicId: "root", locale: "en", searchResults: [] };

async function consume(chunks: string[], tokenIntervalMs = 0, overrides: Partial<GroundedAiRequest> = {}) {
  const sse = chunks.map((delta) => `data: ${JSON.stringify({ type: "response.output_text.delta", delta })}\n\n`).join("");
  vi.stubGlobal("fetch", async () => new Response(sse, { headers: { "Content-Type": "text/event-stream" } }));
  const events: Array<{ event: string; data: unknown; at: number }> = [];
  const parse = vi.spyOn(JSON, "parse");
  let token = 0;
  await runProOpenAiStream(env, { ...request, ...overrides }, (event, data) => {
    events.push({ event, data, at: Date.now() });
  }, new AbortController().signal, () => { vi.setSystemTime(1_000_000 + token++ * tokenIntervalMs); });
  // Match the output prefix to exclude SSE envelopes and Vitest's lazy source-map parsing.
  const outputPrefix = chunks[0].slice(0, 8);
  const outputParses = parse.mock.calls.filter(([input]) => String(input).startsWith(outputPrefix)).length;
  parse.mockRestore();
  return { events, outputParses };
}

function split(text: string, chars = 8): string[] {
  return Array.from({ length: Math.ceil(text.length / chars) }, (_, index) => text.slice(index * chars, (index + 1) * chars));
}

function finalMap(events: Array<{ event: string; data: unknown }>): unknown {
  return (events.filter(({ event }) => event === "map_patch").at(-1)?.data as { partial: unknown } | undefined)?.partial;
}

describe("bounded streaming JSON preview attempts", () => {
  beforeEach(() => { clearProviderCapabilityCache(); vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("bounds parsing when an optional plan is omitted and flushes the complete map at EOF", async () => {
    const output = { root: { title: "System design", note: "Detailed context ".repeat(300), children: [{ title: "Final child" }] }, summary: "Complete" };
    const { events, outputParses } = await consume(split(JSON.stringify(output)));
    expect(outputParses).toBeLessThanOrEqual(3);
    expect(finalMap(events)).toEqual(output);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { summary: "Complete" } });
  });

  it("bounds unsuccessful previews before the root appears and still emits the late plan", async () => {
    const output = { context: "Context ".repeat(250), root: { title: "Late root" }, plan: { goal: "Explain the system", steps: ["Inspect evidence"] } };
    const { events, outputParses } = await consume(split(JSON.stringify(output)));
    expect(outputParses).toBeLessThanOrEqual(3);
    expect(finalMap(events)).toEqual(output);
    expect(events.filter(({ event }) => event === "plan").map(({ data }) => data)).toEqual([output.plan]);
  });

  it("does not repeatedly parse unchanged plans between preview intervals", async () => {
    const output = { plan: { goal: "Explain the system", steps: ["Inspect evidence"] }, context: "Context ".repeat(600), root: { title: "System design" } };
    const chunks = [JSON.stringify({ plan: output.plan }).slice(0, -1) + ',"context":"', ...split(output.context), '","root":{"title":"System design"}}'];
    const { events, outputParses } = await consume(chunks, 1);
    expect(outputParses).toBeLessThanOrEqual(12);
    expect(events.filter(({ event }) => event === "plan")).toHaveLength(1);
    expect(finalMap(events)).toEqual(output);
  });

  it.each([false, true])("bounds chat parsing when message is present=%s and flushes its exact suffix", async (hasMessage) => {
    const message = "Evidence-based answer 中文🙂";
    const output = { ...(hasMessage ? { message } : {}), context: "Context ".repeat(600), summary: hasMessage ? "Summary" : message, ops: [] };
    const chunks = hasMessage
      ? [JSON.stringify({ message }).slice(0, -1) + ',"context":"', ...split(output.context), '","summary":"Summary","ops":[]}']
      : split(JSON.stringify(output));
    const { events, outputParses } = await consume(chunks, 1, { intent: "chat" });
    expect(outputParses).toBeLessThanOrEqual(16);
    expect(events.filter(({ event }) => event === "message_delta").map(({ data }) => (data as { delta: string }).delta).join("")).toBe(message);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { appliedCount: 0 } });
  });

  it("shows a root on the next 180ms preview after an attempt without a root", async () => {
    const { events } = await consume([
      '{"context":"Preface',
      '","root":{"title":"New root',
      '","note":"Partial note',
      ' with final suffix"},"summary":"Complete"}',
    ], 90);
    const patches = events.filter(({ event }) => event === "map_patch");
    expect(patches[0]).toMatchObject({ at: 1_000_180, data: { partial: { root: { title: "New root", note: "Partial note" } } } });
    expect(finalMap(events)).toMatchObject({ root: { note: "Partial note with final suffix" } });
  });

  it("shows a message on the next 90ms preview after an attempt without a message", async () => {
    const { events } = await consume([
      '{"context":"Preface',
      '","message":"Ready',
      ' now","summary":"Complete","ops":[]}',
    ], 90, { intent: "chat" });
    const deltas = events.filter(({ event }) => event === "message_delta");
    expect(deltas[0]).toMatchObject({ at: 1_000_090, data: { delta: "Read" } });
    expect(deltas.map(({ data }) => (data as { delta: string }).delta).join("")).toBe("Ready now");
  });

  it("preserves periodic previews and final grounding repair within the last throttle window", async () => {
    const invalidImage = { url: "https://unverified.test/image.png" };
    const chunks = [
      '{"root":{"title":"System design","note":"first',
      ' second',
      ' final","image":' + JSON.stringify(invalidImage) + ',"citations":[{"id":"fabricated","sourceName":"Invented","sourceKind":"web","url":"https://unverified.test/source"}]},"summary":"Complete"}',
    ];
    const { events } = await consume(chunks, 180);
    const patches = events.filter(({ event }) => event === "map_patch");
    expect(patches.length).toBeGreaterThanOrEqual(3);
    const final = finalMap(events) as { root: { note: string; image?: unknown; citations?: unknown[] } };
    expect(final.root.note).toBe("first second final");
    expect(final.root.image).toBeUndefined();
    expect(final.root.citations ?? []).toEqual([]);
    expect(events.at(-1)).toMatchObject({ event: "done", data: { summary: "Complete" } });
  });
});
