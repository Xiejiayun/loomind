import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transcribeFlux } from "../worker/deepgram-flux.js";
import { FluxSocketFixture, fluxUpgrade } from "./fixtures/deepgram.js";

const key = "fixture-deepgram-secret";
let socket: FluxSocketFixture;
let fetchFixture: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  socket = new FluxSocketFixture();
  fetchFixture = vi.fn(async () => fluxUpgrade(socket));
  vi.stubGlobal("fetch", fetchFixture);
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Deepgram Flux protocol (explicit socket fixture)", () => {
  it("waits for Connected and paces an entire 60-second recording in 80 ms PCM packets", async () => {
    socket.autoConnect = false;
    const pcm = new Uint8Array(60 * 16_000 * 2).fill(17);
    const controller = new AbortController();
    const result = transcribeFlux(pcm, key, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.accepted).toBe(true);
    expect(socket.sent).toEqual([]);
    socket.message({ type: "Connected", request_id: "fixture", sequence_id: 0 });
    vi.advanceTimersByTime(60_000);
    await expect(result).resolves.toBe("Plan a reading schedule.");
    const packets = socket.sent.filter((packet): packet is { data: Uint8Array; at: number } => typeof packet.data !== "string");
    expect(packets).toHaveLength(750);
    expect(packets.every(packet => packet.data.length === 2560)).toBe(true);
    expect(Buffer.concat(packets.map(packet => packet.data)).equals(Buffer.from(pcm))).toBe(true);
    expect(packets.slice(1).every((packet, index) => packet.at - packets[index].at >= 80)).toBe(true);
    expect(socket.sent.at(-1)?.data).toBe(JSON.stringify({ type: "CloseStream" }));
    expect(vi.getTimerCount()).toBe(0);
    const [url, init] = fetchFixture.mock.calls[0];
    expect(String(url)).not.toContain(key);
    expect(init).toMatchObject({ redirect: "manual", signal: controller.signal });
    expect(new Headers(init.headers).get("Authorization")).toBe(`Token ${key}`);
  });

  it("replaces each turn snapshot and waits for the flushed final Update after CloseStream", async () => {
    socket.autoClose = false;
    const result = transcribeFlux(new Uint8Array(5120), key, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    socket.message({ type: "TurnInfo", event: "StartOfTurn", turn_index: 0, transcript: "" });
    socket.message({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: "Plan" });
    socket.message({ type: "TurnInfo", event: "EndOfTurn", turn_index: 0, transcript: "Plan a reading schedule." });
    socket.message({ type: "TurnInfo", event: "EndOfTurn", turn_index: 0, transcript: "Plan a reading schedule." });
    socket.message({ type: "TurnInfo", event: "StartOfTurn", turn_index: 1, transcript: "" });
    socket.message({ type: "TurnInfo", event: "EagerEndOfTurn", turn_index: 1, transcript: "Read one" });
    socket.message({ type: "TurnInfo", event: "TurnResumed", turn_index: 1, transcript: "Read one book" });
    await vi.advanceTimersByTimeAsync(160);
    expect(socket.sent.at(-1)?.data).toBe(JSON.stringify({ type: "CloseStream" }));
    socket.message({ type: "TurnInfo", event: "Update", turn_index: 1, transcript: "Read one book\neach week." });
    socket.serverClose(1005, true);
    await expect(result).resolves.toBe("Plan a reading schedule. Read one book each week.");
    expect(socket.closeCalls).toBe(0);
  });

  it.each([1000, 1005])("accepts a clean %s close only after all audio and CloseStream", async code => {
    socket.autoClose = false;
    const result = transcribeFlux(new Uint8Array(32), key, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(80);
    socket.message({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: "Finished." });
    socket.serverClose(code, true);
    await expect(result).resolves.toBe("Finished.");
  });

  it.each([
    { code: 1006, wasClean: false },
    { code: 1011, wasClean: true },
    { code: 1000, wasClean: false },
  ])("rejects abnormal closure $code instead of returning partial text", async ({ code, wasClean }) => {
    socket.autoClose = false;
    const result = transcribeFlux(new Uint8Array(32), key, new AbortController().signal);
    const rejected = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(80);
    socket.message({ type: "TurnInfo", event: "Update", turn_index: 0, transcript: "Only part" });
    socket.serverClose(code, wasClean);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a premature clean close and stops the pending audio timer", async () => {
    const result = transcribeFlux(new Uint8Array(32_000), key, new AbortController().signal);
    const rejected = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    socket.serverClose(1000, true);
    await rejected;
    const packets = socket.sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent).toHaveLength(packets);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["malformed", "provider", "transport"])("rejects %s errors and releases the socket", async failure => {
    const result = transcribeFlux(new Uint8Array(32_000), key, new AbortController().signal);
    const rejected = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    if (failure === "malformed") socket.rawMessage("{broken");
    else if (failure === "provider") socket.message({ type: "Error", code: "fixture", description: "private upstream details" });
    else socket.error();
    await rejected;
    expect(socket.closeCalls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["connection", "audio", "flush"])("cancels during %s without sending more audio or using a partial transcript", async phase => {
    socket.autoConnect = phase !== "connection";
    socket.autoClose = false;
    const controller = new AbortController();
    const result = transcribeFlux(new Uint8Array(5120), key, controller.signal);
    const rejected = expect(result).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(phase === "flush" ? 160 : 0);
    controller.abort();
    await rejected;
    const sent = socket.sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.sent).toHaveLength(sent);
    expect(socket.closeCalls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start a request when already canceled", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(transcribeFlux(new Uint8Array(32), key, controller.signal)).rejects.toThrow();
    expect(fetchFixture).not.toHaveBeenCalled();
  });

  it.each([401, 302])("rejects HTTP %s instead of following a redirect or exposing an upstream response", async status => {
    fetchFixture.mockResolvedValueOnce(new Response("private upstream details", { status, headers: { Location: "https://untrusted.invalid" } }));
    await expect(transcribeFlux(new Uint8Array(32), key, new AbortController().signal)).rejects.toThrow();
    expect(socket.accepted).toBe(false);
    expect(fetchFixture).toHaveBeenCalledTimes(1);
  });
});
