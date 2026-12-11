import type { AiExecutionStep, AiSearchImage, AiSearchSource } from "@loomind/ai";

export function isPublicHttpsSearchImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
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
  } catch {
    return false;
  }
}

function readHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

export function filterVisibleExecutionSteps(steps: AiExecutionStep[] | undefined): AiExecutionStep[] {
  if (!steps?.length) return [];
  const filtered = steps.filter(
    (step) => step.id !== "analyze" && step.id !== "plan" && step.id !== "layout" && step.id !== "verify",
  );
  return filtered.length > 0 ? filtered : steps;
}

export function collectSearchSources(steps: AiExecutionStep[] | undefined): AiSearchSource[] {
  if (!steps?.length) return [];
  const sources: AiSearchSource[] = [];
  const seen = new Set<string>();
  const indexByUrl = new Map<string, number>();
  for (const step of steps) {
    if (step.phase !== "search" || !Array.isArray(step.sources)) continue;
    for (const source of step.sources) {
      if (!source || typeof source.title !== "string" || typeof source.url !== "string") continue;
      if (!/^https?:\/\//i.test(source.url)) continue;
      const safeImageUrl =
        typeof source.imageUrl === "string" && isPublicHttpsSearchImageUrl(source.imageUrl)
          ? source.imageUrl.trim()
          : undefined;
      if (seen.has(source.url)) {
        // Upgrade an earlier web-only source entry if a later progressive media-search step
        // supplies a verified image thumbnail for the same URL.
        if (safeImageUrl) {
          const existingIdx = indexByUrl.get(source.url);
          if (existingIdx !== undefined && !sources[existingIdx].imageUrl) {
            sources[existingIdx] = { ...sources[existingIdx], imageUrl: safeImageUrl };
          }
        }
        continue;
      }
      seen.add(source.url);
      const domain = typeof source.domain === "string" && source.domain.trim()
        ? source.domain.trim()
        : readHostname(source.url);
      indexByUrl.set(source.url, sources.length);
      sources.push({
        title: source.title.trim() || domain,
        url: source.url,
        domain,
        ...(source.sourceType ? { sourceType: source.sourceType } : {}),
        ...(safeImageUrl ? { imageUrl: safeImageUrl } : {}),
      });
    }
  }
  return sources;
}

const IMAGE_DEDUPE_VARIANT_PARAMS = new Set([
  "w", "width", "h", "height", "size", "s", "q", "quality",
  "dpr", "fit", "crop", "auto", "fm", "format", "resize", "scale", "zoom",
]);

function normalizeSearchImageDedupeKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase();
    if (parsed.hostname === "upload.wikimedia.org") {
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

export function collectSearchImages(steps: AiExecutionStep[] | undefined): AiSearchImage[] {
  if (!steps?.length) return [];
  const images: AiSearchImage[] = [];
  const seen = new Set<string>();

  const pushImage = (raw: {
    imageUrl?: unknown;
    sourceUrl?: unknown;
    title?: unknown;
    domain?: unknown;
  }) => {
    if (typeof raw.imageUrl !== "string") return;
    const imageUrl = raw.imageUrl.trim();
    if (!imageUrl || !isPublicHttpsSearchImageUrl(imageUrl)) return;
    const dedupeKey = normalizeSearchImageDedupeKey(imageUrl);
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const sourceUrl =
      typeof raw.sourceUrl === "string" && /^https?:\/\//i.test(raw.sourceUrl.trim())
        ? raw.sourceUrl.trim()
        : undefined;
    const domain =
      typeof raw.domain === "string" && raw.domain.trim()
        ? raw.domain.trim()
        : readHostname(sourceUrl ?? imageUrl);
    const title =
      typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : undefined;
    images.push({
      imageUrl,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(title ? { title } : {}),
      domain,
    });
  };

  for (const step of steps) {
    if (step.phase !== "search") continue;
    if (Array.isArray(step.images)) {
      for (const img of step.images) {
        if (img && typeof img === "object") pushImage(img);
      }
    }
    if (Array.isArray(step.sources)) {
      for (const source of step.sources) {
        if (!source || typeof source !== "object" || !source.imageUrl) continue;
        pushImage({
          imageUrl: source.imageUrl,
          sourceUrl: source.url,
          title: source.title,
          domain: source.domain,
        });
      }
    }
  }
  return images;
}
