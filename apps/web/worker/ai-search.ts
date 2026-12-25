import { isChineseLocale } from "@mindmap/core/i18n";
import { abortable, AiGenerationError, AI_STREAM_LIMITS, cancelAiBody, readAiText, RequiredWebSearchError } from "./ai-lifecycle.js";
import { hasRealProConfig, resolveModelEndpointForIntent, type StreamEmit, type WorkerAiRequest } from "./ai-providers.js";
import { readSseFrames } from "./sse.js";

const MAX_SOURCES = 8;
const DEEP_MAX_SOURCES = 12;
const MAX_X_SOURCES = 4;
const MAX_DESCRIPTION_CHARS = 2_000;
const MAX_STEP_DESCRIPTION_CHARS = 400;
const MAX_STEP_BRIEF_CHARS = 2_000;
const STANDARD_MAX_RESEARCH_BRIEF_CHARS = 1_800;
const DEEP_MAX_RESEARCH_BRIEF_CHARS = 3_600;
const GPT_SEARCH_TIMEOUT_MS = 60_000;
const GROK_SEARCH_TIMEOUT_MS = 120_000;
const SEARCH_RESPONSE_BYTES = 384 * 1024;
const SEARCH_STREAM_FRAME_BYTES = 2 * 1024 * 1024;
const SEARCH_CACHE_TTL_MS = 20 * 60 * 1000;
const SEARCH_CACHE_TTL_SEC = 20 * 60;
const SEARCH_CACHE_MAX_ENTRIES = 128;
const SEARCH_CACHE_VERSION = "v2";
const SEARCH_TERMINAL_EVENTS = new Set(["response.completed", "response.failed", "response.incomplete", "error"]);
const X_SEARCH_TOOLS = new Set(["x_search", "x_keyword_search", "x_semantic_search"]);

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
  "arxiv.org",
  "nature.com",
  "science.org",
  "ieee.org",
  "acm.org",
  "britannica.com",
  "wikipedia.org",
  "en.wikipedia.org",
  "zh.wikipedia.org",
  "nasa.gov",
  "science.nasa.gov",
  "moma.org",
  "metmuseum.org",
  "nga.gov",
  "nationalgallery.org.uk",
  "vangoghmuseum.nl",
  "louvre.fr",
  "dpm.org.cn",
  "britishmuseum.org",
  "musee-orangerie.fr",
  "artic.edu",
]);

const LOW_SIGNAL_SEO_HOSTS = new Set([
  "pinterest.com",
  "pinterest.co.uk",
  "slideshare.net",
  "scribd.com",
  "chegg.com",
  "coursehero.com",
  "baidu.com",
  "baijiahao.baidu.com",
  "sohu.com",
  "163.com",
  "360doc.com",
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

const SOCIAL_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com"]);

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
const VALID_SOURCE_TYPES = new Set<SearchSourceType>(["official", "docs", "community", "social", "web"]);
const IMAGE_URL_EXT_RE = /\.(?:png|jpe?g|webp|gif)(?:[?#]|$)/i;
const DIRECT_IMAGE_HOSTS = new Set([
  "images-assets.nasa.gov",
  "images.unsplash.com",
  "images.pexels.com",
  "upload.wikimedia.org",
  "i.imgur.com",
  "lh3.googleusercontent.com",
]);
const IMAGE_FORMAT_QUERY_RE = /[?&](?:fm|format)=(?:jpe?g|png|webp|gif)\b/i;
const IMAGE_CDN_SUBDOMAIN_RE = /^(?:images|img|cdn)\./i;
const LOW_QUALITY_IMAGE_PATH_RE = /(?:^|\/)(?:favicon(?:\.[^/?#]*)?|apple-touch-icon[^/?#]*|android-chrome[^/?#]*|mstile[^/?#]*|sprite(?:s|sheet)?[^/?#]*|blank|spacer|pixel|tracking|beacon|1x1|logo[-_.]?(?:dark|light|white|black|small|header|footer)?|watermark|placeholder|no[-_]?image|default[-_]?avatar)(?:\.[a-z0-9]+)?$/i;
const LOW_QUALITY_IMAGE_EXT_RE = /\.(?:ico|svg|cur)(?:[?#]|$)/i;
const LOW_QUALITY_IMAGE_SEGMENT_RE = /\/(?:favicons?|avatars?|sprites?|emojis?|badges?|icons?|banners?|ads?|advert(?:s|ising)?|trackers?)\//i;
const LOW_QUALITY_IMAGE_HOST_RE = /^(?:pixel|track|tracking|metrics|analytics|ads|adservice|doubleclick)\./i;
const IMAGE_DIM_PATH_RE = /(?:^|[/_-])(\d{1,4})x(\d{1,4})(?=[/_.-]|$)/g;
const IMAGE_ASPECT_LABELS = new Set(["4x3", "3x4", "16x9", "9x16", "3x2", "2x3", "4x5", "5x4"]);
const IMAGE_DEDUPE_VARIANT_PARAMS = new Set([
  "w", "width", "h", "height", "size", "s", "q", "quality",
  "dpr", "fit", "crop", "auto", "fm", "format", "resize", "scale", "zoom",
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
]);
const GROK_MODEL_RE = /\bgrok\b/i;

export type SearchSourceType = "official" | "docs" | "community" | "social" | "web";
export type SearchAngleKind = "primary" | "specs" | "cases" | "critique";
export type SearchDescriptionKind = "snippet" | "context_excerpt";
type SearchProvider = "pro_gateway" | "grok_web" | "grok_x";

export interface SearchSource {
  title: string;
  url: string;
  domain: string;
  sourceType: SearchSourceType;
  description?: string;
  descriptionKind?: SearchDescriptionKind;
  angle?: SearchAngleKind;
  provider?: SearchProvider;
  imageUrl?: string;
}

export interface SearchAngleCoverage {
  angle: SearchAngleKind;
  query: string;
  sourceCount: number;
  status: "ok" | "empty" | "error";
}

export interface SearchImageResult {
  imageUrl: string;
  sourceUrl?: string;
  title?: string;
  domain: string;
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

export interface ResolvedSearchEndpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
  toolMode: "web_search_preview" | "web_search";
}

export function resolvePrimarySearchEndpoint(env: Env): ResolvedSearchEndpoint | null {
  const explicitModel = env.PRO_SEARCH_MODEL?.trim();
  const explicitBase = env.PRO_SEARCH_BASE_URL?.trim();
  const explicitKey = env.PRO_SEARCH_API_KEY?.trim();
  const fallback = hasRealProConfig(env) ? resolveModelEndpointForIntent(env, "generate_map") : null;

  const baseUrl = (explicitBase || fallback?.baseUrl || "").replace(/\/+$/, "");
  const apiKey = explicitKey || fallback?.apiKey || "";
  const model = explicitModel || fallback?.model || "";
  if (!baseUrl || !apiKey || !model) return null;

  const explicitTool = env.PRO_SEARCH_TOOL?.trim().toLowerCase();
  const toolMode: "web_search_preview" | "web_search" =
    explicitTool === "web_search" || (!explicitTool && GROK_MODEL_RE.test(model))
      ? "web_search"
      : "web_search_preview";

  return { baseUrl, apiKey, model, toolMode };
}

/**
 * Resolves the Grok media/social search endpoint (`web_search` with `enable_image_search: true`
 * and `x_search`). Uses `PRO_MEDIA_SEARCH_*` when explicitly set, or automatically reuses
 * `PRO_CRITIC_*` when `PRO_CRITIC_MODEL` is a Grok model (e.g. `grok-4.7`).
 */
export function resolveGrokMediaSearchEndpoint(
  env: Env,
): { baseUrl: string; apiKey: string; model: string } | null {
  const explicitModel = env.PRO_MEDIA_SEARCH_MODEL?.trim();
  const criticModel = env.PRO_CRITIC_MODEL?.trim();
  const model = explicitModel || (criticModel && GROK_MODEL_RE.test(criticModel) ? criticModel : "");
  if (!model) return null;

  const baseUrl = (
    env.PRO_MEDIA_SEARCH_BASE_URL?.trim() ||
    env.PRO_CRITIC_BASE_URL?.trim() ||
    env.PRO_LLM_BASE_URL?.trim() ||
    ""
  ).replace(/\/+$/, "");
  const apiKey =
    env.PRO_MEDIA_SEARCH_API_KEY?.trim() ||
    env.PRO_CRITIC_API_KEY?.trim() ||
    env.PRO_LLM_API_KEY?.trim() ||
    "";
  if (!baseUrl || !apiKey) return null;

  return { baseUrl, apiKey, model };
}

export function hasGrokMediaSearchConfig(env: Env): boolean {
  return resolveGrokMediaSearchEndpoint(env) !== null;
}

export function isImageSearchRequired(env: Env): boolean {
  if (!hasGrokMediaSearchConfig(env)) return false;
  return env.PRO_IMAGE_SEARCH_REQUIRED?.trim().toLowerCase() === "true";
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

function isBlockedIpv4Host(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const nums = parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) return true;
  const [a, b, c] = nums;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  // Carrier-Grade NAT (100.64.0.0/10)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // IETF Protocol Assignments (192.0.0.0/24)
  if (a === 192 && b === 0 && c === 0) return true;
  // Benchmarking (198.18.0.0/15)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // Multicast & Reserved (224.0.0.0/4 – 255.255.255.255)
  if (a >= 224) return true;
  return false;
}

/**
 * Blocks private/loopback/link-local/CGNAT/reserved hosts so external citations and image URLs are SSRF-safe.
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
    isBlockedIpv4Host(host)
  ) {
    return false;
  }
  return true;
}

export function isPublicHttpsImageUrl(rawUrl: string): boolean {
  if (!rawUrl || !isPublicWebUrl(rawUrl)) return false;
  const parsed = new URL(rawUrl);
  return parsed.protocol === "https:";
}

export function isLowQualityImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (LOW_QUALITY_IMAGE_HOST_RE.test(hostname)) return true;
    if (LOW_QUALITY_IMAGE_EXT_RE.test(pathname)) return true;
    if (LOW_QUALITY_IMAGE_PATH_RE.test(pathname)) return true;
    if (LOW_QUALITY_IMAGE_SEGMENT_RE.test(pathname)) return true;
    // Filter explicit tiny thumbnails/icons or extreme aspect-ratio banners (e.g. ?w=32 or ?w=1200&h=80)
    let explicitWidth: number | undefined;
    let explicitHeight: number | undefined;
    for (const key of ["w", "width", "h", "height", "size", "s"]) {
      const val = parsed.searchParams.get(key);
      if (val && /^\d{1,4}$/.test(val)) {
        const px = Number(val);
        if (px > 0 && px < 100) return true;
        if (key === "w" || key === "width") explicitWidth = px;
        if (key === "h" || key === "height") explicitHeight = px;
      }
    }
    if (explicitWidth && explicitHeight) {
      const ratio = Math.max(explicitWidth, explicitHeight) / Math.min(explicitWidth, explicitHeight);
      if (ratio > 5) return true;
    }
    for (const [, widthLabel, heightLabel] of pathname.matchAll(IMAGE_DIM_PATH_RE)) {
      if (IMAGE_ASPECT_LABELS.has(`${widthLabel}x${heightLabel}`)) continue;
      const width = Number(widthLabel);
      const height = Number(heightLabel);
      if ((width > 0 && width < 100) || (height > 0 && height < 100)) return true;
      if (width >= 100 && height >= 100 && Math.max(width, height) / Math.min(width, height) > 5) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function normalizeImageDedupeKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase();
    // Collapse Wikimedia Commons thumbnail URLs (`/thumb/a/ab/File.jpg/800px-File.jpg`)
    // across both `upload.wikimedia.org` and `thumb.wikimedia.org` onto the canonical original
    // asset path so different preview widths or mirror hosts of the same file deduplicate cleanly.
    if (parsed.hostname === "upload.wikimedia.org" || parsed.hostname === "thumb.wikimedia.org") {
      parsed.hostname = "upload.wikimedia.org";
      const thumbMatch = parsed.pathname.match(/^(\/wikipedia\/[^/]+)\/thumb\/([^/]+\/[^/]+\/[^/]+)\/[^/]+$/);
      if (thumbMatch) {
        parsed.pathname = `${thumbMatch[1]}/${thumbMatch[2]}`;
      }
    }
    const kept = [...parsed.searchParams.entries()]
      .filter(([key]) => !IMAGE_DEDUPE_VARIANT_PARAMS.has(key.toLowerCase()))
      .sort(([a], [b]) => a.localeCompare(b));
    parsed.search = "";
    for (const [k, v] of kept) parsed.searchParams.append(k, v);
    return parsed.href;
  } catch {
    return rawUrl.trim();
  }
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

const BARE_MEDIA_ACTION_RE = /^(?:请|麻烦|能不能|可以|再)?(?:帮我|给我|替我|为)?(?:这(?:张|个|幅)?(?:思维)?导图|当前(?:导图|节点|分支|主题)|本图|导图|节点|分支|上面|这里|它们|它)?(?:再)?(?:多|新)?(?:添加|加上|加|插入|配|配上|配几张|加几张|加几幅|找|搜|搜索|获取|补|补充|附|附上|贴|放|展示|提供)?(?:一下|一些|几张|几幅|若干|[一二两三四五六七八九十百\d]+(?:张|幅|个)?)?(?:相关的?|合适的?|高清的?|清晰的?|真实的?|匹配的?|漂亮的?|好看的?)?(?:图片|配图|插图|照片|实拍|画作|图像|示意图|图|封面|海报)(?:吧|吗|呢|呀|哦|啊)?[。？?！!.,\s]*$/iu;
const BARE_MEDIA_ACTION_EN_RE = /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|help\s+me\s+)?(?:add|insert|attach|include|find|search(?:\s+for)?|get|fetch|show|give(?:\s+me)?|put|place)\s+(?:some\s+|a\s+few\s+|more\s+|\d+\s+|one\s+|two\s+|three\s+|four\s+|five\s+)?(?:relevant\s+|related\s+|matching\s+|high[- ]res(?:olution)?\s+|real\s+)?(?:images?|photos?|pictures?|visuals?|illustrations?|diagrams?)(?:\s+(?:to|for|on|into|in)\s+(?:this|the|current|my)?\s*(?:mind\s*map|map|topic|node|nodes|branch|branches|it|them))?[.?!\s]*$/i;

export function isBareMediaActionQuery(raw: string): boolean {
  const normalized = raw.trim().replace(/\s+/gu, " ");
  if (!normalized) return true;
  if (BARE_MEDIA_ACTION_RE.test(normalized) || BARE_MEDIA_ACTION_EN_RE.test(normalized)) {
    return true;
  }
  const stripped = normalized
    .replace(/(?:请|麻烦|能不能|可以|帮我|给我|替我|为|把|将|给|这(?:张|个|幅)?(?:思维)?导图|当前(?:导图|节点|分支|主题)|本图|导图|节点|分支|添加|加上|插入|配上|配图|插图|图片|照片|实拍|画作|图像|示意图|封面|海报|搜索|查找|寻找|获取|补充|附上|展示|提供|一下|一些|几张|几幅|若干|[一二两三四五六七八九十百\d]+(?:张|幅|个)|相关|合适|高清|清晰|真实|匹配|吧|吗|呢|呀|哦|啊|图|加|配|找|搜)/giu, " ")
    .replace(/\b(?:please|can|could|you|help|me|add|insert|attach|include|find|search|for|get|fetch|show|give|put|place|some|a|few|more|one|two|three|four|five|relevant|related|matching|high|res|resolution|real|images?|photos?|pictures?|visuals?|illustrations?|diagrams?|to|on|into|in|this|the|current|my|mind|map|mindmap|topic|topics|node|nodes|branch|branches|it|them)\b/gi, " ")
    .replace(/[\d\s,，.。!！?？:：;；\-_/()（）【】[\]「」《》"'`~]+/gu, "")
    .trim();
  return stripped.length === 0;
}

function findOutlineTopicContext(
  outline: unknown,
  targetTopicId?: string,
): { rootTitle?: string; targetTitle?: string; parentTitle?: string } {
  if (!outline || typeof outline !== "object" || Array.isArray(outline)) return {};
  const rootObj = outline as { id?: unknown; title?: unknown; children?: unknown };
  const rootTitle = typeof rootObj.title === "string" && rootObj.title.trim() ? rootObj.title.trim() : undefined;
  if (targetTopicId) {
    const found = findTopicTitleWithParent(outline, targetTopicId);
    if (found) {
      return { rootTitle, targetTitle: found.title, parentTitle: found.parentTitle };
    }
  }
  return { rootTitle };
}

function resolveAnchoredOutlineTitle(req: WorkerAiRequest): string | undefined {
  const ctx = findOutlineTopicContext(req.context?.outline, req.targetTopicId);
  if (ctx.targetTitle && ctx.rootTitle && ctx.targetTitle !== ctx.rootTitle) {
    return `${ctx.rootTitle} ${ctx.targetTitle}`;
  }
  return ctx.targetTitle ?? ctx.rootTitle;
}

function resolveRawSearchText(req: WorkerAiRequest): string {
  let text = req.prompt.trim();
  if (!text || req.intent === "deepDive") {
    const found = findTopicTitleWithParent(req.context?.outline, req.targetTopicId);
    if (found) {
      const contextual =
        req.intent === "deepDive" && found.parentTitle && found.parentTitle !== found.title
          ? `${found.parentTitle} ${found.title}`
          : found.title;
      text = text ? `${contextual} ${text}` : contextual;
    }
  } else if (req.intent === "chat" && isBareMediaActionQuery(text)) {
    const anchored = resolveAnchoredOutlineTitle(req);
    if (anchored) text = anchored;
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

  for (const extra of options?.extraAngles ?? []) {
    pushUnique(out.length === 1 ? "cases" : "critique", extra);
  }

  if (out.length < cap && plan.promptDomains.length === 0) {
    const hasCjk = CJK_RE.test(base);
    const hasLatinEntities = plan.entityTokens.length > 0;
    if (hasCjk && hasLatinEntities) {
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
    if (rootDomain === "github.com") {
      const firstSegment = normalizeToken(pathname.split("/").filter(Boolean)[0] ?? "");
      if (firstSegment && firstSegment === token) return true;
    }
    if (!COMMUNITY_HOSTS.has(hostname) && !COMMUNITY_HOSTS.has(rootDomain) && !SOCIAL_HOSTS.has(hostname)) {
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

  if (SOCIAL_HOSTS.has(hostname) || SOCIAL_HOSTS.has(rootDomain)) {
    return "social";
  }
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

function scoreCandidate(
  source: SearchSource,
  parsedUrl: URL,
  rawScore: number | undefined,
  index: number,
  total: number,
  entityTokens?: readonly string[],
): number {
  const hostname = normalizeHost(parsedUrl.hostname);
  const { rootDomain } = parseRootDomain(hostname);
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
  } else if (source.sourceType === "social") {
    authority += 0.06;
  } else if (source.sourceType === "community") {
    authority -= 0.18;
  }

  if (LOW_SIGNAL_SEO_HOSTS.has(hostname) || LOW_SIGNAL_SEO_HOSTS.has(rootDomain)) {
    authority -= 0.24;
  }

  if (entityTokens && entityTokens.length > 0 && source.title) {
    const titleLower = source.title.toLowerCase();
    let entityHits = 0;
    for (const token of entityTokens) {
      if (token.length >= 2 && titleLower.includes(token)) entityHits += 1;
    }
    if (entityHits > 0) {
      authority += Math.min(0.12, entityHits * 0.04);
    }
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
    if (!item || typeof item !== "object" || !("url" in item) || typeof item.url !== "string") continue;
    const url = URL.canParse(item.url) ? new URL(item.url) : null;
    if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) continue;
    if (!isPublicWebUrl(url.href)) continue;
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
    const descriptionKind =
      "descriptionKind" in item && (item.descriptionKind === "snippet" || item.descriptionKind === "context_excerpt")
        ? item.descriptionKind
        : undefined;
    const angle =
      "angle" in item && (item.angle === "primary" || item.angle === "specs" || item.angle === "cases" || item.angle === "critique")
        ? item.angle
        : undefined;
    const provider =
      "provider" in item && (item.provider === "pro_gateway" || item.provider === "grok_web" || item.provider === "grok_x")
        ? item.provider
        : undefined;
    const imageUrl =
      "imageUrl" in item && typeof item.imageUrl === "string" && isPublicHttpsImageUrl(item.imageUrl.trim())
        ? item.imageUrl.trim()
        : undefined;

    const source: SearchSource = {
      title: title || domain,
      url: url.href,
      domain,
      sourceType,
      ...(description && { description }),
      ...(description && descriptionKind ? { descriptionKind } : {}),
      ...(angle ? { angle } : {}),
      ...(provider ? { provider } : {}),
      ...(imageUrl ? { imageUrl } : {}),
    };
    candidates.push({
      source,
      score: scoreCandidate(source, url, rawScore, i, items.length, context.entityTokens),
      index: i,
      host: domain,
    });
  }

  const shouldRank = Boolean(context.entityTokens?.length || context.promptDomains?.length || candidates.length > limit || candidates.some((c) => c.source.sourceType !== "web"));
  if (shouldRank) {
    candidates.sort((a, b) => (b.score - a.score) || (a.index - b.index));
  }

  const maxPerHost = context.singleDomainTarget ? limit : context.preserveDiversity ? 2 : 3;
  const hostCounts = new Map<string, number>();
  const selected: SearchSource[] = [];
  const selectedUrls = new Set<string>();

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readUrlCitation(annotation: Record<string, unknown>, partText: string) {
  const citation = isRecord(annotation.url_citation) ? annotation.url_citation : annotation;
  const toolSnippet = typeof citation.snippet === "string" && citation.snippet.trim()
    ? citation.snippet.trim()
    : undefined;
  if (toolSnippet) {
    return {
      url: citation.url,
      title: citation.title,
      content: toolSnippet,
      descriptionKind: "snippet" as const,
    };
  }
  const start = typeof annotation.start_index === "number" ? Math.max(0, annotation.start_index - 320) : 0;
  const end = typeof annotation.end_index === "number" ? annotation.end_index + 520 : 840;
  const excerpt = partText.slice(start, end).trim();
  return {
    url: citation.url,
    title: citation.title,
    content: excerpt,
    ...(excerpt ? { descriptionKind: "context_excerpt" as const } : {}),
  };
}

function buildResearchBrief(
  parts: string[],
  stripImageJson = false,
  maxChars: number = DEEP_MAX_RESEARCH_BRIEF_CHARS,
): string | undefined {
  const cleanedParts: string[] = [];
  for (const raw of parts) {
    let text = raw.trim();
    if (!text) continue;
    if (stripImageJson) {
      for (const candidate of extractBalancedJsonObjects(text)) {
        if (candidate.includes("images") || candidate.includes("image_url") || candidate.includes("imageUrl")) {
          text = text.replace(candidate, " ");
        }
      }
      text = text.replace(/```json[\s\S]*?```/gi, " ").trim();
    }
    // Skip raw JSON-only payloads that do not read like factual prose (e.g. fallback URL lists).
    if ((text.startsWith("[") && text.endsWith("]")) || (text.startsWith("{") && text.endsWith("}"))) {
      try {
        JSON.parse(text);
        continue;
      } catch {
        // Not valid JSON; keep as prose.
      }
    }
    const normalized = text.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (normalized) cleanedParts.push(normalized);
  }
  const combined = cleanedParts.join("\n\n").trim();
  if (!combined) return undefined;
  return combined.length > maxChars
    ? `${combined.slice(0, maxChars - 1).trimEnd()}…`
    : combined;
}

function isCompletedSearchToolCall(item: Record<string, unknown>, allowedTypes: readonly string[]): boolean {
  const type = typeof item.type === "string" ? item.type : "";
  if (!allowedTypes.includes(type)) return false;
  if (item.status !== "completed") return false;
  if (type === "web_search_call") {
    // OpenAI / GPT web_search_preview requires explicit action.type === "search" (reject open_page-only calls).
    // Grok web_search_call may carry action.type === "search" or omit action when completed with query/sources.
    if (isRecord(item.action)) {
      if (typeof item.action.type === "string") return item.action.type === "search";
      return Array.isArray(item.action.sources) || typeof item.action.query === "string";
    }
    return false;
  }
  // Grok x_search_call / custom_tool_call
  if (isRecord(item.action) && typeof item.action.type === "string") {
    return item.action.type !== "open_page";
  }
  return true;
}

function looksLikeDirectImageUrl(rawUrl: string): boolean {
  if (!isPublicHttpsImageUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (IMAGE_URL_EXT_RE.test(parsed.pathname)) return true;
    const host = parsed.hostname.toLowerCase();
    if (DIRECT_IMAGE_HOSTS.has(host)) return true;
    if (host === "pbs.twimg.com" && parsed.pathname.startsWith("/media/")) return true;
    if (IMAGE_CDN_SUBDOMAIN_RE.test(host) && IMAGE_FORMAT_QUERY_RE.test(parsed.search)) return true;
    return false;
  } catch {
    return false;
  }
}

export interface SearchBeforeGenerationOptions {
  subject?: string;
  groundingPolicy?: "none" | "user_sources_only" | "web_verify";
  searchQuery?: string;
  searchAngles?: readonly string[];
  researchMode?: "auto" | "deep" | "off";
  /** When true, bypasses the search/media TTL cache and forces a fresh upstream query. */
  bypassCache?: boolean;
  /** When false (and `PRO_IMAGE_SEARCH_REQUIRED !== "true"`), skips launching parallel Grok media search on pure text chat turns. */
  includeMediaSearch?: boolean;
  /** Forces Grok `x_search` when a chat turn explicitly asks for critique / contrarian perspectives. */
  includeXSearch?: boolean;
  ctx?: Pick<ExecutionContext, "waitUntil">;
}

export interface MediaSearchOutcome {
  sources: SearchSource[];
  images: SearchImageResult[];
  usedXSearch: boolean;
  usedImageSearch: boolean;
  cacheHit?: boolean;
  durationMs?: number;
  failedReason?: string;
}

export interface SearchBeforeGenerationResult {
  sources: SearchSource[];
  images: SearchImageResult[];
  researchBrief?: string;
  angleCoverage?: SearchAngleCoverage[];
  usedWebSearch: boolean;
  usedImageSearch?: boolean;
  usedXSearch?: boolean;
  webCacheHit?: boolean;
  mediaCacheHit?: boolean;
  degraded: boolean;
  degradeReason?: string;
  providers?: SearchProvider[];
  /**
   * Present when Grok media/image search was launched in parallel with primary web search
   * in progressive mode (non-blocking). Resolves asynchronously with verified images/X posts
   * (or a graceful `failedReason`) and emits its own `media-search` progress step events.
   */
  pendingMediaSearch?: Promise<MediaSearchOutcome>;
  /**
   * Aborts an in-flight background media search (e.g., when a turn exits early on Tier B
   * clarification, Tier C outline review, or an unrecoverable error).
   */
  cancelPendingMediaSearch?: () => void;
}

function extractPitchBranchTitlesFromDigest(digest: string): string[] {
  const lines = digest.split(/\r?\n/);
  const titles: string[] = [];
  let inOutline = false;
  for (const line of lines) {
    if (line.startsWith("## ")) {
      inOutline = line.startsWith("## BRANCHES & OUTLINE");
      continue;
    }
    if (!inOutline) continue;
    // Match ONLY top-level branch titles (`- [topicId] Title (...)`) — NEVER notes/callouts/properties
    const m = line.match(/^- \[[^\]]+\]\s+([^(\r\n]+)/);
    if (m) {
      const clean = m[1].trim();
      if (clean && clean.length <= 48 && !titles.includes(clean)) {
        titles.push(clean);
      }
    }
    if (titles.length >= 4) break;
  }
  return titles;
}

function getGatewaySearchPlan(req: WorkerAiRequest, rewrittenQuery?: string): SearchPlan {
  const pitch = req.pitchPayload;
  // The canonical digest starts with the map title. Its remaining lines may contain private notes,
  // so for `pitch_outline` we keep ONLY the title; for `pitch_synthesize` / `pitch_slide_op` we may
  // append public top-level branch headings (never notes) when web enrichment is opted in.
  const digestTitle = pitch?.signalDigest.match(/^# MINDMAP SIGNAL DIGEST: ([^\r\n]+)/u)?.[1]?.split("—")[0]?.trim();
  const pitchBaseTopic =
    pitch?.slide?.headline ||
    pitch?.outline?.deckTitle ||
    digestTitle ||
    pitch?.intent.goal;
  let pitchTopic = pitchBaseTopic;
  if (
    pitch &&
    pitchTopic &&
    (req.intent === "pitch_synthesize" || req.intent === "pitch_slide_op") &&
    pitch.intent.groundingMode === "opt_in_web"
  ) {
    const branchTitles =
      req.intent === "pitch_synthesize"
        ? extractPitchBranchTitlesFromDigest(pitch.signalDigest).slice(0, 3)
        : [];
    if (branchTitles.length > 0) {
      pitchTopic = `${pitchTopic} ${branchTitles.join(" ")}`.slice(0, 220);
    }
  }
  const trimmedRewritten = rewrittenQuery?.trim();
  const safeRewritten =
    trimmedRewritten && !(req.intent === "chat" && isBareMediaActionQuery(trimmedRewritten))
      ? trimmedRewritten
      : undefined;
  const text = (req.intent === "pitch_research_gap" && pitch?.gapQuery?.gapPrompt) ||
    safeRewritten || pitchTopic || resolveRawSearchText(req) || req.confirmedIntentSpec?.topic ||
    (pitch ? pitch.intent.scenario.replaceAll("_", " ") : "mind mapping " + req.intent);
  const query = cleanSearchQuery(text);
  const promptDomains = extractPromptDomains(query);
  return { query, promptDomains, entityTokens: extractEntityTokens(query), officialIntent: OFFICIAL_INTENT_RE.test(query) };
}

function canonicalizeWebUrl(rawUrl: string): string | null {
  if (!isPublicWebUrl(rawUrl)) return null;
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

function imageTitleQuality(title: string | undefined): number {
  if (!title) return 0;
  return /^(?:(?:img|image|photo|picture|thumbnail)[\s_-]*\d*|图片\s*\d*)$/i.test(title) ? 1 : 2;
}

function mergeSearchImage(
  out: SearchImageResult[],
  seen: Map<string, SearchImageResult>,
  image: SearchImageResult,
): void {
  const imageUrl = image.imageUrl.trim();
  if (!isPublicHttpsImageUrl(imageUrl) || isLowQualityImageUrl(imageUrl)) return;
  const key = normalizeImageDedupeKey(imageUrl);
  const source = image.sourceUrl ? canonicalizeWebUrl(image.sourceUrl) : null;
  // An image URL is not evidence of its source page. Keep the slot available for
  // a later structured result that actually identifies the artwork/entity page.
  const sourceUrl = source && normalizeImageDedupeKey(source) !== key ? source : undefined;
  const title = image.title?.trim().slice(0, 120) || undefined;
  const existing = seen.get(key);
  if (existing) {
    if (!existing.sourceUrl && sourceUrl) existing.sourceUrl = sourceUrl;
    if (imageTitleQuality(title) > imageTitleQuality(existing.title)) existing.title = title;
    return;
  }
  const merged: SearchImageResult = {
    imageUrl,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(title ? { title } : {}),
    domain: normalizeHost(new URL(imageUrl).hostname),
  };
  seen.set(key, merged);
  out.push(merged);
}

/** Preserve first-seen image order/URLs while filling richer metadata from duplicates. */
export function mergeSearchImages(...groups: (readonly SearchImageResult[])[]): SearchImageResult[] {
  const images: SearchImageResult[] = [];
  const seen = new Map<string, SearchImageResult>();
  for (const group of groups) {
    for (const image of group) mergeSearchImage(images, seen, image);
  }
  return images;
}

function readUrlString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (isRecord(value)) {
    const nested = value.url ?? value.href ?? value.src ?? value.image_url ?? value.imageUrl;
    if (typeof nested === "string" && nested.trim()) return nested.trim();
  }
  return undefined;
}

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let inString = false;
  let escape = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === "{") {
        if (depth === 0) start = i;
        depth += 1;
      } else if (ch === "}" && depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

function getGatewaySearchResult(
  data: unknown,
  plan: SearchPlan,
  deep: boolean,
  provider: SearchProvider = "pro_gateway",
): { sources: SearchSource[]; images: SearchImageResult[]; researchBrief?: string } {
  if (!isRecord(data) || data.error || data.incomplete_details ||
      (data.status !== undefined && data.status !== "completed") || !Array.isArray(data.output)) {
    throw new RequiredWebSearchError("INVALID_OUTPUT");
  }
  const output = data.output.filter(isRecord);
  const calls = output.filter((item) => isCompletedSearchToolCall(item, ["web_search_call"]));
  if (calls.length === 0) throw new RequiredWebSearchError("INVALID_OUTPUT");

  const candidates: Array<{
    url: unknown;
    title: unknown;
    content: unknown;
    descriptionKind?: SearchDescriptionKind;
  }> = [];
  const images: SearchImageResult[] = [];
  const seenImages = new Map<string, SearchImageResult>();
  const briefParts: string[] = [];

  for (const message of output) {
    if (message.type !== "message" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part)) continue;
      if (part.type === "output_image" || part.type === "image_url") {
        extractImagesFromRecord(part, images, seenImages);
        continue;
      }
      if (part.type !== "output_text") continue;
      const text = typeof part.text === "string" ? part.text : "";
      if (text.trim()) briefParts.push(text);
      if (!Array.isArray(part.annotations)) continue;
      for (const annotation of part.annotations) {
        if (!isRecord(annotation)) continue;
        if (annotation.type === "url_citation") {
          const cited = readUrlCitation(annotation, text);
          extractImagesFromRecord(annotation, images, seenImages, typeof cited.title === "string" ? cited.title : undefined);
          candidates.push(cited);
        } else if (annotation.type === "image_citation" || annotation.image_url || annotation.imageUrl) {
          extractImagesFromRecord(annotation, images, seenImages);
        }
      }
    }
  }
  // Prefer the cited title and snippet when the tool lists the same URL with less metadata.
  for (const call of calls) {
    if (isRecord(call.action)) {
      extractImagesFromRecord(call.action, images, seenImages);
      if (Array.isArray(call.action.sources)) {
        for (const source of call.action.sources) {
          if (!isRecord(source)) continue;
          extractImagesFromRecord(source, images, seenImages, typeof source.title === "string" ? source.title : undefined);
          candidates.push({
            url: source.url,
            title: source.title,
            content: source.snippet,
            ...(typeof source.snippet === "string" && source.snippet.trim()
              ? { descriptionKind: "snippet" as const }
              : {}),
          });
        }
      }
    }
    if (Array.isArray(call.results)) {
      for (const result of call.results) {
        if (!isRecord(result)) continue;
        extractImagesFromRecord(result, images, seenImages, typeof result.title === "string" ? result.title : undefined);
      }
    }
  }

  const imageBySourceUrl = new Map<string, string>();
  for (const img of images) {
    const key = img.sourceUrl ? canonicalizeWebUrl(img.sourceUrl) : null;
    if (key && !imageBySourceUrl.has(key)) imageBySourceUrl.set(key, img.imageUrl);
  }

  const publicSources = candidates
    .filter((source) => typeof source.url === "string" && isPublicWebUrl(source.url))
    .map((source) => {
      const key = typeof source.url === "string" ? canonicalizeWebUrl(source.url) : null;
      const imageUrl = key ? imageBySourceUrl.get(key) : undefined;
      return imageUrl ? { ...source, imageUrl } : source;
    });
  const sources = normalizeSearchSources(publicSources, {
    ...plan,
    maxSources: deep ? DEEP_MAX_SOURCES : MAX_SOURCES,
    singleDomainTarget: plan.promptDomains.length === 1,
  }).map((source) => ({ ...source, provider }));
  const researchBrief = buildResearchBrief(
    briefParts,
    false,
    deep ? DEEP_MAX_RESEARCH_BRIEF_CHARS : STANDARD_MAX_RESEARCH_BRIEF_CHARS,
  );
  return {
    sources,
    images,
    ...(researchBrief ? { researchBrief } : {}),
  };
}

function extractImagesFromRecord(
  record: Record<string, unknown>,
  out: SearchImageResult[],
  seen: Map<string, SearchImageResult>,
  fallbackTitle?: string,
) {
  const pushImage = (rawImgUrl: unknown, rawSourceUrl?: unknown, rawTitle?: unknown) => {
    const imgUrl = readUrlString(rawImgUrl);
    if (!imgUrl || !isPublicHttpsImageUrl(imgUrl) || isLowQualityImageUrl(imgUrl)) return;
    const rawSource = readUrlString(rawSourceUrl);
    const sourceUrl = rawSource ? canonicalizeWebUrl(rawSource) ?? undefined : undefined;
    const title =
      typeof rawTitle === "string" && rawTitle.trim()
        ? rawTitle.trim().slice(0, 120)
        : fallbackTitle?.slice(0, 120);
    mergeSearchImage(out, seen, {
      imageUrl: imgUrl,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(title ? { title } : {}),
      domain: normalizeHost(new URL(imgUrl).hostname),
    });
  };

  const pageUrl = record.source_url ?? record.sourceUrl ?? record.page_url ?? record.pageUrl ?? record.url;
  const title = record.title ?? record.alt ?? record.caption ?? record.description;

  pushImage(
    record.image_url ??
      record.imageUrl ??
      record.thumbnail_url ??
      record.thumbnailUrl ??
      record.thumbnail ??
      record.preview_image_url ??
      record.previewImageUrl ??
      record.media_url_https ??
      record.og_image ??
      record.ogImage,
    pageUrl,
    title,
  );

  if (isRecord(record.image)) {
    pushImage(
      record.image.image_url ?? record.image.imageUrl ?? record.image.url ?? record.image.src,
      record.image.source_url ?? record.image.sourceUrl ?? record.image.page_url ?? pageUrl,
      record.image.title ?? record.image.alt ?? record.image.caption ?? title,
    );
  }

  for (const listKey of ["images", "media", "thumbnails"] as const) {
    const entries = record[listKey];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry === "string") {
        pushImage(entry, pageUrl, title);
      } else if (isRecord(entry)) {
        pushImage(
          entry.image_url ??
            entry.imageUrl ??
            entry.media_url_https ??
            entry.preview_image_url ??
            entry.thumbnail_url ??
            entry.thumbnailUrl ??
            entry.url ??
            entry.src,
          entry.source_url ?? entry.sourceUrl ?? entry.page_url ?? entry.pageUrl ?? pageUrl,
          entry.title ?? entry.alt ?? entry.caption ?? title,
        );
      }
    }
  }
}

/**
 * Parses a verified Grok `web_search` (`enable_image_search: true`) and optional `x_search`
 * `/responses` payload into structured web/X citations and verified direct HTTPS image URLs.
 * Enforces that Grok actually completed at least one real search tool call.
 */
export function parseGrokMediaSearchResponse(
  data: unknown,
  plan: SearchPlan,
  options: { requireImageSearch?: boolean; includeXSearch?: boolean } = {},
): { sources: SearchSource[]; images: SearchImageResult[]; usedXSearch: boolean; researchBrief?: string } {
  if (
    !isRecord(data) ||
    data.error ||
    data.incomplete_details ||
    (data.status !== undefined && data.status !== "completed") ||
    !Array.isArray(data.output)
  ) {
    throw new RequiredWebSearchError("INVALID_OUTPUT");
  }

  const output = data.output.filter(isRecord);
  const webCalls = output.filter((item) =>
    item.type === "web_search_call" &&
    item.status === "completed" &&
    (!isRecord(item.action) || typeof item.action.type !== "string" || item.action.type === "search"),
  );
  const xCalls = output.filter((item) =>
    (item.type === "x_search_call" ||
      (item.type === "custom_tool_call" && typeof item.name === "string" && X_SEARCH_TOOLS.has(item.name))) &&
    item.status === "completed",
  );
  if (webCalls.length === 0 && (options.requireImageSearch || xCalls.length === 0)) {
    throw new RequiredWebSearchError("INVALID_OUTPUT");
  }

  const candidates: Array<{
    url: unknown;
    title: unknown;
    content: unknown;
    descriptionKind?: SearchDescriptionKind;
    sourceType?: SearchSourceType;
    provider?: SearchProvider;
  }> = [];
  const images: SearchImageResult[] = [];
  const seenImages = new Map<string, SearchImageResult>();
  const briefParts: string[] = [];

  for (const call of [...webCalls, ...xCalls]) {
    const isXCall = call.type !== "web_search_call";
    const provider: SearchProvider = isXCall ? "grok_x" : "grok_web";
    if (isRecord(call.action)) {
      extractImagesFromRecord(call.action, images, seenImages);
      if (Array.isArray(call.action.sources)) {
        for (const source of call.action.sources) {
          if (!isRecord(source)) continue;
          extractImagesFromRecord(source, images, seenImages, typeof source.title === "string" ? source.title : undefined);
          const hasExplicitImage = Boolean(
            source.image_url ??
              source.imageUrl ??
              source.thumbnail_url ??
              source.thumbnailUrl ??
              source.thumbnail ??
              source.preview_image_url ??
              source.previewImageUrl ??
              source.media_url_https ??
              source.og_image ??
              source.ogImage ??
              source.image,
          );
          if (typeof source.url === "string" && isPublicWebUrl(source.url)) {
            if (!hasExplicitImage && looksLikeDirectImageUrl(source.url)) {
              extractImagesFromRecord({ image_url: source.url, source_url: source.page_url ?? source.source_url, title: source.title }, images, seenImages);
            } else {
              candidates.push({
                url: source.url,
                title: source.title,
                content: source.snippet ?? source.content,
                ...(typeof (source.snippet ?? source.content) === "string" && String(source.snippet ?? source.content).trim()
                  ? { descriptionKind: "snippet" as const }
                  : {}),
                ...(isXCall ? { sourceType: "social" as const } : {}),
                provider,
              });
            }
          }
        }
      }
    }
    if (Array.isArray(call.results)) {
      for (const result of call.results) {
        if (!isRecord(result)) continue;
        extractImagesFromRecord(result, images, seenImages, typeof result.title === "string" ? result.title : undefined);
        if (typeof result.url === "string" && isPublicWebUrl(result.url)) {
          candidates.push({
            url: result.url,
            title: result.title,
            content: result.snippet ?? result.text ?? result.content,
            ...(typeof (result.snippet ?? result.text ?? result.content) === "string" && String(result.snippet ?? result.text ?? result.content).trim()
              ? { descriptionKind: "snippet" as const }
              : {}),
            ...(isXCall ? { sourceType: "social" as const } : {}),
            provider,
          });
        }
      }
    }
    if (isRecord(call.output)) {
      extractImagesFromRecord(call.output, images, seenImages);
    } else if (isRecord(call.result)) {
      extractImagesFromRecord(call.result, images, seenImages);
    }
  }

  for (const message of output) {
    if (message.type !== "message" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part)) continue;
      if (part.type === "output_image" || part.type === "image_url") {
        extractImagesFromRecord(part, images, seenImages);
        continue;
      }
      if (part.type !== "output_text") continue;
      const text = typeof part.text === "string" ? part.text : "";
      if (text.trim()) briefParts.push(text);
      if (Array.isArray(part.annotations)) {
        for (const annotation of part.annotations) {
          if (!isRecord(annotation)) continue;
          if (annotation.type === "url_citation") {
            const cited = readUrlCitation(annotation, text);
            if (typeof cited.url === "string" && isPublicWebUrl(cited.url)) {
              const host = normalizeHost(new URL(cited.url).hostname);
              const isX = SOCIAL_HOSTS.has(host);
              if (looksLikeDirectImageUrl(cited.url)) {
                extractImagesFromRecord({ image_url: cited.url, title: cited.title }, images, seenImages);
              } else {
                candidates.push({
                  ...cited,
                  ...(isX ? { sourceType: "social" as const, provider: "grok_x" as const } : { provider: "grok_web" as const }),
                });
              }
            }
          } else if (annotation.type === "image_citation" || annotation.image_url || annotation.imageUrl) {
            extractImagesFromRecord(annotation, images, seenImages);
          }
        }
      }
      // Also inspect structured JSON image list only when backed by a completed web_search_call above.
      if (webCalls.length > 0 && text.includes("https://")) {
        const mdImages = text.matchAll(/!\[([^\]]{0,120})\]\((https:\/\/[^\s)]+)\)/g);
        for (const match of mdImages) {
          const imgUrl = match[2].trim();
          if (isPublicHttpsImageUrl(imgUrl) && !isLowQualityImageUrl(imgUrl)) {
            mergeSearchImage(images, seenImages, {
              imageUrl: imgUrl,
              ...(match[1].trim() ? { title: match[1].trim() } : {}),
              domain: normalizeHost(new URL(imgUrl).hostname),
            });
          }
        }
        for (const candidate of extractBalancedJsonObjects(text)) {
          if (!candidate.includes("images") && !candidate.includes("image_url") && !candidate.includes("imageUrl")) continue;
          try {
            const parsed = JSON.parse(candidate);
            if (isRecord(parsed)) extractImagesFromRecord(parsed, images, seenImages);
          } catch {
            // Ignore non-JSON prose
          }
        }
      }
    }
  }

  // Attach verified image thumbnails to matching source pages when available.
  const imageBySourceUrl = new Map<string, string>();
  for (const img of images) {
    const key = img.sourceUrl ? canonicalizeWebUrl(img.sourceUrl) : null;
    if (key && !imageBySourceUrl.has(key)) {
      imageBySourceUrl.set(key, img.imageUrl);
    }
  }

  const enrichedCandidates = candidates.map((c) => {
    const key = typeof c.url === "string" ? canonicalizeWebUrl(c.url) : null;
    const imageUrl = key ? imageBySourceUrl.get(key) : undefined;
    return {
      ...c,
      ...(imageUrl ? { imageUrl } : {}),
    };
  });

  const normalized = normalizeSearchSources(enrichedCandidates, {
    ...plan,
    maxSources: options.includeXSearch ? MAX_SOURCES + MAX_X_SOURCES : MAX_SOURCES,
    preserveDiversity: Boolean(options.includeXSearch),
  });

  const researchBrief = buildResearchBrief(briefParts, true, STANDARD_MAX_RESEARCH_BRIEF_CHARS);
  return {
    sources: normalized,
    images,
    usedXSearch: xCalls.length > 0 || normalized.some((s) => s.sourceType === "social"),
    ...(researchBrief ? { researchBrief } : {}),
  };
}

async function readCompletedSearchResponse(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<unknown> {
  const limits = { responseBytes: AI_STREAM_LIMITS.responseBytes, frameBytes: SEARCH_STREAM_FRAME_BYTES };
  for await (const frame of readSseFrames(body, signal, limits)) {
    const eventName = frame.event === "message" ? "" : frame.event;
    if (eventName && !SEARCH_TERMINAL_EVENTS.has(eventName)) continue;
    if (frame.data.trim() === "[DONE]") break;

    const payload: unknown = JSON.parse(frame.data);
    if (!isRecord(payload) || payload.error ||
        (eventName && payload.type !== undefined && payload.type !== eventName)) {
      throw new RequiredWebSearchError("INVALID_OUTPUT");
    }
    const type = eventName || payload.type;
    if (typeof type !== "string" || !SEARCH_TERMINAL_EVENTS.has(type)) continue;
    if (type !== "response.completed" || !isRecord(payload.response) || payload.response.status !== "completed") {
      throw new RequiredWebSearchError("INVALID_OUTPUT");
    }
    return payload.response;
  }
  throw new RequiredWebSearchError("INVALID_OUTPUT");
}

async function rejectsSearchStreaming(response: Response, signal: AbortSignal): Promise<boolean> {
  if (response.status === 406) return true;
  if (response.status !== 400 && response.status !== 422) return false;
  let payload: unknown;
  try {
    payload = JSON.parse(await readAiText(response, signal, AI_STREAM_LIMITS.errorBytes));
  } catch {
    signal.throwIfAborted();
    return false;
  }
  if (!isRecord(payload) || !isRecord(payload.error) || payload.output || payload.response) return false;
  const { param, code, message } = payload.error;
  const errorCode = typeof code === "string" ? code : "";
  const errorMessage = typeof message === "string" ? message : "";
  if (param === "stream") {
    return /unsupported|unknown_parameter|unrecognized|not_supported/i.test(errorCode) ||
      /\b(?:unsupported|unknown|unrecognized|not supported|not allowed|does not support)\b/i.test(errorMessage);
  }
  if (param != null) return false;
  return /^(?:unsupported_stream(?:ing)?|stream(?:ing)?_not_supported)$/i.test(errorCode) ||
    /\b(?:unsupported|unknown|unrecognized|does not support)\s+(?:(?:parameter|argument|field)\b\s*:?\s*)?['"]?stream(?:ing)?\b/i.test(errorMessage) ||
    /\bstream(?:ing)?['"]?\s+(?:is\s+)?(?:not supported|unsupported)\b/i.test(errorMessage);
}

async function fetchSearchResponse(
  endpoint: Omit<ResolvedSearchEndpoint, "toolMode">,
  request: { tools: Record<string, unknown>[]; instructions: string; input: string },
  signal: AbortSignal,
  toolMode: ResolvedSearchEndpoint["toolMode"],
): Promise<unknown> {
  const stream = toolMode === "web_search";
  const timeoutMs = stream ? GROK_SEARCH_TIMEOUT_MS : GPT_SEARCH_TIMEOUT_MS;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  const send = (useStream: boolean) => {
    deadline.throwIfAborted();
    return abortable(fetch(`${endpoint.baseUrl}/responses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${endpoint.apiKey}`,
        ...(useStream ? { Accept: "text/event-stream" } : {}),
      },
      redirect: "manual",
      signal: deadline,
      body: JSON.stringify({ model: endpoint.model, tool_choice: "required", ...request, ...(useStream ? { stream: true } : {}) }),
    }), deadline, (late) => cancelAiBody(late.body));
  };
  try {
    let response = await send(stream);
    if (stream && !response.ok && await rejectsSearchStreaming(response, deadline)) {
      cancelAiBody(response.body);
      response = await send(false);
    }
    if (!response.ok) {
      cancelAiBody(response.body);
      throw new RequiredWebSearchError("UPSTREAM_ERROR");
    }
    if (response.body && response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() === "text/event-stream") {
      return await readCompletedSearchResponse(response.body, deadline);
    }
    const text = await readAiText(response, deadline, SEARCH_RESPONSE_BYTES);
    deadline.throwIfAborted();
    return JSON.parse(text);
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new RequiredWebSearchError("UPSTREAM_TIMEOUT");
    if (error instanceof RequiredWebSearchError) throw error;
    if (error instanceof SyntaxError || error instanceof AiGenerationError) throw new RequiredWebSearchError("INVALID_OUTPUT");
    throw new RequiredWebSearchError("UPSTREAM_ERROR");
  }
}

interface CachedWebSearchPayload {
  sources: SearchSource[];
  images: SearchImageResult[];
  provider: SearchProvider;
  researchBrief?: string;
  angleCoverage?: SearchAngleCoverage[];
}

interface CachedMediaSearchPayload {
  sources: SearchSource[];
  images: SearchImageResult[];
  usedXSearch: boolean;
  researchBrief?: string;
}

interface LocalSearchCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const localWebSearchCache = new Map<string, LocalSearchCacheEntry<CachedWebSearchPayload>>();
const localMediaSearchCache = new Map<string, LocalSearchCacheEntry<CachedMediaSearchPayload>>();

export function clearSearchCache(): void {
  localWebSearchCache.clear();
  localMediaSearchCache.clear();
}

export function normalizeSearchCacheQuery(query: string): string {
  return cleanSearchQuery(query)
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d"'`.,!?;:()[\]{}，。！？；：（）【】《》「」]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function buildSearchCacheKey(kind: "web" | "media", parts: readonly string[]): string {
  const raw = `${SEARCH_CACHE_VERSION}|${kind}|${parts.join("|")}`;
  // Synchronous FNV-1a 64-bit pair (two independent 32-bit lanes) so cache lookups never
  // introduce an async microtask before launching upstream fetches or fake-timer deadlines.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex = `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
  return `${kind}:${hex}:${raw.length}`;
}

function getEdgeCache(): Cache | null {
  try {
    const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches;
    return cacheStorage?.default ?? null;
  } catch {
    return null;
  }
}

function readLocalCache<T>(map: Map<string, LocalSearchCacheEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    map.delete(key);
    return null;
  }
  // Refresh LRU recency
  map.delete(key);
  map.set(key, entry);
  return structuredClone(entry.value);
}

function writeLocalCache<T>(map: Map<string, LocalSearchCacheEntry<T>>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value: structuredClone(value), expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
}

async function readSearchCache<T>(
  map: Map<string, LocalSearchCacheEntry<T>>,
  key: string,
): Promise<T | null> {
  const local = readLocalCache(map, key);
  if (local) return local;

  const edge = getEdgeCache();
  if (!edge) return null;
  try {
    const cacheReq = new Request(`https://search-cache.loomind.internal/${encodeURIComponent(key)}`);
    const hit = await edge.match(cacheReq);
    if (!hit) return null;
    const parsed = (await hit.json()) as T;
    writeLocalCache(map, key, parsed);
    return structuredClone(parsed);
  } catch {
    return null;
  }
}

function writeSearchCache<T>(
  map: Map<string, LocalSearchCacheEntry<T>>,
  key: string,
  value: T,
  ctx?: Pick<ExecutionContext, "waitUntil">,
): void {
  writeLocalCache(map, key, value);
  const edge = getEdgeCache();
  if (!edge) return;
  try {
    const cacheReq = new Request(`https://search-cache.loomind.internal/${encodeURIComponent(key)}`);
    const cacheRes = new Response(JSON.stringify(value), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}`,
      },
    });
    const putPromise = edge.put(cacheReq, cacheRes).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putPromise);
    else void putPromise;
  } catch {
    // Edge cache write is best-effort
  }
}

/**
 * Executes mandatory Grok image search (`web_search` with `enable_image_search: true`)
 * and optional live X search (`x_search` in deep research / critique / diverge turns).
 */
export async function searchMediaWithGrok(
  env: Env,
  plan: SearchPlan,
  signal: AbortSignal,
  options: {
    includeXSearch?: boolean;
    mandatory?: boolean;
    bypassCache?: boolean;
    ctx?: Pick<ExecutionContext, "waitUntil">;
    mapContext?: {
      rootTitle?: string;
      targetTitle?: string;
      branchTitles?: readonly string[];
    };
  } = {},
): Promise<{ sources: SearchSource[]; images: SearchImageResult[]; usedXSearch: boolean; researchBrief?: string; cacheHit?: boolean }> {
  const endpoint = resolveGrokMediaSearchEndpoint(env);
  if (!endpoint) {
    if (options.mandatory) throw new RequiredWebSearchError("UPSTREAM_ERROR");
    return { sources: [], images: [], usedXSearch: false, cacheHit: false };
  }

  const trimmedQuery = plan.query.trim();
  const anchoredFromContext = [options.mapContext?.rootTitle, options.mapContext?.targetTitle]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join(" ")
    .trim();
  const effectiveQuery =
    trimmedQuery && !isBareMediaActionQuery(trimmedQuery)
      ? trimmedQuery
      : anchoredFromContext;

  if (!effectiveQuery || isBareMediaActionQuery(effectiveQuery)) {
    // Never waste a Grok search or pollute the media cache on an empty/action-only query with no topic.
    if (options.mandatory) throw new RequiredWebSearchError("INVALID_OUTPUT");
    return { sources: [], images: [], usedXSearch: false, cacheHit: false };
  }

  const normalizedCacheQuery = normalizeSearchCacheQuery(effectiveQuery);
  const includeX = Boolean(options.includeXSearch);
  const branchHints = (options.mapContext?.branchTitles ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
  const canUseCache = !options.bypassCache && !includeX && normalizedCacheQuery.length >= 2 && !isBareMediaActionQuery(normalizedCacheQuery);
  const cacheKey = canUseCache
    ? buildSearchCacheKey("media", [
        endpoint.baseUrl,
        endpoint.model,
        normalizedCacheQuery,
        ...(options.mapContext?.rootTitle?.trim() ? [normalizeSearchCacheQuery(options.mapContext.rootTitle)] : []),
        ...(options.mapContext?.targetTitle?.trim() && options.mapContext.targetTitle.trim() !== options.mapContext.rootTitle?.trim()
          ? [normalizeSearchCacheQuery(options.mapContext.targetTitle)]
          : []),
      ])
    : null;
  if (cacheKey) {
    const localHit = readLocalCache(localMediaSearchCache, cacheKey);
    if (localHit) return { ...localHit, cacheHit: true };
    if (getEdgeCache()) {
      const edgeHit = await readSearchCache(localMediaSearchCache, cacheKey);
      if (edgeHit) return { ...edgeHit, cacheHit: true };
    }
  }

  const contextHintLines: string[] = [];
  if (options.mapContext?.rootTitle?.trim()) {
    contextHintLines.push(`Map subject: ${options.mapContext.rootTitle.trim().slice(0, 120)}`);
  }
  if (
    options.mapContext?.targetTitle?.trim() &&
    options.mapContext.targetTitle.trim() !== options.mapContext.rootTitle?.trim()
  ) {
    contextHintLines.push(`Target node: ${options.mapContext.targetTitle.trim().slice(0, 120)}`);
  }
  if (branchHints.length > 0) {
    contextHintLines.push(`Key branches: ${branchHints.join(", ").slice(0, 240)}`);
  }
  const searchInput =
    contextHintLines.length > 0
      ? `${effectiveQuery}\nContext:\n${contextHintLines.join("\n")}`
      : effectiveQuery;

  const strictRelevanceRule =
    "STRICT RELEVANCE RULE: Every returned image MUST directly depict the exact subject, named entities, location, or cultural/geographic context specified in the input (for example, if the subject is Beijing's Forbidden City / 故宫, return only real photographs or diagrams of Beijing's Forbidden City / Palace Museum; cross-language authoritative titles such as English Wikimedia/museum titles for a Chinese topic are welcome when they depict the exact same subject). If no directly relevant verified direct image URLs are found, return {\"images\":[]} — NEVER substitute unrelated generic examples, famous artworks, or foreign landmarks.";

  const tools: Array<Record<string, unknown>> = [
    { type: "web_search", enable_image_search: true },
    ...(includeX ? [{ type: "x_search" }] : []),
  ];
  const instructions = includeX
    ? `Run web_search with image search enabled to find distinct, high-resolution, direct HTTPS image URLs and their source pages covering distinct concrete items, entities, artworks, places, or diagrams strictly matching the exact subject in the input (avoid returning multiple crops or copies of the same subject; exclude favicons, icons, logos, or sprites), AND run x_search to capture notable real-time X posts and community reactions. ${strictRelevanceRule} Return concise factual notes with cited source URLs and a JSON object {"images":[{"image_url":"https://...","source_url":"https://...","title":"<exact subject name shown in the image>"}]} listing only verified directly relevant image URLs returned by the tool.`
    : `Run web_search with image search enabled to find distinct, high-resolution, direct HTTPS image URLs and their source pages covering distinct concrete items, entities, artworks, places, or diagrams strictly matching the exact subject in the input (avoid returning multiple crops or copies of the same subject; exclude favicons, icons, logos, or sprites). ${strictRelevanceRule} Return a concise JSON object {"images":[{"image_url":"https://...","source_url":"https://...","title":"<exact subject name shown in the image>"}]} listing only verified directly relevant image URLs returned by the tool.`;

  const data = await fetchSearchResponse(endpoint, { tools, instructions, input: searchInput }, signal, "web_search");
  const parsed = parseGrokMediaSearchResponse(data, plan, {
    requireImageSearch: Boolean(options.mandatory),
    includeXSearch: includeX,
  });
  if (cacheKey && (parsed.images.length > 0 || parsed.sources.length > 0)) {
    writeSearchCache(localMediaSearchCache, cacheKey, parsed, options.ctx);
  }
  return { ...parsed, cacheHit: false };
}

function extractOutlineBranchTitles(outline: unknown): string[] {
  if (!outline || typeof outline !== "object" || Array.isArray(outline)) return [];
  const rootObj = outline as { children?: unknown };
  if (!Array.isArray(rootObj.children)) return [];
  const titles: string[] = [];
  for (const child of rootObj.children) {
    if (!child || typeof child !== "object" || Array.isArray(child)) continue;
    const t = (child as { title?: unknown }).title;
    if (typeof t === "string" && t.trim()) {
      titles.push(t.trim().slice(0, 60));
      if (titles.length >= 6) break;
    }
  }
  return titles;
}

function buildMediaMapContext(req: WorkerAiRequest): {
  rootTitle?: string;
  targetTitle?: string;
  branchTitles?: string[];
} | undefined {
  if (!req.context?.outline) return undefined;
  const ctx = findOutlineTopicContext(req.context.outline, req.targetTopicId);
  const branchTitles = extractOutlineBranchTitles(req.context.outline);
  if (!ctx.rootTitle && !ctx.targetTitle && branchTitles.length === 0) return undefined;
  return {
    ...(ctx.rootTitle ? { rootTitle: ctx.rootTitle } : {}),
    ...(ctx.targetTitle ? { targetTitle: ctx.targetTitle } : {}),
    ...(branchTitles.length > 0 ? { branchTitles } : {}),
  };
}

/**
 * Performs a fresh, mandatory web search via the primary gateway (GPT `web_search_preview` or
 * configured `PRO_SEARCH_*`) AND, whenever Grok media search is configured, launches Grok image
 * search (`web_search` + `enable_image_search: true`) and optional live `x_search` in parallel.
 *
 * When `PRO_IMAGE_SEARCH_REQUIRED` is not `"true"` (the default progressive-enhancement mode),
 * primary web search returns immediately once complete so mind-map generation starts streaming
 * right away, while Grok continues in the background via `pendingMediaSearch` and emits its own
 * `media-search` step progress. Set `PRO_IMAGE_SEARCH_REQUIRED=true` to preserve strict blocking
 * before generation.
 */
export async function searchWithProGateway(
  env: Env,
  req: WorkerAiRequest,
  emit: StreamEmit,
  signal: AbortSignal,
  options?: Pick<SearchBeforeGenerationOptions, "searchQuery" | "searchAngles" | "researchMode" | "bypassCache" | "includeMediaSearch" | "includeXSearch" | "ctx">,
): Promise<SearchBeforeGenerationResult> {
  signal.throwIfAborted();
  const isEn = Boolean(req.locale && !isChineseLocale(req.locale));
  const step = { id: req.intent === "pitch_research_gap" ? "pitch-gap-search" : "web-search", phase: "search" };
  const mediaStep = { id: "media-search", phase: "search" };
  const plan = getGatewaySearchPlan(req, options?.searchQuery);
  const deep = req.intent === "deepDive" || (options?.researchMode ?? req.researchMode ?? req.userIntentHints?.researchMode) === "deep";
  const bypassCache = Boolean(options?.bypassCache || deep);
  const includeXSearch = Boolean(options?.includeXSearch || deep || req.intent === "critique" || req.intent === "diverge");
  const grokEnabled = hasGrokMediaSearchConfig(env);
  const mandatoryImageSearch = isImageSearchRequired(env);
  const wantsMediaSearch = mandatoryImageSearch || includeXSearch || options?.includeMediaSearch !== false;
  const plannedAngles = deep
    ? planMultiAngleSearchQueries(plan, { extraAngles: options?.searchAngles })
    : [{ angle: "primary" as const, query: plan.query }];
  const activeAngles = plannedAngles.length > 0
    ? plannedAngles
    : [{ angle: "primary" as const, query: plan.query }];

  const primaryEndpoint = resolvePrimarySearchEndpoint(env);
  const primaryUsesGrok = primaryEndpoint?.toolMode === "web_search";
  const runGrokParallel = grokEnabled && wantsMediaSearch && (!primaryUsesGrok || includeXSearch);
  const progressiveMedia = runGrokParallel && !mandatoryImageSearch;
  // Only attach mapContext for chat turns or bare queries so deepDive/generate_map never leak sibling titles
  const mediaMapContext = req.intent === "chat" ? buildMediaMapContext(req) : undefined;

  const runningTitle = progressiveMedia
    ? (isEn ? "Searching the web…" : "正在联网搜索…")
    : grokEnabled && wantsMediaSearch
      ? (isEn ? "Searching the web and images…" : "正在联网搜索并查找图片…")
      : (isEn ? "Searching the web…" : "正在联网搜索…");
  emit("step", { ...step, status: "running", title: runningTitle, detail: plan.query });

  const group = new AbortController();
  const searchSignal = AbortSignal.any([signal, group.signal]);

  const toStepSources = (list: SearchSource[]) =>
    list.map(({ title, url, domain, sourceType, imageUrl, description, descriptionKind, angle }) => ({
      title,
      url,
      domain,
      sourceType,
      ...(imageUrl ? { imageUrl } : {}),
      ...(description ? { description: description.slice(0, MAX_STEP_DESCRIPTION_CHARS) } : {}),
      ...(description && descriptionKind ? { descriptionKind } : {}),
      ...(angle ? { angle } : {}),
    }));

  const formatSearchDoneTitle = (sourceCount: number, imageCount = 0) => {
    if (sourceCount === 0 && imageCount === 0) {
      return isEn
        ? "Search completed with 0 verified citations"
        : "已完成联网检索，但未返回可核验来源";
    }
    const parts: string[] = [];
    parts.push(isEn ? `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}` : `${sourceCount} 个参考来源`);
    if (imageCount > 0) parts.push(isEn ? `${imageCount} ${imageCount === 1 ? "image" : "images"}` : `${imageCount} 张图片`);
    return isEn ? `Found ${parts.join(" · ")}` : `已找到 ${parts.join(" · ")}`;
  };

  const formatAngleCoverageSummary = (coverage: SearchAngleCoverage[]): string | undefined => {
    if (coverage.length <= 1) return undefined;
    const labels: Record<SearchAngleKind, string> = isEn
      ? { primary: "Core", specs: "Specs", cases: "Cases", critique: "Risks" }
      : { primary: "核心", specs: "规格", cases: "案例", critique: "反例" };
    return coverage
      .map((entry) => {
        const tag = labels[entry.angle] ?? entry.angle;
        if (entry.status === "ok") return `${tag}:${entry.sourceCount}`;
        return `${tag}:${entry.status === "error" ? (isEn ? "failed" : "失败") : "0"}`;
      })
      .join(" · ");
  };

  const toStepImages = (list: SearchImageResult[]) =>
    list.map(({ imageUrl, sourceUrl, title, domain }) => ({
      imageUrl,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(title ? { title } : {}),
      domain,
    }));

  const buildMediaStepSources = (
    grokSources: SearchSource[],
    grokImages: SearchImageResult[],
    existingUrls: Set<string>,
  ): SearchSource[] => {
    const out: SearchSource[] = [];
    const seen = new Set<string>(existingUrls);
    const imgBySource = new Map<string, string>();
    for (const img of grokImages) {
      const key = img.sourceUrl ? canonicalizeWebUrl(img.sourceUrl) : null;
      if (key && !imgBySource.has(key)) imgBySource.set(key, img.imageUrl);
    }
    for (const src of grokSources) {
      if (out.length >= MAX_SOURCES + MAX_X_SOURCES) break;
      const key = canonicalizeWebUrl(src.url) ?? src.url;
      const attachedImg = src.imageUrl ?? imgBySource.get(key);
      if (seen.has(key)) {
        // Still forward the URL if it carries a newly discovered verified image thumbnail
        // so the client's `groundingImageUrls` and source list upgrade seamlessly.
        if (!attachedImg) continue;
      } else {
        seen.add(key);
      }
      out.push(attachedImg ? { ...src, imageUrl: attachedImg } : src);
    }
    const emittedImages = new Set(out.map((s) => s.imageUrl).filter((u): u is string => Boolean(u)));
    for (const img of grokImages) {
      const pageUrl = img.sourceUrl || img.imageUrl;
      const key = canonicalizeWebUrl(pageUrl) ?? pageUrl;
      if (emittedImages.has(img.imageUrl)) continue;
      emittedImages.add(img.imageUrl);
      seen.add(key);
      out.push({
        title: img.title || img.domain,
        url: key,
        domain: normalizeHost(new URL(key).hostname),
        sourceType: "web",
        provider: "grok_web",
        imageUrl: img.imageUrl,
      });
    }
    return out;
  };

  try {
    if (!primaryEndpoint) throw new RequiredWebSearchError("UPSTREAM_ERROR");

    const runPrimaryWebSearch = async (): Promise<{
      sources: SearchSource[];
      images: SearchImageResult[];
      provider: SearchProvider;
      researchBrief?: string;
      angleCoverage?: SearchAngleCoverage[];
      cacheHit: boolean;
    }> => {
      const canUseWebCache = !bypassCache && activeAngles.length === 1;
      const webCacheKey = canUseWebCache
        ? buildSearchCacheKey("web", [
            primaryEndpoint.baseUrl,
            primaryEndpoint.model,
            primaryEndpoint.toolMode,
            isEn ? "en" : "zh",
            normalizeSearchCacheQuery(activeAngles[0].query),
          ])
        : null;
      if (webCacheKey) {
        const localHit = readLocalCache(localWebSearchCache, webCacheKey);
        if (localHit) return { ...localHit, cacheHit: true };
        if (getEdgeCache()) {
          const edgeHit = await readSearchCache(localWebSearchCache, webCacheKey);
          if (edgeHit) return { ...edgeHit, cacheHit: true };
        }
      }

      const toolDef = primaryUsesGrok
        ? { type: "web_search", enable_image_search: true }
        : { type: "web_search_preview" };
      const baseInstructions = primaryUsesGrok
        ? (deep
            ? "Begin by running a keyword search with the web search tool (with image search enabled) for the supplied topic, even when you already know the URL. Identify authoritative sources with their exact URLs and write a dense, structured factual brief capturing concrete specifics: named entities/places/tools, exact rules/schedules/booking windows/versions, prices/metrics/benchmarks/limits, practical execution sequences, and common pitfalls or trade-offs. Also include a JSON object {\"images\":[{\"image_url\":\"https://...\",\"source_url\":\"https://...\",\"title\":\"<exact subject name shown in the image>\"}]} listing verified direct HTTPS image URLs covering distinct concrete subjects/entities (never duplicate the same subject)."
            : "Begin by running a keyword search with the web search tool (with image search enabled) for the supplied topic. Return concise structured bullet evidence (<= 350 words) with exact cited URLs covering key entities, specs/rules/dates, verified numbers/prices, and pitfalls, plus a JSON object {\"images\":[{\"image_url\":\"https://...\",\"source_url\":\"https://...\",\"title\":\"<exact subject name shown in the image>\"}]} listing verified direct HTTPS image URLs for distinct concrete subjects.")
        : (deep
            ? "Begin by running a keyword search with the web search tool for the supplied topic, even when you already know the URL. Use the search results to identify authoritative sources, cite their exact URLs, and synthesize a dense factual brief covering concrete specifics: named entities/places/tools, exact rules/schedules/versions/prerequisites, verified numbers/prices/benchmarks/quotas, step-by-step operational details, and common pitfalls or trade-offs."
            : "Begin by running a keyword search with the web search tool for the supplied topic. Identify authoritative sources with exact cited URLs and output concise structured bullet points (<= 350 words, no essay filler) capturing only verifiable facts: named entities/places/tools, key rules/dates/versions, exact metrics/prices/limits, and critical pitfalls.");

      const executeSingleAngle = async (angleItem: PlannedAngleQuery) => {
        const angleInstructions =
          angleItem.angle === "critique"
            ? `${baseInstructions} Focus on verified limitations, trade-offs, failure modes, and counter-evidence.`
            : angleItem.angle === "cases"
              ? `${baseInstructions} Focus on real-world benchmarks, metrics, pricing, and concrete case studies.`
              : baseInstructions;
        const parsedJson = await fetchSearchResponse(primaryEndpoint, {
          tools: [toolDef],
          instructions: angleInstructions,
          input: angleItem.query,
        }, searchSignal, primaryEndpoint.toolMode);
        if (primaryUsesGrok) {
          const grokParsed = parseGrokMediaSearchResponse(parsedJson, plan, { requireImageSearch: true });
          return {
            sources: grokParsed.sources.map((s) => ({ ...s, angle: angleItem.angle })),
            images: grokParsed.images,
            provider: "grok_web" as const,
            ...(grokParsed.researchBrief ? { researchBrief: grokParsed.researchBrief } : {}),
          };
        }
        const gatewayResult = getGatewaySearchResult(parsedJson, plan, deep, "pro_gateway");
        return {
          sources: gatewayResult.sources.map((s) => ({ ...s, angle: angleItem.angle })),
          images: gatewayResult.images,
          provider: "pro_gateway" as const,
          ...(gatewayResult.researchBrief ? { researchBrief: gatewayResult.researchBrief } : {}),
        };
      };

      if (activeAngles.length <= 1) {
        const single = await executeSingleAngle(activeAngles[0]);
        const packaged: CachedWebSearchPayload = {
          ...single,
          angleCoverage: [
            {
              angle: activeAngles[0].angle,
              query: activeAngles[0].query,
              sourceCount: single.sources.length,
              status: single.sources.length > 0 ? "ok" : "empty",
            },
          ],
        };
        if (webCacheKey && (packaged.sources.length > 0 || packaged.images.length > 0 || Boolean(packaged.researchBrief))) {
          writeSearchCache(localWebSearchCache, webCacheKey, packaged, options?.ctx);
        }
        return { ...packaged, cacheHit: false };
      }

      // Multi-angle deep search: execute each planned angle independently in parallel so we
      // can verify which angles returned grounded sources and surface explicit coverage gaps.
      // Primary angle failure still fails the required search; secondary angles degrade gracefully.
      const settled = await Promise.allSettled(activeAngles.map((item) => executeSingleAngle(item)));
      signal.throwIfAborted();
      const primaryOutcome = settled[0];
      if (primaryOutcome.status === "rejected") {
        throw primaryOutcome.reason;
      }

      const angleCoverage: SearchAngleCoverage[] = [];
      const allAngleSources: SearchSource[] = [];
      const allAngleImages: SearchImageResult[] = [];
      const seenAngleImages = new Map<string, SearchImageResult>();
      const briefSections: string[] = [];

      for (let i = 0; i < activeAngles.length; i++) {
        const angleItem = activeAngles[i];
        const outcome = settled[i];
        if (outcome.status === "fulfilled") {
          const count = outcome.value.sources.length;
          angleCoverage.push({
            angle: angleItem.angle,
            query: angleItem.query,
            sourceCount: count,
            status: count > 0 ? "ok" : "empty",
          });
          allAngleSources.push(...outcome.value.sources);
          for (const img of outcome.value.images) {
            mergeSearchImage(allAngleImages, seenAngleImages, img);
          }
          if (outcome.value.researchBrief) {
            briefSections.push(`[Angle: ${angleItem.angle} | ${angleItem.query}]\n${outcome.value.researchBrief}`);
          }
        } else {
          angleCoverage.push({
            angle: angleItem.angle,
            query: angleItem.query,
            sourceCount: 0,
            status: "error",
          });
        }
      }

      const coverageLines = angleCoverage.map(
        (c) => `- ${c.angle} ("${c.query}"): ${c.status === "ok" ? `${c.sourceCount} verified source(s)` : c.status === "empty" ? "0 verified sources (gap)" : "search failed (gap)"}`,
      );
      briefSections.unshift(`[Multi-Angle Search Coverage]\n${coverageLines.join("\n")}`);

      const combinedSources = normalizeSearchSources(allAngleSources, {
        ...plan,
        maxSources: DEEP_MAX_SOURCES,
        singleDomainTarget: plan.promptDomains.length === 1,
        preserveDiversity: true,
      }).map((source) => ({ ...source, provider: primaryOutcome.value.provider }));

      const researchBrief = buildResearchBrief(briefSections, false, DEEP_MAX_RESEARCH_BRIEF_CHARS);
      return {
        sources: combinedSources,
        images: allAngleImages,
        provider: primaryOutcome.value.provider,
        ...(researchBrief ? { researchBrief } : {}),
        angleCoverage,
        cacheHit: false,
      };
    };

    if (progressiveMedia) {
      // Launch Grok media/image search in parallel right away, decoupled from primary web search
      // so mind-map generation streams as soon as primary sources arrive.
      const mediaRunningTitle = isEn ? "Searching for images…" : "正在搜索相关图片…";
      emit("step", { ...mediaStep, status: "running", title: mediaRunningTitle, detail: plan.query });

      let mediaSettled = false;
      let mediaResolved: MediaSearchOutcome | undefined;
      const seenPrimaryUrls = new Set<string>();
      const mediaStartedAt = performance.now();

      const mediaPromise: Promise<MediaSearchOutcome> = searchMediaWithGrok(env, plan, searchSignal, {
        includeXSearch,
        mandatory: false,
        bypassCache,
        ctx: options?.ctx,
        ...(mediaMapContext ? { mapContext: mediaMapContext } : {}),
      }).then((grokRes): MediaSearchOutcome => {
        const outcome: MediaSearchOutcome = {
          sources: grokRes.sources,
          images: grokRes.images,
          usedXSearch: grokRes.usedXSearch,
          usedImageSearch: true,
          cacheHit: Boolean(grokRes.cacheHit),
          durationMs: Math.round(performance.now() - mediaStartedAt),
        };
        mediaSettled = true;
        mediaResolved = outcome;
        if (!signal.aborted && !group.signal.aborted) {
          const mediaSources = buildMediaStepSources(grokRes.sources, grokRes.images, seenPrimaryUrls);
          const imgCount = grokRes.images.length;
          const parts: string[] = [];
          if (imgCount > 0) parts.push(isEn ? `${imgCount} ${imgCount === 1 ? "image" : "images"}` : `${imgCount} 张图片`);
          if (parts.length === 0 && mediaSources.length > 0) {
            parts.push(isEn ? `${mediaSources.length} ${mediaSources.length === 1 ? "source" : "sources"}` : `${mediaSources.length} 个来源`);
          }
          try {
            emit("step", {
              ...mediaStep,
              status: "done",
              ...(mediaSources.length > 0 ? { count: mediaSources.length } : {}),
              title: parts.length > 0
                ? (isEn ? `Found ${parts.join(" · ")}` : `已找到 ${parts.join(" · ")}`)
                : (isEn ? "No matching images found" : "未找到匹配图片"),
              ...(mediaSources.length > 0 ? { sources: toStepSources(mediaSources) } : {}),
              ...(grokRes.images.length > 0 ? { images: toStepImages(grokRes.images) } : {}),
            });
          } catch {
            // Stream closed or aborted concurrently while background media search settled.
          }
        }
        return outcome;
      }).catch((err: unknown): MediaSearchOutcome => {
        mediaSettled = true;
        const code = err instanceof AiGenerationError ? err.code : "UPSTREAM_ERROR";
        const outcome: MediaSearchOutcome = {
          sources: [],
          images: [],
          usedXSearch: false,
          usedImageSearch: false,
          failedReason: code,
        };
        mediaResolved = outcome;
        if (!signal.aborted && !group.signal.aborted) {
          const title = isEn ? "No matching images found" : "暂未找到合适图片";
          try {
            emit("step", { ...mediaStep, status: "done", title });
          } catch {
            // Stream closed or aborted concurrently while background media search settled.
          }
        }
        return outcome;
      });

      const primaryResult = await runPrimaryWebSearch();
      signal.throwIfAborted();

      for (const src of primaryResult.sources) seenPrimaryUrls.add(src.url);

      // If Grok already finished before (or right with) primary web search, fold its results straight
      // into the initial generation request for zero extra delay!
      if (mediaSettled && mediaResolved) {
        const mergedRaw: SearchSource[] = [];
        const seenUrls = new Set<string>();
        const mergedImages = mergeSearchImages(primaryResult.images, mediaResolved.images);
        const imgBySource = new Map<string, string>();
        for (const img of mergedImages) {
          const key = img.sourceUrl ? canonicalizeWebUrl(img.sourceUrl) : null;
          if (key && !imgBySource.has(key)) imgBySource.set(key, img.imageUrl);
        }
        for (const src of primaryResult.sources) {
          const key = canonicalizeWebUrl(src.url) ?? src.url;
          if (seenUrls.has(key)) continue;
          seenUrls.add(key);
          const attachedImg = src.imageUrl ?? imgBySource.get(key);
          mergedRaw.push(attachedImg ? { ...src, imageUrl: attachedImg } : src);
        }
        for (const src of mediaResolved.sources) {
          if (mergedRaw.length >= (deep ? DEEP_MAX_SOURCES + MAX_X_SOURCES : MAX_SOURCES + MAX_X_SOURCES)) break;
          const key = canonicalizeWebUrl(src.url) ?? src.url;
          if (seenUrls.has(key)) continue;
          seenUrls.add(key);
          const attachedImg = src.imageUrl ?? imgBySource.get(key);
          mergedRaw.push(attachedImg ? { ...src, imageUrl: attachedImg } : src);
        }
        const emittedImgUrls = new Set(mergedRaw.map((s) => s.imageUrl).filter((u): u is string => Boolean(u)));
        for (const img of mergedImages) {
          if (emittedImgUrls.has(img.imageUrl)) continue;
          const pageUrl = img.sourceUrl || img.imageUrl;
          const key = canonicalizeWebUrl(pageUrl) ?? pageUrl;
          emittedImgUrls.add(img.imageUrl);
          seenUrls.add(key);
          mergedRaw.push({
            title: img.title || img.domain,
            url: key,
            domain: normalizeHost(new URL(key).hostname),
            sourceType: "web",
            provider: "grok_web",
            imageUrl: img.imageUrl,
          });
        }

        const providers: SearchProvider[] = [primaryResult.provider];
        if (mediaResolved.usedImageSearch) providers.push("grok_web");
        if (mediaResolved.usedXSearch) providers.push("grok_x");

        const coverageDetail = primaryResult.angleCoverage
          ? formatAngleCoverageSummary(primaryResult.angleCoverage)
          : undefined;
        emit("step", {
          ...step,
          status: "done",
          count: primaryResult.sources.length,
          title: formatSearchDoneTitle(primaryResult.sources.length),
          ...(coverageDetail ? { detail: coverageDetail } : {}),
          sources: toStepSources(mergedRaw),
          ...(mergedImages.length > 0 ? { images: toStepImages(mergedImages) } : {}),
          ...(primaryResult.researchBrief
            ? { researchBrief: primaryResult.researchBrief.slice(0, MAX_STEP_BRIEF_CHARS) }
            : {}),
          ...(primaryResult.angleCoverage && primaryResult.angleCoverage.length > 1
            ? { angleCoverage: primaryResult.angleCoverage }
            : {}),
        });

        return {
          sources: mergedRaw,
          images: mergedImages,
          ...(primaryResult.researchBrief ? { researchBrief: primaryResult.researchBrief } : {}),
          ...(primaryResult.angleCoverage ? { angleCoverage: primaryResult.angleCoverage } : {}),
          usedWebSearch: true,
          usedImageSearch: primaryUsesGrok || mediaResolved.usedImageSearch,
          usedXSearch: mediaResolved.usedXSearch,
          webCacheHit: primaryResult.cacheHit,
          mediaCacheHit: Boolean(mediaResolved.cacheHit),
          degraded: false,
          providers,
        };
      }

      // Primary web search is done while Grok is still running — emit primary completion
      // immediately and hand off `pendingMediaSearch` for post-skeleton incremental enrichment.
      const coverageDetail = primaryResult.angleCoverage
        ? formatAngleCoverageSummary(primaryResult.angleCoverage)
        : undefined;
      emit("step", {
        ...step,
        status: "done",
        count: primaryResult.sources.length,
        title: formatSearchDoneTitle(primaryResult.sources.length),
        ...(coverageDetail ? { detail: coverageDetail } : {}),
        sources: toStepSources(primaryResult.sources),
        ...(primaryResult.images.length > 0 ? { images: toStepImages(primaryResult.images) } : {}),
        ...(primaryResult.researchBrief
          ? { researchBrief: primaryResult.researchBrief.slice(0, MAX_STEP_BRIEF_CHARS) }
          : {}),
        ...(primaryResult.angleCoverage && primaryResult.angleCoverage.length > 1
          ? { angleCoverage: primaryResult.angleCoverage }
          : {}),
      });

      return {
        sources: primaryResult.sources,
        images: primaryResult.images,
        ...(primaryResult.researchBrief ? { researchBrief: primaryResult.researchBrief } : {}),
        ...(primaryResult.angleCoverage ? { angleCoverage: primaryResult.angleCoverage } : {}),
        usedWebSearch: true,
        usedImageSearch: primaryUsesGrok,
        usedXSearch: false,
        webCacheHit: primaryResult.cacheHit,
        mediaCacheHit: false,
        degraded: false,
        providers: [primaryResult.provider],
        pendingMediaSearch: mediaPromise,
        cancelPendingMediaSearch: () => {
          if (!mediaSettled) {
            group.abort(new Error("media search cancelled"));
          }
        },
      };
    }

    const [primaryResult, grokResult] = await Promise.all([
      runPrimaryWebSearch(),
      runGrokParallel
        ? searchMediaWithGrok(env, plan, searchSignal, {
            includeXSearch,
            mandatory: mandatoryImageSearch,
            bypassCache,
            ctx: options?.ctx,
            ...(mediaMapContext ? { mapContext: mediaMapContext } : {}),
          })
        : Promise.resolve({
            sources: [] as SearchSource[],
            images: [] as SearchImageResult[],
            usedXSearch: false,
            researchBrief: undefined as string | undefined,
            cacheHit: false,
          }),
    ]);

    signal.throwIfAborted();

    // Merge primary authoritative sources + Grok social/image sources without losing X posts.
    const mergedRaw: SearchSource[] = [];
    const seenUrls = new Set<string>();
    const mergedImages = mergeSearchImages(primaryResult.images, grokResult.images);

    const imgBySource = new Map<string, string>();
    for (const img of mergedImages) {
      const key = img.sourceUrl ? canonicalizeWebUrl(img.sourceUrl) : null;
      if (key && !imgBySource.has(key)) imgBySource.set(key, img.imageUrl);
    }

    const pushSource = (src: SearchSource) => {
      const key = canonicalizeWebUrl(src.url) ?? src.url;
      if (seenUrls.has(key)) return;
      seenUrls.add(key);
      const attachedImg = src.imageUrl ?? imgBySource.get(key);
      mergedRaw.push(attachedImg ? { ...src, imageUrl: attachedImg } : src);
    };

    for (const src of primaryResult.sources) pushSource(src);
    for (const src of grokResult.sources) {
      if (mergedRaw.length >= (deep ? DEEP_MAX_SOURCES + MAX_X_SOURCES : MAX_SOURCES + MAX_X_SOURCES)) break;
      pushSource(src);
    }
    // Also surface standalone image source pages (if any) so verified image URLs travel in step.sources for client quality checks.
    for (const img of mergedImages) {
      const pageUrl = img.sourceUrl || img.imageUrl;
      const key = canonicalizeWebUrl(pageUrl) ?? pageUrl;
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      mergedRaw.push({
        title: img.title || img.domain,
        url: key,
        domain: normalizeHost(new URL(key).hostname),
        sourceType: "web",
        provider: "grok_web",
        imageUrl: img.imageUrl,
      });
    }

    const providers: SearchProvider[] = [primaryResult.provider];
    if (runGrokParallel) providers.push("grok_web");
    if (grokResult.usedXSearch) providers.push("grok_x");

    const imgCount = mergedImages.length;
    const mergedBrief: string | undefined = primaryResult.researchBrief || grokResult.researchBrief;
    const coverageDetail = primaryResult.angleCoverage
      ? formatAngleCoverageSummary(primaryResult.angleCoverage)
      : undefined;

    emit("step", {
      ...step,
      status: "done",
      count: mergedRaw.length,
      title: formatSearchDoneTitle(mergedRaw.length, imgCount),
      ...(coverageDetail ? { detail: coverageDetail } : {}),
      sources: toStepSources(mergedRaw),
      ...(mergedImages.length > 0 ? { images: toStepImages(mergedImages) } : {}),
      ...(mergedBrief ? { researchBrief: mergedBrief.slice(0, MAX_STEP_BRIEF_CHARS) } : {}),
      ...(primaryResult.angleCoverage && primaryResult.angleCoverage.length > 1
        ? { angleCoverage: primaryResult.angleCoverage }
        : {}),
    });

    return {
      sources: mergedRaw,
      images: mergedImages,
      ...(mergedBrief ? { researchBrief: mergedBrief } : {}),
      ...(primaryResult.angleCoverage ? { angleCoverage: primaryResult.angleCoverage } : {}),
      usedWebSearch: true,
      usedImageSearch: primaryUsesGrok || runGrokParallel,
      usedXSearch: grokResult.usedXSearch,
      webCacheHit: primaryResult.cacheHit,
      mediaCacheHit: Boolean(grokResult.cacheHit),
      degraded: false,
      providers,
    };
  } catch (error) {
    group.abort(error);
    signal.throwIfAborted();
    emit("step", { ...step, status: "error", title: isEn ? "Web search failed" : "搜索失败" });
    if (progressiveMedia) {
      emit("step", { ...mediaStep, status: "error", title: isEn ? "Image search cancelled" : "图片搜索已取消" });
    }
    if (error instanceof RequiredWebSearchError) throw error;
    if (error instanceof SyntaxError || error instanceof AiGenerationError) throw new RequiredWebSearchError("INVALID_OUTPUT");
    throw new RequiredWebSearchError("UPSTREAM_ERROR");
  }
}
