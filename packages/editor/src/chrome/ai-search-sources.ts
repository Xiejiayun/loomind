import type { AiExecutionStep, AiSearchSource } from "@loomind/ai";

export function collectSearchSources(steps: AiExecutionStep[] | undefined): AiSearchSource[] {
  if (!steps?.length) return [];
  const sources: AiSearchSource[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    if (step.phase !== "search" || !Array.isArray(step.sources)) continue;
    for (const source of step.sources) {
      if (!source || typeof source.title !== "string" || typeof source.url !== "string") continue;
      if (!/^https?:\/\//i.test(source.url) || seen.has(source.url)) continue;
      seen.add(source.url);
      let domain = typeof source.domain === "string" && source.domain.trim() ? source.domain.trim() : "";
      if (!domain) {
        try {
          domain = new URL(source.url).hostname.replace(/^www\./i, "");
        } catch {
          domain = source.url;
        }
      }
      sources.push({
        title: source.title.trim() || domain,
        url: source.url,
        domain,
        ...(source.sourceType ? { sourceType: source.sourceType } : {}),
        ...(typeof source.imageUrl === "string" && /^https:\/\//i.test(source.imageUrl) ? { imageUrl: source.imageUrl } : {}),
      });
    }
  }
  return sources;
}
