import type { AiExecutionStep, AiSearchSource } from "@loomind/ai";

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
        typeof source.imageUrl === "string" && /^https:\/\//i.test(source.imageUrl)
          ? source.imageUrl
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
      let domain = typeof source.domain === "string" && source.domain.trim() ? source.domain.trim() : "";
      if (!domain) {
        try {
          domain = new URL(source.url).hostname.replace(/^www\./i, "");
        } catch {
          domain = source.url;
        }
      }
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
