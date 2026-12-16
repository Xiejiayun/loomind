import { isPublicHttpsImageUrl } from "./ai-search.js";
import { HttpError, json, securityHeaders } from "./http.js";

const PROXY_TIMEOUT_MS = 8_000;
const MAX_PROXY_IMAGE_BYTES = 5 * 1024 * 1024;
const ASSET_PROXY_CACHE_TTL_SEC = 300;
const ASSET_PROXY_PER_MINUTE_LIMIT = 60;
const ASSET_PROXY_LOCAL_BUCKET_CAP = 512;
const ALLOWED_PROXY_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

interface SubjectWindowState {
  windowKey: number;
  count: number;
}

const subjectWindowBuckets = new Map<string, SubjectWindowState>();

export function clearAssetProxyRateLimitForTests(): void {
  subjectWindowBuckets.clear();
}

function getEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table/i.test(msg);
}

/**
 * Per-subject sliding/fixed-minute rate limit for `/api/assets/proxy` to prevent
 * outbound egress amplification. Enforces a fast in-isolate counter and, when D1 is
 * available, an atomic cross-isolate per-minute counter in `ai_usage_daily`.
 */
export async function enforceSubjectWindowRateLimit(
  subject: string,
  env?: Env,
  options?: { limit?: number; windowMs?: number; nowMs?: number },
): Promise<void> {
  const limit = Math.max(1, options?.limit ?? ASSET_PROXY_PER_MINUTE_LIMIT);
  const windowMs = Math.max(1_000, options?.windowMs ?? 60_000);
  const nowMs = options?.nowMs ?? Date.now();
  const windowKey = Math.floor(nowMs / windowMs);
  const retryAfterSec = Math.max(1, Math.ceil(((windowKey + 1) * windowMs - nowMs) / 1_000));

  const existing = subjectWindowBuckets.get(subject);
  if (existing && existing.windowKey === windowKey) {
    if (existing.count >= limit) {
      throw new HttpError(429, "外链图片代理请求过于频繁，请稍后再试。", {
        headers: { "Retry-After": String(retryAfterSec) },
      });
    }
    existing.count += 1;
  } else {
    if (!existing && subjectWindowBuckets.size >= ASSET_PROXY_LOCAL_BUCKET_CAP) {
      for (const [k, v] of subjectWindowBuckets) {
        if (v.windowKey < windowKey) subjectWindowBuckets.delete(k);
        if (subjectWindowBuckets.size < ASSET_PROXY_LOCAL_BUCKET_CAP) break;
      }
      if (subjectWindowBuckets.size >= ASSET_PROXY_LOCAL_BUCKET_CAP) {
        const oldest = subjectWindowBuckets.keys().next().value;
        if (oldest !== undefined) subjectWindowBuckets.delete(oldest);
      }
    }
    subjectWindowBuckets.set(subject, { windowKey, count: 1 });
  }

  if (!env?.DB) return;
  const minuteKey = new Date(nowMs).toISOString().slice(0, 16);
  const bucketKey = `asset_proxy:${subject}`;
  try {
    const [, updateRes] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, ?, 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(bucketKey, minuteKey),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro' AND request_count < ?
         RETURNING request_count AS count`,
      ).bind(bucketKey, minuteKey, limit),
    ]);
    const rows = (updateRes as { results?: Array<{ count: number }> }).results ?? [];
    if (rows.length === 0) {
      const local = subjectWindowBuckets.get(subject);
      if (local && local.windowKey === windowKey) local.count = limit;
      throw new HttpError(429, "外链图片代理请求过于频繁，请稍后再试。", {
        headers: { "Retry-After": String(retryAfterSec) },
      });
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (!isMissingTableError(err)) {
      // Fall back to in-isolate window enforcement on transient D1 issues rather than breaking PPTX export
      return;
    }
  }
}

function inferImageMimeFromUrl(rawUrl: string): string | null {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    if (pathname.endsWith(".png")) return "image/png";
    if (pathname.endsWith(".jpg") || pathname.endsWith(".jpeg")) return "image/jpeg";
    if (pathname.endsWith(".webp")) return "image/webp";
    if (pathname.endsWith(".gif")) return "image/gif";
    return null;
  } catch {
    return null;
  }
}

async function readBodyWithByteLimit(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    void response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf.byteLength > 0 && buf.byteLength <= maxBytes ? buf : null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Authenticated, SSRF-safe image proxy used as a same-origin fallback during
 * PPTX export when external HTTPS images fail browser-side direct fetches
 * (e.g. CORS or hotlink restrictions).
 */
export async function handleAssetProxy(
  request: Request,
  subject: string | undefined,
  env?: Env,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  if (request.method !== "GET") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  }
  if (!subject) {
    throw new HttpError(401, "请先登录后再导出外链图片。");
  }
  const fetchSite = request.headers.get("Sec-Fetch-Site")?.toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpError(403, "仅允许同源请求代理图片。");
  }

  const targetUrl = new URL(request.url).searchParams.get("url")?.trim() ?? "";
  if (!targetUrl || targetUrl.length > 2048 || !isPublicHttpsImageUrl(targetUrl)) {
    throw new HttpError(400, "无效或不受支持的外链图片地址。");
  }

  await enforceSubjectWindowRateLimit(subject, env);

  const edge = getEdgeCache();
  const cacheReq = edge
    ? new Request(`https://edge-cache.loomind.internal/asset-proxy?url=${encodeURIComponent(targetUrl)}`)
    : null;
  if (edge && cacheReq) {
    try {
      const cached = await edge.match(cacheReq);
      if (cached) {
        const cachedMime = (cached.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (ALLOWED_PROXY_IMAGE_MIMES.has(cachedMime)) {
          const cachedBytes = new Uint8Array(await cached.arrayBuffer());
          if (cachedBytes.byteLength > 0 && cachedBytes.byteLength <= MAX_PROXY_IMAGE_BYTES) {
            const headers = securityHeaders({
              "Content-Type": cachedMime,
              "Content-Length": String(cachedBytes.byteLength),
              "Cache-Control": `private, max-age=${ASSET_PROXY_CACHE_TTL_SEC}`,
            });
            return new Response(cachedBytes as BodyInit, { status: 200, headers });
          }
        }
      }
    } catch {
      // Best-effort edge cache lookup
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      headers: {
        Accept: "image/png,image/jpeg,image/webp,image/gif,*/*;q=0.1",
      },
    });
  } catch {
    throw new HttpError(502, "外链图片下载超时或网络失败。");
  }

  // Reject redirects rather than following into potentially private/unvalidated hosts
  if (upstream.status >= 300 && upstream.status < 400) {
    void upstream.body?.cancel();
    throw new HttpError(502, "外链图片发生重定向，已拒绝代理。");
  }
  if (!upstream.ok) {
    void upstream.body?.cancel();
    throw new HttpError(502, `外链图片返回异常状态 (${upstream.status})。`);
  }

  const headerMime = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  // Some image hosts use this nonstandard JPEG alias; emit the canonical type.
  const mime = headerMime === "image/jpg" ? "image/jpeg" : headerMime || inferImageMimeFromUrl(targetUrl) || "";
  if (!ALLOWED_PROXY_IMAGE_MIMES.has(mime)) {
    void upstream.body?.cancel();
    throw new HttpError(415, "目标地址未返回受支持的光栅图片类型。");
  }

  const bytes = await readBodyWithByteLimit(upstream, MAX_PROXY_IMAGE_BYTES);
  if (!bytes) {
    throw new HttpError(413, "外链图片体积超过 5 MiB 限制或内容为空。");
  }

  if (edge && cacheReq) {
    try {
      const cacheRes = new Response(bytes as BodyInit, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": `public, max-age=${ASSET_PROXY_CACHE_TTL_SEC}`,
        },
      });
      const putPromise = edge.put(cacheReq, cacheRes).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(putPromise);
      else void putPromise;
    } catch {
      // Best-effort edge cache write
    }
  }

  const headers = securityHeaders({
    "Content-Type": mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": `private, max-age=${ASSET_PROXY_CACHE_TTL_SEC}`,
  });
  return new Response(bytes as BodyInit, { status: 200, headers });
}
