import { afterEach, describe, expect, it, vi } from "vitest";
import { runProOpenAiStream, type StreamEmit, type WorkerAiRequest } from "../worker/ai-providers.js";
import { readSseFrames } from "../worker/sse.js";

const encoder = new TextEncoder();
function stream(chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function frames(chunks: Uint8Array[]) {
  const result = [];
  for await (const frame of readSseFrames(stream(chunks))) result.push(frame);
  return result;
}

const request: WorkerAiRequest = { tier: "pro", intent: "generate_map", prompt: "画导图", targetTopicId: "root", locale: "zh" };
const output = { root: { title: "导图 🌳", children: [{ title: "分支" }] }, summary: "完成" };
function collectedEvents() {
  const events: Array<{ event: string; data: unknown }> = [];
  const emit: StreamEmit = (event, data) => { events.push({ event, data }); };
  return { events, emit };
}
function expectCompleted(events: ReturnType<typeof collectedEvents>["events"]) {
  expect(events).toContainEqual({ event: "map_patch", data: expect.objectContaining({ partial: output }) });
  expect(events).toContainEqual({ event: "done", data: expect.objectContaining({ summary: "完成", appliedCount: 1 }) });
}

afterEach(() => vi.unstubAllGlobals());

describe("SSE network framing", () => {
  it.each(["\n", "\r\n", "\r"])("preserves fields and UTF-8 at every byte split with %j lines", async (eol) => {
    const wire = encoder.encode([
      ": heartbeat", "", "id: ignored", "event: delta", "data: 中文 🌳", "data:  next", "",
      "event: reset-on-blank", "", "data", "", "data: last", "", "",
    ].join(eol));
    const expected = [{ event: "delta", data: "中文 🌳\n next" }, { event: "", data: "" }, { event: "", data: "last" }];
    for (let split = 1; split < wire.length; split++) {
      expect(await frames([wire.slice(0, split), wire.slice(split)])).toEqual(expected);
    }
    expect(await frames(Array.from(wire, (byte) => Uint8Array.of(byte)))).toEqual(expected);
  });

  it("handles mixed line endings and discards an event without a terminating blank line", async () => {
    expect(await frames([encoder.encode("data: first\r\ndata: second\r\ndata: third\n\rdata: unfinished\n")]))
      .toEqual([{ event: "", data: "first\nsecond\nthird" }]);
  });

  it("propagates transport failure and releases its reader", async () => {
    const error = new Error("connection interrupted");
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.error(error); } });
    await expect(readSseFrames(body).next()).rejects.toBe(error);
    expect(body.locked).toBe(false);
  });
});

describe("AI provider SSE integration", () => {
  it.each(["\n", "\r\n"])("delivers the Pro map at every byte split with %j lines", async (eol) => {
    const payload = JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify(output) });
    const wire = encoder.encode(`: ping${eol}${eol}event: response.output_text.delta${eol}data: ${payload}${eol}${eol}data: [DONE]${eol}${eol}`);
    const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "responses" } as Env;
    for (let split = 1; split < wire.length; split++) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(stream([wire.slice(0, split), wire.slice(split)]), {
        headers: { "Content-Type": "text/event-stream" },
      })));
      const { events, emit } = collectedEvents();
      await runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal);
      expectCompleted(events);
    }
  });

  it.each(["responses", "chat"] as const)("delivers Pro %s deltas from byte-sized CRLF chunks", async (mode) => {
    const payload = mode === "responses"
      ? { type: "response.output_text.delta", delta: JSON.stringify(output) }
      : { choices: [{ delta: { content: JSON.stringify(output) } }] };
    const wire = encoder.encode(`: ping\r\n\r\nevent: response.output_text.delta\r\ndata: ${JSON.stringify(payload)}\r\n\r\n`);
    const fetch = vi.fn(async () => new Response(stream(Array.from(wire, (byte) => Uint8Array.of(byte))), {
      headers: { "Content-Type": "text/event-stream" },
    }));
    vi.stubGlobal("fetch", fetch);
    const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: mode } as Env;
    const { events, emit } = collectedEvents();
    await runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal);
    expect(fetch).toHaveBeenCalledOnce();
    expectCompleted(events);
  });

  it("accepts multi-line JSON data and reports a truncated first event as invalid output", async () => {
    const payload = JSON.stringify({ choices: [{ delta: { content: JSON.stringify(output) } }] }, null, 2).split("\n").map((line) => `data: ${line}`).join("\r\n");
    const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "chat" } as Env;
    const { events, emit } = collectedEvents();
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(stream([encoder.encode(`${payload}\r\n\r\n`)]), { headers: { "Content-Type": "text/event-stream" } }))
      .mockResolvedValueOnce(new Response(stream([encoder.encode(`${payload}\r\n`)]), { headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetch);
    await runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal);
    expectCompleted(events);
    const truncated = collectedEvents();
    await expect(runProOpenAiStream(env, { ...request, searchResults: [] }, truncated.emit, new AbortController().signal)).rejects.toThrow("模型未返回有效的导图 JSON 结构。");
    expect(truncated.events.some((event) => event.event === "done")).toBe(false);
  });

  it("rejects Responses response.failed, response.incomplete, Chat finish_reason=length, and truncated unclosed JSON without emitting done", async () => {
    const partialJson = '{"root":{"title":"截断导图","children":[{"title":"分支1"}';

    // 1. Responses SSE emits response.failed after partial delta
    {
      const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "responses" } as Env;
      const wire = encoder.encode(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: partialJson })}\n\n` +
        `event: response.failed\ndata: ${JSON.stringify({ type: "response.failed", response: { error: { message: "upstream failure" } } })}\n\n`,
      );
      vi.stubGlobal("fetch", vi.fn(async () => new Response(stream([wire]), { headers: { "Content-Type": "text/event-stream" } })));
      const { events, emit } = collectedEvents();
      await expect(runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal))
        .rejects.toMatchObject({ code: "UPSTREAM_ERROR" });
      expect(events.some((e) => e.event === "done")).toBe(false);
    }

    // 2. Responses SSE emits response.incomplete (e.g. max_output_tokens)
    {
      const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "responses" } as Env;
      const wire = encoder.encode(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify(output) })}\n\n` +
        `event: response.incomplete\ndata: ${JSON.stringify({ type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } })}\n\n`,
      );
      vi.stubGlobal("fetch", vi.fn(async () => new Response(stream([wire]), { headers: { "Content-Type": "text/event-stream" } })));
      const { events, emit } = collectedEvents();
      await expect(runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal))
        .rejects.toMatchObject({ code: "UPSTREAM_ERROR" });
      expect(events.some((e) => e.event === "done")).toBe(false);
    }

    // 3. Chat Completions SSE hits finish_reason="length"
    {
      const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "chat" } as Env;
      const wire = encoder.encode(
        `data: ${JSON.stringify({ choices: [{ delta: { content: partialJson }, finish_reason: null }] })}\n\n` +
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n` +
        `data: [DONE]\n\n`,
      );
      vi.stubGlobal("fetch", vi.fn(async () => new Response(stream([wire]), { headers: { "Content-Type": "text/event-stream" } })));
      const { events, emit } = collectedEvents();
      await expect(runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal))
        .rejects.toMatchObject({ code: "UPSTREAM_ERROR" });
      expect(events.some((e) => e.event === "done")).toBe(false);
    }

    // 4. Stream terminates mid-JSON without explicit error frame — strict final parse rejects instead of repairing into done
    {
      const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "responses" } as Env;
      const wire = encoder.encode(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: partialJson })}\n\n` +
        `data: [DONE]\n\n`,
      );
      vi.stubGlobal("fetch", vi.fn(async () => new Response(stream([wire]), { headers: { "Content-Type": "text/event-stream" } })));
      const { events, emit } = collectedEvents();
      await expect(runProOpenAiStream(env, { ...request, searchResults: [] }, emit, new AbortController().signal))
        .rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      expect(events.some((e) => e.event === "done")).toBe(false);
    }
  });

  it("propagates honest qualityPassed=false and missingConstraints on the done event when hard constraints are unmet", async () => {
    const env = { PRO_LLM_BASE_URL: "https://model.test/v1", PRO_LLM_API_KEY: "test-fixture", PRO_LLM_API_MODE: "responses" } as Env;
    const wire = encoder.encode(
      `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify(output) })}\n\n` +
      `data: [DONE]\n\n`,
    );
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream([wire]), { headers: { "Content-Type": "text/event-stream" } })));
    const { events, emit } = collectedEvents();
    await runProOpenAiStream(
      env,
      {
        ...request,
        searchResults: [],
        intentSpec: {
          topic: "导图",
          goalSummary: "画导图",
          inputKind: "topic_seed",
          goalArchetype: "system_breakdown",
          recommendedStructure: "mindmap",
          granularity: "standard",
          audienceAndTone: { tone: "analytical" },
          groundingPolicy: "none",
          constraints: { targetBranchCount: 4, mustInclude: ["容灾方案"] },
          ambiguity: { score: 0.1, assumptions: [] },
        },
      },
      emit,
      new AbortController().signal,
    );

    const doneEvent = events.find((e) => e.event === "done");
    expect(doneEvent?.data).toMatchObject({
      qualityRepaired: true,
      qualityPassed: false,
      missingConstraints: expect.arrayContaining(["mustInclude:容灾方案", "branches=4 (got 1)"]),
    });
    expect(events.some((e) => e.event === "step" && (e.data as { id?: string }).id === "quality-guard")).toBe(true);
  });
});
