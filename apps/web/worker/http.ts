export class HttpError extends Error {
  readonly headers?: HeadersInit;
  constructor(readonly status: number, message: string, options?: { headers?: HeadersInit }) {
    super(message);
    this.headers = options?.headers;
  }
}

export function signingKey(env: Env) {
  const key = new TextEncoder().encode(env.SESSION_SECRET);
  if (key.length < 32) throw new HttpError(503, "账号登录尚未配置。");
  return key;
}

export function securityHeaders(extraHeaders?: HeadersInit): Headers {
  const headers = new Headers(extraHeaders);
  headers.set("Cache-Control", headers.get("Cache-Control") || "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

export function json(data: unknown, status = 200, cookies: string[] = [], extraHeaders?: HeadersInit) {
  const headers = securityHeaders(extraHeaders);
  headers.set("Cache-Control", "no-store");
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return Response.json(data, { status, headers });
}

export function requireOrigin(request: Request, env: Env) {
  if (!env.AUTH_ORIGIN || request.headers.get("Origin") !== env.AUTH_ORIGIN) {
    throw new HttpError(403, "请从已配置的 Loomind 站点重试。");
  }
}

function normalizeContentEncoding(header: string | null): "identity" | "gzip" | "unsupported" {
  if (!header) return "identity";
  const parts = header
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === "identity")) return "identity";
  if (parts.length === 1 && (parts[0] === "gzip" || parts[0] === "x-gzip")) return "gzip";
  return "unsupported";
}

function createBoundedStream(source: ReadableStream<Uint8Array>, maxBytes: number, sizeError: string): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let seen = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      seen += value.byteLength;
      if (seen > maxBytes) {
        await reader.cancel().catch(() => {});
        controller.error(new HttpError(413, sizeError));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
    },
  });
}

export async function readJson(
  request: Request | Response,
  limit: number,
  sizeError: string,
  signal?: AbortSignal,
): Promise<unknown> {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
    throw new HttpError(415, "请求必须使用 JSON。");
  }
  const encoding = normalizeContentEncoding(request.headers.get("Content-Encoding"));
  if (encoding === "unsupported") {
    throw new HttpError(415, "不支持的请求压缩编码。");
  }
  if (Number(request.headers.get("Content-Length")) > limit) throw new HttpError(413, sizeError);
  if (!request.body) throw new HttpError(400, "缺少请求内容。");

  let stream: ReadableStream<Uint8Array> = request.body;
  if (encoding === "gzip") {
    if (typeof DecompressionStream === "undefined") {
      throw new HttpError(415, "不支持的请求压缩编码。");
    }
    // Bound compressed bytes before feeding DecompressionStream AND bound decompressed bytes after
    // to defeat gzip bombs without buffering unbounded memory.
    const boundedCompressed = createBoundedStream(stream, limit, sizeError);
    stream = boundedCompressed.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  const onAbort = () => {
    void reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (err instanceof HttpError) throw err;
        if (signal?.aborted) throw signal.reason ?? err;
        if (encoding === "gzip") throw new HttpError(400, "无效的压缩请求内容。");
        throw err;
      }
      signal?.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, sizeError);
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
  try { return JSON.parse(text + decoder.decode()); }
  catch { throw new HttpError(400, "无效的 JSON。"); }
}
