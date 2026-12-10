import { describe, expect, it } from "vitest";
import type { AiExecutionStep } from "@loomind/ai";
import { collectSearchSources } from "../src/chrome/ai-search-sources.js";

describe("collectSearchSources", () => {
  it("extracts deduplicated, safe search references with fallback domains and sourceType", () => {
    const steps: AiExecutionStep[] = [
      { id: "analyze", phase: "analyze", title: "Analyzed", status: "done" },
      {
        id: "web-search",
        phase: "search",
        title: "Found 3 web sources",
        status: "done",
        sources: [
          { title: "Cloudflare D1 Docs", url: "https://developers.cloudflare.com/d1/", domain: "developers.cloudflare.com", sourceType: "official" },
          { title: "Duplicate D1 Docs", url: "https://developers.cloudflare.com/d1/", domain: "developers.cloudflare.com", sourceType: "official" },
          { title: "React Reference", url: "https://www.react.dev/reference/react" },
          { title: "Unsafe Link", url: "javascript:alert(1)" },
        ],
      },
    ];

    expect(collectSearchSources(steps)).toEqual([
      {
        title: "Cloudflare D1 Docs",
        url: "https://developers.cloudflare.com/d1/",
        domain: "developers.cloudflare.com",
        sourceType: "official",
      },
      {
        title: "React Reference",
        url: "https://www.react.dev/reference/react",
        domain: "react.dev",
      },
    ]);
  });

  it("returns an empty array when no search steps carry sources", () => {
    expect(collectSearchSources(undefined)).toEqual([]);
    expect(collectSearchSources([{ id: "web-search", phase: "search", title: "No results", status: "done", sources: [] }])).toEqual([]);
  });

  it("upgrades an earlier web-search source with a verified imageUrl from a later progressive media-search step", () => {
    const steps: AiExecutionStep[] = [
      {
        id: "web-search",
        phase: "search",
        title: "Web search completed",
        status: "done",
        sources: [
          { title: "Mars Exploration", url: "https://www.nasa.gov/mars/", domain: "nasa.gov", sourceType: "official" },
        ],
      },
      {
        id: "media-search",
        phase: "search",
        title: "Media search completed",
        status: "done",
        sources: [
          {
            title: "Mars Photo",
            url: "https://www.nasa.gov/mars/",
            domain: "nasa.gov",
            sourceType: "web",
            imageUrl: "https://images-assets.nasa.gov/image/PIA12345/PIA12345~thumb.jpg",
          },
        ],
      },
    ];

    expect(collectSearchSources(steps)).toEqual([
      {
        title: "Mars Exploration",
        url: "https://www.nasa.gov/mars/",
        domain: "nasa.gov",
        sourceType: "official",
        imageUrl: "https://images-assets.nasa.gov/image/PIA12345/PIA12345~thumb.jpg",
      },
    ]);
  });
});
