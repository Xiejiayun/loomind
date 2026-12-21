import { expect, test, type Locator, type Page } from "@playwright/test";
import { openBlankEditor, useLocalFixtures } from "./fixtures.js";

async function openDemo(page: Page) {
  await useLocalFixtures(page);
  const time = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: time.getTime() - 1_000 });
  await page.clock.pauseAt(time);
  await page.goto("/");
  await expect(page.locator(".lm-showcase")).toBeVisible();
  await expect(page.locator(".lm-showcase-placeholder, .lm-feat-visual-placeholder")).toHaveCount(0);
}

async function animationState(showcase: Locator) {
  return showcase.evaluate(async (element) => {
    const animations = element.getAnimations({ subtree: true })
      .filter((animation) => animation.playState !== "finished" && animation.playState !== "idle");
    await Promise.all(animations.map((animation) => animation.ready));
    return animations.map((animation) => ({ time: animation.currentTime, state: animation.playState }));
  });
}

async function visualState(showcase: Locator) {
  return showcase.evaluate((element) => [...element.querySelectorAll(".lm-showcase-stage *, .lm-showcase-tab-progress")].map((node) => {
    const style = getComputedStyle(node);
    return [style.opacity, style.transform, style.left, style.top, style.width, style.height,
      style.strokeDashoffset, style.strokeWidth, style.backgroundColor];
  }));
}

for (const [index, scene, duration, pauseAt, next] of [
  [0, "weave", 9200, 2700, "dialogue"], [1, "dialogue", 8800, 1700, "morph"], [2, "morph", 10200, 2400, "weave"],
] as const) {
  test(`${scene} pauses all scene changes and resumes with its remaining duration`, async ({ page }) => {
    if (index === 0) await page.setViewportSize({ width: 1440, height: 900 });
    await openDemo(page);
    const showcase = page.locator(".lm-showcase"), stage = showcase.locator(".lm-showcase-stage");
    await showcase.getByRole("tab").nth(index).click();
    await page.clock.runFor(pauseAt);
    await showcase.getByRole("button", { name: "Pause demo" }).click();
    await expect(showcase).toHaveAttribute("data-playing", "false");
    const markup = await stage.innerHTML(), animations = await animationState(showcase);
    expect(animations.every((animation) => animation.state === "paused")).toBe(true);
    const visual = await visualState(showcase);
    await page.clock.runFor(5000);
    expect(await stage.innerHTML()).toBe(markup);
    expect(await visualState(showcase)).toEqual(visual);
    expect((await animationState(showcase)).every((animation) => animation.state === "paused")).toBe(true);
    await expect(showcase).toHaveAttribute("data-scene", scene);
    await showcase.getByRole("button", { name: "Resume demo" }).click();
    await page.clock.runFor(duration - pauseAt - 1);
    await expect(showcase).toHaveAttribute("data-scene", scene);
    await page.clock.runFor(1);
    await expect(showcase).toHaveAttribute("data-scene", next);
  });
}

test("replay resets the paused timeline and a manual morph selection resumes cycling", async ({ page }) => {
  await openDemo(page);
  const showcase = page.locator(".lm-showcase");
  await showcase.getByRole("tab").nth(1).click();
  await page.clock.runFor(2000);
  await showcase.getByRole("button", { name: "Pause demo" }).click();
  await showcase.getByRole("button", { name: "Replay scene" }).click();
  await expect(showcase).toHaveAttribute("data-scene-time", "0");
  await page.clock.runFor(5000);
  await expect(showcase).toHaveAttribute("data-scene-time", "0");
  await showcase.getByRole("button", { name: "Resume demo" }).click();
  await page.clock.runFor(849);
  await expect(showcase).toHaveAttribute("data-scene-time", "0");
  await page.clock.runFor(1);
  await expect(showcase).toHaveAttribute("data-scene-time", "850");
  await showcase.getByRole("tab").nth(2).click();
  await page.clock.runFor(2400);
  const choices = showcase.locator(".lm-morph-pill");
  await choices.nth(1).click();
  await expect(showcase).toHaveAttribute("data-playing", "false");
  await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(showcase.locator(".lm-m-morph-card").first()).toHaveCSS("opacity", "1");
  await showcase.getByRole("button", { name: "Resume demo" }).click();
  await page.clock.runFor(100);
  await expect(choices.nth(2)).toHaveAttribute("aria-pressed", "true");
});

test("page visibility pauses the timeline and preserves a user's explicit pause", async ({ page }) => {
  await openDemo(page);
  const showcase = page.locator(".lm-showcase");
  const visibility = (hidden: boolean) => page.evaluate((hidden) => {
    // Explicit visibility fixture: exercise the application event boundary in both engines.
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
  await page.clock.runFor(1000);
  await visibility(true);
  await expect(showcase).toHaveAttribute("data-playing", "false");
  const stage = await showcase.locator(".lm-showcase-stage").innerHTML();
  await page.clock.runFor(20_000);
  expect(await showcase.locator(".lm-showcase-stage").innerHTML()).toBe(stage);
  expect(await page.locator(".lm-feat-visual").evaluateAll((elements) => elements.flatMap((element) =>
    element.getAnimations({ subtree: true }).map((animation) => animation.playState)).every((state) => state === "paused" || state === "finished"))).toBe(true);
  await visibility(false);
  await expect(showcase).toHaveAttribute("data-playing", "true");
  await page.clock.runFor(8200);
  await expect(showcase).toHaveAttribute("data-scene", "dialogue");
  await showcase.getByRole("button", { name: "Pause demo" }).click();
  await visibility(true); await visibility(false);
  await expect(showcase).toHaveAttribute("data-playing", "false");
});

test("resuming a hidden page completes a scene whose final timer was still queued", async ({ page }) => {
  await openDemo(page);
  const showcase = page.locator(".lm-showcase");
  await page.clock.runFor(3800);
  await expect(showcase).toHaveAttribute("data-scene-time", "3800");
  await page.evaluate(() => {
    // Simulate an overdue timer: the clock advances before its queued task can run.
    const now = performance.now.bind(performance);
    Object.defineProperty(performance, "now", { configurable: true, value: () => now() + 5401 });
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(showcase).toHaveAttribute("data-playing", "false");
  await page.clock.runFor(10_000);
  await expect(showcase).toHaveAttribute("data-scene", "weave");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(showcase).toHaveAttribute("data-playing", "true");
  await page.clock.runFor(1);
  await expect(showcase).toHaveAttribute("data-scene", "dialogue");
});

test("reduced motion shows complete static scenes and never starts automatic playback", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openDemo(page);
  const showcase = page.locator(".lm-showcase");
  await expect(showcase).toHaveAttribute("data-playing", "false");
  await expect(showcase).toHaveAttribute("data-scene-time", "9199");
  await page.clock.runFor(30_000);
  await expect(showcase).toHaveAttribute("data-scene", "weave");
  await expect(showcase.locator(".lm-showcase-tab-progress")).toHaveCount(0);
  await showcase.getByRole("tab").nth(2).click();
  await expect(showcase).toHaveAttribute("data-scene-time", "10199");
  expect(await animationState(showcase)).toEqual([]);
  await showcase.getByRole("button", { name: "Resume demo" }).click();
  await expect(showcase).toHaveAttribute("data-scene-time", "0");
  await page.clock.runFor(2500);
  await expect(showcase.locator(".lm-morph-pill").nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(showcase).toHaveAttribute("data-reduced-motion", "false");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(showcase).toHaveAttribute("data-playing", "false");
  expect(await animationState(showcase)).toEqual([]);
});

async function allowsBrowserGesture(element: Locator) {
  return element.evaluate((element) => {
    const event = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "touches", { value: [{ clientX: 1, clientY: 1 }, { clientX: 20, clientY: 20 }] });
    element.dispatchEvent(event);
    const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
    element.dispatchEvent(gesture);
    return !event.defaultPrevented && !gesture.defaultPrevented;
  });
}

test("public pages and forms allow zoom while the canvas owns its pinch and recovers from cancellation", async ({ page }) => {
  await useLocalFixtures(page);
  await page.goto("/");
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewport).not.toMatch(/maximum-scale|user-scalable/);
  expect(await allowsBrowserGesture(page.locator("main"))).toBe(true);
  await page.goto("/login");
  expect(await allowsBrowserGesture(page.locator("main"))).toBe(true);
  await openBlankEditor(page);
  const canvas = page.locator(".mindmap-canvas-viewport");
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveCSS("touch-action", "none");
  const dock = page.getByRole("toolbar", { name: "Canvas quick actions" });
  expect(await allowsBrowserGesture(dock)).toBe(true);
  const pinch = async () => canvas.evaluate((element) => {
    const world = element.querySelector<HTMLElement>(".mindmap-world")!;
    const before = world.style.transform;
    const box = element.getBoundingClientRect(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const dispatch = (name: string, spread: number) => {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: spread ? [
        { identifier: 1, clientX: cx - spread, clientY: cy }, { identifier: 2, clientX: cx + spread, clientY: cy },
      ] : [] });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const startPrevented = dispatch("touchstart", 30), movePrevented = dispatch("touchmove", 50);
    dispatch("touchcancel", 0);
    return { before, after: world.style.transform, startPrevented, movePrevented };
  });
  for (let i = 0; i < 2; i++) {
    const gesture = await pinch();
    expect(gesture.startPrevented && gesture.movePrevented).toBe(true);
    expect(gesture.after).not.toBe(gesture.before);
    await expect(canvas).not.toHaveClass(/is-interacting/);
  }
  await dock.getByTitle("Insert Subtopic (Tab)").tap();
  const editor = page.locator(".ProseMirror[contenteditable=true]");
  await expect(editor).toBeFocused();
  await editor.fill("After pinch cancellation");
  await editor.press("Enter");
  await expect(canvas.getByText("After pinch cancellation", { exact: true }).first()).toBeVisible();
  await page.goto("/app");
  expect(await allowsBrowserGesture(page.locator("#lm-home-prompt"))).toBe(true);
});
