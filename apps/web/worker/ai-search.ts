import { isChineseLocale } from "@mindmap/core/i18n";
import { abortable, AiGenerationError, cancelAiBody, readAiText, RequiredWebSearchError } from "./ai-lifecycle.js";
import { hasRealProConfig, resolveModelEndpointForIntent, type StreamEmit, type WorkerAiRequest } from "./ai-providers.js";
import { readJson } from "./http.js";

const MAX_SOURCES = 5;
const DEEP_MAX_SOURCES = 8;
const TAVILY_RECALL_RESULTS = 10;
const TAVILY_FOLLOWUP_RESULTS = 5;
const MAX_DESCRIPTION_CHARS = 1_400;
const MONTHLY_SEARCH_LIMIT = 1_000;
const USER_DAILY_SEARCH_LIMIT = 20;
const SEARCH_TIMEOUT_MS = 12_000;
const DEEP_SEARCH_TIMEOUT_MS = 16_000;
const GATEWAY_SEARCH_TIMEOUT_MS = 60_000;
const TAVILY_CACHE_TTL_SECONDS = 15 * 60;
const D1_SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const WEB_READER_TIMEOUT_MS = 4_000;
const WEB_READER_MAX_BYTES = 24 * 1024;
const IN_MAP_SHORTCUT_INTENTS = new Set<WorkerAiRequest["intent"]>([
  "restyle",
  "cluster",
  "summarize",
  "pitch_outline",
  "pitch_synthesize",
  "pitch_slide_op",
]);

const LOW_SIGNAL_DOMAINS = [
  "blog.csdn.net",
  "baijiahao.baidu.com",
  "wenku.baidu.com",
  "jb51.net",
  "jianshu.com",
  "360doc.com",
  "docin.com",
  "book118.com",
  "w3cschool.cn",
  "runoob.com",
  "sohu.com",
  "163.com",
  "sina.com.cn",
  "cloud.tencent.com/developer",
] as const;

const TWO_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.cn", "org.cn", "net.cn", "gov.cn", "edu.cn",
  "co.jp", "or.jp", "ne.jp", "ac.jp", "go.jp",
  "com.au", "org.au", "edu.au", "gov.au",
  "com.hk", "edu.hk", "gov.hk",
  "com.tw", "org.tw", "edu.tw", "gov.tw",
  "co.kr", "or.kr", "go.kr", "ac.kr",
  "com.sg", "org.sg", "edu.sg", "gov.sg",
  "com.br", "org.br", "gov.br",
  "co.in", "org.in", "gov.in", "ac.in",
]);

const DOCS_SUBDOMAIN_RE = /^(?:docs?|developers?|dev|api|learn|help|support|reference|spec|specs|manual|handbook|wiki|guides?)\./i;
const DOCS_PATH_RE = /\/(?:docs?|documentation|reference|api|guide|guides|manual|handbook|spec|specs|learn|changelog|release-notes|pricing|features)(?:\/|$)/i;
const OFFICIAL_TLD_RE = /\.(?:gov|edu|int)(?:\.[a-z]{2})?$/i;

const OFFICIAL_STANDARD_HOSTS = new Set([
  "w3.org",
  "ietf.org",
  "datatracker.ietf.org",
  "rfc-editor.org",
  "iso.org",
  "who.int",
  "unicode.org",
  "tc39.es",
]);

const AUTHORITATIVE_DOCS_HOSTS = new Set([
  "developer.mozilla.org",
  "learn.microsoft.com",
  "docs.aws.amazon.com",
  "cloud.google.com",
  "developers.cloudflare.com",
  "docs.github.com",
  "nodejs.org",
  "python.org",
  "typescriptlang.org",
  "react.dev",
  "vuejs.org",
  "vitejs.dev",
  "nextjs.org",
  "kubernetes.io",
  "postgresql.org",
  "sqlite.org",
  "platform.openai.com",
  "docs.anthropic.com",
  "docs.tavily.com",
  "arxiv.org",
]);

const COMMUNITY_HOSTS = new Set([
  "stackoverflow.com",
  "stackexchange.com",
  "reddit.com",
  "zhihu.com",
  "zhuanlan.zhihu.com",
  "medium.com",
  "dev.to",
  "juejin.cn",
  "v2ex.com",
  "quora.com",
  "news.ycombinator.com",
  "substack.com",
  "cnblogs.com",
  "segmentfault.com",
  "51cto.com",
  "csdn.net",
  "blog.csdn.net",
  "jianshu.com",
  "toutiao.com",
  "youtube.com",
  "bilibili.com",
]);

const ENTITY_STOPWORDS = new Set([
  "the", "and", "for", "with", "about", "from", "into", "over", "under", "that", "this", "these", "those",
  "what", "when", "where", "which", "who", "whom", "whose", "why", "how", "can", "could", "would", "should",
  "will", "shall", "may", "might", "must", "need", "help", "please", "draw", "create", "make", "build",
  "generate", "design", "write", "explain", "summarize", "summary", "outline", "mind", "map", "mindmap",
  "plan", "pro", "free", "new", "best", "top", "compare", "comparison", "overview", "guide", "tutorial",
  "features", "feature", "pricing", "price", "official", "website", "site", "docs", "doc", "documentation",
  "reference", "api", "sdk", "cli", "spec", "specification", "changelog", "release", "notes", "version",
  "expand", "subtopics", "subtopic", "topic", "topics", "branch", "branches", "node", "nodes", "rename",
  "layout", "theme", "palette", "style", "english", "chinese", "japanese", "french", "spanish", "german",
  "korean", "http", "https", "www", "com", "org", "net", "io", "dev", "app",
]);

const OFFICIAL_INTENT_RE = /(?:官网|官方|官方文档|文档|白皮书|手册|规范|标准|定价|价格|收费|套餐|版本|发布说明|更新日志|\b(?:official|documentation|docs|reference|spec(?:ification)?|changelog|release\s+notes|pricing|api|sdk|cli)\b)/iu;
const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u;
const PURE_STYLE_ZH_RE = /^(?:请)?(?:帮我)?(?:把(?:这张|当前)?(?:导图|画布)?)?(?:切换|换|改|调整)(?:成|为)?(?:思维导图|逻辑图|组织结构图?|括号图|时间轴|鱼骨图|树型?表格|矩阵图|极光|暖纸|霓虹|森林|彩虹|配色|主题|布局|结构)[^？?]*[。！!]?$/u;
const PURE_STYLE_EN_RE = /^(?:please\s+)?(?:switch|change|set|apply)\s+(?:the\s+)?(?:canvas\s+|map\s+)?(?:layout|structure|palette|theme|style)(?:\s+to)?\s+[\w\s-]{1,40}[.!]?$/i;
const VALID_SOURCE_TYPES = new Set<SearchSourceType>(["official", "docs", "community", "web"]);

class SearchQuotaReached extends Error {}

export type SearchSourceType = "official" | "docs" | "community" | "web";
export type SearchAngleKind = "primary" | "specs" | "cases" | "critique";
type SearchProvider = "pro_gateway" | "azure_bing" | "tavily";

export interface SearchSource {
  title: string;
  url: string;
  domain: string;
  sourceType: SearchSourceType;
  description?: string;
  angle?: SearchAngleKind;
  provider?: SearchProvider;
}

export interface SearchSourceContext {
  entityTokens?: string[];
  promptDomains?: string[];
  maxSources?: number;
  singleDomainTarget?: boolean;
  preserveDiversity?: boolean;
}

export interface SearchPlan {
  query: string;
  promptDomains: string[];
  entityTokens: string[];
  officialIntent: boolean;
}

export interface PlannedAngleQuery {
  angle: SearchAngleKind;
  query: string;
}

export function hasAzureBingGroundingConfig(env: Env): boolean {
  return Boolean(env.AZURE_BING_GROUNDING_ENDPOINT?.trim() && env.AZURE_BING_GROUNDING_API_KEY?.trim());
}

export function hasAnyWebSearchConfig(env: Env): boolean {
  return Boolean(hasAzureBingGroundingConfig(env) || (env.TAVILY_API_KEY?.trim() && env.DB));
}

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

function parseRootDomain(hostname: string): { rootDomain: string; primaryLabel: string; labels: string[] } {
  const host = normalizeHost(hostname);
  const labels = host.split(".").filter(Boolean);
  if (labels.length >= 3 && TWO_PART_TLDS.has(labels.slice(-2).join("."))) {
    return {
      rootDomain: labels.slice(-3).join("."),
      primaryLabel: labels[labels.length - 3],
      labels,
    };
  }
  if (labels.length >= 2) {
    return {
      rootDomain: labels.slice(-2).join("."),
      primaryLabel: labels[labels.length - 2],
      labels,
    };
  }
  return { rootDomain: host, primaryLabel: host, labels };
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Blocks private/loopback/link-local hosts so optional web reader enrichment is SSRF-safe.
 */
export function isPublicWebUrl(rawUrl: string): boolean {
  if (!URL.canParse(rawUrl)) return false;
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes(".")) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.startsWith("[") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^0\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return false;
  }
  return true;
}

export function extractPromptDomains(text: string): string[] {
  const domains: string[] = [];
  const seen = new Set<string>();
  const addDomain = (rawHost: string) => {
    const host = normalizeHost(rawHost.replace(/[),.;:!?]+$/, ""));
    if (!host || !host.includes(".") || host.length > 120 || seen.has(host)) return;
    seen.add(host);
    domains.push(host);
  };

  for (const match of text.matchAll(/https?:\/\/[^\s"'<>)\]}]+/gi)) {
    const candidate = match[0].replace(/[),.;:!?]+$/, "");
    if (!URL.canParse(candidate)) continue;
    const parsed = new URL(candidate);
    if (["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password) {
      addDomain(parsed.hostname);
    }
  }

  const withoutUrls = text.replace(/https?:\/\/[^\s"'<>)\]}]+/gi, " ");
  for (const match of withoutUrls.matchAll(/\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:com|org|net|io|dev|ai|app|cloud|gov|edu|cn|co|uk|jp|de|fr|sh|so|me|tech))\b/gi)) {
    addDomain(match[1]);
  }
  return domains.slice(0, 5);
}

export function cleanSearchQuery(raw: string): string {
  const original = raw.trim().replace(/\s+/gu, " ");
  if (!original) return "";

  let cleaned = original
    // Strip Chinese mind-map wrapper phrasing while keeping the core subject intact.
    .replace(/^(?:请|麻烦|能不能|可以)?(?:帮我|给我|替我)?(?:画一张|画一个|绘制一张|绘制一个|画|生成一张|生成一个|生成|做一张|做一个|创建一张|创建一个|整理一下|整理|梳理一下|梳理|总结一下|总结|分析一下|介绍一下)(?:关于)?\s*/u, "")
    .replace(/\s*(?:的)?(?:思维导图|脑图|导图|大纲|结构图|鱼骨图|时间轴)\s*[。？?！!]*$/u, "")
    // Strip English mind-map wrapper phrasing.
    .replace(/^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|help\s+me\s+)?(?:draw|create|generate|build|make|design)\s+(?:a\s+|an\s+)?(?:mind\s*map|map|diagram|outline)\s+(?:about|of|for|on)\s+/i, "")
    .replace(/[？?！!。]+$/u, "")
    .trim();

  if (cleaned.length < 2) cleaned = original;
  return cleaned.slice(0, 256);
}

export function extractEntityTokens(text: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const hasCjk = CJK_RE.test(text);

  const pushToken = (rawToken: string) => {
    const clean = normalizeToken(rawToken);
    if (clean.length < 2 || ENTITY_STOPWORDS.has(clean) || seen.has(clean)) return;
    seen.add(clean);
    tokens.push(clean);
  };

  for (const match of text.matchAll(/[「《"“]([^」》"”]{2,40})[」》"”]/gu)) {
    const inner = match[1].trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._ -]{1,39}$/.test(inner)) {
      for (const part of inner.split(/\s+/)) pushToken(part);
    }
  }

  const withoutUrls = text.replace(/https?:\/\/[^\s"'<>)\]}]+/gi, " ");
  for (const match of withoutUrls.matchAll(/\b[A-Za-z][A-Za-z0-9.+-]{1,31}\b/g)) {
    const token = match[0];
    const lower = token.toLowerCase();
    if (ENTITY_STOPWORDS.has(lower) || ENTITY_STOPWORDS.has(normalizeToken(token))) continue;
    const isProperOrTech =
      /[A-Z]/.test(token) ||
      /[0-9]/.test(token) ||
      token.includes(".") ||
      token.includes("+") ||
      hasCjk;
    if (isProperOrTech) pushToken(token);
  }

  return tokens.slice(0, 8);
}

function findTopicTitleWithParent(
  outline: unknown,
  targetTopicId: string,
): { title: string; parentTitle?: string } | null {
  const stack: Array<{ node: unknown; parentTitle?: string }> = [{ node: outline }];
  while (stack.length > 0) {
    const item = stack.pop()!;
    const node = item.node;
    if (!node || typeof node !== "object") continue;
    const obj = node as { id?: unknown; title?: unknown; children?: unknown };
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (obj.id === targetTopicId && title) {
      return { title, parentTitle: item.parentTitle };
    }
    if (Array.isArray(obj.children)) {
      for (const child of obj.children) {
        stack.push({ node: child, parentTitle: title || item.parentTitle });
      }
    }
  }
  return null;
}

function resolveRawSearchText(req: WorkerAiRequest): string {
  let text = req.prompt;
  if (!text || req.intent === "deepDive") {
    const found = findTopicTitleWithParent(req.context?.outline, req.targetTopicId);
    if (found) {
      // Preserve privacy for standard node shortcuts (send only the selected topic title);
      // include parent context only when the user explicitly triggers deepDive research.
      const contextual =
        req.intent === "deepDive" && found.parentTitle && found.parentTitle !== found.title
          ? `${found.parentTitle} ${found.title}`
          : found.title;
      text = text ? `${contextual} ${text}` : contextual;
    }
  }
  return text.trim().replace(/\s+/gu, " ").slice(0, 256);
}

export function buildSearchPlan(req: WorkerAiRequest): SearchPlan {
  const rawText = resolveRawSearchText(req);
  const promptDomains = extractPromptDomains(rawText);
  const query = cleanSearchQuery(rawText);
  const entityTokens = extractEntityTokens(query);
  const officialIntent = OFFICIAL_INTENT_RE.test(rawText) || promptDomains.length > 0;
  return { query, promptDomains, entityTokens, officialIntent };
}

/**
 * Decomposes a single topic query into up to 3 complementary research angles
 * (primary/specs, real-world benchmarks & cases, and pitfalls/counterpoints)
 * when running in deep research mode or `deepDive`.
 */
export function planMultiAngleSearchQueries(
  plan: SearchPlan,
  options?: { extraAngles?: readonly string[]; maxQueries?: number },
): PlannedAngleQuery[] {
  const base = plan.query.trim();
  if (!base) return [];
  const cap = Math.max(1, Math.min(4, options?.maxQueries ?? 3));
  const out: PlannedAngleQuery[] = [{ angle: "primary", query: base }];
  const seen = new Set<string>([base.toLowerCase()]);

  const pushUnique = (angle: SearchAngleKind, raw: string) => {
    const cleaned = cleanSearchQuery(raw).slice(0, 256);
    if (!cleaned || out.length >= cap) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ angle, query: cleaned });
  };

  // Honor router-provided angle queries first if supplied.
  for (const extra of options?.extraAngles ?? []) {
    pushUnique(out.length === 1 ? "cases" : "critique", extra);
  }

  if (out.length < cap && plan.promptDomains.length === 0) {
    const hasCjk = CJK_RE.test(base);
    const hasLatinEntities = plan.entityTokens.length > 0;
    if (hasCjk && hasLatinEntities) {
      // Bilingual expansion for Chinese tech/business queries with English entities -> unlocks primary EN benchmarks.
      pushUnique("cases", `${plan.entityTokens.slice(0, 4).join(" ")} architecture benchmark case study`);
    } else if (hasCjk) {
      pushUnique("cases", `${base} 实战案例 数据 对比`);
    } else {
      pushUnique("cases", `${base} benchmark case study metrics`);
    }
  }

  if (out.length < cap && plan.promptDomains.length === 0) {
    const hasCjk = CJK_RE.test(base);
    if (hasCjk && plan.entityTokens.length === 0) {
      pushUnique("critique", `${base} 局限性 踩坑 争议 风险`);
    } else if (hasCjk) {
      pushUnique("critique", `${plan.entityTokens.slice(0, 3).join(" ")} limitations pitfalls trade-offs`);
    } else {
      pushUnique("critique", `${base} limitations pitfalls criticism trade-offs`);
    }
  }

  return out;
}

function isPureInMapRequest(req: WorkerAiRequest): boolean {
  if (req.intent === "deepDive") return false;
  // Pitch pipeline operates strictly on the mindmap digest + user context (never mandatory Tavily pre-search).
  if (req.intent === "pitch_outline" || req.intent === "pitch_synthesize" || req.intent === "pitch_slide_op") {
    return true;
  }
  // Pure structural/visual shortcuts without an explicit written question operate only on the existing map.
  if (IN_MAP_SHORTCUT_INTENTS.has(req.intent) && !req.prompt) {
    return true;
  }
  const prompt = req.prompt.trim();
  if (!prompt) return false;
  if (extractPromptDomains(prompt).length > 0 || OFFICIAL_INTENT_RE.test(prompt)) return false;
  if (req.intent === "restyle" && prompt.length <= 80) {
    return true;
  }
  if (req.intent === "chat" && req.context?.outline && (PURE_STYLE_ZH_RE.test(prompt) || PURE_STYLE_EN_RE.test(prompt))) {
    return true;
  }
  return false;
}

function matchesEntityDomain(
  hostname: string,
  pathname: string,
  entityTokens: string[],
): boolean {
  if (!entityTokens.length) return false;
  const { rootDomain, primaryLabel, labels } = parseRootDomain(hostname);
  const cleanPrimary = normalizeToken(primaryLabel);

  for (const token of entityTokens) {
    if (token.length < 3 && token !== cleanPrimary) continue;
    if (cleanPrimary === token) return true;
    if (token.length >= 4 && cleanPrimary.length >= 4 && (cleanPrimary.startsWith(token) || token.startsWith(cleanPrimary))) {
      return true;
    }
    // Check official GitHub org/repo pages such as github.com/cloudflare/...
    if (rootDomain === "github.com") {
      const firstSegment = normalizeToken(pathname.split("/").filter(Boolean)[0] ?? "");
      if (firstSegment && firstSegment === token) return true;
    }
    // Check product subdomains on non-community hosts (e.g. cloudflare.pages.dev or docs.foo.com)
    if (!COMMUNITY_HOSTS.has(hostname) && !COMMUNITY_HOSTS.has(rootDomain)) {
      if (labels.some((label) => normalizeToken(label) === token)) return true;
    }
  }
  return false;
}

function hasDocsSubdomain(hostname: string): boolean {
  const host = normalizeHost(hostname);
  const { rootDomain } = parseRootDomain(host);
  return host !== rootDomain && DOCS_SUBDOMAIN_RE.test(host);
}

export function classifySearchSource(
  url: URL,
  context: Pick<SearchSourceContext, "entityTokens" | "promptDomains"> = {},
): SearchSourceType {
  const hostname = normalizeHost(url.hostname);
  const { rootDomain } = parseRootDomain(hostname);
  const promptDomains = context.promptDomains ?? [];
  const entityTokens = context.entityTokens ?? [];

  if (promptDomains.some((d) => hostname === d || hostname.endsWith(`.${d}`))) {
    return "official";
  }
  if (OFFICIAL_TLD_RE.test(hostname) || OFFICIAL_STANDARD_HOSTS.has(hostname) || OFFICIAL_STANDARD_HOSTS.has(rootDomain)) {
    return "official";
  }
  if (matchesEntityDomain(hostname, url.pathname, entityTokens)) {
    return "official";
  }
  if (COMMUNITY_HOSTS.has(hostname) || COMMUNITY_HOSTS.has(rootDomain)) {
    return "community";
  }
  if (
    AUTHORITATIVE_DOCS_HOSTS.has(hostname) ||
    hasDocsSubdomain(hostname) ||
    DOCS_PATH_RE.test(url.pathname)
  ) {
    return "docs";
  }
  return "web";
}

function isDeepOfficialOrDocs(source: SearchSource): boolean {
  if (source.sourceType !== "official" && source.sourceType !== "docs") return false;
  if (!URL.canParse(source.url)) return false;
  const parsed = new URL(source.url);
  return parsed.pathname.length > 1 || hasDocsSubdomain(parsed.hostname);
}

function scoreCandidate(
  source: SearchSource,
  parsedUrl: URL,
  rawScore: number | undefined,
  index: number,
  total: number,
): number {
  const hostname = normalizeHost(parsedUrl.hostname);
  const relevance = typeof rawScore === "number" && Number.isFinite(rawScore)
    ? Math.max(0, Math.min(1, rawScore))
    : Math.max(0, 1 - index / Math.max(total, 1)) * 0.6;

  let authority = 0;
  if (source.sourceType === "official") {
    authority += 0.55;
    if (hasDocsSubdomain(hostname) || DOCS_PATH_RE.test(parsedUrl.pathname)) {
      authority += 0.18;
    } else if (parsedUrl.pathname === "/" || parsedUrl.pathname === "") {
      authority -= 0.06;
    }
  } else if (source.sourceType === "docs") {
    authority += 0.30;
    if (hasDocsSubdomain(hostname)) authority += 0.08;
  } else if (source.sourceType === "community") {
    authority -= 0.18;
  }

  if (source.description && source.description.length >= 160) {
    authority += 0.04;
  }
  return relevance + authority;
}

export function normalizeSearchSources(
  items: unknown[],
  context: SearchSourceContext = {},
): SearchSource[] {
  const limit = context.maxSources ?? MAX_SOURCES;
  const candidates: Array<{ source: SearchSource; score: number; index: number; host: string }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object" || !("url" in item) || typeof item.url !== "string" || item.url.length > 1024) continue;
    const url = URL.canParse(item.url) ? new URL(item.url) : null;
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
    url.hash = "";
    if (seen.has(url.href)) continue;
    seen.add(url.href);

    const domain = normalizeHost(url.hostname);
    const title = "title" in item && typeof item.title === "string" ? item.title.trim().slice(0, 160) : "";
    const rawDesc =
      "content" in item && typeof item.content === "string"
        ? item.content
        : "description" in item && typeof item.description === "string"
          ? item.description
          : "";
    const description = rawDesc.trim().slice(0, MAX_DESCRIPTION_CHARS);
    const explicitType = "sourceType" in item && typeof item.sourceType === "string" && VALID_SOURCE_TYPES.has(item.sourceType as SearchSourceType)
      ? (item.sourceType as SearchSourceType)
      : undefined;
    const sourceType = explicitType ?? classifySearchSource(url, context);
    const rawScore = "score" in item && typeof item.score === "number" ? item.score : undefined;
    const angle =
      "angle" in item && (item.angle === "primary" || item.angle === "specs" || item.angle === "cases" || item.angle === "critique")
        ? item.angle
        : undefined;
    const provider =
      "provider" in item && (item.provider === "pro_gateway" || item.provider === "azure_bing" || item.provider === "tavily")
        ? item.provider
        : undefined;

    const source: SearchSource = {
      title: title || domain,
      url: url.href,
      domain,
      sourceType,
      ...(description && { description }),
      ...(angle ? { angle } : {}),
      ...(provider ? { provider } : {}),
    };
    candidates.push({
      source,
      score: scoreCandidate(source, url, rawScore, i, items.length),
      index: i,
      host: domain,
    });
  }

  // Keep persisted/caller order untouched when no ranking context is provided and items already fit.
  const shouldRank = Boolean(context.entityTokens?.length || context.promptDomains?.length || candidates.length > limit || candidates.some((c) => c.source.sourceType !== "web"));
  if (shouldRank) {
    candidates.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  }

  const maxPerHost = context.singleDomainTarget ? limit : context.preserveDiversity ? 2 : 3;
  const hostCounts = new Map<string, number>();
  const selected: SearchSource[] = [];
  const selectedUrls = new Set<string>();

  // In diversity mode (multi-angle deep research), reserve at least 1 top slot per distinct search angle first.
  if (context.preserveDiversity) {
    const representedAngles = new Set<SearchAngleKind>();
    for (const candidate of candidates) {
      const angle = candidate.source.angle;
      if (!angle || representedAngles.has(angle)) continue;
      const used = hostCounts.get(candidate.host) ?? 0;
      if (used >= maxPerHost) continue;
      representedAngles.add(angle);
      hostCounts.set(candidate.host, used + 1);
      selected.push(candidate.source);
      selectedUrls.add(candidate.source.url);
      if (selected.length === limit) return selected;
    }
  }

  for (const candidate of candidates) {
    if (selectedUrls.has(candidate.source.url)) continue;
    const used = hostCounts.get(candidate.host) ?? 0;
    if (used >= maxPerHost) continue;
    hostCounts.set(candidate.host, used + 1);
    selected.push(candidate.source);
    selectedUrls.add(candidate.source.url);
    if (selected.length === limit) break;
  }
  return selected;
}

function buildExcludeDomains(plan: SearchPlan): string[] {
  const excluded: string[] = [];
  for (const rawEntry of LOW_SIGNAL_DOMAINS) {
    const host = rawEntry.split("/")[0];
    const { rootDomain, primaryLabel } = parseRootDomain(host);
    const mentionedInPrompt =
      plan.promptDomains.some((d) => d === host || d === rootDomain) ||
      plan.entityTokens.some((t) => t === normalizeToken(primaryLabel));
    if (!mentionedInPrompt) excluded.push(host);
  }
  return excluded;
}

function findOfficialDomainCandidate(sources: SearchSource[], entityTokens: string[]): string | null {
  if (!entityTokens.length) return null;
  for (const source of sources) {
    if (source.sourceType !== "official") continue;
    if (!URL.canParse(source.url)) continue;
    const { rootDomain } = parseRootDomain(new URL(source.url).hostname);
    if (rootDomain && rootDomain !== "github.com" && !COMMUNITY_HOSTS.has(rootDomain)) {
      return rootDomain;
    }
  }
  return null;
}

function getDefaultEdgeCache(): Cache | null {
  try {
    return typeof caches !== "undefined" && "default" in caches
      ? (caches as unknown as { default: Cache }).default
      : null;
  } catch {
    return null;
  }
}

function normalizeCacheValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.trim().replace(/\s+/gu, " ").toLowerCase();
  }
  if (Array.isArray(value)) {
    const normalized = value.map(normalizeCacheValue);
    if (normalized.every((item) => typeof item === "string")) {
      return [...(normalized as string[])].sort();
    }
    return normalized;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) out[key] = normalizeCacheValue(val);
    }
    return out;
  }
  return value;
}

async function computeSearchCacheKey(namespace: string, payload: Record<string, unknown>): Promise<{ hex: string; request: Request }> {
  const canonical = JSON.stringify({ ns: namespace, payload: normalizeCacheValue(payload) });
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    hex: `${namespace}:${hex}`,
    request: new Request(`https://edge-cache.loomind.internal/${namespace}/${hex}`),
  };
}

async function readD1SearchCache(env: Env, cacheKey: string): Promise<unknown[] | null> {
  if (!env.DB) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT results_json AS resultsJson FROM ai_search_cache WHERE cache_key = ? AND expires_at_ms > ?",
    ).bind(cacheKey, Date.now()).first<{ resultsJson: string }>();
    if (!row?.resultsJson) return null;
    const parsed = JSON.parse(row.resultsJson);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    // Tolerate isolated test fixtures without migration 0029 (`ai_search_cache`).
    return null;
  }
}

async function writeD1SearchCache(
  env: Env,
  cacheKey: string,
  provider: string,
  query: string,
  results: unknown[],
): Promise<void> {
  if (!env.DB || results.length === 0) return;
  try {
    const now = Date.now();
    const serialized = JSON.stringify(results);
    if (serialized.length > 64 * 1024) return;
    await env.DB.prepare(
      `INSERT INTO ai_search_cache (cache_key, provider, query, results_json, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         results_json = excluded.results_json,
         created_at_ms = excluded.created_at_ms,
         expires_at_ms = excluded.expires_at_ms`,
    ).bind(cacheKey, provider, query.slice(0, 256), serialized, now, now + D1_SEARCH_CACHE_TTL_MS).run();
  } catch {
    // Best-effort cache write; never fail search when table is absent.
  }
}

async function reserveSearchCredit(env: Env, subject?: string): Promise<void> {
  if (subject) {
    const userBucket = `search:tavily:user:${subject}`;
    const [, userUpdate, monthlyReservation] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         VALUES (?, date('now'), 'pro', 0)
         ON CONFLICT(bucket_key, day_utc, tier) DO NOTHING`,
      ).bind(userBucket),
      env.DB.prepare(
        `UPDATE ai_usage_daily
         SET request_count = request_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro' AND request_count < ?
           AND COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = 'search:tavily' AND day_utc = date('now', 'start of month') AND tier = 'pro'), 0) < ?
         RETURNING request_count AS count`,
      ).bind(userBucket, USER_DAILY_SEARCH_LIMIT, MONTHLY_SEARCH_LIMIT),
      env.DB.prepare(
        `INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
         SELECT 'search:tavily', date('now', 'start of month'), 'pro', 1
         WHERE COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro'), 0) <= ?
           AND COALESCE((SELECT request_count FROM ai_usage_daily WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro'), 0) > 0
         ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET request_count = request_count + 1,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE request_count < ?`,
      ).bind(userBucket, USER_DAILY_SEARCH_LIMIT, userBucket, MONTHLY_SEARCH_LIMIT),
    ]);
    const userRows = (userUpdate as { results?: Array<{ count: number }> }).results ?? [];
    if (userRows.length === 0) {
      if (monthlyReservation.meta.changes) {
        await env.DB.prepare(
          `UPDATE ai_usage_daily SET request_count = MAX(0, request_count - 1) WHERE bucket_key = 'search:tavily' AND day_utc = date('now', 'start of month') AND tier = 'pro'`,
        ).run().catch(() => undefined);
      }
      throw new SearchQuotaReached();
    }
    if (!monthlyReservation.meta.changes) {
      await env.DB.prepare(
        `UPDATE ai_usage_daily SET request_count = MAX(0, request_count - 1) WHERE bucket_key = ? AND day_utc = date('now') AND tier = 'pro'`,
      ).bind(userBucket).run().catch(() => undefined);
      throw new SearchQuotaReached();
    }
    return;
  }

  const reservation = await env.DB.prepare(`INSERT INTO ai_usage_daily (bucket_key, day_utc, tier, request_count)
    VALUES ('search:tavily', date('now', 'start of month'), 'pro', 1)
    ON CONFLICT(bucket_key, day_utc, tier) DO UPDATE SET request_count = request_count + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE request_count < ?`)
    .bind(MONTHLY_SEARCH_LIMIT).run();
  if (!reservation.meta.changes) throw new SearchQuotaReached();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readUrlCitation(annotation: Record<string, unknown>, partText: string) {
  const citation = isRecord(annotation.url_citation) ? annotation.url_citation : annotation;
  const start = typeof annotation.start_index === "number" ? Math.max(0, annotation.start_index - 180) : 0;
  const end = typeof annotation.end_index === "number" ? annotation.end_index + 240 : 420;
  const content = typeof citation.snippet === "string" && citation.snippet
    ? citation.snippet
    : partText.slice(start, end).trim();
  return { url: citation.url, title: citation.title, content };
}

/**
 * Extracts normalized search candidates from Azure AI Foundry / Azure OpenAI Responses
 * Grounding with Bing Search responses (supporting `url_citation` annotations, `webPages.value`,
 * and JSON fallback arrays).
 */
export function parseAzureBingGroundingResponse(
  data: unknown,
  angle: SearchAngleKind = "primary",
): Array<Record<string, unknown>> {
  if (!data || typeof data !== "object") return [];
  const obj = data as Record<string, unknown>;
  const out: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  const pushCandidate = (url: unknown, title: unknown, content: unknown, score?: number) => {
    if (typeof url !== "string" || !url.trim() || seen.has(url.trim())) return;
    seen.add(url.trim());
    out.push({
      url: url.trim(),
      title: typeof title === "string" && title.trim() ? title.trim() : undefined,
      content: typeof content === "string" ? content.trim() : "",
      ...(typeof score === "number" ? { score } : {}),
      angle,
      provider: "azure_bing",
    });
  };

  // Format 1: Azure Bing Search / Foundry Search JSON (`webPages.value` or `results`)
  const webPages = obj.webPages as { value?: unknown[] } | undefined;
  if (Array.isArray(webPages?.value)) {
    webPages.value.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") return;
      const item = entry as Record<string, unknown>;
      pushCandidate(item.url, item.name ?? item.title, item.snippet ?? item.description, Math.max(0.5, 0.96 - idx * 0.05));
    });
  }
  if (Array.isArray(obj.results)) {
    obj.results.forEach((entry, idx) => {
      if (!entry || typeof entry !== "object") return;
      const item = entry as Record<string, unknown>;
      pushCandidate(item.url, item.title ?? item.name, item.content ?? item.snippet ?? item.description, typeof item.score === "number" ? item.score : Math.max(0.5, 0.95 - idx * 0.05));
    });
  }

  // Format 2: Azure AI Foundry / Azure OpenAI Responses API (`output[].content[].annotations[]` with `url_citation`)
  const summaryFragments: string[] = [];
  if (Array.isArray(obj.output)) {
    for (const block of obj.output) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (Array.isArray(b.content)) {
        for (const part of b.content) {
          if (!part || typeof part !== "object") continue;
          const p = part as Record<string, unknown>;
          const partText = typeof p.text === "string" ? p.text : "";
          if (partText) summaryFragments.push(partText);
          if (Array.isArray(p.annotations)) {
            for (const ann of p.annotations) {
              if (!ann || typeof ann !== "object") continue;
              const a = ann as Record<string, unknown>;
              const { url, title, content } = readUrlCitation(a, partText);
              pushCandidate(url, title, content, 0.92);
            }
          }
        }
      }
      // Also support `web_search_call` action sources when present
      const action = b.action as { sources?: unknown[] } | undefined;
      if (Array.isArray(action?.sources)) {
        for (const src of action.sources) {
          if (!src || typeof src !== "object") continue;
          const s = src as Record<string, unknown>;
          pushCandidate(s.url, s.title, s.snippet ?? summaryFragments.join(" ").slice(0, 400), 0.88);
        }
      }
    }
  }

  // Format 3: Chat Completions with `choices[0].message.annotations` or JSON array text
  if (out.length === 0 && Array.isArray(obj.choices)) {
    const msg = (obj.choices[0] as { message?: Record<string, unknown> } | undefined)?.message;
    const msgContent = typeof msg?.content === "string" ? msg.content : "";
    if (Array.isArray(msg?.annotations)) {
      for (const ann of msg.annotations) {
        if (!ann || typeof ann !== "object") continue;
        const a = ann as Record<string, unknown>;
        const citation = (a.url_citation && typeof a.url_citation === "object"
          ? (a.url_citation as Record<string, unknown>)
          : a);
        pushCandidate(citation.url, citation.title, msgContent.slice(0, 450), 0.9);
      }
    }
  }

  return out;
}

/**
 * Executes a web-grounded search via Azure AI Foundry / Azure OpenAI Grounding with Bing Search.
 * Uses Edge Cache + persistent D1 `ai_search_cache` to protect the user's Azure $50/mo credits.
 */
export async function executeAzureBingGrounding(
  env: Env,
  query: string,
  angle: SearchAngleKind,
  signal: AbortSignal,
  options?: { promptDomains?: string[]; ctx?: Pick<ExecutionContext, "waitUntil"> },
): Promise<Array<Record<string, unknown>>> {
  const rawEndpoint = env.AZURE_BING_GROUNDING_ENDPOINT?.trim();
  const apiKey = env.AZURE_BING_GROUNDING_API_KEY?.trim();
  if (!rawEndpoint || !apiKey) {
    throw new Error("Missing Azure Bing Grounding configuration");
  }

  const model = env.AZURE_BING_GROUNDING_MODEL?.trim() || "gpt-4.1-mini";
  const connectionId = env.AZURE_BING_CONNECTION_ID?.trim();
  const domainSuffix = options?.promptDomains?.length
    ? ` (${options.promptDomains.map((d) => `site:${d}`).join(" OR ")})`
    : "";
  const effectiveQuery = `${query}${domainSuffix}`.slice(0, 320);

  const cachePayload = {
    endpoint: rawEndpoint,
    model,
    query: effectiveQuery,
    angle,
  };
  const cache = getDefaultEdgeCache();
  const { hex: d1Key, request: edgeCacheReq } = await computeSearchCacheKey("azure-bing", cachePayload);

  if (cache) {
    try {
      const hit = await cache.match(edgeCacheReq);
      if (hit) {
        const parsed = await hit.json().catch(() => null);
        if (Array.isArray(parsed)) return parsed as Array<Record<string, unknown>>;
      }
    } catch {
      // Best-effort edge cache lookup
    }
  }

  const d1Hit = await readD1SearchCache(env, d1Key);
  if (d1Hit) {
    if (cache) {
      const res = new Response(JSON.stringify(d1Hit), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${TAVILY_CACHE_TTL_SECONDS}` },
      });
      const write = cache.put(edgeCacheReq, res).catch(() => undefined);
      if (options?.ctx) options.ctx.waitUntil(write);
      else await write;
    }
    return d1Hit as Array<Record<string, unknown>>;
  }

  signal.throwIfAborted();
  const normalizedBase = rawEndpoint.replace(/\/+$/, "");
  const isResponsesEndpoint = /\/responses(?:\?|$)/i.test(normalizedBase);
  const isDirectSearchEndpoint = /\/search(?:\?|$)/i.test(normalizedBase);
  const apiVersion = env.AZURE_BING_API_VERSION?.trim();
  let targetUrl = isResponsesEndpoint || isDirectSearchEndpoint
    ? normalizedBase
    : `${normalizedBase}/openai/v1/responses`;
  if (apiVersion && !targetUrl.includes("api-version=")) {
    targetUrl += `${targetUrl.includes("?") ? "&" : "?"}api-version=${encodeURIComponent(apiVersion)}`;
  }

  const response = isDirectSearchEndpoint
    ? await fetch(`${targetUrl}${targetUrl.includes("?") ? "&" : "?"}q=${encodeURIComponent(effectiveQuery)}&count=8`, {
        method: "GET",
        headers: {
          "Ocp-Apim-Subscription-Key": apiKey,
          "api-key": apiKey,
          Accept: "application/json",
        },
        redirect: "manual",
        signal,
      })
    : await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-key": apiKey,
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          tools: [
            connectionId
              ? { type: "bing_grounding", bing_grounding: { search_configurations: [{ connection_id: connectionId, count: 8 }] } }
              : { type: "web_search_preview" },
          ],
          input: `Search the web for authoritative, up-to-date facts, benchmarks, and primary sources about: ${effectiveQuery}. Cite exact source URLs with concise factual notes.`,
        }),
        redirect: "manual",
        signal,
      });

  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 429) throw new SearchQuotaReached();
    throw new Error(`Azure Bing Grounding HTTP ${response.status}`);
  }

  const data = await readJson(response, 384 * 1024, "Azure Bing grounding response too large", signal);
  const parsed = parseAzureBingGroundingResponse(data, angle);

  if (parsed.length > 0) {
    const writes: Array<Promise<unknown>> = [
      writeD1SearchCache(env, d1Key, "azure_bing", effectiveQuery, parsed),
    ];
    if (cache) {
      const cacheRes = new Response(JSON.stringify(parsed), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${TAVILY_CACHE_TTL_SECONDS}`,
        },
      });
      writes.push(cache.put(edgeCacheReq, cacheRes).catch(() => undefined));
    }
    const allWrites = Promise.all(writes);
    if (options?.ctx) options.ctx.waitUntil(allWrites);
    else await allWrites;
  }

  return parsed;
}

async function executeTavilyQuery(
  env: Env,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  subject?: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
  angle: SearchAngleKind = "primary",
): Promise<unknown[]> {
  const apiKey = env.TAVILY_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing Tavily API key");

  const cache = getDefaultEdgeCache();
  const { hex: d1Key, request: cacheKey } = await computeSearchCacheKey("tavily-search", payload);
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const parsed = await cached.json().catch(() => null);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Cache lookup is best-effort; proceed to D1/live search.
    }
  }

  const d1Hit = await readD1SearchCache(env, d1Key);
  if (d1Hit) {
    if (cache) {
      const cacheResponse = new Response(JSON.stringify(d1Hit), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${TAVILY_CACHE_TTL_SECONDS}`,
        },
      });
      const write = cache.put(cacheKey, cacheResponse).catch(() => undefined);
      if (ctx) ctx.waitUntil(write);
      else await write;
    }
    return d1Hit;
  }

  await reserveSearchCredit(env, subject);
  signal.throwIfAborted();
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 432 || response.status === 433) throw new SearchQuotaReached();
    throw new Error(`Tavily HTTP ${response.status}`);
  }
  const data = await readJson(response, 256 * 1024, "Web search response too large", signal);
  if (!data || typeof data !== "object" || !("results" in data) || !Array.isArray(data.results)) {
    throw new Error("Invalid web search response");
  }
  const tagged = data.results.map((item) =>
    item && typeof item === "object"
      ? { ...(item as Record<string, unknown>), angle, provider: "tavily" }
      : item,
  );
  const cacheWrites: Array<Promise<unknown>> = [];
  if (tagged.length > 0 && env.DB) {
    cacheWrites.push(writeD1SearchCache(env, d1Key, "tavily", String(payload.query ?? ""), tagged));
  }
  if (cache) {
    const cacheResponse = new Response(JSON.stringify(tagged), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${TAVILY_CACHE_TTL_SECONDS}`,
      },
    });
    cacheWrites.push(cache.put(cacheKey, cacheResponse).catch(() => undefined));
  }
  if (cacheWrites.length > 0) {
    const writePromise = Promise.all(cacheWrites);
    if (ctx) ctx.waitUntil(writePromise);
    else await writePromise;
  }
  return tagged;
}

/**
 * Best-effort Top-N clean page excerpt enrichment via an optional configured Web Reader
 * (e.g. `WEB_READER_BASE_URL=https://r.jina.ai`). Strictly public `http(s)` URLs only.
 */
export async function enrichTopSourcesWithReader(
  env: Env,
  sources: SearchSource[],
  signal: AbortSignal,
  maxFetch = 2,
): Promise<SearchSource[]> {
  const readerBase = env.WEB_READER_BASE_URL?.trim().replace(/\/+$/, "");
  if (!readerBase || sources.length === 0) return sources;
  const readerKey = env.WEB_READER_API_KEY?.trim();

  const targets = sources
    .map((source, idx) => ({ source, idx }))
    .filter(({ source }) => isPublicWebUrl(source.url) && (source.description?.length ?? 0) < 600)
    .slice(0, maxFetch);

  if (targets.length === 0) return sources;
  const enriched = [...sources];

  await Promise.all(
    targets.map(async ({ source, idx }) => {
      try {
        const readerSignal = AbortSignal.any([signal, AbortSignal.timeout(WEB_READER_TIMEOUT_MS)]);
        const targetUrl = `${readerBase}/${source.url}`;
        const res = await fetch(targetUrl, {
          method: "GET",
          headers: {
            Accept: "text/plain, text/markdown",
            ...(readerKey ? { Authorization: `Bearer ${readerKey}` } : {}),
          },
          redirect: "manual",
          signal: readerSignal,
        });
        if (!res.ok) {
          await res.body?.cancel();
          return;
        }
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        let text = "";
        let totalBytes = 0;
        try {
          while (totalBytes < WEB_READER_MAX_BYTES) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            text += decoder.decode(value, { stream: true });
          }
          text += decoder.decode();
        } finally {
          await reader.cancel().catch(() => {});
        }
        const cleaned = text
          .replace(/\r\n/g, "\n")
          .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
          .slice(0, MAX_DESCRIPTION_CHARS);
        if (cleaned.length > (source.description?.length ?? 0)) {
          enriched[idx] = { ...source, description: cleaned };
        }
      } catch {
        // Best-effort enrichment; keep original snippet on timeout/error.
      }
    }),
  );

  return enriched;
}

async function fetchSources(
  env: Env,
  plan: SearchPlan,
  signal: AbortSignal,
  options?: {
    subject?: string;
    ctx?: Pick<ExecutionContext, "waitUntil">;
    deepMode?: boolean;
    extraAngles?: readonly string[];
  },
): Promise<{ sources: SearchSource[]; providers: Array<"azure_bing" | "tavily"> }> {
  const excludeDomains = buildExcludeDomains(plan);
  const azureEnabled = hasAzureBingGroundingConfig(env);
  const tavilyEnabled = Boolean(env.TAVILY_API_KEY?.trim() && env.DB);
  const deepMode = Boolean(options?.deepMode);
  const maxSources = deepMode ? DEEP_MAX_SOURCES : MAX_SOURCES;
  const usedProviders = new Set<"azure_bing" | "tavily">();
  const context: SearchSourceContext = {
    entityTokens: plan.entityTokens,
    promptDomains: plan.promptDomains,
    singleDomainTarget: plan.promptDomains.length === 1,
    preserveDiversity: deepMode,
  };

  // Multi-angle deep research mode: fan out up to 3 complementary angles across Azure Bing Grounding & Tavily.
  if (deepMode) {
    const angleQueries = planMultiAngleSearchQueries(plan, {
      extraAngles: options?.extraAngles,
      maxQueries: 3,
    });
    const rawCombined: unknown[] = [];

    const angleTasks = angleQueries.map(async (aq) => {
      const results: unknown[] = [];
      let azureSucceeded = false;
      if (azureEnabled) {
        try {
          const bingItems = await executeAzureBingGrounding(env, aq.query, aq.angle, signal, {
            promptDomains: plan.promptDomains,
            ctx: options?.ctx,
          });
          if (bingItems.length > 0) {
            results.push(...bingItems);
            usedProviders.add("azure_bing");
            azureSucceeded = true;
          }
        } catch (err) {
          if (signal.aborted) throw err;
          // Fall through cleanly to Tavily when configured.
        }
      }
      // Run Tavily as fallback or as co-provider on primary angle for maximum accuracy & coverage.
      if (tavilyEnabled && (!azureSucceeded || aq.angle === "primary")) {
        try {
          const payload: Record<string, unknown> = {
            query: aq.query,
            search_depth: aq.angle === "primary" ? "advanced" : "basic",
            auto_parameters: false,
            max_results: aq.angle === "primary" ? TAVILY_RECALL_RESULTS : TAVILY_FOLLOWUP_RESULTS,
            include_answer: false,
            include_raw_content: false,
            ...(plan.promptDomains.length > 0
              ? { include_domains: plan.promptDomains }
              : excludeDomains.length > 0
                ? { exclude_domains: excludeDomains }
                : {}),
          };
          const tavilyItems = await executeTavilyQuery(env, payload, signal, options?.subject, options?.ctx, aq.angle);
          results.push(...tavilyItems);
          usedProviders.add("tavily");
        } catch (err) {
          if (signal.aborted) throw err;
          if (!azureSucceeded && aq.angle === "primary" && err instanceof SearchQuotaReached) {
            throw err;
          }
        }
      }
      return results;
    });

    const settled = await Promise.all(angleTasks);
    for (const batch of settled) rawCombined.push(...batch);
    let ranked = normalizeSearchSources(rawCombined, { ...context, maxSources });
    ranked = await enrichTopSourcesWithReader(env, ranked, signal, 2);
    return { sources: ranked, providers: Array.from(usedProviders) };
  }

  // Standard (auto) mode: prefer Azure Bing Grounding when configured, falling back to Tavily seamlessly.
  if (azureEnabled) {
    try {
      const bingRaw = await executeAzureBingGrounding(env, plan.query, "primary", signal, {
        promptDomains: plan.promptDomains,
        ctx: options?.ctx,
      });
      if (bingRaw.length > 0) {
        usedProviders.add("azure_bing");
        const ranked = normalizeSearchSources(bingRaw, { ...context, maxSources });
        return { sources: ranked, providers: Array.from(usedProviders) };
      }
    } catch (err) {
      if (signal.aborted) throw err;
      if (!tavilyEnabled) throw err;
      // Fall through to Tavily on Azure Bing error.
    }
  }

  const firstPayload: Record<string, unknown> = {
    query: plan.query,
    search_depth: "basic",
    auto_parameters: false,
    max_results: TAVILY_RECALL_RESULTS,
    include_answer: false,
    include_raw_content: false,
    ...(plan.promptDomains.length > 0
      ? { include_domains: plan.promptDomains }
      : excludeDomains.length > 0
        ? { exclude_domains: excludeDomains }
        : {}),
  };

  const firstRaw = await executeTavilyQuery(env, firstPayload, signal, options?.subject, options?.ctx, "primary");
  usedProviders.add("tavily");
  const firstRanked = normalizeSearchSources(firstRaw, { ...context, maxSources: TAVILY_RECALL_RESULTS });

  // Optional best-effort pass 2: when official docs are likely relevant and pass 1 lacks deep official pages,
  // target the discovered official root domain (or bias toward official docs) without ever failing the request.
  const deepOfficialCount = firstRanked.filter(isDeepOfficialOrDocs).length;
  const officialDomain = findOfficialDomainCandidate(firstRanked, plan.entityTokens);
  const needsOfficialFollowup =
    plan.promptDomains.length === 0 &&
    deepOfficialCount < 2 &&
    (Boolean(officialDomain) || (plan.officialIntent && firstRanked.filter((s) => s.sourceType === "official" || s.sourceType === "docs").length === 0));

  if (!needsOfficialFollowup) {
    return { sources: firstRanked.slice(0, maxSources), providers: Array.from(usedProviders) };
  }

  try {
    signal.throwIfAborted();
    const followupPayload: Record<string, unknown> = officialDomain
      ? {
          query: plan.query,
          search_depth: "basic",
          auto_parameters: false,
          max_results: TAVILY_FOLLOWUP_RESULTS,
          include_answer: false,
          include_raw_content: false,
          include_domains: [officialDomain],
        }
      : {
          query: `${plan.query} ${CJK_RE.test(plan.query) && !/[A-Za-z]/.test(plan.query) ? "官网 官方文档" : "official documentation"}`.slice(0, 256),
          search_depth: "basic",
          auto_parameters: false,
          max_results: TAVILY_FOLLOWUP_RESULTS,
          include_answer: false,
          include_raw_content: false,
          ...(excludeDomains.length > 0 ? { exclude_domains: excludeDomains } : {}),
        };

    const secondRaw = await executeTavilyQuery(env, followupPayload, signal, options?.subject, options?.ctx, "specs");
    return {
      sources: normalizeSearchSources([...secondRaw, ...firstRaw], {
        ...context,
        maxSources,
      }),
      providers: Array.from(usedProviders),
    };
  } catch {
    if (signal.aborted) throw signal.reason;
    return { sources: firstRanked.slice(0, maxSources), providers: Array.from(usedProviders) };
  }
}

export interface SearchBeforeGenerationOptions {
  /** Authenticated user subject for per-user daily Tavily quota enforcement. */
  subject?: string;
  /** Stage 1 grounding policy. When `"none"` or `"user_sources_only"`, search is skipped without error. */
  groundingPolicy?: "none" | "user_sources_only" | "web_verify";
  /** Optional Stage 1 rewritten search query. */
  searchQuery?: string;
  /** Optional complementary search angle queries (used in deep research mode). */
  searchAngles?: readonly string[];
  /** Explicit research mode (`"deep"` enables multi-angle search + Azure Bing/Tavily blending + optional reader). */
  researchMode?: "auto" | "deep" | "off";
  /** Optional Worker execution context for background cache writes. */
  ctx?: Pick<ExecutionContext, "waitUntil">;
}

export interface SearchBeforeGenerationResult {
  sources: SearchSource[];
  usedWebSearch: boolean;
  degraded: boolean;
  degradeReason?: string;
  providers?: SearchProvider[];
}

function getGatewaySearchPlan(req: WorkerAiRequest, rewrittenQuery?: string): SearchPlan {
  const pitch = req.pitchPayload;
  // The canonical digest starts with the map title. Its remaining lines may contain private notes.
  const pitchTopic = pitch?.slide?.headline || pitch?.outline?.deckTitle ||
    pitch?.signalDigest.match(/^# MINDMAP SIGNAL DIGEST: ([^\r\n]+)/u)?.[1] || pitch?.intent.goal;
  const text = (req.intent === "pitch_research_gap" && pitch?.gapQuery?.gapPrompt) ||
    rewrittenQuery?.trim() || pitchTopic || resolveRawSearchText(req) || req.confirmedIntentSpec?.topic ||
    (pitch ? pitch.intent.scenario.replaceAll("_", " ") : "mind mapping " + req.intent);
  const query = cleanSearchQuery(text);
  const promptDomains = extractPromptDomains(query);
  return { query, promptDomains, entityTokens: extractEntityTokens(query), officialIntent: OFFICIAL_INTENT_RE.test(query) };
}

function getGatewaySearchSources(data: unknown, plan: SearchPlan, deep: boolean): SearchSource[] {
  if (!isRecord(data) || data.error || data.incomplete_details ||
      (data.status !== undefined && data.status !== "completed") || !Array.isArray(data.output)) {
    throw new RequiredWebSearchError("INVALID_OUTPUT");
  }
  const output = data.output.filter(isRecord);
  const calls = output.filter((item) => item.type === "web_search_call" && item.status === "completed");
  const searched = calls.some(({ action }) => isRecord(action) && action.type === "search");
  if (!searched) throw new RequiredWebSearchError("INVALID_OUTPUT");

  const candidates: Array<{ url: unknown; title: unknown; content: unknown }> = [];
  for (const message of output) {
    if (message.type !== "message" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== "output_text" || !Array.isArray(part.annotations)) continue;
      const text = typeof part.text === "string" ? part.text : "";
      for (const annotation of part.annotations) {
        if (isRecord(annotation) && annotation.type === "url_citation") {
          candidates.push(readUrlCitation(annotation, text));
        }
      }
    }
  }
  // Prefer the cited title and snippet when the tool lists the same URL with less metadata.
  for (const call of calls) {
    if (!isRecord(call.action) || !Array.isArray(call.action.sources)) continue;
    for (const source of call.action.sources) {
      if (isRecord(source)) candidates.push({ url: source.url, title: source.title, content: source.snippet });
    }
  }
  const publicSources = candidates.filter((source) => typeof source.url === "string" && isPublicWebUrl(source.url));
  return normalizeSearchSources(publicSources, {
    ...plan,
    maxSources: deep ? DEEP_MAX_SOURCES : MAX_SOURCES,
    singleDomainTarget: plan.promptDomains.length === 1,
  }).map((source) => ({ ...source, provider: "pro_gateway" }));
}

/** Performs a fresh, mandatory tool call before a real Pro action. */
export async function searchWithProGateway(
  env: Env,
  req: WorkerAiRequest,
  emit: StreamEmit,
  signal: AbortSignal,
  options?: Pick<SearchBeforeGenerationOptions, "searchQuery" | "searchAngles" | "researchMode">,
): Promise<SearchBeforeGenerationResult> {
  signal.throwIfAborted();
  const isEn = Boolean(req.locale && !isChineseLocale(req.locale));
  const step = { id: req.intent === "pitch_research_gap" ? "pitch-gap-search" : "web-search", phase: "search" };
  const plan = getGatewaySearchPlan(req, options?.searchQuery);
  const deep = req.intent === "deepDive" || (options?.researchMode ?? req.researchMode ?? req.userIntentHints?.researchMode) === "deep";
  const query = deep
    ? planMultiAngleSearchQueries(plan, { extraAngles: options?.searchAngles }).map((item) => item.query).join("\n")
    : plan.query;
  emit("step", { ...step, status: "running", title: isEn ? "Searching web sources…" : "正在联网检索…", detail: plan.query });

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(GATEWAY_SEARCH_TIMEOUT_MS)]);
  try {
    if (!hasRealProConfig(env)) throw new RequiredWebSearchError("UPSTREAM_ERROR");
    const { baseUrl, apiKey, model } = resolveModelEndpointForIntent(env, "generate_map");
    const response = await abortable(fetch(`${baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      redirect: "manual",
      signal: deadline,
      body: JSON.stringify({
        model,
        tools: [{ type: "web_search_preview" }],
        tool_choice: "required",
        instructions: "Begin by running a keyword search with the web search tool for the supplied topic, even when you already know the URL. Use the search results to identify authoritative sources. Cite their exact URLs and provide concise factual notes.",
        input: query,
      }),
    }), deadline, (late) => cancelAiBody(late.body));
    if (!response.ok) {
      cancelAiBody(response.body);
      throw new RequiredWebSearchError("UPSTREAM_ERROR");
    }
    const text = await readAiText(response, deadline, 384 * 1024);
    const sources = getGatewaySearchSources(JSON.parse(text), plan, deep);
    deadline.throwIfAborted();
    emit("step", {
      ...step, status: "done", count: sources.length,
      title: isEn ? `Web search completed · ${sources.length} sources` : `联网检索完成 · ${sources.length} 个来源`,
      sources: sources.map(({ title, url, domain, sourceType }) => ({ title, url, domain, sourceType })),
    });
    return { sources, usedWebSearch: true, degraded: false, providers: ["pro_gateway"] };
  } catch (error) {
    signal.throwIfAborted();
    emit("step", { ...step, status: "error", title: isEn ? "Web search failed" : "联网检索失败" });
    if (deadline.aborted) throw new RequiredWebSearchError("UPSTREAM_TIMEOUT");
    if (error instanceof RequiredWebSearchError) throw error;
    if (error instanceof SyntaxError || error instanceof AiGenerationError) throw new RequiredWebSearchError("INVALID_OUTPUT");
    throw new RequiredWebSearchError("UPSTREAM_ERROR");
  }
}

export async function searchBeforeGenerationDetailed(
  env: Env,
  req: WorkerAiRequest,
  emit: StreamEmit,
  signal: AbortSignal,
  options?: SearchBeforeGenerationOptions,
): Promise<SearchBeforeGenerationResult> {
  const isEn = Boolean(req.locale && !isChineseLocale(req.locale));
  signal.throwIfAborted();
  if (isPureInMapRequest(req)) {
    return { sources: [], usedWebSearch: false, degraded: false };
  }

  const effectiveMode = options?.researchMode ?? req.researchMode ?? req.userIntentHints?.researchMode ?? "auto";
  const isDeepMode = effectiveMode === "deep" || req.intent === "deepDive";

  // Conditional grounding: skip web search completely when disabled or Stage 1 determines web verification is unnecessary.
  if (
    effectiveMode === "off" ||
    (!isDeepMode && (options?.groundingPolicy === "none" || options?.groundingPolicy === "user_sources_only"))
  ) {
    return { sources: [], usedWebSearch: false, degraded: false };
  }

  const basePlan = buildSearchPlan(req);
  const query = options?.searchQuery?.trim()
    ? cleanSearchQuery(options.searchQuery)
    : basePlan.query;
  if (!query) {
    return { sources: [], usedWebSearch: false, degraded: false };
  }
  const plan: SearchPlan = {
    ...basePlan,
    query,
    entityTokens: options?.searchQuery ? extractEntityTokens(query) : basePlan.entityTokens,
  };

  const step = { id: "web-search", phase: "search" };

  // Graceful degradation: missing search providers never blocks generation (no 503!)
  if (!hasAnyWebSearchConfig(env)) {
    const title = isEn
      ? "Web search unavailable; generating from model knowledge & your input"
      : "联网检索暂不可用，已基于模型知识与输入内容生成";
    emit("step", { ...step, status: "done", title, count: 0 });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason: "unconfigured" };
  }

  const runningTitle = isDeepMode
    ? (isEn ? "Deep-researching across multiple angles & primary sources…" : "正在多视角深度检索官方资料、案例与反方观点…")
    : (isEn ? "Searching official & web sources…" : "正在优先检索官网与网页资料…");
  emit("step", { ...step, status: "running", title: runningTitle, detail: plan.query });

  const timeoutMs = isDeepMode ? DEEP_SEARCH_TIMEOUT_MS : SEARCH_TIMEOUT_MS;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let onAbort: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const { sources, providers } = await Promise.race([
      fetchSources(env, plan, deadline, {
        subject: options?.subject,
        ctx: options?.ctx,
        deepMode: isDeepMode,
        extraAngles: options?.searchAngles,
      }),
      interrupted,
    ]);
    deadline.throwIfAborted();
    const count = sources.length;
    const officialCount = sources.filter((s) => s.sourceType === "official" || s.sourceType === "docs").length;
    const providerTag = providers.includes("azure_bing")
      ? (providers.includes("tavily") ? " · Bing + Tavily" : " · Azure Bing")
      : "";
    const title = count
      ? (isEn
        ? `Found ${count} web ${count === 1 ? "source" : "sources"}${officialCount > 0 ? ` (${officialCount} official/docs)` : ""}${providerTag}`
        : `找到 ${count} 个网页来源${officialCount > 0 ? `（含 ${officialCount} 个官方/文档）` : ""}${providerTag}`)
      : (isEn ? "No web sources found; using your input only" : "未找到网页来源，仅依据你的输入继续");
    emit("step", {
      ...step,
      status: "done",
      title,
      count,
      sources: sources.map(({ title, url, domain, sourceType }) => ({ title, url, domain, sourceType })),
    });
    return { sources, usedWebSearch: true, degraded: false, providers };
  } catch (error) {
    signal.throwIfAborted();
    // Graceful degradation on quota exhaustion, timeout, or upstream error — NEVER block generation!
    const degradeReason =
      error instanceof SearchQuotaReached
        ? "quota_reached"
        : deadline.aborted
          ? "timeout"
          : "upstream_error";
    const title =
      degradeReason === "quota_reached"
        ? (isEn
          ? "Web search quota reached; generating from model knowledge & your input"
          : "联网检索额度已用完，已基于模型知识与输入内容继续生成")
        : degradeReason === "timeout"
          ? (isEn
            ? "Web search timed out; generating from model knowledge & your input"
            : "联网检索超时，已基于模型知识与输入内容继续生成")
          : (isEn
            ? "Web search unavailable; generating from model knowledge & your input"
            : "联网检索暂不可用，已基于模型知识与输入内容继续生成");
    emit("step", { ...step, status: "done", title, count: 0 });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason };
  } finally {
    deadline.removeEventListener("abort", onAbort!);
  }
}

export interface PitchGapSearchOptions {
  subject: string;
  query: string;
  maxSearches?: 1 | 2;
  locale?: string;
}

/**
 * Bounded opt-in web search for `pitch_research_gap` (supports Azure Bing Grounding & Tavily).
 * Enforces a hard cap of `<= 2` search calls per request and respects global monthly quota.
 * Never throws on missing API key, quota exhaustion, or timeout — degrades gracefully instead.
 */
export async function searchPitchGapDetailed(
  env: Env,
  options: PitchGapSearchOptions,
  emit: StreamEmit,
  signal: AbortSignal,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): Promise<SearchBeforeGenerationResult> {
  const normalizedLocale = options.locale?.trim().toLowerCase() ?? "zh";
  const isEn = normalizedLocale !== "zh" && !normalizedLocale.startsWith("zh-");
  signal.throwIfAborted();
  const cleanQuery = cleanSearchQuery(options.query);
  if (!cleanQuery) {
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason: "empty_query" };
  }

  const step = { id: "pitch-gap-search", phase: "search" };
  if (!hasAnyWebSearchConfig(env)) {
    const title = isEn
      ? "Web search is not configured; returning honest gap guidance without web lookup"
      : "联网检索未配置，已返回无联网情况下的缺口核验建议";
    emit("step", { ...step, status: "done", title, count: 0 });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason: "unconfigured" };
  }

  const maxSearches = options.maxSearches === 2 ? 2 : 1;
  const plan: SearchPlan = {
    query: cleanQuery,
    promptDomains: extractPromptDomains(options.query),
    entityTokens: extractEntityTokens(cleanQuery),
    officialIntent: OFFICIAL_INTENT_RE.test(options.query),
  };

  emit("step", {
    ...step,
    status: "running",
    title: isEn ? "Researching evidence gap across web sources…" : "正在检索外部资料以核验缺口…",
    detail: cleanQuery,
  });

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
  let onAbort: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(deadline.reason);
    deadline.addEventListener("abort", onAbort, { once: true });
  });

  try {
    const excludeDomains = buildExcludeDomains(plan);
    const context: SearchSourceContext = {
      entityTokens: plan.entityTokens,
      promptDomains: plan.promptDomains,
      singleDomainTarget: plan.promptDomains.length === 1,
    };

    const runBounded = async (): Promise<SearchSource[]> => {
      if (hasAzureBingGroundingConfig(env)) {
        try {
          const bingRaw = await executeAzureBingGrounding(env, plan.query, "primary", deadline, {
            promptDomains: plan.promptDomains,
            ctx,
          });
          if (bingRaw.length > 0) {
            return normalizeSearchSources(bingRaw, { ...context, maxSources: MAX_SOURCES });
          }
        } catch (err) {
          if (deadline.aborted) throw err;
          if (!env.TAVILY_API_KEY?.trim() || !env.DB) throw err;
        }
      }

      const firstPayload: Record<string, unknown> = {
        query: plan.query,
        search_depth: "basic",
        auto_parameters: false,
        max_results: TAVILY_RECALL_RESULTS,
        include_answer: false,
        include_raw_content: false,
        ...(plan.promptDomains.length > 0
          ? { include_domains: plan.promptDomains }
          : excludeDomains.length > 0
            ? { exclude_domains: excludeDomains }
            : {}),
      };

      const firstRaw = await executeTavilyQuery(env, firstPayload, deadline, options.subject, ctx, "primary");
      const firstRanked = normalizeSearchSources(firstRaw, { ...context, maxSources: TAVILY_RECALL_RESULTS });
      if (maxSearches < 2 || firstRanked.filter(isDeepOfficialOrDocs).length >= 2) {
        return firstRanked.slice(0, MAX_SOURCES);
      }
      const officialDomain = findOfficialDomainCandidate(firstRanked, plan.entityTokens);
      try {
        deadline.throwIfAborted();
        const secondPayload: Record<string, unknown> = officialDomain
          ? {
              query: plan.query,
              search_depth: "basic",
              auto_parameters: false,
              max_results: TAVILY_FOLLOWUP_RESULTS,
              include_answer: false,
              include_raw_content: false,
              include_domains: [officialDomain],
            }
          : {
              query: `${plan.query} ${CJK_RE.test(plan.query) && !/[A-Za-z]/.test(plan.query) ? "权威 数据 报告" : "benchmark report statistics"}`.slice(0, 256),
              search_depth: "basic",
              auto_parameters: false,
              max_results: TAVILY_FOLLOWUP_RESULTS,
              include_answer: false,
              include_raw_content: false,
              ...(excludeDomains.length > 0 ? { exclude_domains: excludeDomains } : {}),
            };
        const secondRaw = await executeTavilyQuery(env, secondPayload, deadline, options.subject, ctx, "specs");
        return normalizeSearchSources([...secondRaw, ...firstRaw], { ...context, maxSources: MAX_SOURCES });
      } catch {
        if (signal.aborted) throw signal.reason;
        return firstRanked.slice(0, MAX_SOURCES);
      }
    };

    const sources = await Promise.race([runBounded(), interrupted]);
    deadline.throwIfAborted();
    emit("step", {
      ...step,
      status: "done",
      title: sources.length > 0
        ? (isEn ? `Found ${sources.length} web source(s) for evidence gap` : `找到 ${sources.length} 个相关网页来源`)
        : (isEn ? "No matching web sources found for this gap" : "未检索到匹配的外部网页来源"),
      count: sources.length,
      sources: sources.map(({ title, url, domain, sourceType }) => ({ title, url, domain, sourceType })),
    });
    return { sources, usedWebSearch: true, degraded: false };
  } catch (error) {
    signal.throwIfAborted();
    const degradeReason =
      error instanceof SearchQuotaReached
        ? "quota_reached"
        : deadline.aborted
          ? "timeout"
          : "upstream_error";
    emit("step", {
      ...step,
      status: "done",
      title: isEn ? "Web search unavailable; returning gap guidance" : "联网检索暂不可用，已降级返回核验建议",
      count: 0,
    });
    return { sources: [], usedWebSearch: false, degraded: true, degradeReason };
  } finally {
    deadline.removeEventListener("abort", onAbort!);
  }
}
