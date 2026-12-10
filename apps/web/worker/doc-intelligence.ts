import { extractSourcePassages } from "../../../packages/ai/src/intent.js";
import type { AiSourcePassageInput } from "../../../packages/ai/src/protocol.js";
import { HttpError, json, requireOrigin } from "./http.js";

const MAX_DOCUMENT_BYTES = 6 * 1024 * 1024; // 6 MiB safety bound for Workers Free RAM
const DOC_INTEL_POLL_INTERVAL_MS = 800;
const DOC_INTEL_MAX_POLLS = 18;
const DOC_INTEL_TIMEOUT_MS = 20_000;
const DOC_PARSE_DAILY_LIMIT = 30;
const TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);
const BINARY_DOC_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

export function hasAzureDocIntelConfig(env: Env): boolean {
  return Boolean(env.AZURE_DOC_INTEL_ENDPOINT?.trim() && env.AZURE_DOC_INTEL_API_KEY?.trim());
}

interface AzureAnalyzeResult {
  content?: string;
  pages?: Array<{
    pageNumber?: number;
    spans?: Array<{ offset?: number; length?: number }>;
    lines?: Array<{ content?: string }>;
  }>;
  paragraphs?: Array<{
    content?: string;
    role?: string;
    boundingRegions?: Array<{ pageNumber?: number }>;
  }>;
}

/**
 * Converts Azure Document Intelligence `analyzeResult` (prebuilt-layout / markdown)
 * into page-located `AiSourcePassageInput[]` chunks for grounded EvidenceDrawer citations.
 */
export function buildPassagesFromAzureDocIntelResult(
  analyzeResult: AzureAnalyzeResult,
  fileName: string,
  sourceKind: "pdf" | "text" = "pdf",
  maxPassages = 24,
): AiSourcePassageInput[] {
  const cleanName = (fileName.trim() || "Uploaded Document").slice(0, 120);
  const passages: AiSourcePassageInput[] = [];

  // Prefer structured paragraphs with exact page numbers when returned by Azure Document Intelligence.
  if (Array.isArray(analyzeResult.paragraphs) && analyzeResult.paragraphs.length > 0) {
    const byPage = new Map<number, string[]>();
    for (const para of analyzeResult.paragraphs) {
      const text = typeof para.content === "string" ? para.content.trim() : "";
      if (!text) continue;
      if (para.role === "pageHeader" || para.role === "pageFooter" || para.role === "pageNumber") continue;
      const pageNum = para.boundingRegions?.[0]?.pageNumber ?? 1;
      const list = byPage.get(pageNum) ?? [];
      list.push(text);
      byPage.set(pageNum, list);
    }

    const sortedPages = Array.from(byPage.entries()).sort((a, b) => a[0] - b[0]);
    const chunks: Array<{ page: number; quote: string }> = [];
    for (const [page, texts] of sortedPages) {
      let current = "";
      for (const piece of texts) {
        if (current && current.length + piece.length + 1 > 600) {
          chunks.push({ page, quote: current.slice(0, 600) });
          current = piece;
        } else {
          current = current ? `${current}\n${piece}` : piece;
        }
      }
      if (current.trim()) {
        chunks.push({ page, quote: current.trim().slice(0, 600) });
      }
    }

    let selected = chunks;
    if (chunks.length > maxPassages) {
      selected = [];
      for (let i = 0; i < maxPassages; i++) {
        const idx = Math.min(chunks.length - 1, Math.round((i * (chunks.length - 1)) / Math.max(1, maxPassages - 1)));
        selected.push(chunks[idx]);
      }
    }

    for (let i = 0; i < selected.length; i++) {
      passages.push({
        id: `doc-p${selected[i].page}-${i + 1}`,
        sourceName: cleanName,
        sourceKind,
        locator: `p.${selected[i].page}`,
        quote: selected[i].quote,
      });
    }
    if (passages.length > 0) return passages;
  }

  // Fallback 1: page-level lines / spans
  if (Array.isArray(analyzeResult.pages) && analyzeResult.pages.length > 0) {
    const fullContent = typeof analyzeResult.content === "string" ? analyzeResult.content : "";
    for (const page of analyzeResult.pages) {
      if (passages.length >= maxPassages) break;
      const pageNumber = typeof page.pageNumber === "number" && page.pageNumber >= 1 ? page.pageNumber : passages.length + 1;
      let text = "";
      if (Array.isArray(page.lines) && page.lines.length > 0) {
        text = page.lines.map((l) => l.content ?? "").filter(Boolean).join("\n").trim();
      } else if (fullContent && Array.isArray(page.spans) && page.spans.length > 0) {
        text = page.spans
          .map((s) => fullContent.slice(s.offset ?? 0, (s.offset ?? 0) + (s.length ?? 0)))
          .join("\n")
          .trim();
      }
      if (!text) continue;
      passages.push({
        id: `doc-p${pageNumber}-${passages.length + 1}`,
        sourceName: cleanName,
        sourceKind,
        locator: `p.${pageNumber}`,
        quote: text.slice(0, 600),
      });
    }
    if (passages.length > 0) return passages;
  }

  // Fallback 2: plain markdown content
  if (typeof analyzeResult.content === "string" && analyzeResult.content.trim()) {
    return extractSourcePassages(analyzeResult.content, {
      sourceName: cleanName,
      sourceKind,
      maxPassages,
    });
  }

  return [];
}

async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Calls Azure Document Intelligence v4.0 (2024-11-30) `prebuilt-layout` REST API
 * (free tier F0 includes 500 pages/month) and polls until succeeded.
 */
export async function parseWithAzureDocumentIntelligence(
  env: Env,
  bytes: Uint8Array,
  fileName: string,
  contentType: string,
  signal: AbortSignal,
): Promise<{ passages: AiSourcePassageInput[]; pageCount: number }> {
  const endpoint = env.AZURE_DOC_INTEL_ENDPOINT!.trim().replace(/\/+$/, "");
  const apiKey = env.AZURE_DOC_INTEL_API_KEY!.trim();
  const modelId = encodeURIComponent(env.AZURE_DOC_INTEL_MODEL?.trim() || "prebuilt-layout");
  const submitUrl = `${endpoint}/documentintelligence/documentModels/${modelId}:analyze?api-version=2024-11-30&outputContentFormat=markdown`;

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(DOC_INTEL_TIMEOUT_MS)]);
  const submitRes = await fetch(submitUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Ocp-Apim-Subscription-Key": apiKey,
    },
    body: JSON.stringify({
      base64Source: bytesToBase64(bytes),
    }),
    redirect: "manual",
    signal: deadline,
  });

  if (!submitRes.ok) {
    await submitRes.body?.cancel();
    if (submitRes.status === 429) {
      throw new HttpError(429, "Azure Document Intelligence 额度暂达上限，请稍后重试。");
    }
    throw new HttpError(502, `文档解析服务异常（HTTP ${submitRes.status}）。`);
  }

  // Some mocks/gateways may return 200 synchronously with analyzeResult; standard Azure returns 202 + Operation-Location.
  let finalData: { status?: string; analyzeResult?: AzureAnalyzeResult } | null = null;
  if (submitRes.status === 200) {
    finalData = (await submitRes.json().catch(() => null)) as { status?: string; analyzeResult?: AzureAnalyzeResult } | null;
  } else {
    const operationUrl = submitRes.headers.get("Operation-Location") ?? submitRes.headers.get("operation-location");
    await submitRes.body?.cancel();
    if (!operationUrl || !operationUrl.startsWith(endpoint)) {
      throw new HttpError(502, "文档解析服务未返回有效的轮询地址。");
    }
    for (let attempt = 0; attempt < DOC_INTEL_MAX_POLLS; attempt++) {
      await sleep(attempt === 0 ? 300 : DOC_INTEL_POLL_INTERVAL_MS, deadline);
      const pollRes = await fetch(operationUrl, {
        method: "GET",
        headers: { "Ocp-Apim-Subscription-Key": apiKey },
        redirect: "manual",
        signal: deadline,
      });
      if (!pollRes.ok) {
        await pollRes.body?.cancel();
        throw new HttpError(502, `文档解析轮询失败（HTTP ${pollRes.status}）。`);
      }
      const pollBody = (await pollRes.json().catch(() => null)) as { status?: string; analyzeResult?: AzureAnalyzeResult } | null;
      const status = pollBody?.status?.toLowerCase();
      if (status === "succeeded") {
        finalData = pollBody;
        break;
      }
      if (status === "failed") {
        throw new HttpError(422, "无法解析该文档，请检查文件是否加密或损坏。");
      }
    }
  }

  if (!finalData?.analyzeResult) {
    throw new HttpError(504, "文档解析超时，请尝试拆分为更小的文件后重试。");
  }

  const sourceKind: "pdf" | "text" = contentType === "application/pdf" || fileName.toLowerCase().endsWith(".pdf")
    ? "pdf"
    : "text";
  const passages = buildPassagesFromAzureDocIntelResult(finalData.analyzeResult, fileName, sourceKind);
  const pageCount = finalData.analyzeResult.pages?.length ?? Math.max(1, passages.length);
  return { passages, pageCount };
}

async function consumeDocParseQuota(env: Env, subject: string): Promise<boolean> {
  if (!env.DB) return true;
  const bucketKey = `doc_parse:${subject}`;
  const dayKey = new Date().toISOString().slice(0, 10);
  try {
    const [, updateRes] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, ?, 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(bucketKey, dayKey),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = ? AND tier = 'pro' AND request_count < ?
         RETURNING request_count AS count`,
      ).bind(bucketKey, dayKey, DOC_PARSE_DAILY_LIMIT),
    ]);
    const rows = (updateRes as { results?: Array<{ count: number }> }).results ?? [];
    return rows.length > 0;
  } catch {
    return true;
  }
}

function inferMimeType(fileName: string, providedType: string): string {
  const cleanType = providedType.split(";")[0].trim().toLowerCase();
  if (cleanType && cleanType !== "application/octet-stream") return cleanType;
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".txt") || lower.endsWith(".csv")) return "text/plain";
  return cleanType || "application/octet-stream";
}

export async function handleParseDocument(
  request: Request,
  env: Env,
  subject: string | undefined,
): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  }
  if (!subject) {
    return json({ code: "AUTH_REQUIRED", error: "请先登录 Loomind 账号后导入文档。" }, 401);
  }
  requireOrigin(request, env);

  const contentLength = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_DOCUMENT_BYTES + 64 * 1024) {
    throw new HttpError(413, "上传文档不能超过 6 MiB。");
  }

  let fileName: string;
  let mimeType: string;
  let bytes: Uint8Array;

  const reqContentType = (request.headers.get("Content-Type") ?? "").toLowerCase();
  if (reqContentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => {
      throw new HttpError(400, "无效的文档上传表单。");
    });
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw new HttpError(400, "请选择要解析的文件（file 字段）。");
    }
    fileName = file.name || "document";
    mimeType = inferMimeType(fileName, file.type || "");
    const buf = await file.arrayBuffer();
    if (buf.byteLength === 0) throw new HttpError(400, "上传的文件内容为空。");
    if (buf.byteLength > MAX_DOCUMENT_BYTES) throw new HttpError(413, "上传文档不能超过 6 MiB。");
    bytes = new Uint8Array(buf);
  } else {
    fileName = request.headers.get("X-Loomind-Filename")?.trim() || "document";
    mimeType = inferMimeType(fileName, reqContentType);
    const buf = await request.arrayBuffer();
    if (buf.byteLength === 0) throw new HttpError(400, "上传的文件内容为空。");
    if (buf.byteLength > MAX_DOCUMENT_BYTES) throw new HttpError(413, "上传文档不能超过 6 MiB。");
    bytes = new Uint8Array(buf);
  }

  // Plain text / Markdown can be parsed locally with zero Azure cost.
  if (TEXT_MIME_TYPES.has(mimeType)) {
    const text = new TextDecoder().decode(bytes);
    const passages = extractSourcePassages(text, {
      sourceName: fileName.slice(0, 120),
      sourceKind: "text",
      maxPassages: 24,
    });
    if (passages.length === 0) {
      throw new HttpError(422, "未从文本文件中提取到有效内容。");
    }
    return json({
      fileName: fileName.slice(0, 120),
      provider: "local_text",
      pageCount: 1,
      passages,
    });
  }

  if (!BINARY_DOC_MIME_TYPES.has(mimeType)) {
    throw new HttpError(415, "支持导入 PDF、PNG/JPG 图片、DOCX/PPTX 或 Markdown/TXT 文本文件。");
  }

  if (!hasAzureDocIntelConfig(env)) {
    return json(
      {
        code: "DOC_INTEL_NOT_CONFIGURED",
        error: "当前服务端尚未配置 Azure Document Intelligence，暂仅支持 TXT / Markdown 文本导入。",
      },
      503,
    );
  }

  const allowed = await consumeDocParseQuota(env, subject);
  if (!allowed) {
    return json(
      { code: "RATE_LIMITED", error: "今日文档解析次数已达上限（30 次/日），明天自动重置。" },
      429,
    );
  }

  const { passages, pageCount } = await parseWithAzureDocumentIntelligence(
    env,
    bytes,
    fileName,
    mimeType,
    request.signal,
  );
  if (passages.length === 0) {
    throw new HttpError(422, "未从该文档中提取到可读文本内容。");
  }

  return json({
    fileName: fileName.slice(0, 120),
    provider: "azure_doc_intelligence",
    pageCount,
    passages,
  });
}
