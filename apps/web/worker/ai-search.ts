import type { StreamEmit, WorkerAiRequest } from "./ai-providers.js";
import { readJson } from "./http.js";

const MAX_SOURCES = 5;
const MONTHLY_SEARCH_LIMIT = 1_000;
const IN_MAP_SHORTCUT_INTENTS = new Set<WorkerAiRequest["intent"]>(["restyle", "cluster", "summarize"]);

class SearchQuotaReached extends Error {}

export interface SearchSource {
  title: string;
  url: string;
  description?: string;
}

function searchQuery(req: WorkerAiRequest): string {
  let text = req.prompt;
  if (!text) {
    const pending = [req.context?.outline];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== "object") continue;
      if ("id" in node && node.id === req.targetTopicId && "title" in node && typeof node.title === "string") {
        text = node.title;
        break;
      }
      if ("children" in node && Array.isArray(node.children)) {
        for (const child of node.children) pending.push(child);
      }
    }
  }
  return text.trim().replace(/\s+/gu, " ").slice(0, 256);
}

export function normalizeSearchSources(items: unknown[]): SearchSource[] {
  const sources: SearchSource[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object" || !("url" in item) || typeof item.url !== "string" || item.url.length > 1024) continue;
    const url = URL.canParse(item.url) ? new URL(item.url) : null;
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    const title = "title" in item && typeof item.title === "string" ? item.title.trim().slice(0, 160) : "";
    const description = "content" in item && typeof item.content === "string" ? item.content.trim().slice(0, 600) : "";
    sources.push({ title: title || url.hostname, url: url.href, ...(description && { description }) });
    if (sources.length === MAX_SOURCES) break;
  }
  return sources;
}

async function fetchSources(env: Env, query: string, signal: AbortSignal): Promise<SearchSource[]> {
  const apiKey = env.TAVILY_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing Tavily API key");
  const reservation = await env.DB.prepare(`INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
    VALUES ('search:tavily', date('now', 'start of month'), 'pro', 1)
    ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET request_count = request_count + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE request_count < ?`)
    .bind(MONTHLY_SEARCH_LIMIT).run();
  if (!reservation.meta.changes) throw new SearchQuotaReached();
  signal.throwIfAborted();
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "basic", auto_parameters: false, max_results: MAX_SOURCES, include_answer: false, include_raw_content: false }),
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 432 || response.status === 433) throw new SearchQuotaReached();
    throw new Error(`Tavily HTTP ${response.status}`);
  }
  const data = await readJson(response, 256 * 1024, "Web search response too large");
  if (!data || typeof data !== "object" || !("results" in data) || !Array.isArray(data.results)) {
    throw new Error("Invalid web search response");
  }
  return normalizeSearchSources(data.results);
}

export async function searchBeforeGeneration(env: Env, req: WorkerAiRequest, emit: StreamEmit, signal: AbortSignal): Promise<SearchSource[]> {
  const isEn = req.locale === "en";
  signal.throwIfAborted();
  // Pure structural/visual shortcuts without an explicit written question operate only on the existing map.
  if (IN_MAP_SHORTCUT_INTENTS.has(req.intent) && !req.prompt) {
    return [];
  }
  const query = searchQuery(req);
  if (!query) throw new Error(isEn ? "Enter a question or select a named topic to search." : "请输入问题或选择有标题的节点，以便联网搜索。");

  const step = { id: "web-search", phase: "search" };
  emit("step", { ...step, status: "running", title: isEn ? "Searching the web with Tavily…" : "正在用 Tavily 联网搜索…", detail: query });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  let onAbort: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const sources = await Promise.race([fetchSources(env, query, deadline), interrupted]);
    deadline.throwIfAborted();
    const count = sources.length;
    const title = count
      ? (isEn ? `Found ${count} web ${count === 1 ? "source" : "sources"}` : `找到 ${count} 个网页来源`)
      : (isEn ? "No web sources found; using your input only" : "未找到网页来源，仅依据你的输入继续");
    emit("step", { ...step, status: "done", title, count, sources: sources.map(({ title, url }) => ({ title, url })) });
    return sources;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SearchQuotaReached) {
      const title = isEn ? "Web search quota reached" : "联网搜索额度已用完";
      emit("step", { ...step, status: "error", title });
      throw new Error(isEn ? `${title}. The model was not started.` : `${title}，未调用模型。`, { cause: error });
    }
    const title = deadline.aborted ? (isEn ? "Web search timed out" : "联网搜索超时") : (isEn ? "Web search failed" : "联网搜索失败");
    emit("step", { ...step, status: "error", title });
    throw new Error(isEn ? `${title}. The model was not started. Please retry.` : `${title}，未调用模型，请重试。`, { cause: error });
  } finally {
    deadline.removeEventListener("abort", onAbort!);
  }
}
