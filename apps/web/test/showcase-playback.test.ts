import { afterEach, describe, expect, it, vi } from "vitest";
import { PlaybackClock } from "../src/showcase-playback.js";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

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
    clock.resume();
    vi.advanceTimersByTime(1000);
    expect(tick.mock.calls).toEqual([[100], [250], [600]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["middle", 100, 251],
    ["final", 250, 601],
  ] as const)("delivers a queued %s deadline after pausing past it", (_kind, deliveredAt, pausedAt) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const tick = vi.fn(), clock = new PlaybackClock([100, 250, 600], tick);
    clock.resume();
    now = 100;
    vi.advanceTimersByTime(100);
    if (deliveredAt === 250) {
      now = 250;
      vi.advanceTimersByTime(150);
    }
    const beforePause = deliveredAt === 100 ? [[100]] : [[100], [250]];
    // Visibility or input can pause after a deadline while its timer task is still queued.
    // Advance the monotonic clock independently, without dispatching that timer.
    now = pausedAt;
    clock.pause();
    now += 10_000;
    vi.advanceTimersByTime(10_000);
    expect(tick.mock.calls).toEqual(beforePause);
    expect(vi.getTimerCount()).toBe(0);
    clock.resume(); clock.resume();
    vi.advanceTimersByTime(0);
    expect(tick.mock.calls).toEqual([...beforePause, [pausedAt]]);
    if (pausedAt < 600) {
      expect(vi.getTimerCount()).toBe(1);
      now += 600 - pausedAt;
      vi.advanceTimersByTime(600 - pausedAt);
      expect(tick).toHaveBeenLastCalledWith(600);
    }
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
