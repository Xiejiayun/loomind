import { afterEach, describe, expect, it, vi } from "vitest";
import { createAiMessageBuffer } from "../src/chrome/ai-message-buffer.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mockFrames() {
  vi.useFakeTimers();
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  return {
    callbacks,
    paint() {
      const current = [...callbacks.values()];
      callbacks.clear();
      for (const callback of current) callback(0);
    },
  };
}

describe("AI message frame buffer", () => {
  it("publishes a burst once while preserving every delta and their order across frames", () => {
    const frames = mockFrames();
    const publish = vi.fn();
    const buffer = createAiMessageBuffer(publish);
    const deltas = Array.from({ length: 1000 }, (_, index) => `${index} 中文\n`);
    for (const delta of deltas) buffer.append(delta);
    expect(publish).not.toHaveBeenCalled();
    expect(frames.callbacks.size).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    frames.paint();
    expect(publish).toHaveBeenCalledExactlyOnceWith(deltas.join(""));
    expect(vi.getTimerCount()).toBe(0);

    // Even surrogate pairs split across transport events are retained exactly.
    buffer.append("\ud83c");
    buffer.append("\udf31");
    frames.paint();
    expect(publish).toHaveBeenLastCalledWith(`${deltas.join("")}🌱`);
    expect(publish).toHaveBeenCalledTimes(2);
    buffer.dispose();
  });

  it("publishes in a background tab with suspended animation frames and releases both schedules", () => {
    const frames = mockFrames();
    const publish = vi.fn();
    const buffer = createAiMessageBuffer(publish);
    buffer.append("background");
    vi.advanceTimersByTime(99);
    expect(publish).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(publish).toHaveBeenCalledExactlyOnceWith("background");
    expect(frames.callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    frames.paint();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("cannot publish stale text after a terminal state, cancellation or unmount", () => {
    const frames = mockFrames();
    const publish = vi.fn();
    const buffer = createAiMessageBuffer(publish);
    buffer.append("preview");
    frames.paint();
    buffer.append(" must not overwrite the terminal message");
    const staleFrame = [...frames.callbacks.values()][0];
    buffer.dispose();
    buffer.dispose();
    buffer.append("late event");
    staleFrame(0);
    frames.paint();
    vi.runAllTimers();
    expect(publish).toHaveBeenCalledExactlyOnceWith("preview");
    expect(frames.callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not schedule work for empty deltas", () => {
    const frames = mockFrames();
    const buffer = createAiMessageBuffer(vi.fn());
    buffer.append("");
    expect(frames.callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
