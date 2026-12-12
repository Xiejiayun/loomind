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
});
