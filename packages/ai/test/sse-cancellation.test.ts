import { describe, expect, it, vi } from "vitest";
import { createHttpAiTransport, parseSseStream } from "../src/sse-transport.js";

describe("SSE cancellation at the client boundary", () => {
  it("reports ABORTED when cancellation resolves a pending read as done", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const controller = new AbortController();
    const frames = parseSseStream(body, controller.signal);
    const pending = frames.next();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("does not deliver buffered commands after the client stops", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: message_delta\ndata: {"delta":"Thinking"}\n\nevent: commands\ndata: {"ops":[]}\n\n'));
      },
      cancel,
    });
    const controller = new AbortController();
    const frames = parseSseStream(body, controller.signal);
    expect((await frames.next()).value).toEqual({ event: "message_delta", data: { delta: "Thinking" } });
    controller.abort();
    await expect(frames.next()).rejects.toMatchObject({ code: "ABORTED" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("cancels and unlocks a stream when its consumer stops before EOF", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('event: message_delta\ndata: {"delta":"Thinking"}\n\n')); }, cancel,
    });
    const frames = parseSseStream(body);
    await frames.next();
    await frames.return(undefined);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it.each(["UPSTREAM_TIMEOUT", "INVALID_OUTPUT"])("retains the Worker's %s error code and closes its body", async (code) => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(`event: error\ndata: ${JSON.stringify({ code, message: "Fixture failure" })}\n\n`)); }, cancel,
    });
    const transport = createHttpAiTransport("/fixture", async () => new Response(body));
    const frames = transport.stream({ tier: "free", intent: "chat", prompt: "Explain", locale: "en" })[Symbol.asyncIterator]();
    await expect(frames.next()).rejects.toMatchObject({ code, message: "Fixture failure" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });
});
