import { bytesToBase64 } from "../src/base64.js";
import { isVoiceWav, VOICE_MAX_BYTES } from "../src/voice-audio.js";
import { HttpError, json, requireOrigin } from "./http.js";

const MODEL = "@cf/openai/whisper-large-v3-turbo";
const USER_DAILY_LIMIT = 5;
const APP_DAILY_LIMIT = 30;

async function readRecording(request: Request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "audio/wav") throw new HttpError(415, "format");
  const declared = request.headers.get("Content-Length");
  const capacity = declared === null ? VOICE_MAX_BYTES : Number(declared);
  if (!Number.isSafeInteger(capacity) || capacity < 0) throw new HttpError(400, "recording");
  if (capacity > VOICE_MAX_BYTES) throw new HttpError(413, "size");
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "recording");
  const buffer = new Uint8Array(capacity);
  let length = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (length + chunk.value.byteLength > capacity) { await reader.cancel(); throw new HttpError(413, "size"); }
    buffer.set(chunk.value, length);
    length += chunk.value.byteLength;
  }
  if (declared !== null && length !== capacity) throw new HttpError(400, "recording");
  const bytes = buffer.subarray(0, length);
  if (!isVoiceWav(bytes)) throw new HttpError(400, "recording");
  return bytes;
}

async function reserveVoiceAttempt(db: D1Database, subject: string) {
  const day = new Date().toISOString().slice(0, 10);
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

export async function handleVoice(request: Request, env: Env, subject?: string) {
  if (request.method !== "POST") return json({ error: "method" }, 405, [], { Allow: "POST" });
  if (!subject) throw new HttpError(401, "signin");
  requireOrigin(request, env);
  if (!env.AI || !env.DB) throw new HttpError(503, "unavailable");
  const audio = await readRecording(request);
  if (!await reserveVoiceAttempt(env.DB, subject)) throw new HttpError(429, "limit");
  let text: string;
  try {
    const result = await env.AI.run(MODEL, { audio: bytesToBase64(audio), task: "transcribe", vad_filter: true },
      { signal: AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]) });
    text = result.text.replace(/\s+/gu, " ").trim();
  } catch {
    throw new HttpError(503, "unavailable");
  }
  if (!text) throw new HttpError(422, "noSpeech");
  return json({ text });
}
