interface SseFrame {
  event: string;
  data: string;
}

/** Reads SSE lines independently of network chunk and UTF-8 character boundaries. */
export async function* readSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let line = "";
  let skipLf = false;
  let event = "";
  let data: string[] = [];

  function* append(text: string): Generator<SseFrame> {
    let start = 0;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (skipLf) {
        skipLf = false;
        if (character === "\n") { start = index + 1; continue; }
      }
      if (character !== "\r" && character !== "\n") continue;
      line += text.slice(start, index);
      start = index + 1;
      skipLf = character === "\r";

      if (line === "") {
        if (data.length) yield { event, data: data.join("\n") };
        event = "";
        data = [];
      } else if (!line.startsWith(":")) {
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      line = "";
    }
    line += text.slice(start);
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield* append(decoder.decode(value, { stream: true }));
    }
    yield* append(decoder.decode());
    // SSE dispatch requires a blank line. An unfinished event at EOF is discarded.
  } finally {
    reader.releaseLock();
  }
}
