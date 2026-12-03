import { isVoiceWav, VOICE_HEADER_BYTES, VOICE_MAX_BYTES, VOICE_TRANSCRIBE_TIMEOUT_MS } from "../src/voice-audio.js";
import { transcribeFlux } from "./deepgram-flux.js";
import { HttpError, json, requireOrigin } from "./http.js";

const USER_DAILY_LIMIT = 5;
const APP_DAILY_LIMIT = 30;

async function readRecording(request: Request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "audio/wav") throw new HttpError(415, "format");
  const declared = request.headers.get("Content-Length");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "recording");

  let bytes: Uint8Array;
  if (declared !== null) {
    const capacity = Number(declared);
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw new HttpError(400, "recording");
    if (capacity > VOICE_MAX_BYTES) throw new HttpError(413, "size");
    const buffer = new Uint8Array(capacity);
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > capacity) { await reader.cancel(); throw new HttpError(413, "size"); }
      buffer.set(chunk.value, length);
      length += chunk.value.byteLength;
    }
    if (length !== capacity) throw new HttpError(400, "recording");
    bytes = buffer;
  } else {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (length + chunk.value.byteLength > VOICE_MAX_BYTES) { await reader.cancel(); throw new HttpError(413, "size"); }
      chunks.push(chunk.value);
      length += chunk.value.byteLength;
    }
    bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  if (!isVoiceWav(bytes)) throw new HttpError(400, "recording");
  return bytes;
}

async function reserveVoiceAttempt(db: D1Database, subject: string, day: string) {
  const result = await db.prepare(`WITH buckets(key, cap) AS (VALUES (?, ?), ('voice:app', ?))
    INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
    SELECT key, ?, 'free', 1 FROM buckets WHERE NOT EXISTS (
      SELECT 1 FROM buckets JOIN ai_usage_daily ON bucket_key = key
      WHERE day_utc = ? AND tier = 'free' AND request_count >= cap
    ) ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET
      request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`)
    .bind(`voice:user:${subject}`, USER_DAILY_LIMIT, APP_DAILY_LIMIT, day, day).run();
  return result.meta.changes === 2;
}

async function refundVoiceAttempt(db: D1Database, subject: string, day: string) {
  try {
    await db.batch([
      db.prepare(`UPDATE ai_usage_daily SET request_count = MAX(0, request_count - 1), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE bucket_key = ? AND day_utc = ? AND tier = 'free'`).bind(`voice:user:${subject}`, day),
      db.prepare(`UPDATE ai_usage_daily SET request_count = MAX(0, request_count - 1), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE bucket_key = 'voice:app' AND day_utc = ? AND tier = 'free'`).bind(day),
    ]);
  } catch {
    // Best-effort refund if D1 is unavailable.
  }
}

export async function handleVoice(request: Request, env: Env, subject?: string, ctx?: Pick<ExecutionContext, "waitUntil">) {
  if (request.method !== "POST") return json({ error: "method" }, 405, [], { Allow: "POST" });
  if (!subject) throw new HttpError(401, "signin");
  requireOrigin(request, env);
  const apiKey = env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey || !env.DB) throw new HttpError(503, "unavailable");
  const audio = await readRecording(request);
  request.signal.throwIfAborted();
  const day = new Date().toISOString().slice(0, 10);
  if (!await reserveVoiceAttempt(env.DB, subject, day)) throw new HttpError(429, "limit");
  const refund = () => {
    const work = refundVoiceAttempt(env.DB!, subject, day);
    ctx?.waitUntil(work);
    return work;
  };
  let text: string;
  try {
    text = await transcribeFlux(audio.subarray(VOICE_HEADER_BYTES), apiKey,
      AbortSignal.any([request.signal, AbortSignal.timeout(VOICE_TRANSCRIBE_TIMEOUT_MS)]));
  } catch {
    await refund();
    throw new HttpError(503, "unavailable");
  }
  if (!text) {
    await refund();
    throw new HttpError(422, "noSpeech");
  }
  return json({ text });
}
