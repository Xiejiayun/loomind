import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

/** A single deadline queue for one scene; pausing never restarts a deadline. */
export class PlaybackClock {
  private elapsed = 0;
  private lastDelivered = 0;
  private startedAt: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly milestones: readonly number[], private readonly onTime: (elapsed: number) => void) {}

  private time() {
    return this.elapsed + (this.startedAt === undefined ? 0 : performance.now() - this.startedAt);
  }

  resume() {
    if (this.startedAt !== undefined) return;
    this.startedAt = performance.now();
    this.schedule();
  }

  pause() {
    this.elapsed = this.time();
    this.startedAt = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule() {
    // Pausing can cross a deadline before its queued timer has delivered the time.
    const next = this.milestones.find((time) => time > this.lastDelivered);
    if (next === undefined) { this.startedAt = undefined; return; }
    this.timer = setTimeout(() => {
      this.elapsed = Math.max(next, this.time());
      this.startedAt = performance.now();
      this.lastDelivered = this.elapsed;
      this.onTime(this.elapsed);
      this.schedule();
    }, Math.max(0, next - this.time()));
  }
}

export function usePlaybackTime(key: string, milestones: readonly number[], playing: boolean) {
  const [value, setValue] = useState<{ key: string; elapsed: number }>();
  const clock = useMemo(() => new PlaybackClock(milestones, (elapsed) => setValue({ key, elapsed })), [key, milestones]);
  useLayoutEffect(() => {
    if (playing) clock.resume();
    else clock.pause();
    return () => clock.pause();
  }, [clock, playing]);
  return value?.key === key ? value.elapsed : 0;
}

export function useReducedMotion() {
  const [reduced, setReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

export function usePageVisible() {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** CSS transitions need the Web Animations API as well as animation-play-state. */
export function usePauseAnimations(root: RefObject<HTMLElement | null>, playing: boolean, sceneKey: string) {
  const paused = useRef(new Set<Animation>());
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const current = () => element.getAnimations({ subtree: true });
    if (playing) {
      const live = new Set(current());
      for (const animation of paused.current) if (live.has(animation) && animation.playState === "paused") animation.play();
      paused.current.clear();
      return;
    }
    const freeze = () => {
      const live = new Set(current());
      for (const animation of paused.current) if (!live.has(animation)) paused.current.delete(animation);
      for (const animation of live) {
        if (animation.playState === "finished" || animation.playState === "idle") continue;
        animation.pause();
        paused.current.add(animation);
      }
    };
    freeze();
    // A manual scene/layout selection can create new transitions while paused.
    const observer = new MutationObserver(freeze);
    observer.observe(element, { attributes: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [root, playing, sceneKey]);
}
