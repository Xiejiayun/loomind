import { VOICE_SAMPLE_RATE } from "../src/voice-audio.js";

const CHUNK_BYTES = VOICE_SAMPLE_RATE * 2 * 0.08;
const MAX_TRANSCRIPT_CHARS = 64_000;

/** Replay a validated recording through Flux's live audio protocol. */
export async function transcribeFlux(pcm: Uint8Array, apiKey: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const url = new URL("https://api.deepgram.com/v2/listen");
  url.search = new URLSearchParams({
    model: "flux-general-multi", eot_threshold: "0.7", eot_timeout_ms: "5000",
    encoding: "linear16", sample_rate: String(VOICE_SAMPLE_RATE),
  }).toString();
  const response = await fetch(url.toString(), {
    headers: { Upgrade: "websocket", Authorization: `Token ${apiKey}` }, signal, redirect: "manual",
  });
  if (response.status !== 101 || !response.webSocket) {
    await response.body?.cancel();
    throw new Error("Deepgram connection unavailable");
  }
  const socket = response.webSocket;

  return new Promise<string>((resolve, reject) => {
    const turns = new Map<number, string>();
    let transcriptChars = 0;
    let offset = 0;
    let connected = false;
    let closing = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", onClose);
      socket.removeEventListener("error", onError);
      if (socket.readyState === WebSocket.OPEN) {
        try { socket.close(1000); }
        catch { error ??= new Error("Deepgram connection cleanup failed"); }
      }
      if (error) reject(error);
      else resolve([...turns].sort(([a], [b]) => a - b).map(([, text]) => text).join(" ").replace(/\s+/gu, " ").trim());
    }

    function onError() { finish(new Error("Deepgram transcription failed")); }
    function onAbort() { finish(new Error("Deepgram transcription aborted")); }
    function sendNext() {
      if (settled) return;
      if (signal.aborted) { onAbort(); return; }
      try {
        if (offset === pcm.length) {
          closing = true;
          socket.send(JSON.stringify({ type: "CloseStream" }));
          return;
        }
        const chunk = pcm.subarray(offset, offset + CHUNK_BYTES);
        socket.send(chunk);
        if (settled) return;
        offset += chunk.byteLength;
        // Flux expects live audio: pace 80 ms packets, including a shorter final packet.
        timer = setTimeout(sendNext, chunk.byteLength / (VOICE_SAMPLE_RATE * 2) * 1000);
      } catch { onError(); }
    }

    function onMessage(event: MessageEvent) {
      if (settled) return;
      try {
        if (typeof event.data !== "string" || event.data.length > 256_000) throw new Error("Invalid event");
        const data: unknown = JSON.parse(event.data);
        if (!data || typeof data !== "object" || !("type" in data)) throw new Error("Invalid event");
        if (data.type === "Error") { onError(); return; }
        if (data.type === "Connected") {
          if (connected) throw new Error("Duplicate connection event");
          connected = true;
          sendNext();
        } else if (data.type === "TurnInfo") {
          if (!connected || !("turn_index" in data) || typeof data.turn_index !== "number" ||
              !Number.isSafeInteger(data.turn_index) || data.turn_index < 0 || data.turn_index > 1024 ||
              !("transcript" in data) || typeof data.transcript !== "string") throw new Error("Invalid turn");
          // Each event contains the whole turn, including revisions after EagerEndOfTurn.
          transcriptChars += data.transcript.length - (turns.get(data.turn_index)?.length ?? 0);
          if (transcriptChars > MAX_TRANSCRIPT_CHARS) throw new Error("Transcript too large");
          turns.set(data.turn_index, data.transcript);
        }
      } catch { onError(); }
    }

    function onClose(event: CloseEvent) {
      // CloseStream flushes a final Update, not EndOfTurn. Deepgram may omit the close code (1005).
      // https://developers.deepgram.com/docs/flux/close-stream
      if (closing && event.wasClean && (event.code === 1000 || event.code === 1005)) finish();
      else onError();
    }

    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", onClose);
    socket.addEventListener("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    try { socket.accept(); } catch { onError(); }
    if (signal.aborted) onAbort();
  });
}
