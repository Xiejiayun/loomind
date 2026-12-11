import { abortable, cancelAiBody, readAiText } from "./ai-lifecycle.js";
import { IMAGE_CATALOGUE_RECORDS } from "./ai-image-catalogue.js";
import { isPublicHttpsImageUrl, isPublicWebUrl, type SearchImageResult, type SearchSource } from "./ai-search.js";

/** Evidence is obtained from a cited page, never from a model's proposed assignment. */
export interface ImageSourceEvidence {
  sourceUrl: string;
  title: string;
  description?: string;
  creator?: string;
  imageUrls?: readonly string[];
}

export interface ImageEvidenceCandidate {
  path: string;
  depth: number;
  title: string;
  isLeaf?: boolean;
  citationUrls?: readonly string[];
}

const TRACKING_PARAMS = new Set(["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid", "ref"]);
const IMAGE_SIZE_PARAMS = new Set(["w", "width", "h", "height", "size", "q", "quality", "dpr", "fit", "crop", "format", "fm"]);
const GENERIC_WORDS = new Set([
  "the", "and", "with", "from", "this", "that", "for", "of", "de", "des", "les", "une", "our",
  "art", "artwork", "artworks", "painting", "paintings", "collection", "collections", "museum", "gallery",
  "national", "institute", "chicago", "orangerie", "musee", "image", "images", "photo", "photograph",
  "jpeg", "jpg", "png", "webp", "gif", "thumb", "thumbnail", "full", "default", "original",
  "history", "cycle", "series", "cats", "cat", "catalogue", "catalogues",
]);

function pageKey(raw: string): string | undefined {
  if (!isPublicWebUrl(raw)) return undefined;
  const url = new URL(raw);
  if (url.pathname === "/") return undefined;
  url.hash = "";
  url.hostname = url.hostname.replace(/^www\./, "");
  if (url.hostname === "nga.gov" && !url.port) {
    const objectId = url.pathname.match(/^\/artworks\/(\d+)(?:-|$)/)?.[1]
      ?? url.pathname.match(/^\/collection\/art-object-page\.(\d+)\.html$/)?.[1];
    if (objectId) return `nga:object:${objectId}`;
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}

function imageKey(raw: string): string | undefined {
  if (!isPublicHttpsImageUrl(raw)) return undefined;
  const url = new URL(raw);
  // NGA publishes a stable IIIF UUID for an image and several sizes of that image.
  // Only a record explicitly relating that UUID to the cited object is evidence.
  const ngaImage = url.hostname === "api.nga.gov" && !url.port && url.pathname.match(/^\/iiif\/([a-f0-9-]{36})(?:\/|$)/i);
  if (ngaImage) return `${url.origin}/iiif/${ngaImage[1].toLowerCase()}`;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (IMAGE_SIZE_PARAMS.has(key.toLowerCase()) || TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.href;
}

function tokens(text: string): Set<string> {
  return new Set(text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z]{3,}/g)?.filter((token) => !GENERIC_WORDS.has(token)) ?? []);
}

function imagePathTokens(image: SearchImageResult): Set<string> {
  try { return tokens(decodeURIComponent(new URL(image.imageUrl).pathname)); } catch { return new Set(); }
}

function creatorFromTitle(title: string): string | undefined {
  return title.match(/\bby\s+([\p{Lu}][\p{L}-]+(?:\s+[\p{Lu}][\p{L}-]+){1,3})\s*(?:$|[|;,])/u)?.[1];
}

function searchSourceEvidence(sources: readonly SearchSource[]): ImageSourceEvidence[] {
  const citedPages = sources.filter((source) => pageKey(source.url));
  const creators = [...new Set(citedPages.map((source) => creatorFromTitle(source.title)).filter((creator): creator is string => Boolean(creator)))];
  // A map can cite an original-language title without repeating its artist.
  // Reuse an explicitly named creator only when a second grounded page also
  // names that creator and the corpus has exactly one such shared creator.
  const corroborated = creators.filter((creator) => {
    const surname = creator.split(/\s+/).at(-1)?.toLowerCase();
    const distinctPages = new Set(citedPages.filter((source) => surname && tokens(source.title).has(surname))
      .map((source) => pageKey(source.url)?.replace(/^https?:/, "")));
    return distinctPages.size >= 2;
  });
  const sharedCreator = corroborated.length === 1 ? corroborated[0] : undefined;
  return sources.map((source) => ({
    sourceUrl: source.url,
    title: source.title,
    description: source.description,
    creator: creatorFromTitle(source.title) ?? sharedCreator,
    imageUrls: source.imageUrl ? [source.imageUrl] : [],
  }));
}

function matchesEvidence(image: SearchImageResult, evidence: ImageSourceEvidence): boolean {
  const identity = imageKey(image.imageUrl);
  if (!identity) return false;
  if (evidence.imageUrls?.some((url) => imageKey(url) === identity)) return true;

  // Filenames alone are not a translation dictionary. Require the cited page's
  // specific work name AND its creator/context in that same image path.
  const path = imagePathTokens(image);
  const title = tokens(evidence.title.split(/\s[|]\s/, 1)[0]);
  const creator = tokens(evidence.creator ?? "");
  const work = [...title].filter((token) => !creator.has(token));
  if (work.length < 2 || !work.every((token) => path.has(token))) return false;
  if (creator.size > 0) return [...creator].every((token) => path.has(token));
  // Search snippets often name the artist when the page title is just the work.
  // Two additional words are required; a one-word generic title never suffices.
  const context = [...tokens(evidence.description ?? "")].filter((token) => !title.has(token) && path.has(token));
  return title.size >= 4 || context.length >= 2;
}

/** Match only an unambiguous specific leaf citing the evidence's exact page. */
export function matchImagesBySourceEvidence(
  candidates: readonly ImageEvidenceCandidate[],
  images: readonly SearchImageResult[],
  evidence: readonly ImageSourceEvidence[],
): Map<string, SearchImageResult> {
  const assignments = new Map<string, SearchImageResult>();
  const usable = candidates.filter((candidate) => candidate.depth > 0 && candidate.isLeaf === true);
  const citations = new Map(usable.map((candidate) => [candidate.path, new Set((candidate.citationUrls ?? []).map(pageKey).filter(Boolean))]));
  const usedImages = new Set<string>();
  for (const image of images) {
    const identity = imageKey(image.imageUrl);
    if (!identity || usedImages.has(identity)) continue;
    const matches = new Map<string, ImageSourceEvidence>();
    for (const item of evidence) {
      const source = pageKey(item.sourceUrl);
      if (!source || !matchesEvidence(image, item)) continue;
      // Respect explicit source provenance: only a missing source can be repaired
      // from another page. An existing contradictory source must not be rewritten.
      if (image.sourceUrl && pageKey(image.sourceUrl) !== source) continue;
      for (const candidate of usable) {
        if (citations.get(candidate.path)?.has(source)) matches.set(candidate.path, item);
      }
    }
    if (matches.size !== 1) continue;
    const [path, item] = [...matches][0];
    if (assignments.has(path)) continue;
    assignments.set(path, { ...image, sourceUrl: item.sourceUrl, title: item.title || image.title });
    usedImages.add(identity);
  }
  return assignments;
}

function decodeHtml(text: string): string {
  return text.replace(/&(?:amp|quot|apos|lt|gt|#39);/g, (entity) => ({ "&amp;": "&", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&lt;": "<", "&gt;": ">" })[entity] ?? entity)
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (whole, digits: string) => {
      const value = Number.parseInt(digits.startsWith("x") ? digits.slice(1) : digits, digits.startsWith("x") ? 16 : 10);
      return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : whole;
    });
}

function attributes(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((match) => [match[1].toLowerCase(), decodeHtml(match[2] ?? match[3])]));
}

export function extractImageSourceEvidence(html: string, sourceUrl: string): ImageSourceEvidence | undefined {
  if (!pageKey(sourceUrl)) return undefined;
  let title = "";
  let description = "";
  let creator = "";
  const imageUrls: string[] = [];
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(match[0]);
    const name = (attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
    const value = attrs.get("content") ?? "";
    if (name === "og:title") title = value;
    else if (name === "description" || name === "og:description") description ||= value;
    else if ((name === "og:image" || name === "og:image:url") && isPublicHttpsImageUrl(value)) imageUrls.push(value);
  }
  title ||= decodeHtml(html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? "");
  const artworks: Record<string, unknown>[] = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value: unknown = JSON.parse(match[1]);
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (item && typeof item === "object" && /^(?:Painting|VisualArtwork|Photograph|Sculpture|CreativeWork)$/.test(String(item["@type"]))) {
          artworks.push(item as Record<string, unknown>);
        }
      }
    } catch { /* Optional metadata that is not valid JSON is not evidence. */ }
  }
  // Count across the entire page: recommendation widgets often put each artwork
  // in its own script. Never merge their titles/creators/images into the primary.
  if (artworks.length === 1) {
    const record = artworks[0];
    if (typeof record.url !== "string" || pageKey(record.url) === pageKey(sourceUrl)) {
      const schemaTitle = typeof record.name === "string" ? record.name : "";
      const author = record.creator ?? record.artist ?? record.author;
      const schemaCreator = typeof author === "string" ? author
        : author && typeof author === "object" && "name" in author && typeof author.name === "string" ? author.name : "";
      const image = record.image;
      const schemaImage = typeof image === "string" ? image
        : image && typeof image === "object" && "url" in image && typeof image.url === "string" ? image.url : undefined;
      const validSchemaImage = schemaImage && isPublicHttpsImageUrl(schemaImage) ? schemaImage : undefined;
      const creatorTokens = tokens(schemaCreator);
      const titleTokens = tokens(title);
      const schemaWorkTokens = [...tokens(schemaTitle)].filter((token) => !creatorTokens.has(token));
      const sameImage = validSchemaImage && imageUrls.some((url) => imageKey(url) === imageKey(validSchemaImage));
      const compatibleTitle = !title || !schemaTitle || title === schemaTitle ||
        (schemaWorkTokens.length > 0 && schemaWorkTokens.every((token) => titleTokens.has(token)));
      // Conflicting OG and schema titles may refer to different artworks. Keep
      // the OG primary record intact unless the exact image identity corroborates it.
      if (compatibleTitle || sameImage) {
        title = schemaTitle || title;
        creator = schemaCreator;
        if (validSchemaImage) imageUrls.push(validSchemaImage);
      }
    }
  }
  return title || imageUrls.length > 0 ? { sourceUrl, title, description, creator, imageUrls } : undefined;
}

// Fetch only known catalogue pages, never arbitrary user-supplied hosts or
// redirects. Other websites can still supply evidence through grounded search.
function isSupportedCataloguePage(raw: string): boolean {
  if (!isPublicWebUrl(raw)) return false;
  const url = new URL(raw);
  if (url.protocol !== "https:" || (url.port && url.port !== "443")) return false;
  const host = url.hostname.replace(/^www\./, "");
  if (host === "nga.gov") return /^\/artworks\/\d+(?:-|$)/.test(url.pathname) || /^\/collection\/art-object-page\.\d+\.html$/.test(url.pathname);
  if (host === "publications.artic.edu") return /^\/node\/\d+\/?$/.test(url.pathname);
  return host === "musee-orangerie.fr" && /^\/(?:en\/)?node\/\d+\/?$/.test(url.pathname);
}

/**
 * Recover provenance before semantic matching. Network metadata is optional,
 * bounded to four catalogue pages/512 KiB each and one shared 2.5 s deadline.
 * Caller may provide independently verified cached evidence for offline repair.
 */
export async function resolveImageEvidence(
  candidates: readonly ImageEvidenceCandidate[],
  images: readonly SearchImageResult[],
  sources: readonly SearchSource[],
  signal: AbortSignal,
  cachedEvidence: readonly ImageSourceEvidence[] = [],
  onProgress?: (assignments: Map<string, SearchImageResult>) => void,
): Promise<Map<string, SearchImageResult>> {
  signal.throwIfAborted();
  const evidence: ImageSourceEvidence[] = [
    ...IMAGE_CATALOGUE_RECORDS,
    ...cachedEvidence,
    ...searchSourceEvidence(sources),
  ];
  const initial = matchImagesBySourceEvidence(candidates, images, evidence);
  // Persist established matches before an optional catalogue request can use up
  // the generation deadline. The caller owns de-duplication of later patches.
  if (initial.size > 0) onProgress?.(initial);
  const usedUrls = new Set([...initial.values()].map((image) => image.imageUrl));
  if (images.every((image) => usedUrls.has(image.imageUrl))) return initial;
  const urls = [...new Set(candidates.filter((candidate) => candidate.depth > 0 && candidate.isLeaf === true && !initial.has(candidate.path))
    .flatMap((candidate) => [...(candidate.citationUrls ?? [])]).filter(isSupportedCataloguePage))].slice(0, 4);
  if (urls.length === 0) return initial;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
  const fetched = await Promise.all(urls.map(async (url) => {
    try {
      deadline.throwIfAborted();
      const response = await abortable(fetch(url, { redirect: "manual", signal: deadline, headers: { Accept: "text/html" } }), deadline, (late) => cancelAiBody(late.body));
      const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      if (!response.ok || mime !== "text/html" || Number(response.headers.get("content-length")) > 512 * 1024) {
        cancelAiBody(response.body);
        return undefined;
      }
      const html = await readAiText(response, deadline, 512 * 1024);
      return extractImageSourceEvidence(html, url);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }));
  signal.throwIfAborted();
  return matchImagesBySourceEvidence(candidates, images, [...evidence, ...fetched.filter((item): item is ImageSourceEvidence => Boolean(item))]);
}
