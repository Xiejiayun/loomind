import { expect, test, type Page, type Route } from "@playwright/test";
import { isVoiceWav } from "../src/voice-audio.js";
import { useLocalFixtures } from "./fixtures.js";

declare global {
  interface Window { loomindVoiceFixture?: { audio: Pick<AudioContext, "currentTime">; track: Pick<MediaStreamTrack, "readyState">; native: boolean } }
}

async function syntheticMicrophone(page: Page, deny = false) {
  await page.addInitScript((denied) => {
    if (typeof AudioContext === "undefined" || typeof MediaRecorder === "undefined" || !navigator.mediaDevices) {
      const frames = new Float32Array(4000).fill(0.25);
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => {
        if (denied) throw new DOMException("fixture", "NotAllowedError");
        const track = { readyState: "live" as MediaStreamTrackState, stop() { this.readyState = "ended"; } };
        window.loomindVoiceFixture = { audio: { currentTime: 1 }, track, native: false };
        return { getTracks: () => [track] };
      } } });
      Object.defineProperty(window, "MediaRecorder", { value: class FixtureRecorder {
        state = "inactive"; mimeType = "audio/x-test-float32";
        ondataavailable?: (event: { data: Blob }) => void; onstop?: () => void;
        start() { this.state = "recording"; }
        stop() { this.state = "inactive"; queueMicrotask(() => { this.ondataavailable?.({ data: new Blob([frames.buffer]) }); this.onstop?.(); }); }
      } });
      Object.defineProperty(window, "OfflineAudioContext", { value: class FixtureDecoder {
        async decodeAudioData(bytes: ArrayBuffer) { return { duration: frames.length / 16000, getChannelData: () => new Float32Array(bytes) }; }
      } });
      return;
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      if (denied) throw new DOMException("fixture", "NotAllowedError");
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      const destination = context.createMediaStreamDestination();
      oscillator.connect(destination); oscillator.start();
      await context.resume();
      window.loomindVoiceFixture = { audio: context, track: destination.stream.getAudioTracks()[0], native: true };
      return destination.stream;
    } });
  }, deny);
}

test("transcribes fixture audio only on request, and generates only from the edited text", async ({ page, browserName }) => {
  await useLocalFixtures(page, true);
  await syntheticMicrophone(page);
  const sentence = "Divide my study plan into math, reading, and review. ".repeat(7).trim();
  const transcript = `${sentence}\nThen list the goals for each week.`;
  const recordings: Buffer[] = [];
  const prompts: unknown[] = [];
  await page.route("**/api/ai/transcribe", route => {
    recordings.push(route.request().postDataBuffer()!);
    return route.fulfill({ json: { text: transcript } });
  });
  await page.route("**/api/ai/stream", route => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({ contentType: "text/event-stream", body: 'event: done\ndata: {"summary":"Voice test fixture","appliedCount":0}\n\n' });
  });
  await page.goto("/app");
  const prompt = page.locator("#lm-home-prompt");
  const mic = page.getByRole("button", { name: "Voice input" });
  const start = page.getByRole("button", { name: "Start", exact: true });
  await prompt.fill("原来的想法：");
  await mic.click();
  await expect(page.getByRole("button", { name: "Transcribe", exact: true })).toBeVisible();
  await expect(page.getByText(/Only Transcribe sends audio to Deepgram/)).toBeVisible();
  await expect(page.getByText(/Chinese is not supported/)).toBeVisible();
  await expect(start).toBeDisabled();
  await prompt.press("Control+Enter");
  await expect.poll(() => page.evaluate(() => window.loomindVoiceFixture?.audio.currentTime ?? 0)).toBeGreaterThan(0.6);
  if (browserName === "chromium") expect(await page.evaluate(() => window.loomindVoiceFixture?.native)).toBe(true);
  expect(recordings).toHaveLength(0);
  await page.getByRole("button", { name: "Transcribe", exact: true }).click();
  const draft = `原来的想法： ${sentence} Then list the goals for each week.`;
  await expect(prompt).toHaveValue(draft);
  expect(recordings).toHaveLength(1); expect(isVoiceWav(recordings[0])).toBe(true);
  await expect.poll(() => page.evaluate(() => window.loomindVoiceFixture?.track.readyState)).toBe("ended");
  expect(prompts).toEqual([]);
  const edited = `${draft} 改成四周。`;
  await prompt.fill(edited); await start.click();
  await expect.poll(() => prompts).toEqual([expect.objectContaining({ intent: "generate_map", prompt: edited })]);
});

test("canceling a recording sends nothing and keeps the original idea", async ({ page }) => {
  await useLocalFixtures(page, true); await syntheticMicrophone(page);
  const requests: string[] = [];
  page.on("request", request => { if (/\/api\/ai\/(transcribe|stream)$/.test(request.url())) requests.push(request.url()); });
  await page.goto("/app");
  const prompt = page.locator("#lm-home-prompt");
  await prompt.fill("Keep this"); await page.getByRole("button", { name: "Voice input" }).click();
  await expect(page.getByRole("button", { name: "Transcribe", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(prompt).toHaveValue("Keep this"); await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => window.loomindVoiceFixture?.track.readyState)).toBe("ended");
  expect(requests).toEqual([]);
});

test("waits long enough for a full-length Flux stream before adding its text", async ({ page }) => {
  await useLocalFixtures(page, true); await syntheticMicrophone(page);
  let pending: Route | undefined;
  await page.route("**/api/ai/transcribe", route => { pending = route; });
  await page.clock.install(); await page.goto("/app");
  await page.getByRole("button", { name: "Voice input" }).click();
  await expect(page.getByRole("button", { name: "Transcribe", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.loomindVoiceFixture?.audio.currentTime ?? 0)).toBeGreaterThan(0.6);
  await page.getByRole("button", { name: "Transcribe", exact: true }).click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  // A 60-second clip must not hit the former 55-second browser deadline.
  await page.clock.fastForward(61_000);
  await expect(page.getByRole("status").filter({ hasText: "Transcribing" })).toBeVisible();
  await pending!.fulfill({ json: { text: "Plan one book each week." } });
  await expect(page.locator("#lm-home-prompt")).toHaveValue("Plan one book each week.");
});

test("microphone permission denial leaves typing available", async ({ page }) => {
  await useLocalFixtures(page, true);
  await syntheticMicrophone(page, true);
  await page.goto("/app"); await page.getByRole("button", { name: "Voice input" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Microphone permission denied" })).toBeVisible();
  await page.locator("#lm-home-prompt").fill("Type instead");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
});

test("the recording limit stops the microphone without uploading; a quota error preserves the draft", async ({ page }) => {
  await useLocalFixtures(page, true); await syntheticMicrophone(page);
  let uploads = 0;
  await page.route("**/api/ai/transcribe", route => { uploads++; return route.fulfill({ status: 429, json: { error: "limit" } }); });
  await page.clock.install(); await page.goto("/app");
  const prompt = page.locator("#lm-home-prompt");
  await prompt.fill("Keep my draft"); await page.getByRole("button", { name: "Voice input" }).click();
  await expect(page.getByRole("button", { name: "Transcribe", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.loomindVoiceFixture?.audio.currentTime ?? 0)).toBeGreaterThan(0.6);
  await page.clock.fastForward(60_100);
  await expect(page.getByText(/Recording stopped\. Nothing has been uploaded/)).toBeVisible();
  expect(await page.evaluate(() => window.loomindVoiceFixture?.track.readyState)).toBe("ended");
  expect(uploads).toBe(0);
  await page.getByRole("button", { name: "Transcribe", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "voice allowance" })).toBeVisible();
  expect(uploads).toBe(1); await expect(prompt).toHaveValue("Keep my draft");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
});

test("a browser without microphone APIs offers typed input without sending audio", async ({ page }) => {
  await useLocalFixtures(page, true);
  await page.addInitScript(() => Object.defineProperty(navigator, "mediaDevices", { value: undefined }));
  const requests: string[] = [];
  page.on("request", request => { if (request.url().endsWith("/api/ai/transcribe")) requests.push(request.url()); });
  await page.goto("/app"); await page.getByRole("button", { name: "Voice input" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Recording is unavailable here" })).toBeVisible();
  await page.locator("#lm-home-prompt").fill("Type instead");
  await expect(page.getByRole("button", { name: "Start", exact: true })).toBeEnabled();
  expect(requests).toEqual([]);
});
