import { AI_STREAM_LIMITS, outputLimitError, readAiBytes } from "./ai-lifecycle.js";

interface SseFrame {
  event: string;
  data: string;
}

/** Zero-allocation exact UTF-8 byte counter matching TextEncoder semantics (including surrogate pairs). */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Reads SSE lines independently of network chunk and UTF-8 character boundaries. */
export async function* readSseFrames(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal = new AbortController().signal,
  limits: { responseBytes: number; frameBytes: number } = AI_STREAM_LIMITS,
): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder();
  let line = "";
  let frameBytes = 0;
  let skipLf = false;
  let event = "";
  let data: string[] = [];

  function appendLine(part: string) {
    if (!part) return;
    frameBytes += utf8ByteLength(part);
    if (frameBytes > limits.frameBytes) throw outputLimitError();
    line += part;
  }

  function* append(text: string): Generator<SseFrame> {
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (skipLf) {
        skipLf = false;
        if (character === "\n") { start = index + 1; continue; }
      }
      if (character !== "\r" && character !== "\n") continue;
      appendLine(text.slice(start, index));
      start = index + 1;
      skipLf = character === "\r";

      if (line === "") {
        frameBytes = 0;
        if (data.length) {
          signal.throwIfAborted();
          yield { event, data: data.join("\n") };
        }
        event = "";
        data = [];
      } else {
        frameBytes += 1;
        if (frameBytes > limits.frameBytes) throw outputLimitError();
        if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          let value = colon < 0 ? "" : line.slice(colon + 1);
          if (value.startsWith(" ")) value = value.slice(1);
          if (field === "event") event = value;
          else if (field === "data") data.push(value);
        }
      }
      line = "";
    }
    appendLine(text.slice(start));
  }

  for await (const value of readAiBytes(body, signal, limits.responseBytes)) {
    yield* append(decoder.decode(value, { stream: true }));
  }
  yield* append(decoder.decode());
  // SSE dispatch requires a blank line. An unfinished event at EOF is discarded.
}
