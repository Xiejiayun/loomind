import { validateSourceTaskInput, validateSourceTaskRequestBudget } from "./source-task.js";
import {
  AiClientError,
  AiQualitySummarySchema,
  type AiErrorCode,
  type AiStreamEvent,
  type AiStreamRequest,
  type AiTransport,
} from "./protocol.js";

/** Maximum buffered characters for a single incomplete SSE frame (aligned with Worker 1 MiB frame cap). */
export const MAX_SSE_BUFFER_CHARS = 1_048_576;

function mapHttpStatusToCode(status: number, bodyCode?: string): AiErrorCode {
  if (bodyCode) {
    switch (bodyCode) {
      case "SOURCE_BUDGET_EXCEEDED":
      case "SOURCE_TASK_RESTORE_REQUIRED":
      case "SOURCE_MODE_CONFLICT":
      case "SOURCE_TASK_INVALID":
      case "AUTH_REQUIRED":
      case "RATE_LIMITED":
      case "PRO_NOT_CONFIGURED":
      case "FREE_UNAVAILABLE":
      case "UPSTREAM_ERROR":
      case "UPSTREAM_TIMEOUT":
      case "INVALID_OUTPUT":
      case "INVALID_REQUEST":
      case "ABORTED":
      case "NETWORK_ERROR":
        return bodyCode;
    }
  }
  if (status === 401) return "AUTH_REQUIRED";
  if (status === 429) return "RATE_LIMITED";
  if (status === 400 || status === 413 || status === 415) return "INVALID_REQUEST";
  if (status === 504) return "UPSTREAM_TIMEOUT";
  if (status === 503) return "PRO_NOT_CONFIGURED";
  return "UPSTREAM_ERROR";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validateSseEventPayload(eventName: AiStreamEvent["event"], data: unknown): AiStreamEvent | null {
  if (!isPlainRecord(data)) return null;
  switch (eventName) {
    case "meta":
      return typeof data.requestId === "string" ? ({ event: "meta", data } as unknown as AiStreamEvent) : null;
    case "status":
      return data.stage === "connecting" || data.stage === "thinking" || data.stage === "streaming"
        ? ({ event: "status", data: { stage: data.stage } } as AiStreamEvent)
        : null;
    case "intent_spec":
      return isPlainRecord(data.spec) ? ({ event: "intent_spec", data } as unknown as AiStreamEvent) : null;
    case "clarify":
      return isPlainRecord(data.spec) && Array.isArray(data.questions)
        ? ({ event: "clarify", data } as unknown as AiStreamEvent)
        : null;
    case "outline_draft":
      return isPlainRecord(data.spec) && isPlainRecord(data.outline) && Array.isArray(data.outline.branches)
        ? ({ event: "outline_draft", data } as unknown as AiStreamEvent)
        : null;
    case "plan":
      return typeof data.goal === "string" && Array.isArray(data.steps)
        ? ({ event: "plan", data } as unknown as AiStreamEvent)
        : null;
    case "step":
      return typeof data.id === "string" && typeof data.title === "string"
        ? ({ event: "step", data } as unknown as AiStreamEvent)
        : null;
    case "map_patch":
      return isPlainRecord(data.partial) ? ({ event: "map_patch", data } as unknown as AiStreamEvent) : null;
    case "commands":
      return Array.isArray(data.ops) ? ({ event: "commands", data } as unknown as AiStreamEvent) : null;
    case "message_delta":
      return typeof data.delta === "string"
        ? ({ event: "message_delta", data: { delta: data.delta } } as AiStreamEvent)
        : null;
    case "pivot_suggestions":
      return Array.isArray(data.suggestions)
        ? ({ event: "pivot_suggestions", data } as unknown as AiStreamEvent)
        : null;
    case "pitch_outline":
      return typeof data.deckTitle === "string" && Array.isArray(data.slides)
        ? ({ event: "pitch_outline", data } as unknown as AiStreamEvent)
        : null;
    case "pitch_slide":
      return isPlainRecord(data.slide) ? ({ event: "pitch_slide", data } as unknown as AiStreamEvent) : null;
    case "pitch_qa":
      return Array.isArray(data.qaBrief) ? ({ event: "pitch_qa", data } as unknown as AiStreamEvent) : null;
    case "pitch_slide_patch":
      return typeof data.slideId === "string" && isPlainRecord(data.slide)
        ? ({ event: "pitch_slide_patch", data } as unknown as AiStreamEvent)
        : null;
    case "pitch_gap_result":
      return typeof data.slideId === "string" && typeof data.candidateText === "string" && Array.isArray(data.citations)
        ? ({ event: "pitch_gap_result", data } as unknown as AiStreamEvent)
        : null;
    case "pitch_web_context":
      return Array.isArray(data.sources) && Array.isArray(data.images)
        ? ({ event: "pitch_web_context", data } as unknown as AiStreamEvent)
        : null;
    case "error": {
      const code = mapHttpStatusToCode(500, typeof data.code === "string" ? data.code : undefined);
      const message =
        typeof data.message === "string" && data.message.trim()
          ? data.message
          : "AI service stream error";
      const retryAfterSec =
        typeof data.retryAfterSec === "number" && Number.isFinite(data.retryAfterSec)
          ? data.retryAfterSec
          : undefined;
      return {
        event: "error",
        data: { code, message, ...(retryAfterSec !== undefined ? { retryAfterSec } : {}) },
      };
    }
    case "done": {
      const summary = AiQualitySummarySchema.safeParse(data.qualitySummary);
      return {
        event: "done",
        data: {
          summary: typeof data.summary === "string" ? data.summary : "",
          appliedCount: typeof data.appliedCount === "number" && Number.isFinite(data.appliedCount) ? data.appliedCount : 0,
          ...(isPlainRecord(data.stats) ? { stats: data.stats } : {}),
          ...(Array.isArray(data.highlights) ? { highlights: data.highlights } : {}),
          ...(data.awaitingInput === "clarify" || data.awaitingInput === "outline_draft"
            ? { awaitingInput: data.awaitingInput }
            : {}),
          ...(data.qualityRepaired === true ? { qualityRepaired: true } : {}),
          ...(typeof data.qualityPassed === "boolean" ? { qualityPassed: data.qualityPassed } : {}),
          ...(typeof data.qualityScore === "number" && Number.isFinite(data.qualityScore) ? { qualityScore: data.qualityScore } : {}),
          ...(summary.success ? { qualitySummary: summary.data } : {}),
          ...(Array.isArray(data.missingConstraints)
            ? { missingConstraints: data.missingConstraints.filter((item): item is string => typeof item === "string") }
            : {}),
          ...(typeof data.truncatedNodes === "number" && Number.isFinite(data.truncatedNodes) && data.truncatedNodes > 0
            ? { truncatedNodes: data.truncatedNodes }
            : {}),
        },
      } as AiStreamEvent;
    }
    default:
      return null;
  }
}

/**
 * Parses a standard SSE byte stream into typed, validated `AiStreamEvent` frames.
 * - Handles LF (`\n`), CRLF (`\r\n`), and standalone CR (`\r`) per WHATWG SSE spec
 *   incrementally per chunk (O(N), no per-chunk full-buffer regex).
 * - Enforces a bounded frame buffer (`MAX_SSE_BUFFER_CHARS`) so misbehaving streams
 *   cannot cause unbounded memory growth.
 * - Ignores comment lines (e.g. `: ping`) and drops malformed non-slide payloads.
 *   A malformed pitch_slide is a generation failure, never an omitted page.
 */
export async function* parseSseStream(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  maxBufferChars: number = MAX_SSE_BUFFER_CHARS,
): AsyncGenerator<AiStreamEvent> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let pendingLine = "";
  let trailingCr = false;
  let blockChars = 0;
  let eventName = "";
  let dataLines: string[] = [];
  let finished = false;

  const abortError = () => new AiClientError("ABORTED", "Request aborted");

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const flushBlock = (): AiStreamEvent | null => {
    const ev = eventName;
    const lines = dataLines;
    eventName = "";
    dataLines = [];
    blockChars = 0;
    return parseSseEventFields(ev, lines);
  };

  const processLine = (line: string): AiStreamEvent | null => {
    if (line === "") {
      return flushBlock();
    }
    if (line.startsWith(":")) return null;

    blockChars += line.length + 1;
    if (blockChars > maxBufferChars) {
      throw new AiClientError("UPSTREAM_ERROR", "SSE event frame exceeded maximum buffer size");
    }

    if (line.startsWith("event:")) {
      const val = line.slice(6);
      eventName = (val.startsWith(" ") ? val.slice(1) : val).trim();
    } else if (line.startsWith("data:")) {
      const val = line.slice(5);
      // Per WHATWG EventSource spec: strip at most a single leading U+0020 space
      dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
    }
    return null;
  };

  const feedText = (chunk: string): AiStreamEvent[] => {
    const emitted: AiStreamEvent[] = [];
    let i = 0;
    if (trailingCr) {
      trailingCr = false;
      if (chunk.length > 0 && chunk[0] === "\n") {
        i = 1;
      }
    }

    let lineStart = i;
    for (; i < chunk.length; i++) {
      const ch = chunk[i];
      if (ch === "\n" || ch === "\r") {
        const segment = chunk.slice(lineStart, i);
        const fullLine = pendingLine ? pendingLine + segment : segment;
        pendingLine = "";
        const ev = processLine(fullLine);
        if (ev) emitted.push(ev);
        if (ch === "\r") {
          if (i + 1 < chunk.length) {
            if (chunk[i + 1] === "\n") i += 1;
          } else {
            trailingCr = true;
          }
        }
        lineStart = i + 1;
      }
    }

    if (lineStart < chunk.length) {
      pendingLine += chunk.slice(lineStart);
      if (pendingLine.length + blockChars > maxBufferChars) {
        throw new AiClientError("UPSTREAM_ERROR", "SSE line exceeded maximum buffer size");
      }
    }
    return emitted;
  };

  try {
    for (;;) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (signal?.aborted) throw abortError();
      if (done) {
        finished = true;
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      for (const ev of feedText(chunk)) {
        if (signal?.aborted) throw abortError();
        yield ev;
      }
    }

    const tail = decoder.decode();
    if (tail) {
      for (const ev of feedText(tail)) {
        if (signal?.aborted) throw abortError();
        yield ev;
      }
    }
    if (pendingLine) {
      const lineEv = processLine(pendingLine);
      pendingLine = "";
      if (lineEv) {
        if (signal?.aborted) throw abortError();
        yield lineEv;
      }
    }
    const finalEv = flushBlock();
    if (finalEv) {
      if (signal?.aborted) throw abortError();
      yield finalEv;
    }
  } catch (err) {
    if (signal?.aborted) throw abortError();
    if (err instanceof AiClientError) throw err;
    throw new AiClientError(
      "NETWORK_ERROR",
      err instanceof Error ? err.message : "SSE stream interrupted",
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!finished) void reader.cancel().catch(() => { /* Preserve the original interruption. */ });
    reader.releaseLock();
  }
}

const KNOWN_SSE_EVENTS = new Set<AiStreamEvent["event"]>([
  "meta",
  "status",
  "intent_spec",
  "clarify",
  "outline_draft",
  "plan",
  "step",
  "map_patch",
  "commands",
  "message_delta",
  "pivot_suggestions",
  "pitch_outline",
  "pitch_slide",
  "pitch_qa",
  "pitch_slide_patch",
  "pitch_gap_result",
  "pitch_web_context",
  "error",
  "done",
]);

function parseSseEventFields(eventName: string, dataLines: string[]): AiStreamEvent | null {
  if (!eventName) return null;
  if (!KNOWN_SSE_EVENTS.has(eventName as AiStreamEvent["event"])) return null;
  const payload = dataLines.join("\n");
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    if (eventName === "pitch_slide") {
      throw new AiClientError("INVALID_OUTPUT", "AI returned a malformed presentation slide event.");
    }
    return null;
  }
  const parsed = validateSseEventPayload(eventName as AiStreamEvent["event"], data);
  if (!parsed && eventName === "pitch_slide") {
    throw new AiClientError("INVALID_OUTPUT", "AI returned a malformed presentation slide event.");
  }
  return parsed;
}

/**
 * Browser/Node HTTP transport targeting Loomind's `/api/ai/stream` SSE endpoint.
 */
export function createHttpAiTransport(
  endpoint = "/api/ai/stream",
  fetchImpl: typeof fetch = fetch,
): AiTransport {
  return {
    async *stream(request: AiStreamRequest, signal?: AbortSignal): AsyncIterable<AiStreamEvent> {
      if (request.sourceTask) { validateSourceTaskInput(request.sourceTask, request.sourcePassages); validateSourceTaskRequestBudget(request); }
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify(request),
          signal,
        });
      } catch (err) {
        if (signal?.aborted) {
          throw new AiClientError("ABORTED", "Request aborted");
        }
        throw new AiClientError(
          "NETWORK_ERROR",
          err instanceof Error ? err.message : "Unable to reach AI service",
        );
      }

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as
          | { error?: string; message?: string; code?: string; retryAfterSec?: number }
          | null;
        const retryHeader = Number(response.headers.get("Retry-After"));
        const retryAfterSec =
          typeof body?.retryAfterSec === "number"
            ? body.retryAfterSec
            : Number.isFinite(retryHeader) && retryHeader > 0
              ? retryHeader
              : undefined;
        throw new AiClientError(
          request.sourceTask && response.status === 413 ? "SOURCE_BUDGET_EXCEEDED" : mapHttpStatusToCode(response.status, body?.code),
          body?.error || body?.message || `AI service error (${response.status})`,
          response.status,
          retryAfterSec,
        );
      }

      if (!response.body) {
        throw new AiClientError("UPSTREAM_ERROR", "AI service returned an empty stream");
      }

      for await (const ev of parseSseStream(response.body, signal)) {
        if (ev.event === "error") {
          throw new AiClientError(ev.data.code, ev.data.message, undefined, ev.data.retryAfterSec);
        }
        yield ev;
      }
    },
  };
}
