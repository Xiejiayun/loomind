import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaybackClock } from "../src/showcase-playback.js";

afterEach(() => vi.useRealTimers());

describe("showcase playback clock", () => {
  it("pauses at a partial deadline and resumes only the remaining time", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const tick = vi.fn(), clock = new PlaybackClock([100, 250, 600], tick);
    clock.resume();
    vi.advanceTimersByTime(150);
    expect(tick.mock.calls).toEqual([[100]]);
    clock.pause();
    vi.advanceTimersByTime(10_000);
    expect(tick).toHaveBeenCalledTimes(1);
    clock.resume(); clock.resume();
    vi.advanceTimersByTime(99);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenLastCalledWith(250);
    clock.pause(); clock.pause();
    vi.advanceTimersByTime(1000);
    clock.resume();
    vi.advanceTimersByTime(350);
    expect(tick.mock.calls).toEqual([[100], [250], [600]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps one timer and cancels all old deadlines when a scene is replaced", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const previous = vi.fn(), next = vi.fn();
    const first = new PlaybackClock([20, 40, 60, 1000], previous);
    first.resume();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(50);
    first.pause();
    const replacement = new PlaybackClock([100, 1000], next);
    replacement.resume();
    vi.advanceTimersByTime(100);
    expect(previous.mock.calls).toEqual([[20], [40]]);
    expect(next.mock.calls).toEqual([[100]]);
    expect(vi.getTimerCount()).toBe(1);
    replacement.pause();
    expect(vi.getTimerCount()).toBe(0);
  });
});
