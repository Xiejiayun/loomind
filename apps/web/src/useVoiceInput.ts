import { useEffect, useRef, useState } from "react";
import { encodeVoiceWav, VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE, VOICE_TRANSCRIBE_TIMEOUT_MS } from "./voice-audio.js";

type Phase = "idle" | "permission" | "recording" | "ready" | "transcribing" | "review";
type Problem = "unsupported" | "denied" | "captureError" | "size" | "signin" | "limit" | "noSpeech" | "unavailable";
interface Capture {
  controller: AbortController;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  clip?: Blob;
  timer?: number;
  sending?: boolean;
}

function release(capture: Capture) {
  window.clearTimeout(capture.timer);
  capture.controller.abort();
  if (capture.recorder) {
    capture.recorder.ondataavailable = capture.recorder.onstop = capture.recorder.onerror = null;
    if (capture.recorder.state !== "inactive") capture.recorder.stop();
  }
  capture.stream?.getTracks().forEach(track => track.stop());
}

export function useVoiceInput(onText: (text: string) => void) {
  const current = useRef<Capture | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState<Problem>();

  useEffect(() => {
    const dispose = () => { if (current.current) release(current.current); current.current = null; };
    const onPageHide = () => { dispose(); setPhase("idle"); };
    window.addEventListener("pagehide", onPageHide);
    return () => { window.removeEventListener("pagehide", onPageHide); dispose(); };
  }, []);

  function finish(capture: Capture, issue?: Problem, next: Phase = "idle") {
    if (current.current !== capture) return;
    current.current = null;
    release(capture);
    setProblem(issue);
    setPhase(next);
  }

  async function upload(capture: Capture, clip: Blob) {
    const { signal } = capture.controller;
    let wav: Uint8Array<ArrayBuffer>;
    try {
      const decoder = new OfflineAudioContext(1, 1, VOICE_SAMPLE_RATE);
      const audio = await decoder.decodeAudioData(await clip.arrayBuffer());
      if (audio.duration > VOICE_MAX_SECONDS + 1) return finish(capture, "size");
      wav = encodeVoiceWav(audio.getChannelData(0).subarray(0, VOICE_MAX_SECONDS * VOICE_SAMPLE_RATE));
    } catch { return finish(capture, "captureError"); }
    if (signal.aborted) return;
    capture.timer = window.setTimeout(() => finish(capture, "unavailable"), VOICE_TRANSCRIBE_TIMEOUT_MS + 10_000);
    try {
      const response = await fetch("/api/ai/transcribe", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "audio/wav" }, body: wav, signal,
      });
      if (!response.ok) {
        const issues: Partial<Record<number, Problem>> = { 400: "captureError", 401: "signin", 413: "size", 415: "captureError", 422: "noSpeech", 429: "limit" };
        return finish(capture, issues[response.status] ?? "unavailable");
      }
      const result: { text?: unknown } = await response.json();
      if (signal.aborted) return;
      if (typeof result.text !== "string") return finish(capture, "unavailable");
      const text = result.text.replace(/\s+/gu, " ").trim();
      if (!text) return finish(capture, "noSpeech");
      onText(text);
      finish(capture, undefined, "review");
    } catch { finish(capture, "unavailable"); }
  }

  async function start() {
    if (current.current) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" || typeof OfflineAudioContext === "undefined") {
      setProblem("unsupported"); return;
    }
    const capture: Capture = { controller: new AbortController() };
    current.current = capture;
    setProblem(undefined); setPhase("permission");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (capture.controller.signal.aborted) { stream.getTracks().forEach(track => track.stop()); return; }
      capture.stream = stream;
      const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64_000 });
      capture.recorder = recorder;
      const chunks: Blob[] = [];
      let size = 0;
      recorder.ondataavailable = ({ data }) => {
        size += data.size;
        if (size > 4 * 1024 * 1024) return finish(capture, "size");
        if (data.size) chunks.push(data);
      };
      recorder.onerror = () => finish(capture, "captureError");
      recorder.onstop = () => {
        window.clearTimeout(capture.timer);
        stream.getTracks().forEach(track => track.stop());
        if (current.current !== capture) return;
        if (!size) return finish(capture, "captureError");
        capture.clip = new Blob(chunks, { type: recorder.mimeType });
        if (capture.sending) void upload(capture, capture.clip);
        else setPhase("ready");
      };
      recorder.start(1000);
      setPhase("recording");
      capture.timer = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, VOICE_MAX_SECONDS * 1000);
    } catch (reason) {
      finish(capture, reason instanceof DOMException && reason.name === "NotAllowedError" ? "denied" : "captureError");
    }
  }

  function transcribe() {
    const capture = current.current;
    if (!capture?.recorder || capture.sending) return;
    capture.sending = true; setPhase("transcribing");
    if (capture.clip) void upload(capture, capture.clip);
    else if (capture.recorder.state === "recording") capture.recorder.stop();
  }

  return { phase, problem, active: phase !== "idle" && phase !== "review", start, transcribe,
    cancel: () => { if (current.current) finish(current.current); } };
}
