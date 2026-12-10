import { isChineseLocale, type Locale } from "@mindmap/core/i18n";

export const AI_STREAM_LIMITS = {
  firstTextMs: 60_000,
  totalMs: 180_000,
  responseBytes: 4 * 1024 * 1024,
  textBytes: 4 * 1024 * 1024,
  frameBytes: 1024 * 1024,
  errorBytes: 16 * 1024,
  emittedBytes: 16 * 1024 * 1024,
} as const;

export class AiGenerationError extends Error {
  constructor(readonly code: "UPSTREAM_TIMEOUT" | "UPSTREAM_ERROR" | "INVALID_OUTPUT", message: string) {
    super(message);
    this.name = "AiGenerationError";
  }
}

export class RequiredWebSearchError extends AiGenerationError {
  constructor(code: AiGenerationError["code"]) {
    super(code, "Required web search did not complete.");
    this.name = "RequiredWebSearchError";
  }
}

export function outputLimitError() {
  return new AiGenerationError("INVALID_OUTPUT", "Model response exceeded the safe output limit.");
}

export function createTextBudget() {
  const encoder = new TextEncoder();
  let bytes = 0;
  let highSurrogate = false;
  return (text: string) => {
    if (!text) return bytes;
    const first = text.charCodeAt(0);
    // Separate deltas can join two 3-byte replacement characters into one 4-byte code point.
    bytes += encoder.encode(text).byteLength - (highSurrogate && first >= 0xdc00 && first <= 0xdfff ? 2 : 0);
    const last = text.charCodeAt(text.length - 1);
    highSurrogate = last >= 0xd800 && last <= 0xdbff;
    if (bytes > AI_STREAM_LIMITS.textBytes) throw outputLimitError();
    return bytes;
  };
}

/** Stop waiting locally even when an upstream ignores its AbortSignal. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal, discard?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then((value) => {
      if (settled) { discard?.(value); return; }
      settled = true;
      signal.removeEventListener("abort", abort);
      resolve(value);
    }, (error: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

export function cancelAiBody(body: ReadableStream<Uint8Array> | null, reason?: unknown) {
  if (!body) return;
  // Cancellation is best effort: an upstream's cancel hook must not delay the deadline.
  void body.cancel(reason).catch(() => { /* A failed/closed upstream needs no further cleanup. */ });
}

export interface AiGenerationLifetime {
  signal: AbortSignal;
  onText: (text: string, bytes: number) => void;
}

export async function withinAiDeadline<T>(
  clientSignal: AbortSignal,
  locale: Locale | undefined,
  run: (lifetime: AiGenerationLifetime) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort(clientSignal.reason);
  clientSignal.addEventListener("abort", cancel, { once: true });
  if (clientSignal.aborted) cancel();
  const isNonZh = Boolean(locale && !isChineseLocale(locale));
  const timeout = () => controller.abort(new AiGenerationError("UPSTREAM_TIMEOUT",
    isNonZh ? "AI generation timed out. Please try again." : "AI 生成超时，请重试。"));
  const firstText = setTimeout(timeout, AI_STREAM_LIMITS.firstTextMs);
  const total = setTimeout(timeout, AI_STREAM_LIMITS.totalMs);
  try {
    controller.signal.throwIfAborted();
    return await run({ signal: controller.signal, onText: (text) => { if (text.trim()) clearTimeout(firstText); } });
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    clearTimeout(firstText);
    clearTimeout(total);
    clientSignal.removeEventListener("abort", cancel);
  }
}

export async function* readAiBytes(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  maxBytes: number,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let finished = false;
  let bytes = 0;
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => { /* Preserve the original failure. */ });
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await abortable(reader.read(), signal);
      signal.throwIfAborted();
      if (done) { finished = true; break; }
      bytes += value.byteLength;
      if (bytes > maxBytes) throw outputLimitError();
      yield value;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!finished) cancel();
    reader.releaseLock();
  }
}

export async function readAiText(response: Response, signal: AbortSignal, maxBytes: number): Promise<string> {
  if (!response.body) { signal.throwIfAborted(); return ""; }
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of readAiBytes(response.body, signal, maxBytes)) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}
