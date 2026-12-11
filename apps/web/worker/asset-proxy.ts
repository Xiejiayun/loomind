import { isPublicHttpsImageUrl } from "./ai-search.js";
import { HttpError, json, securityHeaders } from "./http.js";

const PROXY_TIMEOUT_MS = 8_000;
const MAX_PROXY_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_PROXY_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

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

  const headers = securityHeaders({
    "Content-Type": mime,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, max-age=300",
  });
  return new Response(new Uint8Array(bytes), { status: 200, headers });
}
